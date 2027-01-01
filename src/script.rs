//! A place for the AI to calculate. Curves, facets and rows of claws are arithmetic, and it has no shell here. JavaScript
//! without files, network or clock: numbers go in, arguments for the engine's tools come out.
use crate::util::Answer;
use boa_engine::{Context, JsNativeError, JsResult, JsValue, NativeFunction, Source, js_string};
use serde_json::Value;

/// Curves, claws, rings and filled outlines: what every AI would else write anew for each model.
const HELPERS: &str = include_str!("helpers.js");
/// Noise, colour ramps, distance to lines and outlines, scales and cells: how a painter covers a whole blade at once.
const PAINTER: &str = include_str!("painter.js");
const LONGEST: usize = 60_000;
pub fn fits(library: &str, code: &str) -> Answer<()> {
    if library.len() + code.len() > LONGEST { Err("That is too long: 60000 letters at most, library included.".into()) } else { Ok(()) }
}
const PRINTED: usize = 6_000;

const START: &str = "globalThis.__out = []; globalThis.print = (...all) => { __out.push(all.map((one) => (typeof one === 'string' ? one : JSON.stringify(one))).join(' ')); }; globalThis.console = { log: print };
globalThis.round = (value, to = 100) => (Array.isArray(value) ? value.map((one) => round(one, to)) : Math.round(value * to) / to);";

/// What the code returns, and what it has printed. The helpers and `library` stand in front of it.
pub fn run(library: &str, code: &str) -> Answer<(Option<Value>, String)> {
    calculate(library, code, None)
}
/// What stands before the code of a painter, which runs in the browser: see frame/brush.js.
pub fn painter() -> String {
    format!("{START}\n{HELPERS}\n{PAINTER}")
}
#[cfg(test)]
fn paint(library: &str, code: &str, texels: &Value) -> Answer<(Value, String)> {
    let (value, printed) = calculate(library, code, Some(texels))?;
    Ok((value.unwrap_or_default(), printed))
}
fn calculate(library: &str, code: &str, texels: Option<&Value>) -> Answer<(Option<Value>, String)> {
    let mut context = Context::default();
    let limits = context.runtime_limits_mut();
    limits.set_loop_iteration_limit(if texels.is_some() { 80_000_000 } else { 3_000_000 });
    limits.set_recursion_limit(300);
    let mut work = || -> JsResult<(JsValue, JsValue)> {
        context.eval(Source::from_bytes(START))?;
        // Boa counts neither time nor memory: what grows without a loop is kept out.
        let no = NativeFunction::from_fn_ptr(|_, _, _| Err(JsNativeError::range().with_message("not available here").into()));
        context.register_global_callable(js_string!("eval"), 1, no)?;
        context.eval(Source::from_bytes(HELPERS))?;
        context.eval(Source::from_bytes(PAINTER))?;
        let (before, after) = texels.map_or(Default::default(), |texels| ("__paint(".to_string(), format!(", {texels})")));
        // In a scope of its own, so that it may use the same names as the helpers.
        let value = context.eval(Source::from_bytes(&format!("(() => {{\n{library}\nreturn {before}(() => {{\n{code}\n}})(){after};\n}})()")))?;
        // By JavaScript's own rules, so that whatever it does not write is left out.
        let value = if value.is_undefined() { value } else { let stringify = context.eval(Source::from_bytes("JSON.stringify"))?; stringify.as_callable().ok_or_else(|| JsNativeError::typ().with_message("no JSON"))?.call(&JsValue::undefined(), &[value], &mut context)? };
        let printed = context.eval(Source::from_bytes("__out.join('\\n')"))?;
        Ok((value, printed))
    };
    let (value, printed) = work().map_err(|error| format!("The script failed: {error}"))?;
    let printed: String = printed.as_string().map(|text| text.to_std_string_escaped()).unwrap_or_default().chars().take(PRINTED).collect();
    let value = match value.as_string() { Some(json) => Some(serde_json::from_str::<Value>(&json.to_std_string_escaped()).map_err(|error| format!("What it returned is no JSON: {error}"))?), None => None };
    Ok((value.map(whole), printed))
}
/// 2.0 is 2 again, the way JavaScript itself writes it.
fn whole(value: Value) -> Value {
    match value {
        Value::Number(n) => match n.as_f64() { Some(x) if x.fract() == 0.0 && x.abs() < 1e15 => (x as i64).into(), _ => Value::Number(n) },
        Value::Array(all) => all.into_iter().map(whole).collect(),
        Value::Object(all) => Value::Object(all.into_iter().map(|(name, value)| (name, whole(value))).collect()),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn it_calculates() {
        let (value, printed) = run("const bow = (n) => Array.from({ length: n }, (_, i) => round([Math.sin(i / n), i * 2]));", "print('n', 3); return { cubes: bow(3) };").unwrap();
        assert_eq!(value.unwrap().to_string(), r#"{"cubes":[[0,0],[0.33,2],[0.62,4]]}"#);
        assert_eq!(printed, "n 3");
        assert_eq!(run("", "1 + 1").unwrap().0, None);
    }
    #[test]
    fn the_helpers_build() {
        let (value, printed) = run("const line = 1;", r#"
            const blade = [[2, 40], [-3, 36], [-4, 20], [-2.5, 0], [3, 0], [4.5, 18], [4, 30]];
            return { cover: cover("b", "blade", blade, 0.5), core: cover("c", "blade", shrink(blade, 1.5), 1.4), claw: claw("k", "guard", [[4, 0, 0, 3], [8, -3, 0, 2], [9, -8, 0, 0.35]]), ring: ring("r", "guard", [0, -4, 0], 4, 1, 2), at: grid(14, 60)([4, 10]) }"#).unwrap();
        let value = value.unwrap();
        assert!(printed.starts_with("b: ") && printed.contains("% of the outline closed"), "{printed}");
        let count = |name: &str| value[name].as_array().unwrap().len();
        assert!((7..40).contains(&count("cover")) && count("core") > 4 && count("claw") == 4 && count("ring") == 12, "{printed}");
        assert_eq!(value["at"].to_string(), "[10,50]");
        for cube in value["cover"].as_array().unwrap() {
            assert!(cube["size"].as_array().unwrap().iter().all(|side| side.as_f64().unwrap() > 0.2) && cube["rotation"][0] == 0, "{cube}");
        }
    }
    #[test]
    fn it_paints_every_pixel() {
        let face = serde_json::json!({ "c": 0, "f": "north", "t": 0, "x": 2, "y": 3, "w": 2, "h": 2, "u": [2, 4, 3, 5], "o": [6, 13, -1], "a": [-1, 0, 0], "b": [0, -1, 0], "n": [0, 0, -1], "s": "0x20" });
        let texels = serde_json::json!({ "cubes": [["core", ["blade"]]], "faces": [face], "frames": 1 });
        let code = "const steel = ramp('#101020', '#8090a0'), rim = depthIn([[0, 0], [9, 0], [9, 20], [0, 20]]), crack = path([[3, 0], [3, 20]]); print(noise([1, 2, 3], 4) < 1); return (p) => p.bone !== 'blade' ? null : p.v ? 'clear' : { color: crack(p).d < 1 && rim(p) > 0 ? steel(1) : steel(0), glow: true }";
        let (value, printed) = paint("", code, &texels).unwrap();
        assert_eq!((value["faces"][0]["px"].to_string().as_str(), printed.as_str()), (format!("[{0},{0},0,0]", 0xffa09080u32).as_str(), "true"));
        assert_eq!(value["glow"].to_string(), "[[1,1,0,0]]");
        assert!(paint("", "return 3", &texels).unwrap_err().contains("Return a function"));
        assert!(paint("", "return () => 'red'", &texels).unwrap_err().contains("Not a colour"));
    }
    #[test]
    fn it_cannot_run_away() {
        assert!(run("", "for (;;) {}").unwrap_err().contains("failed"));
        assert!(run("", "const f = () => f(); f()").is_err());
        assert!(run("", "return x").unwrap_err().contains("x"));
        assert!(run("", "return typeof require + typeof fetch").unwrap().0.unwrap() == "undefinedundefined");
    }
}
