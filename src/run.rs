//! Leads every model from its picture to the end without anybody pressing anything: starts what has room, lets a second
//! pair of eyes look at each stage, sends back what is weak, and goes on where it was after a break.
use crate::{ai, app::App, claude::{self, Trouble, Turn, words}, codex, craft, lang, session::{PAPER, Session, Submission, add_line}, store::{KINDS, STAGES, rank}, util::{from_url, now, to_base64}};
use serde_json::{Value, json};
use std::{sync::{Arc, atomic::Ordering::SeqCst}, time::Duration};
use tokio::time::{sleep, timeout};

/// Why a run has come to its end before the model has.
enum End {
    Trouble(Trouble),
    /// Only this model is concerned: '@key' or words.
    Problem(String),
}

/// A conversation with whichever program the user has.
enum Talk {
    Claude(claude::Talk),
    Codex(codex::Talk),
}
impl Talk {
    /// `before` is the conversation to go on with. One that was held with the other program begins anew.
    fn start(app: &App, session: Option<&Session>, before: &str) -> Result<Talk, End> {
        let codex = before.strip_prefix("codex:");
        if app.maker() == "codex" { codex::Talk::start(app, session, codex.unwrap_or("")).map(Talk::Codex) } else { claude::Talk::start(app, session, if codex.is_some() { "" } else { before }).map(Talk::Claude) }.map_err(End::Problem)
    }
    async fn say(&mut self, content: Vec<Value>) {
        match self { Talk::Claude(talk) => talk.say(content).await, Talk::Codex(talk) => talk.say(content).await }
    }
    async fn turn(&mut self, session: Option<&Session>) -> Turn {
        match self { Talk::Claude(talk) => talk.turn(session).await, Talk::Codex(talk) => talk.turn(session).await }
    }
}

/// How often the second look may send a stage back.
fn rounds(stage: &str) -> u32 {
    if stage == "shape" || stage == "texture" { 3 } else { 2 }
}

/// Goes round whenever something has changed, and every few seconds.
pub async fn lead(app: Arc<App>) {
    let mut asked = "";
    let mut away = 0;
    loop {
        let _ = timeout(Duration::from_secs(4), app.stirred.notified()).await;
        // Without a window there is no Blockbench. Reloading the page takes a moment; closing it stops the work until it is
        // opened again, and nothing is spent meanwhile.
        away = if app.window().is_some() { 0 } else { away + 1 };
        if away > 0 {
            if away > 7 { for session in app.all() { session.halt.notify_waiters() } }
            continue;
        }
        // A new version is about to take over, and goes on with what waits.
        if app.update.holds() { continue }
        let all = app.all();
        let state = |session: &Arc<Session>| session.job(|job| job.state.clone()).unwrap_or_default();
        if !all.iter().any(|session| ["waiting", "making", "fixing"].contains(&state(session).as_str())) { continue }
        let maker = app.maker();
        let signed_in = || async { tokio::task::spawn_blocking(move || ai::signed_in(maker)).await.ok().flatten() };
        if let Some(trouble) = app.trouble() {
            let over = match trouble.kind {
                "signin" => signed_in().await == Some(true),
                "missing" => ai::find(maker).is_some(),
                "old" => ai::too_old(maker).is_none() && ai::version_of(maker).is_some_and(|version| version != trouble.text),
                _ => trouble.until > 0 && trouble.until < now(),
            };
            if !over { continue }
            app.set_trouble(None);
        }
        if ai::find(maker).is_none() {
            app.set_trouble(Some(Trouble::new("missing", "", 0)));
            continue;
        }
        if let Some(version) = ai::too_old(maker).filter(|version| !app.old_is_fine(version)) {
            app.set_trouble(Some(Trouble::new("old", version, 0)));
            continue;
        }
        // Once before the first start. Later a failed answer says so itself.
        if asked != maker {
            asked = maker;
            if signed_in().await == Some(false) {
                asked = "";
                app.set_trouble(Some(Trouble::new("signin", "", 0)));
                continue;
            }
        }
        let mut making = all.iter().filter(|session| state(session) == "making").count();
        let mut line: Vec<_> = all.iter().filter(|session| state(session) == "waiting").cloned().collect();
        line.sort_by_key(|session| session.job(|job| job.queued).unwrap_or(0));
        for session in line {
            if making >= app.many() { break }
            making += 1;
            session.set(|work| {
                work.job.state = "making".into();
                if work.job.began == 0 { work.job.began = now() }
            });
        }
        // What the user has asked to change does not wait behind models that take their time.
        for session in all.iter().filter(|session| ["making", "fixing"].contains(&state(session).as_str())) {
            if !session.running.swap(true, SeqCst) { tokio::spawn(work(session.clone())); }
        }
    }
}

/// One stretch of work on one model, until it is finished, stopped, or something is in the way.
async fn work(session: Arc<Session>) {
    let result = tokio::select! {
        result = steps(&session) => result,
        () = session.halt.notified() => Ok(()),
    };
    session.take_submission();
    session.checking(false);
    match result {
        Ok(()) => {}
        // It keeps its state and goes on by itself when the trouble is over.
        Err(End::Trouble(trouble)) => session.app.set_trouble(Some(trouble)),
        Err(End::Problem(problem)) => session.set(|work| {
            work.job.state = if work.job.finished { "done" } else { "stopped" }.into();
            work.job.problem = problem;
        }),
    }
    session.running.store(false, SeqCst);
    session.changed();
    session.app.stirred.notify_one();
}

async fn steps(session: &Arc<Session>) -> Result<(), End> {
    let _hold = session.hold();
    session.ready().await.map_err(End::Problem)?;
    session.write_guide().map_err(End::Problem)?;
    session.set(|work| work.job.problem.clear());
    let finished = session.job(|job| job.finished).map_err(End::Problem)?;
    if !finished { read(session).await? }
    // A change begins from the version that the user was looking at, whatever Blockbench still holds.
    if finished && session.job(|job| job.talk.is_empty()).map_err(End::Problem)? { session.bench().await.map_err(End::Problem)? }
    session.settle_way().await;
    session.write_guide().map_err(End::Problem)?;
    // A model from before the desk laid out textures itself: its paint moves into a layout that has room for new parts.
    if finished && !session.on_grid() && !session.by_file() { let _ = session.act("unwrap", json!([{ "adopt": true }])).await; }
    // What it looked like before a change, for the second look.
    let before = if finished { sides(session, &[0, 35, 180]).await } else { vec![] };
    let (mut lost, mut busy) = (0, 0);
    loop {
        let talk_before = session.job(|job| job.talk.clone()).map_err(End::Problem)?;
        let mut talk = Talk::start(&session.app, Some(session), &talk_before)?;
        if talk_before.is_empty() { session.unread_pages() }
        let mut next = opening(session, !talk_before.is_empty());
        let mut idle = 0;
        loop {
            talk.say(vec![words(next)]).await;
            match talk.turn(Some(session)).await {
                Turn::Done(_) => {
                    (lost, busy) = (0, 0);
                    match session.take_submission() {
                        Some(handed_in) => {
                            idle = 0;
                            match judge(session, &handed_in, &before).await? {
                                Some(answer) => next = answer,
                                None => return Ok(()),
                            }
                        }
                        None => {
                            idle += 1;
                            if idle > 4 { return Err(End::Problem("@problem.stuck".into())) }
                            next = "Nobody answers questions here: decide yourself and go on. When the stage is complete, hand it in with desk_submit.".into();
                        }
                    }
                }
                Turn::Trouble(trouble) if trouble.kind == "busy" && busy < 5 => {
                    busy += 1;
                    sleep(Duration::from_secs(20 * busy)).await;
                    break;
                }
                Turn::Trouble(trouble) => return Err(End::Trouble(trouble)),
                Turn::Lost(last) => {
                    lost += 1;
                    if lost > 3 { return Err(End::Problem(if last.is_empty() { "@problem.lost".into() } else { last })) }
                    // This conversation cannot be gone on with. A new one finds everything on the desk.
                    if lost > 1 || last.contains("No conversation") || last.contains("no rollout") { let _ = session.job(|job| job.talk.clear()); }
                    sleep(Duration::from_secs(2)).await;
                    break;
                }
            }
        }
    }
}

/// What did the user really ask for? Several things become several models, and what nobody can know from words is asked for
/// instead of made up.
async fn read(session: &Arc<Session>) -> Result<(), End> {
    let (brief, kind, planned, pictures, read, began) = session.desk(|desk| (desk.data.brief.trim().to_string(), desk.work(&session.slot).job.made.kind.clone(), { let work = desk.work(&session.slot); work.stage != "shape" || !work.job.plan.is_empty() }, desk.data.refs.iter().filter(|item| item.kind == "picture").map(|item| item.name.clone()).collect::<Vec<_>>(), desk.work(&session.slot).job.read, !desk.work(&session.slot).job.talk.is_empty())).map_err(End::Problem)?;
    // What is known about a model decides how it is built and which tools the AI gets, so it is settled before the first word.
    if read > 1 || began || planned || (brief.is_empty() && (!kind.is_empty() || pictures.is_empty())) { return Ok(()) }
    let typed = if brief.is_empty() { "(nothing typed: make what the picture shows)" } else { &brief };
    let mut content: Vec<Value> = pictures.iter().take(2).filter_map(|name| session.picture(name)).map(|part| message_picture(&part)).collect();
    let blind = if !pictures.is_empty() { "The customer's picture is above. Say in each brief which thing in the picture it is, and where it stands there." } else if read == 1 { "They were asked for a picture and have none: unseen is null, and the briefs keep to what the words say." } else { "There is no picture." };
    content.push(words(format!(r#"A customer has typed this into a program that makes one Minecraft model at a time (a weapon, tool, block, creature or armour):
"{typed}"
{blind}

Answer with nothing but this JSON:
{{"things": [{{"name": "two or three words, in {language}", "brief": "what to make, in the customer's own language", "kind": "item, block, creature or armor"}}], "unseen": null}}

things: one entry for each separate object that they want. One object, or a set that is worn or held as one: one entry. A plural without a number ("weapons"): three that differ in kind and belong together. Eight at most. A brief repeats everything the customer said that concerns this object (style, detail, colours, names, where it comes from) and invents nothing, except which kind of thing each is when they left that open. kind: item is everything held, weapons and tools; block is placed in the world; creature is anything that lives or moves by itself; armor is worn.
unseen: what they point at that cannot be known from these words, in their own words and language, such as "this episode", "my character", "the sword in the video". A famous thing that you know well by sight is not unseen. Usually it is null."#, language = lang::name())));
    let mut talk = Talk::start(&session.app, None, "")?;
    talk.say(content).await;
    let answer = match talk.turn(None).await {
        Turn::Done(answer) => claude::object(&answer).unwrap_or_default(),
        Turn::Trouble(trouble) if trouble.kind != "busy" => return Err(End::Trouble(trouble)),
        // Not worth stopping for: then it is one thing, as typed.
        _ => Value::Null,
    };
    if read == 0 && pictures.is_empty() && let Some(unseen) = answer["unseen"].as_str().map(str::trim).filter(|unseen| !unseen.is_empty()) {
        let _ = session.job(|job| job.read = 1);
        return Err(End::Problem(format!("@problem.unseen|{}", unseen.chars().take(60).collect::<String>())));
    }
    let word = |thing: &Value, name: &str, most: usize| thing[name].as_str().unwrap_or("").trim().chars().take(most).collect::<String>();
    if kind.is_empty() && let Some(kind) = answer["things"][0]["kind"].as_str().filter(|kind| KINDS.contains(kind)) {
        session.set(|work| { work.job.made.kind = kind.into(); work.job.made.settle() });
        session.write_guide().map_err(End::Problem)?;
    }
    let things: Vec<(String, String)> = answer["things"].as_array().into_iter().flatten().take(8).map(|thing| (word(thing, "name", 40), word(thing, "brief", 4000))).filter(|(name, brief)| !name.is_empty() && !brief.is_empty()).collect();
    let _ = session.job(|job| job.read = 2);
    if things.len() > 1 && !brief.is_empty() {
        let (name, brief) = &things[0];
        session.desk(|desk| {
            desk.data.brief = brief.clone();
            if !desk.work(&session.slot).job.named { desk.data.name = name.clone() }
        }).map_err(End::Problem)?;
        for (name, brief) in &things[1..] { session.app.beside(session, name, brief).map_err(End::Problem)?; }
    }
    session.set(|_| {});
    Ok(())
}

/// The first message of a conversation, or the one with which it goes on after a break.
fn opening(session: &Session, again: bool) -> String {
    let (stage, finished, changes) = session.work(|work| (work.stage.clone(), work.job.finished, work.job.changes.iter().map(|change| format!("- {}", change.wish)).collect::<Vec<_>>().join("\n"))).unwrap_or_default();
    if finished && session.by_file() { return format!("The weapon is finished, and the user wants it changed:\n{changes}\nRead desk_task and weapon.py (desk_file without text). Change exactly this, so that it is seen at first glance, and keep everything else as it is. Look at it, then desk_submit with stage change.") }
    if finished { return format!("The model in Blockbench is finished, and the user wants it changed:\n{changes}\nRead desk_task, look at the model (bb_context, desk_look), change exactly this so that the user sees it at first glance, and keep everything else as it is, texture and movement included. A little thicker or thinner: bb_edit with inflate, which keeps the paint (size would stretch it). Clearly thicker, longer or smoother: work out the part's cubes anew in desk_script from model.cubes, with tips as sharp and curves as smooth as before, and paint that part again, cleaner than it was if it was speckled. Move neighbours of the same part a little where they would run into each other. Then desk_submit with stage change.") }
    if !changes.is_empty() { return format!("The user has looked at the {stage} and wants it changed:\n{changes}\nChange this, keep the rest, and hand the {stage} in again.") }
    if again { return format!("Go on where you were: the {stage}. desk_task says where everything stands, bb_context what is in Blockbench.") }
    ai::START.into()
}

/// The model from some sides, as it is dressed at the moment.
async fn sides(session: &Session, yaws: &[i32]) -> Vec<Value> {
    let pictures = session.act("render", json!([{ "yaws": yaws, "pitch": 12, "size": 740, "type": "image/png", "paper": PAPER }])).await.unwrap_or_default();
    pictures.as_array().into_iter().flatten().filter_map(|url| Some(picture(&from_url(url.as_str()?)?))).collect()
}
fn picture(png: &[u8]) -> Value {
    json!({ "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": to_base64(png) } })
}
/// Three pieces from the front and three at an angle, from near.
async fn near(session: &Session) -> Vec<Value> {
    let mut all = vec![];
    for yaw in [0, 40] {
        let large = session.act("render", json!([{ "yaws": [yaw], "pitch": if yaw == 0 { 0 } else { 28 }, "size": 2000, "type": "image/png", "paper": PAPER }])).await.unwrap_or_default();
        if let Some(png) = large[0].as_str().and_then(from_url) { all.extend(pieces(&png).iter().map(|piece| picture(piece))) }
    }
    all
}
/// What the second look will see of the model, the way tools send pictures.
/// Whoever builds from a file looks closely all the time, with the kit's own pictures: for them the whole from all sides and
/// one row from near.
pub async fn sights(session: &Session) -> Vec<Value> {
    let mut all = sides(session, &[0, 40, 90, 180, 215]).await;
    all.extend(near(session).await.into_iter().skip(if session.by_file() { 3 } else { 0 }));
    all.into_iter().map(|one| json!({ "type": "image", "data": one["source"]["data"], "mimeType": one["source"]["media_type"] })).collect()
}
pub async fn moments(session: &Session) -> Vec<Value> {
    film(session).await.into_iter().map(|one| if one["type"] == "image" { json!({ "type": "image", "data": one["source"]["data"], "mimeType": one["source"]["media_type"] }) } else { one }).collect()
}
/// From the way tools send pictures to the way messages carry them.
fn message_picture(part: &Value) -> Value {
    json!({ "type": "image", "source": { "type": "base64", "media_type": part["mimeType"], "data": part["data"] } })
}

struct Found { part: String, saw: String, does: String, fix: String }

/// Takes what was handed in. Answers with the next message to the AI, or None when this run is over.
async fn judge(session: &Arc<Session>, handed_in: &Submission, before: &[Value]) -> Result<Option<String>, End> {
    let stage = handed_in.stage.as_str();
    let gone = End::Problem;
    let (quick, taken) = session.job(|job| (job.quick, job.rounds)).map_err(gone)?;
    if !quick && taken < rounds(stage) {
        session.checking(true);
        let found = look(session, handed_in, before).await;
        session.checking(false);
        let found = found?;
        if !found.is_empty() {
            session.set(|work| {
                work.job.rounds += 1;
                let step = if work.stage == "animation" && !work.job.finished { "check".to_string() } else { work.stage.clone() };
                for item in &found { add_line(&mut work.job, &step, item.saw.clone(), item.does.clone()) }
            });
            let list: Vec<String> = found.iter().enumerate().map(|(n, item)| format!("{}. {}: {} {}", n + 1, item.part, item.saw, item.fix)).collect();
            return Ok(Some(format!("Not yet. A second pair of eyes has laid your {stage} beside the {}:\n{}\n\nRepair each of these properly, rebuild a part if that is what it takes, and keep what is good. Look at the result beside the picture yourself, then desk_submit {stage} again.", if stage == "change" { "wishes of the user" } else { "picture" }, list.join("\n"))));
        }
    }
    session.set(|work| work.job.rounds = 0);
    if stage == "change" {
        let title = session.job(|job| job.changes.iter().map(|change| change.label.clone()).collect::<Vec<_>>().join(", ")).map_err(End::Problem)?;
        let base = session.current();
        // Handed in without a change: the version it began with keeps its name.
        let changed = session.differs(base).await;
        let n = if changed { session.entitle(&title).await } else { None };
        session.set(|work| {
            let job = &mut work.job;
            (job.state, job.shown, job.ended) = ("done".into(), None, now());
            job.compare = base.zip(n).filter(|(base, n)| base != n).map(|(base, n)| [base, n]);
            if !changed { job.problem = "@problem.nothing".into() }
            job.changes.clear();
            job.talk.clear();
        });
        session.app.attention(session, "changed");
        return Ok(None);
    }
    session.pass(stage).await;
    let laid = if stage == "shape" { session.lay_out().await } else { String::new() };
    let next = STAGES.get(rank(stage) + 1).copied();
    session.set(|work| {
        work.approved.insert(stage.into(), now());
        work.job.changes.clear();
        if let Some(next) = next { work.stage = next.into() }
    });
    session.dress().await;
    let Some(next) = next else {
        session.set(|work| {
            let job = &mut work.job;
            (job.state, job.finished, job.ended, job.shown) = ("done".into(), true, now(), None);
            job.about = handed_in.summary.clone();
            job.talk.clear();
        });
        session.app.attention(session, "finished");
        return Ok(None);
    };
    if session.app.asks(next) {
        session.set(|work| work.job.state = "asking".into());
        session.app.attention(session, "asking");
        return Ok(None);
    }
    Ok(Some(format!("The {stage} stands. Go on with the {next}.{laid}{}", session.stage_page(false))))
}

/// The second pair of eyes: a fresh conversation that has never seen how the model came about, only what came of it.
async fn look(session: &Arc<Session>, handed_in: &Submission, before: &[Value]) -> Result<Vec<Found>, End> {
    let stage = handed_in.stage.as_str();
    let (refs, drawn, wish, brief, parts, changes, past, made) = session.desk(|desk| {
        let work = desk.work(&session.slot).clone();
        let past: Vec<String> = work.job.lines.get(if stage == "animation" { "check" } else { &work.stage }).into_iter().flatten().filter(|line| !line.saw.is_empty()).map(|line| line.saw.clone()).collect();
        (desk.data.refs.iter().filter(|item| item.kind != "model").map(|item| item.name.clone()).collect::<Vec<_>>(), desk.data.refs.iter().all(|item| item.kind == "design"), work.job.wish, desk.data.brief.clone(), work.job.parts.iter().map(|part| part.name.clone()).collect::<Vec<_>>(), work.job.changes.iter().map(|change| format!("- {}", change.wish)).collect::<Vec<_>>(), past, work.job.made)
    }).map_err(End::Problem)?;
    let mut content = vec![];
    for name in refs.iter().take(2) {
        let Some(part) = session.picture(name) else { continue };
        content.push(words(if drawn { "THE DESIGN that the model is made from, a flat sketch by the modeller. Outline, proportions and main colours are binding; the model should be richer than it in depth, detail and material, and that is no fault:" } else { "THE PICTURE that the model is made from:" }));
        content.push(message_picture(&part));
    }
    if stage == "change" {
        content.push(words("THE MODEL BEFORE (front, at an angle, back):"));
        content.extend_from_slice(before);
        content.push(words("THE MODEL NOW, from the same sides:"));
        content.extend(sides(session, &[0, 35, 180]).await);
        content.push(words("CLOSE-UPS at an angle: three pieces of it before, then the same three now:"));
        for picture in [before.get(1).cloned(), sides(session, &[35]).await.pop()].into_iter().flatten() {
            let png = picture["source"]["data"].as_str().and_then(|data| from_url(&format!("data:image/png;base64,{data}"))).unwrap_or_default();
            content.extend(pieces(&png).iter().map(|piece| self::picture(piece)));
        }
    } else {
        // The engine turns the picture upright and lays both on one scale. Without a picture it has nothing to say.
        if session.by_file() && let Some(path) = session.picture_file(refs.first().map_or("", String::as_str)) { 
            // Our own drawing stands upright already; turning it once more would only tilt it.
            let drawn = session.desk(|desk| desk.data.refs.iter().any(|item| item.kind == "design")).unwrap_or(false);
            let _ = session.tool("bb_reference", json!({ "picture": path, "up": if drawn { "as_is" } else { "auto" } })).await;
        }
        if !refs.is_empty() && let Ok(result) = session.tool("bb_match", json!({})).await && result["isError"] != true {
            content.push(words("Both upright on one scale. Red: missing in the model, blue: too much, amber: other colour."));
            for part in result["content"].as_array().into_iter().flatten() {
                content.push(if part["type"] == "image" { message_picture(part) } else { words(measured(part["text"].as_str().unwrap_or(""), stage)) });
            }
        }
        content.push(words("THE MODEL: front, at an angle, from the side, back, back at an angle. These are shaded under a dim light: judge colours by the comparison above, where there is one."));
        content.extend(sides(session, &[0, 40, 90, 180, 215]).await);
        content.push(words("CLOSE-UPS from the front, then at an angle, top to bottom:"));
        content.extend(near(session).await);
        if stage == "animation" {
            if let Some(seen) = session.in_game.lock().unwrap().as_ref().filter(|_| session.by_file()) { content.extend([words("IN THE GAME: the slot (small, and enlarged), in the own hand, from outside, then the blow tick by tick with own eyes and from outside. Place and size in the hand are worked out by the program:"), message_picture(seen)]) }
            content.extend(film(session).await)
        }
    }
    if content.iter().filter(|part| part["type"] == "image").count() < 2 { return Ok(vec![]) }
    let mut about = vec![];
    if !brief.trim().is_empty() { about.push(format!("The customer wrote: \"{brief}\"")) }
    if !wish.is_empty() { about.push(format!("The customer also wishes: \"{wish}\". Where this differs from the picture, the wish counts.")) }
    if made.java() && made.kind != "creature" { about.push("It is for plain Minecraft: each cube turns around one axis only, by 22.5 or 45 degrees, and nothing can move. Ask for nothing that breaks this; angular curves are right here.".into()) }
    if !changes.is_empty() { about.push(format!("The customer asked for these changes:\n{}", changes.join("\n"))) }
    if !parts.is_empty() { about.push(format!("Main parts: {}", parts.join(", "))) }
    if !past.is_empty() { about.push(format!("Found in earlier rounds: {}. Say it again only if it is still plainly there.", past.join("; "))) }
    let what = match stage {
        "shape" => "This is the SHAPE, shown as plain clay: say nothing about colour or texture. Judge, in this order: does the outline agree with the picture, part by part (width, length, direction, where it is widest, missing hooks, points, claws)? Is the outline made well: smooth curves out of long turned cubes, or a staircase of little ones? claws that taper in one bend, or finger joints and crumbs? (A point ends in a cube about 0.35 wide: that is as sharp as cubes get, and small shoulders on the way to it are fine.) Is there real depth: a blade thick in the middle and thin at the edge, a round grip, a guard that wraps around, or flat plates stacked on each other? Loose bits, holes, parts that hang in the air?",
        "texture" => "This is the TEXTURE. The shape is settled. Judge: seen small, do the main parts stand apart in colour and brightness, and is the accent bright and large enough to lead the eye? Is a head, skull or figure painted as one thing under one light, or is every plate of it outlined? Do colours, contrast and materials agree with the picture? Does ONE drawing run on over all the cubes of a surface, or does every cube have its own frame, gradient or pattern, so that it looks chopped into blocks? Do veins, scales and cracks go on across the borders? Is there noise without meaning, blur, flat unpainted areas, a wrong side? Thin lines are meant to be thin: one or two texture pixels, broken only where the picture breaks them. Does what shines in the picture shine here?",
        "animation" => "This is the FINISHED model with its movement (the last pictures are moments of it). Judge it as a whole beside the picture, the way a customer would on receiving it: anything that is still plainly wrong in shape, texture or movement: parts that come apart or cut through each other while moving, movement that is too large, jerky or pointless, light or lightning that covers what it should decorate. Small movement is right for a weapon or a tool: as long as something is alive, do not ask for more. Settled matters of taste stay settled.",
        _ => "This is a CHANGE to a finished model. The wish counts more than the picture. Judge only: is each wish done, clearly enough to be seen at first glance? Are the changed parts as well made as the rest: points still sharp, curves smooth, paint clean? Has anything else been damaged or altered?",
    };
    content.push(words(format!(r#"You are the art director of a studio that makes Minecraft models, and you see this piece for the first time. It is built from cubes and cut-out plates, up to about 500 of them, turned freely, with pixel textures: do not ask for what cubes cannot do.
{}

{what}

Be strict and fair. Name only what a person who loves such models would notice within a few seconds and be bothered by, the worst first, five at most. What is good enough passes: then the list is empty. No guesses about what you cannot see.

Answer with nothing but this JSON:
{{"good": true or false, "found": [{{"part": "the part", "saw": "what is wrong, in {language}, for the customer, one short plain sentence in the past tense, such as: The blade was too narrow.", "does": "what is done about it, in {language}, one short sentence, such as: Making it wider.", "fix": "for the modeller, in English: exactly what to do, with sizes in model pixels or proportions read off the pictures, and how far, so that the repair does not overshoot"}}]}}"#, about.join("\n"), language = lang::name())));
    let mut talk = Talk::start(&session.app, None, "")?;
    talk.say(content).await;
    match talk.turn(None).await {
        Turn::Done(answer) => {
            let answer = claude::object(&answer).unwrap_or_default();
            if answer["good"] == true { return Ok(vec![]) }
            let word = |item: &Value, name: &str| item[name].as_str().unwrap_or("").trim().to_string();
            Ok(answer["found"].as_array().into_iter().flatten().take(5).map(|item| Found { part: word(item, "part"), saw: word(item, "saw"), does: word(item, "does"), fix: word(item, "fix") }).filter(|item| !item.fix.is_empty()).collect())
        }
        // The one that builds would run into the same. But a look that fails for a moment does not hold up the work.
        Turn::Trouble(trouble) if trouble.kind != "busy" => Err(End::Trouble(trouble)),
        _ => Ok(vec![]),
    }
}
/// One question with a picture to somebody who has seen nothing of it before.
pub async fn glance(session: &Session, png: &[u8], question: impl FnOnce(&str) -> String) -> Option<Value> {
    let (brief, name) = session.desk(|desk| (desk.data.brief.clone(), desk.data.name.clone())).ok()?;
    let mut talk = Talk::start(&session.app, None, "").ok()?;
    talk.say(vec![picture(png), words(question(if brief.trim().is_empty() { &name } else { &brief }))]).await;
    // It is asked inside a tool call, and those who build wait three minutes for a tool, not longer.
    let Ok(Turn::Done(answer)) = timeout(Duration::from_secs(150), talk.turn(None)).await else { return None };
    claude::object(&answer)
}
fn advice(answer: &Value) -> Option<String> {
    Some(answer["improve"].as_array()?.iter().filter_map(Value::as_str).take(6).map(|line| format!("- {line}")).collect::<Vec<_>>().join("\n"))
}
/// Which of several ideas somebody would pick who sees them for the first time, and what would make it better.
pub async fn choose(session: &Session, sheet: &[u8], names: &[String], order: &str) -> Option<String> {
    let answer = glance(session, sheet, |wish| format!(r#"You are the art director of a studio whose Minecraft models players pay for. The customer wrote: "{wish}".
Above are designs for it, {order}: {}. Each in colour, as a black outline, and as it would look in an inventory slot (small, and enlarged). They are flat sketches: judge the design, not the drawing.

{}

Pick the one a player would pay for and show around, not the one that is easiest to read. Then say how to make it clearly better: where it is still a usual weapon with something put on it, where the line is stiff, fat or toy-like, which parts do not carry the idea yet and what of it belongs there, where the light should come from, and what hides something else.

Answer with nothing but this JSON:
{{"best": "its name", "why": "one sentence", "improve": ["a concrete instruction with sizes or proportions", "..., five at most"]}}"#, names.join(", "), craft::page("taste.md").trim())).await?;
    Some(format!("A second pair of eyes, which sees them for the first time, would take {}: {}\nWhat would make it better:\n{}", answer["best"].as_str()?, answer["why"].as_str().unwrap_or(""), advice(&answer)?))
}
/// The one that was chosen, drawn again: is it ready to be built?
pub async fn better(session: &Session, drawing: &[u8]) -> Option<String> {
    let answer = glance(session, drawing, |wish| format!(r#"You are the art director of a studio whose Minecraft models players pay for. The customer wrote: "{wish}".
Above is the design for it: in colour, as a black outline, and as it would look in an inventory slot. It is a flat sketch from which the modeller builds: judge the design, not the drawing.

{}

Is this ready to be built, or what would still make it clearly better? Name only what matters, with sizes or proportions.

Answer with nothing but this JSON:
{{"ready": true or false, "improve": ["..., four at most, empty when it is ready"]}}"#, craft::page("taste.md").trim())).await?;
    Some(if answer["ready"] == true { "A second pair of eyes finds it ready to be built.".into() } else { format!("A second pair of eyes would still change:\n{}", advice(&answer)?) })
}
/// Six moments of how it moves. Not evenly spread: a texture that repeats each second would look frozen.
async fn film(session: &Session) -> Vec<Value> {
    const FPS: u64 = 20;
    let clip = session.act("facts", json!([])).await.ok().and_then(|facts| facts["clips"][0]["uuid"].as_str().map(str::to_string));
    let ask = |from: u64, count: u64| json!([{ "uuid": clip, "yaw": 20, "pitch": 12, "size": 760, "type": "image/png", "paper": PAPER, "fps": FPS, "from": from, "count": count }]);
    let Ok(first) = session.act("film", ask(0, 1)).await else { return vec![] };
    let total = first["total"].as_u64().unwrap_or(0);
    if total < 2 { return vec![] }
    let mut moments = vec![words(format!("Moments of its movement, which takes {:.1} seconds and then begins again. Between them it moves smoothly; what glows or flickers in the texture changes too:", total as f64 / FPS as f64))];
    for part in [0.0, 0.21, 0.36, 0.55, 0.68, 0.89] {
        let at = (part * total as f64) as u64;
        let Ok(piece) = session.act("film", ask(at, 1)).await else { break };
        if let Some(png) = piece["pictures"][0].as_str().and_then(from_url) { moments.extend([words(format!("at {:.2} s", at as f64 / FPS as f64)), picture(&png)]) }
    }
    moments
}
/// Three pieces of a picture along its longer side, enlarged: tips, joints and scales are a few pixels in the whole.
fn pieces(png: &[u8]) -> Vec<Vec<u8>> {
    let Ok(whole) = image::load_from_memory(png) else { return vec![] };
    let whole = whole.to_rgba8();
    let ground = *whole.get_pixel(0, 0);
    let (mut left, mut top, mut right, mut bottom) = (whole.width(), whole.height(), 0, 0);
    for (x, y, pixel) in whole.enumerate_pixels() {
        if *pixel != ground { (left, top, right, bottom) = (left.min(x), top.min(y), right.max(x + 1), bottom.max(y + 1)) }
    }
    if right <= left || bottom <= top { return vec![] }
    let (wide, tall) = (right - left, bottom - top);
    (0..3).filter_map(|n| {
        let piece = if tall >= wide { image::imageops::crop_imm(&whole, left, top + tall * n / 3, wide, (tall / 3).max(1)) } else { image::imageops::crop_imm(&whole, left + wide * n / 3, top, (wide / 3).max(1), tall) }.to_image();
        let mut out = std::io::Cursor::new(vec![]);
        image::DynamicImage::ImageRgba8(piece).thumbnail(740, 740).write_to(&mut out, image::ImageFormat::Png).ok()?;
        Some(out.into_inner())
    }).collect()
}
/// What the engine measured, without its advice for the one that builds, and in the shape without the colours of the clay.
fn measured(said: &str, stage: &str) -> String {
    let said = said.split("\nNext:").next().unwrap_or("");
    said.lines().filter(|line| stage != "shape" || !line.to_lowercase().contains("colo")).collect::<Vec<_>>().join("\n").chars().take(1500).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn close_ups() {
        let mut whole = image::RgbaImage::new(400, 900);
        for (x, y) in (100..160).flat_map(|x| (50..850).map(move |y| (x, y))) { whole.put_pixel(x, y, image::Rgba([200, 0, 0, 255])) }
        let mut png = std::io::Cursor::new(vec![]);
        image::DynamicImage::ImageRgba8(whole).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let sizes: Vec<_> = pieces(png.get_ref()).iter().map(|piece| image::load_from_memory(piece).unwrap()).map(|piece| (piece.width(), piece.height())).collect();
        assert_eq!(sizes.len(), 3);
        assert!(sizes.iter().all(|(wide, tall)| tall > &(wide * 4)), "{sizes:?}");
        assert!(pieces(b"none").is_empty());
    }
    #[test]
    fn only_what_was_measured() {
        assert_eq!(measured("Outline 87%\nColours 40% off\nNext: bb_build", "shape"), "Outline 87%");
        assert_eq!(measured("Outline 87%\nColours 40% off", "texture"), "Outline 87%\nColours 40% off");
    }
}
