# Design and decisions

## Parts

```
Claude Code / Codex ── blockwebai mcp ──┐
                                        ▼
phone, tablet ────────────────► blockwebai (Rust) ◄──── browser window
                                 desk, history, approval,  ├─ interface (ui/)
                                 terminal, pairing         ├─ Blockbench A  (iframe + engine worker)
                                                           └─ Blockbench B  (iframe + engine worker)
```

- `src/`: the program. `web.rs` doors and checks, `session.rs` a session, `mcp.rs` the line to the AI, `ai.rs` the terminal, `door.rs` the engine's access to files, `devices.rs` who may come in, `store.rs` the desk on disk, `mac.rs` what is different on a Mac.
- `frame/`: what goes into the Blockbench page. `boot.js` gives every session its own settings and data, `agent.js` is the hand of the desk, `look.js` draws the model (clay and glow), `motion.js` shows motion, `engine.ts` is the engine of Blockbench-MCP.
- `ui/`: the interface, plain JavaScript without a framework.
- `lang/`: every text that a person reads, one file per language.
- `tools/build.mjs`: builds the web version of Blockbench and the engine from source into `dist/`. `build.rs` puts that into the program. `tools/mac.mjs` packs the Mac app.

## Decisions

**A browser, not a built-in window.** Both were tried. On Linux the same desk took 1074 MB in a WebKitGTK window, which is what Tauri uses there, and 686 MB in Chromium. On Windows Tauri uses the engine of Edge anyway. An app window of the browser looks the same without extra code, and a phone opens the same page.

**The web version of Blockbench.** It is built from the source of 5.2.4 and not changed inside. Its requests for the store, news and counters are closed off by the page's rules, so Blockbench's plugin store does not work here. GeckoLib 4.2.5 is built in.

**The engine was not ported, it moved into the browser.** The server of Blockbench-MCP runs as it is, in a worker next to Blockbench. The four things it wants from Node (files, paths, hashes, compression) are in `frame/shims`. The price: a page has to be open for the engine to work. If the engine starts to use another part of Node, the build stops and names it.

**The clay view is our own drawing.** Seen straight from the front, all faces of a cube model point the same way, and Blockbench's plain colour turns into a single grey. `look.js` measures the depth first, then darkens hollows and draws a line along steps. Flat parts keep the transparent areas of their picture. Solid parts don't: there, transparency only means paint that is still missing. Pixels in a glow mask are shown fully lit, as in the game, without a halo.

**Motion plays without the animation screen.** Blockbench itself computes the pose, so you see the motion that gets exported. Other devices receive it as 12 pictures a second.

**The modelling guide is in the session folder.** The engine's `SKILL.md` is taken in at build time and written into `CLAUDE.md` and `AGENTS.md`. The user's own settings are left alone.

**English first, other languages by choice.** The language is one setting for the program and all its devices, and it changes in place, without a reload. What the program writes to disk about a step is a key such as `@step.bb_build`, so old history changes language too. The AI always gets its instructions in English and answers in the language the user writes in. To add a language, copy `lang/en.json`, translate it and add it to `ui/lang.js` and `src/lang.rs`. A test names every text that is missing or unused.

**One session, one window.** The Blockbench of a session lives in one place at a time. When another device asks for it, the model is saved and moves there. The others see a live picture, and can ask to turn it.

**When the window is covered.** Browsers put covered pages to sleep. The clock then comes from a worker, and the AI keeps working. Without motion, drawing drops to once a second.

**On a Mac the app is only a starter.** Each double click starts a small process that hands over to the running program and ends, so the second click opens the window again. Finder gives programs a short `PATH`, so the program asks the login shell where Claude Code and Codex are. Desks are kept in the home folder: macOS guards Documents, and iCloud may move files out of it.

## Security

- By default the program listens only on `127.0.0.1`. With home network access on, private network addresses are added and nothing else.
- Every request is checked for its host name and the page it came from. A foreign site can't get in, even if it points its name here.
- The computer's own window comes in with a key that works once, other devices with a six digit code: three minutes, five tries, one device. Only hashes of the cookies are on disk.
- Every AI has its own key, which opens only its own session. The engine reaches only its own session folder and the references.
- Claude Code and Codex are opened unchanged, in their own terminal.

## Measurements

December 29, 2026, the same cloud machine (4 cores, no graphics card), the same desk, two sessions. The old version was Electron 43.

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
