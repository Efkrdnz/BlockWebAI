// Without this, Windows opens a black window beside the app.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod ai;
mod app;
mod claude;
mod codex;
mod craft;
mod kit;
mod design;
mod devices;
mod door;
mod film;
mod frame;
mod keep;
mod lang;
mod launch;
mod mac;
mod mcp;
mod mp4;
mod plain;
mod run;
mod script;
mod session;
mod store;
mod studio;
mod update;
mod util;
mod web;

use serde_json::{Value, json};
use std::{env, fs, path::PathBuf, sync::Arc, time::Duration};
use tokio::{net::TcpListener, time::{sleep, timeout}};

const PORT: u16 = 48620;
const HELP: &str = "BlockWebAI

  blockwebai             starts the program and opens its window
  --tab                  opens it as a tab in the usual browser
  --silent               opens nothing and prints the address
  --port <number>        another port than 48620
  BLOCKWEBAI_HOME        another folder than Documents/BlockWebAI,
                         on a Mac BlockWebAI in the home folder

  blockwebai mcp         the AI's line, started by Claude Code or Codex";

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let proxy = args.first().is_some_and(|word| word == "mcp");
    if args.is_empty() && mac::step_aside() { return }
    let runtime = if proxy { tokio::runtime::Builder::new_current_thread().enable_all().build() } else { tokio::runtime::Builder::new_multi_thread().worker_threads(3).enable_all().build() }.expect("the system gives no threads");
    if proxy { return runtime.block_on(mcp::proxy()) }
    if args.iter().any(|word| word == "--help" || word == "-h") { return println!("{HELP}") }
    if args.iter().any(|word| word == "--version") { return println!("BlockWebAI {}", update::VERSION) }
    let (code, swap) = runtime.block_on(run(&args));
    // Threads that wait for a terminal's last words are not worth waiting for.
    let Some((swap, home, port)) = swap else {
        runtime.shutdown_background();
        std::process::exit(code)
    };
    runtime.shutdown_timeout(Duration::from_secs(3));
    swap.go(&home, port, &args);
}

fn show(address: &str, args: &[String]) {
    if args.iter().any(|word| word == "--silent") { println!("{address}") } else { launch::window(address, args.iter().any(|word| word == "--tab")) }
}

/// On a Mac the documents may lie in iCloud, and the system asks before every program that goes there, each AI too.
fn folder() -> PathBuf {
    if cfg!(target_os = "macos") { dirs::home_dir() } else { dirs::document_dir().or_else(dirs::home_dir) }.unwrap_or_default()
}
/// The system or the user ends the program. The model is still to be saved.
async fn told_to_end() {
    #[cfg(unix)]
    if let Ok(mut end) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
        tokio::select! {
            _ = end.recv() => {}
            _ = tokio::signal::ctrl_c() => {}
        }
        return;
    }
    let _ = tokio::signal::ctrl_c().await;
}

/// What the program ends with, and the new version that is to take its place.
async fn run(args: &[String]) -> (i32, Option<(update::Swap, PathBuf, u16)>) {
    let home = env::var_os("BLOCKWEBAI_HOME").map(PathBuf::from).unwrap_or_else(|| folder().join("BlockWebAI"));
    craft::look_in(&home);
    kit::look_in(&home);
    let note = home.join(".program/running.json");
    // Running already? Then this start only opens a window.
    if let Some(open) = fs::read(&note).ok().and_then(|text| serde_json::from_slice::<Value>(&text).ok()) {
        let host = format!("127.0.0.1:{}", open["port"]);
        if let Ok(Ok((200, key))) = timeout(Duration::from_secs(2), mcp::knock(&host, "/again", open["secret"].as_str().unwrap_or(""), "")).await {
            show(&format!("http://{host}/#k={}", String::from_utf8_lossy(&key)), args);
            return (0, None);
        }
    }
    let after = |flag: &str| args.iter().position(|word| word == flag).and_then(|at| args.get(at + 1));
    let wanted = after("--port").and_then(|port| port.parse().ok()).unwrap_or(PORT);
    let (updated, failed) = (after(update::NEW).is_some(), after(update::BACK));
    let mut listener = None;
    for port in (wanted..wanted.saturating_add(20)).chain([0]) {
        if let Ok(found) = TcpListener::bind(("127.0.0.1", port)).await {
            listener = Some(found);
            break;
        }
    }
    let Some(listener) = listener else {
        eprintln!("{}", lang::t("program.noPort"));
        return (1, None);
    };
    let port = listener.local_addr().map(|address| address.port()).unwrap_or(wanted);
    let app = match app::App::new(home.clone(), port) {
        Ok(app) => app,
        Err(problem) => {
            eprintln!("{problem}");
            return (1, None);
        }
    };
    if let Some(version) = failed { app.update.came_back(version) }
    let _ = util::save_private(&note, &json!({ "port": port, "secret": app.secret, "version": update::VERSION }).to_string());
    let door = tokio::spawn(web::serve_here(app.clone(), listener));
    let asking = app.clone();
    tokio::spawn(async move {
        let _ = tokio::task::spawn_blocking(ai::ask_versions).await;
        asking.refresh();
        run::lead(asking).await;
    });
    if app.wants_network() && let Err(problem) = web::open_network(&app).await { eprintln!("{problem}") }
    // The page that was open before the update finds its way back by itself, mostly.
    if updated || failed.is_some() {
        for _ in 0..30 {
            if !app.clients.lock().unwrap().is_empty() { break }
            sleep(Duration::from_millis(400)).await;
        }
    }
    if !(updated || failed.is_some()) || app.clients.lock().unwrap().is_empty() { show(&format!("http://127.0.0.1:{port}/#k={}", app.devices.key()), args) }
    tokio::spawn(update::tidy(app.clone()));
    tokio::spawn(update::watch(app.clone()));

    tokio::select! {
        () = app.quit.notified() => {}
        () = deserted(app.clone()) => {}
        () = told_to_end() => {}
    }
    let _ = timeout(Duration::from_secs(10), app.close()).await;
    let _ = fs::remove_file(&note);
    // The answer to “quit” is on its way.
    sleep(Duration::from_millis(150)).await;
    door.abort();
    web::close_network(&app);
    (0, app.update.take().map(|swap| (swap, home, port)))
}

/// Ends the program some time after the last window was closed, unless an AI works or the network is open.
async fn deserted(app: Arc<app::App>) {
    if env::var_os("BLOCKWEBAI_STAY").is_some() { return std::future::pending().await }
    let mut quiet = 0;
    while quiet < 24 {
        sleep(Duration::from_secs(5)).await;
        quiet = if app.idle() { quiet + 1 } else { 0 };
    }
}
