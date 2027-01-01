//! Starts the user's own Claude Code or Codex in a terminal, unchanged. Signing in happens in that program, the way its
//! maker built it. This program never sees, asks for or stores an account.
use crate::{app::App, lang::{self, t}, session::Session, util::{Answer, save_private, say}};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::{BTreeMap, HashSet}, env, ffi::OsString, io::{Read, Write}, path::{Path, PathBuf}, sync::{Arc, LazyLock, Mutex}};

/// How much of a terminal is kept for a window that opens later.
const KEPT: usize = 200_000;
/// A terminal's question for the place of the cursor.
const WHERE: &str = "\x1b[6n";
pub const START: &str = "Read the task on the desk with desk_task and begin.";

#[derive(Clone, Copy, Deserialize)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}
impl From<Size> for PtySize {
    fn from(size: Size) -> Self {
        PtySize { cols: size.cols.clamp(20, 500), rows: size.rows.clamp(4, 200), pixel_width: 0, pixel_height: 0 }
    }
}

#[derive(Default)]
pub struct Terminal {
    pub screen: String,
    line: Option<Line>,
    /// Counts the programs that ran here, so that one that ends late takes nothing from the next.
    turn: u32,
}
struct Line {
    master: Box<dyn MasterPty + Send>,
    input: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}
impl Terminal {
    pub fn running(&self) -> bool {
        self.line.is_some()
    }
    pub fn write(&mut self, data: &[u8]) -> bool {
        self.line.as_mut().is_some_and(|line| line.input.write_all(data).and_then(|()| line.input.flush()).is_ok())
    }
    pub fn resize(&self, size: Size) {
        if size.cols > 1 && size.rows > 1 && let Some(line) = &self.line { let _ = line.master.resize(size.into()); }
    }
    pub fn stop(&mut self) {
        if let Some(line) = &mut self.line { let _ = line.killer.kill(); }
    }
    /// Stops it and makes room for the next at once.
    pub fn end(&mut self) {
        self.stop();
        self.line = None;
        self.turn += 1;
    }
}

/// Every folder in which the user's own terminal would look, and the usual ones.
pub static FOLDERS: LazyLock<Vec<PathBuf>> = LazyLock::new(|| {
    let split = |path: OsString| env::split_paths(&path).collect::<Vec<_>>();
    let mut folders = crate::mac::terminal_path().map(split).unwrap_or_default();
    folders.extend(env::var_os("PATH").map(split).unwrap_or_default());
    let home = dirs::home_dir().unwrap_or_default();
    folders.push(home.join(".local/bin"));
    if !cfg!(windows) {
        folders.extend(["/usr/local/bin", "/opt/homebrew/bin"].map(Into::into));
        folders.extend([".claude/local", ".npm-global/bin", ".volta/bin", ".bun/bin"].map(|folder| home.join(folder)));
    }
    let mut seen = HashSet::new();
    folders.retain(|folder| folder.is_absolute() && seen.insert(folder.clone()));
    folders
});

/// The versions of the installed AI programs, once somebody has asked them.
static VERSIONS: Mutex<BTreeMap<PathBuf, [u32; 3]>> = Mutex::new(BTreeMap::new());
const NAMES: [&str; 2] = ["claude", "codex"];
/// The first Claude Code that knows the current models: code.claude.com/docs/en/model-config
const CURRENT: [u32; 3] = [2, 1, 354];
pub const MODELS: [&str; 4] = ["opus", "sonnet", "haiku", "fable"];

fn version_in(text: &str) -> Option<[u32; 3]> {
    text.split(|c: char| !c.is_ascii_digit() && c != '.').find_map(|word| {
        let parts: Vec<u32> = word.split('.').map_while(|part| part.parse().ok()).collect();
        parts.first_chunk().copied()
    })
}
/// Asks every installed AI program for its version. Takes a moment.
pub fn ask_versions() {
    use std::process::{Command, Stdio};
    let path = env::join_paths(FOLDERS.iter()).unwrap_or_default();
    let found: BTreeMap<_, _> = NAMES.iter().flat_map(|name| all(name)).filter_map(|file| {
        let mut command = Command::new(&file);
        command.arg("--version").env("PATH", &path).stdin(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let version = version_in(&String::from_utf8_lossy(&command.output().ok()?.stdout))?;
        Some((file, version))
    }).collect();
    *VERSIONS.lock().unwrap() = found;
}
/// Where a program of this name is installed. Of several, the newest: an old copy is easily left behind by another way
/// of installing. Else the one that the user's own terminal would start.
pub fn find(name: &str) -> Option<PathBuf> {
    let versions = VERSIONS.lock().unwrap();
    all(name).into_iter().rev().max_by_key(|file| versions.get(file).copied().unwrap_or_default())
}
fn all(name: &str) -> Vec<PathBuf> {
    let mut folders = FOLDERS.clone();
    let endings: &[&str] = if cfg!(windows) {
        folders.extend(env::var_os("APPDATA").map(|path| Path::new(&path).join("npm")));
        &["exe", "cmd", "bat"]
    } else {
        &[""]
    };
    folders.iter().flat_map(|folder| endings.iter().map(move |ending| folder.join(name).with_extension(ending))).filter(|file| file.is_file()).collect()
}
fn version(name: &str) -> Option<[u32; 3]> {
    find(name).and_then(|file| VERSIONS.lock().unwrap().get(&file).copied())
}
pub fn version_of(name: &str) -> Option<String> {
    version(name).map(|[a, b, c]| format!("{a}.{b}.{c}"))
}
pub fn programs(app: &App) -> Value {
    json!({
        "claude": find("claude").is_some(), "codex": find("codex").is_some(), "custom": app.shell().join(" "), "maker": app.maker(),
        "versions": { "claude": version_of("claude"), "codex": version_of("codex") }, "old": too_old("claude").is_some(),
    })
}
/// Runs one of a program's own commands that only answer. Whether it went well, and what it said.
pub fn ask(program: &Path, args: &[&str]) -> Option<(bool, String)> {
    let mut command = std::process::Command::new(program);
    command.args(args).envs(surroundings()).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let out = command.output().ok()?;
    Some((out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))))
}
/// TOML literal string: no escapes, which keeps Windows paths and cmd.exe out of trouble.
fn toml(value: &str) -> String {
    format!("'{}'", value.replace('\'', ""))
}

pub fn installed(name: &str) -> Answer<PathBuf> {
    find(name).ok_or_else(|| lang::with("error.aiMissing", "name", name))
}
/// The version of Claude Code when it is too old for the current models. Codex says so itself.
pub fn too_old(name: &str) -> Option<String> {
    (name == "claude" && version(name)? < CURRENT).then(|| version_of(name))?
}
/// Whether the program has an account. None: it does not say, as old versions do not.
pub fn signed_in(name: &str) -> Option<bool> {
    if name == "codex" {
        if env::var_os("CODEX_API_KEY").is_some() { return Some(true) }
        let (good, said) = ask(&find("codex")?, &["login", "status"])?;
        return if good { Some(true) } else { said.contains("Not logged in").then_some(false) };
    }
    let mut command = std::process::Command::new(find("claude")?);
    command.args(["auth", "status"]).envs(surroundings()).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let said: Value = serde_json::from_slice(&command.output().ok()?.stdout).ok()?;
    said["loggedIn"].as_bool()
}
/// What a program needs around it that was started from an icon and not from a terminal.
pub fn surroundings() -> Vec<(&'static str, OsString)> {
    let mut all = vec![];
    // Claude Code and Codex may need Node, which lies where only the terminal looks.
    if !cfg!(windows) && let Ok(path) = env::join_paths(FOLDERS.iter()) { all.push(("PATH", path)) }
    // Finder tells nobody the language, and without it letters like ş come out broken.
    if cfg!(target_os = "macos") && env::var_os("LANG").is_none() { all.push(("LANG", "en_US.UTF-8".into())) }
    all
}
fn me() -> Answer<String> {
    let me = env::current_exe().map_err(say(t("error.programPlace")))?;
    Ok(dunce::simplified(&me).to_string_lossy().into_owned())
}
fn door(app: &App, session: &Session) -> [(&'static str, String); 2] {
    [("BLOCKWEBAI_DOOR", format!("127.0.0.1:{}/mcp/{}", app.port, session.id)), ("BLOCKWEBAI_KEY", session.key.clone())]
}
/// Tells Claude Code where the session's tools are: this same program, started as `blockwebai mcp`.
pub fn line_file(app: &App, session: &Session) -> Answer<String> {
    let file = app.program.join("lines").join(format!("{}.json", session.id));
    std::fs::create_dir_all(file.parent().unwrap()).map_err(say(t("error.connectionFile")))?;
    let env: serde_json::Map<_, _> = door(app, session).into_iter().map(|(name, value)| (name.to_string(), json!(value))).collect();
    save_private(&file, &json!({ "mcpServers": { "blockbench": { "command": me()?, "args": ["mcp"], "env": env } } }).to_string()).map_err(say(t("error.connectionFile")))?;
    Ok(file.to_string_lossy().into_owned())
}

/// A line of the user's own settings in Codex, from above its first section.
fn codex_setting(name: &str) -> Option<String> {
    let folder = env::var_os("CODEX_HOME").map(PathBuf::from).or_else(|| Some(dirs::home_dir()?.join(".codex")))?;
    let text = std::fs::read_to_string(folder.join("config.toml")).ok()?;
    text.lines().take_while(|line| !line.trim_start().starts_with('[')).find_map(|line| {
        let (key, value) = line.split_once('=')?;
        let value = value.trim().trim_start_matches(['"', '\'']).split(['"', '\'']).next()?;
        (key.trim() == name && !value.is_empty()).then(|| value.to_string())
    })
}
pub fn codex_model() -> String {
    codex_setting("model").unwrap_or_default()
}
/// The model that the user has chosen in Codex, and enough thought: left alone, Codex takes as little as it can.
pub fn codex_choice() -> Vec<String> {
    let effort = codex_setting("model_reasoning_effort").filter(|effort| ["xhigh", "max", "ultra"].contains(&effort.as_str())).unwrap_or_else(|| "high".into());
    let mut all = vec![format!("model_reasoning_effort={}", toml(&effort))];
    for name in ["model", "cli_auth_credentials_store"] { all.extend(codex_setting(name).map(|value| format!("{name}={}", toml(&value)))) }
    all
}
/// Tells Codex where the session's tools are.
pub fn codex_line(app: &App, session: &Session) -> Answer<Vec<String>> {
    let env: Vec<String> = door(app, session).iter().map(|(name, value)| format!("{name}={}", toml(value))).collect();
    Ok([("command", toml(&me()?)), ("args", "['mcp']".into()), ("env", format!("{{{}}}", env.join(","))), ("default_tools_approval_mode", toml("approve")), ("startup_timeout_sec", "60".into()), ("tool_timeout_sec", "180".into())]
        .map(|(key, value)| format!("mcp_servers.blockbench.{key}={value}")).into())
}

/// Program and arguments for a session's terminal, for those who want to talk to the AI themselves.
pub fn command(kind: &str, app: &App, session: &Session) -> Answer<CommandBuilder> {
    let mut command = match kind {
        "claude" => {
            let mut command = CommandBuilder::new(installed("claude")?);
            // For this session alone. The user's own choice in Claude Code stays as it is.
            let model = app.model();
            if MODELS.contains(&model.as_str()) { command.args(["--model", &model]) }
            // Only our server: another Blockbench server the user has set up would talk to a different window.
            command.args(["--mcp-config", &line_file(app, session)?, "--strict-mcp-config", "--allowedTools", "mcp__blockbench", "--", START]);
            command
        }
        "codex" => {
            let program = installed("codex")?;
            let mut command = CommandBuilder::new(&program);
            // Here too only our server: the user may have set up another one, which talks to the Blockbench on the desktop.
            let others = ask(&program, &["mcp", "list", "--json"]).and_then(|(_, said)| serde_json::from_str::<Value>(&said[said.find('[')?..=said.rfind(']')?]).ok());
            let names = others.iter().flat_map(|all| all.as_array().into_iter().flatten()).filter_map(|one| one["name"].as_str());
            let mut lines: Vec<String> = names.filter(|name| !name.contains(['.', '='])).map(|name| format!("mcp_servers.{name}.enabled=false")).collect();
            lines.extend(codex_line(app, session)?.iter().map(|line| line.replacen(".blockbench.", ".blockwebai.", 1)));
            lines.extend(codex_choice());
            lines.push("project_doc_max_bytes=200000".into());
            for line in lines { command.args(["-c", &line]) }
            command.arg(START);
            command
        }
        "custom" => {
            let shell = app.shell();
            let mut command = CommandBuilder::new(&shell[0]);
            command.args(&shell[1..]);
            for (name, value) in door(app, session) { command.env(name, value) }
            command.env("BLOCKWEBAI", me()?);
            command
        }
        _ => return Err(t("error.unknownAi")),
    };
    command.cwd(&session.folder);
    dressed(&mut command);
    Ok(command)
}
/// Signing in and updating: the program's own commands, in a terminal the user can look into.
pub fn helper(app: &App, what: &str) -> Answer<CommandBuilder> {
    let maker = app.maker();
    let mut command = CommandBuilder::new(installed(maker)?);
    command.args(match (what, maker) { ("update", _) => vec!["update"], (_, "codex") => vec!["login"], _ => vec!["auth", "login"] });
    command.cwd(&app.program);
    dressed(&mut command);
    Ok(command)
}
fn dressed(command: &mut CommandBuilder) {
    for (name, value) in surroundings() { command.env(name, value) }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
}

/// Text from the terminal arrives cut anywhere, also inside a letter.
fn letters(rest: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(rest) {
            Ok(text) => {
                out += text;
                rest.clear();
                return out;
            }
            Err(error) => {
                let good = error.valid_up_to();
                out += std::str::from_utf8(&rest[..good]).unwrap();
                let Some(bad) = error.error_len() else {
                    rest.drain(..good);
                    return out;
                };
                out.push('\u{fffd}');
                rest.drain(..good + bad);
            }
        }
    }
}

/// Runs a program in a terminal that every window can look into. `id` is the session's, or "helper".
pub fn start(app: &Arc<App>, id: &str, place: &Arc<Mutex<Terminal>>, command: CommandBuilder, size: Size, ended: impl FnOnce(u32) + Send + 'static) -> Answer<()> {
    let trouble = || t("error.aiStart");
    let mut terminal = place.lock().unwrap();
    if terminal.running() { return Ok(()) }
    let pair = native_pty_system().openpty(size.into()).map_err(say(trouble()))?;
    let mut child = pair.slave.spawn_command(command).map_err(say(trouble()))?;
    drop(pair.slave);
    let mut output = pair.master.try_clone_reader().map_err(say(trouble()))?;
    let input = pair.master.take_writer().map_err(say(trouble()))?;
    terminal.line = Some(Line { master: pair.master, input, killer: child.clone_killer() });
    terminal.screen.clear();
    terminal.turn += 1;
    let turn = terminal.turn;
    app.push("terminal", json!({ "id": id, "clear": true }));
    drop(terminal);

    let (app, id, reading) = (app.clone(), id.to_string(), place.clone());
    std::thread::spawn(move || {
        let (mut chunk, mut rest) = ([0; 16384], vec![]);
        let mut asks = cfg!(windows);
        while let Ok(size @ 1..) = output.read(&mut chunk) {
            rest.extend_from_slice(&chunk[..size]);
            let mut text = letters(&mut rest);
            // Windows shows nothing before it has been told where the cursor stands. Perhaps no window is looking, so the
            // answer is ours, and the windows do not get to see the question: each would answer it too.
            if asks && let Some(at) = text.find(WHERE) {
                asks = false;
                text.replace_range(at..at + WHERE.len(), "");
                reading.lock().unwrap().write(b"\x1b[1;1R");
            }
            // Under the lock, so that a window that opens now misses nothing and gets nothing twice.
            let mut terminal = reading.lock().unwrap();
            terminal.screen += &text;
            if terminal.screen.len() > KEPT * 2 {
                let mut cut = terminal.screen.len() - KEPT;
                while !terminal.screen.is_char_boundary(cut) { cut += 1 }
                terminal.screen.drain(..cut);
            }
            app.push("terminal", json!({ "id": id, "data": text }));
        }
    });
    let place = place.clone();
    std::thread::spawn(move || {
        let code = child.wait().map_or(1, |status| status.exit_code());
        // Its last words are still on their way.
        std::thread::sleep(std::time::Duration::from_millis(200));
        {
            let mut terminal = place.lock().unwrap();
            if terminal.turn != turn { return }
            terminal.line = None;
        }
        ended(code);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn versions_are_read_from_what_programs_say() {
        assert_eq!(super::version_in("2.1.358 (Claude Code)"), Some([2, 1, 358]));
        assert_eq!(super::version_in("codex-cli 0.180.0\n"), Some([0, 180, 0]));
        assert_eq!(super::version_in("no idea"), None);
    }
    use super::letters;
    #[test]
    fn letters_survive_being_cut() {
        let mut rest = "aş".as_bytes()[..2].to_vec();
        assert_eq!(letters(&mut rest), "a");
        rest.push("ş".as_bytes()[1]);
        assert_eq!(letters(&mut rest), "ş");
        rest.extend([0xff, b'x']);
        assert_eq!(letters(&mut rest), "\u{fffd}x");
        assert!(rest.is_empty());
    }
}
