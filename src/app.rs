//! The whole program: the open desk, its sessions, the windows that look at it, and everything they may ask for.
use crate::{ai::{self, Size}, devices::{Device, Devices}, lang::{self, t}, session::{HostName, Session, writers}, store::{Desk, SLOTS, Work}, util::{Answer, save, say, short}, web};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{collections::{BTreeMap, HashMap, HashSet}, fs, path::PathBuf, sync::{Arc, Mutex}};
use tokio::sync::{Notify, mpsc::UnboundedSender};

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    /// Other devices in the home network may knock.
    network: bool,
    /// What a person reads. Empty: nobody has chosen yet.
    language: String,
    /// The AI that was started last.
    ai: String,
    /// The model Claude Code starts with. "own": the one the user has set there.
    model: Option<String>,
    /// What “Terminal” starts, program and arguments.
    #[serde(skip_serializing_if = "Option::is_none")]
    shell: Option<Vec<String>>,
}
pub struct Client {
    pub device: Device,
    pub out: UnboundedSender<String>,
    pub end: Arc<Notify>,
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
    pub desk: Mutex<Option<Desk>>,
    pub sessions: Mutex<BTreeMap<String, Arc<Session>>>,
    pub network: Mutex<Vec<Open>>,
    pub tools: Value,
    pub writers: HashSet<String>,
    pub quit: Notify,
    /// Desks are opened and closed one at a time.
    moving: tokio::sync::Mutex<()>,
}

fn arg<T: DeserializeOwned>(args: &Value, n: usize) -> Answer<T> {
    serde_json::from_value(args[n].clone()).map_err(|_| t("error.badInput"))
}

impl App {
    pub fn new(home: PathBuf, port: u16) -> Answer<Arc<App>> {
        let program = home.join(".program");
        fs::create_dir_all(home.join("desks")).map_err(say(t("error.folder")))?;
        fs::create_dir_all(&program).map_err(say(t("error.folder")))?;
        let settings: Settings = fs::read(program.join("settings.json")).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
        lang::choose(&settings.language);
        let tools: Value = serde_json::from_slice(web::file("tools.json").expect("built in").1).expect("made by our own build");
        let writers = writers(&tools["tools"]);
        Ok(Arc::new(App {
            devices: Devices::open(program.join("devices.json")), home, program, port, secret: crate::util::secret(), settings: Mutex::new(settings), clients: Mutex::default(),
            desk: Mutex::new(None), sessions: Mutex::default(), network: Mutex::default(), tools, writers, quit: Notify::new(), moving: Default::default(),
        }))
    }
    pub fn shell(&self) -> Vec<String> {
        let own = self.settings.lock().unwrap().shell.clone().filter(|shell| !shell.is_empty());
        own.unwrap_or_else(|| vec![if cfg!(windows) { "powershell.exe".into() } else { std::env::var("SHELL").unwrap_or("/bin/sh".into()) }])
    }
    fn change_settings(&self, change: impl FnOnce(&mut Settings)) {
        let mut settings = self.settings.lock().unwrap();
        change(&mut settings);
        let _ = save(&self.program.join("settings.json"), serde_json::to_vec_pretty(&*settings).unwrap());
    }
    pub fn model(&self) -> String {
        self.settings.lock().unwrap().model.clone().unwrap_or_else(|| "opus".into())
    }
    fn prefer(&self, ai: &str) {
        if ["claude", "codex"].contains(&ai) { self.change_settings(|settings| settings.ai = ai.into()) }
    }
    pub fn wants_network(&self) -> bool {
        self.settings.lock().unwrap().network
    }

    // ---- news

    pub fn push(&self, event: &str, data: Value) {
        let text = json!({ "event": event, "data": data }).to_string();
        for client in self.clients.lock().unwrap().values() { let _ = client.out.send(text.clone()); }
    }
    pub fn refresh(&self) {
        self.push("state", self.state());
    }
    pub fn state(&self) -> Value {
        let desk = {
            let sessions = self.sessions.lock().unwrap().clone();
            let desk = self.desk.lock().unwrap().as_ref().map(|desk| desk.data.clone());
            desk.map(|data| {
                let states: Vec<Value> = data.sessions.iter().filter_map(|work: &Work| Some(sessions.get(&work.slot)?.state(&data, work))).collect();
                let mut value = serde_json::to_value(&data).unwrap();
                value["sessions"] = states.into();
                value
            })
        };
        let programs = ai::programs(self);
        let mut favourite = self.settings.lock().unwrap().ai.clone();
        if programs[&favourite] != true { favourite = if programs["claude"] == true || programs["codex"] != true { "claude" } else { "codex" }.into() }
        json!({
            "blockbench": { "version": env!("BLOCKBENCH") },
            "version": env!("CARGO_PKG_VERSION"),
            "language": lang::code(),
            "home": self.home.to_string_lossy(),
            "programs": programs,
            "ai": favourite,
            "model": self.model(),
            "os": std::env::consts::OS,
            "desks": Desk::list(&self.home),
            "desk": desk,
            "network": {
                "on": !self.network.lock().unwrap().is_empty(),
                "addresses": self.network.lock().unwrap().iter().map(|open| format!("http://{}:{}", open.address, self.port)).collect::<Vec<_>>(),
                "devices": self.devices.others().len(),
            },
        })
    }

    // ---- desks

    fn at(&self, slot: &str) -> Answer<Arc<Session>> {
        self.sessions.lock().unwrap().get(slot).cloned().ok_or_else(|| lang::with("error.sessionClosed", "slot", slot))
    }
    async fn open_desk(self: &Arc<Self>, find: impl FnOnce(&App) -> Answer<Desk>) -> Answer<()> {
        let _one = self.moving.lock().await;
        let desk = find(self)?;
        self.close_sessions().await;
        let mut opened = BTreeMap::new();
        for work in &desk.data.sessions { opened.insert(work.slot.clone(), Session::open(self, &desk, &work.slot)?); }
        *self.desk.lock().unwrap() = Some(desk);
        *self.sessions.lock().unwrap() = opened;
        self.refresh();
        Ok(())
    }
    async fn close_sessions(&self) {
        let sessions: Vec<_> = self.sessions.lock().unwrap().values().cloned().collect();
        futures_util::future::join_all(sessions.iter().map(|session| session.close())).await;
        self.sessions.lock().unwrap().clear();
        if let Some(mut desk) = self.desk.lock().unwrap().take() { let _ = desk.save(); }
    }
    pub async fn close_desk(&self) {
        let _one = self.moving.lock().await;
        self.close_sessions().await;
        self.refresh();
    }
    fn with_desk<T>(&self, run: impl FnOnce(&mut Desk) -> Answer<T>) -> Answer<T> {
        let result = run(self.desk.lock().unwrap().as_mut().ok_or_else(|| t("error.noDesk"))?)?;
        self.refresh();
        Ok(result)
    }
    pub fn add_reference(&self, name: &str, bytes: &[u8]) -> Answer {
        self.with_desk(|desk| desk.add_reference(name, bytes)).map(|added| serde_json::to_value(added).unwrap())
    }

    /// A window has gone, and with it the Blockbenches in it.
    pub fn left(&self, page: &str) {
        self.clients.lock().unwrap().remove(page);
        let sessions: Vec<_> = self.sessions.lock().unwrap().values().filter(|session| session.hosted_by(page)).cloned().collect();
        for session in sessions { session.lost(None) }
    }
    /// Nobody is looking and nothing is running.
    pub fn idle(&self) -> bool {
        self.clients.lock().unwrap().is_empty() && self.network.lock().unwrap().is_empty() && !self.sessions.lock().unwrap().values().any(|session| session.terminal.lock().unwrap().running())
    }

    // ---- everything a window may ask for

    pub async fn act(self: &Arc<Self>, page: &str, device: &Device, act: &str, args: &Value) -> Answer {
        const HERE: [&str; 7] = ["openFolder", "network", "pairing", "devices", "allow", "forget", "quit"];
        if HERE.contains(&act) && !device.local { return Err(t("error.onlyHere")) }
        let slot = args[0].as_str().unwrap_or("");
        match act {
            "state" => return Ok(self.state()),
            "createDesk" => {
                let name: String = arg(args, 0)?;
                self.open_desk(|app| Desk::create(&app.home, &name)).await?;
            }
            "openDesk" => {
                let id: String = arg(args, 0)?;
                self.open_desk(|app| Desk::open(&app.home, &id)).await?;
            }
            "closeDesk" => self.close_desk().await,
            "updateDesk" => self.with_desk(|desk| {
                let change = &args[0];
                let (data, text) = (&mut desk.data, |name: &str| change[name].as_str().map(|text| text.chars().take(20_000).collect::<String>()));
                if let Some(name) = text("name").filter(|name| !name.trim().is_empty()) { data.name = name.trim().into() }
                if let Some(brief) = text("brief") { data.brief = brief }
                if let Some(target) = text("target") { data.target = target }
                if let Some(chosen) = text("chosen") { data.chosen = chosen }
                if let Some(in_order) = change["inOrder"].as_bool() { data.in_order = in_order }
                desk.save()
            })?,
            "setMarks" => self.with_desk(|desk| desk.set_marks(slot, args[1].as_object().ok_or_else(|| t("error.marksRead"))?))?,
            "removeReference" => self.with_desk(|desk| desk.remove_reference(slot))?,
            "addSession" => {
                let _one = self.moving.lock().await;
                let session = {
                    let mut desk = self.desk.lock().unwrap();
                    let desk = desk.as_mut().ok_or_else(|| t("error.noDesk"))?;
                    let slot = SLOTS.into_iter().find(|slot| !desk.data.sessions.iter().any(|work| work.slot == *slot)).ok_or_else(|| t("error.threeSessions"))?;
                    desk.data.sessions.push(Work::new(slot));
                    desk.save()?;
                    Session::open(self, desk, slot)?
                };
                self.sessions.lock().unwrap().insert(session.slot.clone(), session);
                self.refresh();
            }
            "host" => return Ok(json!({ "key": self.at(slot)?.give(HostName { page: page.into(), name: device.name.clone() }).await })),
            "unhost" => {
                let session = self.at(slot)?;
                if session.hosted_by(page) { session.put_away().await }
            }
            "startAi" => {
                let kind: String = arg(args, 1)?;
                if kind == "custom" && !device.types { return Err(t("error.terminalHere")) }
                self.at(slot)?.start_ai(&kind, arg::<Size>(args, 2)?)?;
                self.prefer(&kind);
            }
            "useAi" => {
                self.prefer(slot);
                self.refresh();
            }
            "useModel" => {
                let model = if ai::MODELS.contains(&slot) { slot } else { "own" };
                self.change_settings(|settings| settings.model = Some(model.into()));
                self.refresh();
            }
            // It may have been installed or updated a moment ago.
            "lookForAi" => {
                let _ = tokio::task::spawn_blocking(ai::ask_versions).await;
                self.refresh();
            }
            "tellTask" => self.at(slot)?.tell_task()?,
            "stopAi" => self.at(slot)?.terminal.lock().unwrap().stop(),
            "terminalInput" => {
                // Read anew each time: the permission can be taken back while the window is open.
                if !self.devices.get(&device.id).is_some_and(|device| device.types) { return Err(t("error.mayNotType")) }
                self.at(slot)?.terminal.lock().unwrap().write(arg::<String>(args, 1)?.as_bytes());
            }
            "terminalSize" => self.at(slot)?.terminal.lock().unwrap().resize(arg(args, 1)?),
            "message" => {
                let text: String = arg(args, 1)?;
                let text = text.trim();
                // In Claude Code a line that starts so is a command, not a message.
                let may = self.devices.get(&device.id).is_some_and(|device| device.types);
                if !may && text.starts_with(['!', '/', '#']) { return Err(t("error.noCommands")) }
                if text.is_empty() { return Err(t("error.emptyMessage")) }
                return Ok(self.at(slot)?.message(text, args[2]["withSelection"] == true)?.into());
            }
            "decide" => self.at(slot)?.decide(args[1]["approve"] == true, args[1]["text"].as_str().unwrap_or("")).await?,
            "restore" => self.at(slot)?.restore(arg(args, 1)?).await?,
            "pause" => self.at(slot)?.pause(arg(args, 1)?).await?,
            "clean" => return self.at(slot)?.act("clean", json!([args[1]])).await,
            "frame" => return self.at(slot)?.act("frame", json!([])).await,
            "render" => {
                let size = args[1]["size"].as_u64().unwrap_or(512).clamp(64, 1024);
                let yaws: Vec<f64> = arg::<Vec<f64>>(&args[1]["yaws"].as_array().map(|yaws| json!([yaws])).unwrap_or_default(), 0)?.into_iter().take(24).collect();
                let kind = args[1]["type"].as_str().filter(|kind| ["image/webp", "image/jpeg", "image/png"].contains(kind)).unwrap_or("image/png");
                return self.at(slot)?.act("render", json!([{ "yaws": yaws, "pitch": args[1]["pitch"].as_f64().unwrap_or(20.0), "size": size, "type": kind }])).await;
            }
            "film" => {
                let film = &args[1];
                let size = film["size"].as_u64().unwrap_or(420).clamp(64, 720);
                let kind = film["type"].as_str().filter(|kind| ["image/webp", "image/jpeg", "image/png"].contains(kind)).unwrap_or("image/webp");
                return self.at(slot)?.act("film", json!([{ "uuid": film["uuid"].as_str(), "yaw": film["yaw"].as_f64().unwrap_or(35.0), "pitch": film["pitch"].as_f64().unwrap_or(20.0), "size": size, "type": kind,
                    "fps": film["fps"].as_u64().unwrap_or(12).clamp(4, 20), "from": film["from"].as_u64().unwrap_or(0).min(200), "count": film["count"].as_u64().unwrap_or(8).clamp(1, 12) }])).await;
            }
            "play" => return self.at(slot)?.act("play", json!([args[1].as_str()])).await,
            "openFolder" => {
                let folder = match args[0].as_str() {
                    Some(slot) => self.at(slot)?.folder.clone(),
                    None => self.desk.lock().unwrap().as_ref().map_or(self.home.clone(), |desk| desk.folder.clone()),
                };
                open::that_detached(folder).map_err(say(t("error.folder")))?;
            }
            "language" => {
                if !lang::choose(slot) { return Err(t("error.unknownLanguage")) }
                self.change_settings(|settings| settings.language = slot.into());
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
                self.devices.allow(slot, types);
                let text = json!({ "event": "device", "data": { "type": types } }).to_string();
                for client in self.clients.lock().unwrap().values().filter(|client| client.device.id == slot) { let _ = client.out.send(text.clone()); }
            }
            "forget" => {
                self.devices.forget(slot);
                for client in self.clients.lock().unwrap().values().filter(|client| client.device.id == slot && !client.device.local) { client.end.notify_one() }
                self.refresh();
            }
            "quit" => self.quit.notify_one(),
            _ => return Err(t("error.unknownRequest")),
        }
        Ok(Value::Null)
    }
    pub fn page_name() -> String {
        format!("p{}{}", short(), short())
    }
}
