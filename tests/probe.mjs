// What Safari can and cannot read back of a painted window.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
const kinds = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const page = `<script type="module">
const say = (text) => fetch('/say', { method: 'POST', body: text });
addEventListener('error', (e) => say('error ' + e.message)); addEventListener('unhandledrejection', (e) => say('rejected ' + (e.reason?.message ?? e.reason)));
try {
	while (!window.__ready) await new Promise((r) => setTimeout(r, 50));
	await window.__ready; await say('ready ' + navigator.userAgent);
	const film = window.__film, get = async (f) => (await fetch(f)).text();
	await film.set({ width: 1080, height: 1920, scale: 1.5, sink: '/sink', tall: true });
	await film.open({ content: await get('/lantern/model.bbmodel'), name: 'lantern' });
	await film.lay({ answer: JSON.parse(await get('/lantern/order.json')), length: 30, ending: true });
	await say('laid');
	await film.probe(say);
} catch (error) { await say('FAILED ' + error.message + ' ' + error.stack); }
await say('END');
</script>`;
const server = http.createServer((ask, answer) => {
	const path = decodeURIComponent(new URL(ask.url, 'http://x').pathname);
	if (ask.method === 'POST') {
		const all = [];
		ask.on('data', (d) => all.push(d));
		ask.on('end', () => { answer.end(); const text = Buffer.concat(all).toString(); if (path === '/say') { console.log('>>', text); if (text === 'END') setTimeout(() => process.exit(), 300); } });
		return;
	}
	const file = path.startsWith('/lantern/') ? join('tests', path) : join('dist', path);
	if (!existsSync(file)) { answer.statusCode = 404; return answer.end(); }
	answer.setHeader('content-type', kinds[extname(file)] ?? 'application/octet-stream');
	let body = readFileSync(resolve(file));
	if (path.endsWith('index.html')) body = body.toString().replace('</body>', `${page}</body>`);
	answer.end(body);
}).listen(0, '127.0.0.1', () => {
	const url = `http://localhost:${server.address().port}/bb/index.html?film=by-hand`;
	console.log(url);
	if (process.argv[2]) execFileSync('open', ['-a', process.argv[2], url]);
});
setTimeout(() => { console.log('no more time'); process.exit(1); }, 300_000);
