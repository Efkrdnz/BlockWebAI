//! How good models are made: short pages for each step, and the helpers that do the mechanical part. All of it lies in one
//! folder, `craft`, so that a newer set takes the place of an older one without touching the program. A copy beside the
//! program's own files, in `<home>/craft`, goes before the one it was built with, page by page.
use std::{fs, path::{Path, PathBuf}, sync::OnceLock};

const PAGES: [(&str, &str); 17] = [
    ("base.md", include_str!("../craft/base.md")),
    ("design.md", include_str!("../craft/design.md")),
    ("plan.md", include_str!("../craft/plan.md")),
    ("shape.md", include_str!("../craft/shape.md")),
    ("texture.md", include_str!("../craft/texture.md")),
    ("grid-shape.md", include_str!("../craft/grid-shape.md")),
    ("grid-texture.md", include_str!("../craft/grid-texture.md")),
    ("file-base.md", include_str!("../craft/file-base.md")),
    ("file-design.md", include_str!("../craft/file-design.md")),
    ("file-build.md", include_str!("../craft/file-build.md")),
    ("file-motion.md", include_str!("../craft/file-motion.md")),
    ("animation.md", include_str!("../craft/animation.md")),
    ("taste.md", include_str!("../craft/taste.md")),
    ("helpers.md", include_str!("../craft/helpers.md")),
    ("painter.md", include_str!("../craft/painter.md")),
    ("helpers.js", include_str!("../craft/helpers.js")),
    ("painter.js", include_str!("../craft/painter.js")),
];
static OWN: OnceLock<PathBuf> = OnceLock::new();

/// Where the user may have put a newer set.
pub fn look_in(home: &Path) { let _ = OWN.set(home.join("craft")); }
pub fn page(name: &str) -> String {
    let own = OWN.get().and_then(|folder| fs::read_to_string(folder.join(name)).ok()).filter(|text| !text.trim().is_empty());
    own.unwrap_or_else(|| PAGES.iter().find(|(page, _)| *page == name).map(|(_, text)| text.to_string()).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    /// What is read at the start of every model is paid for with every model.
    #[test]
    fn a_page_is_a_page() {
        for (name, most) in [("base.md", 1800), ("design.md", 3200), ("plan.md", 2000), ("shape.md", 5200), ("texture.md", 3600), ("animation.md", 2000), ("grid-shape.md", 2000), ("grid-texture.md", 2000), ("taste.md", 2200), ("file-base.md", 2200), ("file-design.md", 2200), ("file-build.md", 1400), ("file-motion.md", 800), ("helpers.md", 2040), ("painter.md", 2040)] {
            let long = page(name).chars().count();
            assert!((200..=most).contains(&long), "{name}: {long}");
        }
    }
}
