//! The doors. Everything that comes in passes `guard` first: the right name in the address (so that no foreign site can
//! point its own name here), the right origin (so that no foreign page can talk to us), and a cookie or a key.
use crate::lang::t;
use crate::{app::{App, Client, Open}, devices::Device, door, frame, mcp, studio, util::{Answer, same, say}};
use axum::{Json, Router, body::Bytes, extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Path, Query, Request, State, WebSocketUpgrade, ws::{Message, WebSocket}}, http::{HeaderMap, HeaderValue, Method, StatusCode, header, request::Parts}, middleware::{self, Next}, response::{IntoResponse, Response}, routing::{get, post}};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{net::{IpAddr, Ipv4Addr, SocketAddr}, sync::Arc};
use tokio::{net::TcpListener, sync::{Notify, mpsc}};

include!(concat!(env!("OUT_DIR"), "/files.rs"));

pub fn file(name: &str) -> Option<(bool, &'static [u8])> {
    FILES.binary_search_by(|(known, ..)| (*known).cmp(name)).ok().map(|at| (FILES[at].1, FILES[at].2))
}
fn mime(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8", "js" | "mjs" => "text/javascript; charset=utf-8", "css" => "text/css; charset=utf-8", "json" => "application/json", "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml", "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "webp" => "image/webp", "gif" => "image/gif", "ico" => "image/x-icon",
        "bbmodel" => "application/json", "mp4" => "video/mp4",
        "woff2" => "font/woff2", "woff" => "font/woff", "ttf" => "font/ttf", "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

const PAGE: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: data: blob: http://*.localhost:*; frame-src 'self' http://*.localhost:*; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
/// Blockbench builds code while it runs. It gets no way out of this computer: no plugin store, no counting, no updates.
const BLOCKBENCH: &str = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob: ws:; worker-src 'self' blob:; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
/// What the user dropped on the desk is shown and never run, also when it is an SVG with a script in it.
const DROPPED: &str = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
const COOKIE: &str = "blockwebai";

/// Which door a request came through.
#[derive(Clone, Copy)]
enum Side { Here, Network(Ipv4Addr) }
#[derive(Clone)]
struct Door {
    app: Arc<App>,
    side: Side,
}
impl Door {
    fn here(&self) -> bool {
        matches!(self.side, Side::Here)
    }
}
#[derive(Clone, Copy, PartialEq)]
enum Name { Main, Session }

fn text(status: StatusCode, words: impl Into<String>) -> Response {
    (status, words.into()).into_response()
}

async fn guard(State(door): State<Door>, ConnectInfo(from): ConnectInfo<SocketAddr>, request: Request, next: Next) -> Response {
    let near = match (door.side, from.ip()) {
        (Side::Here, ip) => ip.is_loopback(),
        // A line that was open before the network was closed ends here too.
        (Side::Network(own), IpAddr::V4(ip)) => ip.is_private() && door.app.network.lock().unwrap().iter().any(|open| open.address == own),
        _ => false,
    };
    let host = request.headers().get(header::HOST).and_then(|host| host.to_str().ok()).unwrap_or("").to_string();
    let bare = host.strip_suffix(&format!(":{}", door.app.port)).unwrap_or("");
    let name = match door.side {
        Side::Here if ["127.0.0.1", "localhost"].contains(&bare) => Some(Name::Main),
        Side::Here if bare.strip_suffix(".localhost").is_some_and(|letter| letter.len() == 1 && ("a"..="h").contains(&letter)) => Some(Name::Session),
        Side::Network(ip) if bare == ip.to_string() => Some(Name::Main),
        _ => None,
    };
    let (true, Some(name)) = (near, name) else { return text(StatusCode::MISDIRECTED_REQUEST, t("error.address")) };
    let path = request.uri().path().to_string();
    let frames = path == "/ping" || path == "/frame" || path.starts_with("/bb/") || path.starts_with("/fs/") || path.starts_with("/film/");
    if name == Name::Session && !frames { return text(StatusCode::NOT_FOUND, "") }
    // A browser names the page a request comes from. The AI's line comes from no page.
    let origin = request.headers().get(header::ORIGIN).map(|origin| origin.as_bytes() == format!("http://{host}").as_bytes());
    let program = path.starts_with("/mcp/") || path == "/again";
    let acts = request.method() != Method::GET || path == "/ws" || path == "/frame" || path.ends_with("/line");
    let fits = if program { origin.is_none() && door.here() } else { origin.unwrap_or(!acts) || path == "/ping" };
    if !fits { return text(StatusCode::FORBIDDEN, t("error.otherPage")) }
    let mut answer = next.run(request).await;
    let headers = answer.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    if !headers.contains_key(header::CACHE_CONTROL) { headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store")); }
    if !headers.contains_key(header::CONTENT_SECURITY_POLICY) { headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'")); }
    answer
}

/// Somebody who has been let in.
struct Known(Device);
impl FromRequestParts<Door> for Known {
    type Rejection = Response;
    async fn from_request_parts(parts: &mut Parts, door: &Door) -> Result<Self, Response> {
        device(&parts.headers, door).map(Known).ok_or_else(|| text(StatusCode::UNAUTHORIZED, t("error.connectFirst")))
    }
}
fn device(headers: &HeaderMap, door: &Door) -> Option<Device> {
    let cookies = headers.get_all(header::COOKIE).iter().filter_map(|value| value.to_str().ok()).flat_map(|all| all.split(';'));
    // Cookies know no ports: another program on this address may have left one with our name.
    cookies.filter_map(|pair| pair.trim().strip_prefix(COOKIE)?.strip_prefix('=')).take(4).find_map(|cookie| door.app.devices.known(cookie, door.here()))
}
fn bearer(headers: &HeaderMap) -> &str {
    headers.get(header::AUTHORIZATION).and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer ")).unwrap_or("")
}
fn let_in(cookie: &str) -> Response {
    ([(header::SET_COOKIE, format!("{COOKIE}={cookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000"))], "").into_response()
}

fn built_in(name: &str, headers: &HeaderMap, policy: String) -> Response {
    let Some((packed, data)) = file(name) else { return StatusCode::NOT_FOUND.into_response() };
    let tag = concat!("\"", env!("BUILD"), "\"");
    let shared = [(header::ETAG, HeaderValue::from_static(tag)), (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")), (header::CONTENT_SECURITY_POLICY, HeaderValue::from_str(&policy).unwrap())];
    if headers.get(header::IF_NONE_MATCH).is_some_and(|known| known == tag) { return (StatusCode::NOT_MODIFIED, shared).into_response() }
    let mut answer = (shared, [(header::CONTENT_TYPE, mime(name))], data).into_response();
    if packed { answer.headers_mut().insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip")); }
    answer
}
async fn page(headers: HeaderMap) -> Response {
    built_in("ui/index.html", &headers, PAGE.into())
}
async fn page_file(Path(name): Path<String>, headers: HeaderMap) -> Response {
    built_in(&format!("ui/{name}"), &headers, PAGE.into())
}
async fn blockbench(State(door): State<Door>, Path(name): Path<String>, headers: HeaderMap) -> Response {
    let port = door.app.port;
    built_in(&format!("bb/{name}"), &headers, format!("{BLOCKBENCH}; frame-ancestors 'self' http://127.0.0.1:{port} http://localhost:{port}"))
}

async fn me(State(door): State<Door>, headers: HeaderMap) -> Json<Value> {
    let device = device(&headers, &door);
    Json(json!({ "in": device.is_some(), "local": door.here(), "language": crate::lang::code(), "name": device.map(|device| device.name) }))
}
#[derive(Deserialize)]
struct Enter { key: String }
async fn enter(State(door): State<Door>, Json(Enter { key }): Json<Enter>) -> Response {
    match door.here().then(|| door.app.devices.enter(&key)).flatten() {
        Some(cookie) => let_in(&cookie),
        None => text(StatusCode::FORBIDDEN, t("error.oldKey")),
    }
}
#[derive(Deserialize)]
struct Pair { code: String, name: String }
async fn pair(State(door): State<Door>, Json(Pair { code, name }): Json<Pair>) -> Response {
    match door.app.devices.pair(code.trim(), &name) {
        Ok(cookie) => {
            door.app.refresh();
            let_in(&cookie)
        }
        Err(problem) => text(StatusCode::FORBIDDEN, problem),
    }
}
/// A second start of the program, which asks the first one for a new window.
async fn again(State(door): State<Door>, headers: HeaderMap) -> Response {
    if !same(bearer(&headers), &door.app.secret) { return StatusCode::FORBIDDEN.into_response() }
    door.app.devices.key().into_response()
}

#[derive(Deserialize)]
struct New {
    file: String,
    #[serde(default)]
    wish: String,
    #[serde(default)]
    quick: bool,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    way: String,
    /// A model that waits for a picture.
    #[serde(default, rename = "for")]
    of: String,
}
/// One picture or 3D file is one model.
async fn begin(State(door): State<Door>, _: Known, Query(New { file, wish, quick, kind, way, of }): Query<New>, body: Bytes) -> Response {
    if !of.is_empty() {
        return match door.app.picture_for(&of, &file, &body) { Ok(()) => Json(json!({ "id": of })).into_response(), Err(problem) => (StatusCode::BAD_REQUEST, problem).into_response() };
    }
    let name = file.rsplit(['/', '\\']).next().unwrap_or("").rsplit_once('.').map_or(file.as_str(), |(stem, _)| stem).replace(['-', '_'], " ");
    let name: String = name.trim().chars().take(40).collect();
    let mut letters = name.chars();
    let name: String = letters.next().into_iter().flat_map(char::to_uppercase).chain(letters).collect();
    if file.to_lowercase().ends_with(".bbmodel") {
        return match studio::bring_in(&door.app, if name.is_empty() { "Model" } else { &name }, &body) { Ok(id) => Json(json!({ "id": id })).into_response(), Err(problem) => (StatusCode::BAD_REQUEST, problem).into_response() };
    }
    match door.app.begin(if name.is_empty() { "Model" } else { &name }, Some((&file, &body)), "", &wish, Some(quick), (&kind, &way)) {
        Ok(id) => Json(json!({ "id": id })).into_response(),
        Err(problem) => (StatusCode::BAD_REQUEST, problem).into_response(),
    }
}
async fn desk_file(State(door): State<Door>, _: Known, Path(address): Path<String>, headers: HeaderMap) -> Response {
    if address.ends_with(".mp4") { return film(&door, &address, &headers).await }
    let Some(data) = door::below(&door.app.home.join("desks"), &address).ok().and_then(|path| std::fs::read(path).ok()) else { return StatusCode::NOT_FOUND.into_response() };
    // Named by a fresh number each, so they never change. Marked pictures do.
    let keep = if address.contains("/history/") { "private, max-age=86400" } else { "no-cache" };
    ([(header::CONTENT_TYPE, mime(&address)), (header::CACHE_CONTROL, keep), (header::CONTENT_SECURITY_POLICY, DROPPED)], data).into_response()
}
/// A player asks for a film piece by piece, and Safari plays nothing else.
async fn film(door: &Door, address: &str, headers: &HeaderMap) -> Response {
    let Ok(path) = door::below(&door.app.home.join("desks"), address) else { return StatusCode::NOT_FOUND.into_response() };
    let wanted = headers.get(header::RANGE).and_then(|range| range.to_str().ok()).and_then(|range| range.strip_prefix("bytes=")?.split_once('-')).map(|(from, to)| (from.parse::<u64>().ok(), to.parse::<u64>().ok()));
    let read = tokio::task::spawn_blocking(move || -> std::io::Result<(Vec<u8>, u64, u64, u64)> {
        use std::io::{Read, Seek, SeekFrom};
        let mut file = std::fs::File::open(path)?;
        let whole = file.metadata()?.len();
        let (from, to) = match wanted {
            Some((Some(from), to)) => (from, to.unwrap_or(from + (4 << 20) - 1)),
            Some((None, Some(last))) => (whole.saturating_sub(last), whole),
            _ => (0, whole),
        };
        let to = to.min(whole.saturating_sub(1));
        if from > to { return Ok((vec![], from, to, whole)) }
        file.seek(SeekFrom::Start(from))?;
        let mut data = vec![0; (to - from + 1) as usize];
        file.read_exact(&mut data)?;
        Ok((data, from, to, whole))
    }).await;
    let Ok(Ok((data, from, to, whole))) = read else { return StatusCode::NOT_FOUND.into_response() };
    if data.is_empty() { return (StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{whole}"))]).into_response() }
    let shared = [(header::CONTENT_TYPE, "video/mp4".to_string()), (header::ACCEPT_RANGES, "bytes".into()), (header::CACHE_CONTROL, "private, max-age=86400".into())];
    if wanted.is_none() { return (shared, data).into_response() }
    (StatusCode::PARTIAL_CONTENT, shared, [(header::CONTENT_RANGE, format!("bytes {from}-{to}/{whole}"))], data).into_response()
}
fn download(name: &str, ending: &str, data: Vec<u8>) -> Response {
    let name: String = format!("{name}{ending}").bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    ([(header::CONTENT_TYPE, "application/octet-stream".into()), (header::CONTENT_DISPOSITION, format!("attachment; filename=\"model{ending}\"; filename*=UTF-8''{name}"))], data).into_response()
}
/// The version the user looks at, for Blockbench.
async fn model(State(door): State<Door>, _: Known, Path(id): Path<String>) -> Response {
    let Ok(session) = door.app.at(&id) else { return StatusCode::NOT_FOUND.into_response() };
    let content = session.current().and_then(|n| session.version(n).ok());
    match content { Some(content) => download(&door.app.name_of(&session).unwrap_or_default(), ".bbmodel", content.into_bytes()), None => text(StatusCode::NOT_FOUND, t("error.noModel")) }
}
/// The files for the game, for whoever has no mod on this computer or sits at a phone.
async fn game_files(State(door): State<Door>, _: Known, Path(id): Path<String>) -> Response {
    match door.app.packed(&id).await {
        Ok((name, zip)) => download(&name, ".zip", zip),
        Err(problem) => text(StatusCode::BAD_REQUEST, problem),
    }
}

#[derive(Deserialize)]
struct Key { key: String }
async fn frame_line(State(door): State<Door>, Query(Key { key }): Query<Key>, upgrade: WebSocketUpgrade) -> Response {
    if !door.app.sessions.lock().unwrap().values().any(|session| session.hosting(&key)) { return StatusCode::FORBIDDEN.into_response() }
    upgrade.max_message_size(256 << 20).max_frame_size(256 << 20).on_upgrade(move |socket| frame::serve(door.app, socket, key))
}
#[derive(Deserialize)]
struct Place { path: String, to: Option<String> }
async fn files(State(door): State<Door>, Path((key, what)): Path<(String, String)>, Query(Place { path, to }): Query<Place>, body: Bytes) -> Response {
    let session = door.app.sessions.lock().unwrap().values().find(|session| session.hosting(&key)).cloned();
    let Some(roots) = session.and_then(|session| session.open_roots()) else { return StatusCode::FORBIDDEN.into_response() };
    tokio::task::spawn_blocking(move || door::serve(&what, &path, to.as_deref(), body, &roots)).await.unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
async fn ai_line(State(door): State<Door>, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> Response {
    let session = door.app.at(&id).ok();
    let Some(session) = session.filter(|session| same(&session.key, bearer(&headers))) else { return StatusCode::FORBIDDEN.into_response() };
    mcp::answer(&door.app, &session, &body).await
}

// ---- a page that films, see film.rs

fn room(door: &Door, key: &str) -> Option<Arc<crate::film::Room>> {
    door.here().then(|| door.app.rooms.lock().unwrap().iter().find(|(known, _)| same(known, key)).map(|(_, room)| room.clone())).flatten()
}
async fn film_line(State(door): State<Door>, Path(key): Path<String>, upgrade: WebSocketUpgrade) -> Response {
    let Some(room) = room(&door, &key) else { return StatusCode::FORBIDDEN.into_response() };
    upgrade.max_message_size(64 << 20).max_frame_size(64 << 20).on_upgrade(move |socket| room.serve(socket))
}
#[derive(Deserialize)]
struct Piece { #[serde(default)] n: u32, #[serde(default)] hold: u32 }
async fn film_part(State(door): State<Door>, Path((key, what)): Path<(String, String)>, Query(Piece { n, hold }): Query<Piece>, body: Bytes) -> Response {
    let Some(room) = room(&door, &key) else { return StatusCode::FORBIDDEN.into_response() };
    match what.as_str() {
        "part" => room.keep(n, body.to_vec()),
        "said" => room.hear(&String::from_utf8_lossy(&body)),
        "picture" => if !room.picture(&body, hold).await { return StatusCode::GONE.into_response() },
        _ => return StatusCode::NOT_FOUND.into_response(),
    }
    StatusCode::NO_CONTENT.into_response()
}

#[derive(Deserialize)]
struct Looks {
    /// Looks on only: no Blockbench is ever opened here.
    #[serde(default)]
    only: bool,
}
async fn line(State(door): State<Door>, Known(device): Known, Query(looks): Query<Looks>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.max_message_size(64 << 20).max_frame_size(64 << 20).on_upgrade(move |socket| talk(door.app, device, looks.only, socket))
}
const BEAT: std::time::Duration = std::time::Duration::from_secs(15);
/// One window, from hello to goodbye.
async fn talk(app: Arc<App>, device: Device, only_looks: bool, socket: WebSocket) {
    let page = App::page_name();
    let (mut to, mut from) = socket.split();
    let (out, mut outgoing) = mpsc::unbounded_channel::<String>();
    let end = Arc::new(Notify::new());
    let _ = out.send(json!({ "event": "hello", "data": { "page": page, "device": { "id": device.id, "name": device.name, "local": device.local, "type": device.types } } }).to_string());
    app.clients.lock().unwrap().insert(page.clone(), Client { device: device.clone(), only_looks, out: out.clone(), end: end.clone(), since: crate::util::now() });
    let writer = tokio::spawn(async move {
        // A sign of life in both directions: a line can be dead without either end hearing of it.
        let mut beat = tokio::time::interval(BEAT);
        loop {
            let sent = tokio::select! {
                text = outgoing.recv() => match text { Some(text) => to.send(Message::Text(text.into())).await, None => break },
                _ = beat.tick() => match to.send(Message::Text(r#"{"event":"beat"}"#.into())).await { Ok(()) => to.send(Message::Ping(Bytes::new())).await, problem => problem },
            };
            if sent.is_err() { break }
        }
    });
    loop {
        let message = tokio::select! {
            message = from.next() => message,
            () = end.notified() => break,
            () = tokio::time::sleep(BEAT * 5) => break,
        };
        let text = match message {
            Some(Ok(Message::Text(text))) => text,
            Some(Ok(Message::Close(_)) | Err(_)) | None => break,
            _ => continue,
        };
        let Ok(question) = serde_json::from_str::<Value>(&text) else { continue };
        let (id, act) = (question["id"].clone(), question["act"].as_str().unwrap_or("").to_string());
        let answer = move |result: Answer| match result {
            Ok(value) => json!({ "id": id, "value": value }).to_string(),
            Err(problem) => json!({ "id": id, "error": problem }).to_string(),
        };
        if act == "terminalScreen" {
            // Put in line under the terminal's lock: news before it are in it, news after it come after it.
            match app.terminal(question["args"][0].as_str().unwrap_or("")) {
                Ok(terminal) => {
                    let terminal = terminal.lock().unwrap();
                    let _ = out.send(answer(Ok(terminal.screen.as_str().into())));
                }
                Err(_) => drop(out.send(answer(Ok("".into())))),
            }
        } else if act == "state" {
            // In line with the news, or an older answer would come after a newer one.
            let _ = out.send(answer(Ok(app.state())));
        } else if act == "terminalInput" {
            // Letters stay in the order they were typed.
            let _ = out.send(answer(app.act(&device, &act, &question["args"]).await));
        } else {
            let (app, device, out) = (app.clone(), device.clone(), out.clone());
            tokio::spawn(async move { out.send(answer(app.act(&device, &act, &question["args"]).await)) });
        }
    }
    app.left(&page);
    writer.abort();
}

fn router(door: Door) -> Router {
    Router::new()
        .route("/", get(page))
        .route("/{name}", get(page_file))
        .route("/bb/{*name}", get(blockbench))
        .route("/ping", get(|| async { "" }))
        .route("/api/me", get(me))
        .route("/api/enter", post(enter))
        .route("/api/pair", post(pair))
        .route("/api/new", post(begin))
        .route("/api/model/{id}", get(model))
        .route("/api/files/{id}", get(game_files))
        .route("/desk/{*address}", get(desk_file))
        .route("/ws", get(line))
        .route("/frame", get(frame_line))
        .route("/fs/{key}/{what}", post(files))
        .route("/film/{key}/line", get(film_line))
        .route("/film/{key}/{what}", post(film_part))
        .route("/mcp/{id}", post(ai_line))
        .route("/again", post(again))
        .layer(DefaultBodyLimit::max(256 << 20))
        .layer(middleware::from_fn_with_state(door.clone(), guard))
        .with_state(door)
}

pub async fn serve_here(app: Arc<App>, listener: TcpListener) {
    let door = Door { app, side: Side::Here };
    let _ = axum::serve(listener, router(door).into_make_service_with_connect_info::<SocketAddr>()).await;
}

/// The home network's addresses of this computer, the likeliest first. Never one that the internet can reach.
fn addresses() -> Vec<Ipv4Addr> {
    let mut found: Vec<(u8, Ipv4Addr)> = if_addrs::get_if_addrs().into_iter().flatten().filter_map(|card| {
        let IpAddr::V4(ip) = card.ip() else { return None };
        if !ip.is_private() { return None }
        let name = card.name.to_lowercase();
        let made_up = ["docker", "veth", "vethernet", "br-", "virbr", "vmnet", "vbox", "virtualbox", "vmware", "tun", "tap", "wsl", "zt", "tailscale", "wg"].iter().any(|word| name.starts_with(word) || (word.len() > 4 && name.contains(word)));
        if made_up { return None }
        Some((match ip.octets()[0] { 192 => 0, 10 => 1, _ => 2 }, ip))
    }).collect();
    found.sort();
    found.dedup();
    found.into_iter().map(|(_, ip)| ip).collect()
}
pub fn address(app: &App) -> Option<String> {
    app.network.lock().unwrap().first().map(|open| format!("http://{}:{}", open.address, app.port))
}
pub async fn open_network(app: &Arc<App>) -> Answer<()> {
    close_network(app);
    let all = addresses();
    if all.is_empty() { return Err(t("error.noNetwork")) }
    let mut trouble = None;
    for ip in all {
        let listener = match TcpListener::bind((ip, app.port)).await {
            Ok(listener) => listener,
            Err(error) => {
                trouble = Some(say(t("error.network"))(error));
                continue;
            }
        };
        let stop = Arc::new(Notify::new());
        app.network.lock().unwrap().push(Open { address: ip, stop: stop.clone() });
        let door = Door { app: app.clone(), side: Side::Network(ip) };
        tokio::spawn(async move {
            let server = axum::serve(listener, router(door).into_make_service_with_connect_info::<SocketAddr>());
            tokio::select! { _ = server => {}, () = stop.notified() => {} }
        });
    }
    match trouble {
        Some(problem) if app.network.lock().unwrap().is_empty() => Err(problem),
        _ => Ok(()),
    }
}
pub fn close_network(app: &App) {
    app.devices.no_code();
    for open in app.network.lock().unwrap().drain(..) { open.stop.notify_one() }
    // The door is shut, and those who are inside go too.
    for client in app.clients.lock().unwrap().values().filter(|client| !client.device.local) { client.end.notify_one() }
}
