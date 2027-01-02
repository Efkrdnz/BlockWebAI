//! Desks on disk. Everything is plain files in the user's folder: references, models, history.
use crate::{lang::t, util::{Answer, now, save, say, short}};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}};

const PICTURES: [&str; 6] = ["png", "jpg", "jpeg", "webp", "gif", "svg"];
const MODELS: [&str; 6] = ["glb", "gltf", "obj", "fbx", "stl", "ply"];
pub const STAGES: [&str; 3] = ["shape", "texture", "animation"];
pub const SLOTS: [&str; 3] = ["A", "B", "C"];
pub fn rank(stage: &str) -> usize {
    STAGES.iter().position(|name| *name == stage).unwrap_or(0)
}

pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for letter in name.to_lowercase().chars() {
        match letter {
            // Captain's bite: captains-bite.
            '\'' | '’' => {}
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
    if out.is_empty() { "desk".into() } else { out.into() }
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
/// One of the main parts of what is being made, and the bones it is built from.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Part {
    pub name: String,
    pub bones: Vec<String>,
}
/// Something the user picked on the finished model.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Change {
    pub part: String,
    pub bones: Vec<String>,
    /// For the AI, in English or in the user's own words.
    pub wish: String,
    /// As the user saw it.
    pub label: String,
}
/// What the second look found and what came of it.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Line {
    pub saw: String,
    pub does: String,
}
/// What the model becomes in the game.
#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Made {
    /// item, block, creature, armor. Empty: the AI sees it from the picture and says so in its plan.
    pub kind: String,
    /// plain-1.21.1, plain-1.21.4, plain-1.20.1, geckolib-1.21.1, geckolib-1.20.1, java-1.21.1, java-1.20.1. Empty: from before there was a choice.
    pub way: String,
}
pub const KINDS: [&str; 4] = ["item", "block", "creature", "armor"];
/// The first is the usual one.
pub const WAYS: [&str; 7] = ["plain-1.21.1", "plain-1.21.4", "plain-1.20.1", "geckolib-1.21.1", "geckolib-1.20.1", "java-1.21.1", "java-1.20.1"];
impl Made {
    /// What a window sent, or what of it makes sense.
    pub fn new(kind: &str, way: &str, usual: &str) -> Made {
        let kind = if KINDS.contains(&kind) { kind } else { "" };
        let way = if WAYS.contains(&way) { way } else { usual };
        // Plain Minecraft draws armour from code that a model file cannot replace.
        let mut made = Made { kind: kind.into(), way: if kind == "armor" { way.replace("java", "geckolib") } else { way.into() } };
        made.settle();
        made
    }
    /// Once it is known what it becomes: the renderers of `plain` draw items, and creatures in 1.21.1.
    pub fn settle(&mut self) {
        if self.plain() && !["", "item"].contains(&self.kind.as_str()) && !(self.kind == "creature" && self.version() == "1.21.1") { self.way = format!("geckolib-{}", if self.version() == "1.20.1" { "1.20.1" } else { "1.21.1" }) }
    }
    /// Built as for GeckoLib, but drawn in the game by a renderer that comes along, see plain.rs.
    pub fn plain(&self) -> bool {
        self.way.starts_with("plain")
    }
    pub fn java(&self) -> bool {
        self.way.starts_with("java")
    }
    pub fn version(&self) -> &str {
        self.way.split_once('-').map_or("1.21.1", |(_, version)| version)
    }
    /// Blocks and items of plain Minecraft are still.
    pub fn still(&self) -> bool {
        self.java() && (self.kind == "item" || self.kind == "block")
    }
    fn target(&self, kind: &str) -> String {
        let version = self.version().replace('.', "_");
        match (self.java(), kind) {
            (true, "creature") => format!("vanilla_entity.{version}"),
            (true, _) => format!("java_block.{version}"),
            (false, "creature") => "geckolib4.entity".into(),
            (false, kind) => format!("geckolib4.{kind}"),
        }
    }
    /// For the AI, in the words of bb_project.
    pub fn told(&self) -> String {
        let what = |kind| match kind { "item" => "a weapon, a tool or anything held", "block" => "a block", "creature" => "a creature or anything that lives", _ => "armour" };
        let mut text = if self.kind.is_empty() {
            let known = KINDS.iter().filter(|kind| !self.java() || **kind != "armor");
            format!("Decide from the picture what it is, and say it in desk_plan:\n{}", known.map(|kind| format!("- {kind}, for {}: {}", what(kind), self.target(kind))).collect::<Vec<_>>().join("\n"))
        } else { format!("{} ({}), for bb_project. The user has chosen this.", self.target(&self.kind), what(&self.kind)) };
        if self.java() && self.kind != "creature" {
            text += "\nPlain Minecraft without any other mod. For items and blocks that means: each cube turns around ONE axis only, by 22.5 or 45 degrees, and nothing moves. So plan curves as few, well chosen angles from the start, and let the texture carry what form cannot. Of the desk_script helpers only between fits here, with both ends on such an angle; cover, claw and ring turn freely. In the animation stage set only how it is held or placed (bb_display); an animated texture is possible where something flickers.";
        }
        if self.java() && (self.kind.is_empty() || self.kind == "creature") {
            text += "\nA creature of plain Minecraft is built from Java model classes: whole pixels, box UV, bones that turn freely, clips that the engine writes as Java code.";
        }
        if self.plain() && self.kind == "creature" {
            text += "\nIn the game the creature needs no other mod, its own renderer draws it. Build it exactly as for GeckoLib: every part turns freely, glow and bones that move are all there. By these names the game plays its clips: misc.idle and move.walk loop, attack.strike, misc.hurt and misc.death play once. It faces north and stands on y 0. Give every joint a bone of its own with a plain name (body, chest, neck, head, jaw, left_arm, left_forearm, left_hand, left_leg, left_shin, left_foot, tail, and the same on the right), with the pivot where the joint is: the user can draw movements onto these later.";
        } else if self.plain() {
            text += "\nIn the game the item needs no other mod, its own renderer draws it. Build it exactly as for GeckoLib: every part turns freely, flat cut planes, glow, moving textures and bones that move are all there. One clip that loops plays all the time (misc.idle), and a clip that plays once and is called attack.swing plays at every hit; other clips stay unseen.";
            if self.kind.is_empty() { text += " This is for items, and in 1.21.1 for creatures as well (bb_project then takes geckolib4.entity, a pivot at every joint, clips called misc.idle, move.walk, attack.strike, misc.hurt and misc.death): a block or armour is made for GeckoLib." }
        }
        text
    }
}

/// How far one model is on its way from picture to finished.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Job {
    /// waiting, making, paused, stopped, asking, done, fixing. Empty: from before there were jobs.
    pub state: String,
    /// A name of its own, for the second and third session of an old desk.
    pub name: String,
    /// The user has named it. Else the AI may.
    pub named: bool,
    /// Its place in the line, smallest first.
    pub queued: u64,
    pub began: u64,
    pub ended: u64,
    pub quick: bool,
    pub made: Made,
    pub parts: Vec<Part>,
    /// Names of the parts that stand.
    pub ready: Vec<String>,
    pub busy: String,
    /// The AI's own full description of what it builds.
    pub plan: String,
    /// By step: shape, texture, animation, check.
    pub lines: BTreeMap<String, Vec<Line>>,
    pub rounds: u32,
    pub wish: String,
    /// What the user typed has been read: 1 when a picture was asked for, 2 when it is settled.
    pub read: u8,
    /// The conversation, to go on with it later.
    pub talk: String,
    /// It has been finished once: from now on there are only changes.
    pub finished: bool,
    pub changes: Vec<Change>,
    /// The version the user looks at. None: the newest.
    pub shown: Option<u32>,
    /// Before and after a change, until the user has picked one.
    pub compare: Option<[u32; 2]>,
    pub about: String,
    pub problem: String,
    /// Films of how it is built, oldest first.
    pub reels: Vec<Reel>,
    pub film_problem: String,
}
/// One finished film, in the folder films of its model.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Reel {
    pub file: String,
    pub at: u64,
    /// The version it shows.
    pub n: u32,
    pub seconds: f64,
    pub tall: bool,
    pub bytes: u64,
    /// ai, or plain: worked out by the program from the parts alone.
    pub by: String,
    /// Drawn by the page instead of filmed from Blockbench's window.
    pub own: bool,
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
    pub notes: Vec<Note>,
    #[serde(default)]
    pub log: Vec<LogLine>,
    #[serde(default)]
    pub job: Job,
}
impl Work {
    pub fn new(slot: &str) -> Self {
        Work { slot: slot.into(), ai: "claude".into(), stage: "shape".into(), approved: BTreeMap::new(), notes: vec![], log: vec![], job: Job::default() }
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
        if name.is_empty() { return Err(t("error.deskName")) }
        let id = format!("{}-{}", slug(name), short());
        let folder = home.join("desks").join(&id);
        fs::create_dir_all(folder.join("refs")).map_err(say(t("error.deskCreate")))?;
        let mut desk = Desk { folder, data: DeskData { v: 1, id, name: name.into(), brief: String::new(), target: String::new(), in_order: true, created: now(), changed: 0, refs: vec![], chosen: String::new(), sessions: vec![Work::new("A")] } };
        desk.save()?;
        Ok(desk)
    }
    pub fn open(home: &Path, id: &str) -> Answer<Desk> {
        if !plain_name(id) { return Err(t("error.deskMissing")) }
        let folder = home.join("desks").join(id);
        let text = fs::read_to_string(folder.join("desk.json")).map_err(|_| t("error.deskMissing"))?;
        let mut data: DeskData = serde_json::from_str(&text).map_err(say(t("error.deskRead")))?;
        data.sessions.retain(|work| SLOTS.contains(&work.slot.as_str()));
        fs::create_dir_all(folder.join("refs")).map_err(say(t("error.deskOpen")))?;
        Ok(Desk { folder, data })
    }
    /// Every desk that can be read. One that cannot stays where it is.
    pub fn all(home: &Path) -> Vec<Desk> {
        let names = fs::read_dir(home.join("desks")).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string));
        names.filter_map(|id| {
            // The folder is what counts, also when somebody has copied or renamed it.
            Desk::open(home, &id).map(|mut desk| { desk.data.id = id.clone(); desk }).inspect_err(|problem| if plain_name(&id) { eprintln!("[desk] {id}: {problem}") }).ok()
        }).collect()
    }
    pub fn save(&mut self) -> Answer<()> {
        self.data.changed = now();
        save(&self.folder.join("desk.json"), serde_json::to_string_pretty(&self.data).unwrap()).map_err(say(t("error.deskSave")))
    }
    pub fn refs(&self) -> PathBuf {
        self.folder.join("refs")
    }
    pub fn work(&mut self, slot: &str) -> &mut Work {
        self.data.sessions.iter_mut().find(|work| work.slot == slot).expect("an open session has its work on the desk")
    }
    /// What the AI has drawn itself. There is one at a time.
    pub fn set_design(&mut self, name: &str, png: &[u8]) -> Answer<Reference> {
        self.data.refs.retain(|item| item.kind != "design");
        self.add_reference("design.png", png)?;
        let mine = self.data.refs.last_mut().unwrap();
        (mine.kind, mine.name) = ("design".into(), format!("{name}.png"));
        let mine = mine.clone();
        self.save()?;
        Ok(mine)
    }
    pub fn add_reference(&mut self, name: &str, bytes: &[u8]) -> Answer<Reference> {
        let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
        let (stem, extension) = name.rsplit_once('.').unwrap_or((name, ""));
        let extension = extension.to_lowercase();
        let kind = if PICTURES.contains(&extension.as_str()) { "picture" } else if MODELS.contains(&extension.as_str()) { "model" } else {
            return Err(crate::lang::with("error.fileKind", "name", name));
        };
        let id = short();
        let file = format!("{id}-{}.{extension}", slug(stem));
        fs::write(self.refs().join(&file), bytes).map_err(say(t("error.fileSave")))?;
        let reference = Reference { id, name: name.into(), file, kind: kind.into(), marks: vec![], size: None, sheet: None };
        self.data.refs.push(reference.clone());
        self.save()?;
        Ok(reference)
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
    /// Only versions worth going back to have one.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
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
        fs::create_dir_all(&folder).map_err(say(t("error.historyFolder")))?;
        let entries = fs::read(folder.join("list.json")).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
        Ok(History { folder, entries })
    }
    pub fn add(&mut self, mut entry: Entry, content: &str, picture: Option<Vec<u8>>) -> Answer<Entry> {
        entry.n = self.entries.last().map_or(0, |last| last.n) + 1;
        entry.at = now();
        entry.file = format!("{:04}.bbmodel", entry.n);
        fs::write(self.folder.join(&entry.file), content).map_err(say(t("error.versionSave")))?;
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
        save(&self.folder.join("list.json"), serde_json::to_vec(&self.entries).unwrap()).map_err(say(t("error.historySave")))
    }
    pub fn get(&self, n: u32) -> Answer<(Entry, String)> {
        let entry = self.entries.iter().find(|item| item.n == n && plain_name(&item.file)).ok_or_else(|| t("error.versionGone"))?;
        let content = fs::read_to_string(self.folder.join(&entry.file)).map_err(say(t("error.versionRead")))?;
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
        assert_eq!(slug("Captain's Bite"), "captains-bite");
        assert_eq!(slug("../.."), "desk");
    }
    #[test]
    fn what_it_becomes() {
        assert_eq!(Made::new("armor", "java-1.20.1", "").way, "geckolib-1.20.1");
        assert_eq!(Made::new("tank", "nonsense", "java-1.20.1"), Made { kind: String::new(), way: "java-1.20.1".into() });
        assert!(Made::new("item", "java-1.20.1", "").told().starts_with("java_block.1_20_1") && Made::new("creature", "java-1.21.1", "").told().starts_with("vanilla_entity.1_21_1"));
        assert!(Made::new("", "java-1.21.1", "").told().contains("22.5") && !Made::new("", "java-1.21.1", "").told().contains("armor"));
        assert!(Made::new("block", "geckolib-1.21.1", "").told().starts_with("geckolib4.block"));
        let plain = Made::new("item", "plain-1.21.4", "");
        assert!(plain.told().starts_with("geckolib4.item") && plain.told().contains("freely") && plain.plain() && !plain.java() && !plain.still());
        assert!(Made::new("creature", "plain-1.21.1", "").plain() && Made::new("creature", "plain-1.21.1", "").told().contains("left_forearm"));
        assert!(Made::new("creature", "plain-1.21.4", "").way == "geckolib-1.21.1" && Made::new("block", "plain-1.20.1", "").way == "geckolib-1.20.1");
        assert_eq!(Made::new("", "", "plain-1.21.4").way, "plain-1.21.4");
        assert!(Made::new("item", "java-1.21.1", "").still() && !Made::new("creature", "java-1.21.1", "").still());
    }
    #[test]
    fn only_plain_names_are_files() {
        for bad in ["", "..", ".env", "a/b", "a\\b", "C:x", "a b"] { assert!(!plain_name(bad), "{bad}") }
        assert!(plain_name("0001.bbmodel"));
    }
    #[test]
    fn desk_keeps_references_and_its_job() {
        let home = std::env::temp_dir().join(format!("bwai-{}", short()));
        let mut desk = Desk::create(&home, "Deneme").unwrap();
        assert!(desk.add_reference("x.exe", b"").is_err());
        let reference = desk.add_reference("C:\\resim\\Kılıç.PNG", b"abc").unwrap();
        assert_eq!((reference.name.as_str(), reference.kind.as_str()), ("Kılıç.PNG", "picture"));
        desk.work("A").job.wish = "thinner".into();
        desk.save().unwrap();
        let mut again = Desk::open(&home, &desk.data.id).unwrap();
        assert_eq!((again.data.refs.len(), again.work("A").job.wish.as_str()), (1, "thinner"));
        assert_eq!(fs::read_dir(again.refs()).unwrap().count(), 1);
        assert_eq!(Desk::all(&home).len(), 1);
        assert!(Desk::open(&home, "../desks").is_err());
        fs::remove_dir_all(home).unwrap();
    }
    #[test]
    fn history_drops_the_oldest_but_not_the_approved() {
        let folder = std::env::temp_dir().join(format!("bwai-{}", short()));
        let mut history = History::open(folder.clone()).unwrap();
        let entry = |keep| Entry { n: 0, at: 0, file: String::new(), picture: None, by: "ai".into(), label: String::new(), title: String::new(), stage: "shape".into(), cubes: 1, textures: 0, animations: 0, print: String::new(), handed_in: None, approved: None, keep };
        history.add(entry(true), "ilk", None).unwrap();
        for _ in 0..205 { history.add(entry(false), "x", None).unwrap(); }
        assert_eq!(history.entries.len(), 201);
        assert_eq!(history.get(1).unwrap().1, "ilk");
        assert!(history.get(3).is_err());
        assert_eq!(History::open(folder.clone()).unwrap().entries.len(), 201);
        fs::remove_dir_all(folder).unwrap();
    }
}
