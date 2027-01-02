//! The film of how a model is built. A browser that is already on this computer opens the Blockbench of this program
//! where nobody sees it, builds the finished model once more in an order that the AI has written, and takes a picture of
//! its window for each moment. See frame/film for that side of it.
use crate::{ai, app::App, claude::{self, Talk, Turn, words}, frame::Frame, lang, launch, mp4, session::Session, store::Reel, util::{Answer, from_url, now, save, say, secret, short, to_base64}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, process::Stdio, sync::{Arc, Mutex}, time::Duration};
use tokio::{io::AsyncWriteExt, process::{Child, ChildStdin, Command}, sync::{Notify, mpsc}, time::{Instant, sleep, timeout}};

/// What the AI is asked for.
const ORDER: &str = include_str!("film.md");
const LENGTHS: [u32; 3] = [30, 60, 90];
/// Pixels of the film for one of the page's own: Blockbench stays readable on a phone.
const SCALE: f64 = 1.5;
/// Bits a second on average: fewer, and the plain ground behind the model shows stains of colour. A minute is 28 MB.
const BITS: f64 = 3_700_000.0;
/// Longer than any single picture on a slow computer.
const PATIENCE: Duration = Duration::from_secs(180);

/// What the user can choose.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Choice {
    /// For a phone: 9 to 16.
    pub tall: bool,
    pub length: u32,
    /// The finished model turns and moves at the end.
    pub ending: bool,
    /// Drawn by the page in the open window, for a computer without a browser that can be filmed.
    pub own: bool,
    /// Not in the order that was used before.
    pub fresh: bool,
}
impl Default for Choice {
    fn default() -> Self { Choice { tall: false, length: 60, ending: true, own: false, fresh: false } }
}
impl Choice {
    pub fn sound(mut self) -> Self {
        if !LENGTHS.contains(&self.length) { self.length = 60 }
        self
    }
    fn size(&self) -> (u32, u32) {
        if self.tall { (1080, 1920) } else { (1920, 1080) }
    }
}
/// How far a film is that is being made.
#[derive(Clone, Serialize)]
pub struct Making {
    /// waiting, opening, order, checking, filming
    pub phase: &'static str,
    /// Of the filming, from 0 to 1.
    pub done: f64,
    /// When it will most likely be ready, in milliseconds. 0: not known yet.
    pub ready: u64,
    pub choice: Choice,
}

/// One page that films, and what it has handed over.
pub struct Room {
    frame: Mutex<Option<Arc<Frame>>>,
    arrived: Notify,
    /// What the page has said on its way, before it has a line of its own.
    words: mpsc::UnboundedSender<String>,
    parts: Mutex<BTreeMap<u32, Vec<u8>>>,
    news: mpsc::UnboundedSender<(String, Value)>,
    /// Another program on this computer that writes the film, where the browser cannot.
    writer: tokio::sync::Mutex<Option<ChildStdin>>,
}
impl Room {
    pub fn keep(&self, part: u32, data: Vec<u8>) {
        self.parts.lock().unwrap().insert(part, data);
    }
    pub fn hear(&self, said: &str) {
        let _ = self.words.send(said.chars().take(600).collect());
    }
    pub async fn picture(&self, data: &[u8], hold: u32) -> bool {
        let mut writer = self.writer.lock().await;
        let Some(input) = writer.as_mut() else { return false };
        for _ in 0..hold.min(600) { if input.write_all(data).await.is_err() { return false } }
        true
    }
    pub async fn serve(self: Arc<Self>, socket: axum::extract::ws::WebSocket) {
        let news = self.news.clone();
        let frame = crate::frame::run(socket, |frame| {
            *self.frame.lock().unwrap() = Some(frame.clone());
            self.arrived.notify_one();
        }, news).await;
        frame.close();
        let _ = self.news.send(("gone".into(), Value::Null));
    }
}

/// A browser nobody sees, with a folder of its own that is gone afterwards.
struct Browser {
    child: Option<Child>,
    folder: PathBuf,
}
impl Drop for Browser {
    fn drop(&mut self) {
        let (child, folder) = (self.child.take(), self.folder.clone());
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        runtime.spawn(async move {
            if let Some(mut child) = child { let _ = child.kill().await; }
            // Its helpers let go of their files a moment later.
            for _ in 0..20 {
                if fs::remove_dir_all(&folder).is_ok() || !folder.exists() { break }
                sleep(Duration::from_millis(300)).await;
            }
        });
    }
}

/// The page, whichever window it is in.
struct Stage {
    room: Arc<Room>,
    frame: Arc<Frame>,
    heard: mpsc::UnboundedReceiver<(String, Value)>,
    key: String,
    app: Arc<App>,
    _browser: Option<Browser>,
}
impl Drop for Stage {
    fn drop(&mut self) {
        self.app.rooms.lock().unwrap().remove(&self.key);
        self.frame.close();
        self.app.push("filmEnd", json!({ "key": self.key }));
    }
}

/// Can this computer film the window of Blockbench?
pub fn able() -> bool {
    !launch::browsers().is_empty()
}

/// Where a browser may keep its things for the time of a film. The documents may be guarded by the system or be copied to a
/// cloud while they are written, and then a browser ends at once. So they are only the second try.
fn places(app: &App) -> [PathBuf; 2] { [std::env::temp_dir().join(format!("BlockWebAI-film-{}", app.port)), app.program.join("film")] }
/// What a browser left behind when the program was ended in the middle of a film.
pub fn sweep(app: &App) { for place in places(app) { let _ = fs::remove_dir_all(place); } }
fn called(program: &Path) -> &'static str {
    let name = program.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
    if name.contains("edge") { "Edge" } else if name.contains("brave") { "Brave" } else if name.contains("chromium") { "Chromium" } else { "Chrome" }
}
/// How long the browser may take to start, and how long the page to be asked for and to be ready. The first start after an
/// update is slow, and a guard against viruses reads every file first.
const START: Duration = Duration::from_secs(60);
const ASKED: Duration = Duration::from_secs(90);
const READY: Duration = Duration::from_secs(240);

impl Stage {
    async fn open(app: &Arc<App>, choice: &Choice) -> Answer<Stage> {
        if choice.own { return Stage::wait(app, choice, None).await }
        let mut last = "@film.noBrowser".to_string();
        // A test may name another program, to see what happens where none gets to start.
        let browsers = std::env::var_os("BLOCKWEBAI_UNSEEN").map_or_else(launch::browsers, |own| vec![own.into()]);
        for program in browsers {
            for place in places(app) {
                match Stage::wait(app, choice, Some((&program, &place))).await {
                    Ok(stage) => return Ok(stage),
                    Err(problem) => {
                        app.note(&format!("film: {} in {}: {problem}", program.display(), place.display()));
                        // Only a browser that did not start may do so elsewhere.
                        let again = problem.starts_with("@film.noStart");
                        last = problem;
                        if !again { break }
                    }
                }
            }
        }
        Err(last)
    }
    /// One try, in one browser or in the open window.
    async fn wait(app: &Arc<App>, choice: &Choice, browser: Option<(&Path, &Path)>) -> Answer<Stage> {
        let key = secret();
        let (news, heard) = mpsc::unbounded_channel();
        let (words, mut said) = mpsc::unbounded_channel();
        let room = Arc::new(Room { frame: Mutex::new(None), arrived: Notify::new(), words, parts: Mutex::default(), news, writer: Default::default() });
        app.rooms.lock().unwrap().insert(key.clone(), room.clone());
        let page = format!("http://a.localhost:{}/bb/index.html?film={key}&l={}", app.port, lang::code());
        let (width, height) = choice.size();
        let (since, mut line) = (Instant::now(), Value::Null);
        let come = async {
            let running = if let Some((program, place)) = browser {
                let (running, address) = launch_unseen(app, &page, (width, height), program, place).await?;
                line = address.into();
                Some(running)
            } else {
                let window = app.window().ok_or_else(|| crate::lang::t("trouble.window"))?;
                app.tell(&window, "film", json!({ "key": key, "width": f64::from(width) / SCALE, "height": f64::from(height) / SCALE }));
                None
            };
            let (opened, mut asked) = (Instant::now(), false);
            loop {
                let left = (if asked { READY } else { ASKED }).saturating_sub(opened.elapsed());
                tokio::select! {
                    () = room.arrived.notified() => if let Some(frame) = room.frame.lock().unwrap().clone() { return Ok((running, frame)) },
                    Some(word) = said.recv() => match word.strip_prefix('!') {
                        Some(problem) => return Err(if problem.starts_with("@film.") { problem.to_string() } else { format!("@film.pageBroke|{problem}") }),
                        None => { if word == "open" { asked = true } else { app.note(&format!("film: the page says: {word}")) } }
                    },
                    () = sleep(left) => return Err(format!("@film.{}|{}", if asked { "slowPage" } else { "noPage" }, browser.map_or("", |(program, _)| called(program)))),
                }
            }
        }.await;
        match come {
            Ok((running, frame)) => {
                if browser.is_some() { app.note(&format!("film: open after {:.1} s", since.elapsed().as_secs_f64())) }
                let stage = Stage { room, frame, heard, key: key.clone(), app: app.clone(), _browser: running };
                let to = if choice.own { format!("/film/{key}") } else { format!("http://a.localhost:{}/film/{key}", app.port) };
                stage.ask("set", json!([{ "devtools": line, "width": width, "height": height, "scale": SCALE, "sink": to, "tall": choice.tall }])).await?;
                Ok(stage)
            }
            Err(problem) => {
                app.rooms.lock().unwrap().remove(&key);
                app.push("filmEnd", json!({ "key": key }));
                Err(problem)
            }
        }
    }
    async fn ask(&self, act: &str, args: Value) -> Answer {
        self.frame.ask(json!({ "act": act, "args": args }), PATIENCE).await
    }
    /// Films a stretch and tells how far it is. A page that has nothing to tell for too long is stuck.
    async fn record(&mut self, args: Value, mut told: impl FnMut(u64)) -> Answer {
        let Stage { frame, heard, .. } = self;
        let work = frame.ask(json!({ "act": "record", "args": [args] }), Duration::from_secs(6 * 3600));
        tokio::pin!(work);
        loop {
            tokio::select! {
                result = &mut work => return result,
                news = timeout(PATIENCE, heard.recv()) => match news {
                    Ok(Some((event, data))) if event == "progress" => told(data["done"].as_u64().unwrap_or(0)),
                    Ok(Some((event, _))) if event != "gone" => {}
                    _ => return Err("@film.stuck".into()),
                },
            }
        }
    }
}

async fn launch_unseen(app: &App, page: &str, (width, height): (u32, u32), program: &Path, place: &Path) -> Answer<(Browser, String)> {
    let name = called(program);
    let failed = |why: String| { app.note(&format!("film: {why}")); format!("@film.noStart|{name}") };
    let folder = place.join(short());
    fs::create_dir_all(&folder).map_err(|error| failed(format!("{}: {error}", folder.display())))?;
    let mut command = Command::new(program);
    command.args(["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking", "--disable-component-update",
        "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--mute-audio", "--hide-scrollbars", "--force-color-profile=srgb",
        // Without a graphics card it draws slowly, but it draws.
        "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader",
        // Started as administrator it would start itself once more with fewer rights, and lose sight of us.
        "--do-not-de-elevate", "--enable-logging=stderr", "--log-level=2"]);
    command.arg(format!("--user-data-dir={}", folder.display())).arg(format!("--window-size={width},{height}"));
    // Only our own page may use the line for pictures of the window.
    command.arg(format!("--remote-allow-origins=http://a.localhost:{}", app.port));
    if let Ok(more) = std::env::var("BLOCKWEBAI_BROWSER_ARGS") { command.args(more.split_whitespace()); }
    let words = folder.join("said.txt");
    let ear = fs::File::create(&words).map_or_else(|_| Stdio::null(), Stdio::from);
    command.arg(page).stdin(Stdio::null()).stdout(Stdio::null()).stderr(ear).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            let _ = fs::remove_dir_all(&folder);
            return Err(failed(format!("{}: {error}", program.display())));
        }
    };
    let mut browser = Browser { child: Some(child), folder: folder.clone() };
    let (since, mut ended) = (Instant::now(), None);
    // One that has ended may have handed over to another of its kind, which still writes down where it is.
    while since.elapsed() < START && ended.as_ref().is_none_or(|(code, at): &(std::process::ExitStatus, Instant)| at.elapsed() < Duration::from_secs(if code.success() { 8 } else { 2 })) {
        if let Some((port, path)) = fs::read_to_string(folder.join("DevToolsActivePort")).ok().as_deref().and_then(|text| text.trim().split_once('\n')) {
            return Ok((browser, format!("ws://127.0.0.1:{}{}", port.trim(), path.trim())));
        }
        if ended.is_none() && let Some(Ok(Some(code))) = browser.child.as_mut().map(Child::try_wait) { ended = Some((code, Instant::now())) }
        sleep(Duration::from_millis(60)).await;
    }
    let said = fs::read(&words).map(|text| String::from_utf8_lossy(&text).lines().filter(|line| !line.trim().is_empty()).take(12).collect::<Vec<_>>().join("\n    ")).unwrap_or_default();
    let how = ended.map_or_else(|| format!("no answer in {} s", START.as_secs()), |(code, at)| format!("ended after {:.1} s with {code}", at.duration_since(since).as_secs_f64()));
    Err(failed(format!("{}: {how}\n    {said}", program.display())))
}

/// Starts a film. It waits in line if there is another.
pub fn start(session: &Arc<Session>, choice: Choice) -> Answer<()> {
    let n = session.current().ok_or_else(|| lang::t("error.noModel"))?;
    {
        let mut film = session.film.lock().unwrap();
        if film.is_some() { return Ok(()) }
        *film = Some(Making { phase: "waiting", done: 0.0, ready: 0, choice: choice.clone() });
    }
    session.set(|work| work.job.film_problem.clear());
    let session = session.clone();
    tokio::spawn(async move {
        let result = tokio::select! {
            result = make(&session, n, &choice) => Some(result),
            () = session.film_halt.notified() => None,
        };
        *session.film.lock().unwrap() = None;
        match result {
            Some(Ok(reel)) => {
                session.set(|work| work.job.reels.push(reel));
                session.app.attention(&session, "filmed");
            }
            Some(Err(problem)) => {
                session.app.note(&format!("film of {}: {problem}", session.id));
                session.set(|work| work.job.film_problem = problem);
            }
            None => session.changed(),
        }
    });
    Ok(())
}
fn at(session: &Session, phase: &'static str) {
    if let Some(film) = session.film.lock().unwrap().as_mut() { film.phase = phase }
    session.changed();
}

async fn make(session: &Arc<Session>, n: u32, choice: &Choice) -> Answer<Reel> {
    let app = session.app.clone();
    session.changed();
    // One film at a time: each takes as much of the computer as it gets.
    let _turn = app.filming.lock().await;
    at(session, "opening");
    let name = app.name_of(session)?;
    let content = session.version(n)?;
    let model = json!([{ "content": content, "name": name }]);
    let mut choice = choice.clone();
    let mut stage = match Stage::open(&app, &choice).await {
        Ok(stage) => stage,
        // Some computers let no program start a browser out of sight. The window that is open can draw the video too.
        Err(problem) if !choice.own && ["@film.noStart", "@film.noPage"].iter().any(|one| problem.starts_with(one)) && app.window().is_some() => {
            choice.own = true;
            if let Some(film) = session.film.lock().unwrap().as_mut() { film.choice.own = true }
            session.changed();
            app.note("film: the open window draws it instead");
            Stage::open(&app, &choice).await.map_err(|_| problem)?
        }
        Err(problem) => return Err(problem),
    };
    let choice = &choice;
    let opened = stage.ask("open", model.clone()).await?;
    let folder = session.folder.join("films");
    fs::create_dir_all(&folder).map_err(say(lang::t("error.folder")))?;

    // An order holds for every shape of film and for lengths that are not too different, so it is written once.
    let kept = folder.join(format!("order-{n:04}.json"));
    let mut order: Option<Value> = fs::read(&kept).ok().and_then(|text| serde_json::from_slice(&text).ok());
    let fits = order.as_ref().and_then(|order| order["length"].as_f64()).is_none_or(|length| (0.6..=2.0).contains(&(f64::from(choice.length) / length)));
    let old = if choice.fresh || !fits { order.take() } else { None }.filter(|_| choice.fresh);
    let by = if order.is_some() { "ai" } else {
        at(session, "order");
        match write_order(session, &stage, n, &name, choice, opened["pieces"].as_u64().unwrap_or(0), old.as_ref()).await {
            Ok(mut written) => {
                written["length"] = choice.length.into();
                let _ = save(&kept, written.to_string());
                order = Some(written);
                "ai"
            }
            Err(problem) => {
                eprintln!("[film {}] the order: {problem}", session.id);
                "plain"
            }
        }
    };
    let order = match order { Some(order) => order, None => stage.ask("plain", json!([])).await? };
    let wish = json!([{ "answer": order, "length": choice.length, "ending": choice.ending }]);
    let laid = stage.ask("lay", wish.clone()).await?;
    let total = laid["frames"].as_u64().unwrap_or(0);
    if total == 0 { return Err("@film.stuck".into()) }

    at(session, "filming");
    let file = format!("{}-{}-{}.mp4", crate::store::slug(&name), if choice.tall { "tall" } else { "wide" }, short());
    let path = folder.join(&file);
    // Two browsers take half of it each, where the processor has room for them.
    let mut second = if choice.own || total < 1200 || std::thread::available_parallelism().map_or(1, |n| n.get()) < 4 { None } else { Stage::open(&app, choice).await.ok() };
    if let Some(other) = &second && (other.ask("open", model).await.is_err() || other.ask("lay", wish).await.is_err()) { second = None }
    let cut = if second.is_some() { laid["half"].as_u64().unwrap_or(total / 2) } else { total };
    let since = Instant::now();
    let shares = Mutex::new([0u64, 0]);
    let told = |half: usize| {
        let (shares, session) = (&shares, session.clone());
        move |frames: u64| {
            let part = { let mut shares = shares.lock().unwrap(); shares[half] = frames; if cut < total { (shares[0] as f64 / cut as f64 + shares[1] as f64 / (total - cut) as f64) / 2.0 } else { frames as f64 / total as f64 } };
            if let Some(film) = session.film.lock().unwrap().as_mut() {
                film.done = part.min(1.0);
                let gone = since.elapsed().as_millis() as f64;
                if part > 0.04 { film.ready = now() + (gone / part * (1.0 - part)) as u64 }
            }
            session.changed();
        }
    };
    // Where the browser cannot write H.264, ffmpeg can, if this computer has it.
    let mut ffmpeg = None;
    if stage.ask("codec", json!([])).await?.is_null() {
        let mut child = writer(&path)?;
        *stage.room.writer.lock().await = child.stdin.take();
        ffmpeg = Some(child);
        second = None;
    }
    let cut = if second.is_some() { cut } else { total };
    // Each half has the same number of different pictures, so each may take the same share of the file.
    let bits = |frames: u64| if cut < total { (BITS * total as f64 / 2.0 / frames.max(1) as f64).clamp(1_500_000.0, 9_000_000.0) } else { BITS } as u64;
    let ends = if let Some(other) = &mut second {
        let (first, last) = tokio::join!(stage.record(json!({ "to": cut, "part": 0, "bitrate": bits(cut) }), told(0)), other.record(json!({ "from": cut, "part": 1, "bitrate": bits(total - cut) }), told(1)));
        vec![first?, last?]
    } else { vec![stage.record(json!({ "part": 0, "bitrate": bits(total) }), told(0)).await?] };
    // The film ends with the finished model, or it is not shown.
    let differs: Vec<String> = ends.iter().flat_map(|end| end["differs"].as_array().cloned().unwrap_or_default()).filter_map(|item| item.as_str().map(str::to_string)).collect();
    if !differs.is_empty() {
        eprintln!("[film {}] the end differs from the model: {}", session.id, differs.iter().take(8).cloned().collect::<Vec<_>>().join(", "));
        return Err("@film.differs".into());
    }
    let seconds = if let Some(mut child) = ffmpeg {
        drop(stage.room.writer.lock().await.take());
        if !child.wait().await.is_ok_and(|end| end.success()) { return Err("@film.noEncoder".into()) }
        total as f64 / 60.0
    } else {
        let mut pieces = vec![];
        for stage in [Some(&stage), second.as_ref()].into_iter().flatten() { pieces.extend(std::mem::take(&mut *stage.room.parts.lock().unwrap()).into_values()) }
        let place = path.clone();
        tokio::task::spawn_blocking(move || mp4::write(&pieces, &place)).await.map_err(|error| error.to_string())??
    };
    Ok(Reel { file, at: now(), n, seconds: (seconds * 10.0).round() / 10.0, tall: choice.tall, bytes: fs::metadata(&path).map_or(0, |meta| meta.len()), by: by.into(), own: choice.own })
}

fn writer(path: &Path) -> Answer<Child> {
    let program = ai::find("ffmpeg").ok_or("@film.noEncoder")?;
    let mut command = Command::new(program);
    command.args(["-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "png", "-framerate", "60", "-i", "-", "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p", "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart"]);
    command.arg(path).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true).spawn().map_err(|_| "@film.noEncoder".into())
}

fn picture(url: &Value) -> Option<Value> {
    let data = from_url(url.as_str()?)?;
    Some(json!({ "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": to_base64(&data) } }))
}
/// Asks the user's own Claude for the order, has it checked by carrying it out in thought, and sends back what is wrong.
async fn write_order(session: &Arc<Session>, stage: &Stage, n: u32, name: &str, choice: &Choice, pieces: u64, old: Option<&Value>) -> Answer {
    let app = &session.app;
    if let Some(trouble) = app.trouble() { return Err(format!("Claude Code is not available: {}", trouble.kind)) }
    let told = stage.ask("describe", json!([{ "past": session.past(n) }])).await?;
    let (quick, about) = session.job(|job| {
        let mut about = vec![format!("It is called {name}.")];
        if !job.plan.is_empty() { about.push(format!("What it was to become, in your own words from before it was built:\n{}", job.plan.chars().take(4000).collect::<String>())) }
        let found: Vec<String> = job.lines.values().flatten().filter(|line| !line.saw.is_empty()).map(|line| format!("- {} {}", line.saw, line.does)).take(12).collect();
        if !found.is_empty() { about.push(format!("What was really set right while it was made (a good source for \"first\" and \"correct\"):\n{}", found.join("\n"))) }
        if !job.about.is_empty() { about.push(format!("What moves: {}", job.about)) }
        if let Some(old) = old { about.push(format!("It was filmed before in the order below. The user wants another film, so begin elsewhere, block it out in another way and tell it differently:\n{}", old.to_string().chars().take(9000).collect::<String>())) }
        (job.quick, about.join("\n\n"))
    })?;
    let room = stage.ask("room", json!([{ "length": choice.length, "ending": choice.ending }])).await?;
    let ask = ORDER.replace("{length}", &choice.length.to_string()).replace("{steps}", &pieces.to_string()).replace("{shape}", &room["shape"].to_string()).replace("{paint}", &room["paint"].to_string()).replace("{most}", &room["most"].to_string()).replace("{about}", &about).replace("{model}", told["text"].as_str().unwrap_or(""));
    let mut content = vec![words(ask)];
    content.extend(told["pictures"].as_array().into_iter().flatten().filter_map(picture));
    let mut talk = Talk::start(app, None, "")?;
    let mut best: Option<(usize, Value)> = None;
    let mut seen = quick;
    for round in 0..7 {
        talk.say(std::mem::take(&mut content)).await;
        let said = match talk.turn(None).await {
            Turn::Done(said) => said,
            Turn::Trouble(trouble) => { if best.is_some() { break } return Err(trouble.text) }
            Turn::Lost(last) => { if best.is_some() { break } return Err(last) }
        };
        let answer = claude::object(&said).unwrap_or_default();
        if seen && answer["good"] == true && best.is_some() { break }
        let check = stage.ask("check", json!([answer, { "length": choice.length, "ending": choice.ending }])).await?;
        let problems: Vec<&str> = check["problems"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        // Whatever it answers, a film that is no worse than the one before takes its place.
        if answer["steps"].is_array() && best.as_ref().is_none_or(|(count, _)| problems.len() <= *count) { best = Some((problems.len(), answer)) }
        if !problems.is_empty() {
            if round >= 5 { break }
            content.push(words(format!("The program has gone through your order and found:\n{}\n\nSet this right and answer with the whole JSON again, nothing else.", problems.iter().take(12).map(|problem| format!("- {problem}")).collect::<Vec<_>>().join("\n"))));
            continue;
        }
        if seen { break }
        // Once it sees what comes of it, as anybody would before showing it.
        seen = true;
        at(session, "checking");
        let Some((_, order)) = &best else { break };
        stage.ask("lay", json!([{ "answer": order, "length": choice.length, "ending": choice.ending }])).await?;
        let Some(board) = picture(&stage.ask("board", json!([{ "count": 20 }])).await?) else { break };
        content.push(words("This is your film at twenty moments, each with its second and the step it belongs to. Look at it as somebody who comes across it: Is it clear after three seconds what it becomes? Does each picture show work, close enough, from an angle with depth, or are there views from which the work cannot be seen, because something is in front of it or it is too small? Is a part shown finished and then not left alone? Does anything look like a mistake: a rough block that sticks out of finished parts, something in the air, a side that is empty for long? Does it get better towards the end?\n\nIf there is something worth changing, answer with the whole improved JSON. If it is good, answer {\"good\": true}."));
        content.push(board);
        at(session, "order");
    }
    best.map(|(_, order)| order).ok_or_else(|| "no order came back".into())
}
