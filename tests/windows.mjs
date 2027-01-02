// Opens BlockWebAI.exe on a real Windows and makes the build video there, with each browser that it may find.
// Only for a machine that is thrown away afterwards: it writes into the documents and closes the browsers.
//   node tests/windows.mjs <blockwebai.exe> <folder for notes>
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from './client.mjs';

const [program, out] = process.argv.slice(2).map((path) => resolve(path));
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const sh = (command) => { const { stdout, stderr } = spawnSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8', maxBuffer: 2 ** 26 }); return `${stdout}${stderr}`.trim(); };
const lines = [];
const say = (ok, what, more = '') => { lines.push(`${ok === null ? '--' : ok ? 'ok' : 'NO'}  ${what}${more ? `: ${more}` : ''}`); console.log(lines.at(-1)); };
const until = async (test, ms = 40000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(300)) { const found = await test(); if (found) return found; } return null; };
const home = join(sh('[Environment]::GetFolderPath("MyDocuments")'), 'BlockWebAI');
const note = join(home, '.program/running.json'), log = join(home, '.program/log.txt');
const pf = process.env.ProgramFiles, x86 = process.env['ProgramFiles(x86)'];
const BROWSERS = { chrome: [`${pf}\\Google\\Chrome\\Application\\chrome.exe`, `${x86}\\Google\\Chrome\\Application\\chrome.exe`].find(existsSync), edge: [`${x86}\\Microsoft\\Edge\\Application\\msedge.exe`, `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`].find(existsSync) };
say(null, 'system', sh('(Get-CimInstance Win32_OperatingSystem).Caption + ", " + (Get-CimInstance Win32_Processor).NumberOfLogicalProcessors + " processors"'));
say(null, 'browsers', Object.entries(BROWSERS).map(([name, path]) => `${name} ${path ? sh(`(Get-Item '${path}').VersionInfo.ProductVersion`) : 'missing'}`).join(', '));
say(null, 'documents', home);

// A finished model with 254 cubes, made in this program, and the order of its video, so that no AI is needed.
const shelf = join(home, 'desks/lantern'), at = Date.now();
mkdirSync(join(shelf, 'session-A/history'), { recursive: true });
mkdirSync(join(shelf, 'session-A/films'));
mkdirSync(join(shelf, 'refs'));
for (const name of ['history/0001.bbmodel', 'model.bbmodel']) copyFileSync(resolve('tests/lantern/model.bbmodel'), join(shelf, 'session-A', name));
writeFileSync(join(shelf, 'session-A/films/order-0001.json'), JSON.stringify({ ...JSON.parse(readFileSync(resolve('tests/lantern/order.json'), 'utf8')), length: 30 }));
writeFileSync(join(shelf, 'session-A/history/list.json'), JSON.stringify([{ n: 1, at, file: '0001.bbmodel', by: 'ai', label: '', title: '@title.animation', stage: 'animation', cubes: 254, textures: 2, animations: 1, print: 'x', keep: true }]));
writeFileSync(join(shelf, 'desk.json'), JSON.stringify({ v: 1, id: 'lantern', name: 'Mushroom lantern', created: at, sessions: [{ slot: 'A', stage: 'animation', job: { state: 'done', finished: true, began: at, ended: at } }] }));

let me;
const unseen = () => sh(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '--headless' -and $_.CommandLine -notmatch '--type=' -and $_.Name -ne 'powershell.exe' } | ForEach-Object { "$($_.ProcessId) from $($_.ParentProcessId): $($_.Name)" }`).replaceAll(/\r?\n/g, ', ');
const open = async (env = {}) => {
	rmSync(note, { force: true });
	spawn(program, [], { env: { ...process.env, ...env }, detached: true, stdio: 'ignore' }).unref();
	if (!(await until(() => existsSync(note)))) return say(false, 'the program starts');
	await wait(1500);
	me = await Client.local(home, true);
};
const close = async () => {
	await me.call('quit').catch(() => {});
	await until(() => !existsSync(note), 15000);
	sh('Get-Process chrome,msedge -ErrorAction SilentlyContinue | Stop-Process -Force');
	await wait(1500);
};
const lantern = async () => (await me.call('state')).jobs.find((job) => job.id === 'lantern.A');
const film = async (name, choice = {}, minutes = 15) => {
	const since = Date.now(), before = (await lantern()).films.length, seen = [];
	const gone = () => Math.round((Date.now() - since) / 1000);
	await me.call('film', 'lantern.A', { length: 30, ending: true, tall: false, ...choice });
	let last, phase;
	const made = await until(async () => {
		const job = await lantern();
		if (job.film?.phase !== phase) {
			phase = job.film?.phase;
			seen.push(`${gone()} s ${phase ?? 'over'}`);
			if (phase === 'opening') { await wait(4000); seen.push(`[${unseen() || 'no unseen browser'}]`); }
		}
		last = job.film ?? last;
		return !job.film && job;
	}, minutes * 60_000);
	const reel = made?.films?.length > before && made.films.at(-1);
	say(!!reel, `a build video, ${name}`, reel ? `${reel.seconds} s, ${Math.round(reel.bytes / 1e6)} MB, by ${reel.by}, took ${gone()} s` : JSON.stringify({ problem: made?.filmProblem, after: `${gone()} s`, last }));
	say(null, 'how it went', seen.join(', '));
	if (reel) copyFileSync(join(shelf, 'session-A/films', reel.file), join(out, `film-${name}.mp4`));
	else await me.call('filmStop', 'lantern.A').catch(() => {});
	await wait(3000);
	say(!unseen(), 'no unseen browser is left', unseen());
};

await open();
await film('as it comes');
await close();
if (BROWSERS.edge) {
	await open({ BLOCKWEBAI_BROWSER: BROWSERS.edge });
	await film('edge');
	await close();
}
// Drawn in the open window, for a computer whose browser does not work out of sight.
await open();
await film('in the open window', { own: true }, 20);
await close();
// A computer that lets no browser start out of sight: this one ends at once, with a fault and without one.
for (const [name, program] of [['after a browser that fails at once', 'where.exe'], ['after a browser that ends at once', 'hostname.exe']]) {
	await open({ BLOCKWEBAI_UNSEEN: `C:\\Windows\\System32\\${program}` });
	await film(name, {}, 20);
	await close();
}
if (existsSync(log)) { cpSync(log, join(out, 'log.txt')); console.log(readFileSync(log, 'utf8').slice(-12000)); }
writeFileSync(join(out, 'result.txt'), `${lines.join('\n')}\n`);
process.exit(lines.some((line) => line.startsWith('NO')) ? 1 : 0);
