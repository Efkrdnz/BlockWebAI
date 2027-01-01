//! The AI's side. `blockwebai mcp`, started by Claude Code or Codex, passes each line on to the running program, and the
//! program answers it here.
use crate::{app::App, session::Session};
use axum::{Json, body::Bytes, http::StatusCode, response::{IntoResponse, Response}};
use serde_json::{Value, json};
use std::{env, sync::{Arc, LazyLock}};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, net::TcpStream, sync::mpsc};

/// What the AI reads first. The engine's own instructions follow; clients cut the whole at 4096 characters.
const INSTRUCTIONS: &str = "You make a finished Minecraft model alone, from a picture or a few words. Call desk_task first: it holds the task and where the work stands. Then desk_references for the pictures, and desk_plan before you build. Hand in shape, texture and animation in turn with desk_submit and end your turn each time: the answer comes as the next message.";

static DESK_TOOLS: LazyLock<Vec<Value>> = LazyLock::new(|| {
    let reads = |title: &str| json!({ "title": title, "readOnlyHint": true, "openWorldHint": false });
    let writes = |title: &str| json!({ "title": title, "readOnlyHint": false, "openWorldHint": false });
    let parts = json!({
        "type": "array", "minItems": 2, "maxItems": 12, "description": "The main parts, largest first, in the user's language and in words a person would use, such as: Wide blade, Gold claws, Wrapped grip",
        "items": { "type": "object", "required": ["name"], "additionalProperties": false, "properties": { "name": { "type": "string" }, "bones": { "type": "array", "items": { "type": "string" }, "description": "Names of the bones it is built from, once they exist" } } },
    });
    vec![
        json!({
            "name": "desk_task", "title": "The task", "annotations": reads("The task"),
            "description": "What to make, what the user wishes, what a second pair of eyes has found, and where the work stands. Call it first, and whenever you are not sure.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        }),
        json!({
            "name": "desk_references", "title": "The pictures", "annotations": reads("The pictures"),
            "description": "Shows the user's pictures and names their files. The path is what bb_reference (pictures, sprites) and bb_mesh (3D files) want.",
            "inputSchema": { "type": "object", "properties": { "ref": { "type": "string", "description": "Only this one, by its name. Left out: all" } }, "additionalProperties": false },
        }),
        json!({
            "name": "desk_plan", "title": "What it is and how it will be built", "annotations": writes("What it is and how it will be built"),
            "description": "After looking at the picture for long and before the first cube, again only if it was wrong: the main parts, and the full request that a demanding customer would have written for it. The user sees the parts. The request is kept for you and for whoever goes on with the work.",
            "inputSchema": { "type": "object", "required": ["name", "kind", "parts", "request"], "additionalProperties": false, "properties": {
                "name": { "type": "string", "description": "What it is, in the user's language, two or three words: Red cleaver" },
                "kind": { "type": "string", "enum": ["item", "block", "creature", "armor"], "description": "What it becomes in the game. item: everything held" },
                "parts": parts,
                "request": { "type": "string", "description": "In English, 150 to 500 words. Every main part with outline, proportion, depth and direction; curves, points and edges; materials with colours dark to light; what glows; what moves; how rich the detail is" },
            } },
        }),
        json!({
            "name": "desk_design", "title": "Design it", "annotations": writes("Design it"),
            "description": "Only when there is no picture: you are the designer first. code is the body of a function that returns { options: [{ name, shapes: [{ part, points: [[x, y], ..], color: '#rrggbb' }, ..] }, ..] }. Shapes are filled outlines, the later ones on top; cut: true makes a hole. Points are model pixels seen from the front: y goes up, and as everywhere in Blockbench +x is on the left of the picture. First call: three to five options with outlines that differ. You get them drawn in colour, as black outlines and at the size of an inventory slot, with the judgement of a second pair of eyes. Later calls: only the best one, redrawn richer, as often as you like; with take it becomes the picture that the model is made from.\nReady: smooth(points, parts) for curves, sweep(points, [width, .., width]) for a fang, horn, crack or handle along a curve, mirrored(half) for what is the same on both sides, disc([x, y], radius), shrink(outline, d) for a rim, mix(a, b, k).",
            "inputSchema": { "type": "object", "required": ["code"], "additionalProperties": false, "properties": {
                "code": { "type": "string" },
                "take": { "type": "string", "description": "The name of the option that becomes the picture" },
                "library": { "type": "string", "description": "As in desk_script: put the outlines here, cover() and desk_paint use the same ones later" },
            } },
        }),
        json!({
            "name": "desk_progress", "title": "What you are at", "annotations": writes("What you are at"),
            "description": "Tells the user in a few words what you are doing now. When you begin a main part, give its name exactly as in desk_plan: the one before counts as built.",
            "inputSchema": { "type": "object", "additionalProperties": false, "properties": { "part": { "type": "string" }, "line": { "type": "string", "description": "In the user's language, everyday words: Drawing the gold lines on the axe head" } } },
        }),
        json!({
            "name": "desk_script", "title": "Calculate, and build with the result", "annotations": writes("Calculate, and build with the result"),
            "description": "Runs JavaScript: only arithmetic, no files, no network. Use it for whatever has a rule. The code is the body of a function and returns. With tool, what it returns are the arguments of that bb_ tool, which is called at once: { exact: true, cubes } for bb_build, { steps } for bb_paint; an array makes several calls, one after another. Without tool you get the value back. print(..) shows numbers, round(x, 100) rounds numbers and lists.\nReady to use, points in model pixels, each returns a list of cubes. sheet(name, bone, lineA, lineB, za, zb, { parts, outline, holes }): ground face of a blade between two lines, front and back; za, zb half the thickness along each, a number or a list from start to end. rim(name, bone, points, width, depth, { parts }): narrow band that closes an edge. plate(name, bone, outline, { z, holes }): one flat piece, cut to the pixel. facet(name, bone, [[x, y, z], ..], { thick, centre }): flat piece through corners in space, its outer side away from centre. slab(name, bone, [4 corners], thick, { centre }): solid, straight edges. solid(name, bone, a, b, [[along 0..1, radius], ..], { sides, flat }): turned or faceted body: spike [[0, 1.5], [1, 0]], crystal, ball, bell. tube(name, bone, [[x, y, z], ..], radius or list, { sides: 3 or 4, parts }). box(name, bone, centre, [w, h, d], { x, y }): x, y are its directions; one cube. claw(name, bone, [[x, y, z, width], ..], { parts, depth }), parts for each section. ring(name, bone, [x, y, z], radius, width, depth, { count, from, to }). between(name, bone, a, b, width, depth, { over, face }): one cube. cover(name, bone, outline, depth, { strip, z }): thick outline of turned cubes. shrink(outline, d); spaced(points, n); smooth(points, parts); grid(middle, bottom, scale) makes a function from [column, row] of bb_reference to the model. model.cubes and model.bones are what stands in Blockbench now ({ name, bone, from, size, pivot, rotation, inflate }), to work on what is there. For bb_paint: line(on, points, color, width), patch(on, points, color).\nlibrary: your own definitions for all later scripts. Sending one replaces the whole earlier one.",
            "inputSchema": { "type": "object", "additionalProperties": false, "properties": {
                "code": { "type": "string", "description": "const cubes = outline.map(..); return { label: 'blade edge', cubes }" },
                "tool": { "type": "string", "pattern": "^bb_", "description": "Which tool gets the result. Its own rules for arguments hold" },
                "library": { "type": "string", "description": "const between = (a, b, thick) => ({ .. });" },
            } },
        }),
        json!({
            "name": "desk_paint", "title": "Paint a surface as one thing", "annotations": writes("Paint a surface as one thing"),
            "description": "Paints like an artist who sees the whole blade and not its cubes. code is the body of a function that returns a painter: const steel = ramp('#12141f', .., '#c9d6e8'), edge = depthIn(blade), crack = path([[x, y], ..]); return (p) => crack(p).d < 0.4 ? { color: '#ffd27a', glow: true } : steel(lit(p) + (edge(p) < 1 ? 0.3 : 0)). It is asked for every visible pixel; light, grain and lines run on over all cubes by themselves. It answers '#rrggbb', 'clear' (see-through), null (stays) or { color, glow: true }.\np: x y z on the model, nx ny nz, light 0..1 (upper left front), deep 0..1 (in a nook between cubes), bone, bones, cube, face, u v (on this face), now [r, g, b, a], frame and phase 0..1 when the texture has frames.\nReady: lit(p, { rough, size }); ramp(..colors)(0..1), 0 the first; mix(a, b, k); noise(p or [a, b, c], size, seed) 0..1; path(points, { curve })(p) gives { d, t, s, side, turn }; vein(points, { color, core, width, curve })(p, '#what lies under it') a crack that glows; depthIn(outline)(p); cells(size, { stretch, seed })(p) gives { id, rim } for crystal facets, dry earth, cobble; scales(long, wide)(s, across) gives { id, tip, rim }; hash; clamp; and all of desk_script with model.cubes, model.bones.\nThe texture is laid out already. light is about 0.2 below, 0.5 to 0.8 in front, 0.95 on top; lit(p) is light less deep * 0.45.",
            "inputSchema": { "type": "object", "required": ["code"], "additionalProperties": false, "properties": {
                "code": { "type": "string" },
                "parts": { "type": "array", "items": { "type": "string" }, "description": "Bones or cubes; a bone with all bones that hang on it. Left out: everything" },
                "label": { "type": "string", "description": "Two to five words: Frost on the blade" },
                "close": { "type": "string", "description": "A bone to be shown from near as well" },
                "library": { "type": "string", "description": "As in desk_script: outlines, colours and functions kept for later calls" },
            } },
        }),
        json!({
            "name": "desk_look", "title": "Look at the model", "annotations": { "title": "Look at the model", "readOnlyHint": true, "openWorldHint": false },
            "description": "Shows the model as the second pair of eyes will see it: in the shape stage clay with shadows in nooks and a line at every edge, later the paint in the light of the game, with everything that glows. Use it instead of bb_look, often, and near: with parts the picture is filled by these parts.",
            "inputSchema": { "type": "object", "additionalProperties": false, "properties": {
                "from": { "type": "array", "maxItems": 6, "items": { "anyOf": [{ "type": "string", "enum": ["front", "angle", "side", "back", "other_angle", "other_side", "back_angle"] }, { "type": "integer" }] }, "description": "Sides, or degrees around it: 0 is the front, 90 the side. Left out: front, angle, side" },
                "pitch": { "type": "integer", "description": "Degrees from above, 10 if left out, negative from below" },
                "parts": { "type": "array", "items": { "type": "string" }, "description": "Bones or cubes that fill the picture" },
                "moving": { "type": "boolean", "description": "Also six moments of its movement" },
            } },
        }),
        json!({
            "name": "desk_submit", "title": "Hand in a stage", "annotations": writes("Hand in a stage"),
            "description": "Hands in the current model. A second pair of eyes looks at it beside the picture and sends it back if it is weak. shape: the form is complete, seen from all sides, without paint. texture: painting is complete. animation: movement and effects are complete, or it needs none. change: the changes the user asked for are made. Look at it yourself first and repair what you see. After this call end your turn.",
            "inputSchema": { "type": "object", "required": ["stage", "summary"], "additionalProperties": false, "properties": {
                "stage": { "type": "string", "enum": ["shape", "texture", "animation", "change"] },
                "summary": { "type": "string", "description": "One short sentence to the user in their language. For animation: what moves or glows, such as: The flames flicker and the chain swings a little." },
                "parts": parts,
            } },
        }),
    ]
});

const VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

pub async fn answer(app: &App, session: &Arc<Session>, body: &Bytes) -> Response {
    let Ok(message) = serde_json::from_slice::<Value>(body) else { return StatusCode::BAD_REQUEST.into_response() };
    let (id, method) = (&message["id"], message["method"].as_str().unwrap_or(""));
    // Notices need no answer.
    if id.is_null() || method.is_empty() { return StatusCode::ACCEPTED.into_response() }
    let params = &message["params"];
    let result = match method {
        "initialize" => {
            let wanted = params["protocolVersion"].as_str().filter(|version| VERSIONS.contains(version)).unwrap_or(VERSIONS[0]);
            let mut words = format!("{INSTRUCTIONS}\n\n{}", app.tools["instructions"].as_str().unwrap_or(""));
            while words.len() > 4090 { words.pop(); }
            json!({ "protocolVersion": wanted, "capabilities": { "tools": {} }, "serverInfo": { "name": "blockbench", "title": "Blockbench", "version": env!("CARGO_PKG_VERSION") }, "instructions": words })
        }
        "ping" => json!({}),
        "tools/list" => json!({ "tools": DESK_TOOLS.iter().chain(app.tools["tools"].as_array().unwrap()).collect::<Vec<_>>() }),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or("");
            let args = params.get("arguments").filter(|args| args.is_object()).cloned().unwrap_or(json!({}));
            session.call(name, args, app.writers.contains(name)).await
        }
        _ => return Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("Unknown method {method}") } })).into_response(),
    };
    Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
}

/// One request to our own program on this computer. Small enough to do without an HTTP library.
pub async fn knock(host: &str, path: &str, key: &str, body: &str) -> std::io::Result<(u16, Vec<u8>)> {
    let mut line = TcpStream::connect(host).await?;
    line.write_all(format!("POST {path} HTTP/1.1\r\nHost: {host}\r\nAuthorization: Bearer {key}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await?;
    let mut all = vec![];
    line.read_to_end(&mut all).await?;
    let end = all.windows(4).position(|part| part == b"\r\n\r\n").ok_or(std::io::ErrorKind::InvalidData)?;
    let head = String::from_utf8_lossy(&all[..end]).to_lowercase();
    let status = head.split(' ').nth(1).and_then(|code| code.parse().ok()).ok_or(std::io::ErrorKind::InvalidData)?;
    if head.contains("transfer-encoding: chunked") { return Err(std::io::ErrorKind::Unsupported.into()) }
    Ok((status, all.split_off(end + 4)))
}

pub async fn proxy() {
    let (door, key) = (env::var("BLOCKWEBAI_DOOR").unwrap_or_default(), env::var("BLOCKWEBAI_KEY").unwrap_or_default());
    let Some((host, path)) = door.split_once('/') else {
        eprintln!("Started by BlockWebAI for an AI session, not by hand.");
        std::process::exit(2);
    };
    let (host, path, key): (Arc<str>, Arc<str>, Arc<str>) = (host.into(), format!("/{path}").into(), key.into());
    let (out, mut answers) = mpsc::unbounded_channel::<Vec<u8>>();
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(mut line) = answers.recv().await {
            line.push(b'\n');
            if stdout.write_all(&line).await.is_err() || stdout.flush().await.is_err() { break }
        }
    });
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() { continue }
        let (host, path, key, out) = (host.clone(), path.clone(), key.clone(), out.clone());
        tokio::spawn(async move {
            let problem = match knock(&host, &path, &key, &line).await {
                Ok((200, body)) => return drop(out.send(body)),
                Ok((202, _)) => return,
                Ok((401 | 403 | 404, _)) => "BlockWebAI was started anew or this model was removed. Stop here.",
                _ => "BlockWebAI does not answer, it was closed. Stop here.",
            };
            let Ok(message) = serde_json::from_str::<Value>(&line) else { return };
            if message["id"].is_null() || message["method"].is_null() { return }
            let answer = if message["method"] == "tools/call" { json!({ "jsonrpc": "2.0", "id": message["id"], "result": { "content": [{ "type": "text", "text": problem }], "isError": true } }) } else { json!({ "jsonrpc": "2.0", "id": message["id"], "error": { "code": -32000, "message": problem } }) };
            let _ = out.send(answer.to_string().into_bytes());
        });
    }
    drop(out);
    let _ = writer.await;
}
