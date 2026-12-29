// Opens BlockWebAI.app on a real Mac the way Finder does, and lets a stand-in AI build a model in it.
// Only for a machine that is thrown away afterwards: it writes into the home folder and closes the browsers.
//   node tests/mac.mjs <BlockWebAI.app> <folder for pictures and notes>
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from './client.mjs';

const [app, out] = process.argv.slice(2).map((path) => resolve(path));
const home = join(homedir(), 'BlockWebAI');
const note = join(home, '.program/running.json');
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const sh = (command) => { const { stdout, stderr } = spawnSync('/bin/bash', ['-c', command], { encoding: 'utf8' }); return `${stdout}${stderr}`.trim(); };
const lines = [];
const say = (ok, what, more = '') => { lines.push(`${ok === null ? '--' : ok ? 'ok' : 'NO'}  ${what}${more ? `: ${more}` : ''}`); console.log(lines.at(-1)); };
const picture = (name) => spawnSync('screencapture', ['-x', join(out, `${name}.png`)]);
const until = async (test, ms = 40000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(300)) { const found = await test(); if (found) return found; } return null; };
const programs = () => sh(`pgrep -fl 'blockwebai' | grep -v node | grep -v ' mcp'`);
/** As Finder does it: launchd starts the app, with launchd's own few settings. */
const doubleClick = () => execFileSync('open', [app]);

say(null, 'system', sh('sw_vers -productVersion; uname -m; ls -d /Applications/{Safari,"Google Chrome","Microsoft Edge",Firefox}.app 2>/dev/null').replaceAll('\n', ', '));
say(null, 'what Gatekeeper thinks of the app', sh(`spctl --assess --type execute --verbose=2 "${app}"`).replaceAll('\n', ' '));
say(sh(`codesign --verify --strict "${app}" && echo fine`) === 'fine', 'the signature is whole');

// The stand-in for an AI is the session's “terminal”: it gets the same way in as Claude Code does.
mkdirSync(join(home, '.program'), { recursive: true });
writeFileSync(join(home, '.program/settings.json'), JSON.stringify({ shell: [process.execPath, resolve('tests/mac-ai.cjs')] }));

// A Chrome that has never run greets the person first, and the page waits behind that.
for (const folder of ['Google/Chrome', 'Microsoft Edge']) { const place = join(homedir(), 'Library/Application Support', folder); mkdirSync(place, { recursive: true }); writeFileSync(join(place, 'First Run'), ''); }

doubleClick();
say(await until(() => existsSync(note)), 'a double click starts the program');
say(null, 'running', programs().replaceAll('\n', ' | '));
let me = await Client.local(home);
await wait(6000);
picture('1-first-window');
say(/--app=|Safari/.test(sh(`ps -axo args | grep -E -- '--app=http|MacOS/Safari' | grep -v grep`)), 'a browser opened by itself');
let state = await me.call('state');
say(state.programs.claude && state.programs.codex, 'Claude Code and Codex are found although Finder knows no PATH', JSON.stringify(state.programs));

await me.call('createDesk', 'Mac');
await me.call('addSession');
await me.call('updateDesk', { brief: 'A small test sword', target: 'geckolib4.item' });
const ready = (count) => until(async () => (state = await me.call('state')).desk.sessions.filter(({ live }) => live.blockbench === 'ready').length >= count && state, 90000);
say(await ready(2), 'the window runs two Blockbenches', JSON.stringify(state.desk.sessions.map(({ live }) => [live.blockbench, live.problem])));
await me.call('startAi', 'A', 'custom', { cols: 100, rows: 30 });
const built = await until(async () => { const text = await me.call('terminalScreen', 'A'); return /FINISHED|FAILED/.test(text) && text; }, 120000);
say(!!built && !/FAILED/.test(built), 'the AI builds, looks and hands in through the engine');
writeFileSync(join(out, 'terminal-A.txt'), built ?? await me.call('terminalScreen', 'A'));
await wait(2500);
picture('2-model');
const model = await (await me.get('/api/model/A')).json().catch(() => null);
say(model?.elements?.length === 3, 'the model is saved', `${model?.elements?.length} cubes`);
await me.call('decide', 'A', { approve: true });
const [shot] = await me.call('render', 'A', { yaws: [35], size: 600 });
writeFileSync(join(out, 'render.png'), Buffer.from(shot.split(',')[1], 'base64'));

for (const kind of ['claude', 'codex']) {
	if (!state.programs[kind]) continue;
	await me.call('startAi', 'B', kind, { cols: 100, rows: 30 });
	const text = await until(async () => { const seen = await me.call('terminalScreen', 'B'); return seen.length > 200 && seen; }, 30000);
	await wait(4000);
	picture(`3-${kind}`);
	const seen = await me.call('terminalScreen', 'B');
	writeFileSync(join(out, `terminal-${kind}.txt`), seen);
	say(!!text && !/program ended/.test(seen), `${kind} starts in the terminal`);
	await me.call('stopAi', 'B');
	await until(async () => (await me.call('state')).desk.sessions[1].live.ai === 'off');
}

const before = sh(`osascript -e 'tell application "Google Chrome" to count windows'`);
doubleClick();
await wait(4000);
say(null, 'Chrome windows before and after a second double click', `${before} and ${sh(`osascript -e 'tell application "Google Chrome" to count windows'`)}`);
say(programs().split('\n').length === 1, 'still one program', programs().replaceAll('\n', ' | '));

// The same page in Safari.
await me.call('stopAi', 'A');
sh(`pkill -x 'Google Chrome'`);
say(await until(async () => (await me.call('state')).desk.sessions.every(({ live }) => live.blockbench === 'none')), 'closing the window frees both Blockbenches');
me.close();
const { port, secret } = JSON.parse(readFileSync(note, 'utf8'));
const key = await (await fetch(`http://127.0.0.1:${port}/again`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } })).text();
execFileSync('open', ['-a', 'Safari', `http://127.0.0.1:${port}/#k=${key}`]);
me = await Client.local(home);
say(await ready(2), 'Safari runs two Blockbenches', JSON.stringify(state.desk?.sessions.map(({ live }) => [live.blockbench, live.problem])));
await wait(3000);
picture('4-safari');
sh(`pkill -x Safari`);
await wait(1500);

await me.call('quit').catch(() => {});
say(await until(() => !programs(), 15000), 'it ends when told', programs());
say(!existsSync(note), 'and leaves nothing behind');

// With nobody there it ends by itself, model saved.
doubleClick();
await until(() => existsSync(note));
await wait(5000);
sh(`pkill -x 'Google Chrome'`);
const alone = Date.now();
say(await until(() => !programs(), 170000), 'it ends by itself after the last window is closed', `${Math.round((Date.now() - alone) / 1000)} s`);
writeFileSync(join(out, 'result.txt'), `${lines.join('\n')}\n`);
process.exit(lines.some((line) => line.startsWith('NO')) ? 1 : 0);
