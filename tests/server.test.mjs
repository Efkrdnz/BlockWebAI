// The program itself, with a stand-in for the Blockbench page. No browser needed.
//   npm test            BLOCKWEBAI_BIN=<file> to test another build than target/debug
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
const BIN = process.env.BLOCKWEBAI_BIN || join(root, 'target/debug', windows ? 'blockwebai.exe' : 'blockwebai');
/** Words in front of the program: with ["wine"] the Windows build is tried on Linux. */
const RUN = JSON.parse(process.env.BLOCKWEBAI_RUN || '[]');
const home = realpathSync(mkdtempSync(join(tmpdir(), 'bwai-test-')));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const launch = (...args) => spawn(RUN[0] ?? BIN, [...RUN.slice(1), ...(RUN.length ? [BIN] : []), ...args], { env: { ...process.env, BLOCKWEBAI_HOME: RUN.length ? `Z:${home}` : home, BLOCKWEBAI_STAY: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
const firstLine = (child) => new Promise((resolve, reject) => {
	const lines = createInterface({ input: child.stdout });
	lines.once('line', resolve);
	child.once('exit', (code) => reject(new Error(`It ended with ${code} and said nothing.`)));
	child.once('error', reject);
});
const ended = (child) => (child.exitCode !== null ? Promise.resolve(child.exitCode) : new Promise((resolve) => child.once('exit', resolve)));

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
	constructor(key) {
		this.closed = new Promise((resolve) => (this.gone = resolve));
		const origin = `http://a.localhost:${port}`;
		this.socket = new WebSocket(`ws://127.0.0.1:${port}/frame?key=${key}`, { headers: { host: `a.localhost:${port}`, origin } });
		this.socket.on('close', () => this.gone());
		this.socket.on('error', () => this.gone());
		this.socket.on('message', (data) => {
			const message = JSON.parse(data);
			if (message.start) return void (this.start = message.start);
			this.socket.send(JSON.stringify({ id: message.id, value: message.call ? this.#call(message.call) : this.#act(message) }));
		});
	}
	facts() {
		return this.cubes ? { uuid: 'u', name: 'model', rev: this.cubes, cubes: this.cubes, textures: 0, animations: 0 } : null;
	}
	#act({ act, args }) {
		this.acts.push([act, args]);
		if (act === 'compile') return this.cubes ? { facts: this.facts(), content: JSON.stringify({ meta: { creation_time: Date.now() }, cubes: this.cubes }) } : null;
		if (act === 'load') this.cubes = JSON.parse(args[0].content).cubes;
		if (act === 'load' || act === 'facts') return this.facts();
		if (act === 'film') return { total: 1, pictures: [PIXEL] };
		if (act === 'play') this.socket.send(JSON.stringify({ event: 'playing', data: args[0] }));
		return act === 'render' ? args[0].yaws.map(() => PIXEL) : null;
	}
	#call(call) {
		this.calls.push(call);
		if (call.name === 'bb_build') {
			this.cubes++;
			this.socket.send(JSON.stringify({ event: 'change', data: { rev: this.cubes, actor: 'ai', label: `AI: ${call.args.label}` } }));
		}
		return { content: [{ type: 'text', text: `did ${call.name}` }] };
	}
}
async function host(client, slot) {
	const { key } = await client.call('host', slot);
	const frame = new FakeBlockbench(key);
	frame.key = key;
	await client.until((state) => state.desk.sessions.find((session) => session.slot === slot).live.blockbench === 'ready', `Blockbench ${slot}`);
	return frame;
}
const session = async (slot) => (await me.call('state')).desk.sessions.find((item) => item.slot === slot);

/** The AI's side: the real `blockwebai mcp`, with the way in that the terminal of the session was given. */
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
/** Starts the session's own terminal and reads there what an AI program would be given. */
async function doorOf(slot) {
	await me.call('startAi', slot, 'custom', { cols: 200, rows: 30 });
	const screen = async (test, what) => {
		// Wine's console shows nothing in a pseudo terminal.
		if (RUN.length) return;
		for (let i = 0; i < 100; i++) {
			const text = await me.call('terminalScreen', slot);
			const found = test(text.replace(/\x1b\[[\d;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, ''));
			if (found) return found;
			await wait(100);
		}
		throw new Error(`Not on the screen: ${what}\n${await me.call('terminalScreen', slot)}`);
	};
	await screen((text) => text.includes('ready'), 'its first word');
	const file = join(home, 'desks', (await me.call('state')).desk.id, `session-${slot}`, 'door.txt');
	for (let i = 0; i < 100 && !existsSync(file); i++) await wait(100);
	await wait(50);
	const [BLOCKWEBAI_DOOR, BLOCKWEBAI_KEY] = readFileSync(file, 'utf8').split('\n');
	return { BLOCKWEBAI_DOOR, BLOCKWEBAI_KEY, screen };
}

before(async () => {
	mkdirSync(join(home, '.program'), { recursive: true });
	// Says what it was given, repeats what it hears, and ends when told.
	writeFileSync(join(home, 'shell.cjs'), `
		require('node:fs').writeFileSync('door.txt', process.env.BLOCKWEBAI_DOOR + '\\n' + process.env.BLOCKWEBAI_KEY);
		console.log('ready');
		process.stdin.on('data', (data) => { if (String(data).includes('bitir')) process.exit(7); process.stdout.write('<' + String(data).trim() + '>'); });`);
	const shell = process.env.BLOCKWEBAI_TEST_SHELL ? JSON.parse(process.env.BLOCKWEBAI_TEST_SHELL) : [process.execPath, join(home, 'shell.cjs')];
	writeFileSync(join(home, '.program/settings.json'), JSON.stringify({ shell }));
	port = await new Promise((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port: free } = server.address();
			server.close(() => resolve(free));
		});
	});
	program = launch('--silent', '--port', String(port));
	entry = await firstLine(program);
	base = `http://127.0.0.1:${port}`;
});
after(async () => {
	me?.close();
	if (program?.exitCode === null) program.kill();
	rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

test('the address it prints opens it, once', async () => {
	assert.ok(entry.startsWith(`${base}/#k=`), entry);
	const key = entry.split('#k=')[1];
	await assert.rejects(Client.enter(base, '/api/enter', { key: 'yanlis' }));
	me = await Client.enter(base, '/api/enter', { key });
	assert.equal(me.device.local, true);
	await assert.rejects(Client.enter(base, '/api/enter', { key }), /expired/);
});

test('it speaks English until somebody chooses otherwise', async () => {
	assert.equal((await me.call('state')).language, 'en');
	await assert.rejects(me.call('openDesk', 'none'), /no such desk/);
	await assert.rejects(me.call('language', 'xx'));
	await me.call('language', 'tr');
	assert.equal((await me.until((state) => state.language === 'tr', 'the news')).language, 'tr');
	assert.equal(JSON.parse((await raw('/api/me')).text).language, 'tr', 'also before the door');
	await assert.rejects(me.call('openDesk', 'none'), /Böyle bir masa yok/);
	assert.equal(JSON.parse(readFileSync(join(home, '.program/settings.json'), 'utf8')).language, 'tr', 'remembered');
	await me.call('language', 'en');
});

test('strangers stay outside', async () => {
	const cookie = me.cookie;
	for (const name of [`boyle-bir-site.com:${port}`, 'boyle-bir-site.com', '127.0.0.1', `127.0.0.1:${port + 1}`, `d.localhost:${port}`, `127.0.0.1.nip.io:${port}`]) {
		assert.equal((await raw('/', { headers: { host: name } })).status, 421, `Host ${name}`);
	}
	const json = { 'content-type': 'application/json', cookie };
	for (const origin of ['http://boyle-bir-site.com', 'null', `http://a.localhost:${port}`, `https://127.0.0.1:${port}`, `http://127.0.0.1:${port}.site.com`, undefined]) {
		const headers = origin === undefined ? json : { ...json, origin };
		assert.equal((await raw('/api/enter', { method: 'POST', headers, body: '{"key":"x"}' })).status, 403, `POST from ${origin}`);
		assert.equal((await raw('/api/ref?name=a.png', { method: 'POST', headers, body: 'x' })).status, 403, `file from ${origin}`);
		assert.equal(await knock(`ws://127.0.0.1:${port}/ws`, origin === undefined ? { cookie } : { cookie, origin }), 403, `socket from ${origin}`);
	}
	assert.equal(await knock(`ws://127.0.0.1:${port}/ws`, { origin: base }), 401);
	assert.equal(await knock(`ws://127.0.0.1:${port}/ws`, { origin: base, cookie: 'blockwebai=yanlis' }), 401);
	for (const path of ['/desk/refs/a.png', '/api/model/A']) assert.equal((await raw(path)).status, 401, path);
	assert.equal((await raw('/api/ref?name=a.png', { method: 'POST', headers: { origin: base }, body: 'x' })).status, 401);
	assert.equal((await raw('/again', { method: 'POST', headers: { authorization: 'Bearer yanlis' } })).status, 403);
	assert.deepEqual(JSON.parse((await raw('/api/me')).text), { in: false, local: true, language: 'en', name: null });
});

test("a session's own name serves Blockbench and nothing else", async () => {
	const headers = { host: `a.localhost:${port}`, cookie: me.cookie };
	for (const path of ['/', '/app.js', '/api/me', '/api/model/A', '/desk/refs/a.png']) assert.equal((await raw(path, { headers })).status, 404, path);
	assert.equal(await knock(`ws://127.0.0.1:${port}/ws`, { ...headers, origin: `http://a.localhost:${port}` }), 404);
	const page = await raw('/bb/index.html', { headers });
	assert.equal(page.status, 200);
	assert.match(page.headers['content-security-policy'], /connect-src 'self' data: blob: ws:;.*frame-ancestors/);
	assert.equal((await raw('/ping', { headers })).status, 200);
	assert.equal((await raw('/bb/../ui/index.html', { headers })).status, 404);
	assert.match((await raw('/')).headers['content-security-policy'], /frame-ancestors 'none'/);
});

let a, b, ai, doorA, doorB;
test('a desk opens with two places, each with its own Blockbench and terminal', async () => {
	await me.call('createDesk', 'Deneme Masası');
	await me.call('updateDesk', { brief: 'Bir kılıç yap', target: 'geckolib4.item' });
	assert.deepEqual((await me.call('state')).desk.sessions.map((session) => session.slot), ['A']);
	await me.call('addSession');
	const added = await me.add('Kılıç.png', Buffer.from(PIXEL.split(',')[1], 'base64'));
	assert.equal(added.kind, 'picture');
	await assert.rejects(me.add('kotu.exe', Buffer.from('x')), /can.t go on the desk/);
	assert.equal((await me.get(`/desk/refs/${added.file}`)).status, 200);
	for (const sly of ['desk.json', 'refs/..%2Fdesk.json', '..%2F.program%2Fdevices.json']) assert.equal((await me.get(`/desk/${sly}`)).status, 404, sly);
	[a, b] = [await host(me, 'A'), await host(me, 'B')];
	assert.equal(a.start.roots.length, 2);
	assert.ok(a.start.roots.every((path) => !path.includes('\\')));
	[doorA, doorB] = await Promise.all([doorOf('A'), doorOf('B')]);
	assert.notEqual(doorA.BLOCKWEBAI_KEY, doorB.BLOCKWEBAI_KEY);
});

test('every AI finds the modelling skill in its own folder', async () => {
	const { desk } = await me.call('state');
	for (const slot of ['A', 'B']) for (const name of ['CLAUDE.md', 'AGENTS.md']) {
		const text = readFileSync(join(home, 'desks', desk.id, `session-${slot}`, name), 'utf8');
		assert.match(text, /# Modelling desk[^]*desk_submit[^]*# How to model[^]*bb_guide[^]*bb_paint/, `${slot} ${name}`);
		assert.doesNotMatch(text, /\.blockbench-mcp/);
	}
});

test('a clip plays in the window that has Blockbench, or as pictures', async () => {
	await me.call('play', 'A', 'klip');
	await me.until((state) => state.desk.sessions[0].live.playing === 'klip', 'it moves');
	await me.call('play', 'A', null);
	await me.until((state) => state.desk.sessions[0].live.playing === null, 'it rests');
	assert.equal((await me.call('film', 'A', { uuid: 'klip', size: 99999, fps: 500, count: 500, yaw: 10 })).pictures.length, 1);
	const [, [asked]] = a.acts.findLast(([act]) => act === 'film');
	assert.deepEqual([asked.uuid, asked.size, asked.fps, asked.count, asked.from], ['klip', 720, 20, 12, 0]);
});

test('an AI that started with another task is told of the new one', async () => {
	const knows = async () => (await me.call('state')).desk.sessions[1].live.knows;
	assert.equal(await knows(), true);
	await me.call('updateDesk', { brief: 'Bir balta yap' });
	assert.equal(await knows(), false);
	await me.call('tellTask', 'B');
	await doorB.screen((text) => text.includes('I changed the task'), 'the news');
	assert.equal(await knows(), true);
	await me.call('updateDesk', { brief: 'Bir kılıç yap' });
	// Enter follows a moment after the text.
	await wait(500);
});

test('the terminal takes letters and messages', { skip: RUN.length > 0 }, async () => {
	await me.call('terminalInput', 'B', 'selam\r');
	await doorB.screen((text) => text.includes('<selam>'), 'what was typed');
	assert.equal(await me.call('message', 'B', 'Ucu ince olsun, çok ince', {}), true);
	await doorB.screen((text) => text.includes('Ucu ince olsun, çok ince'), 'the message');
});

test("only the session's own AI gets in", async () => {
	const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
	const ask = (path, headers) => raw(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }).then(({ status }) => status);
	const key = (door) => ({ authorization: `Bearer ${door.BLOCKWEBAI_KEY}` });
	assert.equal(await ask('/mcp/A', key(doorA)), 200);
	assert.equal(await ask('/mcp/A', {}), 403);
	assert.equal(await ask('/mcp/A', key(doorB)), 403);
	assert.equal(await ask('/mcp/A', { ...key(doorA), origin: base }), 403);
	assert.equal(await ask('/mcp/A', { ...key(doorA), host: `a.localhost:${port}` }), 404);
	assert.equal(await ask('/mcp/C', key(doorA)), 403);
});

test('Blockbench reaches its own folders only', async () => {
	const origin = `http://a.localhost:${port}`;
	const file = (key, what, path, body, more = '') => raw(`/fs/${key}/${what}?path=${encodeURIComponent(path)}${more}`, { method: 'POST', headers: { host: `a.localhost:${port}`, origin }, body });
	const [own, refs] = a.start.roots;
	assert.equal((await file(a.key, 'write', `${own}/not.txt`, 'merhaba')).status, 200);
	assert.equal((await file(a.key, 'read', `${own}/not.txt`)).text, 'merhaba');
	assert.equal((await file(a.key, 'read', `${own}/yok.txt`)).status, 404);
	assert.equal(JSON.parse((await file(a.key, 'list', refs)).text).length, 1);
	for (const path of [`${b.start.roots[0]}/not.txt`, `${own}/../desk.json`, `${dirname(own)}/desk.json`, windows ? 'C:/Windows/win.ini' : '/etc/passwd', 'not.txt', '']) {
		for (const what of ['read', 'write', 'stat', 'remove']) assert.equal((await file(a.key, what, path, 'x')).status, 403, `${what} ${path}`);
	}
	assert.equal((await file(a.key, 'rename', `${own}/not.txt`, '', `&to=${encodeURIComponent(`${dirname(own)}/x`)}`)).status, 403);
	assert.equal((await file('yanlis', 'read', `${own}/not.txt`)).status, 403);
});

test('the AI works through its own line, and the user approves in order', async () => {
	ai = new Ai(doorA);
	const { result: hello } = await ai.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
	assert.equal(hello.protocolVersion, '2025-06-18');
	assert.match(hello.instructions, /desk_task first/);
	const { result: { tools } } = await ai.ask('tools/list');
	for (const name of ['desk_task', 'desk_references', 'desk_submit', 'bb_build', 'bb_look']) assert.ok(tools.some((tool) => tool.name === name), name);
	assert.equal((await ai.ask('yok/boyle')).error.code, -32601);

	assert.match((await ai.tool('desk_task')).text, /Bir kılıç yap[^]*geckolib4\.item[^]*shape: you are here/);
	assert.match((await ai.tool('desk_references')).text, /Kılıç\.png[^]*\[image\]/);
	assert.ok((await ai.tool('desk_submit', { stage: 'shape', summary: 'boş' })).bad, 'nothing to hand in yet');
	const early = await ai.tool('bb_paint', { label: 'x' });
	assert.ok(early.bad && /texture stage/.test(early.text));
	assert.equal((await ai.tool('bb_build', { label: 'Bıçak' })).text, 'did bb_build');
	assert.ok((await ai.tool('desk_submit', { stage: 'texture', summary: 'x' })).bad, 'not in order');
	assert.ok(!(await ai.tool('desk_submit', { stage: 'shape', summary: 'Bak bakalım' })).bad);

	let now = await session('A');
	assert.equal(now.waiting.stage, 'shape');
	assert.equal(now.history.at(-1).handedIn, 'shape');
	const calls = a.calls.length;
	assert.match((await ai.tool('bb_build', { label: 'gizlice' })).text, /Nothing may change/);
	assert.equal(a.calls.length, calls, 'it never reached Blockbench');
	assert.ok(!(await ai.tool('bb_look')).bad, 'looking is always free');

	await me.call('decide', 'A', { approve: false, text: 'Ucu küt' });
	await doorA.screen((text) => /Shape not approved yet: Ucu küt/.test(text), 'the answer');
	now = await session('A');
	assert.equal(now.waiting, null);
	assert.match((await ai.tool('desk_task')).text, /sent back[^]*Ucu küt/);
	await ai.tool('bb_build', { label: 'Sivri uç' });
	await ai.tool('desk_submit', { stage: 'shape', summary: 'Oldu mu' });
	await me.call('decide', 'A', { approve: true });
	await me.call('decide', 'A', { approve: false, text: 'ikinci cevap, başka bir cihazdan' });
	now = await session('A');
	assert.equal(now.stage, 'texture');
	assert.ok(now.approved.shape && !now.sentBack, 'the first answer counts');
	assert.ok(now.history.at(-1).keep);
	assert.ok(!(await ai.tool('bb_paint', { label: 'Mor' })).bad);
});

test('what the user says reaches an AI that has no terminal', async () => {
	await me.call('stopAi', 'A');
	await me.until((state) => state.desk.sessions[0].live.ai !== 'on', 'the terminal ends');
	assert.equal(await me.call('message', 'A', 'Rengi koyult', {}), false);
	assert.match((await ai.tool('bb_look')).text, /FROM THE USER[^]*Rengi koyult[^]*did bb_look/);
	assert.doesNotMatch((await ai.tool('bb_look')).text, /FROM THE USER/);
});

test('history goes back, and approvals with it', async () => {
	await ai.tool('bb_build', { label: 'Üçüncü' });
	await me.until((state) => state.desk.sessions[0].history.at(-1).label === 'Üçüncü', 'the change is written down');
	const { history } = await session('A');
	assert.equal(a.cubes, 3);
	assert.equal((await me.get(`/desk/session-A/history/${history[0].picture}`)).status, 200);
	await me.call('restore', 'A', history[0].n);
	const now = await session('A');
	assert.deepEqual([a.cubes, now.stage, Object.keys(now.approved)], [1, 'shape', []]);
	assert.equal(now.history.length, history.length + 1, 'going back is a step of its own');
	assert.match((await ai.tool('bb_look')).text, /went back to an earlier version/);
	await assert.rejects(me.call('restore', 'A', 9999), /no longer exists/);
	const model = await me.get('/api/model/A');
	assert.equal((await model.json()).cubes, 1);
	assert.match(model.headers.get('content-disposition'), /Deneme%20Masas%C4%B1%20A\.bbmodel/);
	assert.equal((await session('B')).history.length, 0, 'the neighbour is untouched');
});

test('another window takes a Blockbench over, with the model', async () => {
	const other = await Client.local(home);
	const taken = await host(other, 'A');
	await a.closed;
	assert.equal(taken.cubes, 1);
	assert.equal(await knock(`ws://127.0.0.1:${port}/frame?key=${a.key}`, { host: `a.localhost:${port}`, origin: `http://a.localhost:${port}` }), 403, 'the old key is dead');
	assert.equal((await session('A')).live.host.page, other.page);
	other.close();
	await taken.closed;
	const state = await me.until((state) => !state.desk.sessions[0].live.host, 'the slot is free');
	assert.equal(state.desk.sessions[0].live.blockbench, 'none');
	a = await host(me, 'A');
	assert.equal(a.cubes, 1);
});

test('a program that ends says so', { skip: RUN.length > 0 }, async () => {
	await me.call('terminalInput', 'B', 'bitir\r');
	await me.until((state) => state.desk.sessions[1].live.ai === 'off', 'the end');
	assert.match(me.news.filter((item) => item.event === 'terminal' && item.data.slot === 'B').map((item) => item.data.data ?? '').join(''), /program ended, code 7/);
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
	assert.equal((await raw('/mcp/A', { method: 'POST', address, headers: { authorization: `Bearer ${doorA.BLOCKWEBAI_KEY}` }, body: '{}' })).status, 403);
	await assert.rejects(Client.enter(there, '/api/enter', { key: 'x' }));
	await assert.rejects(Client.enter(there, '/api/pair', { code: code === '000000' ? '111111' : '000000', name: 'x' }), /Wrong code/);
	const phone = await Client.enter(there, '/api/pair', { code, name: 'Telefon' });
	await assert.rejects(Client.enter(there, '/api/pair', { code, name: 'ikinci' }));
	assert.deepEqual([phone.device.local, phone.device.type], [false, false]);
	for (const act of ['openFolder', 'network', 'pairing', 'devices', 'allow', 'forget', 'quit']) await assert.rejects(phone.call(act, phone.device.id, { type: true }), /on the computer itself/, act);
	await assert.rejects(phone.call('startAi', 'B', 'custom', { cols: 80, rows: 20 }), /on the computer itself/);
	await assert.rejects(phone.call('terminalInput', 'B', 'x'), /can.t type/);
	for (const text of ['!rm x', '  /quit', '#not']) await assert.rejects(phone.call('message', 'B', text, {}), /commands/, text);
	assert.equal(await phone.call('message', 'B', 'Telefondan selam', {}), false);
	assert.equal((await phone.call('render', 'A', { yaws: [35], size: 300, type: 'image/webp' })).length, 1);
	await me.call('allow', phone.device.id, { type: true });
	await phone.call('terminalInput', 'B', 'x');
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
	assert.match((await ai.tool('bb_look')).text, /does not answer/);
	ai.child.stdin.end();
	assert.equal(await ended(ai.child), 0);
	const folder = join(home, 'desks');
	assert.ok(!readFileSync(join(home, '.program/devices.json'), 'utf8').includes(me.cookie.split('=')[1]), 'no cookie on disk');
	assert.ok(existsSync(folder));
});
