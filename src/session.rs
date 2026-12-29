//! One place at the desk: a Blockbench, an AI, and what has passed between them and the user.
use crate::{ai::{self, Size, Terminal}, app::App, frame::Frame, lang::{self, t}, store::{Desk, DeskData, Entry, History, LogLine, Note, STAGES, Waiting, Work, rank}, util::{Answer, from_url, hash, now, save, secret, to_base64}};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::HashSet, fs, path::PathBuf, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering::SeqCst}}, time::Duration};
use tokio::{sync::Notify, time::{Instant, sleep, sleep_until, timeout}};

/// Tools that belong to a later stage. Everything else is free from the start.
fn later(tool: &str) -> Option<&'static str> {
    match tool {
        "bb_paint" | "bb_skin" => Some("texture"),
        "bb_animate" | "bb_keys" | "bb_effect" => Some("animation"),
        _ => None,
    }
}
const QUIET: Duration = Duration::from_millis(1200);
const LONGEST: Duration = Duration::from_secs(9);

#[derive(Clone, Serialize)]
pub struct HostName {
    pub page: String,
    pub name: String,
}
/// The browser window that runs this session's Blockbench.
struct Host {
    name: HostName,
    key: String,
    frame: Option<Arc<Frame>>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Live {
    blockbench: &'static str,
    connected: bool,
    ai: &'static str,
    tool: Option<Value>,
    facts: Value,
    selection: Value,
    /// The clip that moves in the window, true for textures alone.
    playing: Value,
    paused: bool,
    problem: Option<String>,
    host: Option<HostName>,
    calls: u32,
    user_edits: u32,
}
struct Dirty {
    since: Instant,
    last: Instant,
    by: String,
    label: String,
}

pub struct Session {
    pub app: Arc<App>,
    pub slot: String,
    pub folder: PathBuf,
    /// For this session's AI, for as long as the program runs.
    pub key: String,
    history: Mutex<History>,
    live: Mutex<Live>,
    host: Mutex<Option<Host>>,
    pub terminal: Mutex<Terminal>,
    dirty: Mutex<Option<Dirty>>,
    stirred: Notify,
    keeping: tokio::sync::Mutex<()>,
    unread: Mutex<Vec<String>>,
    closed: AtomicBool,
    /// The task as the AI knows it.
    told: Mutex<Option<String>>,
}

fn text(content: impl Into<String>, bad: bool) -> Value {
    let mut answer = json!({ "content": [{ "type": "text", "text": content.into() }] });
    if bad { answer["isError"] = true.into() }
    answer
}
/// What went into the history, not when it was written.
fn fingerprint(content: &str) -> String {
    let Ok(mut model) = serde_json::from_str::<Value>(content) else { return hash(content) };
    if let Some(meta) = model.get_mut("meta").and_then(Value::as_object_mut) {
        meta.remove("creation_time");
        meta.remove("backup");
    }
    hash(model.to_string())
}
fn number(facts: &Value, name: &str) -> u32 {
    facts[name].as_u64().unwrap_or(0) as u32
}

impl Session {
    pub fn open(app: &Arc<App>, desk: &Desk, slot: &str) -> Answer<Arc<Session>> {
        let folder = desk.folder.join(format!("session-{slot}"));
        let history = History::open(folder.join("history"))?;
        let session = Arc::new(Session {
            app: app.clone(), slot: slot.into(), folder, key: secret(), history: Mutex::new(history),
            live: Mutex::new(Live { blockbench: "none", connected: false, ai: "off", tool: None, facts: Value::Null, selection: json!([]), playing: Value::Null, paused: false, problem: None, host: None, calls: 0, user_edits: 0 }),
            host: Mutex::new(None), terminal: Mutex::default(), dirty: Mutex::new(None), stirred: Notify::new(), keeping: Default::default(), unread: Mutex::default(), closed: AtomicBool::new(false), told: Mutex::default(),
        });
        tokio::spawn(session.clone().keeper());
        Ok(session)
    }

    /// The desk while it is open. Never call it with one of the session's own locks held.
    fn desk<T>(&self, run: impl FnOnce(&mut Desk) -> T) -> Answer<T> {
        self.app.desk.lock().unwrap().as_mut().map(run).ok_or_else(|| t("error.deskClosed"))
    }
    fn work<T>(&self, run: impl FnOnce(&mut Work) -> T) -> Answer<T> {
        self.desk(|desk| run(desk.work(&self.slot)))
    }
    pub fn state(&self, desk: &DeskData, work: &Work) -> Value {
        let mut state = serde_json::to_value(work).unwrap();
        state["live"] = serde_json::to_value(&*self.live.lock().unwrap()).unwrap();
        state["live"]["knows"] = (self.told.lock().unwrap().as_ref() == Some(&desk.brief)).into();
        state["history"] = serde_json::to_value(&self.history.lock().unwrap().entries).unwrap();
        state["folder"] = self.folder.to_string_lossy().into();
        state
    }
    pub fn changed(&self) {
        if self.closed.load(SeqCst) { return }
        let Ok((desk, work)) = self.desk(|desk| (desk.data.clone(), desk.work(&self.slot).clone())) else { return };
        self.app.push("session", json!({ "slot": self.slot, "session": self.state(&desk, &work) }));
    }
    /// For the user: what happened, newest last.
    fn log(&self, kind: &str, text: impl Into<String>) {
        let line = LogLine { at: now(), kind: kind.into(), text: text.into() };
        let _ = self.work(|work| {
            work.log.push(line);
            let extra = work.log.len().saturating_sub(200);
            work.log.drain(..extra);
        });
    }
    /// Told to the AI with its next tool answer, and kept for desk_task.
    fn note(&self, text: impl Into<String>) {
        let text = text.into();
        self.unread.lock().unwrap().push(text.clone());
        let _ = self.work(|work| {
            work.notes.push(Note { at: now(), text });
            let extra = work.notes.len().saturating_sub(20);
            work.notes.drain(..extra);
        });
    }
    fn save_desk(&self) {
        if let Ok(Err(problem)) = self.desk(Desk::save) { eprintln!("[desk] {problem}") }
    }

    // ---- Blockbench, in whichever window it runs

    fn frame(&self) -> Option<Arc<Frame>> {
        self.host.lock().unwrap().as_ref()?.frame.clone()
    }
    pub async fn act(&self, act: &str, args: Value) -> Answer {
        self.frame().ok_or_else(|| t("error.blockbenchClosed"))?.ask(json!({ "act": act, "args": args }), Duration::from_secs(40)).await
    }
    pub fn hosted_by(&self, page: &str) -> bool {
        self.host.lock().unwrap().as_ref().is_some_and(|host| host.name.page == page)
    }
    pub fn hosting(&self, key: &str) -> bool {
        self.host.lock().unwrap().as_ref().is_some_and(|host| crate::util::same(&host.key, key))
    }
    /// Gives this session's Blockbench to a window. Whoever had it before is put away first, with the model saved.
    pub async fn give(&self, to: HostName) -> String {
        self.put_away().await;
        let key = secret();
        *self.host.lock().unwrap() = Some(Host { name: to.clone(), key: key.clone(), frame: None });
        {
            let mut live = self.live.lock().unwrap();
            live.host = Some(to);
            live.blockbench = "starting";
            live.problem = None;
        }
        self.changed();
        key
    }
    pub async fn put_away(&self) {
        let _ = timeout(Duration::from_secs(8), self.keep(None, None)).await;
        self.lost(None);
    }
    /// The window is gone. With a frame: only if it is still that one.
    pub fn lost(&self, frame: Option<&Arc<Frame>>) {
        {
            let mut host = self.host.lock().unwrap();
            if let Some(frame) = frame && !host.as_ref().and_then(|host| host.frame.as_ref()).is_some_and(|now| Arc::ptr_eq(now, frame)) { return }
            match host.take() {
                Some(Host { frame: Some(frame), .. }) => frame.close(),
                Some(_) => {}
                None => return,
            }
        }
        {
            let mut live = self.live.lock().unwrap();
            live.blockbench = "none";
            live.connected = false;
            live.host = None;
            live.selection = json!([]);
            live.playing = Value::Null;
        }
        self.changed();
    }
    /// A Blockbench has started in the window that was given the key. The open model goes into it.
    pub async fn arrived(self: &Arc<Self>, key: &str, frame: &Arc<Frame>) -> Answer<()> {
        {
            let mut host = self.host.lock().unwrap();
            let host = host.as_mut().filter(|host| crate::util::same(&host.key, key)).ok_or_else(|| t("error.keyOver"))?;
            if host.frame.is_some() { return Err(t("error.alreadyConnected")) }
            host.frame = Some(frame.clone());
        }
        let roots = [self.folder.clone(), self.desk(|desk| desk.refs())?].map(|path| crate::door::outside(&path));
        frame.send(json!({ "start": { "roots": roots } }));
        let result = async {
            self.act("clean", json!([true])).await?;
            let mut facts = Value::Null;
            if let Ok(content) = fs::read_to_string(self.folder.join("model.bbmodel")) {
                facts = self.act("load", json!([{ "name": "model", "content": content }])).await?;
                self.dress().await;
                let _ = self.act("frame", json!([])).await;
            }
            let paused = self.live.lock().unwrap().paused;
            self.act("pause", json!([paused])).await?;
            Answer::Ok(facts)
        }.await;
        {
            let mut live = self.live.lock().unwrap();
            match &result {
                Ok(facts) => {
                    live.blockbench = "ready";
                    live.connected = true;
                    live.facts = facts.clone();
                }
                Err(problem) => {
                    live.blockbench = "failed";
                    live.problem = Some(problem.clone());
                }
            }
        }
        self.changed();
        result.map(drop)
    }
    /// News from Blockbench.
    pub async fn heard(self: &Arc<Self>, event: &str, data: Value) {
        match event {
            "selection" => self.live.lock().unwrap().selection = data,
            "playing" => self.live.lock().unwrap().playing = data,
            "project" => {
                let new = {
                    let mut live = self.live.lock().unwrap();
                    if live.blockbench != "ready" { return }
                    let new = !data.is_null() && data["uuid"] != live.facts["uuid"];
                    live.facts = data;
                    new
                };
                if new { self.dress().await }
            }
            "change" => {
                let label = data["label"].as_str().unwrap_or("@past.change").to_string();
                let user = data["actor"] == "user";
                {
                    let mut live = self.live.lock().unwrap();
                    if user { live.user_edits += 1 }
                    if live.facts.is_object() { live.facts["rev"] = data["rev"].clone() }
                }
                self.soil(if user { "user" } else { "ai" }, label);
            }
            _ => return,
        }
        self.changed();
    }
    /// While the shape is being judged, colours only get in the way.
    async fn dress(&self) {
        let Ok(clay) = self.work(|work| work.stage == "shape") else { return };
        let _ = self.act("dress", json!([clay])).await;
    }

    // ---- history

    fn soil(&self, by: &str, label: impl Into<String>) {
        let now = Instant::now();
        let mut dirty = self.dirty.lock().unwrap();
        let since = dirty.as_ref().map_or(now, |old| old.since);
        *dirty = Some(Dirty { since, last: now, by: by.into(), label: label.into() });
        self.stirred.notify_one();
    }
    /// Writes the model down a moment after the last change, and now and then while changes keep coming.
    async fn keeper(self: Arc<Self>) {
        while !self.closed.load(SeqCst) {
            let due = self.dirty.lock().unwrap().as_ref().map(|dirty| (dirty.last + QUIET).min(dirty.since + LONGEST));
            match due {
                None => self.stirred.notified().await,
                Some(at) if at > Instant::now() => sleep_until(at).await,
                Some(_) => drop(self.keep(None, None).await),
            }
        }
    }
    /// Writes the model down if it changed since the last time.
    async fn keep(&self, handed_in: Option<&str>, approved: Option<&str>) -> Option<Entry> {
        let _one = self.keeping.lock().await;
        let cause = self.dirty.lock().unwrap().take();
        if self.live.lock().unwrap().blockbench != "ready" { return None }
        let now = self.act("compile", json!([])).await.ok()?;
        let facts = now["facts"].clone();
        if number(&facts, "cubes") == 0 { return None }
        let content = now["content"].as_str()?;
        let print = fingerprint(content);
        {
            let mut live = self.live.lock().unwrap();
            live.facts = facts.clone();
        }
        let known = {
            let mut history = self.history.lock().unwrap();
            match history.entries.last_mut().filter(|last| last.print == print) {
                Some(last) => {
                    if let Some(stage) = handed_in { last.handed_in = Some(stage.into()) }
                    if let Some(stage) = approved { (last.approved, last.keep) = (Some(stage.into()), true) }
                    let last = last.clone();
                    if handed_in.or(approved).is_some() { let _ = history.save(); }
                    Some(last)
                }
                None => None,
            }
        };
        if known.is_some() {
            self.changed();
            return known;
        }
        let picture = self.act("render", json!([{ "yaws": [35], "pitch": 20, "size": 320 }])).await.ok().and_then(|urls| from_url(urls[0].as_str()?));
        let (by, label) = cause.map_or(("ai".into(), "@past.change".into()), |cause| (cause.by, cause.label));
        let entry = Entry {
            n: 0, at: 0, file: String::new(), picture: None, by, label: label.strip_prefix("AI: ").unwrap_or(&label).into(), stage: self.work(|work| work.stage.clone()).ok()?,
            cubes: number(&facts, "cubes"), textures: number(&facts, "textures"), animations: number(&facts, "animations"), print,
            handed_in: handed_in.map(Into::into), approved: approved.map(Into::into), keep: approved.is_some(),
        };
        let added = self.history.lock().unwrap().add(entry, content, picture);
        if let Err(error) = save(&self.folder.join("model.bbmodel"), content) { eprintln!("[desk] {error}") }
        let _ = self.act("markSaved", json!([])).await;
        self.changed();
        added.inspect_err(|problem| eprintln!("[desk] {problem}")).ok()
    }
    pub async fn restore(&self, n: u32) -> Answer<()> {
        self.keep(None, None).await;
        let (old, content) = self.history.lock().unwrap().get(n)?;
        let facts = self.act("load", json!([{ "name": "model", "content": content }])).await?;
        self.live.lock().unwrap().facts = facts;
        self.work(|work| {
            work.stage = old.stage.clone();
            // Going back before an approval takes that approval back too.
            for stage in &STAGES[rank(&old.stage)..] { work.approved.remove(*stage); }
            work.waiting = None;
        })?;
        self.dress().await;
        let _ = self.act("frame", json!([])).await;
        self.note(format!("They went back to an earlier version of the model (no. {n}, \"{}\", stage {}). Everything after it is gone. Read the model again with bb_context before you change anything.", old.label, old.stage));
        self.log("back", format!("Back to version {n}: {}", old.label));
        self.soil("user", format!("@past.back|{n}"));
        self.keep(None, None).await;
        self.save_desk();
        self.changed();
        Ok(())
    }
    /// The finished model as a file.
    pub async fn model(&self) -> Answer<Vec<u8>> {
        self.keep(None, None).await;
        fs::read(self.folder.join("model.bbmodel")).map_err(|_| t("error.noModel"))
    }

    // ---- called by this session's AI

    /// Every tool call passes here, so that the desk knows what is happening and holds the order of approval.
    pub async fn call(self: &Arc<Self>, name: &str, args: Value, writes: bool) -> Value {
        match name {
            "desk_task" => return self.task().unwrap_or_else(|problem| text(problem, true)),
            "desk_references" => return self.references(args["ref"].as_str()).unwrap_or_else(|problem| text(problem, true)),
            "desk_submit" => return self.submit(&args).await.unwrap_or_else(|problem| text(problem, true)),
            _ => {}
        }
        let gate = self.desk(|desk| {
            let in_order = desk.data.in_order;
            let work = desk.work(&self.slot);
            if writes && let Some(waiting) = &work.waiting {
                return Err(format!("The user is looking at the {} you handed in. Nothing may change until they answer. End your turn; their answer comes as the next message.", waiting.stage));
            }
            match later(name) {
                Some(stage) if in_order && rank(stage) > rank(&work.stage) => Err(format!("{name} belongs to the {stage} stage, and the user approves in order. The work is in the {} stage: finish it, look at it, hand it in with desk_submit and end your turn.", work.stage)),
                _ => Ok(()),
            }
        });
        match gate {
            Ok(Ok(())) => {}
            Ok(Err(refusal)) => return text(refusal, true),
            Err(_) => return text("The user has closed this desk. Stop here.", true),
        }
        // Right after the start, or while the page is being reloaded.
        for _ in 0..80 {
            if self.live.lock().unwrap().blockbench == "ready" { break }
            sleep(Duration::from_millis(100)).await;
        }
        let Some(frame) = self.frame() else {
            return text("Blockbench is not open. It runs in the BlockWebAI page: ask the user to open that page, then try again.", true);
        };
        let label = args["label"].as_str().map(str::to_string);
        {
            let mut live = self.live.lock().unwrap();
            live.tool = Some(json!({ "name": name, "label": label, "since": now() }));
            if live.ai == "off" { live.ai = "outside" }
        }
        self.changed();
        let result = frame.ask(json!({ "call": { "name": name, "args": args } }), Duration::from_secs(170)).await;
        let ok = result.as_ref().is_ok_and(|result| result["isError"] != true);
        {
            let mut live = self.live.lock().unwrap();
            live.tool = None;
            live.calls += 1;
        }
        if writes && ok { self.soil("ai", label.filter(|label| !label.is_empty()).unwrap_or_else(|| format!("@step.{name}"))) }
        self.changed();
        let mut result = result.unwrap_or_else(|problem| text(format!("{problem} The change may or may not have been made: call bb_context before repeating it."), true));
        let news = std::mem::take(&mut *self.unread.lock().unwrap());
        if !news.is_empty() && let Some(content) = result["content"].as_array_mut() {
            content.insert(0, json!({ "type": "text", "text": format!("FROM THE USER, through the desk:\n- {}", news.join("\n- ")) }));
        }
        result
    }
    fn task(&self) -> Answer {
        self.unread.lock().unwrap().clear();
        self.desk(|desk| {
            *self.told.lock().unwrap() = Some(desk.data.brief.clone());
            let work = desk.work(&self.slot).clone();
            let data = &desk.data;
            let order: Vec<String> = STAGES.iter().map(|name| {
                let state = if work.approved.contains_key(*name) { "approved" }
                    else if work.waiting.as_ref().is_some_and(|waiting| waiting.stage == *name) { "handed in, the user has not answered yet" }
                    else if *name != work.stage { "not yet" }
                    else if work.sent_back.as_deref() == Some(name) { "sent back, fix what the user says below and hand it in again" }
                    else { "you are here" };
                format!("{name}: {state}")
            }).collect();
            let list = |lines: Vec<String>| lines.into_iter().map(|line| format!("- {line}")).collect::<Vec<_>>().join("\n");
            let mut parts = vec![
                format!("# Task, in the user's words\n{}", if data.brief.trim().is_empty() { if data.refs.is_empty() { "(empty: ask the user in the conversation what they want)" } else { "(no words. Make what the references show.)" } } else { &data.brief }),
                format!("# Name of the desk\n{}", data.name),
                format!("# Target\n{}", if data.target.is_empty() { "The user has not chosen one. If the task leaves it open, decide yourself and say so in the summary of your first hand-in.".into() } else { format!("{} (for bb_project), chosen by the user", data.target) }),
                format!("# Stages\n{}{}\nIn the words of bb_brief: shape is brief to form, texture is uv to texture, animation is the rest up to final. Where a bb_ tool tells you to move on, this order still holds.", order.join("\n"), if data.in_order { "" } else { "\nThe user does not insist on the order: go through on your own and hand in the finished model as animation." }),
            ];
            if !work.notes.is_empty() { parts.push(format!("# What the user has said since\n{}", list(work.notes.iter().map(|note| note.text.clone()).collect()))) }
            let mut said: Vec<String> = work.log.iter().rev().filter(|line| line.kind == "handed in").take(3).map(|line| line.text.clone()).collect();
            said.reverse();
            if !said.is_empty() { parts.push(format!("# What was handed in so far, by you or an AI before you\n{}", list(said))) }
            if STAGES.iter().all(|name| work.approved.contains_key(*name)) { parts.push("Everything is approved: change nothing unless the user asks for it.".into()) }
            parts.push(format!("# References on the desk\n{}", if data.refs.is_empty() { "none".into() } else {
                format!("{}\nLook at them with desk_references before you design.", list(data.refs.iter().map(|item| format!("{} ({}, {} marks) id {}", item.name, if item.kind == "model" { "3D file" } else { "picture" }, item.marks.len(), item.id)).collect()))
            }));
            parts.push("Write to the user in the language of the task and of their own messages, also in desk_submit. Fixed lines of the desk are always English.".into());
            text(parts.join("\n\n"), false)
        })
    }
    fn references(&self, wanted: Option<&str>) -> Answer {
        let (refs, folder) = self.desk(|desk| (desk.data.refs.clone(), desk.refs()))?;
        let none = refs.is_empty();
        let refs: Vec<_> = refs.into_iter().filter(|item| wanted.is_none_or(|wanted| item.name == wanted || wanted.contains(&item.id))).collect();
        if refs.is_empty() { return Ok(text(if none { "There is no reference on the desk." } else { "No reference has that id. Call it without ref to see all." }, false)) }
        let mut content = vec![];
        for item in refs {
            let picture = item.kind == "picture";
            let mut lines = vec![format!("## {}", item.name), format!("file for {}: {}", if picture { "bb_reference" } else { "bb_mesh" }, crate::door::outside(&folder.join(&item.file)))];
            if let (true, Some([w, h])) = (picture, item.size) { lines.push(format!("{w} x {h} pixels")) }
            for mark in &item.marks {
                let place = match item.size {
                    Some([w, h]) if mark.view.is_none() => {
                        let [x, y, bw, bh] = mark.area;
                        format!(", box x {:.0} to {:.0}, y {:.0} to {:.0} in picture pixels", x * w, (x + bw) * w, y * h, (y + bh) * h)
                    }
                    _ => String::new(),
                };
                lines.push(format!("mark {}: {}{place}", mark.n, if mark.note.is_empty() { "(no note)" } else { &mark.note }));
            }
            content.push(json!({ "type": "text", "text": lines.join("\n") }));
            if picture { content.push(shown(&folder.join(item.sheet.as_ref().unwrap_or(&item.file)), 1024)) }
            for mark in &item.marks {
                let Some(file) = mark.view.as_ref().or(mark.crop.as_ref()) else { continue };
                content.push(json!({ "type": "text", "text": format!("Mark {}{}:", mark.n, if mark.note.is_empty() { String::new() } else { format!(", {}", mark.note) }) }));
                content.push(shown(&folder.join(file), 640));
            }
        }
        Ok(json!({ "content": content }))
    }
    async fn submit(&self, args: &Value) -> Answer {
        let stage = args["stage"].as_str().filter(|stage| STAGES.contains(stage)).ok_or("stage must be one of shape, texture, animation.")?;
        let summary = args["summary"].as_str().unwrap_or("").to_string();
        let (in_order, at, busy) = self.desk(|desk| {
            let work = desk.work(&self.slot);
            let (at, busy) = (work.stage.clone(), work.waiting.is_some());
            (desk.data.in_order, at, busy)
        })?;
        if busy { return Err("Something is already with the user. End your turn; their answer comes as the next message.".into()) }
        if in_order && rank(stage) > rank(&at) { return Err(format!("Hand in the {at} first.")) }
        let facts = self.act("facts", json!([])).await.map_err(|_| "Blockbench is not open. Ask the user to open the BlockWebAI page.")?;
        if number(&facts, "cubes") == 0 { return Err("There is no model in Blockbench yet.".into()) }
        self.soil("ai", format!("@past.handedIn.{stage}"));
        let entry = self.keep(Some(stage), None).await;
        let _ = self.act("frame", json!([])).await;
        self.log("handed in", &summary);
        self.work(|work| work.waiting = Some(Waiting { stage: stage.into(), summary, at: now(), n: entry.map(|entry| entry.n) }))?;
        self.save_desk();
        self.changed();
        self.app.push("attention", json!({ "slot": self.slot, "stage": stage }));
        Ok(text(format!("The {stage} is with the user now. Change nothing until they answer. In a conversation, end your turn with one short sentence: the answer comes as the next message."), false))
    }

    // ---- done by the user

    pub async fn decide(self: &Arc<Self>, approve: bool, said: &str) -> Answer<()> {
        let said = said.trim();
        // Taken at once, so that two devices cannot answer the same question.
        let Some(waiting) = self.work(|work| work.waiting.take())? else { return Ok(()) };
        let stage = waiting.stage.as_str();
        let name = stage[..1].to_uppercase() + &stage[1..];
        let extra = if said.is_empty() { String::new() } else { format!(" {said}") };
        let message;
        if approve {
            self.keep(None, Some(stage)).await;
            let next = STAGES.get(rank(stage) + 1);
            self.work(|work| {
                work.approved.insert(stage.into(), now());
                work.sent_back = None;
                if let Some(next) = next { work.stage = (*next).into() }
            })?;
            message = format!("{name} approved.{extra} {}", next.map_or("The model is finished, change nothing else.".into(), |next| format!("Go on with the {next}.")));
            self.note(format!("They approved the {stage}.{}", if said.is_empty() { String::new() } else { format!(" They said: \"{said}\"") }));
            self.log("approved", format!("{name} approved.{extra}"));
        } else {
            self.work(|work| {
                work.stage = stage.into();
                work.sent_back = Some(stage.into());
            })?;
            message = format!("{name} not approved yet: {} Hand it in again when that is fixed.", if said.is_empty() { "look again and fix what you see." } else { said });
            self.note(format!("They sent the {stage} back: \"{}\"", if said.is_empty() { "look again and fix it" } else { said }));
            self.log("sent back", if said.is_empty() { "Look again." } else { said });
        }
        self.dress().await;
        self.save_desk();
        // Typed to the AI, it need not hear it a second time.
        if self.say(&message) { self.unread.lock().unwrap().clear() }
        self.changed();
        Ok(())
    }
    /// A line from the user, with the parts they have selected in Blockbench.
    pub fn message(self: &Arc<Self>, said: &str, with_selection: bool) -> Answer<bool> {
        let parts: Vec<String> = if with_selection { self.live.lock().unwrap().selection.as_array().into_iter().flatten().filter_map(|item| item["ref"].as_str().map(Into::into)).collect() } else { vec![] };
        let full = if parts.is_empty() { said.to_string() } else { format!("{said} (parts I selected in Blockbench: {})", parts.join(", ")) };
        // Writing to the AI is an answer: it may work on again.
        let answered = self.work(|work| work.waiting.take().is_some())?;
        self.log("user", &full);
        self.live.lock().unwrap().user_edits = 0;
        let sent = self.say(&full);
        if answered || !sent { self.note(format!("They {}: \"{full}\"", if answered { "answered the hand-in with" } else { "wrote" })) }
        if sent { self.unread.lock().unwrap().clear() }
        self.save_desk();
        self.changed();
        Ok(sent)
    }
    /// Types a line into the AI's own window and sends it, as the user would.
    fn say(self: &Arc<Self>, line: &str) -> bool {
        let typed = format!("\x1b[200~{}\x1b[201~", line.chars().filter(|c| *c == '\n' || !c.is_control()).collect::<String>());
        if !self.terminal.lock().unwrap().write(typed.as_bytes()) { return false }
        let session = self.clone();
        tokio::spawn(async move {
            sleep(Duration::from_millis(250)).await;
            session.terminal.lock().unwrap().write(b"\r");
        });
        true
    }
    /// The user has changed the task while the AI was at work.
    pub fn tell_task(self: &Arc<Self>) -> Answer<()> {
        let brief = self.desk(|desk| desk.data.brief.clone())?;
        *self.told.lock().unwrap() = Some(brief);
        self.message("I changed the task. Read it again with desk_task and go by the new text.", false)?;
        Ok(())
    }
    pub async fn pause(&self, on: bool) -> Answer<()> {
        self.live.lock().unwrap().paused = on;
        self.changed();
        if self.frame().is_some() { self.act("pause", json!([on])).await?; }
        Ok(())
    }

    // ---- the AI program

    pub fn start_ai(self: &Arc<Self>, kind: &str, size: Size) -> Answer<()> {
        if self.terminal.lock().unwrap().running() { return Ok(()) }
        self.work(|work| work.ai = kind.into())?;
        self.save_desk();
        // Claude Code reads the one, Codex the other. Only in this folder: the user's own settings and skills stay as they are.
        let guide = format!("{GUIDE}\n# How to model\n\nWhere this and the desk differ, the desk goes first.\n\n{}\n", self.app.tools["skill"].as_str().unwrap_or(""));
        for name in ["CLAUDE.md", "AGENTS.md"] { fs::write(self.folder.join(name), &guide).map_err(crate::util::say(t("error.sessionFolder")))? }
        let command = ai::command(kind, &self.app, self)?;
        let session = self.clone();
        ai::start(self, command, size, move |code| {
            session.app.push("terminal", json!({ "slot": session.slot, "data": format!("\r\n\x1b[2m{}\x1b[0m\r\n", lang::with("program.ended", "code", code)) }));
            let mut live = session.live.lock().unwrap();
            live.ai = "off";
            live.tool = None;
            drop(live);
            session.changed();
        })?;
        *self.told.lock().unwrap() = self.desk(|desk| desk.data.brief.clone()).ok();
        self.live.lock().unwrap().ai = "on";
        self.changed();
        Ok(())
    }

    pub async fn close(&self) {
        self.put_away().await;
        self.closed.store(true, SeqCst);
        self.stirred.notify_one();
        self.terminal.lock().unwrap().stop();
    }
}

/// A picture for the AI, not larger than it can use.
fn shown(path: &std::path::Path, limit: u32) -> Value {
    let picture = image::ImageReader::open(path).ok().and_then(|reader| reader.with_guessed_format().ok()).and_then(|reader| reader.decode().ok());
    let Some(mut picture) = picture else { return json!({ "type": "text", "text": "(open the file with bb_reference to see it)" }) };
    if picture.width().max(picture.height()) > limit { picture = picture.resize(limit, limit, image::imageops::FilterType::Triangle) }
    let mut bytes = std::io::Cursor::new(vec![]);
    match picture.write_to(&mut bytes, image::ImageFormat::Png) {
        Ok(()) => json!({ "type": "image", "data": to_base64(bytes.get_ref()), "mimeType": "image/png" }),
        Err(_) => json!({ "type": "text", "text": "(open the file with bb_reference to see it)" }),
    }
}

/// Which of the engine's tools change something.
pub fn writers(tools: &Value) -> HashSet<String> {
    tools.as_array().into_iter().flatten().filter(|tool| tool["annotations"]["readOnlyHint"] != true).filter_map(|tool| tool["name"].as_str().map(Into::into)).collect()
}

const GUIDE: &str = r#"# Modelling desk

You build a Minecraft model in the user's Blockbench, which they see beside this conversation. All work goes through the
tools of the "blockbench" server. This folder is only for files that those tools read or write.

1. desk_task, then desk_references. Judge the pictures yourself; the user's marks say what matters to them.
2. Build the shape. The user judges it as clay (bb_look show clay), where only planes keep their see-through pixels. Look at
   it from several sides, fix it, then desk_submit with stage shape and end your turn.
3. Go on with texture and then animation only when the user has approved the stage before.
4. The user may write to you at any time, change the model by hand, or go back to an earlier version. Tool answers tell you.
   What they changed is a decision: build on it.

The desk saves the model by itself after every change. Save or export only when the user asks for a file.

Another AI may work on the same task beside you in its own Blockbench. You cannot see it, and it does not matter to you.
Speak the user's language, briefly: the one in which the task is written and in which they write to you. The lines that the
desk itself types, such as approvals, are always English and say nothing about their language. No file edits, no shell commands, no web searches.
"#;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_new_date_is_no_new_version() {
        let a = r#"{"meta":{"format_version":"5.0","creation_time":1},"elements":[1]}"#;
        assert_eq!(fingerprint(a), fingerprint(&a.replace(":1}", ":2}")));
        assert_ne!(fingerprint(a), fingerprint(&a.replace("[1]", "[2]")));
    }
}
