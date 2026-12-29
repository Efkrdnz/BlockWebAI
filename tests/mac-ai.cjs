// The stand-in AI of tests/mac.mjs: speaks to `blockwebai mcp` as Claude Code does.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const line = spawn(process.env.BLOCKWEBAI, ['mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let next = 1;
createInterface({ input: line.stdout }).on('line', (text) => { const message = JSON.parse(text); waiting.get(message.id)?.(message); });
const ask = (method, params) => new Promise((done) => { const id = next++; waiting.set(id, done); line.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
async function tool(name, args) {
	const { result } = await ask('tools/call', { name, arguments: args });
	const text = result.content.map((part) => part.text ?? `[${part.type}]`).join(' ').replace(/\s+/g, ' ').slice(0, 160);
	console.log(`${result.isError ? 'FAILED' : 'ok'} ${name}: ${text}`);
}
(async () => {
	await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
	await tool('desk_task', {});
	await tool('bb_project', { action: 'new', target: 'geckolib4.item', name: 'test_sword' });
	await tool('bb_build', { label: 'Test sword', bones: [{ name: 'root', pivot: [0, 0, 0] }], cubes: [
		{ name: 'grip', bone: 'root', from: [-1, 0, -1], size: [2, 8, 2] },
		{ name: 'guard', bone: 'root', from: [-4, 8, -1], size: [8, 2, 2] },
		{ name: 'blade', bone: 'root', from: [-2, 10, -1], size: [4, 20, 2] }] });
	await tool('bb_look', { show: 'clay' });
	await tool('desk_submit', { stage: 'shape', summary: 'A small sword from the test' });
	console.log('FINISHED');
	setInterval(() => {}, 1000);
})();
