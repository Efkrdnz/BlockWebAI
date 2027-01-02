#!/usr/bin/env node
// Stands in for the browser that films out of sight: finds the way in as a real one does, says what the page says, and
// hands over a “film” of a few bytes. What it was asked goes to $STANDIN/filmed.jsonl.
const { appendFileSync, readFileSync, existsSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const place = process.env.STANDIN, args = process.argv.slice(2);
const mood = existsSync(join(place, 'mood.json')) ? JSON.parse(readFileSync(join(place, 'mood.json'), 'utf8')) : {};
const page = new URL(args.at(-1)), key = page.searchParams.get('film'), folder = args.find((one) => one.startsWith('--user-data-dir=')).split('=')[1];
const note = (entry) => appendFileSync(join(place, 'filmed.jsonl'), `${JSON.stringify(entry)}\n`);
note({ args: args.filter((one) => one.startsWith('--headless') || one.startsWith('--remote')), page: page.pathname, folder });
if (mood.dead) return void (console.error('no right to write here'), (process.exitCode = 3));
writeFileSync(join(folder, 'DevToolsActivePort'), '4711\n/devtools/browser/stand-in');

if (mood.broken) return void fetch(`http://127.0.0.1:${page.port}/film/${key}/said`, { method: 'POST', headers: { origin: `http://127.0.0.1:${page.port}` }, body: '!the plugins did not come' });
const line = new WebSocket(`ws://127.0.0.1:${page.port}/film/${key}/line`, { headers: { origin: `http://127.0.0.1:${page.port}` } });
const PIXEL = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let checks = 0;
const does = {
	open: () => ({ pieces: 12, clips: [] }),
	describe: () => ({ text: 'body: 12 pieces', pictures: [PIXEL, PIXEL] }),
	room: () => ({ shape: 30, paint: 20, most: 80 }),
	check: () => ({ problems: checks++ ? [] : ['Step 1 (build roof): roof hangs in the air for too long.'], notes: [], steps: 3 }),
	plain: () => ({ steps: [{ do: 'plain' }] }),
	lay: () => ({ half: 60, frames: 120, states: 60 }),
	board: () => PIXEL,
	codec: () => 'avc1.64002a',
	async record({ part = 0 }) {
		for (let done = 12; done <= 120; done += 12) (line.send(JSON.stringify({ event: 'progress', data: { part, done, of: 120 } })), await wait(mood.slow ?? 5));
		const sizes = Array.from({ length: 120 }, (_, i) => 3 + (i % 4)), head = Buffer.from(JSON.stringify({ width: 64, height: 36, fps: 60, description: Buffer.from([1, 100, 0, 42, 255, 225, 0, 0, 0]).toString('base64'), colour: [1, 1, 1, 0], sizes, keys: [0, 60] })), long = Buffer.alloc(4);
		long.writeUInt32BE(head.length);
		await fetch(`http://127.0.0.1:${page.port}/film/${key}/part?n=${part}`, { method: 'POST', headers: { origin: `http://127.0.0.1:${page.port}` }, body: Buffer.concat([long, head, Buffer.alloc(sizes.reduce((a, b) => a + b, 0), 7)]) });
		return { frames: 120, differs: mood.differs ? ['roof: from'] : [] };
	},
};
line.onmessage = async ({ data }) => {
	const { id, act, args: given = [] } = JSON.parse(data);
	note({ act, given: given.map((one) => (one?.content ? { ...one, content: one.content.length } : one)) });
	line.send(JSON.stringify({ id, value: (await does[act]?.(...given)) ?? null }));
};
line.onerror = () => process.exit(1);
