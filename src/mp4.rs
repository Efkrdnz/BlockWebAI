//! Puts filmed pictures into an mp4 that every phone plays: one H.264 track, 60 pictures a second, the index in front.
//! The browser has written the pictures themselves, see frame/film/camera.js.
use crate::util::Answer;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use std::{fs::File, io::{BufWriter, Write}, path::Path};

/// What the browser hands over: a length, a head in JSON, and all pictures one after another.
#[derive(Deserialize)]
struct Head {
    width: u16,
    height: u16,
    fps: u32,
    /// How the pictures are to be read, as the encoder says it.
    description: String,
    #[serde(default)]
    colour: [u8; 4],
    sizes: Vec<u32>,
    /// Pictures that stand for themselves.
    keys: Vec<u32>,
}

fn part(name: &[u8; 4], content: &[&[u8]]) -> Vec<u8> {
    let long = 8 + content.iter().map(|piece| piece.len()).sum::<usize>();
    let mut out = Vec::with_capacity(long);
    out.extend((long as u32).to_be_bytes());
    out.extend(name);
    for piece in content { out.extend(*piece) }
    out
}
/// Four bytes each: most of an mp4 is such numbers.
fn numbers(list: &[u32]) -> Vec<u8> {
    list.iter().flat_map(|number| number.to_be_bytes()).collect()
}
/// A table: no flags, how many, then the rows.
fn table(name: &[u8; 4], count: usize, rows: &[u32]) -> Vec<u8> {
    part(name, &[&numbers(&[0, count as u32]), &numbers(rows)])
}
const STRAIGHT: [u32; 9] = [0x1_0000, 0, 0, 0, 0x1_0000, 0, 0, 0, 0x4000_0000];

/// Writes the pieces of one film, in their order, into `path`. Answers with its length in seconds.
pub fn write(pieces: &[Vec<u8>], path: &Path) -> Answer<f64> {
    let broken = || "The film came back incomplete.".to_string();
    let mut film: Vec<(Head, &[u8])> = vec![];
    for piece in pieces {
        let long = u32::from_be_bytes(piece.get(..4).and_then(|four| four.try_into().ok()).ok_or_else(broken)?) as usize;
        let head: Head = serde_json::from_slice(piece.get(4..4 + long).ok_or_else(broken)?).map_err(|_| broken())?;
        let data = &piece[4 + long..];
        if data.len() as u64 != head.sizes.iter().map(|size| u64::from(*size)).sum::<u64>() || head.keys.first() != Some(&0) || head.fps == 0 { return Err(broken()) }
        film.push((head, data));
    }
    let (first, _) = film.first().ok_or_else(broken)?;
    // Written by the same encoder with the same wish. If it answers differently, the pieces do not fit together.
    if film.iter().any(|(head, _)| head.description != first.description || (head.width, head.height, head.fps) != (first.width, first.height, first.fps)) { return Err("The pieces of the film do not fit together.".into()) }
    let how = STANDARD.decode(&first.description).map_err(|_| broken())?;
    let (wide, tall) = (u32::from(first.width), u32::from(first.height));
    let (mut sizes, mut keys) = (vec![], vec![]);
    for (head, _) in &film {
        keys.extend(head.keys.iter().map(|key| key + sizes.len() as u32 + 1));
        sizes.extend(&head.sizes);
    }
    let count = sizes.len() as u32;
    // 1000 parts for each picture: every player counts these without rounding.
    let (scale, step) = (first.fps * 1000, 1000);
    let long = count * step;

    let colour = if first.colour == [0; 4] { vec![] } else { let [a, b, c, full] = first.colour; part(b"colr", &[b"nclx", &[0, a, 0, b, 0, c, if full > 0 { 0x80 } else { 0 }]]) };
    let mut look = vec![0, 0, 0, 0, 0, 0, 0, 1];
    look.extend([0; 16]);
    look.extend(first.width.to_be_bytes());
    look.extend(first.height.to_be_bytes());
    look.extend(numbers(&[0x48_0000, 0x48_0000, 0]));
    look.extend(1u16.to_be_bytes());
    look.extend([0; 32]);
    look.extend([0, 24, 0xff, 0xff]);
    let entry = part(b"avc1", &[&look, &part(b"avcC", &[&how]), &colour]);
    // One run of pictures per piece. Which piece holds how many is told only where the number changes.
    let mut runs: Vec<u32> = vec![];
    for (n, (head, _)) in film.iter().enumerate() { runs.extend([n as u32 + 1, head.sizes.len() as u32, 1]) }
    let index = |at: u32| -> Vec<u8> {
        let mut places = vec![];
        let mut now = at;
        for (_, data) in &film { places.push(now); now += data.len() as u32 }
        let tables = part(b"stbl", &[
            &part(b"stsd", &[&numbers(&[0, 1]), &entry]), &table(b"stts", 1, &[count, step]), &table(b"stss", keys.len(), &keys),
            &table(b"stsc", film.len(), &runs), &part(b"stsz", &[&numbers(&[0, 0, count]), &numbers(&sizes)]), &table(b"stco", places.len(), &places),
        ]);
        let here = part(b"dinf", &[&part(b"dref", &[&numbers(&[0, 1]), &part(b"url ", &[&numbers(&[1])])])]);
        let media = part(b"minf", &[&part(b"vmhd", &[&numbers(&[1, 0, 0])]), &here, &tables]);
        let kind = part(b"hdlr", &[&numbers(&[0, 0]), b"vide", &numbers(&[0, 0, 0]), b"Timelapse\0"]);
        let mdia = part(b"mdia", &[&part(b"mdhd", &[&numbers(&[0, 0, 0, scale, long, 0x55c4_0000])]), &kind, &media]);
        let mut track = numbers(&[3, 0, 0, 1, 0, long, 0, 0, 0, 0]);
        track.extend(numbers(&STRAIGHT));
        track.extend(numbers(&[wide << 16, tall << 16]));
        let mut whole = numbers(&[0, 0, 0, scale, long, 0x1_0000, 0x100_0000, 0, 0]);
        whole.extend(numbers(&STRAIGHT));
        whole.extend(numbers(&[0, 0, 0, 0, 0, 0, 2]));
        part(b"moov", &[&part(b"mvhd", &[&whole]), &part(b"trak", &[&part(b"tkhd", &[&track]), &mdia])])
    };
    let kind = part(b"ftyp", &[b"isom", &numbers(&[0x200]), b"isomiso2avc1mp41"]);
    let all: u64 = film.iter().map(|(_, data)| data.len() as u64).sum();
    let start = kind.len() + index(0).len() + 8;
    if all + start as u64 > u64::from(u32::MAX) { return Err("The film is too large.".into()) }
    let mut out = BufWriter::new(File::create(path).map_err(|error| error.to_string())?);
    let mut put = |data: &[u8]| out.write_all(data).map_err(|error| error.to_string());
    put(&kind)?;
    put(&index(start as u32))?;
    put(&numbers(&[all as u32 + 8]))?;
    put(b"mdat")?;
    for (_, data) in &film { put(data)? }
    out.flush().map_err(|error| error.to_string())?;
    Ok(f64::from(count) / f64::from(first.fps))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn piece(sizes: &[u32], description: &str) -> Vec<u8> {
        let head = serde_json::json!({ "width": 1920, "height": 1080, "fps": 60, "description": description, "colour": [1, 1, 1, 0], "sizes": sizes, "keys": [0] }).to_string();
        let mut out = (head.len() as u32).to_be_bytes().to_vec();
        out.extend(head.as_bytes());
        for (n, size) in sizes.iter().enumerate() { out.extend(vec![n as u8 + 1; *size as usize]) }
        out
    }
    #[test]
    fn pieces_become_one_film() {
        let path = std::env::temp_dir().join(format!("bwai-{}.mp4", crate::util::short()));
        assert_eq!(write(&[piece(&[5, 3], "AWQAKg=="), piece(&[4], "AWQAKg==")], &path).unwrap(), 0.05);
        let film = std::fs::read(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        // Every part is as long as it says, and the index points at the first picture of each piece.
        let (mut at, mut names) = (0, vec![]);
        while at < film.len() { names.push(String::from_utf8_lossy(&film[at + 4..at + 8]).into_owned()); at += u32::from_be_bytes(film[at..at + 4].try_into().unwrap()) as usize; }
        assert_eq!((at, names), (film.len(), vec!["ftyp".to_string(), "moov".into(), "mdat".into()]));
        let find = |name: &[u8]| film.windows(4).position(|four| four == name).unwrap() + 4;
        let number = |at: usize| u32::from_be_bytes(film[at..at + 4].try_into().unwrap()) as usize;
        let places = find(b"stco") + 8;
        assert_eq!((film[number(places)], film[number(places + 4)], number(places + 4) - number(places)), (1, 1, 8));
        let keys = find(b"stss") + 4;
        assert_eq!((number(keys), number(keys + 4), number(keys + 8)), (2, 1, 3));
    }
    #[test]
    fn what_does_not_fit_is_refused() {
        let path = std::env::temp_dir().join("bwai-never.mp4");
        assert!(write(&[], &path).is_err() && write(&[vec![0, 0]], &path).is_err());
        assert!(write(&[piece(&[5], "AWQAKg=="), piece(&[4], "AU0AKg==")], &path).is_err());
        let mut short = piece(&[5], "AWQAKg==");
        short.pop();
        assert!(write(&[short], &path).is_err());
    }
}
