// Opens BlockWebAI.app on a real Mac the way Finder does, and lets a stand-in for Claude Code build models in it.
// Only for a machine that is thrown away afterwards: it writes into the home folder and closes the browsers.
//   node tests/mac.mjs <BlockWebAI.app> <folder for pictures and notes>
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

// A Chrome that has never run greets the person first, and the page waits behind that.
for (const folder of ['Google/Chrome', 'Microsoft Edge']) { const place = join(homedir(), 'Library/Application Support', folder); mkdirSync(place, { recursive: true }); writeFileSync(join(place, 'First Run'), ''); }

doubleClick();
say(await until(() => existsSync(note)), 'a double click starts the program');
say(null, 'running', programs().replaceAll('\n', ' | '));
let me = await Client.local(home, true);
await wait(6000);
picture('1-first-window');
say(/--app=|Safari/.test(sh(`ps -axo args | grep -E -- '--app=http|MacOS/Safari' | grep -v grep`)), 'a browser opened by itself');
let state = await me.call('state');
say(!!state.programs.versions.claude, 'Claude Code is found although Finder knows no PATH', JSON.stringify(state.programs));

// Three pictures at once, no word typed. Claude Code is there, but nobody has signed in.
const drop = async (file, name) => {
	const answer = await me.get(`/api/new?${new URLSearchParams({ file: name, quick: false })}`, { method: 'POST', body: readFileSync(resolve('docs/pictures', file)) });
	if (!answer.ok) throw new Error(await answer.text());
	return (await answer.json()).id;
};
const ids = [await drop('hammer.png', 'honey hammer.png'), await drop('trident.png', 'trident.png'), await drop('hammer.png', 'second hammer.png')];
const now = async () => (state = await me.call('state'));
const states = () => ids.map((id) => state.jobs.find((job) => job.id === id)?.state).join(', ');
say(await until(async () => (await now()).trouble?.kind === 'signin', 90000), 'without a sign-in it says so and waits', JSON.stringify(state.trouble));
await wait(1500);
picture('2-sign-in');
const quit = async () => {
	await me.call('quit').catch(() => {});
	return until(() => !programs(), 15000);
};
say(await quit(), 'it ends when told', programs());
say(!existsSync(note), 'and leaves nothing behind');

// From here on a stand-in plays Claude Code: the pages, the engine and Blockbench are the real ones.
const bin = join(homedir(), '.local/bin'), seen = join(homedir(), 'standin');
for (const folder of [bin, seen]) mkdirSync(folder, { recursive: true });
writeFileSync(join(seen, 'mood.json'), JSON.stringify({ slow: 4000, real: true }));
copyFileSync(resolve('tests/lantern/order.json'), join(seen, 'order.json'));
// A finished model with 254 cubes, made in this program, for its build video.
const shelf = join(home, 'desks/lantern'), at = Date.now();
mkdirSync(join(shelf, 'session-A/history'), { recursive: true });
mkdirSync(join(shelf, 'refs'));
for (const name of ['history/0001.bbmodel', 'model.bbmodel']) copyFileSync(resolve('tests/lantern/model.bbmodel'), join(shelf, 'session-A', name));
writeFileSync(join(shelf, 'session-A/history/list.json'), JSON.stringify([{ n: 1, at, file: '0001.bbmodel', by: 'ai', label: '', title: '@title.animation', stage: 'animation', cubes: 254, textures: 2, animations: 1, print: 'x', keep: true }]));
writeFileSync(join(shelf, 'desk.json'), JSON.stringify({ v: 1, id: 'lantern', name: 'Mushroom lantern', created: at, sessions: [{ slot: 'A', stage: 'animation', job: { state: 'done', finished: true, began: at, ended: at } }] }));
rmSync(join(bin, 'claude'), { force: true });
writeFileSync(join(bin, 'claude'), `#!/bin/sh\nSTANDIN='${seen}' exec '${process.execPath}' '${resolve('tests/claude.cjs')}' "$@"\n`, { mode: 0o755 });
doubleClick();
await until(() => existsSync(note));
await wait(2000);
me = await Client.local(home, true);
say(await until(async () => (await now()).jobs.filter((job) => job.state === 'making').length === 2, 60000), 'opened again it goes on by itself: two at once, one waits', states());
await wait(9000);
picture('3-being-made');
say(!!await until(async () => (await now()) && ids.every((id) => state.jobs.find((job) => job.id === id)?.state === 'done'), 240000), 'all three are finished', state.jobs.map((job) => `${job.state} ${job.problem ?? ''}`.trim()).join(', '));
say(null, 'what the browser draws with', sh(`ps -axo args | grep -o 'use-angle=[a-z-]*' | sort | uniq -c`).replaceAll('\n', ', '));
await wait(1500);
picture('4-finished');
const model = await (await me.get(`/api/model/${ids[0]}`)).json().catch(() => null);
say(model?.elements?.length >= 2, 'the model is saved', `${model?.elements?.length} cubes`);
const cuts = JSON.parse(JSON.parse(model?.weapon_kit || '{}').stance ?? '{}').combo;
say(cuts?.length === 3, 'it is held and strikes three times', `${cuts}`);

await me.call('change', ids[0], [{ part: 'Blade', bones: ['blade'], wish: 'Blade (bones: blade): make it thicker', label: 'Blade: thicker' }]);
say(await until(async () => (await now()).jobs.find((job) => job.id === ids[0]).compare, 90000), 'a change is made and stands beside the old one');
const mod = join(homedir(), 'my mod');
mkdirSync(mod, { recursive: true });
writeFileSync(join(mod, 'build.gradle'), "plugins { id 'net.neoforged.moddev' version '2.0.1' }\nversion = '1.0'\n");
writeFileSync(join(mod, 'gradle.properties'), 'minecraft_version=1.21.1\nmod_id=my_mod\n');
const kept = await me.call('save', ids[1], { folder: mod }).catch((error) => ({ error: error.message }));
say(kept.files?.length >= 3, 'the files for the game are in the mod', JSON.stringify(kept.files ?? kept));

/** Films the lantern, and has Apple's own player look at the result. */
const film = async (name, choice, minutes) => {
	const since = Date.now(), lantern = async () => (await now()).jobs.find((job) => job.id === 'lantern.A'), before = (await lantern()).films.length;
	await me.call('film', 'lantern.A', { length: 30, ending: true, ...choice });
	await wait(20000);
	picture(`film-${name}`);
	let last;
	const made = await until(async () => { const job = await lantern(); last = job.film ?? last; return !job.film && job; }, minutes * 60_000);
	const reel = made?.films?.length > before && made.films.at(-1);
	say(!!reel, `a build video, ${name}`, reel ? `${reel.seconds} s, ${Math.round(reel.bytes / 1e6)} MB, by ${reel.by}, took ${Math.round((Date.now() - since) / 1000)} s` : JSON.stringify({ problem: made?.filmProblem, last }));
	if (!reel) return void (await me.call('filmStop', 'lantern.A'));
	const file = join(shelf, 'session-A/films', reel.file), copy = join(out, `film-${name}.mp4`);
	copyFileSync(file, copy);
	sh(`qlmanage -t -s 900 -o "${out}" "${copy}"`);
	say(existsSync(`${copy}.png`) && statSync(`${copy}.png`).size > 20000, "Apple's own reader opens it", sh(`mdimport "${copy}"; sleep 2; mdls -name kMDItemCodecs -name kMDItemDurationSeconds -name kMDItemPixelWidth "${copy}"`).replaceAll('\n', ' '));
};
await film('chrome', { tall: false }, 14);
say(sh(`ps -axo args | grep -- '--headless=new' | grep -v grep`) === '', 'no unseen browser is left');

doubleClick();
await wait(4000);
say(programs().split('\n').length === 1, 'still one program', programs().replaceAll('\n', ' | '));

// The same page in Safari.
sh(`pkill -x 'Google Chrome'`);
await wait(2000);
me.close();
const { port, secret } = JSON.parse(readFileSync(note, 'utf8'));
const key = await (await fetch(`http://127.0.0.1:${port}/again`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } })).text();
execFileSync('open', ['-a', 'Safari', `http://127.0.0.1:${port}/#k=${key}`]);
me = await Client.local(home, true);
await wait(5000);
picture('5-safari');
await me.call('change', ids[2], [{ part: 'Blade', bones: ['blade'], wish: 'Blade (bones: blade): make it longer', label: 'Blade: longer' }]);
say(await until(async () => (await now()).jobs.find((job) => job.id === ids[2]).compare, 120000), 'Safari runs Blockbench too', JSON.stringify(state.jobs.find((job) => job.id === ids[2])?.problem));
await wait(2000);
picture('6-safari-changed');
// No film here: Safari reads nothing back of a window painted over again (Dec 2026), and the app says so.
me.close();
sh('pkill -x Safari');

// With nobody there it ends by itself.
const alone = Date.now();
say(await until(() => !programs(), 170000), 'it ends by itself after the last window is closed', `${Math.round((Date.now() - alone) / 1000)} s`);
writeFileSync(join(out, 'result.txt'), `${lines.join('\n')}\n`);
process.exit(lines.some((line) => line.startsWith('NO')) ? 1 : 0);
