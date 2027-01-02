//! Weapons and tools are made with the weapon kit (`kit/`): the AI writes one short Python file, and the model is built from
//! it. This is the desk's side of it: the files, the kit's commands, and how both come into Blockbench. The Python itself runs
//! in the page, see frame/kit.js.
use crate::{claude::words, craft, session::Session, util::{Answer, from_url, hash}};
use serde_json::{Map, Value, json};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, sync::{Arc, LazyLock, OnceLock, atomic::Ordering::SeqCst}, time::Duration};

static OWN: OnceLock<PathBuf> = OnceLock::new();
/// Where the user may have put a newer kit: the whole folder as it comes, with wk.py in it.
pub fn look_in(home: &Path) { let _ = OWN.set(home.join("kit")); }

/// The renderers for the game lie in `game/` and never go into the page.
struct Kit { files: Map<String, Value>, game: Map<String, Value>, version: String }
static KIT: LazyLock<Kit> = LazyLock::new(|| {
    let files = OWN.get().filter(|folder| folder.join("wk.py").is_file() && folder.join("pages").is_dir()).map(|folder| {
        let (mut open, mut files) = (vec![folder.clone()], Map::new());
        while let Some(at) = open.pop() {
            for path in fs::read_dir(at).into_iter().flatten().flatten().map(|entry| entry.path()) {
                let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                if name.starts_with(['.', '_']) && name != "__init__.py" { continue }
                if path.is_dir() { if !["weapons", "fight"].contains(&name.as_str()) { open.push(path) } continue }
                if [".py", ".md", ".txt", ".java"].iter().any(|end| name.ends_with(end)) && let (Ok(text), Ok(inside)) = (fs::read_to_string(&path), path.strip_prefix(folder)) { files.insert(inside.to_string_lossy().replace('\\', "/"), text.into()); }
            }
        }
        files
    }).unwrap_or_else(|| serde_json::from_slice(crate::web::file("kit.json").expect("built in").1).expect("made by our own build"));
    let (game, files): (Map<String, Value>, Map<String, Value>) = files.into_iter().partition(|(name, _)| name.starts_with("game/"));
    let version = hash(Value::Object(files.clone()).to_string());
    Kit { files, game, version }
});
/// What draws a weapon in one kind of game, such as `neoforge-1.21.1`.
pub fn renderer(game: &str) -> String { KIT.game.get(&format!("game/{game}/AnimatedWeapons.java")).and_then(Value::as_str).unwrap_or("").replace('\r', "") }
pub fn page(name: &str) -> String { KIT.files.get(name).and_then(Value::as_str).unwrap_or("").trim().to_string() }

/// The files inside a model, if it is still just as they made it. Somebody who has worked on it in Blockbench would lose that
/// work if it were built from them again.
pub fn recipe(content: &str) -> Option<BTreeMap<String, String>> {
    let model: Value = serde_json::from_str(content).ok()?;
    let kept: Value = serde_json::from_str(model["weapon_kit"].as_str()?).ok()?;
    (kept["form"] == form(&model)).then(|| serde_json::from_value(kept["files"].clone()).ok()).flatten().filter(|files: &BTreeMap<String, String>| files.contains_key("weapon.py"))
}
/// How it is held and the cuts of the left click, as the kit made them, bones by name. They fit as long as the bones are there,
/// also after somebody has painted or moved pieces by hand.
pub fn stance(model: &Value) -> Option<Value> {
    let kept: Value = serde_json::from_str(model["weapon_kit"].as_str()?).ok()?;
    serde_json::from_str(kept["stance"].as_str()?).ok()
}
/// What a person could change: pieces, bones, paint and movement, not which of them is unfolded or chosen.
fn form(model: &Value) -> String {
    fn plain(value: &Value) -> Value {
        match value {
            Value::Object(map) => map.iter().filter(|(name, _)| !["isOpen", "selected", "saved", "color", "visibility", "locked", "scope", "frame", "playing"].contains(&name.as_str())).map(|(name, value)| (name.clone(), plain(value))).collect(),
            Value::Array(all) => all.iter().map(plain).collect(),
            other => other.clone(),
        }
    }
    let paint: Vec<&Value> = model["textures"].as_array().into_iter().flatten().map(|texture| &texture["source"]).collect();
    // As soon as a movement is played Blockbench notes every bone in it, also those that stand still.
    let mut clips = plain(&model["animations"]);
    for clip in clips.as_array_mut().into_iter().flatten() {
        if let Some(bones) = clip["animators"].as_object_mut() { bones.retain(|_, bone| bone["keyframes"].as_array().is_some_and(|keys| !keys.is_empty())) }
    }
    hash(json!([plain(&model["elements"]), plain(&model["groups"]), plain(&model["outliner"]), clips, model["display"], paint]).to_string())
}

const FILES: [&str; 3] = ["sketch.py", "weapon.py", "attacks.py"];

impl Session {
    /// The weapon's name in the kit, and of its folder there.
    pub fn handle(&self) -> String {
        let name = self.desk.rsplit_once('-').map_or(self.desk.as_str(), |(name, _)| name);
        let name: String = name.chars().map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() { c } else { '_' }).collect();
        let name = name.trim_matches('_').chars().take(40).collect::<String>();
        let name = if name.starts_with(|c: char| c.is_ascii_lowercase()) { name } else { format!("weapon_{name}") };
        if self.slot == "A" { name } else { format!("{name}_{}", self.slot.to_lowercase()) }
    }
    fn place_of(&self, file: &str) -> PathBuf { self.folder.join("weapon").join(file) }
    /// Is this one made from a file? Items are, unless they have to stand on the game's grid, are traced from a 3D file, or were
    /// built or changed by hand.
    pub async fn settle_way(&self) {
        let content = if self.job(|job| job.finished).unwrap_or(false) { self.current().and_then(|n| self.version(n).ok()) } else { self.model() };
        let kept = content.as_deref().map(recipe);
        let filed = !self.on_grid() && !self.has_mesh() && !matches!(kept, Some(None));
        self.filed.store(filed, SeqCst);
        if !filed { return }
        let mut files: BTreeMap<String, String> = FILES.iter().filter_map(|file| Some((file.to_string(), fs::read_to_string(self.place_of(file)).ok()?))).collect();
        // A finished one is changed from the version that the user looks at; an unfinished one goes on from the last draft.
        if let Some(Some(kept)) = kept && (self.job(|job| job.finished).unwrap_or(false) || !files.contains_key("weapon.py")) { files.extend(kept) }
        *self.files.lock().unwrap() = files;
        self.finished_with.lock().unwrap().clear();
    }
    pub fn by_file(&self) -> bool { self.filed.load(SeqCst) }
    fn put_file(&self, name: &str, text: &str) {
        self.files.lock().unwrap().insert(name.into(), text.into());
        self.finished_with.lock().unwrap().clear();
        let path = self.place_of(name);
        if let Some(folder) = path.parent() { let _ = fs::create_dir_all(folder); }
        if let Err(problem) = fs::write(&path, text) { eprintln!("[desk] {problem}") }
    }
    /// One step in Python.
    async fn python(&self, line: &str, model: bool, finish: bool) -> Answer {
        let frame = self.frame().ok_or_else(|| crate::lang::t("error.blockbenchClosed"))?;
        let files = self.files.lock().unwrap().clone();
        let mut ask = json!({ "version": KIT.version, "name": self.handle(), "files": files, "line": line, "model": model, "finish": finish });
        let mut done = frame.ask(json!({ "act": "kit", "args": [ask] }), Duration::from_secs(175)).await?;
        if done["need"] == true {
            ask["kit"] = Value::Object(KIT.files.clone());
            done = frame.ask(json!({ "act": "kit", "args": [ask] }), Duration::from_secs(175)).await?;
        }
        for (name, text) in done["files"].as_object().into_iter().flatten() { if let Some(text) = text.as_str() { self.put_file(name, text) } }
        Ok(done)
    }
    /// What was built takes its place in Blockbench, with the files it was built from inside.
    async fn take_in(&self, content: &str, stance: Option<&str>, label: &str) -> Answer<()> {
        self.load(content).await?;
        let now = self.act("compile", json!([])).await?;
        let model: Value = serde_json::from_str(now["content"].as_str().unwrap_or("")).map_err(|error| error.to_string())?;
        let files = self.files.lock().unwrap().clone();
        self.act("recipe", json!([json!({ "files": files, "form": form(&model), "stance": stance }).to_string()])).await?;
        self.soil("ai", if label.is_empty() { "@step.bb_build" } else { label });
        Ok(())
    }
    fn busy_with(&self, name: &str, label: &str) {
        self.show_tool(if name.is_empty() { Value::Null } else { json!({ "name": name, "label": if label.is_empty() { Value::Null } else { label.into() }, "since": crate::util::now() }) });
    }

    pub async fn file(self: &Arc<Self>, args: &Value) -> Answer {
        let name = args["file"].as_str().unwrap_or("weapon.py");
        if !FILES.contains(&name) { return Err(format!("file is one of {}.", FILES.join(", "))) }
        if !self.by_file() { return Err("This model was not made from a file, or somebody has worked on it in Blockbench since. Change it with the other tools.".into()) }
        let before = self.files.lock().unwrap().get(name).cloned();
        let text = if let Some(text) = args["text"].as_str().filter(|text| !text.trim().is_empty()) { text.to_string() } else if let Some(changes) = args["change"].as_array().filter(|changes| !changes.is_empty()) {
            let mut text = before.ok_or_else(|| format!("There is no {name} yet. Send it whole, as text."))?;
            for (n, change) in changes.iter().enumerate() {
                let (old, new) = (change["old"].as_str().unwrap_or(""), change["new"].as_str().unwrap_or(""));
                match if old.is_empty() { 0 } else { text.matches(old).count() } {
                    1 => text = text.replacen(old, new, 1),
                    found => return Err(format!("Change {}: its old text stands {found} times in {name}, it has to be exactly once. Nothing was changed.", n + 1)),
                }
            }
            text
        } else {
            return before.map(|text| json!({ "content": [words(text)] })).ok_or_else(|| format!("There is no {name} yet."));
        };
        if name == "weapon.py" && self.undesigned() { return Err("There is no picture of this, so it is designed first: three ideas in sketch.py, sketch, then take one.".into()) }
        self.put_file(name, &text);
        let mut content = vec![];
        if name == "weapon.py" {
            let label = args["label"].as_str().unwrap_or("").trim().chars().take(80).collect::<String>();
            self.busy_with("bb_build", &label);
            let built = async {
                let done = self.python("", true, false).await?;
                if done["ok"] != true { return Err(format!("{}\nThe file is kept. Mend it with change; Blockbench still shows the one before.", done["said"].as_str().unwrap_or("").trim())) }
                self.take_in(done["model"].as_str().unwrap_or(""), None, &label).await?;
                Ok(done["said"].as_str().unwrap_or("").trim().to_string())
            }.await;
            self.busy_with("", "");
            content.push(words(built?));
        } else if args["run"].as_str().unwrap_or("").is_empty() { content.push(words("Kept.")) }
        if let Some(run) = args["run"].as_str().filter(|run| !run.trim().is_empty()) { content.extend(self.kit(run).await?["content"].as_array().cloned().unwrap_or_default()) }
        Ok(json!({ "content": content }))
    }
    /// A command of the kit, as its pages write them.
    pub async fn kit(self: &Arc<Self>, run: &str) -> Answer {
        let line = run.trim().trim_start_matches("python3 ").trim_start_matches("python ").trim_start_matches("wk.py ").trim();
        let (command, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
        let (name, rest) = (self.handle(), rest.trim());
        // It knows only one weapon here, whatever the AI calls it.
        let rest = if rest.starts_with("--") || rest.is_empty() { rest } else if command == "take" && !rest.starts_with(&name) { rest } else { rest.split_once(char::is_whitespace).map_or("", |(_, rest)| rest.trim()) };
        let line = format!("{command} {name} {rest}");
        if !self.by_file() { return Err("This model is not made with the kit.".into()) }
        self.busy_with(if command == "sketch" || command == "take" { "desk_design" } else { "bb_look" }, "");
        let result = async {
            let done = self.python(line.trim(), false, false).await?;
            let said = done["said"].as_str().unwrap_or("").trim().to_string();
            if done["ok"] != true { return Err(if said.is_empty() { format!("{command} did not work.") } else { said }) }
            let mut content = vec![];
            if !said.is_empty() { content.push(words(said)) }
            let pictures: Vec<&str> = done["pictures"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let png = pictures.first().and_then(|url| from_url(url));
            if let Some(took) = done["took"].as_str() { return self.took(took, png.ok_or("There is no drawing.")?, content) }
            content.extend(pictures.iter().filter_map(|url| crate::session::shown_url(url)));
            if let Some(ideas) = done["ideas"].as_array() {
                let names: Vec<String> = ideas.iter().filter_map(Value::as_str).map(str::to_string).collect();
                content.push(words(self.judged(&names, &png.unwrap_or_default()).await?));
            }
            if command == "attacks" {
                let page = self.kit_page_once("pages/5-attacks.md");
                if !page.is_empty() { content.push(words(page.trim())) }
            }
            if content.is_empty() { content.push(words("Done.")) }
            Ok(json!({ "content": content }))
        }.await;
        self.busy_with("", "");
        result
    }
    /// What somebody thinks of the ideas who sees them for the first time.
    async fn judged(&self, names: &[String], sheet: &[u8]) -> Answer<String> {
        let (several, quick) = (names.len() > 1, self.job(|job| job.quick)?);
        if several && names.len() < 3 { return Ok("Three ideas at least, that differ in their outline and not only in ornament.".into()) }
        let before = self.sketched.fetch_add(1, SeqCst);
        let said = if quick || before >= if several { 2 } else { 4 } { None } else if several { crate::run::choose(self, sheet, names, "one below the other").await } else { crate::run::better(self, sheet).await };
        let next = if several { "Now only the best one in IDEAS, drawn again and better: take the advice, sharpen the one idea, add the second layer of form, set the colours. Then sketch once more." } else { "Good, or as good as you can make it: take it. Else draw it once more." };
        Ok(format!("{}\n\n{next}", said.unwrap_or_else(|| "Look long. Which one is known at the size of a slot? Which one would a player remember?".into())))
    }
    fn took(&self, name: &str, png: Vec<u8>, mut content: Vec<Value>) -> Answer {
        let path = self.desk(|desk| desk.set_design(name, &png).map(|item| desk.refs().join(&item.file)))??;
        self.save_desk();
        self.changed();
        content.push(words(format!("This drawing is your picture from now on, and the second pair of eyes will lay the model beside it.{}", self.stage_page(false))));
        let _ = path;
        Ok(json!({ "content": content }))
    }
    /// The finished weapon: where it lies in the hand, in the slot and on the ground, and a look at it there.
    pub async fn finish(&self) -> Answer<Vec<Value>> {
        // Handed in again as it was: nothing to do twice.
        let files = hash(json!(*self.files.lock().unwrap()).to_string());
        if *self.finished_with.lock().unwrap() == files { return Ok(vec![]) }
        self.busy_with("bb_export", "");
        let result = async {
            let done = self.python("", false, true).await?;
            let said = done["said"].as_str().unwrap_or("").trim().to_string();
            if done["ok"] != true { return Err(said) }
            self.take_in(done["model"].as_str().unwrap_or(""), done["stance"].as_str(), "@step.bb_display").await?;
            let pictures: Vec<Value> = done["pictures"].as_array().into_iter().flatten().filter_map(|url| crate::session::shown_url(url.as_str()?)).collect();
            *self.in_game.lock().unwrap() = pictures.first().cloned();
            // The first time the numbers of the cuts were added.
            *self.finished_with.lock().unwrap() = hash(json!(*self.files.lock().unwrap()).to_string());
            Ok([words(said)].into_iter().chain(pictures).collect())
        }.await;
        self.busy_with("", "");
        result
    }
    /// What the kit's own check finds, before anybody looks.
    pub async fn checked(&self) -> String {
        let done = self.python(&format!("check {}", self.handle()), false, false).await.unwrap_or_default();
        done["said"].as_str().unwrap_or("").trim().to_string()
    }
}

/// The few tools that are needed here.
pub fn tools(all: &[Value], refs: bool) -> Vec<Value> {
    let mut list: Vec<Value> = all.iter().filter(|tool| ["desk_task", "desk_progress", "desk_submit", "desk_plan"].contains(&tool["name"].as_str().unwrap_or("")) || refs && tool["name"] == "desk_references").cloned().collect();
    for tool in &mut list {
        if tool["name"] == "desk_plan" {
            tool["description"] = "Once, before you build: what it is called and its main parts. The user sees them and points at them later.".into();
            if let Some(schema) = tool.pointer_mut("/inputSchema/properties").and_then(Value::as_object_mut) { schema.remove("request"); schema.remove("kind"); }
            tool["inputSchema"]["required"] = json!(["name", "parts"]);
        }
    }
    list.extend(own());
    list
}
pub fn own() -> Vec<Value> {
    vec![
        json!({
            "name": "desk_file", "title": "Write the weapon's file", "annotations": { "title": "Write the weapon's file", "readOnlyHint": false, "openWorldHint": false },
            "description": "sketch.py, weapon.py or attacks.py. text writes it whole, change replaces pieces that stand in it exactly once, with neither you get it to read. weapon.py is built at once and appears in Blockbench; a mistake comes back with its line. run: a command of desk_kit to do right after.",
            "inputSchema": { "type": "object", "required": ["file"], "additionalProperties": false, "properties": {
                "file": { "type": "string", "enum": FILES },
                "text": { "type": "string" },
                "change": { "type": "array", "items": { "type": "object", "required": ["old", "new"], "additionalProperties": false, "properties": { "old": { "type": "string" }, "new": { "type": "string" } } } },
                "label": { "type": "string", "description": "For the user, in their language, two to five words: Cracks in the hull" },
                "run": { "type": "string", "description": "look NAME --clay" },
            } },
        }),
        json!({
            "name": "desk_kit", "title": "Run the weapon kit", "annotations": { "title": "Run the weapon kit", "readOnlyHint": false, "openWorldHint": false },
            "description": "A command of the kit as the pages write it, without `python wk.py`: new NAME --kind sword (dagger, katana, greatsword, axe, hammer, scythe, staff, spear, ...) | sketch NAME | take NAME idea | look NAME [--clay] [--zoom U0 U1] [--views front,back,side,angle,under] [--tick N] [--nofx] | check NAME | hand NAME | attacks NAME.",
            "inputSchema": { "type": "object", "required": ["run"], "additionalProperties": false, "properties": { "run": { "type": "string" } } },
        }),
    ]
}
/// For the folder of the model: what the AI reads before anything else.
pub fn guide(name: &str) -> String { craft::page("file-base.md").replace("WEAPON", name) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_kit_is_whole_and_its_pages_are_short() {
        for name in ["wk.py", "kit/core.py", "kit/fast.py", "kit/start.txt"] { assert!(KIT.files.contains_key(name), "{name}") }
        // What every weapon reads, in characters; about four of them are a token.
        for (name, most) in [("pages/1-idea.md", 2800), ("pages/2-build.md", 6200), ("pages/3-motion.md", 2400)] { assert!((500..=most).contains(&page(name).chars().count()), "{name}: {}", page(name).chars().count()) }
        assert!(!KIT.files.keys().any(|name| name.starts_with("fight")));
    }
    #[test]
    fn a_recipe_holds_until_somebody_changes_the_model() {
        let mut model = json!({ "elements": [{ "name": "a", "from": [0, 0, 0], "selected": false }], "groups": [], "outliner": [{ "uuid": "g", "isOpen": false }], "animations": [{ "name": "misc.idle", "animators": { "a": { "keyframes": [{ "time": 0 }] } } }], "textures": [{ "source": "x" }] });
        model["weapon_kit"] = json!({ "files": { "weapon.py": "1" }, "form": form(&model) }).to_string().into();
        assert_eq!(recipe(&model.to_string()).unwrap()["weapon.py"], "1");
        model["outliner"][0]["isOpen"] = true.into();
        model["animations"][0]["animators"]["b"] = json!({ "name": "haft", "type": "bone" });
        assert!(recipe(&model.to_string()).is_some());
        model["elements"][0]["from"][0] = 1.into();
        assert!(recipe(&model.to_string()).is_none());
        assert!(recipe("{}").is_none());
    }
}
