//! The whole program: every model, the windows that look at them, and everything they may ask for.
use crate::{ai::{self, Size, Terminal}, claude::Trouble, devices::{Device, Devices}, film, keep, lang::{self, t}, session::{Session, writers}, store::{Change, Desk, Made, Note, STAGES, WAYS, rank}, studio, update::{self, Update}, util::{Answer, now, save, say, short}, web};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{collections::{BTreeMap, HashMap, HashSet}, fs, path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::Ordering::SeqCst}};
use tokio::sync::{Notify, mpsc::UnboundedSender};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    /// Other devices in the home network may knock.
    network: bool,
    /// What a person reads. Empty: nobody has chosen yet.
    language: String,
    /// The model Claude Code starts with. "own": the one the user has set there.
    model: Option<String>,
    /// One try and no second look.
    quick: bool,
    /// How many models are made at the same time.
    many: usize,
    /// never, paint, step: when to ask before going on.
    ask: String,
    /// What the models were last made for, see store::WAYS.
    made: String,
    /// 0: from before the first of the ways had become the usual one.
    ways: u8,
    /// The user's mod.
    folder: String,
    expert: bool,
    /// How the last film was to be.
    film: film::Choice,
    /// An old Claude Code the user wants to keep.
    old_is_fine: String,
    /// Who builds: claude or codex. Empty: whichever is there.
    maker: String,
    /// What “Terminal” starts, program and arguments.
    #[serde(skip_serializing_if = "Option::is_none")]
    shell: Option<Vec<String>>,
}
impl Default for Settings {
    fn default() -> Self {
        Settings { network: false, language: String::new(), model: None, quick: false, many: 2, ask: "never".into(), made: WAYS[0].into(), ways: 0, folder: String::new(), expert: false, film: film::Choice::default(), old_is_fine: String::new(), maker: String::new(), shell: None }
    }
}
pub struct Client {
    pub device: Device,
    pub out: UnboundedSender<String>,
    pub end: Arc<Notify>,
    pub since: u64,
    pub only_looks: bool,
}
pub struct Open {
    pub address: std::net::Ipv4Addr,
    pub stop: Arc<Notify>,
}
pub struct App {
    pub home: PathBuf,
    /// The program's own files, apart from the user's.
    pub program: PathBuf,
    pub port: u16,
    /// Known to a second start of this program, which only opens a window.
    pub secret: String,
    pub devices: Devices,
    settings: Mutex<Settings>,
    pub clients: Mutex<HashMap<String, Client>>,
    pub desks: Mutex<BTreeMap<String, Desk>>,
    pub sessions: Mutex<BTreeMap<String, Arc<Session>>>,
    pub network: Mutex<Vec<Open>>,
    pub tools: Value,
    pub writers: HashSet<String>,
    pub quit: Notify,
    /// Something has changed that run.rs may have been waiting for.
    pub stirred: Notify,
    trouble: Mutex<Option<Trouble>>,
    /// Signing in and updating, in a terminal of their own.
    pub helper: Arc<Mutex<Terminal>>,
    helping: Mutex<&'static str>,
    /// Pages that film, by their key.
    pub rooms: Mutex<HashMap<String, Arc<film::Room>>>,
    /// Films are made one after another.
    pub filming: tokio::sync::Mutex<()>,
    pub update: Update,
    /// Held by whoever waits for an AI's answer outside a model's own run.
    answering: Arc<()>,
}

fn arg<T: DeserializeOwned>(args: &Value, n: usize) -> Answer<T> {
    serde_json::from_value(args[n].clone()).map_err(|_| t("error.badInput"))
}
fn short_text(value: &Value, most: usize) -> String {
    value.as_str().unwrap_or("").trim().chars().take(most).collect()
}

impl App {
    pub fn new(home: PathBuf, port: u16) -> Answer<Arc<App>> {
        let program = home.join(".program");
        fs::create_dir_all(home.join("desks")).map_err(say(t("error.folder")))?;
        fs::create_dir_all(&program).map_err(say(t("error.folder")))?;
        let mut settings: Settings = fs::read(program.join("settings.json")).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
        if settings.ways == 0 { (settings.ways, settings.made) = (1, WAYS[0].into()) }
        lang::choose(&settings.language);
        let tools: Value = serde_json::from_slice(web::file("tools.json").expect("built in").1).expect("made by our own build");
        let writers = writers(&tools["tools"]);
        let app = Arc::new(App {
            devices: Devices::open(program.join("devices.json")), home, program, port, secret: crate::util::secret(), settings: Mutex::new(settings), clients: Mutex::default(),
            desks: Mutex::default(), sessions: Mutex::default(), network: Mutex::default(), tools, writers, quit: Notify::new(), stirred: Notify::new(), trouble: Mutex::new(None), helper: Arc::default(), helping: Mutex::new(""), rooms: Mutex::default(), filming: Default::default(), update: Update::default(), answering: Arc::default(),
        });
        crate::film::sweep(&app);
        for desk in Desk::all(&app.home) { let _ = app.take_in(desk); }
        Ok(app)
    }
    /// What went wrong, for whoever looks for the reason later: on Windows and in the Dock nobody sees what a program prints.
    pub fn note(&self, text: &str) {
        eprintln!("[note] {text}");
        let path = self.program.join("log.txt");
        let old = fs::read_to_string(&path).unwrap_or_default();
        let start = old.len().saturating_sub(60_000);
        let start = (start..=old.len()).find(|at| old.is_char_boundary(*at)).unwrap_or(old.len());
        let _ = fs::write(&path, format!("{}{} {text}\n", &old[start..], crate::util::now() / 1000));
    }
    fn take_in(self: &Arc<Self>, desk: Desk) -> Answer<()> {
        let mut opened = vec![];
        for work in &desk.data.sessions { opened.push(Session::open(self, &desk, &work.slot)?) }
        self.desks.lock().unwrap().insert(desk.data.id.clone(), desk);
        self.sessions.lock().unwrap().extend(opened.into_iter().map(|session| (session.id.clone(), session)));
        Ok(())
    }

    // ---- settings

    fn setting<T>(&self, read: impl FnOnce(&Settings) -> T) -> T {
        read(&self.settings.lock().unwrap())
    }
    fn change_settings(&self, change: impl FnOnce(&mut Settings)) {
        let mut settings = self.settings.lock().unwrap();
        change(&mut settings);
        let _ = save(&self.program.join("settings.json"), serde_json::to_vec_pretty(&*settings).unwrap());
    }
    pub fn shell(&self) -> Vec<String> {
        let own = self.setting(|settings| settings.shell.clone()).filter(|shell| !shell.is_empty());
        own.unwrap_or_else(|| vec![if cfg!(windows) { "powershell.exe".into() } else { std::env::var("SHELL").unwrap_or("/bin/sh".into()) }])
    }
    /// The program that builds and that looks.
    pub fn maker(&self) -> &'static str {
        match self.setting(|settings| settings.maker.clone()).as_str() {
            "claude" => "claude",
            "codex" => "codex",
            _ if ai::find("claude").is_none() && ai::find("codex").is_some() => "codex",
            _ => "claude",
        }
    }
    pub fn model(&self) -> String {
        self.setting(|settings| settings.model.clone()).unwrap_or_else(|| "opus".into())
    }
    pub fn wants_network(&self) -> bool {
        self.setting(|settings| settings.network)
    }
    pub fn many(&self) -> usize {
        self.setting(|settings| settings.many.clamp(1, 4))
    }
    /// Does the user want to be asked before this stage?
    pub fn asks(&self, next: &str) -> bool {
        self.setting(|settings| settings.ask == "step" || (settings.ask == "paint" && next == "texture"))
    }
    pub fn old_is_fine(&self, version: &str) -> bool {
        self.setting(|settings| settings.old_is_fine == version)
    }
    fn configure(&self, change: &Value) -> Answer<()> {
        let one = |name: &str, known: &[&str]| change[name].as_str().filter(|value| known.contains(value)).map(str::to_string);
        self.change_settings(|settings| {
            if let Some(quick) = change["quick"].as_bool() { settings.quick = quick }
            if let Some(many) = change["many"].as_u64() { settings.many = many.clamp(1, 4) as usize }
            if let Some(ask) = one("ask", &["never", "paint", "step"]) { settings.ask = ask }
            if let Some(made) = one("made", &WAYS) { settings.made = made }
            if let Some(maker) = one("maker", &["claude", "codex"]) { settings.maker = maker }
            if let Some(expert) = change["expert"].as_bool() { settings.expert = expert }
            if let Some(model) = change["model"].as_str() { settings.model = Some(if ai::MODELS.contains(&model) { model.into() } else { "own".into() }) }
        });
        Ok(())
    }

    // ---- what is in the way

    pub fn trouble(&self) -> Option<Trouble> {
        self.trouble.lock().unwrap().clone()
    }
    pub fn set_trouble(&self, trouble: Option<Trouble>) {
        let changed = std::mem::replace(&mut *self.trouble.lock().unwrap(), trouble.clone()) != trouble;
        if changed { self.refresh() }
        if trouble.is_none() { self.stirred.notify_one() }
    }
    /// Starts one of the program's own commands because the user has pressed the button for it.
    fn help(self: &Arc<Self>, what: &'static str) -> Answer<()> {
        let command = ai::helper(self, what)?;
        let maker = self.maker();
        self.helper.lock().unwrap().end();
        *self.helping.lock().unwrap() = what;
        let app = self.clone();
        ai::start(self, "helper", &self.helper, command, Size { cols: 90, rows: 20 }, move |_| {
            *app.helping.lock().unwrap() = "";
            ai::ask_versions();
            let over = app.trouble().is_some_and(|trouble| match trouble.kind {
                "signin" => ai::signed_in(maker) != Some(false),
                "old" => ai::too_old(maker).is_none() && ai::version_of(maker).is_some_and(|version| version != trouble.text),
                _ => false,
            });
            if over { app.set_trouble(None) } else { app.refresh() }
        })?;
        self.refresh();
        Ok(())
    }

    // ---- news

    pub fn push(&self, event: &str, data: Value) {
        let text = json!({ "event": event, "data": data }).to_string();
        for client in self.clients.lock().unwrap().values() { let _ = client.out.send(text.clone()); }
    }
    /// To one window only.
    pub fn tell(&self, page: &str, event: &str, data: Value) {
        if let Some(client) = self.clients.lock().unwrap().get(page) { let _ = client.out.send(json!({ "event": event, "data": data }).to_string()); }
    }
    pub fn refresh(&self) {
        self.push("state", self.state());
    }
    /// The user may be in another program.
    pub fn attention(&self, session: &Session, what: &str) {
        self.push("attention", json!({ "id": session.id, "what": what }));
    }
    pub fn all(&self) -> Vec<Arc<Session>> {
        self.sessions.lock().unwrap().values().cloned().collect()
    }
    /// The newest window on this computer that can hold a Blockbench.
    pub fn window(&self) -> Option<String> {
        self.clients.lock().unwrap().iter().filter(|(_, client)| client.device.local && !client.only_looks).max_by_key(|(_, client)| client.since).map(|(page, _)| page.clone())
    }
    pub fn state(&self) -> Value {
        let jobs: Vec<Value> = self.all().iter().filter(|session| session.worth_showing()).filter_map(|session| {
            let (data, work) = session.desk(|desk| (desk.data.clone(), desk.work(&session.slot).clone())).ok()?;
            Some(session.state(&data, &work))
        }).collect();
        let settings = self.settings.lock().unwrap().clone();
        let trouble = self.trouble().map(|trouble| json!({ "kind": trouble.kind, "text": trouble.text, "until": trouble.until, "helping": *self.helping.lock().unwrap() }));
        json!({
            "blockbench": { "version": env!("BLOCKBENCH") },
            "version": update::VERSION,
            "update": self.update.state(),
            "language": lang::code(),
            "home": self.home.to_string_lossy(),
            "programs": ai::programs(self),
            "os": std::env::consts::OS,
            "films": film::able(),
            "jobs": jobs,
            "trouble": trouble,
            "settings": { "quick": settings.quick, "many": settings.many, "ask": settings.ask, "made": settings.made, "folder": settings.folder, "expert": settings.expert, "film": settings.film, "model": self.model() },
            "network": {
                "on": !self.network.lock().unwrap().is_empty(),
                "addresses": self.network.lock().unwrap().iter().map(|open| format!("http://{}:{}", open.address, self.port)).collect::<Vec<_>>(),
                "devices": self.devices.others().len(),
            },
        })
    }

    // ---- models

    pub fn at(&self, id: &str) -> Answer<Arc<Session>> {
        self.sessions.lock().unwrap().get(id).cloned().ok_or_else(|| t("error.gone"))
    }
    /// A new model from a file, from words, or from both.
    pub fn begin(self: &Arc<Self>, name: &str, file: Option<(&str, &[u8])>, words: &str, wish: &str, quick: Option<bool>, made: (&str, &str)) -> Answer<String> {
        let made = self.made(made);
        let mut desk = Desk::create(&self.home, name)?;
        if let Some((file, bytes)) = file && let Err(problem) = desk.add_reference(file, bytes) {
            let _ = fs::remove_dir_all(&desk.folder);
            return Err(problem);
        }
        desk.data.brief = words.trim().chars().take(20_000).collect();
        self.set_going(desk, wish, quick.unwrap_or_else(|| self.setting(|settings| settings.quick)), made, None)
    }
    /// One of several things that the user asked for in one sentence: its own model, beside the first.
    pub fn beside(self: &Arc<Self>, session: &Session, name: &str, brief: &str) -> Answer<String> {
        let (data, refs, job) = session.desk(|desk| (desk.data.clone(), desk.refs(), desk.work(&session.slot).job.clone()))?;
        let mut desk = Desk::create(&self.home, name)?;
        for item in &data.refs { fs::copy(refs.join(&item.file), desk.refs().join(&item.file)).map_err(say(t("error.fileSave")))?; }
        (desk.data.refs, desk.data.brief, desk.data.target) = (data.refs.clone(), brief.into(), data.target.clone());
        desk.work("A").job.read = 2;
        self.set_going(desk, &job.wish, job.quick, job.made.clone(), None)
    }
    /// The picture that was asked for.
    pub fn picture_for(&self, id: &str, file: &str, bytes: &[u8]) -> Answer<()> {
        let session = self.at(id)?;
        session.desk(|desk| desk.add_reference(file, bytes))??;
        session.set(|work| {
            let job = &mut work.job;
            job.problem.clear();
            if job.state == "stopped" { (job.state, job.queued) = ("waiting".into(), now()) }
        });
        self.stirred.notify_one();
        Ok(())
    }
    fn set_going(self: &Arc<Self>, mut desk: Desk, wish: &str, quick: bool, made: Made, note: Option<&str>) -> Answer<String> {
        let queued = now();
        let work = desk.work("A");
        (work.job.state, work.job.queued, work.job.wish, work.job.quick, work.job.made) = ("waiting".into(), queued, wish.trim().chars().take(500).collect(), quick, made);
        if let Some(note) = note { work.notes.push(Note { at: queued, text: note.into() }) }
        desk.save()?;
        let id = format!("{}.A", desk.data.id);
        self.take_in(desk)?;
        self.refresh();
        self.stirred.notify_one();
        Ok(id)
    }
    /// The way is remembered for the next model, the kind is not: the next picture shows something else.
    fn made(&self, (kind, way): (&str, &str)) -> Made {
        let made = Made::new(kind, way, &self.setting(|settings| if WAYS.contains(&settings.made.as_str()) { settings.made.clone() } else { WAYS[0].into() }));
        if WAYS.contains(&way) { self.change_settings(|settings| settings.made = way.into()) }
        made
    }
    /// What a model from elsewhere becomes, in the way that is usual here.
    pub fn made_of(&self, kind: &str) -> Made {
        self.made((kind, ""))
    }
    /// A desk whose model is there already.
    pub fn take_finished(self: &Arc<Self>, desk: Desk) -> Answer<String> {
        let id = format!("{}.A", desk.data.id);
        self.take_in(desk)?;
        self.refresh();
        Ok(id)
    }
    /// The same picture once more, for a different answer to it or for something else in the game.
    fn again(self: &Arc<Self>, session: &Session, other: &Value) -> Answer<String> {
        let (data, refs, job) = session.desk(|desk| (desk.data.clone(), desk.refs(), desk.work(&session.slot).job.clone()))?;
        let mut desk = Desk::create(&self.home, &lang::with(if other.is_object() { "again.other" } else { "again.name" }, "name", if job.name.is_empty() { &data.name } else { &job.name }))?;
        // A second try gets a design of its own.
        let theirs: Vec<_> = data.refs.iter().filter(|item| item.kind != "design").cloned().collect();
        for item in &theirs { fs::copy(refs.join(&item.file), desk.refs().join(&item.file)).map_err(say(t("error.fileSave")))?; }
        (desk.data.refs, desk.data.brief) = (theirs, data.brief.clone());
        let made = if other.is_object() { self.made((other["kind"].as_str().unwrap_or(""), other["way"].as_str().unwrap_or(""))) } else {
            desk.data.target = data.target.clone();
            if job.made.way.is_empty() { self.made(("", "")) } else { job.made.clone() }
        };
        desk.work("A").job.named = true;
        let note = if other.is_object() { "There is a model of this already, made for something else in the game. Build this one anew for its own target: it plays by other rules, so do not wish for the angles of the other." } else { "There is a first model of this already, and the user wants to see a different one beside it. Read the picture anew and decide differently wherever it leaves room: construction, depth, detail, how it moves." };
        self.set_going(desk, &job.wish, job.quick, made, Some(note))
    }
    async fn remove(&self, session: &Arc<Session>) -> Answer<()> {
        session.halt.notify_waiters();
        session.film_halt.notify_waiters();
        session.close().await;
        // Not deleted: whoever pressed the wrong button finds it in this folder.
        let bin = self.home.join("removed");
        fs::create_dir_all(&bin).map_err(say(t("error.folder")))?;
        let to = |name: &str| { let place = bin.join(name); if place.exists() { bin.join(format!("{name}-{}", short())) } else { place } };
        {
            let mut desks = self.desks.lock().unwrap();
            if let Some(desk) = desks.get_mut(&session.desk) {
                if desk.data.sessions.len() > 1 {
                    fs::rename(&session.folder, to(&format!("{}-{}", session.desk, session.slot))).map_err(say(t("error.folder")))?;
                    desk.data.sessions.retain(|work| work.slot != session.slot);
                    desk.save()?;
                } else {
                    fs::rename(&desk.folder, to(&session.desk)).map_err(say(t("error.folder")))?;
                    desks.remove(&session.desk);
                }
            }
        }
        self.sessions.lock().unwrap().remove(&session.id);
        Ok(())
    }
    /// The program ends. What was being made goes on at the next start.
    pub async fn close(&self) {
        let all = self.all();
        futures_util::future::join_all(all.iter().map(|session| session.close())).await;
        self.helper.lock().unwrap().stop();
        for desk in self.desks.lock().unwrap().values_mut().filter(|desk| desk.data.sessions.iter().any(|work| !work.job.state.is_empty())) { let _ = save(&desk.folder.join("desk.json"), serde_json::to_string_pretty(&desk.data).unwrap()); }
    }

    /// A window has gone, and with it the Blockbenches in it.
    pub fn left(&self, page: &str) {
        self.clients.lock().unwrap().remove(page);
        for session in self.all().into_iter().filter(|session| session.hosted_by(page)) {
            if session.expert.lock().unwrap().take().is_some() { session.name_own_edit() }
            session.lost(None);
        }
    }
    /// Nobody is looking, and nothing goes on without a window.
    pub fn idle(&self) -> bool {
        // One lock at a time: a terminal that is just printing holds its own and wants the windows.
        let nobody = self.clients.lock().unwrap().is_empty();
        nobody && self.network.lock().unwrap().is_empty() && !self.all().iter().any(|session| session.at_work())
    }

    /// Something goes on that an end of the program would tear apart.
    pub fn busy(&self) -> bool {
        Arc::strong_count(&self.answering) > 1 || self.helper.lock().unwrap().running() || self.filming.try_lock().is_err() || self.all().iter().any(|session| session.at_work())
    }

    // ---- everything a window may ask for

    pub async fn act(self: &Arc<Self>, device: &Device, act: &str, args: &Value) -> Answer {
        const HERE: [&str; 17] = ["lookForUpdate", "getUpdate", "noUpdate", "openFolder", "chooseFolder", "save", "network", "pairing", "devices", "allow", "forget", "quit", "signIn", "update", "oldIsFine", "expert", "startAi"];
        if HERE.contains(&act) && !device.local { return Err(t("error.onlyHere")) }
        let id = args[0].as_str().unwrap_or("");
        match act {
            "state" => return Ok(self.state()),
            "lookForUpdate" => return update::look(self).await.map(Into::into),
            "getUpdate" => drop(tokio::spawn(update::get(self.clone()))),
            "noUpdate" => update::stop(self),
            "describe" => {
                let words = short_text(&args[0], 20_000);
                if words.is_empty() { return Err(t("error.deskName")) }
                let name: String = words.lines().next().unwrap_or("").chars().take(40).collect();
                return self.begin(&name, None, &words, "", args[1]["quick"].as_bool(), (args[1]["kind"].as_str().unwrap_or(""), args[1]["way"].as_str().unwrap_or(""))).map(Into::into);
            }
            "again" => return self.again(&*self.at(id)?, &args[1]).map(Into::into),
            // Only as long as nothing has been built: afterwards it is another model.
            "madeFor" => {
                let made = self.made((args[1]["kind"].as_str().unwrap_or(""), args[1]["way"].as_str().unwrap_or("")));
                let session = self.at(id)?;
                session.set(|work| if work.job.state == "waiting" && work.job.began == 0 { work.job.made = made });
                self.refresh();
            }
            "remove" => {
                let session = self.at(id)?;
                self.remove(&session).await?;
                self.refresh();
            }
            "rename" => {
                let name = short_text(&args[1], 60);
                if name.is_empty() { return Ok(Value::Null) }
                let session = self.at(id)?;
                session.desk(|desk| {
                    if session.slot == "A" { desk.data.name = name.clone() }
                    let job = &mut desk.work(&session.slot).job;
                    if session.slot != "A" { job.name = name }
                    job.named = true;
                })?;
                session.set(|_| {});
            }
            "wish" => {
                let wish = short_text(&args[1], 500);
                let session = self.at(id)?;
                if !wish.is_empty() { session.note(format!("The user wishes: \"{wish}\". Work this in, also where the picture says otherwise.")) }
                session.set(|work| work.job.wish = wish);
            }
            "pause" | "stop" => {
                let session = self.at(id)?;
                session.set(|work| {
                    let job = &mut work.job;
                    job.state = if job.finished { "done" } else if act == "pause" { "paused" } else { "stopped" }.into();
                    // A change that is called off: back to the version before it.
                    if job.finished { job.changes.clear() }
                });
                let cancelled = session.job(|job| job.finished)?;
                session.halt.notify_waiters();
                if cancelled {
                    session.set(|work| work.job.talk.clear());
                    let shown = session.current();
                    session.set(|work| work.job.shown = shown);
                }
            }
            "goOn" => {
                let session = self.at(id)?;
                session.set(|work| {
                    let job = &mut work.job;
                    // Pressed twice, or on two devices.
                    if ["making", "waiting", "fixing"].contains(&job.state.as_str()) { return }
                    // Who was asked has waited long enough: it goes on at once.
                    if job.state != "asking" && job.queued == 0 { job.queued = now() }
                    job.state = if job.state == "asking" { "making" } else { "waiting" }.into();
                    job.problem.clear();
                });
                self.stirred.notify_one();
            }
            "startNow" => {
                self.at(id)?.set(|work| {
                    work.job.state = "making".into();
                    if work.job.began == 0 { work.job.began = now() }
                });
                self.stirred.notify_one();
            }
            // Good enough as it is.
            "takeIt" => {
                let session = self.at(id)?;
                session.halt.notify_waiters();
                session.pass("animation").await.ok_or_else(|| t("error.noModel"))?;
                session.set(|work| {
                    let job = &mut work.job;
                    (job.state, job.finished, job.ended, job.shown) = ("done".into(), true, now(), None);
                    job.talk.clear();
                    work.stage = "animation".into();
                });
            }
            "change" => {
                let mut changes: Vec<Change> = arg(args, 1)?;
                changes.truncate(20);
                if changes.is_empty() { return Err(t("error.badInput")) }
                let session = self.at(id)?;
                session.halt.notify_waiters();
                session.set(|work| {
                    let job = &mut work.job;
                    (job.changes, job.compare) = (changes, None);
                    job.problem.clear();
                    job.rounds = 0;
                    if job.state == "asking" {
                        // The stage was let through and the next one set. The user thinks otherwise.
                        let back = STAGES[rank(&work.stage).saturating_sub(1)];
                        work.stage = back.into();
                        work.approved.remove(back);
                        job.state = "making".into();
                    } else if !["making", "waiting"].contains(&job.state.as_str()) {
                        (job.state, job.finished) = ("fixing".into(), true);
                        job.talk.clear();
                    }
                });
                self.stirred.notify_one();
            }
            "show" => {
                let n: u32 = arg(args, 1)?;
                let session = self.at(id)?;
                session.version(n)?;
                session.set(|work| (work.job.shown, work.job.compare) = (Some(n), None));
            }
            "studio" => return Ok(studio::notes(&*self.at(id)?)),
            "studioNotes" => studio::note(&*self.at(id)?, &args[1])?,
            "studioSave" => {
                let (clips, gone): (Vec<Value>, Vec<String>) = (arg(args, 2)?, arg(args, 3)?);
                return studio::animate(&*self.at(id)?, arg(args, 1)?, &clips, &gone).map(Into::into);
            }
            "studioPose" => {
                let _asks = self.answering.clone();
                return studio::joints(&*self.at(id)?, &args[1]).await;
            }
            "studioFinish" => {
                let _asks = self.answering.clone();
                return studio::finish(&*self.at(id)?, &args[1]).await;
            }
            "settings" => {
                self.configure(&args[0])?;
                if args[0]["maker"].is_string() { self.set_trouble(None) }
                if args[0]["model"].is_string() && self.trouble().is_some_and(|trouble| trouble.kind == "model") { self.set_trouble(None) }
                self.refresh();
                self.stirred.notify_one();
            }

            "save" => {
                let session = self.at(id)?;
                let folder = keep::place(args[1]["folder"].as_str().unwrap_or(""))?;
                let name = self.name_of(&session)?;
                let done = keep::export(&session, &name, &folder, args[1]["overwrite"] == true).await?;
                self.change_settings(|settings| settings.folder = folder.to_string_lossy().into_owned());
                self.refresh();
                if done["exists"].is_string() { return Ok(done) }
                return Ok(json!({ "folder": folder.to_string_lossy(), "files": keep::listed(&done), "said": done["said"] }));
            }
            "film" => {
                let choice = arg::<film::Choice>(args, 1)?.sound();
                film::start(&self.at(id)?, choice.clone())?;
                self.change_settings(|settings| settings.film = film::Choice { own: false, fresh: false, ..choice });
            }
            "filmStop" => self.at(id)?.film_halt.notify_waiters(),
            "filmRemove" => {
                let file: String = arg(args, 1)?;
                let session = self.at(id)?;
                if session.job(|job| job.reels.iter().any(|reel| reel.file == file))? { let _ = fs::remove_file(session.folder.join("films").join(&file)); }
                session.set(|work| work.job.reels.retain(|reel| reel.file != file));
            }
            "chooseFolder" => return Ok(tokio::task::spawn_blocking(keep::choose_folder).await.map_err(|error| error.to_string())??.into()),
            "openFolder" => {
                let folder = match args[1].as_str() {
                    Some("films") => self.at(id)?.folder.join("films"),
                    Some("mod") => self.setting(|settings| PathBuf::from(&settings.folder)),
                    _ => self.at(id).map_or(self.home.clone(), |session| session.folder.clone()),
                };
                open::that_detached(folder).map_err(say(t("error.folder")))?;
            }

            "signIn" => self.help("signin")?,
            "update" => self.help("update")?,
            "oldIsFine" => {
                let version = ai::too_old(self.maker()).unwrap_or_default();
                self.change_settings(|settings| settings.old_is_fine = version);
                self.set_trouble(None);
            }
            // The user has done something about it. If it was not enough, the next answer says so.
            "tryAgain" => {
                let _ = tokio::task::spawn_blocking(ai::ask_versions).await;
                self.set_trouble(None);
                self.refresh();
            }

            "opened" => self.at(id)?.failed(short_text(&args[1], 400)),
            "expert" => {
                let session = self.at(id)?;
                if args[1] == true {
                    let hold = session.hold();
                    *session.expert.lock().unwrap() = Some(hold);
                    tokio::spawn({ let session = session.clone(); async move {
                        let _ = if session.running.load(SeqCst) { session.ready().await } else { session.bench().await };
                        // The panels at the sides are for those who work here themselves.
                        if session.expert.lock().unwrap().is_some() { let _ = session.act("clean", json!([false])).await; }
                    } });
                } else {
                    session.by_hand().await;
                    let _ = session.act("clean", json!([true])).await;
                    drop(session.expert.lock().unwrap().take());
                }
                session.changed();
            }
            "startAi" => self.at(id)?.start_ai(&arg::<String>(args, 1)?, arg::<Size>(args, 2)?)?,
            "stopAi" => self.terminal(id)?.lock().unwrap().stop(),
            "terminalInput" => {
                // Read anew each time: the permission can be taken back while the window is open.
                if !self.devices.get(&device.id).is_some_and(|device| device.types) { return Err(t("error.mayNotType")) }
                self.terminal(id)?.lock().unwrap().write(arg::<String>(args, 1)?.as_bytes());
            }
            "terminalSize" => self.terminal(id)?.lock().unwrap().resize(arg(args, 1)?),

            "language" => {
                if !lang::choose(id) { return Err(t("error.unknownLanguage")) }
                self.change_settings(|settings| settings.language = id.into());
                self.refresh();
            }
            "network" => {
                let on: bool = arg(args, 0)?;
                if on { web::open_network(self).await? } else { web::close_network(self) }
                self.change_settings(|settings| settings.network = on);
                self.refresh();
            }
            "pairing" => {
                let address = web::address(self).ok_or_else(|| t("error.networkOff"))?;
                let (code, until) = self.devices.code();
                let picture = qrcode::QrCode::new(format!("{address}/#pair={code}")).map_err(say(t("error.qr")))?;
                let svg = picture.render::<qrcode::render::svg::Color>().min_dimensions(220, 220).build();
                return Ok(json!({ "code": code, "address": address, "svg": svg, "until": until }));
            }
            "devices" => return Ok(self.devices.others().into()),
            "allow" => {
                let types = args[1]["type"] == true;
                self.devices.allow(id, types);
                let text = json!({ "event": "device", "data": { "type": types } }).to_string();
                for client in self.clients.lock().unwrap().values().filter(|client| client.device.id == id) { let _ = client.out.send(text.clone()); }
            }
            "forget" => {
                self.devices.forget(id);
                for client in self.clients.lock().unwrap().values().filter(|client| client.device.id == id && !client.device.local) { client.end.notify_one() }
                self.refresh();
            }
            "quit" => self.quit.notify_one(),
            _ => return Err(t("error.unknownRequest")),
        }
        Ok(Value::Null)
    }
    pub fn name_of(&self, session: &Session) -> Answer<String> {
        session.desk(|desk| {
            let own = desk.work(&session.slot).job.name.clone();
            if own.is_empty() { desk.data.name.clone() } else { own }
        })
    }
    pub fn terminal(&self, id: &str) -> Answer<Arc<Mutex<Terminal>>> {
        if id == "helper" { Ok(self.helper.clone()) } else { Ok(self.at(id)?.terminal.clone()) }
    }
    /// The game's files in a zip, for whoever has no mod on this computer or sits at a phone.
    pub async fn packed(&self, id: &str) -> Answer<(String, Vec<u8>)> {
        let session = self.at(id)?;
        let name = self.name_of(&session)?;
        let folder: PathBuf = session.folder.join("export").join(short());
        fs::create_dir_all(&folder).map_err(say(t("error.folder")))?;
        let done = keep::export(&session, &name, &folder, true).await;
        let zip = done.and_then(|_| keep::zip(&folder).map_err(|error| error.to_string()));
        let _ = fs::remove_dir_all(Path::new(&folder));
        zip.map(|zip| (name, zip))
    }
    pub fn page_name() -> String {
        format!("p{}{}", short(), short())
    }
}
