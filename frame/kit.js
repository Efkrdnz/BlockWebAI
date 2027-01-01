// The weapon kit is written in Python. It runs here, in the browser's own engine: nobody has to install anything, and what an
// AI writes in Python stays in a closed frame without network, files or this page. One room for each model that is being made,
// for as long as it is used.
/** The files it was made from, see recipe() in agent.js. */
new Property(ModelProject, 'string', 'weapon_kit', { default: '', exposed: false });
const ROOM = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src blob:"><script>let w; onmessage = ({ data }) => { if (data.boot) { w = new Worker(URL.createObjectURL(new Blob([data.boot], { type: 'text/javascript' }))); w.onmessage = (e) => parent.postMessage(e.data, '*'); w.onerror = (e) => parent.postMessage({ id: 0, problem: e.message }, '*'); } w.postMessage(data.to, data.move); }</script>`;
const WORKER = `
const url = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
let python;
async function boot({ parts, kit }) {
	// Python asks for its own files by name; here they are.
	const named = { 'pyodide.asm.wasm': [parts.wasm, 'application/wasm'], 'stdlib.zip': [parts.stdlib, 'application/zip'] };
	self.fetch = async (asked) => { const [data, type] = named[String(asked?.url ?? asked).split('/').at(-1)] ?? []; return data ? new Response(data, { headers: { 'content-type': type } }) : new Response('', { status: 404 }); };
	const { loadPyodide } = await import(url(parts.loader)), { default: createPyodideModule } = await import(url(parts.engine)), fast = await import(url(parts.fast));
	const P = await loadPyodide({ indexURL: 'https://here.invalid/', stdLibURL: 'https://here.invalid/stdlib.zip', createPyodideModule, lockFileContents: parts.lock, packageBaseUrl: 'https://here.invalid/', stdout: () => {}, stderr: () => {} });
	P.unpackArchive(new Uint8Array(parts.numpy), 'zip', { extractDir: '/np' });
	const write = (home, files) => { for (const [name, text] of Object.entries(files)) { const path = home + '/' + name; P.FS.mkdirTree(path.slice(0, path.lastIndexOf('/'))); P.FS.writeFile(path, text); } };
	write('/kit', kit);
	write('/py', parts.ours);
	// Ours is quick here. What a newer kit has beyond it is still its own.
	if (kit['kit/fast.py']) write('/kit/kit', { 'fast_own.py': kit['kit/fast.py'], 'fast.py': 'from kit.fast_own import *\\n' + parts.ours['fast.py'] });
	P.registerJsModule('kitfast', fast);
	P.runPython("import sys; sys.path[:0] = ['/py', '/np']; import app; app.start()");
	return P;
}
onmessage = async ({ data }) => {
	try {
		if (data.parts) python = boot(data);
		const P = await python;
		if (!data.ask) return;
		const app = P.pyimport('app'), answer = app.step(JSON.stringify(data.ask)), value = answer.toJs({ dict_converter: Object.fromEntries });
		for (const one of [app, answer]) one.destroy();
		postMessage({ id: data.id, value });
	} catch (error) {
		postMessage({ id: data.id, problem: String(error?.message ?? error).split('\\n').filter(Boolean).slice(-3).join('\\n').slice(0, 900) });
	}
};`;
let room, asked = 0;
const waiting = new Map();

function leave(problem) {
	clearTimeout(room?.idle);
	room?.frame.remove();
	room = null;
	for (const { reject } of waiting.values()) reject(new Error(problem));
	waiting.clear();
}
addEventListener('message', ({ source, data }) => {
	if (!room || source !== room.frame.contentWindow) return;
	if (!data.id) return leave(`Python could not start: ${data.problem}`);
	const one = waiting.get(data.id);
	waiting.delete(data.id);
	if (data.problem) one?.reject(new Error(data.problem));
	else one?.resolve(data.value);
});
async function enter(version, kit) {
	const get = async (name, how) => { const got = await fetch(`desk/py/${name}`); if (!got.ok) throw new Error(`${name} is missing.`); return got[how](); };
	const [loader, engine, fast, ours, lock, wasm, stdlib, numpy] = await Promise.all([...['pyodide.mjs', 'pyodide.asm.mjs', 'fast.js'].map((name) => get(name, 'text')), ...['ours.json', 'lock.json'].map((name) => get(name, 'json')), ...['pyodide.asm.wasm', 'stdlib.zip', 'numpy.zip'].map((name) => get(name, 'arrayBuffer'))]);
	const frame = Object.assign(document.createElement('iframe'), { srcdoc: ROOM, hidden: true });
	frame.sandbox = 'allow-scripts';
	const open = new Promise((resolve) => (frame.onload = resolve));
	document.body.append(frame);
	await open;
	room = { frame, version, idle: 0 };
	frame.contentWindow.postMessage({ boot: WORKER, to: { parts: { loader, engine, fast, ours, lock, wasm, stdlib, numpy }, kit } }, '*');
}
const IMAGE = (bytes) => new Promise((resolve) => Object.assign(new FileReader(), { onload() { resolve(this.result); } }).readAsDataURL(new Blob([bytes], { type: 'image/png' })));

/** One step: the files of the weapon and what to do with them. `kit` comes along only when this room does not have it yet. */
export async function kit({ version, kit: files, seconds = 150, ...ask }) {
	if (room && room.version !== version) leave('A newer kit takes over.');
	if (!room) {
		if (!files) return { need: true };
		await enter(version, files);
	}
	clearTimeout(room.idle);
	const id = ++asked;
	const value = await new Promise((resolve, reject) => {
		const clock = setTimeout(() => leave(`That took longer than ${seconds} seconds and was stopped. Look for a loop without an end, or a shape with very many points.`), seconds * 1000);
		const end = (act) => (result) => (clearTimeout(clock), act(result));
		waiting.set(id, { resolve: end(resolve), reject: end(reject) });
		room.frame.contentWindow.postMessage({ to: { id, ask } }, '*');
	});
	// It takes a few hundred megabytes, and the next model may be one that does not need it.
	if (room) room.idle = setTimeout(() => leave('Over.'), 240_000);
	return { ...value, pictures: await Promise.all(value.pictures.map(IMAGE)) };
}
