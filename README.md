# BlockWebAI

Drop pictures, get Minecraft models. Each picture becomes its own model: shaped, painted, animated, compared with your picture and repaired, without a word from you. Blockbench and the AI work out of sight in one small Rust program. No Electron, no Node.

![Models with their pictures](docs/models.png)

## What it does

- **Several at once.** Drop ten pictures: two are made at the same time (more if you want), the rest wait in line. A sprite, a 3D file or a sentence works too.
- **A few words are enough.** Without a picture the AI first draws several designs, picks the strongest and builds that one. Ask for several things at once and each becomes its own model. If it needs to see something it can't look up, it asks you for a picture.
- **It checks itself.** After every step a second pair of eyes lays the model beside your picture and sends it back if something is off. *Quick* leaves that out.
- **You fix by clicking.** Click a part, pick *Thinner*, *Longer*, *Smoother*, a colour or *Not like the picture*. You see the old and the new one side by side and keep the one you like. Every version stays.
- **It fits your mod.** Item, block, entity or armor, for GeckoLib 4 or plain Java, 1.20.1 or 1.21.1, and without any other mod: items for NeoForge 1.21.1 and 1.21.4 and Forge 1.20.1, creatures for NeoForge 1.21.1 (new, not yet tried in a running game). *Save for my mod* writes the files into the right places of your project, or gives you a zip.
- **Draw how it moves.** In the animation studio you take a coloured pen and draw an arrow on the model: the arm, the head or the tail follows your line, and the body goes along. Give it a photo or a drawing of a pose, stop anywhere and drag a part to correct just that moment, or begin with a ready-made walk, attack or death. Drawing asks no AI. A Blockbench model from elsewhere works too.
- **Blockbench is there** when you want it: *Edit it myself in Blockbench* opens the model in the same window, with the AI's terminal beside it.
- **A video of the build.** One press on a finished model films how it is built in Blockbench, part by part: 60 pictures a second, wide or tall, about 30, 60 or 90 seconds, as an mp4. The AI plans the order. It is a replay of the finished model, not a recording of the first time.
- **On the phone too.** Pair it with a code on the same Wi-Fi to drop pictures, watch and correct.

![A model beside its picture](docs/beside.png)

![A click on a part shows what can be changed](docs/fix.png)

![A moment of a build video: a lantern is being painted](docs/film.jpg)

Plain Java needs no other mod, but plain blocks and items don't move, and their parts turn only in steps of 22.5 degrees. Armor needs GeckoLib.

An item is made so that it needs no other mod (NeoForge 1.21.1 unless you choose otherwise) and keeps everything: movement, glow and freely turned parts. One Java file that draws all such items of your mod comes along, and a `readme.txt` beside the item has the lines that register it.

## Start

You need [Claude Code](https://code.claude.com/docs/en/setup) or [Codex](https://developers.openai.com/codex/cli), signed in with your own account. It runs in the background with your plan. With both, you choose in the settings who builds. This program never sees or stores your sign-in details. If something is missing, too old, not signed in or at its limit, the page says so and what to do.

Open the program. It opens in an app window if you have Edge or Chrome, and in your browser otherwise. Keep that window open while models are made: Blockbench runs in it. You can cover it with other windows. Close it and the work waits until you open it again.

The Mac app is not signed by Apple, so macOS blocks it the first time. Press **Done**, open System Settings > Privacy & Security, scroll down to Security and press **Open Anyway**. After that a double click is enough.

Your models are kept in the `BlockWebAI` folder inside your Documents folder, on a Mac in your home folder. Removed ones move to `removed` inside it.

| Option | What it does |
|---|---|
| `--tab` | Opens a browser tab instead of an app window |
| `--silent` | Opens no window and prints the address |
| `--port 48620` | Uses another port |
| `BLOCKWEBAI_HOME` | Environment variable: another folder for the files |

The build video is filmed by Chrome, Edge or Brave, unseen in the background. Without one of them, or where none gets to start, BlockWebAI draws Blockbench's window itself, and its own window has to stay open until the video is ready. Safari cannot do that either, the app says so. Without a graphics card a video can take a quarter of an hour.

The interface is in English. Turkish is in the settings.

## Updates

When a newer version is out, a yellow *Update* button appears next to *Settings*. One press downloads it, changes the program and opens it again. Your models and settings stay. While a model is being made it waits, and if the new version doesn't open, the old one comes back. Without the press nothing is installed.

## Connect a phone

Settings > **Phone or tablet**: turn on network access and scan the QR code. While access is off, the program answers only this computer. While it is on, only devices on your home network that paired with the code get in. Windows may ask for firewall permission the first time. Allow private networks only.

The connection on your home network is not encrypted (http). Don't turn it on in a shared network you don't trust.

## Development

You need Rust and Node 22. Node is used only for building.

```sh
npm ci
npm run build            # dist/: Blockbench, the engine and the interface
cargo build --release    # target/release/blockwebai, a single file
cargo test && npm test
```

`npm run build -- --ui` rebuilds only the interface, and `-- --frame` rebuilds everything except Blockbench itself. `sources.json` says which versions of Blockbench and Blockbench-MCP are used. To update one, change its commit there.

To put a version out: **Actions > release > Run workflow**. GitHub tests it, builds the Mac and Windows files and publishes them with the next free number. Everybody else then gets the update button.

How it is built and why: [docs/DESIGN.md](docs/DESIGN.md)
