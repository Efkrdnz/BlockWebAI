//! Opens the window: an app window of a browser that is already on this computer, or else a tab in the usual one.
use std::{env, path::PathBuf, process::{Command, Stdio}};

/// Browsers that know app windows. Edge is on every Windows.
pub fn browsers() -> Vec<PathBuf> {
    if let Some(own) = env::var_os("BLOCKWEBAI_BROWSER") { return Some(PathBuf::from(own)).filter(|file| file.is_file()).into_iter().collect() }
    let mut found: Vec<PathBuf> = vec![];
    if cfg!(windows) {
        let bases = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(|name| env::var_os(name).map(PathBuf::from)).collect::<Vec<_>>();
        for program in ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe", "BraveSoftware/Brave-Browser/Application/brave.exe"] {
            found.extend(bases.iter().map(|base| base.join(program)));
        }
    } else if cfg!(target_os = "macos") {
        let folders = [PathBuf::from("/Applications"), dirs::home_dir().unwrap_or_default().join("Applications")];
        for name in ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"] {
            found.extend(folders.iter().map(|folder| folder.join(format!("{name}.app/Contents/MacOS/{name}"))));
        }
    } else {
        for name in ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"] { found.extend(crate::ai::find(name)) }
    }
    found.retain(|file| file.is_file());
    found
}

pub fn window(address: &str, tab: bool) {
    if !tab {
        for browser in browsers() {
            let started = Command::new(browser).args([&format!("--app={address}"), "--window-size=1600,950"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
            if started.is_ok() { return }
        }
    }
    if open::that_detached(address).is_err() { println!("{}", crate::lang::with("program.startHere", "address", address)) }
}
