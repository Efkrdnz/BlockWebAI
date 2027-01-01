//! Puts dist/ into the program, each file packed once so that nothing has to be packed while it runs.
use flate2::{Compression, write::GzEncoder};
use std::{env, fs, hash::{Hash, Hasher}, io::Write, path::Path};

fn walk(folder: &Path, found: &mut Vec<std::path::PathBuf>) {
    let mut entries: Vec<_> = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().path()).collect();
    entries.sort();
    for path in entries {
        if path.is_dir() { walk(&path, found) } else { found.push(path) }
    }
}

fn main() {
    println!("cargo:rerun-if-changed=dist");
    let root = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("dist");
    assert!(root.join("bb/index.html").exists() && root.join("ui/index.html").exists(), "dist/ is missing. Run: npm ci && npm run build");
    let out = env::var("OUT_DIR").unwrap();
    let mut files = Vec::new();
    walk(&root, &mut files);
    let name_of = |file: &Path| file.strip_prefix(&root).unwrap().to_str().unwrap().replace('\\', "/");
    files.sort_by_key(|file| name_of(file));
    let mut print = std::hash::DefaultHasher::new();
    let mut table = String::from("pub static FILES: &[(&str, bool, &[u8])] = &[\n");
    for (n, file) in files.iter().enumerate() {
        println!("cargo:rerun-if-changed={}", file.display());
        let name = name_of(file);
        let data = fs::read(file).unwrap();
        (&name, &data).hash(&mut print);
        let mut packer = GzEncoder::new(Vec::new(), Compression::best());
        packer.write_all(&data).unwrap();
        let packed = packer.finish().unwrap();
        let smaller = packed.len() + 100 < data.len() && !["tools.json", "kit.json"].contains(&name.as_str());
        fs::write(format!("{out}/{n}"), if smaller { &packed } else { &data }).unwrap();
        table += &format!("({name:?}, {smaller}, include_bytes!(concat!(env!(\"OUT_DIR\"), \"/{n}\"))),\n");
    }
    println!("cargo:rustc-env=BUILD={:x}", print.finish());
    let sources = fs::read_to_string("sources.json").unwrap();
    let about = sources.split("\"blockbench\"").nth(1).and_then(|rest| rest.split("\"about\": \"v").nth(1)).and_then(|rest| rest.split('"').next()).expect("sources.json names Blockbench's version");
    println!("cargo:rerun-if-changed=sources.json\ncargo:rustc-env=BLOCKBENCH={about}");
    fs::write(format!("{out}/files.rs"), table + "];\n").unwrap();
}
