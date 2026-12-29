//! Desks on disk. Everything is plain files in the user's folder: references, models, history.
use crate::util::{Answer, from_url, now, save, say, short};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}};

const PICTURES: [&str; 6] = ["png", "jpg", "jpeg", "webp", "gif", "svg"];
const MODELS: [&str; 6] = ["glb", "gltf", "obj", "fbx", "stl", "ply"];
pub const STAGES: [&str; 3] = ["shape", "texture", "animation"];
pub const SLOTS: [&str; 3] = ["A", "B", "C"];
pub fn rank(stage: &str) -> usize {
    STAGES.iter().position(|name| *name == stage).unwrap_or(0)
}

fn slug(name: &str) -> String {
    let mut out = String::new();
    for letter in name.to_lowercase().chars() {
        match letter {
            'ı' | 'î' => out.push('i'),
            'ş' => out.push('s'),
            'ğ' => out.push('g'),
            'ü' | 'û' => out.push('u'),
            'ö' => out.push('o'),
            'ç' => out.push('c'),
            'â' => out.push('a'),
            '\u{307}' => {}
            c if c.is_ascii_alphanumeric() || c == '_' => out.push(c),
            _ if !out.ends_with('-') => out.push('-'),
            _ => {}
        }
        if out.len() >= 40 { break }
    }
    let out = out.trim_matches('-');
    if out.is_empty() { "masa".into() } else { out.into() }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Mark {
    pub n: u32,
    #[serde(rename = "box")]
    pub area: [f64; 4],
    #[serde(default)]
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eye: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crop: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Reference {
    pub id: String,
    pub name: String,
    pub file: String,
    pub kind: String,
    #[serde(default)]
    pub marks: Vec<Mark>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Note {
    pub at: u64,
    pub text: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct LogLine {
    pub at: u64,
    pub kind: String,
    pub text: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Waiting {
    pub stage: String,
    pub summary: String,
    pub at: u64,
    pub n: Option<u32>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    pub slot: String,
    #[serde(default)]
    pub ai: String,
    pub stage: String,
    #[serde(default)]
    pub approved: BTreeMap<String, u64>,
    #[serde(default)]
    pub waiting: Option<Waiting>,
    #[serde(default)]
    pub notes: Vec<Note>,
    #[serde(default)]
    pub log: Vec<LogLine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_back: Option<String>,
}
impl Work {
    pub fn new(slot: &str) -> Self {
        Work { slot: slot.into(), ai: "claude".into(), stage: "shape".into(), approved: BTreeMap::new(), waiting: None, notes: vec![], log: vec![], sent_back: None }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskData {
    pub v: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub brief: String,
    #[serde(default)]
    pub target: String,
    #[serde(default = "yes")]
    pub in_order: bool,
    pub created: u64,
    #[serde(default)]
    pub changed: u64,
    #[serde(default)]
    pub refs: Vec<Reference>,
    #[serde(default)]
    pub chosen: String,
    pub sessions: Vec<Work>,
}
fn yes() -> bool {
    true
}

pub struct Desk {
    pub folder: PathBuf,
    pub data: DeskData,
}

/// A name from the page is one file name, never a way to somewhere else.
pub fn plain_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

impl Desk {
    pub fn create(home: &Path, name: &str) -> Answer<Desk> {
        let name = name.trim();
        if name.is_empty() { return Err("Masanın bir adı olmalı.".into()) }
        let id = format!("{}-{}", slug(name), short());
        let folder = home.join("masalar").join(&id);
        fs::create_dir_all(folder.join("refs")).map_err(say("Masa kurulamadı"))?;
        let mut desk = Desk { folder, data: DeskData { v: 1, id, name: name.into(), brief: String::new(), target: String::new(), in_order: true, created: now(), changed: 0, refs: vec![], chosen: String::new(), sessions: vec![Work::new("A"), Work::new("B")] } };
        desk.save()?;
        Ok(desk)
    }
    pub fn open(home: &Path, id: &str) -> Answer<Desk> {
        if !plain_name(id) { return Err("Böyle bir masa yok.".into()) }
        let folder = home.join("masalar").join(id);
        let text = fs::read_to_string(folder.join("desk.json")).map_err(|_| "Böyle bir masa yok.".to_string())?;
        let mut data: DeskData = serde_json::from_str(&text).map_err(say("Masanın dosyası okunamadı"))?;
        data.sessions.retain(|work| SLOTS.contains(&work.slot.as_str()));
        fs::create_dir_all(folder.join("refs")).map_err(say("Masa açılamadı"))?;
        Ok(Desk { folder, data })
    }
    pub fn list(home: &Path) -> Vec<Value> {
        let mut desks: Vec<Value> = fs::read_dir(home.join("masalar")).into_iter().flatten().flatten().filter_map(|entry| {
            let data: DeskData = serde_json::from_str(&fs::read_to_string(entry.path().join("desk.json")).ok()?).ok()?;
            Some(serde_json::json!({ "id": entry.file_name().to_str()?, "name": data.name, "created": data.created, "changed": data.changed.max(data.created), "refs": data.refs.len(), "chosen": data.chosen }))
        }).collect();
        desks.sort_by_key(|desk| std::cmp::Reverse(desk["changed"].as_u64()));
        desks
    }
    pub fn save(&mut self) -> Answer<()> {
        self.data.changed = now();
        save(&self.folder.join("desk.json"), serde_json::to_string_pretty(&self.data).unwrap()).map_err(say("Masa kaydedilemedi"))
    }
    pub fn refs(&self) -> PathBuf {
        self.folder.join("refs")
    }
    pub fn work(&mut self, slot: &str) -> &mut Work {
        self.data.sessions.iter_mut().find(|work| work.slot == slot).expect("an open session has its work on the desk")
    }
    pub fn add_reference(&mut self, name: &str, bytes: &[u8]) -> Answer<Reference> {
        let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
        let (stem, extension) = name.rsplit_once('.').unwrap_or((name, ""));
        let extension = extension.to_lowercase();
        let kind = if PICTURES.contains(&extension.as_str()) { "picture" } else if MODELS.contains(&extension.as_str()) { "model" } else {
            return Err(format!("{name}: bu dosya türünü masaya koyamıyorum. Resim (png, jpg, webp, gif, svg) ya da 3D dosya (glb, gltf, obj, fbx, stl, ply) olmalı."));
        };
        let id = short();
        let file = format!("{id}-{}.{extension}", slug(stem));
        fs::write(self.refs().join(&file), bytes).map_err(say("Dosya kaydedilemedi"))?;
        let reference = Reference { id, name: name.into(), file, kind: kind.into(), marks: vec![], size: None, sheet: None };
        self.data.refs.push(reference.clone());
        self.save()?;
        Ok(reference)
    }
    /// Marks come with the pictures the page drew of them, because only the page can read every picture format.
    pub fn set_marks(&mut self, id: &str, input: &Map<String, Value>) -> Answer<()> {
        let folder = self.refs();
        let reference = self.data.refs.iter_mut().find(|item| item.id == id).ok_or("Bu referans masada değil.")?;
        let mut marks: Vec<Mark> = serde_json::from_value(input.get("marks").cloned().unwrap_or_default()).map_err(say("İşaretler okunamadı"))?;
        marks.truncate(40);
        for mark in &mut marks {
            for (word, picture) in [("crop", &mut mark.crop), ("view", &mut mark.view)] {
                let Some(data) = picture else { continue };
                let file = format!("{id}.{word}{}.png", mark.n);
                match from_url(data) {
                    Some(bytes) => fs::write(folder.join(&file), bytes).map_err(say("İşaret kaydedilemedi"))?,
                    None if *data == file => {}
                    None => return Err("İşaretin resmi okunamadı.".into()),
                }
                *data = file;
            }
        }
        reference.marks = marks;
        reference.size = input.get("size").and_then(|size| serde_json::from_value(size.clone()).ok());
        reference.sheet = match input.get("sheet").and_then(Value::as_str).and_then(from_url) {
            Some(bytes) => {
                let file = format!("{id}.isaretli.png");
                fs::write(folder.join(&file), bytes).map_err(say("İşaretli resim kaydedilemedi"))?;
                Some(file)
            }
            None => None,
        };
        self.save()
    }
    pub fn remove_reference(&mut self, id: &str) -> Answer<()> {
        let at = self.data.refs.iter().position(|item| item.id == id).ok_or("Bu referans masada değil.")?;
        let gone = self.data.refs.remove(at);
        let pictures = gone.marks.into_iter().flat_map(|mark| [mark.crop, mark.view]).flatten();
        for file in pictures.chain(gone.sheet).chain([gone.file]).filter(|file| plain_name(file)) {
            let _ = fs::remove_file(self.refs().join(file));
        }
        self.save()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub n: u32,
    pub at: u64,
    pub file: String,
    #[serde(default)]
    pub picture: Option<String>,
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub label: String,
    pub stage: String,
    #[serde(default)]
    pub cubes: u32,
    #[serde(default)]
    pub textures: u32,
    #[serde(default)]
    pub animations: u32,
    #[serde(default)]
    pub print: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handed_in: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved: Option<String>,
    #[serde(default)]
    pub keep: bool,
}

/// Earlier states of one model.
pub struct History {
    folder: PathBuf,
    pub entries: Vec<Entry>,
}
impl History {
    pub fn open(folder: PathBuf) -> Answer<History> {
        fs::create_dir_all(&folder).map_err(say("Geçmiş klasörü açılamadı"))?;
        let entries = fs::read(folder.join("liste.json")).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
        Ok(History { folder, entries })
    }
    pub fn add(&mut self, mut entry: Entry, content: &str, picture: Option<Vec<u8>>) -> Answer<Entry> {
        entry.n = self.entries.last().map_or(0, |last| last.n) + 1;
        entry.at = now();
        entry.file = format!("{:04}.bbmodel", entry.n);
        fs::write(self.folder.join(&entry.file), content).map_err(say("Sürüm kaydedilemedi"))?;
        if let Some(bytes) = picture {
            let name = format!("{:04}.png", entry.n);
            entry.picture = fs::write(self.folder.join(&name), bytes).ok().map(|_| name);
        }
        self.entries.push(entry.clone());
        // Approved states stay, of the others the newest 200.
        let mut spare = self.entries.iter().filter(|item| !item.keep).count().saturating_sub(200);
        let folder = &self.folder;
        self.entries.retain(|old| {
            if spare == 0 || old.keep { return true }
            spare -= 1;
            for file in [Some(&old.file), old.picture.as_ref()].into_iter().flatten().filter(|file| plain_name(file)) {
                let _ = fs::remove_file(folder.join(file));
            }
            false
        });
        self.save()?;
        Ok(entry)
    }
    pub fn save(&self) -> Answer<()> {
        save(&self.folder.join("liste.json"), serde_json::to_vec(&self.entries).unwrap()).map_err(say("Geçmiş kaydedilemedi"))
    }
    pub fn get(&self, n: u32) -> Answer<(Entry, String)> {
        let entry = self.entries.iter().find(|item| item.n == n && plain_name(&item.file)).ok_or("Bu sürüm artık yok.")?;
        let content = fs::read_to_string(self.folder.join(&entry.file)).map_err(say("Sürüm okunamadı"))?;
        Ok((entry.clone(), content))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_become_folders() {
        assert_eq!(slug("Mor Kılıç!"), "mor-kilic");
        assert_eq!(slug("ŞİMŞEK  ğüöç"), "simsek-guoc");
        assert_eq!(slug("../.."), "masa");
    }
    #[test]
    fn only_plain_names_are_files() {
        for bad in ["", "..", ".env", "a/b", "a\\b", "C:x", "a b"] { assert!(!plain_name(bad), "{bad}") }
        assert!(plain_name("0001.bbmodel"));
    }
    #[test]
    fn desk_keeps_references_and_marks() {
        let home = std::env::temp_dir().join(format!("bwai-{}", short()));
        let mut desk = Desk::create(&home, "Deneme").unwrap();
        assert!(desk.add_reference("x.exe", b"").is_err());
        let reference = desk.add_reference("C:\\resim\\Kılıç.PNG", b"abc").unwrap();
        assert_eq!((reference.name.as_str(), reference.kind.as_str()), ("Kılıç.PNG", "picture"));
        let input = serde_json::json!({ "marks": [{ "n": 1, "box": [0.1, 0.1, 0.2, 0.2], "note": "kabza", "crop": "data:image/png;base64,YWJj" }], "size": [10, 20] });
        desk.set_marks(&reference.id, input.as_object().unwrap()).unwrap();
        let sly = serde_json::json!({ "marks": [{ "n": 1, "box": [0, 0, 1, 1], "crop": "../../desk.json" }] });
        assert!(desk.set_marks(&reference.id, sly.as_object().unwrap()).is_err());
        let mut again = Desk::open(&home, &desk.data.id).unwrap();
        assert_eq!(again.data.refs[0].marks[0].note, "kabza");
        again.remove_reference(&reference.id).unwrap();
        assert_eq!(fs::read_dir(again.refs()).unwrap().count(), 0);
        assert!(Desk::open(&home, "../masalar").is_err());
        fs::remove_dir_all(home).unwrap();
    }
    #[test]
    fn history_drops_the_oldest_but_not_the_approved() {
        let folder = std::env::temp_dir().join(format!("bwai-{}", short()));
        let mut history = History::open(folder.clone()).unwrap();
        let entry = |keep| Entry { n: 0, at: 0, file: String::new(), picture: None, by: "ai".into(), label: String::new(), stage: "shape".into(), cubes: 1, textures: 0, animations: 0, print: String::new(), handed_in: None, approved: None, keep };
        history.add(entry(true), "ilk", None).unwrap();
        for _ in 0..205 { history.add(entry(false), "x", None).unwrap(); }
        assert_eq!(history.entries.len(), 201);
        assert_eq!(history.get(1).unwrap().1, "ilk");
        assert!(history.get(3).is_err());
        assert_eq!(History::open(folder.clone()).unwrap().entries.len(), 201);
        fs::remove_dir_all(folder).unwrap();
    }
}
