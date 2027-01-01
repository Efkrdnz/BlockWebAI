//! Talks to the user's own Codex without a terminal: `codex exec --json`, once for every message. It is the program its
//! maker ships, unchanged, signed in by the user and counting towards their own ChatGPT plan.
use crate::{ai, app::App, claude::{MINUTE, SILENCE, Trouble, Turn}, session::Session, util::{Answer, from_url, now, say}};
use serde_json::Value;
use std::{path::PathBuf, process::Stdio, sync::{Mutex, atomic::{AtomicU32, Ordering::Relaxed}}, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, process::{Child, Command}, time::timeout};

pub struct Talk {
    program: PathBuf,
    folder: PathBuf,
    /// The pictures of the last message. Codex reads them from files.
    pictures: PathBuf,
    args: Vec<String>,
    id: String,
    keep: bool,
    running: Option<Child>,
}

/// What a person who programs wants from Codex and a modeller does not: every one of them only draws attention away.
const WITHOUT: [&str; 16] = ["shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "multi_agent_v2", "browser_use", "computer_use", "in_app_browser", "image_generation", "goals", "hooks", "memories", "sleep_tool", "tool_suggest", "web_search_request"];

/// The switches this version of Codex knows. It refuses to start when it is given one that it does not.
fn switches(program: &PathBuf) -> Vec<String> {
    static KNOWN: Mutex<Option<(PathBuf, Vec<String>)>> = Mutex::new(None);
    let mut known = KNOWN.lock().unwrap();
    if let Some((of, all)) = &*known && of == program { return all.clone() }
    let Some(said) = ai::ask(program, &["features", "list"]) else { return vec![] };
    let all: Vec<String> = said.1.lines().filter_map(|line| line.split_whitespace().next()).filter(|name| WITHOUT.contains(name)).map(|name| format!("features.{name}=false")).collect();
    if !all.is_empty() { *known = Some((program.clone(), all.clone())) }
    all
}

impl Talk {
    /// With a session: the AI that builds. Without: an eye that only looks and answers.
    pub fn start(app: &App, session: Option<&Session>, resume: &str) -> Answer<Talk> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let program = ai::installed("codex")?;
        let mut args: Vec<String> = ["--json", "--skip-git-repo-check", "--ignore-user-config"].map(Into::into).into();
        let mut set = |line: String| args.extend(["-c".into(), line]);
        // Nobody is asked, and nothing but our tools can be reached: no files, no shell, no web.
        for line in ["sandbox_mode=\"read-only\"", "approval_policy=\"never\"", "web_search=\"disabled\"", "project_doc_max_bytes=200000"] { set(line.into()) }
        for line in switches(&program) { set(line) }
        for line in ai::codex_choice() { set(line) }
        let folder = match session {
            Some(session) => {
                for line in ai::codex_line(app, session)? { set(line) }
                set("mcp_servers.blockbench.required=true".into());
                session.folder.clone()
            }
            None => app.program.join("look"),
        };
        if session.is_none() { args.push("--ephemeral".into()) }
        std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let pictures = app.program.join("shown").join(NEXT.fetch_add(1, Relaxed).to_string());
        Ok(Talk { program, folder, pictures, args, id: resume.into(), keep: session.is_some(), running: None })
    }
    /// One message of the user. Codex takes all pictures at once, before the words, so the words count them.
    pub async fn say(&mut self, content: Vec<Value>) {
        let _ = std::fs::remove_dir_all(&self.pictures);
        let (mut said, mut files) = (vec![], vec![]);
        for part in &content {
            if let Some(text) = part["text"].as_str() {
                said.push(text.to_string());
                continue;
            }
            let source = &part["source"];
            let kind = source["media_type"].as_str().unwrap_or("image/png");
            let Some(bytes) = source["data"].as_str().and_then(|data| from_url(&format!("data:{kind};base64,{data}"))) else { continue };
            let file = self.pictures.join(format!("{}.{}", files.len() + 1, kind.trim_start_matches("image/")));
            if std::fs::create_dir_all(&self.pictures).and_then(|()| std::fs::write(&file, bytes)).is_err() { continue }
            files.push(file);
            said.push(format!("[Image #{}]", files.len()));
        }
        let mut command = Command::new(&self.program);
        command.arg("exec");
        if !self.id.is_empty() { command.args(["resume", &self.id]); }
        for file in files { command.arg("-i").arg(file); }
        command.args(&self.args).arg("-").current_dir(&self.folder);
        for (name, value) in ai::surroundings() { command.env(name, value); }
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        self.stop();
        let Ok(mut child) = command.spawn().map_err(say(String::new())) else { return };
        let mut input = child.stdin.take().unwrap();
        // If it is gone, turn() finds out why.
        let _ = input.write_all(said.join("\n").as_bytes()).await;
        drop(input);
        self.running = Some(child);
    }
    /// Listens until the AI has said its last word to the message before.
    pub async fn turn(&mut self, session: Option<&Session>) -> Turn {
        let Some(mut child) = self.running.take() else { return Turn::Lost(String::new()) };
        let (mut lines, mut errors) = (BufReader::new(child.stdout.take().unwrap()).lines(), child.stderr.take().unwrap());
        let complaints = tokio::spawn(async move {
            let mut text = vec![];
            let _ = errors.read_to_end(&mut text).await;
            String::from_utf8_lossy(&text).lines().filter(|line| !line.trim().is_empty() && !line.starts_with("Warning:")).next_back().unwrap_or("").chars().take(300).collect::<String>()
        });
        self.running = Some(child);
        let mut last = String::new();
        loop {
            let line = match timeout(SILENCE, lines.next_line()).await {
                Ok(Ok(Some(line))) => line,
                Ok(_) => break,
                Err(_) => return Turn::Lost("silent".into()),
            };
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            match event["type"].as_str().unwrap_or("") {
                "thread.started" => {
                    let id = event["thread_id"].as_str().unwrap_or("");
                    if self.keep { self.id = id.into() }
                    if let Some(session) = session { session.began_talk(&format!("codex:{id}"), &ai::codex_model()) }
                }
                "item.completed" if event["item"]["type"] == "agent_message" => {
                    last = event["item"]["text"].as_str().unwrap_or("").into();
                    if let Some(session) = session && !last.is_empty() { session.log("said", last.clone()) }
                }
                "turn.completed" => return Turn::Done(last),
                "turn.failed" => {
                    let words = event["error"]["message"].as_str().unwrap_or("").to_string();
                    return trouble(&words).map_or(Turn::Lost(words), Turn::Trouble);
                }
                _ => {}
            }
        }
        let words = timeout(Duration::from_secs(2), complaints).await.ok().and_then(Result::ok).unwrap_or_default();
        if words.contains("required MCP servers") { return Turn::Lost("@problem.tools".into()) }
        trouble(&words).map_or(Turn::Lost(words), Turn::Trouble)
    }
    fn stop(&mut self) {
        let Some(mut child) = self.running.take() else { return };
        // `codex` may be a script, and what it has started would live on.
        #[cfg(windows)]
        if let Some(id) = child.id() {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill").args(["/T", "/F", "/PID", &id.to_string()]).creation_flags(0x0800_0000).spawn();
            return;
        }
        let _ = child.start_kill();
    }
}
impl Drop for Talk {
    fn drop(&mut self) {
        self.stop();
        let _ = std::fs::remove_dir_all(&self.pictures);
    }
}

/// What a failed answer means, by what Codex says to a person. It names no kinds.
fn trouble(text: &str) -> Option<Trouble> {
    let small = text.to_lowercase().replace('’', "'");
    let has = |any: &[&str]| any.iter().any(|words| small.contains(words));
    Some(if has(&["usage limit", "quota", "out of credits", "spend cap"]) {
        Trouble::new("limit", text, now() + 15 * MINUTE)
    } else if has(&["401 unauthorized", "not logged in", "codex login", "log in again", "sign in again", "refresh token", "access token"]) {
        Trouble::new("signin", text, 0)
    } else if has(&["newer version of codex", "upgrade to the latest"]) {
        Trouble::new("old", ai::version_of("codex").unwrap_or_default(), 0)
    } else if small.contains("model") && has(&["not supported", "does not exist", "not found", "no access", "not have access"]) {
        Trouble::new("model", text, 0)
    } else if has(&["at capacity", "overloaded", "429", "500 internal", "502", "503", "504", "stream disconnected", "error sending request", "timed out", "timeout", "connection"]) {
        Trouble::new("busy", text, now() + MINUTE)
    } else {
        return None;
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn troubles_are_told_apart() {
        let kind = |text: &str| super::trouble(text).map(|trouble| trouble.kind);
        assert_eq!(kind("You’ve hit your usage limit. Upgrade to Pro, or try again at 4:04 PM."), Some("limit"));
        assert_eq!(kind("unexpected status 401 Unauthorized: Invalid token, url: https://x/v1/responses"), Some("signin"));
        assert_eq!(kind("The 'gpt-7' model requires a newer version of Codex. Please upgrade"), Some("old"));
        assert_eq!(kind("The 'gpt-7' model is not supported when using Codex with a ChatGPT account."), Some("model"));
        assert_eq!(kind("stream disconnected before completion: error sending request"), Some("busy"));
        assert_eq!(kind("thread/resume failed: no rollout found for thread id 01a2"), None);
    }
}
