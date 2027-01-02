//! A finished item for the game without any other mod. The game's own item models turn a cube around one axis only
//! and stand still, so the item brings its drawing along: AnimatedWeapons.java, one file for the whole mod, reads
//! weapon.json and texture.png. Here both are made from the .bbmodel, and everything is put into the mod.
use crate::{kit, lang::{t, with}, script, util::{Answer, from_url, hash, save, say}};
use image::{ImageFormat, RgbaImage};
use serde_json::{Map, Value, json};
use std::{collections::HashMap, fs, io::Cursor, path::{Path, PathBuf}};

/// The games there is a renderer for. The files beside it are the same for all of them.
const GAMES: [(&str, &str, &str); 3] = [("1.21.1", "neoforge", "NeoForge"), ("1.21.4", "neoforge", "NeoForge"), ("1.20.1", "forge", "Forge")];
/// What differs between an item and a creature: the folder, the file with its form and movement, and the code that draws it.
struct Sort { folder: &'static str, data: &'static str, code: &'static str, mob: bool }
const ITEM: Sort = Sort { folder: "animated_weapons", data: "weapon.json", code: "AnimatedWeapons.java", mob: false };
const MOB: Sort = Sort { folder: "animated_mobs", data: "mob.json", code: "AnimatedMobs.java", mob: true };
/// The renderer knows the package it lies in.
fn renderer(sort: &Sort, loader: &str, minecraft: &str, package: &str) -> String {
    let text = kit::renderer(&format!("{loader}-{minecraft}"), sort.code);
    format!("package {package};\n{}", text.split_once('\n').map_or("", |(_, rest)| rest))
}

type Point = [f64; 3];
/// Three rows of four: a turn and a shift.
type Matrix = [[f64; 4]; 3];
fn times(m: &Matrix, p: Point) -> Point {
    [0, 1, 2].map(|i| m[i][0] * p[0] + m[i][1] * p[1] + m[i][2] * p[2] + m[i][3])
}
/// A turn around a point, about x first, then y, then z, as Blockbench does it.
fn about(pivot: Point, degrees: Point) -> Matrix {
    let [(sx, cx), (sy, cy), (sz, cz)] = degrees.map(|angle| angle.to_radians().sin_cos());
    let mut m = [[cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, 0.0], [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, 0.0], [-sy, cy * sx, cy * cx, 0.0]];
    let moved = times(&m, pivot);
    for i in 0..3 { m[i][3] = pivot[i] - moved[i] }
    m
}
fn point(value: &Value, usual: f64) -> Point {
    [0, 1, 2].map(|i| value[i].as_f64().unwrap_or(usual))
}
/// As short as it can be written: thousands of these make the file.
fn num(value: f64, places: i32) -> Value {
    let ten = 10f64.powi(places);
    let value = (value * ten).round() / ten;
    if value.fract() == 0.0 { json!(value as i64) } else { json!(value) }
}
fn nums(values: &[f64], places: i32) -> Value {
    values.iter().map(|value| num(*value, places)).collect()
}

// ---- the paint

const MASKS: [&str; 4] = ["_glowmask", "_emissive", "_eyes", "_e"];
fn bare(texture: &Value) -> &str {
    let name = texture["name"].as_str().unwrap_or("");
    name.rsplit_once('.').map_or(name, |(stem, _)| stem)
}
fn masks(texture: &Value, skin: Option<&str>) -> bool {
    MASKS.iter().filter_map(|end| bare(texture).strip_suffix(end)).any(|stem| skin.is_none_or(|skin| skin == stem))
}
/// One picture of a moving texture, or one on the way from a frame to the next.
#[derive(Clone, Copy)]
struct Shot { frame: usize, next: usize, part: f32 }
struct Paint {
    wide: u32,
    tall: u32,
    /// Pixels to one step of the UV.
    fine: [f64; 2],
    /// What the world lights, and what glows by itself. All frames below each other.
    body: RgbaImage,
    light: RgbaImage,
    shots: Vec<Shot>,
    /// The shot of every tick.
    timeline: Vec<usize>,
}
impl Paint {
    fn read(model: &Value) -> Answer<Paint> {
        let textures = model["textures"].as_array().map(Vec::as_slice).unwrap_or_default();
        let skin = textures.iter().find(|texture| !masks(texture, None) && texture["render_mode"] != "emissive").ok_or_else(|| t("plain.noPaint"))?;
        let picture = |texture: &Value| Some(image::load_from_memory(&from_url(texture["source"].as_str()?)?).ok()?.into_rgba8());
        let mut body = picture(skin).ok_or_else(|| t("plain.noPaint"))?;
        let mask = textures.iter().find(|texture| masks(texture, Some(bare(skin)))).or_else(|| textures.iter().find(|texture| texture["render_mode"] == "emissive")).and_then(picture);
        let [across, down] = ["width", "height"].map(|side| model["resolution"][side].as_f64().filter(|size| *size > 0.0).unwrap_or(16.0));
        let (wide, high) = body.dimensions();
        let frames = (((f64::from(high) * across) / (f64::from(wide) * down) - 0.05).ceil() as u32).max(1);
        let tall = high / frames;
        let mut light = RgbaImage::new(wide, high);
        for (x, y, pixel) in body.enumerate_pixels_mut() {
            // Invisible paint: nothing to keep.
            if pixel[3] < 3 { pixel.0 = [0; 4] }
            let Some(mask) = &mask else { continue };
            let glow = mask.get_pixel((x * mask.width() / wide).min(mask.width() - 1), (y * mask.height() / high).min(mask.height() - 1))[3];
            if glow == 0 || pixel[3] == 0 { continue }
            light.put_pixel(x, y, image::Rgba([pixel[0], pixel[1], pixel[2], pixel[3].min(glow)]));
            // See-through light is drawn only once, as light.
            if pixel[3] < 255 { pixel.0 = [0; 4] }
        }
        let (shots, timeline) = Paint::times(skin, frames as usize);
        Ok(Paint { wide, tall, fine: [f64::from(wide) / across, f64::from(tall) / down], body, light, shots, timeline })
    }
    fn times(skin: &Value, frames: usize) -> (Vec<Shot>, Vec<usize>) {
        let order: Vec<usize> = match skin["frame_order_type"].as_str().unwrap_or("loop") {
            "custom" => skin["frame_order"].as_str().unwrap_or("").split_whitespace().filter_map(|n| n.parse::<usize>().ok()).map(|n| n % frames).collect(),
            "backwards" => (0..frames).rev().collect(),
            "back_and_forth" => (0..frames).chain((1..frames.max(2) - 1).rev()).collect(),
            _ => (0..frames).collect(),
        };
        let order = if order.is_empty() { (0..frames).collect() } else { order };
        let ticks = skin["frame_time"].as_f64().unwrap_or(1.0).round().clamp(1.0, 1200.0) as usize;
        let still = |frame| Shot { frame, next: frame, part: 0.0 };
        if skin["frame_interpolate"] != true || frames == 1 || ticks == 1 { return ((0..frames).map(still).collect(), order.iter().flat_map(|frame| vec![*frame; ticks]).collect()) }
        // The renderer knows no blending. Pictures on the way stand in for it, as many as the sheet can take.
        let steps = ticks.min((32 / order.len()).clamp(1, 6));
        let shots = order.iter().enumerate().flat_map(|(at, frame)| (0..steps).map(move |step| (at, *frame, step))).map(|(at, frame, step)| Shot { frame, next: order[(at + 1) % order.len()], part: step as f32 / steps as f32 }).collect();
        (shots, (0..order.len() * ticks).map(|tick| tick * steps / ticks).collect())
    }
    /// A piece of every shot. What lies beside the texture is empty.
    fn piece(&self, from: &RgbaImage, [x0, y0, x1, y1]: [i64; 4]) -> Vec<Vec<u8>> {
        let at = |frame: usize, x: i64, y: i64| if x < 0 || y < 0 || x >= i64::from(self.wide) || y >= i64::from(self.tall) { [0; 4] } else { from.get_pixel(x as u32, y as u32 + frame as u32 * self.tall).0 };
        self.shots.iter().map(|shot| {
            (y0..y1).flat_map(|y| (x0..x1).map(move |x| (x, y))).flat_map(|(x, y)| {
                let (here, there) = (at(shot.frame, x, y), at(shot.next, x, y));
                // As the game blends: the outline is that of the frame it comes from.
                if shot.part == 0.0 || here[3] == 0 || there[3] == 0 { return here }
                let mix = |i: usize| (f32::from(here[i]) + (f32::from(there[i]) - f32::from(here[i])) * shot.part).round() as u8;
                [mix(0), mix(1), mix(2), here[3]]
            }).collect()
        }).collect()
    }
}

/// Every painted piece once. One that moves gets a place for each different picture, so what never changes costs nothing.
#[derive(Default)]
struct Sheet {
    pictures: Vec<(u32, u32, Vec<u8>)>,
    places: HashMap<(u32, u32, Vec<u8>), usize>,
    sprites: Vec<Vec<Option<usize>>>,
    known: HashMap<Vec<Option<usize>>, i64>,
}
impl Sheet {
    /// The number of the sprite, or -1 when it is empty all the time.
    fn add(&mut self, wide: u32, tall: u32, mut shots: Vec<Vec<u8>>) -> i64 {
        if shots.iter().all(|shot| *shot == shots[0]) { shots.truncate(1) }
        let sprite: Vec<Option<usize>> = shots.into_iter().map(|shot| {
            if shot.chunks(4).all(|pixel| pixel[3] == 0) { return None }
            let key = (wide, tall, shot);
            if let Some(known) = self.places.get(&key) { return Some(*known) }
            self.pictures.push(key.clone());
            self.places.insert(key, self.pictures.len() - 1);
            Some(self.pictures.len() - 1)
        }).collect();
        if sprite.iter().all(Option::is_none) { return -1 }
        let next = self.sprites.len() as i64;
        *self.known.entry(sprite.clone()).or_insert_with(|| { self.sprites.push(sprite); next })
    }
    /// Rows of equal height, on the smallest sheet they fit on.
    fn pack(&self) -> Answer<(RgbaImage, Value)> {
        let mut order: Vec<usize> = (0..self.pictures.len()).collect();
        order.sort_by_key(|n| std::cmp::Reverse((self.pictures[*n].1, self.pictures[*n].0)));
        let lay = |wide: u32| {
            let (mut x, mut y, mut row, mut at) = (0, 0, 0, vec![(0, 0); order.len()]);
            for n in &order {
                let (w, h, _) = self.pictures[*n];
                if x + w > wide { (x, y, row) = (0, y + row, 0) }
                at[*n] = (x, y);
                (row, x) = (row.max(h), x + w);
            }
            (y + row, at)
        };
        let widest = self.pictures.iter().map(|(w, ..)| *w).max().ok_or_else(|| t("plain.noPaint"))?;
        let area: f64 = self.pictures.iter().map(|(w, h, _)| f64::from(*w) * f64::from(*h)).sum();
        let mut best: Option<(u32, u32)> = None;
        for wide in (widest.max(64)..=4096).step_by(32) {
            if best.is_some() && f64::from(wide) > 3.0 * area.sqrt() { break }
            let tall = lay(wide).0;
            if tall <= 8192 && best.is_none_or(|(w, h)| u64::from(wide) * u64::from(tall) < u64::from(w) * u64::from(h)) { best = Some((wide, tall)) }
        }
        let (wide, tall) = best.ok_or_else(|| t("plain.tooLarge"))?;
        let (_, at) = lay(wide);
        let mut image = RgbaImage::new(wide, tall);
        for ((w, h, data), (x, y)) in self.pictures.iter().zip(&at) {
            let piece = RgbaImage::from_raw(*w, *h, data.clone()).expect("a piece has all its pixels");
            image::imageops::replace(&mut image, &piece, i64::from(*x), i64::from(*y));
        }
        let sprites = self.sprites.iter().map(|sprite| sprite.iter().flat_map(|one| one.map_or([-1, -1], |n| [i64::from(at[n].0), i64::from(at[n].1)])).collect::<Value>()).collect();
        Ok((image, sprites))
    }
}

// ---- the form

/// Each side: its name, the axis it looks along, which way, and its corners as the renderer wants them.
const SIDES: [(&str, usize, f64, [[usize; 3]; 4]); 6] = [
    ("north", 2, -1.0, [[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]]), ("east", 0, 1.0, [[1, 1, 0], [1, 1, 1], [1, 0, 1], [1, 0, 0]]),
    ("south", 2, 1.0, [[1, 1, 1], [0, 1, 1], [0, 0, 1], [1, 0, 1]]), ("west", 0, -1.0, [[0, 1, 1], [0, 1, 0], [0, 0, 0], [0, 0, 1]]),
    ("up", 1, 1.0, [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]]), ("down", 1, -1.0, [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]),
];
struct Face { axis: usize, corners: [Point; 4], uv: [[f64; 2]; 4], normal: Point, body: i64, light: i64, flat: bool }
impl Face {
    /// Painted alike in the same place: a plane with a front and a back, which the renderer shows from both sides anyway.
    fn same(&self, other: &Face) -> bool {
        let near = |a: &[f64], b: &[f64]| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-3);
        (self.body, self.light) == (other.body, other.light) && (0..4).all(|a| (0..4).any(|b| near(&self.corners[a], &other.corners[b]) && near(&self.uv[a], &other.uv[b])))
    }
}
/// The faces of one cube, 26 numbers each: four corners, the direction, four places on the sprite, the sprite in the light
/// of the world and the one that glows, and from where it is seen.
fn cube(cube: &Value, paint: &Paint, sheet: &mut Sheet, misty: &mut bool, out: &mut Vec<Value>) {
    let turn = about(point(&cube["origin"], 0.0), point(&cube["rotation"], 0.0));
    let more = cube["inflate"].as_f64().unwrap_or(0.0);
    let ends = [point(&cube["from"], 0.0).map(|value| value - more), point(&cube["to"], 0.0).map(|value| value + more)];
    let thin = |axis: usize| (ends[1][axis] - ends[0][axis]).abs() < 1e-4;
    // Only a closed cube without holes hides its own inside.
    let mut solid = !(0..3).any(thin);
    let mut faces = vec![];
    for (side, axis, way, corners) in SIDES {
        let face = &cube["faces"][side];
        if !face["texture"].is_u64() && !face["texture"].is_string() { solid = false; continue }
        // The edge of a flat plane has no area.
        if (0..3).any(|other| other != axis && thin(other)) { continue }
        let [a, b, c, d] = [0, 1, 2, 3].map(|i| face["uv"][i].as_f64().unwrap_or(0.0) * paint.fine[i % 2]);
        let whole = [(a.min(c) + 1e-4).floor(), (b.min(d) + 1e-4).floor(), (a.max(c) - 1e-4).ceil(), (b.max(d) - 1e-4).ceil()].map(|value| value as i64);
        let (wide, tall) = (whole[2] - whole[0], whole[3] - whole[1]);
        if wide <= 0 || tall <= 0 || wide > 4096 || tall > 8192 { solid = false; continue }
        let body = paint.piece(&paint.body, whole);
        let alphas = || body.iter().flat_map(|shot| shot.chunks(4)).map(|pixel| pixel[3]);
        solid &= alphas().all(|alpha| alpha == 255);
        let mist = alphas().any(|alpha| alpha > 25 && alpha < 230);
        let body = sheet.add(wide as u32, tall as u32, body);
        let light = sheet.add(wide as u32, tall as u32, paint.piece(&paint.light, whole));
        if body < 0 && light < 0 { continue }
        *misty |= mist;
        // Blockbench lays the paint of top and bottom the other way round than that of the sides.
        let mut uv = if axis == 1 { [[a, d], [c, d], [c, b], [a, b]] } else { [[c, b], [a, b], [a, d], [c, d]] };
        uv.rotate_left((face["rotation"].as_f64().unwrap_or(0.0) / 90.0).rem_euclid(4.0) as usize);
        let uv = uv.map(|[u, v]| [u - whole[0] as f64, v - whole[1] as f64]);
        let normal = [0, 1, 2].map(|i| turn[i][axis] * way);
        faces.push(Face { axis, corners: corners.map(|corner| times(&turn, [0, 1, 2].map(|i| ends[corner[i]][i]))), uv, normal, body, light, flat: thin(axis) });
    }
    for (n, face) in faces.iter().enumerate() {
        // 0: may be left out when it looks away, 1: always there, 2 and 3: the sides of a plane with two pictures. 4 more: a plane.
        let mut seen = i64::from(!solid);
        if face.flat {
            seen = 1;
            if let Some(other) = (0..faces.len()).find(|other| *other != n && faces[*other].axis == face.axis && faces[*other].flat) {
                if !face.same(&faces[other]) { seen = if n < other { 2 } else { 3 } } else if other < n { continue }
            }
            seen += 4;
        }
        out.extend(face.corners.iter().flatten().map(|value| num(*value, 4)));
        out.extend(face.normal.iter().map(|value| num(*value, 5)));
        out.extend(face.uv.iter().flatten().map(|value| num(*value, 3)));
        out.extend([face.body, face.light, seen].map(Value::from));
    }
}

// ---- the movement

struct Key { at: f64, way: String, pre: [Value; 3], post: [Value; 3], left: [Point; 2], right: [Point; 2] }
/// One channel of one bone, by time, with the axes as Blockbench 5 writes them.
struct Keys { keys: Vec<Key>, signs: Point, usual: f64, loops: bool }
impl Keys {
    fn read(all: &[Value], channel: &str, old: bool, loops: bool) -> Keys {
        // Before format 5 these axes were saved the other way round.
        let signs = match channel { "rotation" if old => [-1.0, -1.0, 1.0], "position" if old => [-1.0, 1.0, 1.0], _ => [1.0; 3] };
        let mut keys: Vec<Key> = all.iter().filter(|key| key["channel"] == channel && key["data_points"][0].is_object()).map(|key| {
            let values = |point: &Value| ["x", "y", "z"].map(|axis| point[axis].clone());
            let post = if key["data_points"][1].is_object() { &key["data_points"][1] } else { &key["data_points"][0] };
            let handle = |side: &str| [point(&key[format!("bezier_{side}_time")], 0.0), { let value = point(&key[format!("bezier_{side}_value")], 0.0); [0, 1, 2].map(|i| value[i] * signs[i]) }];
            Key { at: key["time"].as_f64().unwrap_or(0.0), way: key["interpolation"].as_str().unwrap_or("linear").into(), pre: values(&key["data_points"][0]), post: values(post), left: handle("left"), right: handle("right") }
        }).collect();
        keys.sort_by(|a, b| a.at.total_cmp(&b.at));
        Keys { keys, signs, usual: f64::from(channel == "scale"), loops }
    }
    fn value(&self, value: &Value, axis: usize, second: f64, sums: &mut Sums) -> f64 {
        let text = match value { Value::Number(n) => return n.as_f64().unwrap_or(self.usual) * self.signs[axis], Value::String(text) => text.trim(), _ => "" };
        if text.is_empty() { return self.usual }
        text.parse().unwrap_or_else(|_| sums.at(text, second)) * self.signs[axis]
    }
    fn values(&self, values: &[Value; 3], second: f64, sums: &mut Sums) -> Point {
        [0, 1, 2].map(|axis| self.value(&values[axis], axis, second, sums))
    }
    /// The way Blockbench works it out between its keys.
    fn at(&self, second: f64, sums: &mut Sums) -> Point {
        const NEAR: f64 = 1.0 / 1200.0;
        let (keys, last) = (&self.keys, self.keys.len() - 1);
        let Some(next) = keys.iter().position(|key| key.at >= second - NEAR) else { return self.values(&keys[last].post, second, sums) };
        let after = &keys[next];
        if next == 0 || after.at - second < NEAR { return self.values(&after.pre, second, sums) }
        let before = &keys[next - 1];
        let (from, to) = (self.values(&before.post, second, sums), self.values(&after.pre, second, sums));
        if before.way == "step" { return from }
        let (gap, part) = (after.at - before.at, (second - before.at) / (after.at - before.at));
        if before.way == "catmullrom" || after.way == "catmullrom" {
            let round = self.loops && keys.len() > 2;
            let earlier = if next > 1 { Some(next - 2) } else { round.then(|| last - 1) }.map_or(from, |n| self.values(&keys[n].post, second, sums));
            let later = if next < last { Some(next + 1) } else { round.then_some(1) }.map_or(to, |n| self.values(&keys[n].pre, second, sums));
            let (cut, goes) = (self.values(&before.pre, second, sums), self.values(&after.post, second, sums));
            return [0, 1, 2].map(|i| curve(if cut[i] == from[i] { earlier[i] } else { from[i] }, from[i], to[i], if goes[i] == to[i] { later[i] } else { to[i] }, part));
        }
        if before.way == "bezier" || after.way == "bezier" {
            return [0, 1, 2].map(|i| {
                let (out, into) = (if before.way == "bezier" { [before.right[0][i], before.right[1][i]] } else { [0.0; 2] }, if after.way == "bezier" { [after.left[0][i], after.left[1][i]] } else { [0.0; 2] });
                let stamps = [0.0, out[0].clamp(0.0, gap), gap + into[0].clamp(-gap, 0.0), gap];
                let (mut low, mut high) = (0.0, 1.0);
                for _ in 0..24 { let half = (low + high) / 2.0; if bezier(stamps, half) < part * gap { low = half } else { high = half } }
                bezier([from[i], from[i] + out[1], to[i] + into[1], to[i]], low)
            });
        }
        [0, 1, 2].map(|i| from[i] + (to[i] - from[i]) * part)
    }
    /// The same movement in the renderer's words: straight and curved ways between keys. Whatever it has no word for is measured.
    fn track(&self, length: f64, sums: &mut Sums) -> Value {
        let keys = &self.keys;
        let (first, last) = (&keys[0], &keys[keys.len() - 1]);
        let plain = |key: &Key| ["linear", "catmullrom"].contains(&key.way.as_str()) && key.pre == key.post && key.pre.iter().all(|value| value.is_number() || value.as_str().is_none_or(|text| text.trim().is_empty() || text.trim().parse::<f64>().is_ok()));
        let round = self.loops && keys.len() > 2 && [&keys[0], &keys[1], &keys[keys.len() - 2], last].iter().any(|key| key.way == "catmullrom");
        let mut list: Vec<(f64, Point, bool)> = vec![];
        if keys.iter().all(plain) && (!round || first.at < 1e-3 && last.at > length - 1e-3) {
            let mut value = |n: usize| self.values(&keys[n].pre, 0.0, sums);
            // A loop flows through its end: the curve there looks at the keys on the other side.
            if round { list.push((first.at - 1.0, value(keys.len() - 2), false)) }
            for n in 0..keys.len() { list.push((keys[n].at, value(n), n > 0 && (keys[n].way == "catmullrom" || keys[n - 1].way == "catmullrom"))) }
            if round { list.push((last.at + 1.0, value(1), false)) }
        } else {
            let jumps = |n: usize| keys[n].pre != keys[n].post || n > 0 && keys[n - 1].way == "step";
            for (n, key) in keys.iter().enumerate() {
                // So close together the renderer changes at once.
                if jumps(n) && key.at > 0.001 { list.push((key.at - 0.001, self.at(key.at - 0.001, sums), false)) }
                let value = if jumps(n) { self.values(&key.post, key.at, sums) } else { self.at(key.at, sums) };
                list.push((key.at, value, false));
            }
            for n in 0..=(length * 40.0).round() as usize {
                let second = n as f64 / 40.0;
                if !keys.iter().any(|key| (key.at - second).abs() < 0.004) { list.push((second, self.at(second, sums), false)) }
            }
            list.sort_by(|a, b| a.0.total_cmp(&b.0));
        }
        let values: Vec<f64> = list.iter().flat_map(|(_, value, _)| *value).collect();
        json!({ "times": nums(&list.iter().map(|(at, ..)| *at).collect::<Vec<_>>(), 4), "values": nums(&values, 4), "curved": list.iter().map(|(.., curved)| u8::from(*curved)).collect::<Vec<_>>() })
    }
}
fn curve(p0: f64, p1: f64, p2: f64, p3: f64, t: f64) -> f64 {
    0.5 * (2.0 * p1 + (p2 - p0) * t + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t * t + (3.0 * p1 - p0 - 3.0 * p2 + p3) * t * t * t)
}
fn bezier(p: [f64; 4], s: f64) -> f64 {
    let r = 1.0 - s;
    r * r * r * p[0] + 3.0 * r * r * s * p[1] + 3.0 * r * s * s * p[2] + s * s * s * p[3]
}
/// Keys that are formulas, as "math.sin(query.anim_time * 90) * 3". Each is worked out once, for a thousand moments of the clip.
struct Sums { length: f64, known: HashMap<String, Vec<f64>> }
impl Sums {
    const STEPS: usize = 2000;
    fn at(&mut self, text: &str, second: f64) -> f64 {
        let length = self.length;
        let all = self.known.entry(text.into()).or_insert_with(|| {
            let code = text.to_lowercase();
            // It is nearly JavaScript. What is not plain arithmetic counts as nothing, as in Blockbench.
            if !code.chars().all(|c| c.is_ascii_alphanumeric() || "_.,+-*/%()<>=!&|?: ".contains(c)) { return vec![] }
            let code = format!("const r = Math.PI / 180, math = {{ pi: Math.PI, sin: (d) => Math.sin(d * r), cos: (d) => Math.cos(d * r), asin: (v) => Math.asin(v) / r, acos: (v) => Math.acos(v) / r, atan: (v) => Math.atan(v) / r, atan2: (a, b) => Math.atan2(a, b) / r, abs: Math.abs, ceil: Math.ceil, floor: Math.floor, round: Math.round, trunc: Math.trunc, sqrt: Math.sqrt, exp: Math.exp, ln: Math.log, pow: Math.pow, min: Math.min, max: Math.max, mod: (a, b) => a % b, clamp: (v, a, b) => Math.min(Math.max(v, a), b), lerp: (a, b, t) => a + (b - a) * t, random: (a = 0, b = 1) => (a + b) / 2 }};
                const all = []; for (let n = 0; n <= {steps}; n++) {{ const t = (n / {steps}) * {length}, query = {{ anim_time: t, life_time: t }}, q = query, value = Number({code}); all.push(Number.isFinite(value) ? value : 0); }} return all;", steps = Sums::STEPS);
            script::run("", &code).ok().and_then(|(value, _)| serde_json::from_value(value?).ok()).unwrap_or_default()
        });
        if all.is_empty() { return 0.0 }
        let place = (second / length).clamp(0.0, 1.0) * Sums::STEPS as f64;
        let (low, part) = (place.floor() as usize, place.fract());
        all[low] + (all[(low + 1).min(Sums::STEPS)] - all[low]) * part
    }
}

// ---- all of it

pub struct Weapon { pub data: Map<String, Value>, pub texture: Vec<u8>, pub notes: Vec<String> }

/// What the renderer reads, from the .bbmodel. Both count the same way, so nothing has to be mirrored.
pub fn convert(model: &Value, mob: bool) -> Answer<Weapon> {
    let paint = Paint::read(model)?;
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let by = |all: &Value| list(all).into_iter().filter_map(|one| Some((one["uuid"].as_str()?.to_string(), one))).collect::<HashMap<_, _>>();
    let (groups, elements) = (by(&model["groups"]), by(&model["elements"]));
    let (mut sheet, mut misty, mut notes) = (Sheet::default(), false, vec![]);
    // Bones by uuid and by name, parents before their children.
    let (mut bones, mut numbers) = (vec![], HashMap::new());
    let mut loose = vec![];
    let mut open: Vec<(Value, i64)> = list(&model["outliner"]).into_iter().rev().map(|node| (node, -1)).collect();
    while let Some((node, parent)) = open.pop() {
        if node.is_string() { loose.push(node); continue }
        let id = node["uuid"].as_str().unwrap_or("");
        // Up to format 4 the outliner holds the bone itself.
        let bone = groups.get(id).unwrap_or(&node);
        if bone["export"] == false { continue }
        let number = bones.len() as i64;
        for name in [id, bone["name"].as_str().unwrap_or("")] { numbers.entry(name.to_string()).or_insert(number); }
        let (mut inside, mut below) = (vec![], vec![]);
        for child in list(&node["children"]) { if child.is_string() { inside.push(child) } else { below.push((child, number)) } }
        open.extend(below.into_iter().rev());
        bones.push((bone["name"].as_str().unwrap_or("bone").to_string(), parent, point(&bone["origin"], 0.0), point(&bone["rotation"], 0.0), inside));
    }
    if !loose.is_empty() { bones.push(("loose".into(), -1, [0.0; 3], [0.0; 3], loose)) }
    let mut written = vec![];
    for (name, parent, pivot, rotation, inside) in bones {
        let mut quads = vec![];
        for element in inside.iter().filter_map(|id| elements.get(id.as_str()?)).filter(|element| element["export"] != false) {
            match element["type"].as_str().unwrap_or("cube") {
                "cube" => cube(element, &paint, &mut sheet, &mut misty, &mut quads),
                "mesh" => return Err(with("plain.mesh", "name", element["name"].as_str().unwrap_or("mesh"))),
                _ => {}
            }
        }
        written.push(json!({ "name": name, "parent": parent, "pivot": nums(&pivot, 4), "rotation": nums(&rotation, 4), "quads": quads }));
    }
    let (image, sprites) = sheet.pack()?;
    let mut texture = Cursor::new(vec![]);
    image.write_to(&mut texture, ImageFormat::Png).map_err(|error| error.to_string())?;

    let old = model["meta"]["format_version"].as_str().and_then(|version| version.split('.').next()?.parse::<u32>().ok()).unwrap_or(4) < 5;
    let clips = list(&model["animations"]);
    let (named, loops) = (|clip: &Value| clip["name"].as_str().unwrap_or("").to_lowercase(), |clip: &Value| clip["loop"] == "loop");
    let hits = |left: bool| clips.iter().position(|clip| !loops(clip) && named(clip).starts_with("attack") && named(clip).ends_with("_left") == left);
    let idle = clips.iter().position(|clip| loops(clip) && named(clip).contains("idle")).or_else(|| clips.iter().position(loops));
    let plays = [("idle", idle), ("swing", hits(false)), ("swing_left", hits(true))];
    let mut animations = Map::new();
    for (what, at) in plays { if let Some(at) = at { animations.insert(what.into(), clip(&clips[at], what == "idle", old, &numbers)); } }
    if mob {
        let (played, all) = movements(&clips, old, &numbers);
        if !played.contains(&true) { notes.push("It has no movement yet: it stands still.".into()) }
        let silent: Vec<&str> = clips.iter().zip(&played).filter(|(_, played)| !**played).filter_map(|(clip, _)| clip["name"].as_str()).collect();
        if !silent.is_empty() { notes.push(format!("Not played by itself: {}", silent.join(", "))) }
        // The first one that is called so and hangs on the body: an ornament on it may have the word in its name too.
        let head = written.iter().position(|bone| bone["name"].as_str().is_some_and(|name| name.to_lowercase().split(['_', ' ']).any(|word| word == "head"))).map_or(-1, |at| at as i64);
        let most = |axis: usize| written.iter().flat_map(|bone| bone["quads"].as_array().into_iter().flatten().enumerate()).filter(|(at, _)| at % 26 < 12 && at % 26 % 3 == axis).filter_map(|(_, value)| value.as_f64()).fold(4.0, |most: f64, value| most.max(value.abs()));
        let (wide, tall) = (most(0), most(1));
        let Value::Object(data) = json!({ "format": 1, "translucent": misty, "texture": [image.width(), image.height()], "timeline": paint.timeline, "head": head, "shadow": num((wide / 16.0 * 0.7).min(2.0), 2), "size": [num((wide / 8.0 * 0.8).max(0.3), 1), num((tall / 16.0 * 0.95).max(0.3), 1)], "sprites": sprites, "bones": written, "animations": all }) else { unreachable!() };
        return Ok(Weapon { data, texture: texture.into_inner(), notes });
    }
    let silent: Vec<String> = clips.iter().enumerate().filter(|(n, _)| !plays.iter().any(|(_, at)| *at == Some(*n))).map(|(_, clip)| clip["name"].as_str().unwrap_or("").to_string()).collect();
    if !silent.is_empty() { notes.push(format!("Not played by itself: {}", silent.join(", "))) }

    let mut display = Map::new();
    for (place, held) in model["display"].as_object().into_iter().flatten().filter(|(_, held)| held.is_object()) {
        let size = point(&held["scale"], 1.0);
        let size = [0, 1, 2].map(|i| if held["mirror"][i] == true { -size[i] } else { size[i] });
        display.insert(place.clone(), json!({ "rotation": nums(&point(&held["rotation"], 0.0), 4), "translation": nums(&point(&held["translation"], 0.0), 4), "scale": nums(&size, 4) }));
    }
    let Value::Object(mut data) = json!({ "format": 1, "translucent": misty, "texture": [image.width(), image.height()], "timeline": paint.timeline, "display": display, "sprites": sprites, "bones": written, "animations": animations }) else { unreachable!() };
    if let Some(held) = kit::stance(model).and_then(|held| numbered(held, &numbers)) { data.insert("stance".into(), held); }
    Ok(Weapon { data, texture: texture.into_inner(), notes })
}
/// The clips of a creature by what it does when the game plays them. The studio names them so, and others mostly do as well.
fn movements(clips: &[Value], old: bool, bones: &HashMap<String, i64>) -> (Vec<bool>, Value) {
    let (mut played, mut all) = (vec![false; clips.len()], Map::new());
    for (what, words, loops) in [("idle", &["idle", "stand"][..], true), ("walk", &["walk", "move", "run"], true), ("attack", &["attack", "strike", "slam", "bite"], false), ("hurt", &["hurt", "damage"], false), ("death", &["death", "die"], false)] {
        let named = |clip: &Value, last: bool| { let name = clip["name"].as_str().unwrap_or("").to_lowercase(); let name = if last { name.rsplit('.').next().unwrap_or("") } else { &name }; words.iter().any(|word| name.contains(word)) && !["_start", "_stop", "_end"].iter().any(|end| name.ends_with(end)) };
        let mut found: Vec<usize> = vec![];
        for last in [true, false] { if found.is_empty() { found = (0..clips.len()).filter(|n| !played[*n] && (clips[*n]["loop"] == "loop") == loops && named(&clips[*n], last)).collect() } }
        // Only blows take turns.
        if what != "attack" { found.truncate(1) }
        for n in &found { played[*n] = true }
        if !found.is_empty() { all.insert(what.into(), found.iter().map(|n| {
            let mut one = clip(&clips[*n], loops, old, bones);
            if loops { one["loop"] = 1.into() }
            for fact in ["hit", "stride"] { if let Some(value) = clips[*n]["blockwebai"][fact].as_f64().filter(|value| *value > 0.0) { one[fact] = num(value, 3) } }
            one
        }).collect()); }
    }
    (played, Value::Object(all))
}
/// The hold and the cuts name their bones; the game knows numbers. Nothing at all if one of the bones is gone.
fn numbered(mut held: Value, numbers: &HashMap<String, i64>) -> Option<Value> {
    fn set(bone: &mut Value, numbers: &HashMap<String, i64>) -> Option<()> {
        if let Some(name) = bone.as_str() { *bone = (*numbers.get(name)?).into() }
        Some(())
    }
    for thing in ["blade", "sheath"] { set(held.get_mut(thing)?, numbers)? }
    for kind in ["eyes", "body"] {
        for clip in held.get_mut(kind)?.as_object_mut()?.values_mut() {
            for bone in clip["still"].as_array_mut()? { set(bone, numbers)? }
            for what in ["tracks", "frames"] { for one in clip[what].as_array_mut()? { set(&mut one["bone"], numbers)? } }
        }
    }
    Some(held)
}
fn clip(clip: &Value, loops: bool, old: bool, bones: &HashMap<String, i64>) -> Value {
    let animators = || clip["animators"].as_object().into_iter().flatten().filter(|(_, one)| one["type"] != "effect");
    let latest = animators().flat_map(|(_, one)| one["keyframes"].as_array().into_iter().flatten()).filter_map(|key| key["time"].as_f64()).fold(0.0, f64::max);
    // The renderer divides by it.
    let length = clip["length"].as_f64().filter(|length| *length > 0.0).unwrap_or(latest).max(0.05);
    let mut sums = Sums { length, known: HashMap::new() };
    let mut tracks = vec![];
    for (id, one) in animators() {
        let Some(bone) = bones.get(id).or_else(|| bones.get(one["name"].as_str()?)) else { continue };
        for (number, channel) in ["rotation", "position", "scale"].iter().enumerate() {
            let keys = Keys::read(one["keyframes"].as_array().map(Vec::as_slice).unwrap_or_default(), channel, old, loops);
            if keys.keys.is_empty() { continue }
            let mut track = json!({ "bone": bone, "channel": number });
            if let (Value::Object(track), Value::Object(way)) = (&mut track, keys.track(length, &mut sums)) { track.extend(way) }
            tracks.push(track);
        }
    }
    json!({ "length": num(length, 4), "tracks": tracks })
}

// ---- into the mod

/// What the build files of a mod say about it.
#[derive(Default, Debug, PartialEq)]
struct Mod { id: Option<String>, loader: Option<&'static str>, minecraft: Option<String>, package: Option<String> }
fn read(path: PathBuf) -> String {
    fs::read_to_string(path).unwrap_or_default()
}
/// The same places in the same order as the engine looks at them.
fn mod_of(root: &Path) -> Mod {
    let build = read(root.join("build.gradle")) + &read(root.join("build.gradle.kts"));
    let facts: HashMap<String, String> = read(root.join("gradle.properties")).lines().filter(|line| !line.trim_start().starts_with('#')).filter_map(|line| line.split_once(['=', ':'])).map(|(name, value)| (name.trim().into(), value.trim().into())).collect();
    let fact = |names: &[&str]| names.iter().find_map(|name| facts.get(*name)).filter(|value| !value.is_empty()).cloned();
    let about = [("resources/META-INF/neoforge.mods.toml", "neoforge"), ("templates/META-INF/neoforge.mods.toml", "neoforge"), ("resources/fabric.mod.json", "fabric"), ("resources/META-INF/mods.toml", "forge")];
    let about = about.into_iter().map(|(file, loader)| (read(root.join("src/main").join(file)), loader)).find(|(text, _)| !text.is_empty());
    let loader = about.as_ref().map(|(_, loader)| *loader).or_else(|| [("neoforged", "neoforge"), ("minecraftforge", "forge"), ("fabric", "fabric")].into_iter().find(|(word, _)| build.contains(word)).map(|(_, loader)| loader));
    let said = about.as_ref().and_then(|(text, _)| text.lines().find_map(|line| {
        let value = line.trim().strip_prefix("modId")?.trim_start().strip_prefix('=')?.trim();
        value.strip_prefix(['"', '\''])?.split(['"', '\'']).next()
    })).map(|id| match id.strip_prefix("${").and_then(|name| name.strip_suffix('}')) { Some(name) => facts.get(name.trim_start_matches("project.")).cloned().unwrap_or_default(), None => id.to_string() });
    let legal = |id: &String| (2..=64).contains(&id.len()) && id.starts_with(|c: char| c.is_ascii_lowercase()) && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_-".contains(c));
    let digits = |text: &str| text.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect::<String>();
    // NeoForge 21.4.161 is for 1.21.4.
    let from_neo = fact(&["neo_version", "neoforge_version"]).and_then(|version| { let mut part = version.split('.').map(str::to_string); Some(match (part.next()?, part.next()?) { (big, small) if small == "0" => format!("1.{big}"), (big, small) => format!("1.{big}.{small}") }) });
    // Or only in the build files: net.neoforged:neoforge:21.4.161, neoforge = "21.4.161".
    let from_neo = from_neo.or_else(|| format!("{build}\n{}", read(root.join("gradle/libs.versions.toml"))).lines().filter(|line| line.to_lowercase().contains("neoforge") || line.to_lowercase().contains("neo_version")).find_map(|line| line.split(|c: char| !(c.is_ascii_digit() || c == '.')).find_map(|word| {
        let part: Vec<&str> = word.split('.').collect();
        (part.len() >= 3 && ["20", "21"].contains(&part[0])).then(|| if part[1] == "0" { format!("1.{}", part[0]) } else { format!("1.{}.{}", part[0], part[1]) })
    })));
    let words = |name: &String| name.split('.').all(|word| word.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && word.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    let package = java(&root.join("src/main/java")).into_iter().map(read).find(|text| text.lines().any(|line| line.strip_prefix("@Mod").is_some_and(|rest| rest.trim_start().starts_with('('))))
        .and_then(|text| text.lines().find_map(|line| Some(line.trim().strip_prefix("package ")?.split(';').next()?.trim().to_string())));
    Mod {
        id: said.filter(legal).or_else(|| fact(&["mod_id", "modId", "modid"]).filter(legal)),
        loader,
        minecraft: fact(&["minecraft_version", "minecraftVersion", "mc_version"]).map(|version| digits(&version)).filter(|version| !version.is_empty()).or(from_neo),
        package: package.filter(words).or_else(|| fact(&["mod_group_id"]).filter(words)),
    }
}
/// All Java files of a mod, as far as anybody would look.
fn java(folder: &Path) -> Vec<PathBuf> {
    let (mut open, mut found) = (vec![folder.to_path_buf()], vec![]);
    while let Some(folder) = open.pop() {
        let mut inside: Vec<PathBuf> = fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
        inside.sort();
        for path in inside { if path.is_dir() { open.push(path) } else if path.extension().is_some_and(|end| end == "java") { found.push(path) } }
        if found.len() > 5000 { break }
    }
    found
}
/// For the seal in weapon.json: what this program has written and nobody has touched since may be replaced without a question.
fn seal(data: &Map<String, Value>, texture: &[u8], readme: &str) -> String {
    let mut all = Value::Object(data.iter().filter(|(name, _)| *name != "made").map(|(name, value)| (name.clone(), value.clone())).collect()).to_string().into_bytes();
    all.extend(texture);
    // Git may have changed the ends of the lines.
    all.extend(readme.replace('\r', "").bytes());
    hash(all)
}
fn ours(sort: &Sort, folder: &Path, model: &str) -> bool {
    let Ok(Value::Object(data)) = serde_json::from_str(&read(folder.join(sort.data))) else { return false };
    data.get("made").is_some_and(|made| made["model"] == model && made["seal"] == seal(&data, &fs::read(folder.join("texture.png")).unwrap_or_default(), &read(folder.join("readme.txt"))))
}

/// Writes the item into the mod that `root` is, or for somebody without one side by side into `folder`. `model` names
/// whose item it is, `version` the game it was made for; a mod for another one of them gets its own. Answers as keep::export does.
pub fn export(content: &str, model: &str, name: &str, version: &str, mob: bool, root: Option<&Path>, folder: &Path, overwrite: bool) -> Answer {
    let sort = if mob { MOB } else { ITEM };
    let about = root.map(mod_of).unwrap_or_default();
    let wanted = about.minecraft.as_deref().unwrap_or(version);
    let Some((minecraft, loader, game)) = GAMES.into_iter().find(|(known, loader, _)| *known == wanted && about.loader.is_none_or(|own| own == *loader)) else {
        return Err(with("plain.otherGame", "game", format!("{} {}", about.loader.unwrap_or("Minecraft"), about.minecraft.as_deref().unwrap_or("")).trim()))
    };
    // There is one for creatures only where somebody has written it.
    if kit::renderer(&format!("{loader}-{minecraft}"), sort.code).is_empty() { return Err(with("plain.otherGameMob", "game", format!("{game} {minecraft}"))) }
    let game = format!("{game} {minecraft}");
    if root.is_some() && about.minecraft.is_none() && !overwrite { return Ok(json!({ "exists": with("plain.unknownGame", "game", &game) })) }
    let id = about.id.unwrap_or_else(|| root.map_or("my_mod".into(), |root| crate::keep::name_of(&root.file_name().unwrap_or_default().to_string_lossy())));
    let weapon = convert(&serde_json::from_str(content).map_err(|error| error.to_string())?, mob)?;
    let package = format!("{}.client", about.package.unwrap_or_else(|| format!("com.example.{}", id.replace('-', "_"))));
    let (sources, assets) = root.map_or((folder.to_path_buf(), folder.join("assets")), |root| (root.join("src/main/java").join(package.replace('.', "/")), root.join("src/main/resources/assets")));
    let (root, assets) = (root.unwrap_or(folder), assets.join(&id));
    let place = assets.join(sort.folder).join(name);
    let readme = if mob { mob_readme(&id, name, &package, &game, &weapon.data) } else { readme(&id, name, &package, &game) };
    let mut data = weapon.data;
    data.insert("made".into(), json!({ "by": "BlockWebAI", "model": model, "seal": seal(&data, &weapon.texture, &readme) }));

    let mut files = vec![(place.join(sort.data), Value::Object(data).to_string().into_bytes(), "form and movement"), (place.join("texture.png"), weapon.texture, "texture and glow"), (place.join("readme.txt"), readme.into_bytes(), if mob { "the lines of code for the creature" } else { "the lines of code for the item" })];
    let mut there = vec![];
    if !ours(&sort, &place, model) { there.extend(files.iter().filter(|(path, data, _)| path.exists() && fs::read(path).ok().as_ref() != Some(data)).map(|(path, ..)| path.clone())) }
    // One renderer draws all items of the mod. One that is there may be newer or changed by hand, and it is left alone.
    let known = java(&root.join("src/main/java")).into_iter().chain([sources.join(sort.code)]).filter(|path| path.ends_with(sort.code) && path.is_file()).collect::<Vec<_>>();
    let mut notes = weapon.notes;
    if let Some(known) = known.iter().find(|path| read(path.to_path_buf()).contains(&format!("\"{}\"", sort.folder))) {
        notes.push(format!("The renderer was there already and stays as it is: {}", short(root, known)));
    } else {
        let path = sources.join(sort.code);
        if path.exists() { there.push(path.clone()) }
        files.push((path, renderer(&sort, loader, minecraft, &package).into_bytes(), if mob { "draws the creature, once for the whole mod" } else { "draws the item, once for the whole mod" }));
    }
    if !there.is_empty() && !overwrite { return Ok(json!({ "exists": format!("These files were changed by hand or come from elsewhere: {}", there.iter().map(|path| short(root, path)).collect::<Vec<_>>().join(", ")) })) }
    // The game looks for these and says in its log when they are missing. They are not drawn, so somebody's own stay.
    let nothing = json!({ "model": { "type": "minecraft:model", "model": format!("{id}:item/{name}") } });
    let crumbs = json!({ "textures": { "particle": "minecraft:block/iron_block" } });
    for (path, data, what) in [(minecraft == "1.21.4").then(|| (assets.join(format!("items/{name}.json")), nothing, "the item, for the game's list")), Some((assets.join(format!("models/item/{name}.json")), crumbs, "the crumbs when it breaks"))].into_iter().flatten() {
        if !mob && !path.exists() { files.push((path, format!("{data:#}\n").into_bytes(), what)) }
    }
    let mut said = format!("Written for {game}, without any other mod.\n{}/", root.display());
    for (path, data, what) in files {
        let old = fs::read(&path).ok();
        fs::create_dir_all(path.parent().unwrap_or(root)).map_err(say(t("error.fileSave")))?;
        if old.as_ref() != Some(&data) { save(&path, &data).map_err(say(t("error.fileSave")))? }
        said += &format!("\n  {} · {what} · {}", short(root, &path), match old { None => "new", Some(old) if old == data => "as it was", _ => "replaced" });
    }
    for note in notes { said += &format!("\n{note}") }
    Ok(json!({ "said": said, "folder": root.to_string_lossy() }))
}
fn short(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}
fn mob_readme(id: &str, name: &str, package: &str, game: &str, data: &Map<String, Value>) -> String {
    let constant = name.to_uppercase().replace(['-', '.'], "_");
    let class: String = name.split(['_', '-', '.']).map(|word| { let mut letters = word.chars(); letters.next().into_iter().flat_map(char::to_uppercase).chain(letters).collect::<String>() }).collect();
    let ticks = data["animations"]["death"][0]["length"].as_f64().map_or(20, |seconds| (seconds * 20.0).ceil() as u32 + 10);
    format!(r#"{name}: a creature for {game}, no other mod needed

1. Files
   assets/{id}/animated_mobs/{name}/   mob.json and texture.png
   AnimatedMobs.java                   draws it. One file, once for the whole mod.
   If you copy them by hand: the assets folder goes into src/main/resources, and the folder {id} has to have the id of
   your mod. The Java file goes anywhere into your code; its first line names the package it lies in (now {package}).

2. Register the creature, with the same name as the folder:

   public static final DeferredRegister<EntityType<?>> ENTITIES = DeferredRegister.create(Registries.ENTITY_TYPE, "{id}");
   public static final DeferredHolder<EntityType<?>, EntityType<{class}>> {constant} =
       ENTITIES.register("{name}", () -> EntityType.Builder.of({class}::new, MobCategory.MONSTER).sized({}F, {}F).build("{name}"));

   and in the constructor of your mod:   ENTITIES.register(modBus);

   {class} is your own class, for example one that extends Monster. Its attributes are registered in EntityAttributeCreationEvent
   as for any other creature. No renderer has to be registered: AnimatedMobs finds the creature by its name.

3. When it plays what
   idle    while it stands          walk   as fast as it really moves, so the feet do not slide
   attack  when swing(InteractionHand.MAIN_HAND) is called, which MeleeAttackGoal does by itself. If your class does not
           extend Monster, call updateSwingTime() in its aiStep().
   hurt    when it is wounded       death  when it dies
   The game takes a dead creature away after 20 ticks. To let it fall and lie there, put this into your class:

   @Override protected void tickDeath() {{
       if (++deathTime >= {ticks} && !level().isClientSide() && !isRemoved()) {{ level().broadcastEntityEvent(this, (byte) 60); remove(RemovalReason.KILLED); }}
   }}

Good to know
   You see nothing? Look for "AnimatedMobs" in logs/latest.log. It lists what it has found, or what is missing.
"#, data["size"][0], data["size"][1])
}
fn readme(id: &str, name: &str, package: &str, game: &str) -> String {
    let constant = name.to_uppercase().replace(['-', '.'], "_");
    let code = match game.rsplit(' ').next() {
        Some("1.20.1") => format!("   public static final DeferredRegister<Item> ITEMS = DeferredRegister.create(ForgeRegistries.ITEMS, \"{id}\");\n   public static final RegistryObject<Item> {constant} =\n       ITEMS.register(\"{name}\", () -> new SwordItem(Tiers.NETHERITE, 3, -2.4F, new Item.Properties()));"),
        Some("1.21.1") => format!("   public static final DeferredRegister.Items ITEMS = DeferredRegister.createItems(\"{id}\");\n   public static final DeferredItem<SwordItem> {constant} =\n       ITEMS.register(\"{name}\", () -> new SwordItem(Tiers.NETHERITE, new Item.Properties().attributes(SwordItem.createAttributes(Tiers.NETHERITE, 3, -2.4F))));"),
        _ => format!("   public static final DeferredRegister.Items ITEMS = DeferredRegister.createItems(\"{id}\");\n   public static final DeferredItem<SwordItem> {constant} =\n       ITEMS.registerItem(\"{name}\", p -> new SwordItem(ToolMaterial.NETHERITE, 3, -2.4F, p));"),
    };
    let tag = if game.ends_with("1.20.1") { String::new() } else { format!("\n   For sword enchantments add \"{id}:{name}\" to data/minecraft/tags/item/swords.json.") };
    format!(r#"{name}: an item for {game}, no other mod needed

1. Files
   assets/{id}/animated_weapons/{name}/   weapon.json and texture.png
   AnimatedWeapons.java                   draws it. One file, once for the whole mod.
   If you copy them by hand: the assets folder goes into src/main/resources, and the folder {id} has to have the id of
   your mod. The Java file goes anywhere into your code; its first line names the package it lies in (now {package}).

2. Register the item, with the same name as the folder:

{code}

   and in the constructor of your mod:   ITEMS.register(modBus);

   Any other item class works as well. Nothing else has to be registered: the renderer finds the item by its name.

Good to know
   The name in the game comes from assets/{id}/lang/en_us.json:   "item.{id}.{name}": "..."{tag}
   You see nothing? Look for "AnimatedWeapons" in logs/latest.log. It lists what it has found, or what is missing.
"#)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::{short, to_base64};

    const RED: [u8; 4] = [255, 0, 0, 255];
    const GREY: [u8; 4] = [90, 90, 90, 255];
    fn picture(wide: u32, tall: u32, paint: impl Fn(u32, u32) -> [u8; 4]) -> String {
        let mut out = Cursor::new(vec![]);
        RgbaImage::from_fn(wide, tall, |x, y| image::Rgba(paint(x, y))).write_to(&mut out, ImageFormat::Png).unwrap();
        format!("data:image/png;base64,{}", to_base64(out.get_ref()))
    }
    fn keys(channel: &str, way: &str, list: &[(f64, [&str; 3])]) -> Vec<Value> {
        list.iter().map(|(at, [x, y, z])| json!({ "channel": channel, "interpolation": way, "time": at, "data_points": [{ "x": x, "y": y, "z": z }] })).collect()
    }
    /// A handle that lies on its side, and on it a turned blade, a flat flame and a coin with two alike sides. All turns
    /// are quarters, so that a person can follow where every corner has to be.
    fn model() -> Value {
        let side = |uv: [u32; 4]| json!({ "uv": uv, "texture": 0 });
        let none = json!({ "uv": [0, 0, 0, 0], "texture": null });
        let mut feather = keys("rotation", "catmullrom", &[(0.0, ["0", "0", "0"]), (0.5, ["10", "0", "0"]), (1.0, ["-6", "0", "0"]), (2.0, ["0", "0", "0"])]);
        feather.extend(keys("position", "step", &[(0.0, ["0", "1", "0"]), (1.0, ["0", "3", "0"])]));
        feather.extend(keys("scale", "linear", &[(0.0, ["1 + math.sin(query.anim_time * 90)", "1", "1"])]));
        json!({
            "meta": { "format_version": "5.0", "model_format": "geckolib_model" }, "resolution": { "width": 16, "height": 16 },
            "groups": [{ "uuid": "g", "name": "grip", "origin": [0, 4, 0], "rotation": [0, 0, 90] }, { "uuid": "b", "name": "blade", "origin": [2, 4, 0] }],
            "outliner": [{ "uuid": "g", "children": ["flame", "coin", { "uuid": "b", "children": ["steel"] }] }],
            "elements": [
                { "uuid": "steel", "type": "cube", "from": [1, 4, -1], "to": [3, 8, 1], "origin": [2, 4, 0], "rotation": [0, 90, 0], "faces": {
                    "north": { "uv": [4, 0, 6, 4], "texture": 0, "rotation": 90 }, "east": side([4, 0, 6, 4]), "south": side([4, 0, 6, 4]), "west": side([4, 0, 6, 4]), "up": side([0, 0, 2, 2]), "down": side([0, 2, 2, 0]) } },
                { "uuid": "flame", "type": "cube", "from": [0, 4, 0], "to": [2, 6, 0], "faces": { "north": side([8, 0, 10, 2]), "south": none, "east": none, "west": none, "up": none, "down": none } },
                { "uuid": "coin", "type": "cube", "from": [0, 0, 3], "to": [2, 2, 3], "faces": { "north": side([4, 4, 6, 6]), "south": side([6, 4, 4, 6]), "east": side([0, 0, 0, 2]), "west": none } },
            ],
            "textures": [
                // The red pixel lies in a corner of the top. The flame is see-through and blue, in the second frame green.
                { "name": "x.png", "frame_time": 3, "source": picture(16, 32, |x, y| match (x, y % 16) { (0, 0) => RED, (8..10, 0..2) => if y < 16 { [0, 0, 200, 120] } else { [0, 200, 0, 120] }, _ => GREY }) },
                { "name": "x_glowmask.png", "render_mode": "emissive", "source": picture(16, 32, |x, y| if (8..10).contains(&x) && y % 16 < 2 { [255; 4] } else { [0; 4] }) },
            ],
            "display": { "gui": { "rotation": [0, 180, 0], "scale": [0.5, 0.5, 0.5] } },
            "animations": [
                { "uuid": "1", "name": "inspect", "loop": "once", "length": 1, "animators": {} },
                { "uuid": "2", "name": "misc.idle", "loop": "loop", "length": 2, "animators": { "b": { "name": "blade", "type": "bone", "keyframes": feather } } },
                { "uuid": "3", "name": "attack.swing", "loop": "once", "length": 0.4, "animators": {} },
            ],
        })
    }
    /// Corners and places on the sprite of one face, and the last three numbers.
    fn face(data: &Map<String, Value>, bone: usize, n: usize) -> (Vec<Vec<f64>>, Vec<Vec<f64>>, Vec<i64>) {
        let all: Vec<f64> = data["bones"][bone]["quads"].as_array().unwrap()[n * 26..n * 26 + 26].iter().map(|one| one.as_f64().unwrap()).collect();
        (all[..12].chunks(3).map(<[f64]>::to_vec).collect(), all[15..23].chunks(2).map(<[f64]>::to_vec).collect(), all[23..].iter().map(|one| *one as i64).collect())
    }
    /// Where the corner is that shows this pixel's outer corner.
    fn shows(face: &(Vec<Vec<f64>>, Vec<Vec<f64>>, Vec<i64>), at: [f64; 2]) -> Vec<f64> {
        face.0[face.1.iter().position(|uv| *uv == at).unwrap()].clone()
    }
    #[test]
    fn the_cuts_find_their_bones_again_or_stay_away() {
        let clip = || json!({ "still": ["jaw"], "tracks": [{ "bone": "jaw", "channel": 0 }], "frames": [{ "bone": -1 }] });
        let held = json!({ "blade": -1, "sheath": -2, "eyes": { "combo_1": clip() }, "body": { "combo_1": clip() } });
        let done = numbered(held.clone(), &HashMap::from([("hull".to_string(), 0), ("jaw".to_string(), 3)])).unwrap();
        assert_eq!((&done["eyes"]["combo_1"]["still"][0], &done["body"]["combo_1"]["tracks"][0]["bone"], &done["body"]["combo_1"]["frames"][0]["bone"]), (&json!(3), &json!(3), &json!(-1)));
        assert!(numbered(held, &HashMap::from([("hull".to_string(), 0)])).is_none());
    }
    #[test]
    fn every_corner_and_its_paint() {
        let weapon = convert(&model(), false).unwrap();
        let data = &weapon.data;
        assert_eq!(data["bones"].as_array().unwrap().iter().map(|bone| (bone["name"].as_str().unwrap(), bone["parent"].as_i64().unwrap())).collect::<Vec<_>>(), [("grip", -1), ("blade", 0)]);
        assert_eq!([&data["bones"][0]["pivot"], &data["bones"][0]["rotation"]], [&json!([0, 4, 0]), &json!([0, 0, 90])]);
        // By hand: the red pixel lies over the lowest x and z of the top, at 1 8 -1. A quarter turn about y around 2 4 0 takes
        // x to where z was and z to where -x was: 1 8 1. The handle is turned by the renderer.
        let top = face(data, 1, 4);
        assert_eq!(shows(&top, [0.0, 0.0]), [1.0, 8.0, 1.0]);
        assert_eq!(shows(&top, [2.0, 0.0]), [1.0, 8.0, -1.0]);
        // The bottom is written the other way up, yet its first row lies at the lowest z as well: 1 4 -1, turned 1 4 1.
        assert_eq!([shows(&face(data, 1, 5), [0.0, 0.0]), shows(&face(data, 1, 5), [0.0, 2.0])], [[1.0, 4.0, 1.0], [3.0, 4.0, 1.0]]);
        // North as it is seen from the front: left is the high x. Turned by a quarter, the lower left of the paint is there.
        assert_eq!(shows(&face(data, 1, 0), [0.0, 4.0]), [1.0, 8.0, -1.0]);
        assert_eq!(shows(&face(data, 1, 1), [0.0, 0.0]), [3.0, 8.0, -1.0]);
        assert_eq!(data["bones"][1]["quads"].as_array().unwrap()[12..15], [json!(-1), json!(0), json!(0)], "north looks west after the turn");
        assert_eq!(top.2[2], 0, "closed and without holes");
        // The flame is one plane, glows, and is not drawn a second time without light. The coin is alike from both sides.
        assert_eq!(data["bones"][0]["quads"].as_array().unwrap().len(), 2 * 26);
        let flame = face(data, 0, 0);
        assert_eq!((flame.2[0], flame.2[2], face(data, 0, 1).2[2]), (-1, 5, 5));
        assert_eq!((&data["timeline"], &data["translucent"]), (&json!([0, 0, 0, 1, 1, 1]), &json!(false)));
        let sheet = image::load_from_memory(&weapon.texture).unwrap().into_rgba8();
        let places: Vec<u32> = serde_json::from_value(data["sprites"][flame.2[1] as usize].clone()).unwrap();
        assert_eq!([sheet.get_pixel(places[0], places[1]).0, sheet.get_pixel(places[2], places[3]).0], [[0, 0, 200, 120], [0, 200, 0, 120]]);
        let red: Vec<u32> = serde_json::from_value(data["sprites"][top.2[0] as usize].clone()).unwrap();
        assert_eq!((red.len(), sheet.get_pixel(red[0], red[1]).0, sheet.get_pixel(red[0] + 1, red[1]).0), (2, RED, GREY));
        assert_eq!(data["display"]["gui"], json!({ "rotation": [0, 180, 0], "translation": [0, 0, 0], "scale": [0.5, 0.5, 0.5] }), "the renderer wants all three");
    }
    /// As the renderer reads a track.
    fn plays(track: &Value, second: f64) -> Point {
        let list = |name: &str| track[name].as_array().unwrap().iter().map(|one| one.as_f64().unwrap()).collect::<Vec<_>>();
        let (times, values, curved) = (list("times"), list("values"), list("curved"));
        let next = times.iter().position(|at| *at > second).unwrap_or(times.len());
        [0, 1, 2].map(|axis| {
            let value = |n: usize| values[n.min(times.len() - 1) * 3 + axis];
            if next == 0 || next == times.len() || times[next] - times[next - 1] < 0.002 { return value(next.max(1) - 1) }
            let (a, b, k) = (value(next - 1), value(next), (second - times[next - 1]) / (times[next] - times[next - 1]));
            if curved[next] == 0.0 { a + (b - a) * k } else { curve(if next > 1 { value(next - 2) } else { a }, a, b, value(next + 1), k) }
        })
    }
    #[test]
    fn it_moves_as_in_blockbench() {
        let weapon = convert(&model(), false).unwrap();
        let idle = &weapon.data["animations"]["idle"];
        assert_eq!((&idle["length"], idle["tracks"].as_array().unwrap().len()), (&json!(2), 3));
        assert!(weapon.data["animations"]["swing"].is_object() && weapon.notes == ["Not played by itself: inspect"]);
        let [turn, shift, size] = [0, 1, 2].map(|n| &idle["tracks"][n]);
        assert_eq!((&turn["bone"], &turn["channel"], &shift["channel"], &size["channel"]), (&json!(1), &json!(0), &json!(1), &json!(2)));
        assert_eq!([plays(turn, 0.5)[0], plays(turn, 1.0)[0]], [10.0, -6.0]);
        // Half way through the first bow. The curve looks back over the end of the loop, to the -6: (9 * (0 + 10) - (-6 - 6)) / 16.
        assert!((plays(turn, 0.25)[0] - 6.375).abs() < 1e-6, "{:?}", plays(turn, 0.25));
        assert_eq!([0.5, 0.9985, 1.0, 1.7].map(|at| plays(shift, at)[1]), [1.0, 1.0, 3.0, 3.0], "a step changes at once");
        for (at, wide) in [(0.0, 1.0), (1.0 / 3.0, 1.5), (1.0, 2.0), (1.9, 1.0 + 171f64.to_radians().sin())] { assert!((plays(size, at)[0] - wide).abs() < 1e-3, "a formula, at {at}: {:?}", plays(size, at)) }
        // Files from before format 5 count some axes the other way.
        let mut old = model();
        old["meta"]["format_version"] = "4.10".into();
        assert_eq!(plays(&convert(&old, false).unwrap().data["animations"]["idle"]["tracks"][0], 0.5)[0], -10.0);
    }
    #[test]
    fn frames_in_any_order_and_blended() {
        let times = |skin: Value| Paint::times(&skin, 3);
        assert_eq!(times(json!({ "frame_order_type": "back_and_forth" })).1, [0, 1, 2, 1]);
        assert_eq!(times(json!({ "frame_order_type": "custom", "frame_order": "2 0", "frame_time": 2 })).1, [2, 2, 0, 0]);
        let (shots, timeline) = times(json!({ "frame_interpolate": true, "frame_time": 4 }));
        assert_eq!((shots.len(), timeline.len(), timeline[5]), (12, 12, 5));
        assert_eq!((shots[10].frame, shots[10].next, shots[10].part), (2, 0, 0.5));
    }
    #[test]
    fn into_the_mod_and_never_over_somebody() {
        let root = std::env::temp_dir().join(format!("bwai-{}", short()));
        let write = |path: &str, text: &str| { let path = root.join(path); fs::create_dir_all(path.parent().unwrap()).unwrap(); fs::write(path, text).unwrap() };
        write("build.gradle", "plugins { id 'net.neoforged.moddev' version '2.0.1' }");
        write("gradle.properties", "# mod_id=no\nmod_id=old_steel\nneo_version=21.4.161\n");
        write("src/main/templates/META-INF/neoforge.mods.toml", "[[mods]]\nmodId=\"${mod_id}\" # its name\n");
        write("src/main/java/org/forge/steel/Steel.java", "package org.forge.steel;\n\n@Mod(Steel.ID)\npublic class Steel {}\n");
        assert_eq!(mod_of(&root), Mod { id: Some("old_steel".into()), loader: Some("neoforge"), minecraft: Some("1.21.4".into()), package: Some("org.forge.steel".into()) });
        let content = model().to_string();
        let go = |model: &str, overwrite| export(&content, model, "test_blade", "1.21.1", false, Some(&root), &root, overwrite).unwrap();
        let done = go("one", false);
        let assets = "src/main/resources/assets/old_steel";
        assert_eq!(crate::keep::listed(&done), [&format!("{assets}/animated_weapons/test_blade/weapon.json"), &format!("{assets}/animated_weapons/test_blade/texture.png"), &format!("{assets}/animated_weapons/test_blade/readme.txt"), "src/main/java/org/forge/steel/client/AnimatedWeapons.java", &format!("{assets}/items/test_blade.json"), &format!("{assets}/models/item/test_blade.json")]);
        let renderer = root.join("src/main/java/org/forge/steel/client/AnimatedWeapons.java");
        assert!(read(renderer.clone()).starts_with("package org.forge.steel.client;\n"));
        assert!(read(root.join(assets).join("animated_weapons/test_blade/readme.txt")).contains("ITEMS.registerItem(\"test_blade\""));
        // The same model again needs no question, and what somebody has changed in the renderer stays.
        fs::write(&renderer, read(renderer.clone()) + "// mine\n").unwrap();
        write(&format!("{assets}/items/test_blade.json"), "{}");
        assert!(go("one", false)["said"].as_str().unwrap().contains("stays as it is"));
        assert!(read(renderer).ends_with("// mine\n") && read(root.join(assets).join("items/test_blade.json")) == "{}");
        // Another model of the same name, or a texture that was painted over by hand, does.
        assert_eq!(go("one", false)["exists"], Value::Null);
        write(&format!("{assets}/animated_weapons/test_blade/texture.png"), "by hand");
        assert!(go("one", false)["exists"].as_str().unwrap().contains("texture.png"));
        assert_eq!(read(root.join(assets).join("animated_weapons/test_blade/texture.png")), "by hand");
        assert!(go("one", true)["exists"].is_null() && go("one", false)["exists"].is_null());
        write("gradle.properties", "mod_id=old_steel\nminecraft_version=1.20.4\n");
        assert!(export(&content, "one", "test_blade", "1.21.1", false, Some(&root), &root, true).unwrap_err().contains("1.20.4"));
        // Without a mod the files lie side by side.
        let loose = root.join("loose");
        fs::create_dir_all(&loose).unwrap();
        let said = export(&content, "one", "test_blade", "1.21.1", false, None, &loose, true).unwrap();
        assert!(said["said"].as_str().unwrap().contains("NeoForge 1.21.1") && !loose.join("assets/my_mod/items").exists());
        assert!(loose.join("AnimatedWeapons.java").is_file() && loose.join("assets/my_mod/animated_weapons/test_blade/weapon.json").is_file());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn what_cannot_be_written_is_said() {
        let mut bare = model();
        bare["textures"] = json!([]);
        assert!(convert(&bare, false).is_err());
        let mut mesh = model();
        mesh["elements"][1]["type"] = "mesh".into();
        mesh["elements"][1]["name"] = "sail".into();
        assert!(convert(&mesh, false).err().unwrap().contains("sail"));
        for (minecraft, loader, _) in GAMES {
            let text = renderer(&ITEM, loader, minecraft, "a.b");
            assert!(text.starts_with("package a.b;\n") && text.matches("\npackage ").count() == 0 && text.contains(&format!("{minecraft}. This one file")) && text.contains("\"animated_weapons\""));
        }
    }
}
