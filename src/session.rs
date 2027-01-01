//! One model on its way: the Blockbench it is built in, the AI that builds it, and what has come of it so far.
use crate::{ai::{self, Size, Terminal}, app::App, claude::words, design, frame::Frame, lang::{self, t}, store::{Desk, DeskData, Entry, History, Job, KINDS, LogLine, Note, STAGES, Work, rank}, util::{Answer, from_url, hash, now, save, secret, to_base64}};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::HashSet, fs, path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering::SeqCst}}, time::Duration};
use tokio::{sync::Notify, time::{Instant, sleep, sleep_until, timeout}};

/// Tools that belong to a later stage. Everything else is free from the start.
fn later(tool: &str) -> Option<&'static str> {
    match tool {
        "bb_paint" | "bb_skin" | "desk_paint" => Some("texture"),
        "bb_animate" | "bb_keys" | "bb_effect" => Some("animation"),
        _ => None,
    }
}
const QUIET: Duration = Duration::from_millis(1200);
const LONGEST: Duration = Duration::from_secs(9);
/// How long a Blockbench that nobody needs stays open, in case somebody does.
const LINGER: Duration = Duration::from_secs(20);

/// The browser window that runs this session's Blockbench.
struct Host {
    page: String,
    letter: char,
    key: String,
    since: Instant,
    frame: Option<Arc<Frame>>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Live {
    /// none, starting, ready, failed
    blockbench: &'static str,
    /// An AI in the terminal of the expert view.
    ai: &'static str,
    /// The second look is being taken.
    checking: bool,
    /// No window on this computer in which Blockbench could run.
    windowless: bool,
    tool: Option<Value>,
    facts: Value,
    problem: Option<String>,
    model: String,
}
struct Dirty {
    since: Instant,
    last: Instant,
    by: String,
    label: String,
}
/// A stage as the AI has handed it in.
pub struct Submission {
    pub stage: String,
    pub summary: String,
}

pub struct Session {
    pub app: Arc<App>,
    pub desk: String,
    pub slot: String,
    /// Of both, for everything outside.
    pub id: String,
    pub folder: PathBuf,
    /// For this session's AI, for as long as the program runs.
    pub key: String,
    history: Mutex<History>,
    live: Mutex<Live>,
    host: Mutex<Option<Host>>,
    pub terminal: Arc<Mutex<Terminal>>,
    dirty: Mutex<Option<Dirty>>,
    stirred: Notify,
    keeping: tokio::sync::Mutex<()>,
    unread: Mutex<Vec<String>>,
    closed: AtomicBool,
    /// How many need Blockbench at the moment.
    holders: AtomicUsize,
    /// The expert view shows Blockbench itself.
    pub expert: Mutex<Option<Hold>>,
    /// An AI is at work on its own, see run.rs.
    pub running: AtomicBool,
    pub halt: Notify,
    /// The film of it that is being made, see film.rs.
    pub film: Mutex<Option<crate::film::Making>>,
    pub film_halt: Notify,
    submitted: Mutex<Option<Submission>>,
    /// The model has been laid beside the picture since it last changed.
    matched: AtomicBool,
    /// The stages whose pictures the AI has been shown before handing in.
    shown_to_itself: Mutex<std::collections::HashSet<String>>,
    /// How often a second pair of eyes has looked at ideas.
    sketched: AtomicU32,
    /// What the AI has defined for its scripts, see script.rs.
    library: Mutex<String>,
    refused: AtomicU32,
    /// Folders the engine may read and write now.
    roots: Mutex<Vec<PathBuf>>,
}
/// Keeps Blockbench open for this session while it lives.
pub struct Hold(Arc<Session>);
impl Drop for Hold {
    fn drop(&mut self) {
        if self.0.holders.fetch_sub(1, SeqCst) > 1 { return }
        let session = self.0.clone();
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        runtime.spawn(async move {
            sleep(LINGER).await;
            if session.holders.load(SeqCst) == 0 { session.put_away().await }
        });
    }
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

/// What is only a wrapper for a person: a title of ours, or words of their own.
fn stage_title(stage: &str) -> String {
    format!("@title.{stage}")
}

impl Session {
    pub fn open(app: &Arc<App>, desk: &Desk, slot: &str) -> Answer<Arc<Session>> {
        let folder = desk.folder.join(format!("session-{slot}"));
        let history = History::open(folder.join("history"))?;
        let session = Arc::new(Session {
            app: app.clone(), desk: desk.data.id.clone(), slot: slot.into(), id: format!("{}.{slot}", desk.data.id), folder, key: secret(), history: Mutex::new(history),
            live: Mutex::new(Live { blockbench: "none", ai: "off", checking: false, windowless: false, tool: None, facts: Value::Null, problem: None, model: String::new() }),
            host: Mutex::new(None), terminal: Arc::default(), dirty: Mutex::new(None), stirred: Notify::new(), keeping: Default::default(), unread: Mutex::default(), closed: AtomicBool::new(false),
            holders: AtomicUsize::new(0), expert: Mutex::new(None), running: AtomicBool::new(false), halt: Notify::new(), film: Mutex::new(None), film_halt: Notify::new(), submitted: Mutex::new(None), matched: AtomicBool::new(false), sketched: AtomicU32::new(0), shown_to_itself: Mutex::default(), library: Mutex::default(), refused: AtomicU32::new(0), roots: Mutex::default(),
        });
        tokio::spawn(session.clone().keeper());
        Ok(session)
    }

    /// Never call these with one of the session's own locks held.
    pub fn desk<T>(&self, run: impl FnOnce(&mut Desk) -> T) -> Answer<T> {
        self.app.desks.lock().unwrap().get_mut(&self.desk).map(run).ok_or_else(|| t("error.gone"))
    }
    pub fn work<T>(&self, run: impl FnOnce(&mut Work) -> T) -> Answer<T> {
        self.desk(|desk| run(desk.work(&self.slot)))
    }
    pub fn job<T>(&self, run: impl FnOnce(&mut Job) -> T) -> Answer<T> {
        self.work(|work| run(&mut work.job))
    }
    /// Changes the job, writes it down and tells the windows.
    pub fn set(&self, change: impl FnOnce(&mut Work)) {
        let _ = self.work(change);
        self.save_desk();
        self.changed();
    }

    /// Where an old desk stands, in today's words.
    fn state_of(&self, data: &DeskData, work: &Work) -> String {
        if !work.job.state.is_empty() { return work.job.state.clone() }
        if work.approved.contains_key("animation") || data.chosen == work.slot { "done" } else { "stopped" }.into()
    }
    /// Nobody needs a card for the empty second session of an old desk.
    pub fn worth_showing(&self) -> bool {
        self.slot == "A" || !self.history.lock().unwrap().entries.is_empty()
    }
    pub fn state(&self, data: &DeskData, work: &Work) -> Value {
        let job = &work.job;
        let state = self.state_of(data, work);
        let live = self.live.lock().unwrap().clone();
        let (versions, newest) = {
            let history = self.history.lock().unwrap();
            let shown = |entry: &Entry| json!({ "n": entry.n, "title": self.title_of(entry), "stage": entry.stage, "cubes": entry.cubes, "at": entry.at, "url": format!("/desk/{}/session-{}/history/{}", self.desk, self.slot, entry.file) });
            let mut worth: Vec<Value> = vec![];
            for entry in &history.entries {
                if self.title_of(entry).is_empty() { continue }
                worth.push(shown(entry));
            }
            (worth, history.entries.last().map(shown))
        };
        let step = if job.finished { 4 } else if work.stage == "animation" && (live.checking || job.rounds > 0) { 4 } else if job.parts.is_empty() && newest.is_none() { 0 } else { rank(&work.stage) + 1 };
        let refs: Vec<Value> = data.refs.iter().map(|item| json!({ "name": item.name, "kind": item.kind, "url": format!("/desk/{}/refs/{}", self.desk, item.file) })).collect();
        json!({
            "id": self.id, "state": state, "step": step, "stage": work.stage, "refs": refs, "brief": data.brief, "versions": versions, "newest": newest,
            "name": if job.name.is_empty() { if self.slot == "A" { data.name.clone() } else { format!("{} {}", data.name, self.slot) } } else { job.name.clone() },
            "queued": job.queued, "began": job.began, "ended": job.ended.max(newest_at(&versions)), "created": data.created, "quick": job.quick, "made": job.made, "still": job.made.still(),
            "parts": job.parts, "ready": job.ready, "busy": job.busy, "plan": job.plan, "lines": job.lines, "wish": job.wish, "changes": job.changes, "finished": job.finished || state == "done",
            "shown": job.shown, "compare": job.compare, "about": job.about, "problem": job.problem, "films": job.reels, "film": *self.film.lock().unwrap(), "filmProblem": job.film_problem, "folder": format!("/desk/{}/session-{}/films/", self.desk, self.slot),
            "log": work.log.iter().rev().take(if live.ai == "on" || self.running.load(SeqCst) { 30 } else { 0 }).collect::<Vec<_>>(),
            "live": live, "expert": self.expert.lock().unwrap().is_some(),
        })
    }
    /// Old desks have no titles, but what was handed in or approved there is worth going back to.
    fn title_of(&self, entry: &Entry) -> String {
        if !entry.title.is_empty() { return entry.title.clone() }
        entry.approved.as_ref().or(entry.handed_in.as_ref()).map(|stage| stage_title(stage)).unwrap_or_default()
    }
    pub fn changed(&self) {
        if self.closed.load(SeqCst) { return }
        let Ok((data, work)) = self.desk(|desk| (desk.data.clone(), desk.work(&self.slot).clone())) else { return };
        self.app.push("job", self.state(&data, &work));
    }
    /// What was said and done, for the expert view and for an AI that comes later.
    pub fn log(&self, kind: &str, text: impl Into<String>) {
        let line = LogLine { at: now(), kind: kind.into(), text: text.into().chars().take(1500).collect() };
        let _ = self.work(|work| {
            work.log.push(line);
            let extra = work.log.len().saturating_sub(200);
            work.log.drain(..extra);
        });
        self.changed();
    }
    /// Told to the AI with its next tool answer, and kept for desk_task.
    pub fn note(&self, text: impl Into<String>) {
        let text = text.into();
        self.unread.lock().unwrap().push(text.clone());
        let _ = self.work(|work| {
            work.notes.push(Note { at: now(), text });
            let extra = work.notes.len().saturating_sub(20);
            work.notes.drain(..extra);
        });
    }
    pub fn save_desk(&self) {
        if let Ok(Err(problem)) = self.desk(Desk::save) { eprintln!("[desk] {problem}") }
    }

    // ---- Blockbench, hidden in a window on this computer

    pub fn hold(self: &Arc<Self>) -> Hold {
        self.holders.fetch_add(1, SeqCst);
        Hold(self.clone())
    }
    /// Waits until Blockbench stands ready, as long as it takes to find a window. Needs a Hold.
    pub async fn ready(&self) -> Answer<()> {
        let mut failures = 0;
        loop {
            let (state, problem) = {
                let live = self.live.lock().unwrap();
                (live.blockbench, live.problem.clone())
            };
            let slow = self.host.lock().unwrap().as_ref().is_some_and(|host| host.since.elapsed() > Duration::from_secs(120));
            match state {
                "ready" => return Ok(()),
                "starting" if !slow => {}
                "none" => self.place(),
                _ => {
                    failures += 1;
                    if failures > 2 { return Err(problem.unwrap_or_else(|| t("error.blockbenchClosed"))) }
                    self.lost(None);
                    self.place();
                }
            }
            sleep(Duration::from_millis(200)).await;
        }
    }
    /// Asks a window on this computer to open a Blockbench for this session.
    fn place(&self) {
        let page = self.app.window();
        let changed = {
            let mut live = self.live.lock().unwrap();
            std::mem::replace(&mut live.windowless, page.is_none()) != page.is_none()
        };
        if changed { self.changed() }
        let Some(page) = page else { return };
        let taken: Vec<char> = self.app.all().iter().filter(|other| other.id != self.id).filter_map(|other| other.host.lock().unwrap().as_ref().map(|host| host.letter)).collect();
        let letter = ('a'..='h').find(|letter| !taken.contains(letter)).unwrap_or('a');
        let key = secret();
        *self.host.lock().unwrap() = Some(Host { page: page.clone(), letter, key: key.clone(), since: Instant::now(), frame: None });
        {
            let mut live = self.live.lock().unwrap();
            live.blockbench = "starting";
            live.problem = None;
        }
        self.app.tell(&page, "host", json!({ "id": self.id, "letter": letter, "key": key }));
        self.changed();
    }
    fn frame(&self) -> Option<Arc<Frame>> {
        self.host.lock().unwrap().as_ref()?.frame.clone()
    }
    pub async fn act(&self, act: &str, args: Value) -> Answer {
        self.frame().ok_or_else(|| t("error.blockbenchClosed"))?.ask(json!({ "act": act, "args": args }), Duration::from_secs(60)).await
    }
    /// A tool of the engine, called by the desk itself.
    pub async fn tool(&self, name: &str, args: Value) -> Answer {
        self.frame().ok_or_else(|| t("error.blockbenchClosed"))?.ask(json!({ "call": { "name": name, "args": args } }), Duration::from_secs(170)).await
    }
    pub fn hosted_by(&self, page: &str) -> bool {
        self.host.lock().unwrap().as_ref().is_some_and(|host| host.page == page)
    }
    pub fn hosting(&self, key: &str) -> bool {
        self.host.lock().unwrap().as_ref().is_some_and(|host| crate::util::same(&host.key, key))
    }
    /// The page could not open it.
    pub fn failed(&self, problem: String) {
        {
            let mut live = self.live.lock().unwrap();
            if live.blockbench != "starting" { return }
            (live.blockbench, live.problem) = ("failed", Some(problem));
        }
        self.changed();
    }
    pub async fn put_away(&self) {
        let _ = timeout(Duration::from_secs(8), self.keep()).await;
        self.lost(None);
    }
    /// The window is gone. With a frame: only if it is still that one.
    pub fn lost(&self, frame: Option<&Arc<Frame>>) {
        {
            let mut host = self.host.lock().unwrap();
            if let Some(frame) = frame && !host.as_ref().and_then(|host| host.frame.as_ref()).is_some_and(|now| Arc::ptr_eq(now, frame)) { return }
            let Some(old) = host.take() else { return };
            if let Some(frame) = old.frame { frame.close() }
            self.app.tell(&old.page, "unhost", json!({ "id": self.id }));
        }
        self.live.lock().unwrap().blockbench = "none";
        self.changed();
    }
    pub fn open_roots(&self) -> Option<Vec<PathBuf>> {
        Some(self.roots.lock().unwrap().clone()).filter(|roots| !roots.is_empty())
    }
    /// `also`: the user's mod, while something is saved into it.
    fn start_engine(&self, frame: &Frame, also: Option<&Path>) -> Answer<()> {
        let roots: Vec<PathBuf> = [self.folder.clone(), self.desk(|desk| desk.refs())?].into_iter().chain(also.map(Path::to_path_buf)).collect();
        frame.send(json!({ "start": { "roots": roots.iter().map(|path| crate::door::outside(path)).collect::<Vec<_>>() } }));
        *self.roots.lock().unwrap() = roots;
        Ok(())
    }
    pub fn open_engine(&self, also: Option<&Path>) -> Answer<()> {
        self.start_engine(&*self.frame().ok_or_else(|| t("error.blockbenchClosed"))?, also)
    }
    /// The model that the user means: the version they look at, or the newest.
    pub fn model(&self) -> Option<String> {
        let shown = self.job(|job| job.shown).ok().flatten();
        shown.and_then(|n| self.version(n).ok()).or_else(|| fs::read_to_string(self.folder.join("model.bbmodel")).ok())
    }
    pub fn version(&self, n: u32) -> Answer<String> {
        self.history.lock().unwrap().get(n).map(|(_, content)| content)
    }
    /// Which pieces stood in the saved states on the way to this version, oldest first: the order in which it really came about.
    pub fn past(&self, n: u32) -> Vec<Vec<String>> {
        let files: Vec<u32> = self.history.lock().unwrap().entries.iter().map(|entry| entry.n).filter(|one| *one <= n).collect();
        let each = files.len().div_ceil(40).max(1);
        files.iter().step_by(each).filter_map(|one| {
            let model: Value = serde_json::from_str(&self.version(*one).ok()?).ok()?;
            Some(model["elements"].as_array()?.iter().filter_map(|element| element["uuid"].as_str().map(str::to_string)).collect())
        }).collect()
    }
    /// The number of the version that the user means.
    pub fn current(&self) -> Option<u32> {
        let shown = self.job(|job| job.shown).ok().flatten();
        let history = self.history.lock().unwrap();
        shown.or_else(|| history.entries.iter().rev().find(|entry| !self.title_of(entry).is_empty()).map(|entry| entry.n)).or_else(|| history.entries.last().map(|entry| entry.n))
    }
    pub async fn load(&self, content: &str) -> Answer<()> {
        let facts = self.act("load", json!([{ "name": "model", "content": content }])).await?;
        self.live.lock().unwrap().facts = facts;
        self.matched.store(false, SeqCst);
        self.dress().await;
        let _ = self.act("frame", json!([])).await;
        Ok(())
    }
    /// Brings Blockbench out with the version that the user means, which need not be what it still held.
    pub async fn bench(&self) -> Answer<()> {
        self.ready().await?;
        // An unfinished model has gone on since its last version with a name.
        let content = if self.job(|job| job.finished)? { self.current().and_then(|n| self.version(n).ok()) } else { self.model() };
        match content { Some(content) => self.load(&content).await, None => Ok(()) }
    }
    /// The user is done in Blockbench. What they changed there is a version like any other.
    pub async fn by_hand(&self) {
        if self.running.load(SeqCst) { return }
        self.keep().await;
        self.name_own_edit();
    }
    pub fn name_own_edit(&self) {
        if self.running.load(SeqCst) { return }
        {
            let mut history = self.history.lock().unwrap();
            let Some(last) = history.entries.last_mut().filter(|last| last.by == "user" && last.title.is_empty()) else { return };
            (last.title, last.keep) = ("@title.hand".into(), true);
            let _ = history.save();
        }
        self.set(|work| (work.job.shown, work.job.compare) = (None, None));
    }
    /// A Blockbench has started in the window that was given the key. The open model goes into it.
    pub async fn arrived(self: &Arc<Self>, key: &str, frame: &Arc<Frame>) -> Answer<()> {
        {
            let mut host = self.host.lock().unwrap();
            let host = host.as_mut().filter(|host| crate::util::same(&host.key, key)).ok_or_else(|| t("error.keyOver"))?;
            if host.frame.is_some() { return Err(t("error.alreadyConnected")) }
            host.frame = Some(frame.clone());
        }
        self.start_engine(frame, None)?;
        let result = async {
            self.act("clean", json!([true])).await?;
            if let Some(content) = self.model() { self.load(&content).await? }
            self.act("pause", json!([false])).await.map(drop)
        }.await;
        {
            let mut live = self.live.lock().unwrap();
            match &result {
                Ok(()) => live.blockbench = "ready",
                Err(problem) => (live.blockbench, live.problem) = ("failed", Some(problem.clone())),
            }
        }
        self.changed();
        result
    }
    /// News from Blockbench.
    pub async fn heard(self: &Arc<Self>, event: &str, data: Value) {
        match event {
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
                self.soil(if data["actor"] == "user" { "user" } else { "ai" }, label);
            }
            _ => {}
        }
    }
    /// While the shape is being judged, colours only get in the way.
    pub async fn dress(&self) {
        let Ok(clay) = self.work(|work| work.stage == "shape" && !work.job.finished) else { return };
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
                Some(_) => drop(self.keep().await),
            }
        }
    }
    /// Writes the model down if it changed since the last time. Answers with the version that holds it.
    async fn keep(&self) -> Option<u32> {
        let _one = self.keeping.lock().await;
        let cause = self.dirty.lock().unwrap().take();
        if self.live.lock().unwrap().blockbench != "ready" { return None }
        let now = self.act("compile", json!([])).await.ok()?;
        let facts = now["facts"].clone();
        if number(&facts, "cubes") == 0 { return None }
        let content = now["content"].as_str()?;
        let print = fingerprint(content);
        self.live.lock().unwrap().facts = facts.clone();
        let known = self.history.lock().unwrap().entries.iter().rev().find(|entry| entry.print == print).map(|entry| entry.n);
        // Nobody has touched it: it was only loaded, perhaps from an older version.
        if known.is_some() && cause.is_none() || self.history.lock().unwrap().entries.last().is_some_and(|last| last.print == print) { return known }
        let picture = self.act("render", json!([{ "yaws": [35], "pitch": 20, "size": 320 }])).await.ok().and_then(|urls| from_url(urls[0].as_str()?));
        let (by, label) = cause.map_or(("ai".into(), "@past.change".into()), |cause| (cause.by, cause.label));
        let entry = Entry {
            n: 0, at: 0, file: String::new(), picture: None, by, label: label.strip_prefix("AI: ").unwrap_or(&label).into(), title: String::new(), stage: self.work(|work| work.stage.clone()).ok()?,
            cubes: number(&facts, "cubes"), textures: number(&facts, "textures"), animations: number(&facts, "animations"), print, handed_in: None, approved: None, keep: false,
        };
        let added = self.history.lock().unwrap().add(entry, content, picture);
        if let Err(error) = save(&self.folder.join("model.bbmodel"), content) { eprintln!("[desk] {error}") }
        let _ = self.act("markSaved", json!([])).await;
        self.changed();
        added.inspect_err(|problem| eprintln!("[desk] {problem}")).ok().map(|entry| entry.n)
    }
    /// Is what stands in Blockbench another model than this version?
    pub async fn differs(&self, from: Option<u32>) -> bool {
        self.keep().await != from
    }
    /// Gives the model as it is now a name in the row of versions.
    pub async fn entitle(&self, title: &str) -> Option<u32> {
        let kept = self.keep().await;
        let mut history = self.history.lock().unwrap();
        let n = kept.or_else(|| history.entries.last().map(|entry| entry.n))?;
        let entry = history.entries.iter_mut().find(|entry| entry.n == n)?;
        (entry.title, entry.keep) = (title.into(), true);
        let _ = history.save();
        Some(n)
    }

    // ---- called by this session's AI

    /// Every tool call passes here, so that the desk knows what is happening and keeps the stages in order.
    pub async fn call(self: &Arc<Self>, name: &str, mut args: Value, writes: bool) -> Value {
        match name {
            "desk_task" => return self.task().unwrap_or_else(|problem| text(problem, true)),
            "desk_references" => return self.references(args["ref"].as_str()).unwrap_or_else(|problem| text(problem, true)),
            "desk_plan" => return self.plan(&args).unwrap_or_else(|problem| text(problem, true)),
            "desk_progress" => return self.progress(&args),
            "desk_script" => return Box::pin(self.script(&args)).await,
            "desk_design" => return self.design(&args).await.unwrap_or_else(|problem| text(problem, true)),
            "desk_paint" | "desk_look" => {}
            "desk_submit" => return self.submit(&args).await.unwrap_or_else(|problem| text(problem, true)),
            _ => {}
        }
        if self.running.load(SeqCst) {
            if writes && self.submitted.lock().unwrap().is_some() { return text("You have handed this in. End your turn: the answer comes as the next message.", true) }
            let Ok((stage, finished)) = self.work(|work| (work.stage.clone(), work.job.finished)) else { return text("The user has removed this model. Stop here.", true) };
            if let Some(wanted) = later(name) && !finished && rank(wanted) > rank(&stage) {
                return text(format!("{name} belongs to the {wanted} stage. The work is in the {stage} stage: finish it, look at it, hand it in with desk_submit and end your turn."), true);
            }
        }
        if writes && name.starts_with("bb_") && self.undesigned() { return text("There is no picture of this, so it is designed first: desk_design with three ideas that differ, then take one. The model is made from that drawing.", true) }
        // Right after the start, or when the page was loaded again: the new one is asked for a new Blockbench.
        let _ = timeout(Duration::from_secs(60), self.ready()).await;
        if name == "desk_paint" { return self.paint(&args).await }
        if name == "desk_look" { return self.glimpse(&args).await.unwrap_or_else(|problem| text(problem, true)) }
        if name == "bb_brief" && number(&args["limits"], "cubes") > 400 { args["limits"]["cubes"] = 400.into() }
        let Some(frame) = self.frame() else { return text("Blockbench is not open. It runs in the BlockWebAI window, which was closed. End your turn.", true) };
        let label = args["label"].as_str().map(str::to_string);
        let (java, shaping) = self.work(|work| (work.job.made.java(), work.stage == "shape" && !work.job.finished)).unwrap_or((true, false));
        // The outlines of flat pieces are the desk's own: the engine knows boxes.
        let mut cuts = serde_json::Map::new();
        if name == "bb_build" { for cube in args["cubes"].as_array_mut().into_iter().flatten() { let clip = cube.as_object_mut().and_then(|cube| cube.remove("clip")).unwrap_or(Value::Null); cuts.insert(cube["name"].as_str().unwrap_or("").into(), clip); } }
        if cuts.values().any(|clip| !clip.is_null()) && java { return text("plate and sheet are cut out of flat pieces that lean freely, and plain Java turns cubes by 22.5 and 45 degrees around one axis only. Build this one from boxes.", true) }
        if !java && !shaping && (name == "bb_uv" || name == "bb_texture" && args["action"] == "create") && let Ok(skin) = self.act("unwrap", json!([{}])).await && (!skin.is_null() || self.act("facts", json!([])).await.is_ok_and(|facts| number(&facts, "textures") > 0)) {
            return text("The texture is laid out already, every face with a place of its own, and new cubes get theirs by themselves. Paint with desk_paint.", false);
        }
        self.live.lock().unwrap().tool = Some(json!({ "name": name, "label": label, "since": now() }));
        self.changed();
        let mut result = frame.ask(json!({ "call": { "name": name, "args": args } }), Duration::from_secs(170)).await;
        // It has begun anew and the first try still lies in a tab: what it means is the one in front.
        if result.as_ref().is_ok_and(|result| result["isError"] == true && result["content"][0]["text"].as_str().is_some_and(|said| said.starts_with("AMBIGUOUS") && said.contains("projects are open"))) && let Ok(facts) = self.act("facts", json!([])).await && let (Some(project), Some(id)) = (facts["name"].as_str(), facts["uuid"].as_str()) {
            let mut args = args.clone();
            args["project"] = format!("{}~{}", project.chars().map(|c| if c.is_ascii_alphanumeric() || "_-.".contains(c) { c } else { '_' }).collect::<String>(), id.replace('-', "").chars().take(6).collect::<String>()).into();
            result = frame.ask(json!({ "call": { "name": name, "args": args } }), Duration::from_secs(170)).await;
        }
        let ok = result.as_ref().is_ok_and(|result| result["isError"] != true);
        if !java && ok && let Ok(result) = &mut result { for part in result["content"].as_array_mut().into_iter().flatten() { if let Some(said) = part["text"].as_str().map(quieter) { part["text"] = said.into() } } }
        if writes && ok && !java {
            if name == "bb_effect" { let _ = self.act("effects", json!([])).await; }
            if !cuts.is_empty() { let _ = self.act("clips", json!([cuts])).await; }
            if shaping { let _ = self.act("clay", json!([])).await; } else {
                let _ = self.act("unwrap", json!([{ "kind": self.kind() }])).await;
                if ["bb_paint", "bb_skin"].contains(&name) { let _ = self.act("trim", json!([])).await; }
            }
            if !shaping && name != "bb_bones" && let Ok(result) = &mut result && let Some(content) = result["content"].as_array_mut() { content.extend(self.blank().await.map(words)) }
        }
        self.live.lock().unwrap().tool = None;
        // Notes, ramps and the hand it lies in change nothing that the picture shows.
        let quiet = ["bb_waive", "bb_brief", "bb_reference", "bb_target", "bb_palette", "bb_display"].contains(&name);
        if writes && ok {
            if !quiet { self.matched.store(false, SeqCst) }
            self.soil("ai", label.filter(|label| !label.is_empty()).unwrap_or_else(|| format!("@step.{name}")));
        }
        if name == "bb_match" && ok { self.matched.store(true, SeqCst) }
        self.changed();
        // A tool that never comes back holds everything that follows: the AI cannot help itself out of that, the desk can.
        if result.as_ref().map_or(true, |result| result["isError"] == true && result.to_string().contains("did not answer within")) && !self.closed.load(SeqCst) && self.frame().is_some_and(|now| Arc::ptr_eq(&now, &frame)) {
            let since = Instant::now();
            return if self.answers(&frame).await {
                if writes { self.soil("ai", format!("@step.{name}")) }
                text(format!("{name} took long and is through now, {} seconds later. Look with bb_context what it has done before you repeat it, and give it smaller pieces.", since.elapsed().as_secs() + 30), false)
            } else {
                self.log("problem", format!("{name} did not come back. Blockbench starts anew."));
                self.lost(Some(&frame));
                let back = timeout(Duration::from_secs(120), self.bench()).await.is_ok_and(|back| back.is_ok());
                text(if back { format!("Blockbench got stuck in {name} and was started anew with the model as it was last saved, seconds before. What bb_reference and bb_brief knew is gone: call them again if you need them. Look with bb_context, and do not repeat the same call: reach the goal in another way.") } else { "Blockbench got stuck and did not come back. End your turn.".into() }, true)
            };
        }
        let mut result = result.unwrap_or_else(|problem| text(format!("{problem} The change may or may not have been made: call bb_context before repeating it."), true));
        let news = std::mem::take(&mut *self.unread.lock().unwrap());
        if !news.is_empty() && let Some(content) = result["content"].as_array_mut() { content.insert(0, words(format!("FROM THE USER:\n- {}", news.join("\n- ")))) }
        result
    }
    fn kind(&self) -> String {
        self.job(|job| job.made.kind.clone()).ok().filter(|kind| !kind.is_empty()).unwrap_or_else(|| "item".into())
    }
    /// The form stands: one fine texture for all of it. What to tell the AI about it.
    pub async fn lay_out(&self) -> String {
        if self.job(|job| job.made.java()).unwrap_or(true) { return String::new() }
        match self.act("unwrap", json!([{ "kind": self.kind(), "again": true }])).await {
            Ok(skin) if !skin.is_null() => {
                let _ = self.act("trim", json!([])).await;
                format!(" The texture is laid out: {} x {}, {} pixels to a model pixel, every face with a place of its own, nothing painted yet. Your outlines in the library are still there.", skin["wide"], skin["tall"], skin["fine"])
            }
            _ => String::new(),
        }
    }
    /// Does Blockbench still do what it is told? The page may be alive while the engine's part in it waits for ever.
    async fn answers(&self, frame: &Frame) -> bool {
        let end = Instant::now() + PATIENCE;
        while Instant::now() < end {
            if frame.ask(json!({ "call": { "name": "bb_status", "args": {} } }), PATIENCE).await.is_ok_and(|result| result["isError"] != true) { return true }
        }
        false
    }
    fn task(&self) -> Answer {
        self.unread.lock().unwrap().clear();
        self.desk(|desk| {
            let work = desk.work(&self.slot).clone();
            let (data, job) = (&desk.data, &work.job);
            let list = |lines: Vec<String>| lines.into_iter().map(|line| format!("- {line}")).collect::<Vec<_>>().join("\n");
            let mut parts = vec![format!("# Task\n{}", if !data.brief.trim().is_empty() { data.brief.clone() } else if data.refs.is_empty() { format!("Make this: {}", data.name) } else { "Make what the picture shows, as a finished Minecraft model of the highest quality you can reach. The user has written nothing more, and nobody will answer questions: decide yourself.".into() })];
            if !job.wish.is_empty() { parts.push(format!("# The user's wish\n{}", job.wish)) }
            if !job.changes.is_empty() { parts.push(format!("# What to change now, picked by the user on the model\n{}\nChange this and nothing else.", list(job.changes.iter().map(|change| change.wish.clone()).collect()))) }
            if !job.parts.is_empty() { parts.push(format!("# Main parts, as they were read off the picture\n{}", list(job.parts.iter().map(|part| if part.bones.is_empty() { part.name.clone() } else { format!("{} (bones: {})", part.name, part.bones.join(", ")) }).collect()))) }
            if !job.plan.is_empty() { parts.push(format!("# Your own full request, from the picture\n{}", job.plan)) }
            parts.push(format!("# Target\n{}", if data.target.is_empty() { job.made.told() } else { format!("{} (for bb_project)", data.target) }));
            parts.push(if job.finished { "# Where the work stands\nThe model is finished and stands in Blockbench. When the changes are made, desk_submit with stage change.".into() } else {
                let order: Vec<String> = STAGES.iter().map(|name| format!("{name}: {}", if work.approved.contains_key(*name) { "done" } else if *name == work.stage { "you are here" } else { "not yet" })).collect();
                format!("# Where the work stands\n{}\nIn the words of bb_brief: shape is brief to form, texture is uv to texture, animation is the rest up to final. Where a bb_ tool tells you to move on, this order still holds.", order.join("\n"))
            });
            let found: Vec<String> = job.lines.get(&work.stage).into_iter().flatten().map(|line| format!("{} {}", line.saw, line.does)).collect();
            if !found.is_empty() && !job.finished { parts.push(format!("# What the second look found in this stage so far\n{}", list(found))) }
            if !work.notes.is_empty() { parts.push(format!("# What the user has said on the way\n{}", list(work.notes.iter().map(|note| note.text.clone()).collect()))) }
            parts.push(format!("# Pictures and 3D files\n{}", if data.refs.is_empty() { "none".into() } else { format!("{}\nLook at them with desk_references before anything else.", list(data.refs.iter().map(|item| format!("{} ({})", item.name, match item.kind.as_str() { "model" => "3D file", "design" => "your own design, which the model is made from", _ => "picture" })).collect())) }));
            parts.push(format!("Texts that the user reads (names of parts, lines for desk_progress, summaries) are in {}, short and in everyday words.", lang::name()));
            text(parts.join("\n\n"), false)
        })
    }
    fn references(&self, wanted: Option<&str>) -> Answer {
        let (refs, folder) = self.desk(|desk| (desk.data.refs.clone(), desk.refs()))?;
        let none = refs.is_empty();
        let refs: Vec<_> = refs.into_iter().filter(|item| wanted.is_none_or(|wanted| item.name == wanted || wanted.contains(&item.id))).collect();
        if refs.is_empty() { return Ok(text(if none { "There is no picture." } else { "None has that name. Call it without ref to see all." }, false)) }
        let mut content = vec![];
        for item in refs {
            let picture = item.kind != "model";
            let mut lines = vec![format!("## {}", item.name), format!("file for {}: {}", if picture { "bb_reference" } else { "bb_mesh" }, crate::door::outside(&folder.join(&item.file)))];
            for mark in item.marks.iter().filter(|mark| !mark.note.is_empty()) { lines.push(format!("mark {}: {}", mark.n, mark.note)) }
            content.push(words(lines.join("\n")));
            if picture { content.push(shown(&folder.join(item.sheet.as_ref().unwrap_or(&item.file)), 1400)) }
        }
        Ok(json!({ "content": content }))
    }
    /// The AI has looked at the picture and says what it sees.
    fn plan(&self, args: &Value) -> Answer {
        let plan = args["request"].as_str().unwrap_or("").trim().to_string();
        if plan.chars().count() < 200 { return Err("The request is too thin. Write it the way a demanding customer with the picture in hand would: every main part with its form, proportion and depth, what runs in curves, what is sharp, materials and colours, what glows, what moves, how much detail.".into()) }
        let parts = parts_in(&args["parts"]);
        if parts.len() < 2 { return Err("Name the main parts, two at least.".into()) }
        let name = args["name"].as_str().unwrap_or("").trim().chars().take(40).collect::<String>();
        self.desk(|desk| {
            let named = desk.work(&self.slot).job.named || name.is_empty();
            if !named && self.slot == "A" { desk.data.name = name.clone() }
            let job = &mut desk.work(&self.slot).job;
            if !named && self.slot != "A" { job.name = name.clone() }
            (job.parts, job.plan) = (parts, plan);
            if job.made.kind.is_empty() && let Some(kind) = args["kind"].as_str().filter(|kind| KINDS.contains(kind)) {
                job.made.kind = kind.into();
                job.made.settle();
            }
        })?;
        self.save_desk();
        self.changed();
        Ok(text("Noted. The user sees the parts. Now build the shape, part by part: before each one desk_progress with its name.", false))
    }
    fn progress(&self, args: &Value) -> Value {
        let word = |name: &str| args[name].as_str().unwrap_or("").trim().chars().take(140).collect::<String>();
        let (part, line) = (word("part"), word("line"));
        self.set(|work| {
            let job = &mut work.job;
            // Starting the next part says that the one before stands.
            let before = std::mem::replace(&mut job.busy, part.clone());
            if !before.is_empty() && before != part && !job.ready.contains(&before) { job.ready.push(before) }
            job.ready.retain(|name| *name != part);
            if !line.is_empty() { add_line(job, &work.stage, String::new(), line) }
        });
        text("ok", false)
    }
    /// What stands in Blockbench, for a script that asks for it.
    async fn with_model(&self, library: String, code: &str) -> String {
        if !library.contains("model.") && !code.contains("model.") { return library }
        let now = if self.frame().is_some() { self.act("compile", json!([])).await.ok() } else { None };
        let now = now.and_then(|now| serde_json::from_str::<Value>(now["content"].as_str()?).ok()).unwrap_or_default();
        format!("const model = {};\n{library}", outline(&now))
    }
    /// Runs what the AI has calculated and hands the result to a tool.
    async fn script(self: &Arc<Self>, args: &Value) -> Value {
        if let Some(library) = args["library"].as_str() { *self.library.lock().unwrap() = library.into() }
        let (mut library, code) = (self.library.lock().unwrap().clone(), args["code"].as_str().unwrap_or("").to_string());
        if let Err(problem) = crate::script::fits(&library, &code) { return text(problem, true) }
        library = self.with_model(library, &code).await;
        // A script may not take the whole program with it, however deep it goes.
        let (say, heard) = tokio::sync::oneshot::channel();
        let _ = std::thread::Builder::new().stack_size(32 << 20).spawn(move || say.send(crate::script::run(&library, &code)));
        let (value, printed) = match timeout(Duration::from_secs(30), heard).await {
            Ok(Ok(Ok(result))) => result,
            Ok(Ok(Err(problem))) => return text(problem, true),
            _ => return text("The script took longer than 30 seconds. Split it: one part of the model at a time.", true),
        };
        let Some(tool) = args["tool"].as_str() else {
            let value = value.map(|value| value.to_string().chars().take(8000).collect::<String>()).unwrap_or_else(|| "nothing returned".into());
            return text(if printed.is_empty() { value } else { format!("{printed}\n{value}") }, false);
        };
        if !tool.starts_with("bb_") { return text("tool must be one of the bb_ tools.", true) }
        let calls = match value {
            Some(Value::Array(all)) if all.iter().all(Value::is_object) && !all.is_empty() => all,
            Some(one) if one.is_object() => vec![one],
            _ => return text(format!("The script returned nothing that {tool} could take: return an object with its arguments."), true),
        };
        let mut content = vec![];
        if !printed.is_empty() { content.push(words(printed)) }
        let (count, writes) = (calls.len(), self.app.writers.contains(tool));
        for (n, call) in calls.into_iter().take(20).enumerate() {
            let result = self.call(tool, call, writes).await;
            if count > 1 { content.push(words(format!("Call {} of {count}:", n + 1))) }
            content.extend(result["content"].as_array().cloned().unwrap_or_default());
            if result["isError"] == true { return json!({ "content": content, "isError": true }) }
        }
        json!({ "content": content })
    }
    /// Nothing to go by yet but words, and nothing built.
    fn undesigned(&self) -> bool {
        self.running.load(SeqCst) && self.desk(|desk| {
            let work = desk.work(&self.slot);
            work.stage == "shape" && !work.job.finished && desk.data.refs.is_empty()
        }).unwrap_or(false)
    }
    /// Ideas side by side, judged by somebody who sees them for the first time. Then one of them becomes the picture.
    async fn design(self: &Arc<Self>, args: &Value) -> Answer {
        if let Some(library) = args["library"].as_str() { *self.library.lock().unwrap() = library.into() }
        let (library, code) = (self.library.lock().unwrap().clone(), args["code"].as_str().unwrap_or("").to_string());
        self.live.lock().unwrap().tool = Some(json!({ "name": "desk_design", "label": null, "since": now() }));
        self.changed();
        let result = async {
            let (say, heard) = tokio::sync::oneshot::channel();
            let _ = std::thread::Builder::new().stack_size(32 << 20).spawn(move || say.send(crate::script::run(&library, &code)));
            let Ok(Ok(result)) = timeout(Duration::from_secs(30), heard).await else { return Err("The script took longer than 30 seconds.".into()) };
            let (value, printed) = result?;
            let designs = design::read(&value.unwrap_or_default())?;
            let mut content = vec![];
            if !printed.is_empty() { content.push(words(printed)) }
            if let Some(take) = args["take"].as_str() {
                let one = designs.iter().find(|design| design.name == take).ok_or_else(|| format!("None of them is called {take}. There are: {}.", designs.iter().map(|design| design.name.as_str()).collect::<Vec<_>>().join(", ")))?;
                let (picture, scale) = one.picture();
                let item = self.desk(|desk| desk.set_design(&one.name, &design::png(picture)).map(|item| (desk.refs().join(&item.file), item)))??;
                self.save_desk();
                let [left, bottom, right, top] = one.bounds();
                content.push(words(format!("This drawing is your picture from now on. The user sees it, the second pair of eyes will lay the model beside it: its outline, proportions and colours are binding, depth and fine detail go beyond it.\nFile for bb_reference: {}\nIt is {:.1} wide and {:.1} high, {scale:.1} picture pixels to a model pixel; x {left:.1} to {right:.1}, y {bottom:.1} to {top:.1}. Your outlines are model pixels already: keep them in the library and build from them with cover, claw and between.", crate::door::outside(&item.0), right - left, top - bottom)));
                content.push(shown(&item.0, 1400));
                return Ok(json!({ "content": content }));
            }
            if designs.len() < 3 && self.sketched.load(SeqCst) > 0 {
                for one in &designs {
                    let picture = design::png(design::sheet(std::slice::from_ref(one)));
                    content.push(json!({ "type": "image", "data": to_base64(&picture), "mimeType": "image/png" }));
                    let quick = self.job(|job| job.quick)?;
                    let judged = if !quick && self.sketched.fetch_add(1, SeqCst) < 4 { crate::run::better(self, &picture).await } else { None };
                    if let Some(judged) = judged { content.push(words(judged)) }
                }
                content.push(words("Nothing is settled yet. Draw it again, or send it with take."));
                return Ok(json!({ "content": content }));
            }
            if designs.len() < 3 { return Err("Three ideas at least, that differ in their outline and not only in ornament. To keep one of them: take, with its name.".into()) }
            let sheet = design::png(design::sheet(&designs));
            let names: Vec<String> = designs.iter().map(|design| design.name.clone()).collect();
            content.push(json!({ "type": "image", "data": to_base64(&sheet), "mimeType": "image/png" }));
            let quick = self.job(|job| job.quick)?;
            let judged = if !quick && self.sketched.fetch_add(1, SeqCst) < 2 { crate::run::choose(self, &sheet, &names).await } else { None };
            content.push(words(format!("From left to right: {}. Each in colour, as a black outline, and at the size of an inventory slot.\n\n{}", names.join(", "), judged.unwrap_or_else(|| "Look long. Which one is known at the size of a slot? Which one would a player remember?".into()))));
            content.push(words("Now draw the best one again, better: take the advice, sharpen the one idea that makes it special, add the second layer of form (bevels, channels, rivets, wraps, broken places) as shapes of their own, set the colours. Look at it, and when it is as good as you can make it, send it with take."));
            Ok(json!({ "content": content }))
        }.await;
        self.live.lock().unwrap().tool = None;
        self.changed();
        result
    }
    /// One painter for a whole surface: the script says what colour each place on the model has.
    async fn paint(self: &Arc<Self>, args: &Value) -> Value {
        if let Some(library) = args["library"].as_str() { *self.library.lock().unwrap() = library.into() }
        let (library, code) = (self.library.lock().unwrap().clone(), args["code"].as_str().unwrap_or("").to_string());
        let label = args["label"].as_str().unwrap_or("").trim().to_string();
        self.live.lock().unwrap().tool = Some(json!({ "name": "bb_paint", "label": label, "since": now() }));
        self.changed();
        let result = self.painted(args, library, code, &label).await;
        self.live.lock().unwrap().tool = None;
        self.changed();
        result.unwrap_or_else(|problem| text(problem, true))
    }
    async fn painted(self: &Arc<Self>, args: &Value, library: String, code: String, label: &str) -> Answer {
        crate::script::fits(&library, &code)?;
        let library = self.with_model(library, &code).await;
        let frame = self.frame().ok_or_else(|| t("error.blockbenchClosed"))?;
        let value = frame.ask(json!({ "act": "paint", "args": [{ "start": crate::script::painter(), "library": library, "code": code, "parts": args["parts"].as_array().cloned().unwrap_or_default(), "now": code.contains("now") || library.contains(".now"), "label": if label.is_empty() { "Paint" } else { label }, "kind": self.kind() }] }), Duration::from_secs(160)).await?;
        let printed = value["printed"].as_str().unwrap_or("").to_string();
        self.matched.store(false, SeqCst);
        self.soil("ai", if label.is_empty() { "@step.bb_paint".to_string() } else { label.into() });
        let mut content = vec![words(format!("{}{} pixels painted in {} colours{}. Below: front, at an angle, back{}. Look for a pattern that breaks off at the border of a cube, for grain without meaning and for parts that run into each other.", if printed.is_empty() { String::new() } else { format!("{printed}\n") }, number(&value, "painted"), number(&value, "colours"), match number(&value, "shines") { 0 => String::new(), n => format!(", {n} of them glow") }, if args["close"].is_string() { ", and that part from near" } else { "" }))];
        let pictures = self.act("render", json!([{ "yaws": [0, 35, 180], "pitch": 10, "size": 760, "type": "image/webp", "paper": PAPER }])).await.unwrap_or_default();
        content.extend(pictures.as_array().into_iter().flatten().filter_map(|url| shown_url(url.as_str()?)));
        if let Some(part) = args["close"].as_str() {
            match self.act("render", json!([{ "yaws": [0, 40], "pitch": 14, "size": 900, "type": "image/webp", "paper": PAPER, "parts": [part] }])).await { Ok(pictures) => content.extend(pictures.as_array().into_iter().flatten().filter_map(|url| shown_url(url.as_str()?))), Err(problem) => content.push(words(problem)) }
        }
        content.extend(self.blank().await.map(words));
        Ok(json!({ "content": content }))
    }
    /// Parts that still have the colour of nothing.
    async fn blank(&self) -> Option<String> {
        let names = self.act("unpainted", json!([])).await.ok()?;
        let names: Vec<&str> = names.as_array()?.iter().filter_map(Value::as_str).collect();
        (!names.is_empty()).then(|| format!("Without paint yet, {} in all: {}{}", names.len(), names.iter().take(25).copied().collect::<Vec<_>>().join(", "), if names.len() > 25 { ", .." } else { "" }))
    }
    /// The pictures that the second pair of eyes gets, whenever the AI wants them.
    async fn glimpse(&self, args: &Value) -> Answer {
        let yaws: Vec<i64> = args["from"].as_array().into_iter().flatten().filter_map(|from| from.as_i64().or_else(|| Some(match from.as_str()? { "front" => 0, "angle" => 40, "side" => 90, "back" => 180, "other_angle" => -40, "other_side" => -90, "back_angle" => 220, _ => return None }))).take(6).collect();
        let yaws = if yaws.is_empty() { vec![0, 40, 90] } else { yaws };
        let parts = args["parts"].as_array().cloned().unwrap_or_default();
        let pictures = self.act("render", json!([{ "yaws": yaws, "pitch": args["pitch"].as_i64().unwrap_or(10).clamp(-85, 85), "size": if yaws.len() < 3 { 1200 } else { 900 }, "type": "image/webp", "paper": PAPER, "parts": parts, "alone": args["alone"] == true }])).await?;
        let mut content: Vec<Value> = pictures.as_array().into_iter().flatten().filter_map(|url| shown_url(url.as_str()?)).collect();
        if content.is_empty() { return Err("There is nothing to see yet.".into()) }
        if args["moving"] == true { content.extend(crate::run::moments(self).await) }
        Ok(json!({ "content": content }))
    }
    async fn submit(&self, args: &Value) -> Answer {
        let finished = self.job(|job| job.finished)?;
        let stage = args["stage"].as_str().filter(|stage| *stage == "change" || STAGES.contains(stage)).ok_or("stage must be one of shape, texture, animation, change.")?;
        let summary = args["summary"].as_str().unwrap_or("").trim().to_string();
        let at = self.work(|work| work.stage.clone())?;
        if !finished && stage != at { return Err(format!("The work is in the {at} stage. Hand that in first.")) }
        let facts = self.act("facts", json!([])).await.map_err(|_| "Blockbench is not open. End your turn.")?;
        if number(&facts, "cubes") == 0 { return Err("There is no model in Blockbench yet.".into()) }
        // Whoever has a picture looks at both side by side first. Twice is enough: a thing seen at an angle may not fit it.
        let picture = self.desk(|desk| desk.data.refs.iter().any(|item| item.kind != "model"))?;
        if picture && stage == "shape" && !self.matched.load(SeqCst) && !self.shown_to_itself.lock().unwrap().contains("shape") && self.refused.fetch_add(1, SeqCst) < 2 {
            return Err("Not yet: the model has changed since you last laid it beside the picture. Call bb_match (bb_reference first if you have not), look at both, and repair every difference that a person would notice, large ones first: width, length, direction of each part, missing hooks and points. Look also at how the outline is made: no steps where the picture is smooth, nothing loose. Then hand it in.".into());
        }
        // The first time it sees what the second pair of eyes will see, and has the chance to be quicker.
        if self.running.load(SeqCst) && ["shape", "texture"].contains(&stage) && self.shown_to_itself.lock().unwrap().insert(stage.into()) {
            if stage == "shape" { self.part_planes().await }
            let mut content = vec![words(format!("Before the {stage} goes: these are the pictures that a strict second pair of eyes is about to get: front, angle, side, back, back at an angle, then close-ups from top to bottom, front and angle. Look at every one as if you had not made it. What would you find fault with? Steps in an outline, a blunt tip, a gap, a part that hangs in the air, an empty area, paint that stops at a border, a side that was forgotten? Repair that now, then desk_submit again. If there is truly nothing, submit at once."))];
            content.extend(crate::run::sights(self).await);
            return Ok(json!({ "content": content }));
        }
        if stage == "texture" && number(&facts, "textures") == 0 { return Err("Nothing is painted yet: that is what desk_paint is for.".into()) }
        if stage == "shape" || stage == "change" { self.part_planes().await }
        let parts = parts_in(&args["parts"]);
        self.refused.store(0, SeqCst);
        self.set(|work| {
            let job = &mut work.job;
            if !parts.is_empty() { job.parts = parts }
            job.busy.clear();
            job.ready = job.parts.iter().map(|part| part.name.clone()).collect();
        });
        self.log("handed in", &summary);
        if self.running.load(SeqCst) { *self.submitted.lock().unwrap() = Some(Submission { stage: stage.into(), summary }) } else {
            // Somebody talks to this AI in the terminal: nobody else looks at it, so it goes on by itself.
            self.entitle(&stage_title(stage)).await;
            if let Some(next) = STAGES.get(rank(stage) + 1).filter(|_| stage != "change") { self.set(|work| work.stage = (*next).into()) }
            self.dress().await;
            return Ok(text(format!("The {stage} is kept as a version. Ask the user what they think, or go on."), false));
        }
        Ok(text(format!("The {stage} is handed in. Change nothing more and end your turn now with one short sentence. {}", if stage == "animation" { "If something is still wrong, the next message says so; if none comes, the model is finished." } else { "The answer comes as the next message." }), false))
    }
    /// Cubes that share a plane flicker in the game. A hair's breadth between them is enough, and nobody has to think of it.
    async fn part_planes(&self) {
        for _ in 0..2 {
            let Ok(found) = self.act("flicker", json!([])).await else { return };
            let change: Vec<Value> = found["lift"].as_array().into_iter().flatten().take(400).map(|one| json!({ "ref": one["cube"], "inflate": one["inflate"] })).collect();
            if change.is_empty() || self.job(|job| job.made.java()).unwrap_or(true) { return }
            self.log("parted", format!("{} pairs of cubes shared a plane", number(&found, "pairs")));
            if !self.tool("bb_edit", json!({ "label": "No two faces in one plane", "change": change })).await.is_ok_and(|result| result["isError"] != true) { return }
        }
    }
    pub fn take_submission(&self) -> Option<Submission> {
        self.submitted.lock().unwrap().take()
    }
    pub fn began_talk(&self, talk: &str, model: &str) {
        let _ = self.job(|job| job.talk = talk.into());
        self.live.lock().unwrap().model = model.into();
        self.save_desk();
        self.changed();
    }
    pub fn checking(&self, on: bool) {
        self.live.lock().unwrap().checking = on;
        self.changed();
    }
    /// Gives a stage its place in the row of versions.
    pub async fn pass(&self, stage: &str) -> Option<u32> {
        self.entitle(&stage_title(stage)).await
    }
    pub fn picture(&self, name: &str) -> Option<Value> {
        let path = self.desk(|desk| desk.data.refs.iter().find(|item| item.name == name).map(|item| desk.refs().join(&item.file))).ok()??;
        Some(shown(&path, 1100)).filter(|picture| picture["type"] == "image")
    }

    // ---- an AI in the terminal of the expert view

    pub fn start_ai(self: &Arc<Self>, kind: &str, size: Size) -> Answer<()> {
        if self.terminal.lock().unwrap().running() { return Ok(()) }
        if self.running.load(SeqCst) { return Err(t("error.busyAlone")) }
        self.write_guide()?;
        let command = ai::command(kind, &self.app, self)?;
        let session = self.clone();
        ai::start(&self.app, &self.id, &self.terminal, command, size, move |code| {
            session.app.push("terminal", json!({ "id": session.id, "data": format!("\r\n\x1b[2m{}\x1b[0m\r\n", lang::with("program.ended", "code", code)) }));
            session.live.lock().unwrap().ai = "off";
            session.changed();
        })?;
        self.live.lock().unwrap().ai = "on";
        self.changed();
        Ok(())
    }
    /// Claude Code reads the one, Codex the other, with what is different about its hands and eyes. Only in this folder: the user's own settings and skills stay as they are.
    pub fn write_guide(&self) -> Answer<()> {
        let guide = format!("{GUIDE}\n# How to model\n\nWhere this and the desk differ, the desk goes first.\n\n{}\n", self.app.tools["skill"].as_str().unwrap_or(""));
        for (name, first) in [("CLAUDE.md", ""), ("AGENTS.md", CODEX)] { fs::write(self.folder.join(name), format!("{first}{guide}")).map_err(crate::util::say(t("error.sessionFolder")))? }
        Ok(())
    }

    pub async fn close(&self) {
        self.halt.notify_waiters();
        self.film_halt.notify_waiters();
        self.put_away().await;
        self.closed.store(true, SeqCst);
        self.stirred.notify_one();
        self.terminal.lock().unwrap().stop();
    }
}

fn newest_at(versions: &[Value]) -> u64 {
    versions.last().and_then(|version| version["at"].as_u64()).unwrap_or(0)
}
fn parts_in(list: &Value) -> Vec<crate::store::Part> {
    let mut parts: Vec<crate::store::Part> = serde_json::from_value(list.clone()).unwrap_or_default();
    parts.retain(|part| !part.name.trim().is_empty());
    parts.truncate(12);
    parts
}
/// The newest few of a stage are enough to follow it.
pub fn add_line(job: &mut Job, stage: &str, saw: String, does: String) {
    let lines = job.lines.entry(stage.into()).or_default();
    // What it is doing now takes the place of what it was doing before.
    if saw.is_empty() { lines.retain(|line| !line.saw.is_empty()) }
    lines.push(crate::store::Line { saw, does });
    let extra = lines.len().saturating_sub(5);
    lines.drain(..extra);
}

/// From the way pages send pictures to the way tools do.
fn shown_url(url: &str) -> Option<Value> {
    let (head, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    Some(json!({ "type": "image", "data": data, "mimeType": head }))
}
/// A picture for the AI, not larger than it can use.
/// What the engine says about a model, without the remarks that do not hold for finely built ones: thin and turned cubes are
/// what these are made of, the texture is laid out here, and faces in one plane are parted when the form is handed in.
fn quieter(said: &str) -> String {
    const NOISE: [&str; 11] = ["geo.subpixel", "geo.budget", "geo.odd_angle", "geo.zfight", "uv.", "tex.density", "tex.unpainted", "tex.colors", "flat.edge_on", "geo.thick", "geo.flat_body"];
    let mut lines: Vec<&str> = said.lines().filter(|line| {
        let line = line.trim_start();
        !["[tell] ", "[note] "].iter().filter_map(|mark| line.strip_prefix(mark)).any(|rest| NOISE.iter().any(|noise| rest.starts_with(noise))) && !line.starts_with("Fixed: ")
    }).collect();
    if lines.last() == Some(&"New findings:") { lines.pop(); }
    lines.join("\n")
}
pub fn shown(path: &std::path::Path, limit: u32) -> Value {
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

/// What stands in Blockbench, as bb_build takes it: for scripts that work on what is there.
fn outline(file: &Value) -> Value {
    fn walk(nodes: &Value, parent: &Value, groups: &Value, owner: &mut std::collections::HashMap<String, Value>, bones: &mut Vec<Value>) {
        for node in nodes.as_array().into_iter().flatten() {
            if let Some(cube) = node.as_str() {
                owner.insert(cube.into(), parent.clone());
                continue;
            }
            // Newer files keep the bones beside the tree, older ones in it.
            let bone = groups.as_array().into_iter().flatten().find(|group| group["uuid"] == node["uuid"]).unwrap_or(node);
            bones.push(json!({ "name": bone["name"], "parent": parent, "pivot": bone["origin"], "rotation": bone["rotation"] }));
            walk(&node["children"], &bone["name"], groups, owner, bones);
        }
    }
    let (mut owner, mut bones) = (Default::default(), vec![]);
    walk(&file["outliner"], &Value::Null, &file["groups"], &mut owner, &mut bones);
    let cubes: Vec<Value> = file["elements"].as_array().into_iter().flatten().filter(|cube| cube["type"] == "cube" || cube["type"].is_null()).map(|cube| {
        let side = |n: usize| ((cube["to"][n].as_f64().unwrap_or(0.0) - cube["from"][n].as_f64().unwrap_or(0.0)) * 1000.0).round() / 1000.0;
        let or_zero = |value: &Value| if value.is_array() { value.clone() } else { json!([0, 0, 0]) };
        json!({ "name": cube["name"], "bone": owner.get(cube["uuid"].as_str().unwrap_or("")), "from": cube["from"], "size": [side(0), side(1), side(2)], "pivot": or_zero(&cube["origin"]), "rotation": or_zero(&cube["rotation"]), "inflate": cube["inflate"].as_f64().unwrap_or(0.0) })
    }).collect();
    json!({ "cubes": cubes, "bones": bones })
}

/// How long Blockbench may be busy with one thing before it counts as stuck.
const PATIENCE: Duration = Duration::from_secs(60);

/// Codex runs tools out of a little program. What they show stays in there, unseen, unless that program passes it on.
const CODEX: &str = r#"# Your tools in Codex

The tools of the "blockbench" server are all you have and all you need. Where you call tools through `exec`, they are
`tools.mcp__blockbench__desk_task(..)` and so on; those of a server called "blockwebai" are the same ones. Their pictures
reach your eyes ONLY when your code passes them on. Call every tool this way:

```js
// @exec: {"yield_time_ms": 120000, "max_output_tokens": 30000}
const see = (r) => { for (const c of r.content) c.type === "image" ? image(c) : text(c.text); };
see(await tools.mcp__blockbench__bb_look({}));
```

- You work with your eyes. After every build and every painting, look, and say to yourself what is weak in what you see
  before you go on. A model that nobody has looked at is a bad model.
- To read a tool's whole description and arguments: text(ALL_TOOLS.find((t) => t.name === "mcp__blockbench__bb_build").description).
  Do that once for each tool before its first use: bb_build, bb_look, bb_paint, desk_script, desk_paint, desk_submit.
- Never end your answer with a plan or a question. Work until the stage is handed in with desk_submit.
- Take the time it needs. A rich weapon is 150 to 400 cubes and dozens of calls. Ten boxes with a colour are not a result.

"#;
/// What pictures lie on: both snow and coal stand out from it.
pub const PAPER: &str = "#565c66";
const GUIDE: &str = r#"# Modelling desk

You turn a picture or a few words into a finished Minecraft model, alone. The user has given it to you and does something
else meanwhile: nobody answers questions, nobody approves on the way. Everything goes through the tools of the
"blockbench" server. No file edits, no shell, no web.

You are a proud pixel artist whose models are bought because nobody can tell how they were made. You work with your
eyes: build or paint a piece, look at it, say to yourself what is weakest, repair that, look again. Your first version is
never the one you hand in.

0. **Design, when there is no picture.** You are the designer then, and this decides more than anything after it. Settle
   the idea in one sentence: whose it was, what happened to it, the one thing about it that a player would tell a friend.
   ONE idea, told by one large figure or object that is part of how the thing is built: a head that is the guard, a beast
   that bites the blade, a root grown around a shaft. A plain blade on a plain hilt with a special colour is the thing
   everybody has. But it stays a weapon that is read in one second: the end that does the work takes half of the length
   or more, is large, clear and nothing stands in front of it or is louder. Then draw with desk_design. We build large and make it small in the hand
   later, so that there is room for detail: a sword, staff, axe or bow 100 to 125 model pixels long, a dagger 60 to 80, a
   block 16, a creature in its true size.
   - three to five outlines that really differ: another main object, another rhythm, another balance
   - one thing to look at first, two or three others, each with air around it, and only then small things to find from near
     (teeth, rivets, a nick, a patch sewn on). Six good ideas on one hilt are a heap: take out what nobody would miss
   - something uneven that has a reason: a broken edge, something that hangs on one side only, one tooth missing
   - three or four materials that stand apart at a glance (never brown beside brown, never two greys), and one rare bright
     colour exactly where the story happens, large enough to be seen in an inventory slot
   Redraw the best one: first clearer, then richer, with its second layer of form as shapes of their own, and take it. From then on it is your
   picture. "High detail", "detailed", "epic" and the like mean every surface worked out, not more things on it.
   Names a thing or a scene you do not know for certain? Say so in the design's idea and keep to what the words say.
1. **Look.** desk_task, then desk_references. Look long. Then desk_plan: the main parts, and the full request that a
   demanding customer would have written for this picture. This request decides the quality, so spend thought on it:
   - each main part: its outline, its proportion to the whole, which way it bends, where it is widest, how deep it is
   - what runs in curves (claws, hooks, horns, sabres), what is straight, what comes to a point, what has a sharp edge
   - what makes this one itself: the two or three things a person would name
   - materials with their colours, dark to light; where light falls; what glows; what would move
   - how much detail: go by the picture, not by a number a tool suggests. A rich weapon is detail showpiece in bb_brief with
     limits.cubes 400; 250 to 500 cubes and plates are right. Far more make the texture coarser. A plain object stays plain.
   Something held is built 100 to 125 model pixels long, whatever a tool says about sizes (not when the target is plain Java:
   there it has to fit into 48).
   Where a tool or its guide says to ask or show the user: decide yourself, as a careful craftsman would.
   A picture that lies aslant: count and name what you see after bb_reference has turned it upright, and send desk_plan again
   if the first was wrong.
2. **Shape.** First bb_project with the target that desk_task names, then bb_reference (it cuts the thing out and turns it
   upright), bb_brief, then build part by part, the large forms first. Say each part with desk_progress. Calculate, do not
   guess: desk_script brings helpers for what every model needs and hands their cubes straight to bb_build (always with
   exact: true, they are smooth because they are not rounded). Put the outlines into the library, you need them for painting.
   - **Blades** and whatever is flat and sharp: skins that lean, cut to the pixel, not piles of plates. Draw the lines of the
     blade from the hilt to the tip: edge, ridge, back. sheet('edge', bone, edge, ridge, 0.12, [1.7, 1.5, 0.1]) is the ground
     bevel, front and back; sheet('flat', bone, ridge, back, [1.7, 1.5, 0.1], [1, 0.9, 0.1]) the rest; holes: [bite, ..] for
     broken places; then rim('spine', bone, back, 0.5, [2, 1.8, 0.2]) closes the back and a rim 0.4 wide the edge.
   - **Round things along a line**: limb(name, bone, [[x, y, z], ..], [radius, .., 0]) for what grows and tapers (horn, root,
     tentacle, tail, neck), smooth, without joints. tube(..) for grips and bars: a wrapped grip is 7 to 10 short tubes, each a
     little aslant, thick and thin by turns. Very small claws: claw(name, bone, [[x, y, z, width], ..]).
   - **Bodies** (skull, head, hammer, pommel): box(name, bone, centre, [w, h, d], { x, y }) for the core, then large leaning
     slabs in front of it, slab(name, bone, [4 corners], thick, { centre }), for forehead, cheeks, jaw, brims, armour: few and
     large, flush with each other, and only then the small ones. Deep holes show the dark core. What is turned or faceted
     (ball, bell, crystal, ice, spike, tooth, icicle): solid(name, bone, a, b, [[along, radius], ..], { sides }).
     facet(name, bone, corners, { centre }) is a thin skin with an edge cut to the pixel, for wings, fins, folds of cloth.
     Every tooth, rivet, link and finger is a cube of its own, each a little different in length and lean.
   - Rings and bars: ring(..), between(name, bone, a, b, width, depth). Outlines that are thick all over: cover(..).
     plate(name, bone, outline, { z, holes }) for a coin, a feather, a rune, a torn cloth.
   What makes a shape good:
   - A smooth curve is a few long pieces, each turned a little more than the one before. Never a staircase of small unturned
     cubes, never a row of finger joints. What bb_trace gives is a stair: not for these models.
   - Everything is deep as well as wide. Guards, rings and heads wrap around, they are no pictures glued on a plate. From the
     side it must be as worth looking at as from the front, and the back is finished too.
   - The back is a back: the back of a head, of a hat, of a shield, neither a plain box nor the front once more.
   - Thick against thin, large against small. Parts stand in each other, nothing floats (but splinters that are meant to).
   A tool that asks for whole pixels, thicker cubes, fewer cubes or less depth there is wrong for these models.
   Left and right are the model's own: what stands left in the picture is its right side, +x.
   With replace: true every bone you name in bones is emptied first: name only those whose cubes you send.
   With the target plain Java cubes turn by 22.5 and 45 degrees around one axis only: no sheet, plate, facet or tube then.
   Bones: one for every main part, with plain names, because the user points at them later.
   After every part desk_look from the front, the side and at an angle, and near with parts; now and then bb_match (picture and model side by
   side). Repair the largest difference first. Then desk_submit shape, with the parts and their bones.
3. **Texture.** When the shape stands the desk lays out one fine texture for all of it, 3 to 5 texture pixels to a model
   pixel: no bb_uv, no bb_texture create. A shape that changes later gets its place by itself. Paint with desk_paint: your
   function is asked for every pixel and knows where it lies on the model, so light, grain, cracks and edges run on over all
   borders. One call for each material or part, with parts and close, and look after each. Colours first, as one table in
   the library:
   - each material a ramp of 6 to 8 colours from a cool, dark shadow to a warm, light edge: the hue moves with the light
     (bone: #2b1f1c #54413a #86705a #b39a78 #d3c19b #e8dcbc), and neighbours in the ramp can be told apart. Materials that
     touch differ in colour and in brightness. Nothing is plain grey, nothing is a ramp of one colour made darker
   - base: ramp(lit(p) and the height on the part). Dark in nooks and under overhangs, bright at edges: depthIn(outline)(p)
     below 0.5 is a lighter line, 0.5 to 1 a darker one, and an edge looks cut
   - then what the material does, along the form: strands of rope that run aslant, grain along the wood, folds in cloth, cast
     metal with a worn rim, patina in the nooks, rust in patches with a darker border, scales that grow smaller to the tip,
     suckers on a tentacle. It has a reason where it is. Blotches or noise over everything are no material
   - then what tells the story: a seam sewn up again, a nick, a row of stitches, wear where a hand rubs. And light: vein(..)
     for cracks that glow, with dark along them and a shine on what is near
   - the first thing to look at has the strongest contrast; the large quiet areas stay quiet
   A head, a skull, a figure made of several plates is ONE thing under one light: no edge line around each plate, its light
   and its cracks run on over all of them.
   Small things are painted one by one too: every tooth, coin and rivet has a light side and a dark side.
   Then bb_match and desk_look from all sides and from near, repair the weakest place, and desk_submit texture.
4. **Movement.** Small and smooth, what fits the thing: fire flickers, chains swing, a jaw opens a little, splinters float,
   light runs along a crack. Nothing that has no reason to move, but something a person sees within a few seconds.
   Lightning, fire and smoke stay at the edges and never cover the body: bb_effect with one plane and calm, colours from
   the picture, 8 frames at most (each is a whole texture). desk_look with moving shows it in several moments. For something that is held, bb_display with fit handheld, the grip, and size about 40 divided by
   the length in model pixels (a great sword 50), so that what was built large sits in the hand as a weapon does; look at it
   in first and third person, in the inventory and on the ground. Then desk_submit animation.

After desk_submit end your turn. The next message says what a second pair of eyes found, or sends you on. Take what they
found seriously and repair it properly, not by a token change; keep what is good.

The desk saves by itself after every change. Do not save or export.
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
    #[test]
    fn scripts_see_the_model() {
        let file = json!({ "outliner": [{ "uuid": "g", "children": ["a", { "uuid": "h", "children": ["b"] }] }], "groups": [{ "uuid": "g", "name": "blade", "origin": [0, 4, 0], "rotation": [0, 0, 0] }, { "uuid": "h", "name": "tip", "origin": [0, 9, 0], "rotation": [0, 0, 5] }],
            "elements": [{ "uuid": "a", "name": "core", "type": "cube", "from": [0, 1, 2], "to": [2, 4, 2.5], "origin": [1, 1, 1], "rotation": [0, 0, 20] }, { "uuid": "b", "name": "point", "type": "cube", "from": [0, 0, 0], "to": [1, 1, 1], "inflate": 0.2 }] });
        let (value, _) = crate::script::run(&format!("const model = {};", outline(&file)), "return [model.cubes.filter(({ bone }) => bone === 'tip')[0].inflate, model.cubes[0].size, model.bones[1].parent]").unwrap();
        assert_eq!(value.unwrap().to_string(), r#"[0.2,[2,3,0.5],"blade"]"#);
    }
    #[test]
    fn what_it_does_now_replaces_what_it_did() {
        let mut job = Job::default();
        for (saw, does) in [("", "a"), ("", "b"), ("too thin", "c"), ("", "d")] { add_line(&mut job, "shape", saw.into(), does.into()) }
        assert_eq!(job.lines["shape"].iter().map(|line| line.does.as_str()).collect::<Vec<_>>(), ["c", "d"]);
    }
}
