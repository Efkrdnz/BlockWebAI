# BlockWebAI

Blockbench, your references and your AI sessions on one page. A single small Rust program runs on your computer, and the interface opens in the browser. No Electron, no Node.

![The results of two AIs side by side](docs/compare.png)

## What it does

- **Reference desk:** drop in a picture, a sprite or a 3D file, mark the important part with a box and write a note next to it. The AI sees your marks and notes.
- **Parallel sessions:** up to three AIs, each in its own Blockbench. They can't touch each other's models. Each gets the modelling guide of Blockbench-MCP in its own folder, and your own settings stay as they are.
- **Approval and history:** you approve the shape, the texture and the animation in turn. Every version is kept, and you can go back to it.
- **Motion:** press **Play** to see a clip or an animated texture at any time, also on the phone and side by side. An animation handed in for approval starts by itself.
- **Compare:** the results turn together, side by side, and you pick one.
- **Phone and tablet:** they pair with a code on the same Wi-Fi. You can turn the model, approve, write to the AI, and even open Blockbench there.

## Start

Open the program. It opens in an app window if you have Edge or Chrome, and in your browser otherwise. Your desks are kept in the `BlockWebAI` folder inside your Documents folder, on a Mac in your home folder.

The Mac app is not signed by Apple, so macOS blocks it the first time. Press **Done**, open System Settings > Privacy & Security, scroll down to Security and press **Open Anyway**. After that a double click is enough.

Drop a picture on the mat, write what you want under **Task** and press **Start** (Cmd+Enter on a Mac, Ctrl+Enter elsewhere). If the AI asks something in its terminal, such as signing in the first time, a yellow line points to it.

The AI is the Claude Code or Codex installed on your computer. It runs with your own account, as it does in its own window. This program never sees or stores your sign-in details.

The program closes two minutes after you close its window. It stays open while an AI is working or while home network access is on.

| Option | What it does |
|---|---|
| `--tab` | Opens a browser tab instead of an app window |
| `--silent` | Opens no window and prints the address |
| `--port 48620` | Uses another port |
| `BLOCKWEBAI_HOME` | Environment variable: another folder for the files |

The interface is in English. Pick Türkçe at the top right for Turkish; open sessions keep running.

## Connect a phone

![Pairing, desk, session and compare on a phone](docs/phone.png)

Press **Connect a phone** at the top right, turn on network access and scan the QR code. While access is off, the program answers only this computer. While it is on, only devices on your home network that paired with the code get in. Windows may ask for firewall permission the first time. Allow private networks only.

The connection on your home network is not encrypted (http). Don't turn it on in a shared network you don't trust.

A paired device can't type in the terminal. You give that permission separately in the device list, because the terminal can run commands on your computer.

## Development

You need Rust and Node 22. Node is used only for building.

```sh
npm ci
npm run build            # dist/: Blockbench, the engine and the interface
cargo build --release    # target/release/blockwebai, a single file
cargo test && npm test
```

`npm run build -- --ui` rebuilds only the interface, and `-- --frame` rebuilds everything except Blockbench itself. `sources.json` says which versions of Blockbench and Blockbench-MCP are used. To update one, change its commit there.

How it is built and why: [docs/DESIGN.md](docs/DESIGN.md)
