//! A newer version of the program itself, from the releases of our own repository. Nothing is fetched but one small file
//! that names the newest version, until the user presses the button. Then: download, compare with the checksum, try the new
//! program once, wait until no model is being made, and only then change places.
//!
//! A running program can't replace itself and see whether that went well. So it closes everything, swaps the files,
//! starts the new one and looks on until that one answers. If it doesn't, the old one goes back to its place and opens.
use crate::{app::App, lang::{t, with}, util::{Answer, hash_of}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{env, ffi::OsStr, fs, io, net::TcpStream, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{Arc, Mutex}, thread, time::{Duration, Instant}};
use tokio::{sync::Notify, time::sleep};

/// A release is built with its own number. Anything else has the one in Cargo.toml.
pub const VERSION: &str = match option_env!("BLOCKWEBAI_VERSION") { Some(version) => version, None => env!("CARGO_PKG_VERSION") };
const RELEASES: &str = "https://github.com/Efkrdnz/BlockWebAI/releases";
const FILE: &str = if cfg!(target_os = "macos") { "BlockWebAI-mac.zip" } else if cfg!(windows) { "BlockWebAI-windows.zip" } else { "BlockWebAI-linux.zip" };
const LARGEST: u64 = 300 << 20;
/// Beside the program, so that changing places is only a change of names.
const WORKSHOP: &str = ".blockwebai-update";
/// What a new version is started with, and an old one that is back.
pub const NEW: &str = "--updated";
pub const BACK: &str = "--update-failed";

/// latest.json of a release, as tools/release.mjs writes it.
#[derive(Clone, Deserialize)]
struct Latest {
    version: String,
    #[serde(default)]
    news: String,
    files: std::collections::HashMap<String, Packed>,
}
#[derive(Clone, Deserialize)]
struct Packed { sha256: String, size: u64 }

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Step { There, Loading, Waiting, Opening }
#[derive(Clone)]
struct Offer {
    version: String,
    news: String,
    packed: Packed,
    step: Step,
    percent: u64,
    problem: String,
}
#[derive(Default)]
pub struct Update {
    offer: Mutex<Option<Offer>>,
    /// The user would rather not, after all.
    halt: Notify,
    /// Everything lies ready, and the program may end.
    ready: Mutex<Option<Swap>>,
}
pub struct Swap {
    version: String,
    place: PathBuf,
    workshop: PathBuf,
}

/// Three plain numbers and nothing else, because they become part of an address.
fn numbers(version: &str) -> Option<[u32; 3]> {
    let parts: Vec<u32> = version.split('.').map(|part| part.bytes().all(|b| b.is_ascii_digit()).then(|| part.parse().ok()).flatten()).collect::<Option<_>>()?;
    parts.try_into().ok()
}
fn newer(version: &str, than: &str) -> bool {
    matches!((numbers(version), numbers(than)), (Some(new), Some(old)) if new > old)
}

/// Tests put a server of their own in the place of GitHub, on this computer and nowhere else.
fn releases() -> Option<String> {
    match env::var("BLOCKWEBAI_RELEASES") {
        Ok(own) => own.starts_with("http://127.0.0.1:").then_some(own),
        // Whoever builds it from source updates it from source.
        Err(_) => (!cfg!(debug_assertions)).then(|| RELEASES.into()),
    }
}

fn quiet(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    command
}
/// A tool that every Windows and every Mac brings along, never one of the same name from somewhere else.
fn tool(name: &str) -> PathBuf {
    if cfg!(windows) { PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into())).join("System32").join(name).with_extension("exe") } else { Path::new("/usr/bin").join(name) }
}
/// curl knows the certificates and the way out of this computer.
fn curl(address: &str) -> Command {
    let scheme = if address.starts_with("https:") { "=https" } else { "=http" };
    let mut command = quiet(tool("curl"));
    command.args(["-q", "-fsSL", "--proto", scheme, "--proto-redir", scheme, "--max-redirs", "5", "--connect-timeout", "15", "--speed-limit", "500", "--speed-time", "30", "--user-agent", "BlockWebAI"]);
    if scheme == "=http" { command.args(["--noproxy", "127.0.0.1"]); }
    command
}

impl Update {
    pub fn state(&self) -> Value {
        self.offer.lock().unwrap().as_ref().map_or(Value::Null, |offer| json!({ "version": offer.version, "news": offer.news, "step": offer.step, "percent": offer.percent, "problem": offer.problem }))
    }
    /// Nothing new is begun any more: what runs is finished, and then the program changes.
    pub fn holds(&self) -> bool {
        self.offer.lock().unwrap().as_ref().is_some_and(|offer| matches!(offer.step, Step::Waiting | Step::Opening))
    }
    pub fn take(&self) -> Option<Swap> {
        self.ready.lock().unwrap().take()
    }
    /// The old version is back. The page says so as soon as it is open.
    pub fn came_back(&self, version: &str) {
        *self.offer.lock().unwrap() = Some(Offer { version: version.into(), news: String::new(), packed: Packed { sha256: String::new(), size: 0 }, step: Step::There, percent: 0, problem: t("error.update.back") });
    }
    fn change(&self, app: &App, change: impl FnOnce(&mut Offer)) {
        if let Some(offer) = self.offer.lock().unwrap().as_mut() { change(offer) }
        app.refresh();
    }
}

/// Looks now and then. Without a way out, or without a release, nothing is said.
pub async fn watch(app: Arc<App>) {
    loop {
        let _ = look(&app).await;
        sleep(Duration::from_secs(3 * 3600)).await;
    }
}
/// The newest version, if it is newer than this one.
async fn newest() -> Answer<Option<Offer>> {
    let Some(from) = releases() else { return Ok(None) };
    let answer = tokio::task::spawn_blocking(move || {
        let address = format!("{from}/latest/download/latest.json");
        curl(&address).args(["--max-time", "30", "--max-filesize", "100000", "--write-out", "\n%{http_code}", &address]).output()
    }).await.map_err(|_| t("error.update.load"))?.map_err(|_| t("error.update.load"))?;
    let text = String::from_utf8_lossy(&answer.stdout);
    let (text, status) = text.rsplit_once('\n').unwrap_or_default();
    // Nothing has been released yet.
    if status == "404" { return Ok(None) }
    if !answer.status.success() { return Err(t("error.update.load")) }
    let latest: Latest = serde_json::from_str(text).map_err(|_| t("error.update.load"))?;
    let Some(packed) = latest.files.get(FILE).filter(|packed| packed.size <= LARGEST).cloned() else { return Ok(None) };
    Ok(newer(&latest.version, VERSION).then(|| Offer { version: latest.version, news: latest.news.chars().take(600).collect(), packed, step: Step::There, percent: 0, problem: String::new() }))
}
/// Is there a newer one?
pub async fn look(app: &App) -> Answer<bool> {
    let found = newest().await?;
    let is = found.is_some();
    {
        let mut offer = app.update.offer.lock().unwrap();
        // Never under the hands of a download.
        if offer.as_ref().is_some_and(|known| known.step != Step::There) { return Ok(true) }
        // One that has just failed to open keeps saying so.
        let problem = offer.take().filter(|known| found.as_ref().is_some_and(|found| found.version == known.version)).map(|known| known.problem).unwrap_or_default();
        *offer = found.map(|found| Offer { problem, ..found });
    }
    app.refresh();
    Ok(is)
}

/// The user has pressed the button.
pub async fn get(app: Arc<App>) {
    {
        let mut offer = app.update.offer.lock().unwrap();
        // Pressed twice, or in two windows.
        let Some(offer) = offer.as_mut().filter(|offer| offer.step == Step::There) else { return };
        (offer.step, offer.percent, offer.problem) = (Step::Loading, 0, String::new());
    }
    app.refresh();
    // A “not now” that came too late for the last one.
    let _ = tokio::time::timeout(Duration::ZERO, app.update.halt.notified()).await;
    let place = place();
    let workshop = place.as_ref().and_then(|place| Some(place.parent()?.join(WORKSHOP)));
    let result = tokio::select! {
        result = prepare(&app, place.clone(), workshop.clone()) => result.map(Some),
        () = app.update.halt.notified() => Ok(None),
    };
    // Should the program itself still lie in there, it is the last thing to throw away.
    if !matches!(result, Ok(Some(_))) && let Some(workshop) = workshop && place.is_some_and(|place| place.exists()) { clear(&workshop).await }
    match result {
        Ok(Some(swap)) => {
            *app.update.ready.lock().unwrap() = Some(swap);
            app.quit.notify_one();
        }
        Ok(None) => app.update.change(&app, |offer| offer.step = Step::There),
        Err(problem) => app.update.change(&app, |offer| (offer.step, offer.problem) = (Step::There, problem)),
    }
    app.stirred.notify_one();
}
pub fn stop(app: &App) {
    if app.update.offer.lock().unwrap().as_ref().is_some_and(|offer| matches!(offer.step, Step::Loading | Step::Waiting)) { app.update.halt.notify_one() }
}

/// The thing a user sees and clicks: the app on a Mac, elsewhere the program.
fn place() -> Option<PathBuf> {
    let me = env::current_exe().ok()?;
    if cfg!(target_os = "macos") { env::var_os(crate::mac::APP).map(PathBuf::from).filter(|app| app.join("Contents/MacOS").is_dir()).or_else(|| crate::mac::app_around(&me)) } else { dunce::canonicalize(me).ok() }
}
/// The program inside it.
fn program(place: &Path) -> PathBuf {
    if cfg!(target_os = "macos") { place.join("Contents/MacOS/blockwebai") } else { place.into() }
}
fn fresh(workshop: &Path) -> PathBuf {
    workshop.join("new").join(if cfg!(target_os = "macos") { "BlockWebAI.app" } else if cfg!(windows) { "BlockWebAI.exe" } else { "blockwebai" })
}

fn old(workshop: &Path, place: &Path) -> PathBuf {
    workshop.join("old").join(place.file_name().unwrap_or_default())
}
/// Windows lets go of a file a moment after the program that wrote it has ended.
async fn clear(workshop: &Path) {
    for _ in 0..20 {
        if fs::remove_dir_all(workshop).is_ok() || !workshop.exists() { return }
        sleep(Duration::from_millis(250)).await;
    }
}

async fn prepare(app: &Arc<App>, place: Option<PathBuf>, workshop: Option<PathBuf>) -> Answer<Swap> {
    let (Some(place), Some(workshop)) = (place, workshop) else { return Err(with("error.update.folder", "folder", "?")) };
    // What was seen hours ago may not be the newest any more.
    let Some(Offer { version, news, packed, .. }) = newest().await? else { return Err(t("error.update.load")) };
    app.update.change(app, |offer| (offer.version, offer.news) = (version.clone(), news));
    let from = releases().ok_or_else(|| t("error.update.load"))?;
    // First of all: can anything be changed here? A folder of the system, or an app that still lies on its disk image, can't.
    // And a Mac may guard its apps, each of them even against itself. So the change of names is tried once, there and back.
    clear(&workshop).await;
    let old = old(&workshop, &place);
    let free = fs::create_dir_all(workshop.join("new")).and_then(|()| fs::create_dir_all(workshop.join("old")));
    free.map_err(|_| with("error.update.folder", "folder", workshop.parent().unwrap_or(&workshop).display()))?;
    fs::rename(&place, &old).and_then(|()| rename(&old, &place)).map_err(|_| if cfg!(target_os = "macos") { t("error.update.guarded") } else { with("error.update.folder", "folder", workshop.parent().unwrap_or(&workshop).display()) })?;
    let zip = workshop.join("new.zip");

    let mut loading = tokio::process::Command::from({
        let address = format!("{from}/download/v{version}/{FILE}");
        let mut command = curl(&address);
        command.arg("--max-filesize").arg(packed.size.to_string()).arg("--output").arg(&zip).arg(address);
        command
    }).kill_on_drop(true).spawn().map_err(|_| t("error.update.load"))?;
    let done = loop {
        tokio::select! {
            done = loading.wait() => break done,
            () = sleep(Duration::from_millis(400)) => {
                let percent = (fs::metadata(&zip).map_or(0, |file| file.len()) * 100 / packed.size.max(1)).min(99);
                if app.update.offer.lock().unwrap().as_ref().is_some_and(|offer| offer.percent != percent) { app.update.change(app, |offer| offer.percent = percent) }
            }
        }
    };
    if !done.is_ok_and(|status| status.success()) { return Err(t("error.update.load")) }

    let (within, wanted, number) = (workshop.clone(), packed.sha256.to_lowercase(), version.clone());
    tokio::task::spawn_blocking(move || unpack(&within, &wanted, &number)).await.map_err(|_| t("error.update.start"))??;

    // No model is torn out of the AI's hands. What waits in the line goes on in the new version.
    let mut calm = 0;
    while calm < 3 {
        let busy = app.busy();
        calm = if busy { 0 } else { calm + 1 };
        let step = if busy { Step::Waiting } else { Step::Opening };
        if !app.update.offer.lock().unwrap().as_ref().is_some_and(|offer| offer.step == step) { app.update.change(app, |offer| offer.step = step) }
        sleep(Duration::from_millis(400)).await;
    }
    Ok(Swap { version, place, workshop })
}

/// Only the file that was released is opened, and only a program that starts here gets any further.
fn unpack(workshop: &Path, wanted: &str, version: &str) -> Answer<()> {
    let (zip, new) = (workshop.join("new.zip"), fresh(workshop));
    if hash_of(&zip).map_err(|_| t("error.update.file"))? != wanted { return Err(t("error.update.file")) }
    let folder = workshop.join("new");
    let mut command = if cfg!(target_os = "macos") { quiet(tool("ditto")) } else if cfg!(windows) { quiet(tool("tar")) } else { quiet(tool("unzip")) };
    if cfg!(target_os = "macos") { command.args(["-x", "-k"]).arg(&zip).arg(&folder) } else if cfg!(windows) { command.arg("-xf").arg(&zip).arg("-C").arg(&folder) } else { command.arg("-q").arg(&zip).arg("-d").arg(&folder) };
    if !command.status().is_ok_and(|status| status.success()) { return Err(t("error.update.file")) }
    let _ = fs::remove_file(zip);
    if cfg!(target_os = "macos") && !quiet(tool("codesign")).args(["--verify", "--strict"]).arg(&new).status().is_ok_and(|status| status.success()) { return Err(t("error.update.file")) }
    if speaks(&program(&new), version) { Ok(()) } else { Err(t("error.update.start")) }
}
/// Starts it for a moment, only to hear which version it is.
fn speaks(program: &Path, version: &str) -> bool {
    let Ok(mut child) = quiet(program).arg("--version").spawn() else { return false };
    let end = Instant::now() + Duration::from_secs(60);
    while Instant::now() < end {
        match child.try_wait() {
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Ok(Some(status)) => {
                let mut said = String::new();
                let _ = child.stdout.take().map(|mut out| io::Read::read_to_string(&mut out, &mut said));
                return status.success() && said.trim() == format!("BlockWebAI {version}");
            }
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

/// A virus scanner may hold a new file for a moment.
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    let mut tries = 0;
    loop {
        match fs::rename(from, to) {
            Err(_) if cfg!(windows) && tries < 40 => tries += 1,
            result => return result,
        }
        thread::sleep(Duration::from_millis(250));
    }
}

impl Swap {
    /// The last thing the old program does. Everything is saved and closed, and the port is free.
    pub fn go(self, home: &Path, port: u16, args: &[String]) {
        let Swap { version, place, workshop } = self;
        let note = home.join(".program/running.json");
        let (old, new) = (old(&workshop, &place), fresh(&workshop));
        let mut passed: Vec<String> = args.iter().filter(|word| ["--silent", "--tab"].contains(&word.as_str())).cloned().collect();
        passed.extend(["--port".into(), port.to_string()]);
        let start = |flag: [&str; 2]| {
            let mut command = quiet(program(&place));
            command.args(&passed).args(flag).stdout(Stdio::null()).env_remove(crate::mac::APP);
            // It outlives this one, and whatever this one was started from.
            #[cfg(unix)]
            std::os::unix::process::CommandExt::process_group(&mut command, 0);
            command.spawn()
        };
        let swapped = rename(&place, &old).and_then(|()| rename(&new, &place).inspect_err(|_| drop(rename(&old, &place))));
        if swapped.is_ok() {
            if let Ok(mut child) = start([NEW, VERSION]) {
                let end = Instant::now() + Duration::from_secs(60);
                while Instant::now() < end && matches!(child.try_wait(), Ok(None)) {
                    if answers(&note, &version) { return }
                    thread::sleep(Duration::from_millis(100));
                }
                let _ = child.kill();
                let _ = child.wait();
                let _ = fs::remove_file(&note);
            }
            // Out of the way first: what stands in the place of the old one is the new one.
            let _ = rename(&place, &new);
            let _ = rename(&old, &place);
        }
        let _ = start([BACK, &version]);
    }
}
/// The new one has read all models and settings and opened its door.
fn answers(note: &Path, version: &str) -> bool {
    let Some(open) = fs::read(note).ok().and_then(|text| serde_json::from_slice::<Value>(&text).ok()) else { return false };
    open["version"] == version && open["port"].as_u64().is_some_and(|port| TcpStream::connect_timeout(&([127, 0, 0, 1], port as u16).into(), Duration::from_secs(1)).is_ok())
}

/// The old version is thrown away only when a page has found the new one. On Windows its program may still be ending.
pub async fn tidy(app: Arc<App>) {
    let Some(workshop) = place().and_then(|place| Some(place.parent()?.join(WORKSHOP))).filter(|folder| folder.is_dir()) else { return };
    while app.clients.lock().unwrap().is_empty() { sleep(Duration::from_secs(1)).await }
    for _ in 0..60 {
        // Not the folder of an update that has begun meanwhile.
        if app.update.offer.lock().unwrap().as_ref().is_some_and(|offer| offer.step != Step::There) || fs::remove_dir_all(&workshop).is_ok() { return }
        sleep(Duration::from_secs(1)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_higher_number_is_newer() {
        assert!(newer("0.3.1", "0.3.0") && newer("0.10.0", "0.9.9") && newer("1.0.0", "0.99.99"));
        assert!(!newer("0.3.0", "0.3.0") && !newer("0.2.9", "0.3.0"));
        for odd in ["", "1.2", "1.2.3.4", "v1.2.3", "1.2.3-x", "9.9.9/../x", "+9.9.9", "9.9.99999999999"] { assert!(!newer(odd, "0.0.1"), "{odd}") }
    }
    #[test]
    fn what_was_started_says_its_number() {
        assert!(numbers(VERSION).is_some());
    }
}
