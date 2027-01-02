//! Out of the desk and into the user's mod: the engine writes the game's files itself, a zip for those who want one, and
//! the system's own window for choosing a folder.
use crate::{lang::t, session::Session, util::Answer};
use serde_json::{Value, json};
use std::{env, fs, path::{Path, PathBuf}, process::{Command, Stdio}, sync::Arc};

/// The project a chosen folder belongs to: the one with the build file, there or a few steps up or down.
pub fn mod_root(folder: &Path) -> Option<PathBuf> {
    let is = |folder: &Path| ["build.gradle", "build.gradle.kts"].iter().any(|name| folder.join(name).is_file());
    folder.ancestors().take(6).find(|place| is(place)).map(Path::to_path_buf).or_else(|| {
        let mut inside: Vec<PathBuf> = fs::read_dir(folder).ok()?.flatten().map(|entry| entry.path()).filter(|path| is(path)).collect();
        (inside.len() == 1).then(|| inside.remove(0))
    })
}

pub fn name_of(name: &str) -> String {
    let name: String = crate::store::slug(name).replace('-', "_");
    if name.starts_with(|c: char| c.is_ascii_digit()) { format!("m_{name}") } else { name }
}

/// Lets the engine write everything the game needs into `folder`. It reads the files back the way the game does and
/// refuses when something differs. Answers with what it wrote, or `{ "exists": .. }` when files of somebody else are in the way.
pub async fn export(session: &Arc<Session>, name: &str, folder: &Path, overwrite: bool) -> Answer {
    let made = session.job(|job| job.made.clone())?;
    if made.plain() {
        // Made from the saved version alone: it needs neither Blockbench nor the engine.
        if session.running.load(std::sync::atomic::Ordering::SeqCst) { return Err(t("error.stillWorking")) }
        let content = session.version(session.current().ok_or_else(|| t("error.noModel"))?)?;
        let (model, name, folder, version) = (session.id.clone(), name_of(name), folder.to_path_buf(), made.version().to_string());
        let mob = made.kind == "creature";
        return tokio::task::spawn_blocking(move || crate::plain::export(&content, &model, &name, &version, mob, mod_root(&folder).as_deref(), &folder, overwrite)).await.map_err(|error| error.to_string())?;
    }
    if session.app.window().is_none() { return Err(t("trouble.window")) }
    let _hold = session.hold();
    session.ready().await?;
    let n = session.current().ok_or_else(|| t("error.noModel"))?;
    // While an AI works, Blockbench holds its unfinished model.
    if session.running.load(std::sync::atomic::Ordering::SeqCst) { return Err(t("error.stillWorking")) }
    let content = session.version(n)?;
    session.load(&content).await?;
    // One made from a file stays as its file made it, so this is done for the game only.
    let filed = crate::kit::recipe(&content).is_some();
    let aside = if filed { Some(session.aside().await) } else { None };
    if filed {
        session.part_planes_now().await;
        let _ = session.tool("bb_target", json!({ "set": "geckolib4.item" })).await;
    }
    session.open_engine(Some(folder))?;
    let mut args = json!({ "folder": crate::door::outside(folder), "name": name_of(name), "overwrite": overwrite });
    if made.java() && ["item", "block"].contains(&made.kind.as_str()) { args["kind"] = made.kind.clone().into() }
    if made.java() && made.kind == "block" { args["companions"] = true.into() }
    if mod_root(folder).is_none() {
        args["mod_id"] = "my_mod".into();
        if !made.way.is_empty() { args["minecraft"] = made.version().into() }
    }
    let words = |result: &Value| result["content"].as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n");
    let mut result = session.tool("bb_export", args.clone()).await;
    // A mod whose build files keep its name to themselves: its folder is most likely called the same.
    if let Some(root) = mod_root(folder).filter(|_| result.as_ref().is_ok_and(|result| result["isError"] == true && words(result).contains("what the mod is called"))) {
        args["mod_id"] = name_of(&root.file_name().unwrap_or_default().to_string_lossy()).into();
        if !made.way.is_empty() { args["minecraft"] = made.version().into() }
        result = session.tool("bb_export", args).await;
    }
    let _ = session.open_engine(None);
    if filed {
        session.load(&content).await?;
        session.forget();
    }
    drop(aside);
    let result = result?;
    let said = words(&result);
    if result["isError"] == true {
        if !overwrite && said.contains("overwrite") { return Ok(json!({ "exists": said })) }
        return Err(said);
    }
    Ok(json!({ "said": said, "folder": folder.to_string_lossy() }))
}

/// All files below a folder, packed without compression: textures are packed already.
pub fn zip(folder: &Path) -> std::io::Result<Vec<u8>> {
    fn walk(folder: &Path, found: &mut Vec<PathBuf>) -> std::io::Result<()> {
        for entry in fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() { walk(&path, found)? } else { found.push(path) }
        }
        Ok(())
    }
    let mut files = vec![];
    walk(folder, &mut files)?;
    files.sort();
    let (mut out, mut index) = (vec![], vec![]);
    for file in &files {
        let name = file.strip_prefix(folder).unwrap().to_string_lossy().replace('\\', "/");
        let data = fs::read(file)?;
        let at = out.len() as u32;
        // Version, UTF-8 names, stored, the first of January 1980, sum, sizes, length of the name, nothing extra.
        let mut head = vec![];
        for number in [20u16, 0x800, 0, 0, 0x21] { head.extend(number.to_le_bytes()) }
        for number in [sum(&data), data.len() as u32, data.len() as u32] { head.extend(number.to_le_bytes()) }
        for number in [name.len() as u16, 0] { head.extend(number.to_le_bytes()) }
        out.extend(b"PK\x03\x04");
        out.extend(&head);
        out.extend(name.as_bytes());
        out.extend(data);
        index.extend(b"PK\x01\x02\x14\x00");
        index.extend(&head);
        index.extend([0; 10]);
        index.extend(at.to_le_bytes());
        index.extend(name.as_bytes());
    }
    let (start, count) = (out.len() as u32, files.len() as u16);
    out.extend(&index);
    out.extend(b"PK\x05\x06\0\0\0\0");
    for number in [count, count] { out.extend(number.to_le_bytes()) }
    for number in [index.len() as u32, start] { out.extend(number.to_le_bytes()) }
    out.extend([0, 0]);
    Ok(out)
}
/// CRC-32, as zip wants it.
fn sum(data: &[u8]) -> u32 {
    !data.iter().fold(!0u32, |mut crc, byte| {
        crc ^= u32::from(*byte);
        for _ in 0..8 { crc = if crc & 1 == 1 { crc >> 1 ^ 0xedb8_8320 } else { crc >> 1 } }
        crc
    })
}

/// The system's own window for choosing a folder. None: nothing was chosen.
pub fn choose_folder() -> Answer<Option<String>> {
    let title = t("save.choose");
    let title = title.replace(['"', '\'', '\\'], "");
    let tries: Vec<(&str, Vec<String>)> = if cfg!(target_os = "macos") {
        vec![("/usr/bin/osascript", vec!["-e".into(), "activate".into(), "-e".into(), format!("POSIX path of (choose folder with prompt \"{title}\")")])]
    } else if cfg!(windows) {
        vec![("powershell.exe", vec!["-NoProfile".into(), "-STA".into(), "-Command".into(), format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $f=New-Object System.Windows.Forms.Form -Property @{{TopMost=$true}}; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='{title}'; if($d.ShowDialog($f) -eq 'OK'){{$d.SelectedPath}}")])]
    } else {
        vec![("zenity", vec!["--file-selection".into(), "--directory".into(), format!("--title={title}")]), ("kdialog", vec!["--getexistingdirectory".into(), env::var("HOME").unwrap_or("/".into())])]
    };
    for (program, args) in tries {
        let mut command = Command::new(program);
        command.args(args).stdin(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let Ok(output) = command.output() else { continue };
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        return Ok((output.status.success() && !path.is_empty()).then_some(path));
    }
    Err(t("error.noChooser"))
}
/// "~/mods/x" as people write it.
pub fn place(text: &str) -> Answer<PathBuf> {
    let text = text.trim();
    let path = match text.strip_prefix("~/") {
        Some(rest) => dirs::home_dir().unwrap_or_default().join(rest),
        None => PathBuf::from(text),
    };
    if text.is_empty() || !path.is_absolute() || !path.is_dir() { return Err(crate::lang::with("error.noFolder", "folder", text)) }
    let real = dunce::canonicalize(&path).map_err(|_| crate::lang::with("error.noFolder", "folder", text))?;
    Ok(mod_root(&real).unwrap_or(real))
}
/// The files in what the engine says it has written: indented, each with what it is behind a dot.
pub fn listed(said: &Value) -> Vec<String> {
    said["said"].as_str().unwrap_or("").lines().filter(|line| line.starts_with("  ")).filter_map(|line| line.trim().split_once(" · ")).map(|(file, _)| file.to_string()).filter(|file| file.contains('/') && file.contains('.')).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_zip_that_others_can_read() {
        let said = json!({ "said": "ok\nWritten.\n/m/assets/x/\n  geo/item/a.geo.json · GeckoLib model · new\n  textures/item/a.png · texture · new\nIn the mod:\n  Glow: see · there" });
        assert_eq!(listed(&said), ["geo/item/a.geo.json", "textures/item/a.png"]);
        assert_eq!(sum(b"123456789"), 0xcbf4_3926);
        let folder = env::temp_dir().join(format!("bwai-{}", crate::util::short()));
        fs::create_dir_all(folder.join("a")).unwrap();
        fs::write(folder.join("a/b.txt"), "hello").unwrap();
        let zip = zip(&folder).unwrap();
        assert!(zip.starts_with(b"PK\x03\x04") && zip.windows(7).any(|part| part == b"a/b.txt"));
        assert_eq!(&zip[zip.len() - 22..zip.len() - 18], b"PK\x05\x06");
        assert_eq!(mod_root(&folder.join("a")), None);
        fs::write(folder.join("build.gradle"), "").unwrap();
        assert_eq!(mod_root(&folder.join("a")), Some(folder.clone()));
        fs::remove_dir_all(folder).unwrap();
    }
}
