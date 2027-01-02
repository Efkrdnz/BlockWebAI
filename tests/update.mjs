// An old version becomes a new one, with a server on this computer in the place of GitHub. Everything that can go wrong goes
// wrong first. On a Mac it is opened the way Finder does it too, fresh from the downloads.
//   node tests/update.mjs <zip of the old version> <zip of the new one> <version of the new one> [<folder for pictures>]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from './client.mjs';

const mac = process.platform === 'darwin', windows = process.platform === 'win32';
const [oldZip, newZip] = process.argv.slice(2, 4).map((path) => resolve(path));
const [next, out] = process.argv.slice(4);
const FILE = mac ? 'BlockWebAI-mac.zip' : windows ? 'BlockWebAI-windows.zip' : 'BlockWebAI-linux.zip';
const work = realpathSync(mkdtempSync(join(tmpdir(), 'bwai update ')));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let bad = 0;
const say = (ok, what, more = '') => { if (ok === false) bad++; console.log(`${ok === null ? '--' : ok ? 'ok' : 'NO'}  ${what}${more !== '' ? `: ${more}` : ''}`); };
const until = async (test, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const found = await test(); if (found) return found; } return null; };
const system = (name) => (windows ? join(process.env.SystemRoot, 'System32', `${name}.exe`) : name);

// ---- zips, good and bad

const unzip = (zip, to) => { mkdirSync(to, { recursive: true }); mac ? execFileSync('ditto', ['-x', '-k', zip, to]) : windows ? execFileSync(system('tar'), ['-xf', zip, '-C', to]) : execFileSync('unzip', ['-q', zip, '-d', to]); };
const zipped = (folder, name, zip) => { rmSync(zip, { force: true }); mac ? execFileSync('ditto', ['-c', '-k', '--keepParent', join(folder, name), zip]) : windows ? execFileSync(system('tar'), ['-a', '-cf', zip, '-C', folder, name]) : execFileSync('zip', ['-qry', zip, name], { cwd: folder }); return zip; };
const NAME = mac ? 'BlockWebAI.app' : windows ? 'BlockWebAI.exe' : 'blockwebai';
/** A program that knows its number, and then does not open. */
function broken() {
	const folder = join(work, 'broken');
	mkdirSync(folder);
	const script = `#!/bin/sh\n[ "$1" = --version ] && echo "BlockWebAI ${next}" && exit 0\nexit 3\n`;
	if (windows) {
		const source = join(folder, 'broken.cs');
		writeFileSync(source, `class P { static int Main(string[] a) { if (a.Length == 1 && a[0] == "--version") { System.Console.WriteLine("BlockWebAI ${next}"); return 0; } return 3; } }`);
		execFileSync(join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['/nologo', `/out:${join(folder, NAME)}`, source]);
	} else if (mac) {
		unzip(newZip, folder);
		writeFileSync(join(folder, NAME, 'Contents/MacOS/blockwebai'), script, { mode: 0o755 });
		execFileSync('codesign', ['--force', '--sign', '-', join(folder, NAME)], { stdio: 'ignore' });
	} else writeFileSync(join(folder, NAME), script, { mode: 0o755 });
	return zipped(folder, NAME, join(work, 'broken.zip'));
}
/** The right file, but it is not a program for any computer. */
function mute() {
	const folder = join(work, 'mute');
	mkdirSync(folder);
	if (mac) { unzip(newZip, folder); writeFileSync(join(folder, NAME, 'Contents/MacOS/blockwebai'), 'nothing'); } else writeFileSync(join(folder, NAME), 'nothing', { mode: 0o755 });
	return zipped(folder, NAME, join(work, 'mute.zip'));
}

// ---- the stand-in for GitHub

let latest = null, file = newZip, slow = 0;
const asked = [];
const github = http.createServer(async (request, answer) => {
	asked.push(request.url);
	if (request.url === '/latest/download/latest.json' && latest) return answer.end(JSON.stringify(latest));
	// The real one sends everybody on to another address.
	if (request.url === `/download/v${next}/${FILE}`) return answer.writeHead(302, { location: '/store/file' }).end();
	if (request.url !== '/store/file') return answer.writeHead(404).end('Not Found');
	const data = readFileSync(file);
	answer.writeHead(200, { 'content-length': data.length });
	for (let at = 0; at < data.length && !answer.destroyed; at += 1 << 20) { answer.write(data.subarray(at, at + (1 << 20))); if (slow) await wait(slow); }
	answer.end();
});
await new Promise((done) => github.listen(0, '127.0.0.1', done));
const RELEASES = `http://127.0.0.1:${github.address().port}`;
const release = (zip, version = next, sha256 = createHash('sha256').update(readFileSync(zip)).digest('hex')) => { file = zip; latest = { version, news: 'Better swords', files: { [FILE]: { sha256, size: statSync(zip).size } } }; };

// ---- a person's things

const person = join(work, 'person'), home = join(person, 'BlockWebAI');
const lantern = resolve(dirname(process.argv[1]), 'lantern/model.bbmodel');
function belongings(home) {
	const shelf = join(home, 'desks/lantern'), at = 1_760_000_000_000;
	mkdirSync(join(shelf, 'session-A/history'), { recursive: true });
	mkdirSync(join(shelf, 'refs'));
	mkdirSync(join(home, '.program'), { recursive: true });
	for (const name of ['history/0001.bbmodel', 'model.bbmodel']) cpSync(lantern, join(shelf, 'session-A', name));
	writeFileSync(join(shelf, 'session-A/history/list.json'), JSON.stringify([{ n: 1, at, file: '0001.bbmodel', by: 'ai', label: '', title: '@title.animation', stage: 'animation', cubes: 254, textures: 2, animations: 1, print: 'x', keep: true }]));
	writeFileSync(join(shelf, 'desk.json'), JSON.stringify({ v: 1, id: 'lantern', name: 'Mushroom lantern', created: at, sessions: [{ slot: 'A', stage: 'animation', job: { state: 'done', finished: true, began: at, ended: at } }] }));
	writeFileSync(join(home, '.program/settings.json'), JSON.stringify({ language: 'tr', many: 3, folder: '/my/mod', ways: 1, made: 'plain-1.21.4', shell: [process.execPath, '-e', 'setTimeout(() => {}, 1e9)'] }));
}
belongings(home);
for (const [folder, name] of [['.claude', '.credentials.json'], ['.codex', 'auth.json']]) { mkdirSync(join(person, folder)); writeFileSync(join(person, folder, name), '{"signed":"in"}'); }
/** What must be the same afterwards, byte for byte. */
const print = (folder) => Object.fromEntries(readdirSync(folder, { recursive: true }).map(String).sort().filter((name) => statSync(join(folder, name)).isFile() && !/running\.json|devices\.json/.test(name)).map((name) => [name, createHash('sha256').update(readFileSync(join(folder, name))).digest('hex')]));
const differs = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((name) => a[name] !== b[name]).join(', ');

// ---- the old version, in a folder with a space and a name of the person's own

const shelf = join(work, 'My programs');
unzip(oldZip, shelf);
const mine = join(shelf, mac ? 'Block Web.app' : windows ? 'Block Web (1).exe' : 'block web');
renameSync(join(shelf, NAME), mine);
const inside = (place) => (mac ? join(place, 'Contents/MacOS/blockwebai') : place);
const env = { ...process.env, HOME: person, USERPROFILE: person, BLOCKWEBAI_HOME: home, BLOCKWEBAI_STAY: '1', BLOCKWEBAI_RELEASES: RELEASES, BLOCKWEBAI_BROWSER: join(work, 'none') };
const program = spawn(inside(mine), ['--silent', '--port', '48733'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
// Nothing is left running when this script stumbles.
process.on('exit', () => windows || spawnSync('pkill', ['-f', work]));
const firstLine = new Promise((done) => createInterface({ input: program.stdout }).once('line', done));
const sum = (path) => createHash('sha256').update(readFileSync(inside(path))).digest('hex');
await firstLine;
let me = await Client.local(home, true);
const { version: old } = await me.call('state');
const before = sum(mine);
const look = () => me.call('lookForUpdate').catch((error) => error.message);
const now = async () => (await me.call('state')).update;
const workshop = join(shelf, '.blockwebai-update');
const untouched = async (what, why) => {
	await wait(300);
	const state = await until(async () => { const update = await now(); return update?.step === 'there' && why.test(update.problem) && update; }, 20000) ?? await now();
	say(why.test(state?.problem) && sum(mine) === before && program.exitCode === null && !existsSync(workshop), what, state?.problem || JSON.stringify(state));
};
say(null, 'from', `${old} to ${next}, ${process.platform} ${process.arch}`);

say(await look() === false && !(await now()), 'without a release there is nothing to say');
release(newZip, old);
say(await look() === false && !(await now()), 'its own version is not new');
for (const odd of ['0.0.1', `${next}-beta`, '99.9.9/../../x']) { release(newZip, odd); if (await look() !== false || await now()) say(false, 'taken for a newer one', odd); }
release(newZip);
say(await look() === true && (await now()).version === next, 'a newer one is offered');
const downloads = () => asked.filter((url) => url.startsWith('/store')).length;
await wait(1500);
say(downloads() === 0, 'nothing is downloaded before the button is pressed');

release(newZip, next, 'f'.repeat(64));
await look();
await me.call('getUpdate');
await untouched('a file with another checksum is thrown away', /birebir/);
const torn = join(work, 'torn.zip');
writeFileSync(torn, readFileSync(newZip).subarray(0, 300_000));
release(newZip);
file = torn;
await look();
await me.call('getUpdate');
await untouched('a download that ends too early is thrown away', /birebir/);
release(mute());
await look();
await me.call('getUpdate');
await untouched('a program that does not start here is thrown away', mac ? /birebir/ : /açılmıyor/);
if (!windows && process.getuid()) {
	release(newZip);
	await look();
	chmodSync(shelf, 0o555);
	await me.call('getUpdate');
	await untouched('a folder that may not be written to is named', /My programs/);
	chmodSync(shelf, 0o755);
}
release(newZip);
slow = 300;
await look();
await me.call('getUpdate');
say(!!await until(async () => { const update = await now(); return update.step === 'loading' && update.percent > 0; }), 'the download shows how far it is');
await me.call('noUpdate');
say(!!await until(async () => (await now()).step === 'there' && !existsSync(workshop), 10000), 'it can be called off');
slow = 0;

// An AI that works, here in its own terminal.
await me.call('startAi', (await me.call('state')).jobs[0].id, 'custom', { cols: 80, rows: 24 });
await me.call('getUpdate');
say(!!await until(async () => (await now()).step === 'waiting'), 'it waits while an AI works');
await wait(4000);
say((await now()).step === 'waiting' && program.exitCode === null && sum(mine) === before, 'and goes on waiting');
await me.call('noUpdate');
await until(async () => (await now()).step === 'there', 10000);

/** The line breaks, the page dials again with the cookie it has. */
const again = async (from) => {
	const open = await until(() => { try { const note = JSON.parse(readFileSync(join(home, '.program/running.json'), 'utf8')); return note.secret !== from && note; } catch { return null; } }, 90000);
	if (!open) return null;
	return await until(() => me.dial().then(() => true, () => false), 15000) && open;
};
const secret = () => JSON.parse(readFileSync(join(home, '.program/running.json'), 'utf8')).secret;
// The terminal has to end, or it goes on waiting.
await me.call('stopAi', (await me.call('state')).jobs[0].id);
await until(async () => (await me.call('state')).jobs[0].live.ai === 'off', 10000);

release(broken());
await look();
let was = secret();
await me.call('getUpdate');
let open = await again(was);
let state = open && await me.call('state');
say(state?.version === old && sum(mine) === before && !!state.update?.problem, 'a new version that does not open makes room for the old one', state?.update?.problem);
say(open?.port === 48733 && state?.jobs.length === 1, 'at the same address, with the same models');
say(!!await until(() => !existsSync(workshop), 20000), 'and nothing is left lying around');

release(newZip);
// Closing once has written down what had changed.
const things = print(person);
was = secret();
const began = Date.now();
await me.call('getUpdate');
open = await again(was);
state = open && await me.call('state');
say(state?.version === next && sum(mine) !== before && !state.update, 'the new version has taken over', `${state?.version}, ${Date.now() - began} ms from the press to the new page`);
say(open?.port === 48733, 'at the same address, and the same page is let in without a new key');
say(state?.language === 'tr' && state.settings.many === 3 && state.settings.folder === '/my/mod' && state.jobs[0]?.name === 'Mushroom lantern', 'language, settings and models are there');
say(!!await until(() => !existsSync(workshop), 40000), 'the old version is gone', existsSync(workshop) ? readdirSync(workshop, { recursive: true }).join(', ') : '');
say(!differs(things, print(person)), "the person's files and the sign-ins of Claude Code and Codex are the same, byte for byte", `${Object.keys(things).length} files ${differs(things, print(person))}`);
say(readdirSync(shelf).join() === basename(mine), 'in the folder lies only the program, under its own name', readdirSync(shelf).join());
if (mac) say(spawnSync('codesign', ['--verify', '--strict', mine]).status === 0, 'its signature is whole');
await until(() => program.exitCode !== null, 10000);
say(program.exitCode === 0, 'the old program has ended');
await me.call('quit').catch(() => {});
await until(() => !existsSync(join(home, '.program/running.json')), 15000);

// Offline it opens as ever.
await new Promise((done) => (github.closeAllConnections(), github.close(done)));
const alone = spawn(inside(mine), ['--silent'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((done) => createInterface({ input: alone.stdout }).once('line', done));
me = await Client.local(home, true);
await wait(2500);
say(!(await now()) && (await me.call('state')).version === next, 'without a network it opens and says nothing');
await me.call('quit').catch(() => {});
await until(() => alone.exitCode !== null, 15000);
rmSync(work, { recursive: true, force: true, maxRetries: 5 });
console.log(bad ? `${bad} went wrong` : 'All is well');
process.exit(bad ? 1 : 0);
