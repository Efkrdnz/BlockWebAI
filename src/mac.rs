//! What is different when a Mac starts the program as an app, with a double click.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]
use std::ffi::OsString;

#[cfg(not(target_os = "macos"))]
pub fn step_aside() -> bool {
    false
}
#[cfg(not(target_os = "macos"))]
pub fn terminal_path() -> Option<OsString> {
    None
}

/// Where the app really lies, for a program that was started from somewhere else.
pub const APP: &str = "BLOCKWEBAI_APP";
/// The app that a program lies in.
pub fn app_around(program: &std::path::Path) -> Option<std::path::PathBuf> {
    program.ancestors().find(|folder| folder.extension().is_some_and(|ending| ending == "app") && !folder.to_string_lossy().contains("/AppTranslocation/")).map(Into::into)
}
/// The system shows a downloaded app in another place, and its list of mounts knows which folder that place mirrors.
fn mirrored(mounts: &str, place: &str) -> Option<std::path::PathBuf> {
    mounts.lines().find_map(|line| {
        let (from, rest) = line.split_once(" on /")?;
        let (to, _) = rest.rsplit_once(" (nullfs")?;
        place.contains(&format!("/{to}/")).then(|| from.into())
    })
}

/// Set for the program that an app has started.
#[cfg(target_os = "macos")]
const FROM_APP: &str = "BLOCKWEBAI_FROM_APP";

/// A Mac does not start an app that already runs, it only brings it to the front. This one has no window of its own to
/// show. So the app starts the program and is gone, and the next double click reaches the program like a second start.
#[cfg(target_os = "macos")]
pub fn step_aside() -> bool {
    use std::{env, fs, os::unix::{fs::PermissionsExt, process::CommandExt}, process::{Command, Stdio}};
    let Ok(me) = env::current_exe() else { return false };
    let place = me.to_string_lossy();
    if env::var_os(FROM_APP).is_some() || !place.contains(".app/Contents/MacOS/") { return false }
    let home = dirs::home_dir().unwrap_or_default();
    let mut program = me.clone();
    let mut real = None;
    // Opened from the downloads, an app runs in a place that exists only as long as the app. The AI needs one that stays.
    // Written anew and not copied, so that the mark of a download does not go along.
    if place.contains("/AppTranslocation/") {
        let own = home.join("BlockWebAI/.program/blockwebai");
        let fresh = own.with_extension("new");
        let written = fs::read(&me).and_then(|data| {
            fs::create_dir_all(own.parent().unwrap())?;
            fs::write(&fresh, data)?;
            fs::set_permissions(&fresh, fs::Permissions::from_mode(0o755))?;
            fs::rename(&fresh, &own)
        });
        if written.is_ok() { program = own }
        real = Command::new("/sbin/mount").output().ok().and_then(|mounts| mirrored(&String::from_utf8_lossy(&mounts.stdout), &place));
    }
    Command::new(program).env(FROM_APP, "1").envs(real.map(|real| (APP, real))).env_remove("__CFBundleIdentifier").current_dir(home).process_group(0)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().is_ok()
}

/// An app is told only of the system's folders. The user's shell knows where Claude Code, Codex and Node are.
#[cfg(target_os = "macos")]
pub fn terminal_path() -> Option<OsString> {
    use std::{env, io::Read, os::unix::process::CommandExt, process::{Command, Stdio}, sync::mpsc, thread, time::Duration};
    env::var_os(FROM_APP)?;
    let shell = env::var_os("SHELL").unwrap_or_else(|| "/bin/zsh".into());
    let mut child = Command::new(shell).args(["-ilc", "/usr/bin/env"]).env("DISABLE_AUTO_UPDATE", "true").process_group(0)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut output = child.stdout.take()?;
    let (done, answer) = mpsc::channel();
    thread::spawn(move || {
        let mut text = vec![];
        let _ = output.read_to_end(&mut text);
        let _ = done.send(String::from_utf8_lossy(&text).into_owned());
    });
    // A shell that asks something at its start would never answer.
    let text = answer.recv_timeout(Duration::from_secs(5));
    let _ = child.kill();
    let _ = child.wait();
    path_in(&text.ok()?)
}
/// The shell may greet the user first.
fn path_in(text: &str) -> Option<OsString> {
    text.lines().rev().find_map(|line| line.strip_prefix("PATH=")).filter(|path| !path.is_empty()).map(Into::into)
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_path_is_found_behind_a_greeting() {
        assert_eq!(super::path_in("Hoş geldin\nPATH=eski\nHOME=/x\nPATH=/a:/b c\nLANG=x\n"), Some("/a:/b c".into()));
        assert_eq!(super::path_in("Hoş geldin"), None);
    }
    #[test]
    fn the_real_place_of_a_mirrored_app_is_found() {
        let mounts = "/dev/disk3s1 on / (apfs, local)\n/Users/a/My Downloads/BlockWebAI.app on /private/var/folders/x/T/AppTranslocation/12-AB (nullfs, local, nodev)\n";
        assert_eq!(super::mirrored(mounts, "/private/var/folders/x/T/AppTranslocation/12-AB/d/BlockWebAI.app/Contents/MacOS/blockwebai"), Some("/Users/a/My Downloads/BlockWebAI.app".into()));
        assert_eq!(super::mirrored(mounts, "/Applications/BlockWebAI.app/Contents/MacOS/blockwebai"), None);
    }
    #[test]
    fn a_program_knows_its_app() {
        let inside = |path: &str| super::app_around(std::path::Path::new(path));
        assert_eq!(inside("/Applications/Block 2.app/Contents/MacOS/blockwebai"), Some("/Applications/Block 2.app".into()));
        assert_eq!(inside("/Users/a/BlockWebAI/.program/blockwebai"), None);
    }
}
