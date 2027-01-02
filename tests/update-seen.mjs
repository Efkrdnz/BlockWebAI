// The same as a person sees it: opened with a double click, in the browser of this computer, with pictures.
// Only for a machine that is thrown away afterwards: it writes into the home folder and closes the browsers.
//   node tests/update-seen.mjs <zip of the old version> <zip of the new one> <version of the new one> <folder for pictures>
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from './client.mjs';

const mac = process.platform === 'darwin';
const [oldZip, newZip] = process.argv.slice(2, 4).map((path) => resolve(path));
const next = process.argv[4], out = resolve(process.argv[5]);
const home = mac ? join(homedir(), 'BlockWebAI') : join(homedir(), 'Documents/BlockWebAI');
const note = join(home, '.program/running.json');
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (test, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(200)) { const found = await test(); if (found) return found; } return null; };
const lines = [];
let bad = 0;
const say = (ok, what, more = '') => { if (ok === false) bad++; lines.push(`${ok === null ? '--' : ok ? 'ok' : 'NO'}  ${what}${more !== '' ? `: ${more}` : ''}`); console.log(lines.at(-1)); writeFileSync(join(out, 'notes.txt'), lines.join('\n')); };
const sh = (command) => { const { stdout, stderr } = spawnSync('/bin/bash', ['-c', command], { encoding: 'utf8' }); return `${stdout}${stderr}`.trim(); };
const powershell = (command) => spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).stdout?.trim();
const picture = (name) => (mac ? spawnSync('screencapture', ['-x', join(out, `${name}.png`)]) : powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height; [System.Drawing.Graphics]::FromImage($p).CopyFromScreen(0, 0, 0, 0, $p.Size); $p.Save('${join(out, `${name}.png`)}')`));

const data = readFileSync(newZip), FILE = mac ? 'BlockWebAI-mac.zip' : 'BlockWebAI-windows.zip';
const latest = JSON.stringify({ version: next, news: 'Better swords', files: { [FILE]: { sha256: createHash('sha256').update(data).digest('hex'), size: data.length } } });
const github = http.createServer((request, answer) => (request.url.endsWith('latest.json') ? answer.end(latest) : request.url.endsWith(FILE) ? answer.writeHead(200, { 'content-length': data.length }).end(data) : answer.writeHead(404).end()));
await new Promise((done) => github.listen(0, '127.0.0.1', done));
const RELEASES = `http://127.0.0.1:${github.address().port}`;
// What is opened with a double click knows only the system's own words.
if (mac) execFileSync('launchctl', ['setenv', 'BLOCKWEBAI_RELEASES', RELEASES]);
if (mac) for (const folder of ['Google/Chrome', 'Microsoft Edge']) { const place = join(homedir(), 'Library/Application Support', folder); mkdirSync(place, { recursive: true }); writeFileSync(join(place, 'First Run'), ''); }

const unzip = (to) => { rmSync(to, { recursive: true, force: true }); mkdirSync(to, { recursive: true }); mac ? execFileSync('ditto', ['-x', '-k', oldZip, to]) : execFileSync(join(process.env.SystemRoot, 'System32/tar.exe'), ['-xf', oldZip, '-C', to]); };
const doubleClick = (place) => (mac ? spawnSync('open', [place]) : spawn('cmd.exe', ['/c', 'start', '', place], { env: { ...process.env, BLOCKWEBAI_RELEASES: RELEASES }, stdio: 'ignore' }));
const open = () => { try { return JSON.parse(readFileSync(note, 'utf8')); } catch { return null; } };
const version = (place) => spawnSync(mac ? join(place, 'Contents/MacOS/blockwebai') : place, ['--version'], { encoding: 'utf8' }).stdout.trim();
const running = () => (mac ? sh(`ps -axo args | grep -i blockwebai | grep -v -E 'grep|node|--app=|Helper'`) : powershell(`Get-Process BlockWebAI -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }`))?.replaceAll('\n', ' | ');

/** @returns whether it got as far as being open */
async function round(name, place) {
	console.log(`\n${name}: ${place}`);
	doubleClick(place);
	if (!await until(open, 25000)) { picture(`${name}-0-not-open`); return false; }
	let me = await Client.local(home, true);
	say(null, 'running', running());
	await until(async () => (await me.call('state')).update, 15000);
	await wait(4000);
	picture(`${name}-1-button`);
	const { secret } = open();
	me.call('getUpdate').catch(() => {});
	await until(async () => { picture(`${name}-2-on-its-way`); return true; });
	const now = await until(() => { const note = open(); return note && note.secret !== secret && note; }, 90000);
	if (!now) {
		picture(`${name}-3-failed`);
		say(false, 'it became the new version', JSON.stringify((await me.call('state').catch(() => null))?.update));
	} else {
		say(now.version === next, 'it became the new version', now.version);
		// It is thrown away when a page has reached the new program, and no page but the browser's knows of it yet.
		say(!!await until(() => !existsSync(join(place, '../.blockwebai-update')), 11000), "the browser's page found the new program by itself, and the old version is gone");
		await wait(2000);
		picture(`${name}-3-new`);
		me = await Client.local(home, true);
		const state = await me.call('state');
		say(!state.update, 'and offers nothing more', state.update?.problem);
		say(version(place) === `BlockWebAI ${next}`, 'in its old place', version(place));
		say(null, 'running', running());
		if (mac) say(null, 'marks on the new app', sh(`xattr -lr "${place}" | head -3`).replaceAll('\n', ' | '));
	}
	await me.call('quit').catch(() => {});
	await until(() => !open(), 15000);
	await wait(1500);
	doubleClick(place);
	const later = await until(open, 25000);
	say(later?.version === next, 'a double click opens the new one', later?.version);
	if (!later) picture(`${name}-4-not-open`);
	else await Client.local(home, true).then((me) => me.call('quit')).catch(() => {});
	await until(() => !open(), 15000);
	await wait(1500);
	return true;
}

if (mac) {
	say(null, 'system', sh('sw_vers -productVersion; uname -m; csrutil status; spctl --status').replaceAll('\n', ', '));
	const apps = '/Applications';
	rmSync(join(apps, 'BlockWebAI.app'), { recursive: true, force: true });
	unzip(join(homedir(), 'unpacked'));
	execFileSync('ditto', [join(homedir(), 'unpacked/BlockWebAI.app'), join(apps, 'BlockWebAI.app')]);
	say(await round('applications', join(apps, 'BlockWebAI.app')), 'it opens from Applications');
	// Straight from a browser's download, allowed by the person, and never moved: the system runs it from a place of its own.
	const downloads = join(homedir(), 'Downloads/new');
	unzip(downloads);
	const mark = `00c1;${Math.floor(Date.now() / 1000).toString(16)};Safari;`;
	sh(`find "${downloads}/BlockWebAI.app" -exec xattr -w com.apple.quarantine "${mark}" {} +`);
	const opened = await round('downloads', join(downloads, 'BlockWebAI.app'));
	say(null, 'it opens from the downloads', String(opened));
} else {
	const desktop = join(homedir(), 'Desktop');
	unzip(join(homedir(), 'unpacked'));
	mkdirSync(desktop, { recursive: true });
	writeFileSync(join(desktop, 'BlockWebAI.exe'), readFileSync(join(homedir(), 'unpacked/BlockWebAI.exe')));
	say(await round('desktop', join(desktop, 'BlockWebAI.exe')), 'it opens from the desktop');
}
console.log(bad ? `${bad} went wrong` : 'All is well');
process.exit(bad ? 1 : 0);
