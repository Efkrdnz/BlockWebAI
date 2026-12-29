//! Who may come in. This computer's own windows get in with a key the program opens them with, others with a code that is
//! shown here. What a device then carries is a cookie; on disk there is only its hash.
use crate::util::{hash, now, random, same, save_private, secret, short};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::PathBuf, sync::Mutex};

const CODE_LIVES: u64 = 3 * 60_000;
const KEY_LIVES: u64 = 2 * 60_000;
const TRIES: u8 = 5;

#[derive(Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    print: String,
    pub local: bool,
    /// May type into the terminal, which can run commands on this computer.
    #[serde(rename = "type", default)]
    pub types: bool,
    #[serde(default)]
    pub seen: u64,
}
struct Code {
    code: String,
    until: u64,
    tries: u8,
}
#[derive(Default)]
struct Inside {
    all: Vec<Device>,
    keys: Vec<(String, u64)>,
    code: Option<Code>,
}
pub struct Devices {
    file: PathBuf,
    inside: Mutex<Inside>,
}
impl Devices {
    pub fn open(file: PathBuf) -> Devices {
        let all = fs::read(&file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
        Devices { file, inside: Mutex::new(Inside { all, ..Default::default() }) }
    }
    fn save(&self, inside: &Inside) {
        if let Err(error) = save_private(&self.file, &serde_json::to_string(&inside.all).unwrap()) { eprintln!("[devices] {error}") }
    }
    /// Good for one window on this computer, soon.
    pub fn key(&self) -> String {
        let key = secret();
        let mut inside = self.inside.lock().unwrap();
        inside.keys.retain(|(_, until)| *until > now());
        inside.keys.push((key.clone(), now() + KEY_LIVES));
        key
    }
    pub fn enter(&self, key: &str) -> Option<String> {
        let mut inside = self.inside.lock().unwrap();
        let at = inside.keys.iter().position(|(known, until)| same(known, key) && *until > now())?;
        inside.keys.remove(at);
        // One entry per browser profile and start would pile up: the newest eight are enough for one computer.
        while inside.all.iter().filter(|device| device.local).count() >= 8 {
            let oldest = inside.all.iter().filter(|device| device.local).min_by_key(|device| device.seen)?.id.clone();
            inside.all.retain(|device| device.id != oldest);
        }
        Some(self.add(&mut inside, "Bu bilgisayar".into(), true))
    }
    pub fn code(&self) -> (String, u64) {
        let code = format!("{:06}", u32::from_le_bytes(random()) % 1_000_000);
        let until = now() + CODE_LIVES;
        self.inside.lock().unwrap().code = Some(Code { code: code.clone(), until, tries: 0 });
        (code, until)
    }
    pub fn no_code(&self) {
        self.inside.lock().unwrap().code = None;
    }
    pub fn pair(&self, code: &str, name: &str) -> Result<String, &'static str> {
        let mut inside = self.inside.lock().unwrap();
        let open = inside.code.as_mut().filter(|open| open.until > now()).ok_or("Kodun süresi dolmuş. Bilgisayarda “Yeni kod”a bas.")?;
        if !same(&open.code, code) {
            open.tries += 1;
            if open.tries >= TRIES {
                inside.code = None;
                return Err("Beş kez yanlış girildi. Bilgisayarda “Yeni kod”a bas.");
            }
            return Err("Kod yanlış. Bilgisayardaki altı rakamı gir.");
        }
        // One code, one device.
        inside.code = None;
        let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
        let name = name.trim();
        Ok(self.add(&mut inside, if name.is_empty() { "Adsız cihaz".into() } else { name.into() }, false))
    }
    fn add(&self, inside: &mut Inside, name: String, local: bool) -> String {
        let cookie = secret();
        inside.all.push(Device { id: short(), name, print: hash(&cookie), local, types: local, seen: now() });
        self.save(inside);
        cookie
    }
    /// The device behind a cookie. A cookie of this computer is worth nothing from elsewhere.
    pub fn known(&self, cookie: &str, from_here: bool) -> Option<Device> {
        let print = hash(cookie);
        let mut inside = self.inside.lock().unwrap();
        let device = inside.all.iter_mut().find(|device| same(&device.print, &print) && (from_here || !device.local))?;
        let stale = device.seen + 60_000 < now();
        device.seen = now();
        let device = device.clone();
        if stale { self.save(&inside) }
        Some(device)
    }
    pub fn get(&self, id: &str) -> Option<Device> {
        self.inside.lock().unwrap().all.iter().find(|device| device.id == id).cloned()
    }
    pub fn others(&self) -> Vec<Value> {
        self.inside.lock().unwrap().all.iter().filter(|device| !device.local).map(|device| json!({ "id": device.id, "name": device.name, "seen": device.seen, "type": device.types, "local": false })).collect()
    }
    pub fn allow(&self, id: &str, types: bool) {
        let mut inside = self.inside.lock().unwrap();
        for device in inside.all.iter_mut().filter(|device| device.id == id && !device.local) { device.types = types }
        self.save(&inside);
    }
    pub fn forget(&self, id: &str) {
        let mut inside = self.inside.lock().unwrap();
        inside.all.retain(|device| device.local || device.id != id);
        self.save(&inside);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fresh() -> Devices {
        Devices::open(std::env::temp_dir().join(format!("bwai-{}.json", short())))
    }
    #[test]
    fn a_key_opens_once_and_only_here() {
        let devices = fresh();
        let key = devices.key();
        assert!(devices.enter("x").is_none());
        let cookie = devices.enter(&key).unwrap();
        assert!(devices.enter(&key).is_none());
        assert!(devices.known(&cookie, true).unwrap().types);
        assert!(devices.known(&cookie, false).is_none());
        assert!(!fs::read_to_string(&devices.file).unwrap().contains(&cookie));
        // After a restart the window that is still open gets in again.
        assert!(Devices::open(devices.file.clone()).known(&cookie, true).is_some());
        fs::remove_file(&devices.file).unwrap();
    }
    #[test]
    fn a_code_lets_one_device_in_and_dies_after_five_wrong_tries() {
        let devices = fresh();
        assert!(devices.pair("000000", "x").is_err());
        let (code, _) = devices.code();
        let cookie = devices.pair(&code, " Telefon\n").unwrap();
        assert!(devices.pair(&code, "y").is_err());
        let device = devices.known(&cookie, false).unwrap();
        assert_eq!((device.name.as_str(), device.local, device.types), ("Telefon", false, false));
        devices.forget(&device.id);
        assert!(devices.known(&cookie, false).is_none());
        let (code, _) = devices.code();
        let wrong = if code == "111111" { "222222" } else { "111111" };
        for _ in 0..5 { assert!(devices.pair(wrong, "x").is_err()) }
        assert!(devices.pair(&code, "x").is_err());
        fs::remove_file(&devices.file).unwrap();
    }
}
