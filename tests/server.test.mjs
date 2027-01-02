// The program itself, with a stand-in for the Blockbench page. No browser needed.
//   npm test            BLOCKWEBAI_BIN=<file> to test another build than target/debug
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Client } from './client.mjs';

const windows = process.platform === 'win32';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const BUILT = process.env.BLOCKWEBAI_BIN || join(root, 'target/debug', windows ? 'blockwebai.exe' : 'blockwebai');
/** Words in front of the program: with ["wine"] the Windows build is tried on Linux. */
const RUN = JSON.parse(process.env.BLOCKWEBAI_RUN || '[]');
const home = realpathSync(mkdtempSync(join(tmpdir(), 'bwai-test-')));
/** Nothing of the computer's own is found from here, only the stand-in for Claude Code. */
const bin = join(home, 'bin');
const nowhere = join(home, 'nowhere');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** It may change itself, so it is a copy that does it. */
const BIN = process.platform === 'linux' && !RUN.length ? join(home, 'program/blockwebai') : BUILT;
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** What a file of Blockbench holds, as far as the program itself looks into it. */
const BLADE = {
	resolution: { width: 1, height: 1 },
	textures: [{ name: 'blade.png', source: PIXEL }],
	outliner: [{ uuid: 'b', name: 'blade', origin: [0, 0, 0], children: ['c'] }],
	elements: [{ uuid: 'c', type: 'cube', from: [0, 0, 0], to: [1, 9, 1], rotation: [0, 10, 33], origin: [0, 0, 0], faces: { north: { uv: [0, 0, 1, 1], texture: 0 } } }],
};

const launch = (...args) => spawn(RUN[0] ?? BIN, [...RUN.slice(1), ...(RUN.length ? [BIN] : []), ...args], { env: { ...process.env, ...(RUN.length || windows ? {} : { PATH: bin, HOME: nowhere }), STANDIN: join(home, 'standin'), BLOCKWEBAI_HOME: RUN.length ? `Z:${home}` : home, BLOCKWEBAI_STAY: '1', BLOCKWEBAI_BROWSER: join(bin, 'browser'), BLOCKWEBAI_RELEASES: `http://127.0.0.1:${github.address().port}` }, stdio: ['pipe', 'pipe', 'inherit'] });
const firstLine = (child) => new Promise((resolve, reject) => {
	const lines = createInterface({ input: child.stdout });
	lines.once('line', resolve);
	child.once('exit', (code) => reject(new Error(`It ended with ${code} and said nothing.`)));
	child.once('error', reject);
});
const ended = (child) => (child.exitCode !== null ? Promise.resolve(child.exitCode) : new Promise((resolve) => child.once('exit', resolve)));

/** In the place of GitHub. Says nothing until a test gives it something to say. */
let latest, newest;
const github = http.createServer((request, answer) => (latest && request.url.endsWith('latest.json') ? answer.end(latest) : newest && request.url.endsWith('.zip') ? answer.end(newest) : answer.writeHead(404).end()));

let port, program, entry, me, base;

/** Any request, with any Host. */
const raw = (path, { method = 'GET', headers = {}, body, address = '127.0.0.1' } = {}) => new Promise((resolve, reject) => {
	const request = http.request({ host: address, port, path, method, headers: { host: `${address}:${port}`, ...headers }, agent: false }, (answer) => {
		let text = '';
		answer.on('data', (chunk) => (text += chunk)).on('end', () => resolve({ status: answer.statusCode, headers: answer.headers, text }));
	});
	request.on('error', reject);
	request.end(body);
});
/** What a refused socket was told, or 101. */
const knock = (url, headers) => new Promise((resolve) => {
	const socket = new WebSocket(url, { headers });
	socket.on('open', () => (socket.close(), resolve(101)));
	socket.on('unexpected-response', (_, answer) => resolve(answer.statusCode));
	socket.on('error', () => resolve(0));
});

/** Speaks what frame/agent.js speaks. The “model” is a number that goes up. */
class FakeBlockbench {
	cubes = 0;
	acts = [];
	calls = [];
	constructor({ id, letter, key }) {
		Object.assign(this, { id, letter, key });
		this.closed = new Promise((resolve) => (this.gone = resolve));
		const origin = `http://${letter}.localhost:${port}`;
		this.socket = new WebSocket(`ws://127.0.0.1:${port}/frame?key=${key}`, { headers: { host: `${letter}.localhost:${port}`, origin } });
		this.socket.on('close', () => this.gone());
		this.socket.on('error', () => this.gone());
		this.socket.on('message', (data) => {
			const message = JSON.parse(data);
			if (message.start) return void (this.start = message.start);
			this.socket.send(JSON.stringify({ id: message.id, value: message.call ? this.#call(message.call) : this.#act(message) }));
		});
	}
	facts() {
		return this.cubes ? { uuid: 'u', name: 'model', rev: this.cubes, cubes: this.cubes, textures: this.textures ?? 0, animations: 0 } : null;
	}
	#act({ act, args }) {
		this.acts.push([act, args]);
		if (act === 'compile') return this.cubes ? { facts: this.facts(), content: JSON.stringify({ meta: { creation_time: Date.now(), format_version: '5.0' }, cubes: this.cubes, ...(this.recipe ? { weapon_kit: this.recipe } : {}), ...BLADE }) } : null;
		if (act === 'load') ({ cubes: this.cubes, weapon_kit: this.recipe } = JSON.parse(args[0].content));
		if (act === 'load') this.textures = 1;
		if (act === 'load' || act === 'facts') return this.facts();
		if (act === 'kit') return this.#kit(args[0]);
		if (act === 'recipe') this.recipe = args[0];
		if (act === 'film') return { total: 1, pictures: [PIXEL] };
		return act === 'render' ? args[0].yaws.map(() => PIXEL) : null;
	}
	/** As py/app.py answers, without any Python. The kit itself is asked for once. */
	#kit({ kit, line, files, model, finish }) {
		if (kit) this.kit = Object.keys(kit);
		if (!this.kit) return { need: true };
		const [does, , idea] = line.split(' ');
		return {
			ok: true, said: `did ${does}`, files: does === 'new' ? { 'weapon.py': '# new' } : {},
			pictures: does ? [PIXEL] : [],
			...(does === 'sketch' ? { ideas: files['sketch.py'].endsWith('3') ? ['a', 'b', 'c'] : ['b'] } : {}),
			...(does === 'take' ? { took: idea } : {}),
			...(model || finish ? { model: JSON.stringify({ cubes: this.cubes + 1, ...BLADE }) } : {}),
		};
	}
	#call(call) {
		this.calls.push(call);
		if (call.name === 'bb_texture') this.textures = 1;
		if (['bb_build', 'bb_paint', 'bb_animate'].includes(call.name)) {
			this.cubes++;
			this.socket.send(JSON.stringify({ event: 'change', data: { rev: this.cubes, actor: 'ai', label: `AI: ${call.args.label}` } }));
		}
		if (call.name === 'bb_export') {
			mkdirSync(join(call.args.folder, 'assets'), { recursive: true });
			writeFileSync(join(call.args.folder, 'assets/a.json'), '{}');
			return { content: [{ type: 'text', text: `Written.\n${call.args.folder}/\n  assets/a.json · model · new\nNote: ok` }] };
		}
		return { content: [{ type: 'text', text: `did ${call.name}` }] };
	}
}
/** A browser window that opens every Blockbench it is asked for. */
function hosts(client) {
	client.frames = new Map();
	client.socket.on('message', (data) => {
		const { event, data: news } = JSON.parse(data);
		if (event === 'host') client.frames.set(news.id, new FakeBlockbench(news));
		if (event === 'unhost') client.frames.delete(news.id);
	});
	return client;
}
const mood = (now) => writeFileSync(join(home, 'standin/mood.json'), JSON.stringify(now));
const seen = () => readFileSync(join(home, 'standin/seen.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const job = async (id) => (await me.call('state')).jobs.find((item) => item.id === id);
const reaches = (id, state, ms) => me.until((all) => all.jobs.find((item) => item.id === id)?.state === state, `${id} is ${state}`, ms).then((all) => all.jobs.find((item) => item.id === id));
const picture = Buffer.from(PIXEL.split(',')[1], 'base64');

/** The AI's side: the real `blockwebai mcp`, with the way in that it is given. */
class Ai {
	next = 1;
	waiting = new Map();
	constructor(env) {
		this.child = spawn(RUN[0] ?? BIN, [...RUN.slice(1), ...(RUN.length ? [BIN] : []), 'mcp'], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
		createInterface({ input: this.child.stdout }).on('line', (line) => {
			const message = JSON.parse(line);
			this.waiting.get(message.id)?.(message);
			this.waiting.delete(message.id);
		});
	}
	ask(method, params) {
		const id = this.next++;
		this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
		return new Promise((resolve) => this.waiting.set(id, resolve));
	}
	async tool(name, args = {}) {
		const { result } = await this.ask('tools/call', { name, arguments: args });
		return { bad: !!result.isError, text: result.content.map((part) => part.text ?? `[${part.type}]`).join('\n') };
	}
}

/** As version 0.2 left them: three places, the third never used. */
function oldDesk() {
	const folder = join(home, 'desks/old-desk-1');
	const entry = (n, more) => ({ n, at: n, file: `000${n}.bbmodel`, picture: null, by: 'ai', label: 'x', stage: 'shape', cubes: n, textures: 0, animations: 0, print: `${n}`, keep: false, ...more });
	for (const [slot, list] of [['A', [entry(1, { approved: 'shape' }), entry(2), entry(3, { handedIn: 'animation', approved: 'animation' })]], ['B', [entry(1)]], ['C', []]]) {
		mkdirSync(join(folder, `session-${slot}/history`), { recursive: true });
		writeFileSync(join(folder, `session-${slot}/history/list.json`), JSON.stringify(list));
		for (const { file, cubes } of list) writeFileSync(join(folder, `session-${slot}/history`, file), JSON.stringify({ cubes }));
	}
	mkdirSync(join(folder, 'refs'));
	const place = (slot) => ({ slot, ai: 'claude', stage: 'shape', approved: {}, waiting: null, notes: [], log: [] });
	writeFileSync(join(folder, 'desk.json'), JSON.stringify({ v: 1, id: 'old-desk-1', name: 'Old desk', brief: 'make this', target: '', inOrder: true, created: 1, changed: 2, refs: [], chosen: 'A', sessions: ['A', 'B', 'C'].map(place) }));
}
const install = (name = 'claude') => (copyFileSync(join(root, 'tests/claude.cjs'), join(bin, name)), chmodSync(join(bin, name), 0o755));
before(async () => {
	await new Promise((done) => github.listen(0, '127.0.0.1', done));
	mkdirSync(join(home, '.program'), { recursive: true });
	// Says what it was given, repeats what it hears, and ends when told.
	writeFileSync(join(home, 'shell.cjs'), `
		require('node:fs').writeFileSync('door.txt', process.env.BLOCKWEBAI_DOOR + '\\n' + process.env.BLOCKWEBAI_KEY);
		console.log('ready');
		process.stdin.on('data', (data) => { if (String(data).includes('bitir')) process.exit(7); process.stdout.write('<' + String(data).trim() + '>'); });`);
	const shell = process.env.BLOCKWEBAI_TEST_SHELL ? JSON.parse(process.env.BLOCKWEBAI_TEST_SHELL) : [process.execPath, join(home, 'shell.cjs')];
	writeFileSync(join(home, '.program/settings.json'), JSON.stringify({ shell }));
	mkdirSync(join(home, 'standin'));
	if (BIN !== BUILT) {
		mkdirSync(dirname(BIN));
		copyFileSync(BUILT, BIN);
	}
	mkdirSync(bin);
	mkdirSync(nowhere);
	mood({ picky: true });
	if (!windows) {
		symlinkSync(process.execPath, join(bin, 'node'));
		symlinkSync('/usr/bin/env', join(bin, 'env'));
		install();
		copyFileSync(join(root, 'tests/browser.cjs'), join(bin, 'browser'));
		chmodSync(join(bin, 'browser'), 0o755);
	}
	port = await new Promise((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port: free } = server.address();
			server.close(() => resolve(free));
		});
	});
	oldDesk();
	program = launch('--silent', '--port', String(port));
	entry = await firstLine(program);
	base = `http://127.0.0.1:${port}`;
});
after(async () => {
	me?.close();
	github.close();
	if (program?.exitCode === null) program.kill();
	rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

test('the address it prints opens it, once', async () => {
	assert.ok(entry.startsWith(`${base}/#k=`), entry);
	const key = entry.split('#k=')[1];
	await assert.rejects(Client.enter(base, '/api/enter', { key: 'yanlis' }));
	me = await Client.enter(base, '/api/enter', { key });
	assert.equal(me.device.local, true);
	hosts(me);
	await assert.rejects(Client.enter(base, '/api/enter', { key }), /expired/);
});

test('it speaks English until somebody chooses otherwise', async () => {
	assert.equal((await me.call('state')).language, 'en');
	await assert.rejects(me.call('goOn', 'none'), /no longer there/);
	await assert.rejects(me.call('language', 'xx'));
	await me.call('language', 'tr');
	assert.equal((await me.until((state) => state.language === 'tr', 'the news')).language, 'tr');
	assert.equal(JSON.parse((await raw('/api/me')).text).language, 'tr', 'also before the door');
	await assert.rejects(me.call('goOn', 'none'), /Bu model artık yok/);
	assert.equal(JSON.parse(readFileSync(join(home, '.program/settings.json'), 'utf8')).language, 'tr', 'remembered');
	await me.call('language', 'en');
});

test('strangers stay outside', async () => {
	const cookie = me.cookie;
	for (const name of [`boyle-bir-site.com:${port}`, 'boyle-bir-site.com', '127.0.0.1', `127.0.0.1:${port + 1}`, `i.localhost:${port}`, `aa.localhost:${port}`, `127.0.0.1.nip.io:${port}`]) {
		assert.equal((await raw('/', { headers: { host: name } })).status, 421, `Host ${name}`);
	}
	const json = { 'content-type': 'application/json', cookie };
	for (const origin of ['http://boyle-bir-site.com', 'null', `http://a.localhost:${port}`, `https://127.0.0.1:${port}`, `http://127.0.0.1:${port}.site.com`, undefined]) {
		const headers = origin === undefined ? json : { ...json, origin };
		assert.equal((await raw('/api/enter', { method: 'POST', headers, body: '{"key":"x"}' })).status, 403, `POST from ${origin}`);
		assert.equal((await raw('/api/new?file=a.png', { method: 'POST', headers, body: 'x' })).status, 403, `file from ${origin}`);
		assert.equal(await knock(`ws://127.0.0.1:${port}/ws`, origin === undefined ? { cookie } : { cookie, origin }), 403, `socket from ${origin}`);
	}
	assert.equal(await knock(`ws://127.0.0.1:${port}/ws`, { origin: base }), 401);
	assert.equal(await knock(`ws://127.0.0.1:${port}/ws`, { origin: base, cookie: 'blockwebai=yanlis' }), 401);
	for (const path of ['/desk/x/refs/a.png', '/api/model/x.A', '/api/files/x.A']) assert.equal((await raw(path)).status, 401, path);
	assert.equal((await raw('/api/new?file=a.png', { method: 'POST', headers: { origin: base }, body: 'x' })).status, 401);
	assert.equal((await raw('/again', { method: 'POST', headers: { authorization: 'Bearer yanlis' } })).status, 403);
	assert.deepEqual(JSON.parse((await raw('/api/me')).text), { in: false, local: true, language: 'en', name: null });
});

test("a session's own name serves Blockbench and nothing else", async () => {
	const headers = { host: `a.localhost:${port}`, cookie: me.cookie };
	for (const path of ['/', '/app.js', '/api/me', '/api/model/x.A', '/desk/x/refs/a.png']) assert.equal((await raw(path, { headers })).status, 404, path);
	assert.equal(await knock(`ws://127.0.0.1:${port}/ws`, { ...headers, origin: `http://a.localhost:${port}` }), 404);
	const page = await raw('/bb/index.html', { headers });
	assert.equal(page.status, 200);
	assert.match(page.headers['content-security-policy'], /connect-src 'self' data: blob: ws:;.*frame-ancestors/);
	assert.equal((await raw('/ping', { headers })).status, 200);
	assert.equal((await raw('/bb/../ui/index.html', { headers })).status, 404);
	assert.match((await raw('/')).headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('an old desk opens with its models', { skip: windows || RUN.length > 0 }, async () => {
	const { jobs } = await me.call('state');
	const old = jobs.filter(({ id }) => id.startsWith('old-desk'));
	assert.deepEqual(old.map(({ id, name, state, versions }) => [id, name, state, versions.map(({ title }) => title)]), [['old-desk-1.A', 'Old desk', 'done', ['@title.shape', '@title.animation']], ['old-desk-1.B', 'Old desk B', 'stopped', []]]);
});

const ids = [];
test('three pictures become three models, two at a time, without another word', { skip: windows || RUN.length > 0 }, async () => {
	mood({ picky: true, slow: 700 });
	// A weapon is made from a file, a creature with the engine's own tools.
	for (const [file, wish, kind] of [['mor-kılıç.png', 'Thinner', ''], ['axe.png', '', 'creature'], ['çekiç.png', '', 'creature']]) {
		const answer = await me.get(`/api/new?${new URLSearchParams({ file, wish, kind, quick: false, ...(kind ? { way: 'geckolib-1.21.1' } : {}) })}`, { method: 'POST', body: picture });
		assert.equal(answer.status, 200, await answer.clone().text());
		ids.push((await answer.json()).id);
	}
	assert.equal((await me.get('/api/new?file=bad.exe&quick=false', { method: 'POST', body: 'x' })).status, 400);
	const { jobs } = await me.until(({ jobs }) => jobs.filter((job) => job.state === 'making').length === 2, 'two are being made');
	const states = ids.map((id) => jobs.find((job) => job.id === id));
	assert.deepEqual(states.map(({ state }) => state), ['making', 'making', 'waiting']);
	assert.deepEqual([states[0].wish, states[2].name], ['Thinner', 'Çekiç']);
	const [first] = await Promise.all(ids.map((id) => reaches(id, 'done', 60_000)));
	assert.equal(first.name, 'Test blade', 'the AI names what it has seen');
	assert.deepEqual(first.versions.map(({ title }) => title), ['@title.shape', '@title.texture', '@title.animation']);
	assert.deepEqual([first.finished, first.about, first.parts[0].name, first.step], [true, 'The animation is there.', 'Blade', 4]);
	assert.deepEqual(first.lines.shape.map(({ saw }) => saw), ['The blade was too narrow.'], 'what the second look found is told');
	const all = seen();
	assert.ok(all.some(({ look, count }) => look?.includes('This is the SHAPE') && count >= 5), 'it saw the picture and the model from all sides');
	assert.ok(all.some(({ asked }) => asked?.includes('Widen it by a third.')), 'and what it found went back');
	assert.ok(all.some(({ tool, text }) => tool === 'desk_task' && /# The user's wish\nThinner/.test(text)));
	assert.ok(all.some(({ tool, bad, text }) => tool === 'desk_submit' && bad && text.includes('bb_match')), 'no shape goes out that was not laid beside the picture');
	const news = me.news.filter(({ event }) => event === 'attention').map(({ data }) => data.what);
	assert.deepEqual(news, ['finished', 'finished', 'finished']);
	const folder = join(home, 'desks', ids[0].slice(0, -2), 'session-A');
	for (const file of ['CLAUDE.md', 'AGENTS.md']) assert.match(readFileSync(join(folder, file), 'utf8'), /# Weapon desk[^]*desk_task[^]*desk_submit/, file);
	assert.match(readFileSync(join(home, 'desks', ids[1].slice(0, -2), 'session-A/CLAUDE.md'), 'utf8'), /# Modelling desk[^]*desk_task[^]*desk_submit/);
	assert.match(readFileSync(join(folder, 'weapon/weapon.py'), 'utf8'), /^# \d+\nshape\n/, 'its file is kept');
	assert.ok(all.filter(({ tool }) => tool === 'desk_file').length >= 4);
});

test('a finished model is changed by a click, and goes back', { skip: windows || RUN.length > 0 }, async () => {
	mood({});
	const [id] = ids;
	const { versions } = await job(id);
	await me.call('change', id, [{ part: 'Blade', bones: ['blade'], wish: 'Blade (bones: blade): make it clearly thinner', label: 'Blade: thinner' }]);
	assert.equal((await job(id)).state, 'fixing');
	const now = await reaches(id, 'done');
	assert.equal(now.versions.at(-1).title, 'Blade: thinner');
	assert.deepEqual(now.compare, [versions.at(-1).n, now.versions.at(-1).n]);
	assert.ok(seen().some(({ asked }) => asked?.includes('make it clearly thinner') && asked.includes('keep everything else')));
	const model = async () => (await (await me.get(`/api/model/${id}`)).json()).cubes;
	const newest = await model();
	await me.call('show', id, now.compare[0]);
	assert.equal((await job(id)).compare, null);
	assert.ok((await model()) < newest);
	assert.equal((await me.get(now.versions[0].url)).status, 200);
	await assert.rejects(me.call('show', id, 9999), /no longer exists/);
	mood({ slow: 3000 });
	await me.call('change', id, [{ part: 'Grip', bones: [], wish: 'Grip: remove it', label: 'Grip: remove it' }]);
	await wait(1000);
	await me.call('stop', id);
	const cancelled = await reaches(id, 'done');
	assert.deepEqual([cancelled.versions.length, cancelled.changes], [now.versions.length, []]);
});

test('what it becomes in the game is a choice, and a finished model is made anew for another', { skip: windows || RUN.length > 0 }, async () => {
	mood({ slow: 100 });
	assert.deepEqual((await job(ids[0])).made, { kind: 'item', way: 'plain-1.21.1' }, 'no answer needed: the AI says what it sees');
	const other = await me.call('again', ids[0], { kind: 'item', way: 'java-1.20.1' });
	const made = await reaches(other, 'done', 60_000);
	assert.deepEqual([made.made, made.still, made.name], [{ kind: 'item', way: 'java-1.20.1' }, true, 'Test blade, other version']);
	assert.equal((await job(ids[0])).made.way, 'plain-1.21.1', 'the first one stays what it is');
	const task = seen().filter(({ tool }) => tool === 'desk_task').at(-1).text;
	assert.match(task, /java_block\.1_20_1[^]*22\.5/);
	assert.ok(seen().some(({ look }) => look?.includes('It is for plain Minecraft')), 'the second look knows it');
	assert.equal((await me.call('state')).settings.made, 'java-1.20.1', 'the way is remembered');
	await me.call('madeFor', other, { kind: 'block', way: 'geckolib-1.21.1' });
	assert.equal((await job(other)).made.way, 'java-1.20.1', 'nothing changes what is built');
	await me.call('remove', other);
});

test('a model goes into the mod, or into a zip', { skip: windows || RUN.length > 0 }, async () => {
	const mod = join(home, 'my mod');
	mkdirSync(join(mod, 'src'), { recursive: true });
	writeFileSync(join(mod, 'build.gradle'), '');
	await assert.rejects(me.call('save', ids[1], { folder: join(home, 'none') }), /no such folder/);
	const { folder, files } = await me.call('save', ids[1], { folder: join(mod, 'src') });
	assert.deepEqual([folder, files], [mod, ['assets/a.json']]);
	assert.equal((await me.call('state')).settings.folder, mod, 'remembered');
	const zip = await me.get(`/api/files/${ids[1]}`);
	assert.equal(zip.status, 200);
	assert.match(zip.headers.get('content-disposition'), /Test%20blade\.zip/);
	assert.equal(Buffer.from(await zip.arrayBuffer()).subarray(0, 4).toString('latin1'), 'PK\x03\x04');
	assert.deepEqual(existsSync(join(home, 'desks', ids[1].slice(0, -2), 'session-A/export')) ? readdirSync(join(home, 'desks', ids[1].slice(0, -2), 'session-A/export')) : [], []);
});

test('an item without any other mod is written by the program itself', { skip: windows || RUN.length > 0 }, async () => {
	mood({ slow: 100 });
	const other = await me.call('again', ids[0], { kind: 'item', way: 'plain-1.21.1' });
	const made = await reaches(other, 'done', 60_000);
	assert.deepEqual([made.made, made.still], [{ kind: 'item', way: 'plain-1.21.1' }, false]);
	assert.match(seen().filter(({ tool }) => tool === 'desk_task').at(-1).text, /geckolib4\.item[^]*no other mod/);
	const mod = join(home, 'steel mod');
	mkdirSync(join(mod, 'src/main/java/org/steel'), { recursive: true });
	writeFileSync(join(mod, 'build.gradle'), 'net.neoforged.moddev');
	writeFileSync(join(mod, 'gradle.properties'), 'mod_id=steel\nminecraft_version=1.21.4\n');
	writeFileSync(join(mod, 'src/main/java/org/steel/Steel.java'), 'package org.steel;\n@Mod("steel")\nclass Steel {}\n');
	const { files } = await me.call('save', other, { folder: mod });
	const item = files.find((file) => file.endsWith('weapon.json'));
	assert.match(item, /^src\/main\/resources\/assets\/steel\/animated_weapons\/\w+\/weapon\.json$/);
	assert.equal(JSON.parse(readFileSync(join(mod, item), 'utf8')).bones[0].quads.length, 26);
	assert.match(readFileSync(join(mod, 'src/main/java/org/steel/client/AnimatedWeapons.java'), 'utf8'), /^package org\.steel\.client;/);
	writeFileSync(join(mod, item), '{}');
	assert.match((await me.call('save', other, { folder: mod })).exists, /weapon\.json/);
	assert.equal(readFileSync(join(mod, item), 'utf8'), '{}', 'nothing is replaced without a question');
	assert.equal((await me.call('save', other, { folder: mod, overwrite: true })).files.length, 3);
	const zip = Buffer.from(await (await me.get(`/api/files/${other}`)).arrayBuffer()).toString('latin1');
	for (const part of ['AnimatedWeapons.java', 'assets/my_mod/animated_weapons/', 'readme.txt']) assert.ok(zip.includes(part), part);
	// A creature cannot be drawn that way.
	const creature = await me.call('again', ids[0], { kind: 'creature', way: 'plain-1.21.4' });
	assert.equal((await job(creature)).made.way, 'geckolib-1.21.1');
	await me.call('remove', creature);
	await me.call('remove', other);
	await me.call('settings', { made: 'geckolib-1.21.1' });
});

test('a model from elsewhere is animated in the studio and goes into the mod as a creature', { skip: windows || RUN.length > 0 }, async () => {
	await me.call('settings', { made: 'plain-1.21.1' });
	const bring = (name, text) => me.get(`/api/new?file=${name}`, { method: 'POST', body: text });
	assert.equal((await bring('broken.bbmodel', '{"elements": 3}')).status, 400);
	const side = { uv: [0, 0, 2, 2], texture: 0 }, red = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
	const model = { meta: { format_version: '5.0' }, resolution: { width: 16, height: 16 }, groups: [{ uuid: 'b', name: 'body', origin: [0, 8, 0] }, { uuid: 'h', name: 'head', origin: [0, 16, 0] }], outliner: [{ uuid: 'b', children: ['c', { uuid: 'h', children: ['d'] }] }],
		elements: ['c', 'd'].map((uuid, n) => ({ uuid, type: 'cube', from: [-2, n * 16, -2], to: [2, n * 16 + 8, 2], faces: Object.fromEntries(['north', 'east', 'south', 'west', 'up', 'down'].map((name) => [name, side])) })), textures: [{ name: 'x.png', source: `data:image/png;base64,${red}` }], animations: [{ uuid: 'old', name: 'misc.idle', loop: 'loop', length: 2, animators: {} }] };
	const { id } = await (await bring('stone_golem.bbmodel', JSON.stringify(model))).json();
	const brought = await job(id);
	assert.deepEqual([brought.state, brought.name, brought.made, brought.versions.length], ['done', 'Stone golem', { kind: 'creature', way: 'plain-1.21.1' }, 1], 'nothing is asked and nobody works on it');
	assert.equal(await me.call('studio', id), null);
	await me.call('studioNotes', id, { v: 1, sketches: {} });
	assert.deepEqual(await me.call('studio', id), { v: 1, sketches: {} });

	const walk = { uuid: 'w', name: 'move.walk', loop: 'loop', length: 1, blockwebai: { stride: 20 }, animators: { h: { name: 'head', type: 'bone', keyframes: [0, 0.5, 1].map((time) => ({ channel: 'rotation', time, interpolation: 'linear', data_points: [{ x: time === 0.5 ? '10' : '0', y: '0', z: '0' }] })) } } };
	assert.equal(await me.call('studioSave', id, 1, [walk], []), 2);
	const after = await job(id), saved = await (await me.get(after.versions.at(-1).url)).json();
	assert.deepEqual(saved.animations.map(({ name }) => name), ['misc.idle', 'move.walk']);
	assert.deepEqual([after.versions.at(-1).title, after.state], ['@title.animated', 'done']);
	await assert.rejects(me.call('studioSave', id, 1, [{ name: 'x' }], []), /missing or wrong/);

	const asked = { picture: `data:image/png;base64,${red}`, wide: 100, tall: 100, joints: ['hips', 'head', 'left_arm', 'left_hand'] };
	assert.deepEqual(await me.call('studioPose', id, asked), { yaw: 180, joints: { hips: { x: 50, y: 60, hidden: false }, head: { x: 50, y: 0, hidden: false }, left_arm: { x: 40, y: 30, hidden: true } } });
	assert.deepEqual(await me.call('studioFinish', id, { picture: asked.picture, bones: ['chest'], seconds: 1, size: 40, about: 'A blow.' }), { weight: 0.8, hips: [[0.2, 0, -10, 0]], bones: [{ bone: 'chest', keys: [[0, 0, 0, 0], [0.4, 8, 0, 0]] }] });
	await assert.rejects(me.call('studioPose', id, { ...asked, picture: 'data:image/png;base64,AAAA' }), /missing or wrong/);

	const zip = Buffer.from(await (await me.get(`/api/files/${id}`)).arrayBuffer()).toString('latin1');
	for (const part of ['AnimatedMobs.java', 'assets/my_mod/animated_mobs/stone_golem/mob.json', 'readme.txt']) assert.ok(zip.includes(part), part);
	assert.ok(!zip.includes('models/item'), 'a creature is no item');
	const mod = join(home, 'golem mod');
	mkdirSync(join(mod, 'src/main/java'), { recursive: true });
	writeFileSync(join(mod, 'build.gradle'), 'net.neoforged.moddev');
	writeFileSync(join(mod, 'gradle.properties'), 'mod_id=golems\nminecraft_version=1.21.1\n');
	const { files } = await me.call('save', id, { folder: mod }), mob = JSON.parse(readFileSync(join(mod, files.find((file) => file.endsWith('mob.json'))), 'utf8'));
	assert.deepEqual([mob.head, Object.keys(mob.animations), mob.animations.walk[0].stride, mob.animations.walk[0].loop], [1, ['idle', 'walk'], 20, 1]);
	writeFileSync(join(mod, 'gradle.properties'), 'mod_id=golems\nminecraft_version=1.21.4\n');
	await assert.rejects(me.call('save', id, { folder: mod }), /1\.21\.1 only/);
	await me.call('remove', id);
	await me.call('settings', { made: 'geckolib-1.21.1' });
});

test('what is in the way is named, and afterwards everything goes on by itself', { skip: windows || RUN.length > 0 }, async () => {
	const kind = (wanted) => me.until(({ trouble }) => (trouble?.kind ?? null) === wanted, `trouble: ${wanted}`);
	mood({ version: '2.1.100', out: true });
	await me.call('tryAgain');
	const id = await me.call('describe', 'a bone axe with a green gem', {});
	assert.equal((await kind('old')).trouble.text, '2.1.100');
	await me.call('oldIsFine');
	await kind('signin');
	await me.call('signIn');
	await me.until(({ trouble }) => trouble?.kind !== 'signin', 'signed in');
	mood({ trouble: { error: 'rate_limit', text: "You've hit your session limit" } });
	assert.ok((await kind('limit')).trouble.until > Date.now());
	assert.equal((await job(id)).state, 'making', 'it keeps its place');
	mood({});
	await me.call('tryAgain');
	assert.equal((await reaches(id, 'done', 60_000)).brief, 'a bone axe with a green gem');
	rmSync(join(bin, 'claude'));
	const other = await me.call('again', id);
	await kind('missing');
	install();
	await me.call('tryAgain');
	assert.match((await reaches(other, 'done', 60_000)).name, /second try/);
	assert.ok(seen().some(({ tool, text }) => tool === 'desk_task' && text.includes('wants to see a different one')));
});

test('whoever wants to be asked on the way is asked', { skip: windows || RUN.length > 0 }, async () => {
	await me.call('settings', { ask: 'paint', quick: true });
	const id = await me.call('describe', 'a lantern', {});
	await reaches(id, 'asking');
	await me.call('change', id, [{ part: 'Glass', bones: [], wish: 'Glass: make it a little thicker', label: 'Glass: a little thicker' }]);
	await reaches(id, 'making');
	const asked = await reaches(id, 'asking');
	assert.deepEqual([asked.stage, asked.versions.length], ['texture', 2]);
	await me.call('goOn', id);
	await reaches(id, 'done');
	await me.call('settings', { ask: 'never' });
	await me.call('remove', id);
	assert.equal(await job(id), undefined);
	assert.ok(readdirSync(join(home, 'removed')).some((name) => name.startsWith('a-lantern')));
});

const filmed = () => readFileSync(join(home, 'standin/filmed.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const reels = (id, n) => me.until(({ jobs }) => { const { film, films } = jobs.find((one) => one.id === id); return !film && films.length === n; }, `${n} films`).then(() => job(id));
test('one press films how a finished model is built, out of sight', { skip: windows || RUN.length > 0 }, async () => {
	mood({});
	const [id] = ids;
	assert.equal((await me.call('state')).films, true, 'there is a browser that can be filmed');
	me.news = [];
	await me.call('film', id, { tall: false, length: 30, ending: true, own: false, fresh: false });
	assert.equal((await job(id)).film.choice.length, 30);
	const { films, filmProblem, folder } = await reels(id, 1);
	const [reel] = films;
	assert.deepEqual([reel.seconds, reel.tall, reel.by, filmProblem], [2, false, 'ai', '']);
	assert.ok(me.news.some(({ event, data }) => event === 'attention' && data.what === 'filmed'));
	const { args, folder: profile } = filmed()[0], acts = filmed().filter(({ act }) => act).map(({ act }) => act);
	assert.ok(args.includes('--headless=new') && args.includes(`--remote-allow-origins=http://a.localhost:${port}`));
	assert.ok(acts.indexOf('check') < acts.indexOf('board') && acts.indexOf('board') < acts.indexOf('record'), acts.join());
	const asked = seen().filter(({ look }) => look?.includes('gets a timelapse') || look?.includes('hangs in the air for too long') || look?.includes('This is your film'));
	assert.equal(asked.length, 3, 'asked, told what was wrong, shown the film');
	assert.ok(!/\{(length|steps|shape|paint|most|about|model)\}/.test(asked[0].look), 'no blank is left open');
	for (let i = 0; i < 40 && existsSync(profile); i++) await wait(100);
	assert.ok(!existsSync(profile), 'its folder is gone');

	// As players ask for it, Safari above all.
	const whole = await me.get(folder + reel.file), film = Buffer.from(await whole.arrayBuffer());
	assert.deepEqual([whole.status, whole.headers.get('content-type'), film.subarray(4, 8).toString(), film.length], [200, 'video/mp4', 'ftyp', reel.bytes]);
	const first = await me.get(folder + reel.file, { headers: { range: 'bytes=0-1' } });
	assert.deepEqual([first.status, first.headers.get('content-range'), (await first.arrayBuffer()).byteLength], [206, `bytes 0-1/${film.length}`, 2]);
	assert.equal((await me.get(folder + reel.file, { headers: { range: `bytes=${film.length}-` } })).status, 416);
	assert.deepEqual(Buffer.from(await (await me.get(folder + reel.file, { headers: { range: 'bytes=-9' } })).arrayBuffer()), film.subarray(-9));
	assert.equal((await raw(folder + reel.file)).status, 401);
	assert.equal((await raw('/film/wrong/part', { method: 'POST', headers: { origin: base }, body: 'x' })).status, 403);
});
test('a second film uses the same order, waits its turn, can be called off and removed', { skip: windows || RUN.length > 0 }, async () => {
	const [id, other] = ids;
	const asked = () => seen().filter(({ look }) => look?.includes('gets a timelapse')).length, before = asked();
	await me.call('film', id, { tall: true, length: 30, ending: false });
	const { films, folder } = await reels(id, 2);
	assert.deepEqual([films[1].tall, asked()], [true, before]);
	assert.deepEqual((await me.call('state')).settings.film, { tall: true, length: 30, ending: false, own: false, fresh: false }, 'the choice is remembered');
	mood({ slow: 1500 });
	await me.call('film', id, { length: 30 });
	await me.call('film', other, { length: 30 });
	await me.until(({ jobs }) => jobs.find((one) => one.id === id).film?.phase === 'filming', 'it films');
	assert.equal((await job(other)).film.phase, 'waiting');
	await me.call('filmStop', id);
	await me.until(({ jobs }) => !jobs.find((one) => one.id === id).film && jobs.find((one) => one.id === other).film?.phase !== 'waiting', 'the next one begins');
	assert.equal((await job(id)).films.length, 2);
	await me.call('filmStop', other);
	await me.until(({ jobs }) => jobs.every(({ film }) => !film), 'nothing films');
	mood({ differs: true });
	await me.call('film', id, { length: 30 });
	await me.until(({ jobs }) => jobs.find((one) => one.id === id).filmProblem, 'the fault is told');
	assert.deepEqual([(await job(id)).filmProblem, (await job(id)).films.length], ['@film.differs', 2], 'a film that does not end with the model is thrown away');
	// Why there is none: in words, with what to do, and in the log with what the browser said.
	const fault = async (how) => {
		mood(how);
		await me.call('film', id, { length: 30 });
		await me.until(({ jobs }) => jobs.find((one) => one.id === id).filmProblem, 'the fault is told');
		return (await job(id)).filmProblem;
	};
	const tries = filmed().filter(({ folder }) => folder).length;
	// The open window is to draw it then. This one says that it cannot.
	const drawn = me.until(() => me.news.find(({ event }) => event === 'film'), 'the open window is asked').then(() => me.news.findLast(({ event }) => event === 'film')).then(({ data }) => me.get(`/film/${data.key}/said`, { method: 'POST', headers: { origin: base }, body: '!not here' }));
	assert.match(await fault({ dead: true }), /^@film\.noStart\|/);
	assert.ok((await drawn).ok);
	assert.equal(filmed().filter(({ folder }) => folder).length, tries + 2, 'it has tried another folder too');
	assert.match(readFileSync(join(home, '.program/log.txt'), 'utf8'), /ended after .* 3\n\s+no right to write here/);
	assert.equal(await fault({ broken: true }), '@film.pageBroke|the plugins did not come');
	mood({});
	await me.call('filmRemove', id, films[0].file);
	assert.equal((await job(id)).films.length, 1);
	assert.equal((await me.get(folder + films[0].file)).status, 404);
});

let ai, own, door;
test("only the model's own AI gets in, and it keeps to the order", { skip: windows || RUN.length > 0 }, async () => {
	const line = (id) => JSON.parse(readFileSync(join(home, '.program/lines', `${id}.json`), 'utf8')).mcpServers.blockbench.env;
	door = line(ids[0]);
	const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
	const ask = (id, headers) => raw(`/mcp/${id}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }).then(({ status }) => status);
	const key = (door) => ({ authorization: `Bearer ${door.BLOCKWEBAI_KEY}` });
	assert.equal(await ask(ids[0], key(door)), 200);
	assert.equal(await ask(ids[0], {}), 403);
	assert.equal(await ask(ids[0], key(line(ids[1]))), 403);
	assert.equal(await ask(ids[0], { ...key(door), origin: base }), 403);
	assert.equal(await ask(ids[0], { ...key(door), host: `a.localhost:${port}` }), 404);
	assert.equal(await ask('none.A', key(door)), 403);
	mood({ slow: 4000 });
	const id = await me.call('describe', 'an anvil', { kind: 'block' });
	await me.until(() => me.frames.get(id)?.start, 'its Blockbench');
	own = me.frames.get(id);
	await wait(1200);
	ai = new Ai(line(id));
	const { result: hello } = await ai.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
	assert.match(hello.instructions, /desk_task/);
	const { result: { tools } } = await ai.ask('tools/list');
	for (const name of ['desk_task', 'desk_references', 'desk_plan', 'desk_progress', 'desk_submit', 'desk_look', 'bb_build']) assert.ok(tools.some((tool) => tool.name === name), name);
	assert.equal((await ai.ask('no/such')).error.code, -32601);
	const early = await ai.tool('bb_paint', { label: 'x' });
	assert.ok(early.bad && /texture stage/.test(early.text));
	assert.ok((await ai.tool('desk_submit', { stage: 'texture', summary: 'x' })).bad, 'not in order');
	assert.ok((await ai.tool('desk_plan', { request: 'thin', parts: [] })).bad);
	await me.call('wish', id, 'darker');
	assert.match((await ai.tool('bb_look')).text, /FROM THE USER[^]*darker[^]*did bb_look/);
	assert.doesNotMatch((await ai.tool('bb_look')).text, /FROM THE USER/);
	await me.call('stop', id);
	await reaches(id, 'stopped');
	ids.push(id);
});

test('with Codex the same steps and the same second look', { skip: windows || RUN.length > 0 }, async () => {
	const kind = (wanted) => me.until(({ trouble }) => (trouble?.kind ?? null) === wanted, `trouble: ${wanted}`);
	install('codex');
	rmSync(join(bin, 'claude'));
	await me.call('tryAgain');
	assert.equal((await me.call('state')).programs.maker, 'codex', 'whichever is there');
	await me.call('settings', { quick: false, ask: 'never' });
	mood({ picky: true, out: true });
	const from = seen().length;
	const id = await me.call('describe', 'a bone axe with a green gem', {});
	await kind('signin');
	await me.call('signIn');
	await me.until(({ trouble }) => trouble?.kind !== 'signin', 'signed in');
	mood({ picky: true, trouble: { text: 'You’ve hit your usage limit. Upgrade to Pro or try again at 4:04 PM.' } });
	assert.match((await kind('limit')).trouble.text, /4:04/);
	mood({ picky: true });
	await me.call('tryAgain');
	const done = await reaches(id, 'done', 60_000);
	assert.match(done.refs[0].url, /design/, 'without a picture it has drawn one');
	assert.ok(done.lines?.shape?.length, 'the second look has sent the shape back');
	const asked = seen().slice(from).filter((line) => line.codex);
	const built = asked.filter(({ codex }) => codex.some((arg) => arg.startsWith('mcp_servers.')));
	assert.ok(built.at(-1).codex.includes('resume'), 'one conversation');
	assert.match(built[0].guide, /Your tools in Codex/);
	assert.ok(asked.filter((line) => !built.includes(line) && !line.text.includes('has typed this')).every(({ pictures, guide }) => pictures.length > 0 && !guide), 'the second look sees pictures and no guide');
	assert.ok(asked.every(({ codex }) => codex.includes("model_reasoning_effort='high'")));
	install();
	rmSync(join(bin, 'codex'));
	await me.call('tryAgain');
});

test('what cannot be seen is asked for, and several things become several models', { skip: windows || RUN.length > 0 }, async () => {
	mood({});
	await me.call('settings', { quick: true });
	const id = await me.call('describe', 'high detail make weapons from this episode', {});
	assert.equal((await reaches(id, 'stopped')).problem, '@problem.unseen|this episode');
	await me.call('goOn', id);
	assert.equal((await reaches(id, 'done', 60_000)).brief, 'high detail Spear');
	const { jobs } = await me.until((all) => ['Orb', 'Blade'].every((name) => all.jobs.find((one) => one.brief === `high detail ${name}`)?.state === 'done'), 'the others too', 60_000);
	assert.equal(jobs.filter(({ brief }) => brief.startsWith('high detail')).length, 3);
	const other = await me.call('describe', 'a shield from this episode', {});
	await reaches(other, 'stopped');
	assert.equal((await me.get(`/api/new?${new URLSearchParams({ file: 'shot.png', for: other })}`, { method: 'POST', body: picture })).status, 200);
	assert.equal((await reaches(other, 'done', 60_000)).refs[0].name, 'shot.png');
});

test('Blockbench reaches its own folders only', { skip: windows || RUN.length > 0 }, async () => {
	const origin = `http://${own.letter}.localhost:${port}`;
	const file = (key, what, path, body, more = '') => raw(`/fs/${key}/${what}?path=${encodeURIComponent(path)}${more}`, { method: 'POST', headers: { host: `${own.letter}.localhost:${port}`, origin }, body });
	const [folder, refs] = own.start.roots;
	assert.equal((await file(own.key, 'write', `${folder}/not.txt`, 'merhaba')).status, 200);
	assert.equal((await file(own.key, 'read', `${folder}/not.txt`)).text, 'merhaba');
	assert.equal((await file(own.key, 'read', `${folder}/none.txt`)).status, 404);
	assert.equal(JSON.parse((await file(own.key, 'list', refs)).text).length, readdirSync(refs).length, 'a design drawn in the meantime may lie there');
	for (const path of [`${folder}/../desk.json`, `${dirname(folder)}/desk.json`, join(home, 'my mod/build.gradle'), '/etc/passwd', 'not.txt', '']) {
		for (const what of ['read', 'write', 'stat', 'remove']) assert.equal((await file(own.key, what, path, 'x')).status, 403, `${what} ${path}`);
	}
	assert.equal((await file(own.key, 'rename', `${folder}/not.txt`, '', `&to=${encodeURIComponent(`${dirname(folder)}/x`)}`)).status, 403);
	assert.equal((await file('wrong', 'read', `${folder}/not.txt`)).status, 403);
	for (const sly of ['desk.json', `${ids[0].slice(0, -2)}/refs/..%2Fdesk.json`, '..%2F.program%2Fdevices.json']) assert.equal((await me.get(`/desk/${sly}`)).status, 404, sly);
});

test('the window closes and opens again, and the work goes on where it was', { skip: windows || RUN.length > 0 }, async () => {
	mood({ slow: 1500 });
	const id = ids.at(-1);
	await me.call('goOn', id);
	await reaches(id, 'making');
	const cookie = me.cookie;
	me.close();
	await own.closed;
	me = hosts(await Client.local(home));
	assert.notEqual(me.cookie, cookie);
	const now = await reaches(id, 'done', 60_000).catch(async (error) => assert.fail(`${error.message} ${JSON.stringify(await job(id))} ${JSON.stringify((await me.call('state')).trouble)} ${JSON.stringify(seen().slice(-12)).slice(0, 5000)}`));
	assert.equal(now.versions.length, 3);
});

test('a newer version waits for the models, and begins no new ones', { skip: process.platform !== 'linux' || RUN.length > 0 }, async () => {
	const folder = join(home, 'newer');
	mkdirSync(folder);
	writeFileSync(join(folder, 'blockwebai'), '#!/bin/sh\necho "BlockWebAI 99.0.0"\n', { mode: 0o755 });
	execFileSync('zip', ['-q', 'x.zip', 'blockwebai'], { cwd: folder });
	newest = readFileSync(join(folder, 'x.zip'));
	latest = JSON.stringify({ version: '99.0.0', files: { 'BlockWebAI-linux.zip': { sha256: createHash('sha256').update(newest).digest('hex'), size: newest.length } } });
	assert.equal((await me.call('state')).update, null);
	assert.equal(await me.call('lookForUpdate'), true);
	mood({ slow: 4000 });
	await me.call('settings', { many: 1 });
	const [now, later] = [await me.call('describe', 'a slow sword', {}), await me.call('describe', 'a later sword', {})];
	await reaches(now, 'making');
	await me.call('getUpdate');
	await me.until(({ update }) => update.step === 'waiting', 'it waits');
	// There is room for the other one now, but it stays in the line.
	await me.call('settings', { many: 2 });
	await wait(5000);
	assert.deepEqual([(await job(now)).state, (await job(later)).state, program.exitCode], ['making', 'waiting', null]);
	await me.call('noUpdate');
	const { update } = await me.until(({ update }) => update.step === 'there', 'it is called off');
	assert.equal(update.problem, '');
	await reaches(later, 'making');
	assert.ok(!existsSync(join(dirname(BIN), '.blockwebai-update')));
	for (const id of [now, later]) await me.call('remove', id);
	latest = newest = null;
});

test('a phone gets in with the code and may do less', async (t) => {
	const own = Object.values(networkInterfaces()).flat().find((card) => card.family === 'IPv4' && !card.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(card.address));
	if (!own) return t.skip('this computer has no address in a private network');
	assert.equal(await raw('/api/me', { address: own.address }).then(() => 'open', () => 'closed'), 'closed', 'closed until the user opens it');
	await me.call('network', true);
	const { network } = await me.call('state');
	assert.ok(network.on);
	const { code, address: there, svg } = await me.call('pairing');
	assert.match(svg, /<svg/);
	const address = new URL(there).hostname;
	assert.equal((await raw('/', { address, headers: { host: `127.0.0.1:${port}` } })).status, 421);
	assert.equal((await raw('/', { address, headers: { host: `site.com:${port}` } })).status, 421);
	assert.deepEqual(JSON.parse((await raw('/api/me', { address, headers: { cookie: me.cookie } })).text), { in: false, local: false, language: 'en', name: null }, "this computer's cookie is worth nothing there");
	assert.equal((await raw('/mcp/x.A', { method: 'POST', address, headers: { authorization: 'Bearer x' }, body: '{}' })).status, 403);
	await assert.rejects(Client.enter(there, '/api/enter', { key: 'x' }));
	await assert.rejects(Client.enter(there, '/api/pair', { code: code === '000000' ? '111111' : '000000', name: 'x' }), /Wrong code/);
	const phone = await Client.enter(there, '/api/pair', { code, name: 'Telefon' });
	await assert.rejects(Client.enter(there, '/api/pair', { code, name: 'ikinci' }));
	assert.deepEqual([phone.device.local, phone.device.type], [false, false]);
	for (const act of ['lookForUpdate', 'getUpdate', 'noUpdate', 'openFolder', 'chooseFolder', 'save', 'signIn', 'expert', 'startAi', 'network', 'pairing', 'devices', 'allow', 'forget', 'quit']) await assert.rejects(phone.call(act, phone.device.id, { type: true }), /on the computer itself/, act);
	await assert.rejects(phone.call('terminalInput', 'old-desk-1.A', 'x'), /can.t type/);
	assert.ok((await phone.call('state')).jobs.length > 1);
	assert.equal((await phone.get('/api/model/old-desk-1.A')).status, 200);
	const line = new Promise((resolve) => phone.socket.once('close', resolve));
	await me.call('network', false);
	await line;
	await assert.rejects(phone.get('/api/me'));
	assert.equal((await me.call('state')).network.on, false);
	assert.ok((await me.call('devices')).some((device) => device.name === 'Telefon'), 'paired for the next time');
});

test('a second start opens a window of the first, and the end is clean', async () => {
	const second = launch('--silent');
	const address = await firstLine(second);
	assert.equal(await ended(second), 0);
	assert.ok(address.startsWith(`${base}/#k=`) && address !== entry);
	(await Client.enter(base, '/api/enter', { key: address.split('#k=')[1] })).close();
	await me.call('quit');
	assert.equal(await ended(program), 0);
	assert.ok(!existsSync(join(home, '.program/running.json')));
	if (ai) {
		assert.match((await ai.tool('bb_look')).text, /does not answer/);
		ai.child.stdin.end();
		assert.equal(await ended(ai.child), 0);
	}
	const folder = join(home, 'desks');
	assert.ok(!readFileSync(join(home, '.program/devices.json'), 'utf8').includes(me.cookie.split('=')[1]), 'no cookie on disk');
	assert.ok(existsSync(folder));
});
