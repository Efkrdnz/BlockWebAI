# Design and decisions

## Parts

```
Claude Code or Codex ───────── blockwebai mcp ──┐
                                               ▼
phone, tablet ───────────────────────► blockwebai (Rust) ◄──── browser window
Claude Code, for a second look ───────► the line of models,  ├─ interface (ui/)
                                        versions, checks,    ├─ Blockbench, unseen  (iframe + engine worker)
                                        pairing              └─ one more for each model being made
```

- `src/`: the program. `app.rs` what the page can ask for, `run.rs` how a picture becomes a model, `claude.rs` and `codex.rs` the conversation with the AI, `design.rs` the designs it draws first, `craft.rs` what it is told about modelling, `plain.rs` items without another mod, `session.rs` one model with its Blockbench, `mcp.rs` the line to the AI, `script.rs` and `helpers.js` where the AI calculates, `keep.rs` the way into the mod, `web.rs` doors and checks, `ai.rs` the terminal of the expert view, `door.rs` the engine's access to files, `devices.rs` who may come in, `store.rs` the models on disk, `film.rs` the video of how a model is built, `mp4.rs` the file it becomes, `mac.rs` what is different on a Mac, `update.rs` how it becomes a newer version.
- `frame/`: what goes into the Blockbench page. `boot.js` gives every session its own settings and data, `agent.js` is the program's hand in it, `look.js` draws the model (clay and glow), `skin.js` gives every face its place in one fine texture and cuts outlines, `paint.js` and `brush.js` ask the AI's painter for every pixel, `glow.js` shows what shines, `motion.js` shows motion, `engine.ts` is the engine of Blockbench-MCP. `film/` is the same page when it films.
- `ui/`: the interface, plain JavaScript without a framework.
- `ui/motion.js` and `ui/studio/`: the animation studio, see below. `src/studio.rs` is the program's side of it.
- `kit/`: the weapon kit in Python, with the renderers for the game in `kit/game`. `py/` what it needs to run in the page, `src/kit.rs` and `frame/kit.js` the way there.
- `craft/`: how a good model is made, one short page for each stage. Replaceable: a file of the same name in the folder `craft` beside the models wins.
- `lang/`: every text that a person reads, one file per language.
- `tools/build.mjs`: builds the web version of Blockbench and the engine from source into `dist/`. `build.rs` puts that into the program. `tools/mac.mjs` packs the Mac app. `tools/number.mjs` and `tools/release.mjs` number and describe a release.

## From picture to model

1. The line: as many models are made at a time as the settings say. Each gets a Blockbench and a conversation with the AI of its own, started without any tools but the ones of this program. Before that one look settles what is wanted: several things become several models, and the kind decides which pages and tools the builder gets.
2. The AI looks at the picture and writes the request a demanding customer would have written: parts, proportions, materials, what moves. Then it builds the shape, paints and animates.
3. It hands in each stage. A stage is refused before anybody looks if the model was not laid beside the picture since its last change. Then a fresh Claude, which has not seen how the model came about, gets the picture, both laid over each other, the model from four sides, six close-ups and, at the end, moments of its movement. What it finds goes back as a list, up to three times for shape and texture and twice for the rest.
4. A change works the same way: the click becomes a sentence with the names of the bones, the second look compares before and after, and the user picks one.

What stops all of it is the same for all models (Claude Code missing, too old, not signed in, at its limit), so it is said once, and everything goes on by itself when it is solved. A model that was being made when the program closed goes on from its last change.

**A place to calculate.** Smooth outlines, claws and rings are arithmetic, and the AI has no shell here. `desk_script` runs JavaScript in the program itself (Boa), without files or network, and hands the result straight to a tool of the engine. The helpers in front of it lay long turned cubes along a curve, which is what tells a smooth blade from a staircase.

**Weapons are made from a file.** For anything held the AI writes one short Python file with the weapon kit (`kit/`): outlines, bevelled blades, turned grips, paint that is measured on the whole weapon and so runs on across all cubes, movement with springs. The model in Blockbench is built from it, and it stays inside the model. A later wish changes lines in it. As soon as somebody works on the model by hand, the file no longer fits and the direct tools take over. Blocks, creatures, armour and anything traced from a 3D file are made with the direct tools from the start.

The kit's Python runs in the page (Pyodide, with NumPy), so nobody installs anything. It sits in a closed frame without network, files or access to the page, and its slow loops have a twin in JavaScript (`py/fast.js`). `py/app.py` stands between the two and holds what the desk wants differently, such as ideas in colour. The whole kit is one folder: a newer `kit` beside the models takes its place. An AI reads about 1,400 tokens before it starts, then one short page for each stage.

**A tool that never comes back.** If Blockbench doesn't answer for a minute after a call has failed, it is started anew with the model as last saved, and the AI is told what happened.

**What it becomes is part of the model.** Kind, GeckoLib or plain Java, and version are chosen before it starts, with the last choice as the default. A finished model is not converted, because plain Java allows one axis and steps of 22.5 degrees: it is made anew beside the old one. An item that needs no other mod (the usual choice) is built like one for GeckoLib; only saving differs: `src/plain.rs` turns the `.bbmodel` into `weapon.json` and `texture.png`, and the renderer in `kit/game` for that version draws them in the game. Files that nobody has changed since carry a seal and are replaced without a question.

## The build video

One press on a finished model gives a timelapse of how it is built, filmed from Blockbench's own window. It is a replay: the finished model is taken apart in thought and built once more. Nothing shows a hand or claims there was one. Movement is built too: a few poses of the whole model, a quick look at them, then the keyframes in between, then it plays.

1. **The order** comes from the AI, in a conversation of its own (`src/film.md`): rough blocks first, then part by part, now and then a part that is set right afterwards, where the view stands, what is painted when. It reads every part by name and place and sees the model from three sides.
2. **The check** (`frame/film/order.js`) carries the order out in thought: every part built and painted once, no rough block left, nothing hanging in the air for long, nothing built where nobody sees it, not more steps than one can follow. What is wrong goes back to the AI. Then it sees twenty moments of its film and may improve it once. If there is no answer, the parts themselves give a simpler order.
3. **The plan** (`plan.js`) shares the seconds out and says for each of the 60 pictures a second what has changed. While work is sped up the view jumps, as in any sped-up recording, and never glides. The same order fits 30, 60 and 90 seconds, wide and tall.
4. **The stage** (`stage.js`) does it with Blockbench's own objects, tools and panels. At the end the model is compared with the finished one, part by part. If anything differs, there is no video.
5. **The camera** (`camera.js`): the program starts the Chrome, Edge or Brave of this computer unseen, with an empty profile that is deleted afterwards, and takes a picture of the window for each moment through the browser's own developer line. Only our page may use that line. The browser's own encoder (WebCodecs) turns the pictures into H.264, `mp4.rs` writes the file. So no ffmpeg is needed and none is shipped. With room for it, two browsers film half of it each.

Where there is no such browser (only Firefox, say), the page in the open window does the same work and paints Blockbench's window over again by itself (`own.js`). It looks nearly the same. That window has to stay open meanwhile. Safari is left out: it refuses to read back the painted window (seen on GitHub's Mac, December 2026), so there the app says that it needs one of the others.

One video is made at a time. The order is kept with the version of the model, so another shape or a similar length costs no new question to the AI.

## The animation studio

A line drawn on a model becomes its movement. What can be worked out exactly never goes to an AI, so drawing costs nothing and answers at once:

1. **The body** (`body.js`) is read from the bones: what is the trunk, a limb, a foot, a head, what hangs loose, how far a joint turns.
2. **The line** (`stroke.js`) is laid into space at the depth of the part under the pen. The colour of the pen is the kind of movement: gentle, a blow, there and back, trembling, or the speed of the hand.
3. **The joints** (`reach.js`) follow it. `compose.js` lets the trunk set out first, keeps the feet on the floor and the eyes ahead, and drags cloth and tails along on springs. Everything is worked out 60 times a second; `keys.js` leaves out every key that a straight line between its neighbours gives as well.
4. **A correction** is a part dragged at one moment. It fades out on both sides of it and touches nothing else.
5. **Ready-made starts** (`ready.js`): walk, idle, attack, hurt and death for two legs or four, worked out from the size of the body and made of the same lines, so each can be redrawn.

The AI has two short questions to answer, each one only when somebody presses for it. Where are the joints in this picture? The program turns the answer into a pose, because a picture shows directions and the model keeps its own lengths. And: what does the rest of the body do? Its answer is laid under the drawn line, which stays as it is.

The drawings are kept beside the model and belong to the movement they made. If somebody changes that movement in Blockbench, it is taken as it is and can only be corrected. A `.bbmodel` from elsewhere can be dropped in and animated in the same way.

Without another mod a creature is drawn by `kit/game/neoforge-1.21.1/AnimatedMobs.java`: it walks as fast as it moves, lands its blow when the hit counts, and falls when it dies. So far this file has been compiled against stand-ins and played outside the game only.

## Decisions

**A browser, not a built-in window.** Both were tried. On Linux the same desk took 1074 MB in a WebKitGTK window, which is what Tauri uses there, and 686 MB in Chromium. On Windows Tauri uses the engine of Edge anyway. An app window of the browser looks the same without extra code, and a phone opens the same page.

**The web version of Blockbench.** It is built from the source of 5.2.4 and not changed inside. Its requests for the store, news and counters are closed off by the page's rules, so Blockbench's plugin store does not work here. GeckoLib 4.2.5 is built in.

**The engine was not ported, it moved into the browser.** The server of Blockbench-MCP runs as it is, in a worker next to Blockbench. The four things it wants from Node (files, paths, hashes, compression) are in `frame/shims`. The price: a page has to be open for the engine to work. If the engine starts to use another part of Node, the build stops and names it.

**The clay view is our own drawing.** Seen straight from the front, all faces of a cube model point the same way, and Blockbench's plain colour turns into a single grey. `look.js` measures the depth first, then darkens hollows and draws a line along steps. Flat parts keep the transparent areas of their picture. Solid parts don't: there, transparency only means paint that is still missing. Pixels in a glow mask are shown fully lit, as in the game, without a halo.

**Motion plays without the animation screen.** Blockbench itself computes the pose, so you see the motion that gets exported. Other devices receive it as 12 pictures a second.

**The AI reads little before it starts.** `CLAUDE.md` and `AGENTS.md` in the folder of a model hold a few lines. The page for a stage comes with the answer that opens it, and tools that large items don't need are not offered. That is about a third of the text that used to be read at the start. Models on the game's own grid also get the engine's `SKILL.md`. The user's own settings are left alone.

**Large items are built large.** About 110 units long, with 3 to 6 texture pixels to a unit, every face with its own place in the texture. The density is kept in the model, and paint moves along when a part is copied, stretched or added.

**English first, other languages by choice.** The language is one setting for the program and all its devices, and it changes in place, without a reload. What the program writes to disk about a step is a key such as `@step.bb_build`, so old history changes language too. The AI always gets its instructions in English and answers in the language the user writes in. To add a language, copy `lang/en.json`, translate it and add it to `ui/lang.js` and `src/lang.rs`. A test names every text that is missing or unused.

**One Blockbench for each model, in one window.** They run unseen in a window on this computer. Phones see the saved model, drawn by the page itself. If no window is left, work waits.

**When the window is covered.** Browsers put covered pages to sleep. The clock then comes from a worker, and the AI keeps working. Without motion, drawing drops to once a second. The page itself has no running CSS animation for the same reason: a single turning ring made a machine without a graphics card draw everything 60 times a second.

**On a Mac the app is only a starter.** Each double click starts a small process that hands over to the running program and ends, so the second click opens the window again. Finder gives programs a short `PATH`, so the program asks the login shell where Claude Code and Codex are. Models are kept in the home folder: macOS guards Documents, and iCloud may move files out of it.

**It updates itself, when told to.** At its start and every three hours the program reads `latest.json` of the newest release in this repository. A newer number shows a button and nothing else happens. After the press it downloads the zip next to itself, compares the SHA-256, lets the system check the signature on a Mac, and starts the new program once to hear its number. It then waits until no model is being made. The old program saves and closes everything, swaps the two files by name, starts the new one on the same port and looks on. If that doesn't answer within a minute, the old one goes back and opens again. The old file is deleted when a page has reached the new program. Models, settings and sign-ins lie elsewhere and are not touched. `curl` and the unpacker are the system's own, so the program carries no network code of its own for this.

**What a file of the release can prove.** The checksum lies in the same release as the zip, and both come over https from GitHub. That catches damaged, cut off and mixed up files. It doesn't help against somebody who can publish releases here: whoever has the owner's GitHub account can give everybody a program. Two-factor sign-in on that account is the protection.

**The number of a version** is the one in `Cargo.toml`, for everything that is built by hand. A release gets the next one above that and above all releases, so it is always newer than what people have. Nobody has to edit a file for it.

## Security

- By default the program listens only on `127.0.0.1`. With home network access on, private network addresses are added and nothing else.
- Every request is checked for its host name and the page it came from. A foreign site can't get in, even if it points its name here.
- The computer's own window comes in with a key that works once, other devices with a six digit code: three minutes, five tries, one device. Only hashes of the cookies are on disk.
- Every AI has its own key, which opens only its own model. The engine reaches only the folder of that model, its pictures and, while saving, your mod.
- Updates come from the releases of this repository only, after a press of the button on this computer. Phones can't start one.
- The AI's program is started unchanged with the user's own sign-in, and gets no tools of its own while it builds: no shell, no files, no web. In the expert view it opens in its own terminal.

## Measurements

December 29, 2026, the same cloud machine (4 cores, no graphics card), the same two models. The old version was Electron 43. Measured before the new pages.

| | Old | New |
|---|---|---|
| Download (Windows) | 159 MB | about 7 MB |
| Program window | 0.57 s | 0.12 s (with the browser open) |
| Desk open with two Blockbenches | 2.4 s | 3.1 s |
| Memory, one session | 546 MB | 547 MB |
| Memory, two sessions | 707 MB | 697 MB, 240 of it the empty browser |
| Processor when idle | 306% | 21% |
| Both models turning | 18 frames/s | 20 frames/s |

The frame rates were measured without a graphics card and are much higher on a real computer. The percentages are of a single core.
