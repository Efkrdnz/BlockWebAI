// The film of how a model is built, from the page's side: opens the model, tells the AI about it, checks its order, and
// plays the order in a Blockbench that nobody sees while each picture of the window is taken.
import { check, digest, plain } from './order.js';
import { FPS, Painter, budget, dice, most, plan } from './plan.js';
import { eyes, flies } from './model.js';
import { draw } from './own.js';
import { GROUND, Stage, settled } from './stage.js';

const params = new URLSearchParams(location.search);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test, what, ms = 90000) {
	for (const end = Date.now() + ms; !test(); await wait(40)) if (Date.now() > end) throw new Error(`@view.notReady|${what}`);
}

const camera = new Worker('desk/camera.js'), waiting = new Map();
let next = 1;
camera.onmessage = ({ data: { id, value, error } }) => {
	const { resolve, reject } = waiting.get(id);
	waiting.delete(id);
	if (error !== undefined) reject(new Error(error)); else resolve(value);
};
const ask = (act, what = {}, transfer = []) => new Promise((resolve, reject) => {
	const id = next++;
	waiting.set(id, { resolve, reject });
	camera.postMessage({ id, act, ...what }, transfer);
});

let stage, size, films = false, tell = () => {}, stopped = false;

/** Pictures of the open model without touching the view. */
function portrait({ yaw, pitch = 12, wide = 700, high = 700, points, tint, labels }) {
	const view = MediaPreview, box = new THREE.Box3().setFromPoints(points.map((p) => new THREE.Vector3(...p))), centre = box.getCenter(new THREE.Vector3());
	const { back, right, up } = eyes(yaw, pitch), away = new THREE.Vector3(...back), half = Math.tan((15 * Math.PI) / 180);
	const far = points.reduce((most, p) => { const d = [p[0] - centre.x, p[1] - centre.y, p[2] - centre.z], on = (axis) => axis[0] * d[0] + axis[1] * d[1] + axis[2] * d[2]; return Math.max(most, on(back) + Math.max((Math.abs(on(right)) * high) / wide, Math.abs(on(up))) / (half * 0.94)); }, 4);
	view.resize(wide, high);
	view.setProjectionMode(false);
	view.setFOV(30);
	view.controls.target.copy(centre);
	view.camera.position.copy(centre).addScaledVector(away, far);
	view.camera.lookAt(centre);
	view.camera.updateMatrixWorld();
	const out = Object.assign(document.createElement('canvas'), { width: wide, height: high }), pen = out.getContext('2d');
	const undo = tint?.();
	Canvas.withoutGizmos(() => {
		view.render();
		pen.fillStyle = GROUND;
		pen.fillRect(0, 0, wide, high);
		pen.drawImage(view.canvas, 0, 0, wide, high);
	});
	undo?.();
	if (labels) {
		pen.font = '600 15px sans-serif';
		pen.textBaseline = 'middle';
		const taken = [];
		for (const { text, at } of labels) {
			const p = new THREE.Vector3(...at).project(view.camera), x = ((p.x + 1) / 2) * wide, y = ((1 - p.y) / 2) * high, long = pen.measureText(text).width;
			let [tx, ty] = [x > wide / 2 ? Math.min(wide - long - 6, x + 46) : Math.max(6, x - 46 - long), y];
			for (let i = 0; i < 60 && taken.some((one) => Math.abs(one.ty - ty) < 18 && tx < one.tx + one.long && one.tx < tx + long); i++) ty += i % 2 ? 9 * i : -9 * i;
			ty = Math.max(10, Math.min(high - 10, ty));
			taken.push({ tx, ty, long });
			pen.strokeStyle = '#ffffffaa';
			pen.beginPath();
			pen.moveTo(x, y);
			pen.lineTo(x > wide / 2 ? tx - 2 : tx + long + 2, ty);
			pen.stroke();
			pen.fillStyle = '#000000b0';
			pen.fillRect(tx - 3, ty - 9, long + 6, 18);
			pen.fillStyle = '#fff';
			pen.fillText(text, tx, ty);
		}
	}
	return out;
}
const written = (canvas) => canvas.toDataURL('image/jpeg', 0.86);

const api = {
	/** @param {{ devtools?: string, width: number, height: number, scale: number, sink: string, tall: boolean }} set */
	async set(set) {
		size = set;
		films = !!set.devtools;
		await ask('open', { devtools: set.devtools, here: location.href, width: set.width, height: set.height, scale: set.scale, rate: FPS, to: set.sink });
		await wait(200);
		stage = new Stage(set.tall);
		resizeWindow();
	},
	async open({ content, name }) {
		await stage.open(content, name);
		stage.aspect = null;
		return { pieces: stage.model.pieces.length, clips: stage.model.clips.map(({ name, length, loop }) => ({ name, length, loop })) };
	},
	/** What the AI reads and sees of the finished model. `past`: earlier states of it, oldest first, by the pieces they had. */
	describe({ past = [] } = {}) {
		const { model } = stage, points = model.pieces.filter((piece) => !flies(model, piece)).flatMap((piece) => piece.corners);
		let seen;
		for (const piece of model.pieces) if (flies(model, piece)) { const { mesh } = OutlinerNode.uuids[piece.element.uuid] ?? {}; if (mesh) mesh.visible = false; }
		if (past.length > 3) {
			seen = new Map();
			past.forEach((ids, n) => { for (const id of ids) if (!seen.has(id)) seen.set(id, n); });
		}
		const box = new THREE.Box3().setFromPoints(points.map((p) => new THREE.Vector3(...p))).getSize(new THREE.Vector3());
		const slim = box.y > Math.max(box.x, box.z) * 1.6, shape = slim ? { wide: 420, high: 1000 } : { wide: 760, high: 760 };
		const sides = Object.assign(document.createElement('canvas'), { width: shape.wide * 3, height: shape.high }), pen = sides.getContext('2d');
		[-28, 90, 152].forEach((yaw, i) => pen.drawImage(portrait({ yaw, points, ...shape }), i * shape.wide, 0));
		// Each bone in a colour of its own, the larger ones by name.
		const own = [...Map.groupBy(model.pieces, (piece) => piece.bone)].filter(([bone]) => bone), large = own.toSorted((a, b) => b[1].length - a[1].length).slice(0, 26);
		const tint = () => {
			const worn = [];
			own.forEach(([, pieces], n) => {
				const material = new THREE.MeshLambertMaterial({ color: new THREE.Color().setHSL((n * 0.381) % 1, 0.62, 0.4 + (n % 3) * 0.12), side: THREE.DoubleSide, emissive: new THREE.Color().setHSL((n * 0.381) % 1, 0.62, 0.22) });
				for (const { element } of pieces) { const { mesh } = OutlinerNode.uuids[element.uuid] ?? {}; if (mesh) worn.push([mesh, mesh.material]), (mesh.material = material); }
			});
			return () => { for (const [mesh, material] of worn) mesh.material = material; };
		};
		const labels = large.filter(([, pieces]) => !flies(model, pieces[0])).map(([bone, pieces]) => ({ text: bone.name, at: pieces[pieces.length >> 1].middle }));
		const named = slim ? { wide: 760, high: 1240 } : { wide: 1000, high: 1000 };
		return { text: digest(model, { seen, versions: past.length }), pictures: [written(sides), written(portrait({ yaw: -28, points, tint, labels, ...named }))] };
	},
	/** Seconds and steps for a length, for the question to the AI. */
	room({ length, ending }) {
		const how = { clips: stage.model.clips.length > 0, ending }, { shape, paint } = budget(length, how);
		return { shape: Math.round(shape), paint: Math.round(paint), most: most(length, how) };
	},
	check(answer, { length, ending }) {
		const { problems, notes, steps } = check(stage.model, answer, (size.tall ? 0.9 : 1.2), api.room({ length, ending }).most);
		return { problems, notes, steps: steps.length };
	},
	plain: () => plain(stage.model),
	/** Works the film out: how long it gets and how many pictures are to be taken. */
	async lay({ answer, length, ending }) {
		const { model } = stage, order = check(model, answer, size.tall ? 0.9 : 1.2);
		stage.aspect ??= await stage.shapes();
		stage.laid = plan(model, order, { length, ending, aspect: stage.aspect, paper: stage.paper, reach: stage.reach, seed: stage.data.name });
		const { film, total } = stage.laid;
		// Where half of the pictures are taken, so that two can share the work. Between steps, as the work is.
		let states = film.reduce((sum, step) => sum + step.st.length, 0) / 2, half = 0;
		for (const step of film) { half = step.end; if ((states -= step.st.length) <= 0) break; }
		return { half: Math.min(half, total), frames: total, states: stage.laid.film.reduce((sum, step) => sum + step.st.length, 0), aspect: stage.aspect };
	},
	/** Moments of the film on one sheet, each with the step it belongs to. */
	async board({ count = 16, whole = false }) {
		const { laid } = stage;
		await begin();
		const end = laid.film.findIndex((step) => step.op === 'keys' || step.op === 'final'), last = end < 0 || whole ? laid.total : laid.film[end].t, cells = [];
		const across = size.tall ? 6 : 4, wide = size.tall ? 300 : 470, high = Math.round((wide * size.height) / size.width);
		for (const step of laid.film) {
			const n = cells.length, due = ((n + 0.75) * last) / count;
			await stage.skip(step);
			if (n >= count || step.end < due) continue;
			await settled(!films);
			const picture = films ? await createImageBitmap(await (await fetch(await ask('still'))).blob()) : await own();
			cells.push({ picture, step: step.from, seconds: step.end / FPS });
		}
		const sheet = Object.assign(document.createElement('canvas'), { width: across * wide, height: Math.ceil(cells.length / across) * high }), pen = sheet.getContext('2d');
		pen.font = '600 17px sans-serif';
		cells.forEach(({ picture, step, seconds }, i) => {
			const [x, y] = [(i % across) * wide, Math.floor(i / across) * high];
			pen.drawImage(picture, x, y, wide, high);
			const text = `${seconds.toFixed(0)} s${step ? `, step ${step}` : ''}`;
			pen.fillStyle = '#000c';
			pen.fillRect(x, y, pen.measureText(text).width + 14, 26);
			pen.fillStyle = '#ffd23f';
			pen.fillText(text, x + 7, y + 19);
		});
		return written(sheet);
	},
	/** Films from one picture to another. */
	async record({ from = 0, to = Infinity, part = 0, bitrate }) {
		const { laid } = stage, end = Math.min(to, laid.total);
		stopped = false;
		await begin();
		const how = await ask('start', { bitrate });
		let done = 0, said = 0;
		const spent = {}, timed = async (name, work) => { const at = performance.now(), value = await work; spent[name] = (spent[name] ?? 0) + performance.now() - at; return value; };
		for (const step of laid.film) {
			if (step.t >= end) break;
			if (step.end <= from) { await stage.skip(step); continue; }
			let t = step.t;
			for (const state of step.st) {
				if (stopped) throw new Error('stopped');
				await timed('step', stage.step(step, state));
				const hold = Math.min(t + state.hold, end) - Math.max(t, from);
				t += state.hold;
				if (hold <= 0) continue;
				await timed('settle', settled(!films));
				if (films) await timed('shot', ask('shot', { hold }));
				else { const picture = await own(); await ask('picture', { picture, hold }, [picture]); }
				done += hold;
				if (performance.now() - said > 700) (said = performance.now()), tell('progress', { part, done, of: end - from, t });
			}
		}
		const differs = end >= laid.total ? stage.differs() : [];
		return { ...(await ask('end', { part })), ...how, differs, spent };
	},
	codec: async () => (await ask('codec')).codec,
	stop() { stopped = true; },
};
async function begin() {
	const painter = new Painter(stage.paper, dice(stage.data.name));
	await stage.begin(stage.laid, painter);
}
async function own() {
	return draw(stage, size);
}
window.__film = api;

/** To the program, as long as there is no line yet. What begins with ! is the end of it. */
const said = (text) => parentKey && fetch(`/film/${parentKey}/said`, { method: 'POST', body: text }).catch(() => {});
const parentKey = params.get('film') !== 'by-hand' && params.get('film');
const has3d = () => { const canvas = document.createElement('canvas'); return !!(canvas.getContext('webgl2') ?? canvas.getContext('webgl')); };

async function start() {
	if (!has3d()) throw new Error('@film.no3d');
	await until(() => typeof BBPlugin === 'function' && typeof MediaPreview === 'object' && MediaPreview && Blockbench.setup_successful, 'interface');
	window.confirm = () => true;
	const content = await (await fetch('desk/geckolib.js')).text();
	await new BBPlugin().loadFromFile({ path: 'geckolib.js', name: 'geckolib.js', content }, true);
	await until(() => Formats.geckolib_model, 'plugins', 20000);
	const key = params.get('film');
	if (key === 'by-hand') return;
	const line = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/film/${key}/line`);
	tell = (event, data) => line.readyState === 1 && line.send(JSON.stringify({ event, data }));
	line.onmessage = async ({ data }) => {
		const { id, act, args = [] } = JSON.parse(data);
		let reply;
		try {
			reply = { id, value: (await api[act](...args)) ?? null };
		} catch (error) {
			console.error('[film]', act, error);
			reply = { id, error: String(error?.message ?? error) };
		}
		line.send(JSON.stringify(reply));
	};
	line.onclose = () => { if (films) ask('quit').catch(() => {}); if (parent !== window) parent.postMessage({ desk: 'gone' }, '*'); };
	line.onopen = () => tell('ready', {});
}
said('open');
addEventListener('error', ({ message, filename, lineno }) => said(`${message} (${filename}:${lineno})`));
window.__ready = start();
window.__ready.catch((error) => said(`!${String(error?.message ?? error)}`));
