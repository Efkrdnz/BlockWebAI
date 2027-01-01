//! Talks to the user's own Claude Code without a terminal: `claude -p` with JSON lines in both directions. It is the
//! program its maker ships, unchanged, signed in by the user and counting towards their own plan.
use crate::{ai, app::App, session::Session, util::{Answer, now, say}};
use serde_json::{Value, json};
use std::{process::Stdio, sync::{Arc, Mutex}, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::{Child, ChildStdin, Command}, sync::mpsc, time::timeout};

/// Why nothing can go on, whatever the job.
#[derive(Clone, Debug, PartialEq)]
pub struct Trouble {
    /// missing, old, signin, limit, busy, model
    pub kind: &'static str,
    /// What the program itself said.
    pub text: String,
    /// When it is worth trying again, in milliseconds. 0: when the user has done something.
    pub until: u64,
}
impl Trouble {
    pub fn new(kind: &'static str, text: impl Into<String>, until: u64) -> Self {
        Trouble { kind, text: text.into(), until }
    }
}
pub enum Turn {
    Done(String),
    Trouble(Trouble),
    /// The program has ended, or this conversation cannot go on. With its last words.
    Lost(String),
}

pub struct Talk {
    child: Child,
    input: ChildStdin,
    events: mpsc::UnboundedReceiver<Value>,
    last_words: Arc<Mutex<String>>,
}

/// Longer than any single step of the engine or of thinking.
pub const SILENCE: Duration = Duration::from_secs(20 * 60);
pub const MINUTE: u64 = 60_000;

pub fn words(text: impl Into<String>) -> Value {
    json!({ "type": "text", "text": text.into() })
}

impl Talk {
    /// With a session: the AI that builds, with our tools and nothing else. Without: an eye that only looks and answers.
    pub fn start(app: &App, session: Option<&Session>, resume: &str) -> Answer<Talk> {
        let mut command = Command::new(ai::installed("claude")?);
        command.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--tools", ""]);
        let model = app.model();
        if ai::MODELS.contains(&model.as_str()) { command.args(["--model", &model]); }
        match session {
            Some(session) => {
                command.args(["--mcp-config", &ai::line_file(app, session)?, "--allowedTools", "mcp__blockbench"]);
                if !resume.is_empty() { command.args(["--resume", resume]); }
                command.current_dir(&session.folder);
            }
            None => {
                // An empty folder: no instructions of any project get in.
                let folder = app.program.join("look");
                std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
                command.arg("--no-session-persistence").current_dir(folder);
            }
        }
        for (name, value) in ai::surroundings() { command.env(name, value); }
        command.env_remove("CLAUDECODE").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let mut child = command.spawn().map_err(say(crate::lang::t("error.aiStart")))?;
        let (input, output, errors) = (child.stdin.take().unwrap(), child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let (news, events) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let mut lines = BufReader::new(output).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(event) = serde_json::from_str(&line) && news.send(event).is_err() { break }
            }
        });
        let last_words = Arc::new(Mutex::new(String::new()));
        let kept = last_words.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(errors).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() { *kept.lock().unwrap() = line.chars().take(300).collect() }
            }
        });
        Ok(Talk { child, input, events, last_words })
    }
    /// One message of the user, text and pictures.
    pub async fn say(&mut self, content: Vec<Value>) {
        let line = format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": content } }));
        // If it is gone, turn() finds out why.
        let _ = self.input.write_all(line.as_bytes()).await;
        let _ = self.input.flush().await;
    }
    /// Listens until the AI has said its last word to the message before.
    pub async fn turn(&mut self, session: Option<&Session>) -> Turn {
        let (mut error, mut resets) = (String::new(), 0);
        loop {
            let event = match timeout(SILENCE, self.events.recv()).await {
                Ok(Some(event)) => event,
                Ok(None) => {
                    let _ = timeout(Duration::from_secs(2), self.child.wait()).await;
                    return Turn::Lost(self.last_words.lock().unwrap().clone());
                }
                Err(_) => return Turn::Lost("silent".into()),
            };
            match event["type"].as_str().unwrap_or("") {
                "system" if event["subtype"] == "init" => {
                    if let Some(session) = session {
                        session.began_talk(event["session_id"].as_str().unwrap_or(""), event["model"].as_str().unwrap_or(""));
                        let line = event["mcp_servers"].as_array().into_iter().flatten().find(|server| server["name"] == "blockbench");
                        if line.is_some_and(|line| line["status"] == "failed") { return Turn::Lost("@problem.tools".into()) }
                    }
                }
                "rate_limit_event" if event["rate_limit_info"]["status"] == "rejected" => resets = event["rate_limit_info"]["resetsAt"].as_u64().unwrap_or(0) * 1000,
                "assistant" => {
                    if let Some(kind) = event["error"].as_str() { error = kind.into() }
                    if let Some(session) = session && event["parent_tool_use_id"].is_null() {
                        for part in event["message"]["content"].as_array().into_iter().flatten().filter(|_| error.is_empty()) {
                            if let Some(text) = part["text"].as_str() { session.log("said", text) }
                        }
                    }
                }
                "result" => {
                    let text = event["result"].as_str().unwrap_or("").to_string();
                    if event["is_error"] != true { return Turn::Done(text) }
                    let words = if text.is_empty() { self.last_words.lock().unwrap().clone() } else { text };
                    return trouble(&error, &words, resets).map_or(Turn::Lost(words), Turn::Trouble);
                }
                _ => {}
            }
        }
    }
}
#[cfg(windows)]
impl Drop for Talk {
    /// `claude` may be a script there, and what it has started would live on.
    fn drop(&mut self) {
        use std::os::windows::process::CommandExt;
        if let Some(id) = self.child.id() { let _ = std::process::Command::new("taskkill").args(["/T", "/F", "/PID", &id.to_string()]).creation_flags(0x0800_0000).spawn(); }
    }
}

/// What a failed answer means. `kind` as Claude Code names it, `text` as it says it to a person.
fn trouble(kind: &str, text: &str, resets: u64) -> Option<Trouble> {
    let small = text.to_lowercase();
    Some(match kind {
        "authentication_failed" | "oauth_org_not_allowed" | "account_on_hold" => Trouble::new("signin", text, 0),
        _ if small.contains("/login") => Trouble::new("signin", text, 0),
        "rate_limit" | "billing_error" => Trouble::new("limit", text, if resets > now() { resets } else { now() + 15 * MINUTE }),
        _ if small.contains("hit your") && small.contains("limit") => Trouble::new("limit", text, if resets > now() { resets } else { now() + 15 * MINUTE }),
        "model_not_found" => Trouble::new("model", text, 0),
        "overloaded" | "server_error" => Trouble::new("busy", text, now() + MINUTE),
        _ if small.contains("connection error") || small.contains("unable to connect") || small.contains("fetch failed") => Trouble::new("busy", text, now() + MINUTE),
        _ => return None,
    })
}

/// The first JSON object in an answer, whatever stands around it.
pub fn object(text: &str) -> Option<Value> {
    text.match_indices('{').take(20).find_map(|(at, _)| serde_json::Deserializer::from_str(&text[at..]).into_iter::<Value>().next()?.ok().filter(Value::is_object))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn troubles_are_told_apart() {
        let kind = |kind: &str, text: &str| trouble(kind, text, 0).map(|trouble| trouble.kind);
        assert_eq!(kind("authentication_failed", "Not logged in · Please run /login"), Some("signin"));
        assert_eq!(kind("", "Invalid API key · Please run /login"), Some("signin"));
        assert_eq!(kind("rate_limit", "You've hit your session limit · resets 3pm"), Some("limit"));
        assert_eq!(kind("", "You've hit your weekly limit"), Some("limit"));
        assert_eq!(kind("overloaded", "Overloaded"), Some("busy"));
        assert_eq!(kind("", "No conversation found with session ID"), None);
        assert_eq!(trouble("rate_limit", "", u64::MAX).unwrap().until, u64::MAX);
    }
    #[test]
    fn an_answer_is_found_between_words() {
        assert_eq!(object("Here: {not} ```json\n{\"good\": true}\n``` ok").unwrap()["good"], true);
        assert!(object("nothing").is_none());
    }
}
