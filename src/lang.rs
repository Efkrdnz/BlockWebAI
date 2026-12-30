//! What a person reads, in the language they chose. All words lie in lang/, one file per language, and the page has them
//! too. The AI is always spoken to in English, and those words stay where they are used.
use serde_json::{Map, Value};
use std::{fmt::Display, sync::{LazyLock, atomic::{AtomicUsize, Ordering::Relaxed}}};

/// The first is what the program starts with, whatever the system speaks.
const LANGUAGES: [(&str, &str); 2] = [("en", include_str!("../lang/en.json")), ("tr", include_str!("../lang/tr.json"))];
static WORDS: LazyLock<Vec<Map<String, Value>>> = LazyLock::new(|| LANGUAGES.iter().map(|(name, text)| serde_json::from_str(text).unwrap_or_else(|error| panic!("lang/{name}.json: {error}"))).collect());
static CHOSEN: AtomicUsize = AtomicUsize::new(0);

pub fn code() -> &'static str {
    LANGUAGES[CHOSEN.load(Relaxed)].0
}
/// False if there is no such language.
pub fn choose(code: &str) -> bool {
    let at = LANGUAGES.iter().position(|(name, _)| *name == code);
    if let Some(at) = at { CHOSEN.store(at, Relaxed) }
    at.is_some()
}
pub fn t(key: &str) -> String {
    WORDS[CHOSEN.load(Relaxed)].get(key).and_then(Value::as_str).unwrap_or(key).into()
}
/// What the AI is to call the language it writes to the user in.
pub fn name() -> &'static str {
    if code() == "tr" { "Turkish" } else { "English" }
}
pub fn with(key: &str, name: &str, value: impl Display) -> String {
    t(key).replace(&format!("{{{name}}}"), &value.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn it_starts_in_english_and_knows_its_languages() {
        assert_eq!((code(), t("error.gone")), ("en", "This model is no longer there.".into()));
        assert_eq!(with("error.aiMissing", "name", "x"), "x was not found on this computer.");
        assert!(!choose("xx"));
        assert_eq!(WORDS.len(), LANGUAGES.len());
    }
}
