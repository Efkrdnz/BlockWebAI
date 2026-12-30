//! Files for the engine, which runs in the page and has no disk. Only inside the session's folder and the references.
use crate::lang::t;
use crate::util::Answer;
use axum::{body::Bytes, http::StatusCode, response::{IntoResponse, Response}};
use serde_json::json;
use std::{fs, io, path::{Component, Path, PathBuf}, time::UNIX_EPOCH};

const LARGEST: u64 = 64 * 1024 * 1024;

/// The way the engine writes paths, on Windows too.
pub fn outside(path: &Path) -> String {
    let real = dunce::canonicalize(path).unwrap_or_else(|_| path.into());
    let text = real.to_string_lossy();
    if cfg!(windows) { text.replace('\\', "/") } else { text.into_owned() }
}

/// The real place of a path, links followed, or nothing when it lies outside the roots. The file need not exist yet.
pub fn locate(path: &str, roots: &[PathBuf]) -> Option<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() || path.components().any(|part| matches!(part, Component::ParentDir)) { return None }
    let mut existing = path;
    let mut missing = vec![];
    let mut real = loop {
        match dunce::canonicalize(existing) {
            Ok(real) => break real,
            Err(_) => {
                // A link to nowhere exists all the same, and writing to it would follow it.
                if existing.symlink_metadata().is_ok() { return None }
                missing.push(existing.file_name()?);
                existing = existing.parent()?;
            }
        }
    };
    real.extend(missing.iter().rev());
    roots.iter().filter_map(|root| dunce::canonicalize(root).ok()).any(|root| real.starts_with(root)).then_some(real)
}

fn info(path: &Path) -> io::Result<serde_json::Value> {
    let info = fs::metadata(path)?;
    let modified = info.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |time| time.as_millis() as u64);
    Ok(json!({ "file": info.is_file(), "size": info.len(), "modified": modified }))
}

pub fn serve(what: &str, path: &str, to: Option<&str>, body: Bytes, roots: &[PathBuf]) -> Response {
    let refused = || (StatusCode::FORBIDDEN, "Outside the folders of this session.").into_response();
    let Some(place) = locate(path, roots) else {
        // Asked for its real path, a missing file is missing and not forbidden.
        return refused();
    };
    let done = |result: io::Result<()>| result.map(|()| "".into_response());
    let result: io::Result<Response> = match what {
        "real" => dunce::canonicalize(&place).map(|real| outside(&real).into_response()),
        "stat" => info(&place).map(|info| axum::Json(info).into_response()),
        "read" => match fs::metadata(&place) {
            Ok(info) if info.len() > LARGEST => return (StatusCode::PAYLOAD_TOO_LARGE, "The file is too large.").into_response(),
            _ => fs::read(&place).map(IntoResponse::into_response),
        },
        "list" => fs::read_dir(&place).map(|entries| {
            let list: Vec<_> = entries.flatten().filter_map(|entry| {
                let mut info = info(&entry.path()).ok()?;
                info["name"] = entry.file_name().to_str()?.into();
                Some(info)
            }).collect();
            axum::Json(list).into_response()
        }),
        "mkdir" => done(fs::create_dir_all(&place)),
        "write" => done(fs::write(&place, body)),
        "remove" => done(fs::remove_file(&place)),
        "rename" => match to.and_then(|to| locate(to, roots)) {
            Some(to) => done(fs::rename(&place, to)),
            None => return refused(),
        },
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    result.unwrap_or_else(|error| match error.kind() {
        io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "There is no such file.").into_response(),
        _ => (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    })
}

/// A picture or a version for the page, by its plain address below the folder of all desks.
pub fn below(folder: &Path, address: &str) -> Answer<PathBuf> {
    let parts: Vec<&str> = address.split('/').collect();
    let known = matches!(parts[..], [_, "refs", _] | [_, _, "history" | "films", _]) && parts.iter().all(|part| crate::store::plain_name(part));
    if known { Ok(parts.iter().fold(folder.into(), |path: PathBuf, part| path.join(part))) } else { Err(t("error.noFile")) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stays_inside() {
        let base = dunce::canonicalize(std::env::temp_dir()).unwrap().join(format!("bwai-{}", crate::util::short()));
        let (mine, other) = (base.join("session-A"), base.join("session-B"));
        fs::create_dir_all(&mine).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("x"), "x").unwrap();
        let roots = [mine.clone()];
        let at = |path: &Path| locate(path.to_str().unwrap(), &roots);
        assert_eq!(at(&mine.join("yeni/a.png")), Some(mine.join("yeni/a.png")));
        assert_eq!(at(&mine), Some(mine.clone()));
        for bad in [other.join("x"), mine.join("../session-B/x"), base.join("session-A2"), PathBuf::from("session-A/x"), PathBuf::from("/etc/passwd")] { assert_eq!(at(&bad), None, "{bad:?}") }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&other, mine.join("yol")).unwrap();
            assert_eq!(at(&mine.join("yol/x")), None);
            std::os::unix::fs::symlink(other.join("yok"), mine.join("bos")).unwrap();
            assert_eq!(at(&mine.join("bos")), None);
        }
        assert!(below(&base, "x/refs/a.png").is_ok() && below(&base, "x/session-A/history/0001.png").is_ok());
        for bad in ["x/desk.json", "x/refs/../desk.json", "x/refs/.x", "refs/a.png", "a/b/c", "a/b/c/d", ".program/refs/x", ""] { assert!(below(&base, bad).is_err(), "{bad}") }
        fs::remove_dir_all(base).unwrap();
    }
}
