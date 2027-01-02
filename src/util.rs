use base64::{Engine, engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}};
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path, time::{SystemTime, UNIX_EPOCH}};

pub type Answer<T = serde_json::Value> = Result<T, String>;

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}
pub fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system has no random numbers");
    bytes
}
/// A key nobody can guess.
pub fn secret() -> String {
    URL_SAFE_NO_PAD.encode(random::<24>())
}
/// A short name for files and pages.
pub fn short() -> String {
    random::<3>().iter().map(|byte| format!("{byte:02x}")).collect()
}
pub fn hash(data: impl AsRef<[u8]>) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(data))
}
/// Of a large file, as sha256sum writes it.
pub fn hash_of(path: &Path) -> io::Result<String> {
    let mut all = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut all)?;
    Ok(all.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}
/// Takes the same time wherever the difference is.
pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |all, (x, y)| all | (x ^ y)) == 0
}
pub fn to_base64(data: &[u8]) -> String {
    STANDARD.encode(data)
}
/// The bytes of a data: address.
pub fn from_url(url: &str) -> Option<Vec<u8>> {
    STANDARD.decode(url.strip_prefix("data:")?.split_once(";base64,")?.1).ok()
}
/// Never leaves half a file behind.
pub fn save(path: &Path, data: impl AsRef<[u8]>) -> io::Result<()> {
    let temporary = path.with_extension(format!("{}.tmp", short()));
    fs::write(&temporary, data)?;
    fs::rename(&temporary, path).inspect_err(|_| drop(fs::remove_file(&temporary)))
}
/// Readable by this user only.
pub fn save_private(path: &Path, data: &str) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let _ = fs::remove_file(path);
        return io::Write::write_all(&mut fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?, data.as_bytes());
    }
    #[cfg(not(unix))]
    fs::write(path, data)
}
pub fn say<E: std::fmt::Display>(what: String) -> impl Fn(E) -> String {
    move |error| format!("{what}: {error}")
}
