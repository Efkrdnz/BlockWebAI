//! The AI's side. `blockwebai mcp`, started by Claude Code or Codex, passes each line on to the running program, and the
//! program answers it here.
use crate::{app::App, session::Session};
use axum::{Json, body::Bytes, http::StatusCode, response::{IntoResponse, Response}};
use serde_json::{Value, json};
use std::{env, sync::{Arc, LazyLock}};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, net::TcpStream, sync::mpsc};

/// What the AI reads first. The engine's own instructions follow; clients cut the whole at 4096 characters.
const INSTRUCTIONS: &str = "You work at the user's modelling desk. Call desk_task first: it holds the task, what the user approved and their answers. Then desk_references for their pictures and 3D files with the spots they marked. The user approves shape, texture and animation in turn: hand each in with desk_submit and end your turn, their answer comes as the next message.";

static DESK_TOOLS: LazyLock<Vec<Value>> = LazyLock::new(|| {
    let reads = |title: &str| json!({ "title": title, "readOnlyHint": true, "openWorldHint": false });
    vec![
        json!({
            "name": "desk_task", "title": "The task on the desk", "annotations": reads("The task on the desk"),
            "description": "The user's task in their own words, the stage it is in, what they approved or sent back and why, and which references lie on the desk. Call it first, and again whenever the user says that they answered.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        }),
        json!({
            "name": "desk_references", "title": "References with the user's marks", "annotations": reads("References"),
            "description": "Shows what the user laid on the desk: pictures, pixel art and 3D files, with numbered marks and the note for each mark, and a close-up of every marked spot. The file path is what bb_reference (pictures, sprites) and bb_mesh (3D files) want; a mark also gives its box in picture pixels.",
            "inputSchema": { "type": "object", "properties": { "ref": { "type": "string", "description": "Only this reference, by its id or name. Left out: all of them" } }, "additionalProperties": false },
        }),
        json!({
            "name": "desk_submit", "title": "Hand in a stage for approval", "annotations": { "title": "Hand in a stage", "readOnlyHint": false, "openWorldHint": false },
            "description": "Hands the current model to the user for approval and stops changes until they answer. shape: the form is complete, seen from all sides. The user sees it in plain clay, so no texture is needed yet. texture: painting is complete. animation: movement and effects are complete, or the task needs none and the model is finished. Look at the model yourself first (bb_look, bb_review) and fix what you see. After this call end your turn.",
            "inputSchema": {
                "type": "object", "required": ["stage", "summary"], "additionalProperties": false,
                "properties": {
                    "stage": { "type": "string", "enum": ["shape", "texture", "animation"] },
                    "summary": { "type": "string", "description": "One or two short sentences to the user in their language: what to look at, and what you decided yourself" },
                },
            },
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
                Ok((401 | 403 | 404, _)) => "The user has closed this desk or started BlockWebAI anew. Tell them, and stop.",
                _ => "BlockWebAI does not answer. Tell the user that it was closed, and stop.",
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
