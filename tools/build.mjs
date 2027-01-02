#!/usr/bin/env node
// Makes dist/: everything the program carries. Needs Node only here, on the machine that builds.
//   node tools/build.mjs [--ui | --frame]     only our own pages, or all but Blockbench itself, for quick work on them
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { unzipSync, zipSync } from 'fflate';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cache = join(root, 'cache');
const dist = join(root, 'dist');
const { sources } = JSON.parse(readFileSync(join(root, 'sources.json'), 'utf8'));
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' && command === 'npm' });

/** A checkout of exactly the commit written in sources.json. */
function checkout(name) {
	const { url, commit, packages } = sources[name];
	const folder = join(cache, `${name}-${commit.slice(0, 10)}`);
	if (!existsSync(join(folder, '.ready'))) {
		rmSync(folder, { recursive: true, force: true });
		mkdirSync(folder, { recursive: true });
		run('git', ['init', '-q'], folder);
		run('git', ['-c', 'advice.detachedHead=false', 'fetch', '-q', '--depth', '1', url, commit], folder);
		run('git', ['checkout', '-q', 'FETCH_HEAD'], folder);
		if (packages) run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], folder);
		writeFileSync(join(folder, '.ready'), '');
	}
	return folder;
}

/** One file, taken only when it is exactly the one written in sources.json. */
function download(name) {
	const { url, sha256 } = sources[name];
	const file = join(cache, `${name}-${sha256.slice(0, 10)}`);
	// curl knows the proxy and certificates of the machine.
	if (!existsSync(file)) run('curl', ['-fsSL', '--retry', '3', '-o', file, url]);
	if (createHash('sha256').update(readFileSync(file)).digest('hex') === sha256) return file;
	rmSync(file);
	throw new Error(`${name}: the downloaded file is not the expected one.`);
}

async function ui() {
	const out = join(dist, 'ui');
	rmSync(out, { recursive: true, force: true });
	await build({ entryPoints: { app: join(root, 'ui/app.js'), style: join(root, 'ui/style.css') }, outdir: out, bundle: true, minify: true, format: 'esm', splitting: true, target: 'es2022', loader: { '.woff2': 'file' }, assetNames: '[name]', chunkNames: '[name]-[hash]', logLevel: 'warning' });
	for (const file of ['index.html', 'icon.svg', 'app.webmanifest', 'example-picture.webp', 'example-model.webp']) cpSync(join(root, 'ui', file), join(out, file));
}

async function blockbench() {
	const source = checkout('blockbench');
	run('node', ['build.js', '--target=web'], source);
	const out = join(dist, 'bb');
	rmSync(out, { recursive: true, force: true });
	for (const part of ['assets', 'css', 'font', 'lib', 'favicon.png']) cpSync(join(source, part), join(out, part), { recursive: true });
	mkdirSync(join(out, 'dist'));
	cpSync(join(source, 'dist/bundle.js'), join(out, 'dist/bundle.js'));
	page();
}
/** Blockbench's own page with our first line in front and our work behind. Always written anew: it has changed before without the rest. */
function page() {
	const source = checkout('blockbench'), out = join(dist, 'bb');
	const theirs = readFileSync(join(source, 'index.html'), 'utf8');
	const changed = theirs.replace(/\s*<link rel="manifest"[^>]*>/, '').replace('<head>', '<head>\n\t<script src="desk/boot.js"></script>').replace('</body>', '\t<script type="module">const film = new URLSearchParams(location.search).get("film"); import(film ? "./desk/film.js" : "./desk/agent.js").catch((error) => film && fetch(`/film/${film}/said`, { method: "POST", body: `!${error.message}` }))</script>\n</body>');
	if (!changed.includes('desk/boot.js') || !changed.includes('desk/agent.js')) throw new Error("Blockbench's page looks different now.");
	writeFileSync(join(out, 'index.html'), changed);
}

/** The engine's modelling skill, for the instructions of every AI at the desk. */
function skill(source) {
	const [, ...parts] = readFileSync(join(source, 'skills/blockbench-modeling/SKILL.md'), 'utf8').split(/^---$/m).slice(1);
	// How to repair the installed version. Here there is none.
	const text = parts.join('---').replace(/^# .*\n/m, '').replace(/^- No connection,.*\n/m, '').trim();
	if (text.length < 1000 || text.includes('.blockbench-mcp')) throw new Error("The engine's skill looks different now.");
	return text;
}

async function engine() {
	const source = checkout('engine');
	const { featurePlugin } = await import(pathToFileURL(join(source, 'scripts/build.mjs')).href);
	const { version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
	const out = join(dist, 'bb/desk');
	mkdirSync(out, { recursive: true });
	const shims = { crypto: 'crypto.ts', path: 'path.ts', zlib: 'zlib.ts', 'fs/promises': 'fs.ts' };
	const shared = {
		bundle: true, minify: true, logLevel: 'warning', target: 'es2022',
		define: { __VERSION__: JSON.stringify(version) },
		nodePaths: [join(source, 'node_modules'), join(root, 'node_modules')],
	};
	const places = {
		name: 'places',
		setup(b) {
			b.onResolve({ filter: /^@engine\// }, ({ path }) => ({ path: join(source, 'packages/server/core', path.slice(8)) }));
			b.onResolve({ filter: /^@plugin\// }, ({ path }) => ({ path: join(source, 'packages/plugin/core', path.slice(8)) }));
		},
	};
	const browser = {
		name: 'browser',
		setup(b) {
			b.onResolve({ filter: /\/link\.ts$/ }, () => ({ path: join(root, 'frame/shims/link.ts') }));
			b.onResolve({ filter: /^@modelcontextprotocol\/server$/ }, () => ({ path: join(root, 'frame/shims/protocol.ts') }));
			b.onResolve({ filter: /^node:/ }, ({ path }) => {
				const shim = shims[path.slice(5)];
				if (!shim) throw new Error(`The engine uses ${path} now, and frame/shims has nothing for it.`);
				return { path: join(root, 'frame/shims', shim) };
			});
		},
	};
	const ours = {
		name: 'ours',
		setup(b) {
			b.onResolve({ filter: /^\.\/connection\.ts$/ }, () => ({ path: join(root, 'frame/connection.ts') }));
			b.onLoad({ filter: /plugin[\\/]core[\\/]entry\.ts$/ }, ({ path }) => {
				const text = readFileSync(path, 'utf8');
				const web = text.replace("variant: 'desktop'", "variant: 'both'").replace("typeof require === 'function' ? require('timers') : window", 'window');
				if (!web.includes("variant: 'both'") || /\brequire\('/.test(web)) throw new Error("The engine's plugin looks different now.");
				return { contents: web, loader: 'ts' };
			});
		},
	};
	await Promise.all([
		build({ ...shared, entryPoints: [join(root, 'frame/engine.ts')], outfile: join(out, 'engine.js'), platform: 'browser', format: 'iife', inject: [join(root, 'frame/shims/buffer.ts')], plugins: [places, browser, featurePlugin('server')] }),
		build({ ...shared, entryPoints: [join(source, 'packages/plugin/core/entry.ts')], outfile: join(out, 'blockbench_mcp.js'), platform: 'browser', format: 'iife', plugins: [places, ours, featurePlugin('plugin')] }),
		build({ ...shared, entryPoints: [join(root, 'frame/tools.ts')], outfile: join(cache, 'tools.mjs'), platform: 'browser', format: 'esm', inject: [join(root, 'frame/shims/buffer.ts')], plugins: [places, browser, featurePlugin('server')] }),
	]);
	const tools = JSON.parse((await import(`${pathToFileURL(join(cache, 'tools.mjs')).href}?${Date.now()}`)).default);
	writeFileSync(join(dist, 'tools.json'), JSON.stringify({ ...tools, skill: skill(source) }));
	// The film of how a model is built, see frame/film: loaded in place of the agent when the address asks for it.
	await build({ entryPoints: { film: join(root, 'frame/film/film.js'), camera: join(root, 'frame/film/camera.js') }, outdir: out, bundle: true, minify: true, format: 'esm', target: 'es2024', logLevel: 'warning' });
	for (const file of ['boot.js', 'agent.js', 'look.js', 'motion.js', 'paint.js', 'skin.js', 'brush.js', 'glow.js', 'kit.js']) cpSync(join(root, 'frame', file), join(out, file));
	cpSync(download('geckolib'), join(out, 'geckolib.js'));
}

/** Python for the browser with the few things that the weapon kit needs, and the kit itself. */
function python() {
	const out = join(dist, 'bb/desk/py'), from = join(root, 'node_modules/pyodide');
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	for (const [file, as = file] of [['pyodide.mjs'], ['pyodide.asm.mjs'], ['pyodide.asm.wasm'], ['python_stdlib.zip', 'stdlib.zip']]) cpSync(join(from, file), join(out, as));
	const { info } = JSON.parse(readFileSync(join(from, 'pyodide-lock.json'), 'utf8'));
	writeFileSync(join(out, 'lock.json'), JSON.stringify({ info, packages: {} }));
	// A third of it is tests, and the rest of what is left out is for those who compile against it.
	const all = unzipSync(readFileSync(download('numpy')), { filter: ({ name }) => !/\/tests?\/|_tests?\.|_tests\b|\.pyi$|\/include\/|\/lib\/.*\.a$|^numpy\/(f2py|typing|_pyinstaller|distutils|ctypeslib)\/(?!__init__)|dist-info/.test(name) && !name.endsWith('/') });
	writeFileSync(join(out, 'numpy.zip'), zipSync(all, { level: 9 }));
	const texts = (folder, wanted = /\.(py|md|txt)$/) => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && wanted.test(entry.name)).map((entry) => join(entry.parentPath, entry.name)).sort().map((file) => [relative(folder, file).replaceAll('\\', '/'), readFileSync(file, 'utf8')]));
	writeFileSync(join(out, 'ours.json'), JSON.stringify(texts(join(root, 'py'))));
	cpSync(join(root, 'py/fast.js'), join(out, 'fast.js'));
	writeFileSync(join(dist, 'kit.json'), JSON.stringify(texts(join(root, 'kit'), /\.(py|md|txt|java)$/)));
}

mkdirSync(dist, { recursive: true });
if (process.argv.includes('--ui')) await ui();
else {
	if (process.argv.includes('--frame')) page();
	else await blockbench();
	await Promise.all([engine(), process.env.NO_UI ? null : ui()]);
	python();
}
const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
console.log(`dist: ${files.length} files, ${(files.reduce((sum, file) => sum + statSync(file).size, 0) / 1048576).toFixed(1)} MB`);
