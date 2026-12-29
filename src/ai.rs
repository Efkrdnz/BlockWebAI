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
const START: &str = "Read the task on the desk with desk_task and begin.";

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
pub fn programs(app: &App) -> Value {
    let version = |name| find(name).and_then(|file| VERSIONS.lock().unwrap().get(&file).copied());
    let shown = |name| version(name).map(|[a, b, c]| format!("{a}.{b}.{c}"));
    json!({
        "claude": find("claude").is_some(), "codex": find("codex").is_some(), "custom": app.shell().join(" "),
        "versions": { "claude": shown("claude"), "codex": shown("codex") }, "old": version("claude").is_some_and(|version| version < CURRENT),
    })
}
/// TOML literal string: no escapes, which keeps Windows paths and cmd.exe out of trouble.
fn toml(value: &str) -> String {
    format!("'{}'", value.replace('\'', ""))
}

/// Program and arguments for one session. Its tools come from this same program, started as `blockwebai mcp`.
pub fn command(kind: &str, app: &App, session: &Session) -> Answer<CommandBuilder> {
    let me = env::current_exe().map_err(say(t("error.programPlace")))?;
    let me = dunce::simplified(&me).to_string_lossy().into_owned();
    let door = [("BLOCKWEBAI_DOOR", format!("127.0.0.1:{}/mcp/{}", app.port, session.slot)), ("BLOCKWEBAI_KEY", session.key.clone())];
    let program = |name: &str| find(name).ok_or_else(|| lang::with("error.aiMissing", "name", name));
    let mut command = match kind {
        "claude" => {
            let file = app.program.join(format!("mcp-{}.json", session.slot));
            let env: serde_json::Map<_, _> = door.iter().map(|(name, value)| (name.to_string(), json!(value))).collect();
            save_private(&file, &json!({ "mcpServers": { "blockbench": { "command": me, "args": ["mcp"], "env": env } } }).to_string()).map_err(say(t("error.connectionFile")))?;
            let mut command = CommandBuilder::new(program("claude")?);
            // Only our server: another Blockbench server the user has set up would talk to a different window.
            // For this session alone. The user's own choice in Claude Code stays as it is.
            let model = app.model();
            if MODELS.contains(&model.as_str()) { command.args(["--model", &model]) }
            command.args(["--mcp-config", &file.to_string_lossy(), "--strict-mcp-config", "--allowedTools", "mcp__blockbench", "--", START]);
            command
        }
        "codex" => {
            let mut command = CommandBuilder::new(program("codex")?);
            let env: Vec<String> = door.iter().map(|(name, value)| format!("{name}={}", toml(value))).collect();
            for (key, value) in [("command", toml(&me)), ("args", "['mcp']".into()), ("env", format!("{{{}}}", env.join(","))), ("default_tools_approval_mode", toml("approve")), ("tool_timeout_sec", "180".into())] {
                command.args(["-c".into(), format!("mcp_servers.blockbench.{key}={value}")]);
            }
            command.arg(START);
            command
        }
        "custom" => {
            let shell = app.shell();
            let mut command = CommandBuilder::new(&shell[0]);
            command.args(&shell[1..]);
            for (name, value) in &door { command.env(name, value) }
            command.env("BLOCKWEBAI", &me);
            command
        }
        _ => return Err(t("error.unknownAi")),
    };
    command.cwd(&session.folder);
    // Claude Code and Codex may need Node, which lies where only the terminal looks.
    if !cfg!(windows) && let Ok(path) = env::join_paths(FOLDERS.iter()) { command.env("PATH", path) }
    // Finder tells nobody the language, and without it letters like ş come out broken.
    if cfg!(target_os = "macos") && env::var_os("LANG").is_none() { command.env("LANG", "en_US.UTF-8") }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    Ok(command)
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

pub fn start(session: &Arc<Session>, command: CommandBuilder, size: Size, ended: impl FnOnce(u32) + Send + 'static) -> Answer<()> {
    let trouble = || t("error.aiStart");
    let mut terminal = session.terminal.lock().unwrap();
    if terminal.running() { return Ok(()) }
    let pair = native_pty_system().openpty(size.into()).map_err(say(trouble()))?;
    let mut child = pair.slave.spawn_command(command).map_err(say(trouble()))?;
    drop(pair.slave);
    let mut output = pair.master.try_clone_reader().map_err(say(trouble()))?;
    let input = pair.master.take_writer().map_err(say(trouble()))?;
    terminal.line = Some(Line { master: pair.master, input, killer: child.clone_killer() });
    terminal.screen.clear();
    session.app.push("terminal", json!({ "slot": session.slot, "clear": true }));
    drop(terminal);

    let reading = session.clone();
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
                reading.terminal.lock().unwrap().write(b"\x1b[1;1R");
            }
            // Under the lock, so that a window that opens now misses nothing and gets nothing twice.
            let mut terminal = reading.terminal.lock().unwrap();
            terminal.screen += &text;
            if terminal.screen.len() > KEPT * 2 {
                let mut cut = terminal.screen.len() - KEPT;
                while !terminal.screen.is_char_boundary(cut) { cut += 1 }
                terminal.screen.drain(..cut);
            }
            reading.app.push("terminal", json!({ "slot": reading.slot, "data": text }));
        }
    });
    let session = session.clone();
    std::thread::spawn(move || {
        let code = child.wait().map_or(1, |status| status.exit_code());
        // Its last words are still on their way.
        std::thread::sleep(std::time::Duration::from_millis(200));
        session.terminal.lock().unwrap().line = None;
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
