#!/usr/bin/env node
// Stands in for Claude Code in the tests: understands the same arguments, speaks the same lines, and builds a “model” by a
// fixed plan. What it should pretend is in $STANDIN/mood.json, what it was asked goes to $STANDIN/seen.jsonl.
const { spawn } = require('node:child_process');
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

const place = process.env.STANDIN;
const mood = () => (existsSync(join(place, 'mood.json')) ? JSON.parse(readFileSync(join(place, 'mood.json'), 'utf8')) : {});
const args = process.argv.slice(2);
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const seen = (what) => appendFileSync(join(place, 'seen.jsonl'), `${JSON.stringify(what)}\n`);

if (args[0] === '--version') return void console.log(`${mood().version ?? '2.1.999'} (Claude Code)`);
if (args[0] === 'auth' && args[1] === 'status') return void console.log(JSON.stringify({ loggedIn: !mood().out }));
if (args[0] === 'auth' && args[1] === 'login') {
	console.log('Opening browser to sign in');
	setTimeout(() => (writeFileSync(join(place, 'mood.json'), JSON.stringify({ ...mood(), out: false })), process.exit(0)), 300);
	return;
}
if (args[0] === 'update') return void writeFileSync(join(place, 'mood.json'), JSON.stringify({ ...mood(), version: '2.1.999' }));

/** The tools, reached the way Claude Code reaches them. */
class Tools {
	next = 1;
	waiting = new Map();
	constructor(file) {
		const { command, args, env } = JSON.parse(readFileSync(file, 'utf8')).mcpServers.blockbench;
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
async function build(tools, stage) {
	let picture;
	const label = `${stage} ${Date.now() % 1000}`;
	if (stage === 'shape') {
		[, picture] = /file for bb_reference: (.*)/.exec((await tools.call('desk_references')).text) ?? [];
		await tools.call('desk_plan', { name: 'Test blade', kind: 'item', parts: PARTS.map(({ name }) => ({ name })), request: 'A broad blade that widens upwards. '.repeat(8) });
		await tools.call('desk_progress', { part: 'Blade' });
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
	await build(tools, stage);
	say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Handed in.' }] } });
	say({ type: 'result', is_error: false, result: 'Handed in.' });
}
const tools = after('--mcp-config') && new Tools(after('--mcp-config'));
seen({ args });
say({ type: 'system', subtype: 'init', session_id: after('--resume') ?? `talk-${process.pid}`, model: 'stand-in', mcp_servers: tools ? [{ name: 'blockbench', status: 'connected' }] : [] });
(async () => {
	for await (const line of createInterface({ input: process.stdin })) {
		const { content } = JSON.parse(line).message;
		await turn(tools, content.map((part) => part.text ?? '').join('\n'), content.filter((part) => part.type === 'image').length);
	}
	tools?.child.kill();
})();
