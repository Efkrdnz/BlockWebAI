#!/usr/bin/env node
// Stands in for Claude Code in the tests, and for Codex when it is called that: understands the same arguments, speaks the same lines, and builds a “model” by a
// fixed plan. What it should pretend is in $STANDIN/mood.json, what it was asked goes to $STANDIN/seen.jsonl.
const { spawn } = require('node:child_process');
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const { basename, join } = require('node:path');
const { createInterface } = require('node:readline');

const place = process.env.STANDIN;
const mood = () => (existsSync(join(place, 'mood.json')) ? JSON.parse(readFileSync(join(place, 'mood.json'), 'utf8')) : {});
const args = process.argv.slice(2);
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const seen = (what) => appendFileSync(join(place, 'seen.jsonl'), `${JSON.stringify(what)}\n`);

/** Codex: its own words for the same things. */
const codex = basename(process.argv[1]) === 'codex';
const KNOWS = ['shell_tool', 'apps', 'multi_agent', 'something_else'];

if (args[0] === '--version') return void console.log(codex ? 'codex-cli 0.999.0' : `${mood().version ?? '2.1.999'} (Claude Code)`);
if (codex && args.join(' ') === 'features list') return void console.log(KNOWS.map((name) => `${name}    stable    true`).join('\n'));
if (codex && args.join(' ') === 'login status') return void (mood().out ? (console.error('Not logged in'), (process.exitCode = 1)) : console.error('Logged in using ChatGPT'));
if (args[0] === 'auth' && args[1] === 'status') return void console.log(JSON.stringify({ loggedIn: !mood().out }));
if ((args[0] === 'auth' && args[1] === 'login') || (codex && args[0] === 'login')) {
	console.log('Opening browser to sign in');
	setTimeout(() => (writeFileSync(join(place, 'mood.json'), JSON.stringify({ ...mood(), out: false })), process.exit(0)), 300);
	return;
}
if (args[0] === 'update') return void writeFileSync(join(place, 'mood.json'), JSON.stringify({ ...mood(), version: '2.1.999' }));

/** The tools, reached the way Claude Code reaches them. */
class Tools {
	next = 1;
	waiting = new Map();
	constructor({ command, args, env }) {
		this.child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
		createInterface({ input: this.child.stdout }).on('line', (line) => {
			const { id, result } = JSON.parse(line);
			this.waiting.get(id)(result);
		});
	}
	async call(name, args = {}) {
		const id = this.next++;
		this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`);
		const { isError, content } = await new Promise((resolve) => this.waiting.set(id, resolve));
		const text = content.map((part) => part.text ?? `[${part.type}]`).join('\n');
		seen({ tool: name, bad: !!isError, text });
		return { bad: !!isError, text };
	}
}
const PARTS = [{ name: 'Blade', bones: ['blade'] }, { name: 'Grip', bones: ['grip'] }];
/** A weapon is made from a file, see src/kit.rs. */
async function fromFile(tools, stage, task) {
	// Where Blockbench and the kit are real, so is the weapon: see tests/blade.
	const real = mood().real && ((name) => readFileSync(join(__dirname, 'blade', name), 'utf8'));
	if (stage === 'shape') {
		if (task.includes('# 1. Idea')) {
			await tools.call('desk_kit', { run: 'new X --kind sword' });
			await tools.call('desk_file', { file: 'sketch.py', text: real ? real('sketch.py').replace("{'b': ", "{'a': [(BODY, '#8fc4e8', 'Blade')], 'c': [(BODY | GUARD, '#8fc4e8', 'Blade')], 'b': ") : 'IDEAS = 3', run: 'sketch X' });
			await tools.call('desk_file', { file: 'sketch.py', text: real ? real('sketch.py') : 'IDEAS = 1', run: 'sketch X' });
			await tools.call('desk_kit', { run: 'take b' });
		}
		await tools.call('desk_plan', { name: 'Test blade', parts: PARTS.map(({ name }) => ({ name })) });
		await tools.call('desk_progress', { part: 'Blade' });
	}
	if (real) {
		const now = String(Date.now() % 1e6), steel = `'#1f2733', '#36${now.slice(-2)}4f'`;
		await tools.call('desk_file', { file: 'weapon.py', label: `${stage} ${now}`, text: real('weapon.py').replace("'#1f2733', '#36424f'", steel), run: 'look X --clay' });
	}
	const there = real ? null : await tools.call('desk_file', { file: 'weapon.py' });
	if (there) await tools.call('desk_file', { file: 'weapon.py', label: `${stage} ${Date.now() % 1000}`, ...(there.bad || stage === 'shape' ? { text: `# ${Date.now()}\nshape` } : { change: [{ old: '\nshape', new: `\nshape\n# ${stage} ${Date.now()}` }] }), run: 'look X --clay' });
	await wait(mood().slow ?? 0);
	const handIn = () => tools.call('desk_submit', { stage, summary: `The ${stage} is there.`, parts: PARTS });
	if (!(await handIn()).text.includes('is handed in')) await handIn();
}
async function build(tools, stage) {
	let picture;
	const label = `${stage} ${Date.now() % 1000}`;
	if (stage === 'shape') {
		[, picture] = /file for bb_reference: (.*)/.exec((await tools.call('desk_references')).text) ?? [];
		await tools.call('desk_plan', { name: 'Test blade', kind: 'item', parts: PARTS.map(({ name }) => ({ name })), request: 'A broad blade that widens upwards. '.repeat(8) });
		await tools.call('desk_progress', { part: 'Blade' });
		if (!picture && (await tools.call('bb_project', { action: 'new', name: 'blade', target: 'geckolib4.item' })).text.includes('desk_design')) {
			const code = `const one = (name, wide) => ({ name, shapes: [{ part: 'Grip', points: [[-1, 0], [1, 0], [1, 12], [-1, 12]], color: '#4a2c1e' }, { part: 'Blade', points: mirrored([[wide, 12], [wide, 30], [0, 44]]), color: '#8fc4e8' }, { part: 'Crack', points: sweep([[0, 14], [1, 26], [0, 38]], [1.5, 0.2]), color: '#e8fbff' }] }); return { options: [one('a', 2), one('b', 4), one('c', 6)] };`;
			await tools.call('desk_design', { code });
			picture = /File for bb_reference: (.*)/.exec((await tools.call('desk_design', { code, take: 'b' })).text)[1];
		}
	}
	// Plain, but what a real Blockbench accepts, for trying the page by hand.
	const n = Date.now() % 7;
	if (stage === 'shape' && !(await tools.call('bb_context')).text.includes('grip')) await tools.call('bb_project', { action: 'new', name: 'blade', target: 'geckolib4.item' });
	const cube = (name, bone, size, from) => ({ name, bone, size, from });
	const first = !(await tools.call('bb_context')).text.includes('grip');
	if (picture) await tools.call('bb_reference', { path: picture });
	const args = {
		bb_build: { label, bones: first ? [{ name: 'blade' }, { name: 'grip' }] : [], cubes: first ? [cube('grip', 'grip', [2, 8, 2], [-1, 0, -1]), cube('steel', 'blade', [4, 20, 1], [-2, 8, -0.5])] : [cube(`gem_${Date.now() % 100000}`, null, [2, 2, 2], [-6 + 2 * n, 8, -1])] },
		bb_paint: { label, steps: [{ op: 'fill', on: 'texture', color: '#8a3b46' }] },
		bb_animate: { name: 'misc.idle', length: 60, loop: 'loop', poses: [{ t: 30, bones: { blade: { pos: [0, 1, 0] } } }] },
	};
	const tool = { shape: 'bb_build', change: 'bb_build', texture: 'bb_paint', animation: 'bb_animate' }[stage];
	if (tool === 'bb_paint') {
		await tools.call('bb_uv', { action: 'pack' });
		await tools.call('bb_texture', { action: 'create' });
	}
	await tools.call(tool, args[tool]);
	await wait(mood().slow ?? 0);
	const handIn = () => tools.call('desk_submit', { stage, summary: `The ${stage} is there.`, parts: PARTS });
	if ((await handIn()).bad) {
		await tools.call('bb_match');
		await handIn();
	}
}
async function turn(tools, text, count) {
	const trouble = mood().out ? { error: 'authentication_failed', text: 'Not logged in · Please run /login' } : mood().trouble;
	if (trouble) {
		say({ type: 'assistant', error: trouble.error, message: { content: [{ type: 'text', text: trouble.text }] } });
		return say({ type: 'result', is_error: true, result: trouble.text });
	}
	if (!tools) {
		seen({ look: text, count });
		// The two questions of the animation studio.
		if (text.includes('is to take the same pose')) return say({ type: 'result', is_error: false, result: 'Here: {"yaw": 400, "joints": {"hips": {"x": 50, "y": 60}, "head": {"x": 50, "y": -9}, "left_arm": {"x": 40, "y": 30, "hidden": true}, "nobody": {"x": 1, "y": 1}}}' });
		if (text.includes('You animate creatures')) return say({ type: 'result', is_error: false, result: '{"weight": 0.8, "hips": [[0.2, 0, -900, 0]], "bones": [{"bone": "chest", "keys": [[0, 0, 0, 0], [0.4, 8, 0, 0]]}, {"bone": "left_foot", "keys": [[0, 9, 9, 9]]}]}' });
		if (text.includes('Above are designs for it')) return say({ type: 'result', is_error: false, result: '{"best": "b", "why": "It is broad.", "improve": ["Break the tip."]}' });
		if (text.includes('has typed this into a program')) return say({ type: 'result', is_error: false, result: JSON.stringify(text.includes('from this episode') ? { things: ['Spear', 'Orb', 'Blade'].map((name) => ({ name, brief: `high detail ${name}`, kind: 'item' })), unseen: text.includes('have none') ? null : 'this episode' } : { things: [{ name: 'One', brief: 'one', kind: 'item' }], unseen: null }) });
		// The order of a film, and what it thinks of the film.
		if (text.includes('gets a timelapse') || text.includes('has gone through your order')) return say({ type: 'result', is_error: false, result: `Here it is: ${existsSync(join(place, 'order.json')) ? readFileSync(join(place, 'order.json'), 'utf8') : JSON.stringify({ steps: [{ do: 'build', what: 'body' }], ending: {} })}` });
		if (text.includes('This is your film')) return say({ type: 'result', is_error: false, result: '{"good": true}' });
		// The first look at a shape finds something, every later one is content.
		const picky = mood().picky && text.includes('This is the SHAPE') && !text.includes('Found in earlier rounds');
		return say({ type: 'result', is_error: false, result: JSON.stringify(picky ? { good: false, found: [{ part: 'Blade', saw: 'The blade was too narrow.', does: 'Making it wider.', fix: 'Widen it by a third.' }] } : { good: true, found: [] }) });
	}
	seen({ asked: text });
	const task = await tools.call('desk_task');
	const stage = text.includes('wants it changed') && text.includes('is finished') ? 'change' : /(shape|texture|animation): you are here/.exec(task.text)?.[1] ?? 'change';
	if (existsSync('CLAUDE.md') && readFileSync('CLAUDE.md', 'utf8').startsWith('# Weapon desk')) await fromFile(tools, stage, task.text);
	else await build(tools, stage);
	say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Handed in.' }] } });
	say({ type: 'result', is_error: false, result: 'Handed in.' });
}
if (codex) return void (async () => {
	const settings = Object.fromEntries(args.flatMap((arg, n) => (args[n - 1] === '-c' ? [[arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1).replace(/^['"]|['"]$/g, '')]] : [])));
	const odd = Object.keys(settings).find((key) => key.startsWith('features.') && !KNOWS.includes(key.slice(9)));
	if (odd || args[0] !== 'exec') return void (console.error(`Error: unknown configuration field \`${odd ?? args[0]}\``), (process.exitCode = 1));
	let text = '';
	for await (const piece of process.stdin) text += piece;
	const id = args[1] === 'resume' ? args[2] : `thread-${process.pid}`;
	const pictures = args.filter((_, n) => args[n - 1] === '-i');
	seen({ codex: args, text, pictures: pictures.map((file) => readFileSync(file).length), guide: existsSync('AGENTS.md') ? readFileSync('AGENTS.md', 'utf8').slice(0, 200) : null });
	const env = Object.fromEntries([...(settings['mcp_servers.blockbench.env'] ?? '').matchAll(/(\w+)='([^']*)'/g)].map(([, name, value]) => [name, value]));
	const tools = settings['mcp_servers.blockbench.command'] && new Tools({ command: settings['mcp_servers.blockbench.command'], args: ['mcp'], env });
	const plain = say;
	say = (event) => {
		if (event.type !== 'result') return;
		if (event.is_error) return plain({ type: 'turn.failed', error: { message: event.result } });
		plain({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: event.result } });
		plain({ type: 'turn.completed', usage: {} });
	};
	plain({ type: 'thread.started', thread_id: id });
	plain({ type: 'turn.started' });
	await turn(tools, text, pictures.length);
	tools?.child.kill();
})();
const tools = after('--mcp-config') && new Tools(JSON.parse(readFileSync(after('--mcp-config'), 'utf8')).mcpServers.blockbench);
seen({ args });
say({ type: 'system', subtype: 'init', session_id: after('--resume') ?? `talk-${process.pid}`, model: 'stand-in', mcp_servers: tools ? [{ name: 'blockbench', status: 'connected' }] : [] });
(async () => {
	for await (const line of createInterface({ input: process.stdin })) {
		const { content } = JSON.parse(line).message;
		await turn(tools, content.map((part) => part.text ?? '').join('\n'), content.filter((part) => part.type === 'image').length);
	}
	tools?.child.kill();
})();
