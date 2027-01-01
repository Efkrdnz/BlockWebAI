//! Draws what an AI has designed as outlines and colours: several ideas beside each other to choose from, and the one that
//! was taken as the picture that the model is then made from.
use crate::util::Answer;
use image::{Rgba, RgbaImage};
use serde_json::Value;

pub struct Design {
    pub name: String,
    shapes: Vec<Shape>,
}
struct Shape {
    points: Vec<[f64; 2]>,
    color: Rgba<u8>,
    cut: bool,
}
const CLEAR: Rgba<u8> = Rgba([0, 0, 0, 0]);
const GROUND: Rgba<u8> = Rgba([236, 234, 228, 255]);
const SMALL: u32 = 32;

pub fn read(value: &Value) -> Answer<Vec<Design>> {
    let options = value["options"].as_array().filter(|all| !all.is_empty()).ok_or("Return { options: [{ name, shapes: [{ part, points: [[x, y], ..], color: '#rrggbb' }] }] }.")?;
    options.iter().take(6).enumerate().map(|(n, option)| {
        let name = option["name"].as_str().filter(|name| !name.trim().is_empty()).map_or_else(|| format!("{}", n + 1), |name| name.trim().chars().take(40).collect());
        let shapes = option["shapes"].as_array().into_iter().flatten().enumerate().map(|(k, shape)| {
            let bad = |what: &str| format!("{name}, shape {} ({}): {what}", k + 1, shape["part"].as_str().unwrap_or("no part named"));
            let points: Vec<[f64; 2]> = shape["points"].as_array().into_iter().flatten().filter_map(|p| Some([p[0].as_f64()?, p[1].as_f64()?])).filter(|p| p.iter().all(|v| v.abs() < 2000.0)).collect();
            if points.len() < 3 { return Err(bad("points must be an outline of three points or more")) }
            let cut = shape["cut"] == true;
            let color = color(shape["color"].as_str().unwrap_or("")).or(cut.then_some(CLEAR)).ok_or_else(|| bad("color must be #rrggbb"))?;
            Ok(Shape { points, color, cut })
        }).collect::<Answer<Vec<_>>>()?;
        if shapes.len() < 3 { return Err(format!("{name} has fewer than three shapes. That is no design yet.")) }
        Ok(Design { name, shapes })
    }).collect()
}
fn color(text: &str) -> Option<Rgba<u8>> {
    let digits = text.strip_prefix('#').filter(|digits| digits.len() == 6 && digits.is_ascii())?;
    let part = |at: usize| u8::from_str_radix(&digits[at..at + 2], 16).ok();
    Some(Rgba([part(0)?, part(2)?, part(4)?, 255]))
}

impl Design {
    /// left, bottom, right, top in model pixels
    pub fn bounds(&self) -> [f64; 4] {
        let mut all = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
        for [x, y] in self.shapes.iter().filter(|shape| !shape.cut).flat_map(|shape| &shape.points) { all = [all[0].min(*x), all[1].min(*y), all[2].max(*x), all[3].max(*y)] }
        if all[0] > all[2] { [0.0, 0.0, 1.0, 1.0] } else { all }
    }
    /// The drawing, `scale` picture pixels to a model pixel. The front of a model looks at you, so its +x is on the left, as
    /// everywhere in Blockbench. With `turn` leaning to the right, as in a slot.
    fn draw(&self, width: u32, height: u32, scale: f64, turn: bool, black: bool) -> RgbaImage {
        const FINE: u32 = 3;
        let [left, bottom, right, top] = self.bounds();
        let (middle, half) = ([(left + right) / 2.0, (bottom + top) / 2.0], [f64::from(width * FINE) / 2.0, f64::from(height * FINE) / 2.0]);
        let place = |p: &[f64; 2]| {
            let (mut x, mut y) = ((middle[0] - p[0]) * scale * f64::from(FINE), (p[1] - middle[1]) * scale * f64::from(FINE));
            if turn { (x, y) = ((x + y) * 0.7071, (y - x) * 0.7071) }
            [half[0] + x, half[1] - y]
        };
        let mut fine = RgbaImage::from_pixel(width * FINE, height * FINE, CLEAR);
        for shape in &self.shapes {
            let points: Vec<[f64; 2]> = shape.points.iter().map(place).collect();
            let color = if shape.cut { CLEAR } else if black { Rgba([18, 18, 20, 255]) } else { shape.color };
            let (low, high) = points.iter().fold((f64::MAX, f64::MIN), |(low, high), p| (low.min(p[1]), high.max(p[1])));
            for row in (low.floor().max(0.0) as u32)..(high.ceil().clamp(0.0, f64::from(height * FINE)) as u32) {
                let y = f64::from(row) + 0.5;
                let mut winding: Vec<(f64, i32)> = points.iter().zip(points.iter().cycle().skip(1)).filter(|(a, b)| (a[1] <= y) != (b[1] <= y)).map(|(a, b)| (a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]), if a[1] < b[1] { 1 } else { -1 })).collect();
                winding.sort_by(|a, b| a.0.total_cmp(&b.0));
                let mut sum = 0;
                // Not every other piece: an outline that crosses itself is still filled.
                for pair in winding.windows(2) {
                    sum += pair[0].1;
                    if sum == 0 { continue }
                    for column in (pair[0].0.round().max(0.0) as u32)..(pair[1].0.round().clamp(0.0, f64::from(width * FINE)) as u32) { fine.put_pixel(column, row, color) }
                }
            }
        }
        RgbaImage::from_fn(width, height, |x, y| {
            let mut sum = [0u32; 4];
            for (i, j) in (0..FINE).flat_map(|i| (0..FINE).map(move |j| (i, j))) {
                let pixel = fine.get_pixel(x * FINE + i, y * FINE + j);
                for k in 0..3 { sum[k] += u32::from(pixel[k]) * u32::from(pixel[3]) / 255 }
                sum[3] += u32::from(pixel[3]);
            }
            let solid = sum[3] / 255;
            if solid == 0 { CLEAR } else { Rgba([(sum[0] / solid) as u8, (sum[1] / solid) as u8, (sum[2] / solid) as u8, (sum[3] / (FINE * FINE)) as u8]) }
        })
    }
    /// The picture that the model is made from: upright, see-through around it. With its scale.
    pub fn picture(&self) -> (RgbaImage, f64) {
        let [left, bottom, right, top] = self.bounds();
        let (wide, tall) = ((right - left).max(1.0), (top - bottom).max(1.0));
        let scale = (1300.0 / wide.max(tall)).min(40.0);
        (self.draw((wide * scale) as u32 + 60, (tall * scale) as u32 + 60, scale, false, false), scale)
    }
}
/// Every design in a column: in colour, as a black outline, and leaning at the size of an inventory slot, also enlarged.
pub fn sheet(designs: &[Design]) -> RgbaImage {
    const WIDE: u32 = 400;
    let tallest = designs.iter().map(|design| { let [left, bottom, right, top] = design.bounds(); (right - left).max((top - bottom) * 0.62) }).fold(1.0, f64::max);
    let scale = f64::from(WIDE - 30) / tallest;
    let (colour, black) = (620, 330);
    let mut all = RgbaImage::from_pixel(WIDE * designs.len() as u32, colour + black + 180, GROUND);
    for (n, design) in designs.iter().enumerate() {
        let x = WIDE * n as u32;
        lay(&mut all, &design.draw(WIDE, colour, scale, false, false), x, 0);
        lay(&mut all, &design.draw(WIDE, black, scale * 0.52, false, true), x, colour);
        let [left, bottom, right, top] = design.bounds();
        let slot = design.draw(SMALL, SMALL, f64::from(SMALL) / ((right - left + top - bottom) * 0.7071).max(1.0), true, false);
        lay(&mut all, &slot, x + 40, colour + black + 70);
        lay(&mut all, &image::imageops::resize(&slot, 160, 160, image::imageops::FilterType::Nearest), x + 130, colour + black + 10);
        // As many dots as its number.
        for dot in 0..=n as u32 { for (i, j) in (0..12).flat_map(|i| (0..12).map(move |j| (i, j))) { all.put_pixel(x + 12 + dot * 20 + i, 12 + j, Rgba([200, 60, 40, 255])) } }
        for y in 0..all.height() { if n > 0 { all.put_pixel(x, y, Rgba([190, 188, 180, 255])) } }
    }
    all
}
fn lay(ground: &mut RgbaImage, top: &RgbaImage, x: u32, y: u32) {
    image::imageops::overlay(ground, top, x.into(), y.into());
}
pub fn png(picture: RgbaImage) -> Vec<u8> {
    let mut out = std::io::Cursor::new(vec![]);
    let _ = image::DynamicImage::ImageRgba8(picture).write_to(&mut out, image::ImageFormat::Png);
    out.into_inner()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn outlines_become_a_picture() {
        let square = |x: f64, color: &str| serde_json::json!({ "part": "a", "points": [[x, 0], [x + 10.0, 0], [x + 10.0, 20], [x, 20]], "color": color });
        let all = read(&serde_json::json!({ "options": [{ "name": "one", "shapes": [square(0.0, "#ff0000"), square(10.0, "#00ff00"), { "points": [[2, 2], [6, 2], [6, 6], [2, 6]], "cut": true }] }] })).unwrap();
        let (picture, scale) = all[0].picture();
        assert_eq!(scale, 40.0);
        let at = |x: f64, y: f64| *picture.get_pixel((30.0 + (20.0 - x) * scale) as u32, picture.height() - (30.0 + y * scale) as u32);
        assert_eq!((at(1.0, 10.0), at(15.0, 10.0), at(4.0, 4.0)), (Rgba([255, 0, 0, 255]), Rgba([0, 255, 0, 255]), CLEAR));
        assert_eq!(sheet(&all).dimensions(), (400, 1130));
        assert!(read(&serde_json::json!({ "options": [{ "name": "thin", "shapes": [square(0.0, "#ff0000")] }] })).is_err());
        assert!(read(&serde_json::json!({ "options": [{ "name": "x", "shapes": [square(0.0, "red"), square(0.0, "red"), square(0.0, "red")] }] })).is_err());
    }
}
