// The desk's hand inside Blockbench: opens and saves the model, takes pictures, passes the AI's calls to the engine.
import { corners, distance, dressUp, solids } from './look.js';
import { brush } from './brush.js';
import { kit } from './kit.js';
import { glows, shine } from './glow.js';
import { bones, flicker, pixels, texels } from './paint.js';
import { clay, clips, effects, laid, trim, unpainted, unwrap } from './skin.js';
import { advance, film, isPlaying, motions, onPlaying, play, still, stop } from './motion.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test, what, ms = 90000) {
	const end = Date.now() + ms;
	while (!test()) {
		if (Date.now() > end) throw new Error(`@view.notReady|${what}`);
		await wait(40);
	}
}
/** The project the AI works on: the open tab. */
const project = () => (typeof Project === 'object' && Project ? Project : null);
const handle = (item) => `${String(item.name).replace(/[^\w.-]+/g, '_')}~${item.uuid.replace(/-/g, '').slice(0, 6)}`;
const numbers = (vector) => vector.map((value) => Math.round(value * 100) / 100);

function selection() {
	if (!project()) return [];
	const groups = (Group.multi_selected?.length ? Group.multi_selected : Group.first_selected ? [Group.first_selected] : []).map((group) => ({ kind: 'bone', ref: handle(group), name: group.name }));
	const inside = new Set();
	for (const group of Group.multi_selected ?? []) group.forEachChild((child) => inside.add(child.uuid));
	const cubes = Cube.selected.filter((cube) => !inside.has(cube.uuid)).map((cube) => ({ kind: 'cube', ref: handle(cube), name: cube.name, size: numbers(cube.size()), at: numbers(cube.from) }));
	return [...groups, ...cubes];
}

/** A camera around the model that has all the points in view from every side, so that a turning model keeps its size. */
function camera(points, pitch, size, type, paper) {
	const view = Screencam.NoAAPreview ?? MediaPreview;
	const lean = (pitch * Math.PI) / 180;
	const towards = (yaw) => new THREE.Vector3(Math.sin(yaw) * Math.cos(lean), Math.sin(lean), -Math.cos(yaw) * Math.cos(lean));
	const centre = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
	view.resize(size, size);
	view.setProjectionMode(false);
	view.setFOV(30);
	const half = Math.tan((15 * Math.PI) / 180) * 0.94;
	let far = 12;
	for (let i = 0; i < 16; i++) far = Math.max(far, distance(points, centre, towards((i * Math.PI) / 8), half, half));
	return (yaw) => {
		view.controls.target.copy(centre);
		view.camera.position.copy(centre).addScaledVector(towards((yaw * Math.PI) / 180), far);
		view.camera.lookAt(centre);
		view.camera.updateMatrixWorld();
		let url;
		Canvas.withoutGizmos(() => {
			view.render();
			const lit = glows() && Project.view_mode === 'textured';
			if (!lit && !paper) return void (url = view.canvas.toDataURL(type, 0.85));
			const picture = Object.assign(document.createElement('canvas'), { width: view.canvas.width, height: view.canvas.height });
			picture.getContext('2d').drawImage(view.canvas, 0, 0);
			if (lit) shine(view, picture);
			if (paper) Object.assign(picture.getContext('2d'), { globalCompositeOperation: 'destination-over', fillStyle: paper }).fillRect(0, 0, picture.width, picture.height);
			url = picture.toDataURL(type, 0.85);
		});
		return url;
	};
}

const api = {
	facts() {
		if (!project()) return null;
		const state = window.__bbmcp?.journal.current();
		return { uuid: Project.uuid, name: Project.name, format: Format.id, rev: state?.rev ?? 0, cubes: Cube.all.length, bones: Group.all.length, textures: Texture.all.length, animations: Animation.all?.length ?? Blockbench.Animation?.all?.length ?? 0, stage: Project.bbmcp?.stage, ...motions() };
	},
	/** Only the model, or Blockbench with its side panels. */
	clean(on) {
		Interface.toggleSidebar('left', !on);
		Interface.toggleSidebar('right', !on);
	},
	/** clay: one colour with light and shadow, so that a shape can be judged. Else as painted. */
	dress(clay) {
		const mode = clay ? 'solid' : 'textured';
		if (!project() || Project.view_mode === mode) return;
		BarItems.view_mode.set(mode);
		BarItems.view_mode.onChange();
		busy();
	},
	/** Moves the camera back until the whole model is in view, from the side the user is looking from. */
	frame() {
		const view = Preview.selected;
		if (!project() || !view || view.isOrtho) return;
		const points = still(() => corners());
		if (!points.length) return;
		const centre = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
		const away = view.camera.position.clone().sub(view.controls.target).normalize();
		const tall = Math.tan((view.camera.fov * Math.PI) / 360) * 0.88;
		view.controls.target.copy(centre);
		view.camera.position.copy(centre).addScaledVector(away, Math.max(distance(points, centre, away, tall * view.camera.aspect, tall), 24));
		view.controls.update();
		busy();
	},
	/** While paused, every change an AI asks for is refused by the plugin itself. */
	pause(on) {
		window.__bbmcp.paused = !!on;
	},
	compile() {
		if (!project()) return null;
		return { facts: api.facts(), content: String(Codecs.project.compile()) };
	},
	/** Replaces the open model. */
	async load({ name, content }) {
		const old = project();
		const model = JSON.parse(content);
		Codecs.project.load(model, { path: `${name}.bbmodel`, name, no_file: true });
		await wait(150);
		Project.name = model.name || name;
		Project.saved = true;
		if (old) {
			const fresh = Project;
			await old.close(true);
			if (Project !== fresh) fresh.select();
		}
		busy();
		return api.facts();
	},
	markSaved() {
		if (project()) Project.saved = true;
	},
	/** Pictures from chosen angles without touching the user's camera. yaw 0 looks at the front (north). */
	render: ({ yaws, pitch = 20, size = 512, type = 'image/png', paper, parts, alone }) => still(() => {
		const near = parts?.length && project() ? Cube.all.filter((cube) => [cube, ...bones(cube)].some((one) => parts.some((part) => one.name.toLowerCase() === part.toLowerCase() || handle(one) === part))) : null;
		if (near && !near.length) throw new Error(`There is no bone or cube called ${parts.join(', ')}. Bones: ${Group.all.map(({ name }) => name).join(', ')}`);
		const points = project() ? corners(near ? near.map(({ mesh }) => mesh) : solids()) : [];
		if (!points.length) return [];
		const shoot = camera(points, pitch, size, type, paper);
		const away = near && alone ? solids().filter((mesh) => mesh.visible && !near.some((cube) => cube.mesh === mesh)) : [];
		try {
			for (const mesh of away) mesh.visible = false;
			return yaws.map(shoot);
		} finally {
			for (const mesh of away) mesh.visible = true;
		}
	}),
	/** For desk_paint. */
	flicker: () => still(() => flicker()),
	/** The AI's painter over all pixels of these parts. */
	async paint({ parts, now, label, ...painter }) {
		if (!painter.grid) await unwrap({ kind: painter.kind });
		const value = await brush(painter, still(() => texels({ parts, now })));
		busy();
		await pixels({ label, faces: value.faces, glow: value.shines ? value.glow : null });
		await trim();
		return { painted: value.painted, colours: value.colours, shines: value.shines, printed: value.printed };
	},
	/** Outlines by the names of the cubes they belong to. */
	clips: (named) => clips(named),
	effects: () => effects(),
	laid: () => !!project() && laid(),
	cut: () => !!project() && Cube.all.some((cube) => cube.clip),
	/** The weapon kit in Python: see kit.js. */
	kit,
	/** The files a weapon was made from, kept inside the model, and a mark by which to see whether it is still as they made it. */
	recipe(text) {
		if (project()) Project.weapon_kit = text;
	},
	clay: () => still(() => (busy(), clay())),
	unpainted: () => still(() => (project() ? unpainted() : [])),
	trim: () => still(() => (busy(), trim())),
	unwrap: (what) => still(() => (busy(), unwrap(what))),
	/** A piece of a clip as pictures, for devices that only see pictures. */
	film({ uuid, yaw, pitch = 20, size = 420, type = 'image/webp', fps = 12, from = 0, count = 8, paper }) {
		if (!project()) return { total: 0, pictures: [] };
		let shoot;
		return film({ uuid, fps, from, count }, (reached) => (shoot ??= camera(reached, pitch, size, type, paper))(yaw));
	},
	/** A clip by its uuid, '' for the textures alone, null to stop. */
	play(uuid) {
		if (uuid === null || !project()) return stop();
		play(uuid || null);
		busy();
	},
	speed: () => ({ fps: Prop.fps, limit: settings.fps_limit.value }),
};
window.__desk = api;

// ---- drawing only as often as there is something to see

let quiet;
/** Full speed while somebody turns or changes the model, a trickle otherwise. */
function busy() {
	// Blockbench's own limit. A lower one would stutter on a fast screen.
	settings.fps_limit.value = 144;
	clearTimeout(quiet);
	quiet = setTimeout(() => {
		if (isPlaying() || Timeline.playing || TextureAnimator.isPlaying || (Animator.open && AnimationController.selected)) return busy();
		settings.fps_limit.value = 1;
	}, 1500);
}

// ---- the line to the program

let socket;
const tell = (event, data) => socket?.readyState === 1 && socket.send(JSON.stringify({ event, data }));
const calls = new Map();

async function plugins() {
	const confirm = window.confirm;
	// Both come with this program; the question is for plugins the user picks.
	window.confirm = () => true;
	try {
		for (const id of ['geckolib', 'blockbench_mcp']) {
			const content = await (await fetch(`desk/${id}.js`)).text();
			await new BBPlugin().loadFromFile({ path: `${id}.js`, name: `${id}.js`, content }, true);
		}
	} finally {
		window.confirm = confirm;
	}
	await until(() => window.__bbmcp && Formats.geckolib_model, 'plugins', 20000);
}

async function start() {
	const style = document.createElement('style');
	style.textContent = '#corner_logo, #windows_window_menu, #mac_window_menu, #header_free_bar, #web_download_button, #start_screen section:not(#start_files), #update_menu { display: none !important }';
	document.head.append(style);
	window.__engine = new Worker('desk/engine.js');
	__engine.addEventListener('message', ({ data }) => {
		if (data.to !== 'desk') return;
		calls.get(data.id)?.(data.result);
		calls.delete(data.id);
	});
	await until(() => typeof BBPlugin === 'function' && typeof MediaPreview === 'object' && MediaPreview && Blockbench.setup_successful, 'interface');
	await plugins();
	dressUp();
	// Bedrock keeps how an item is held in the model file, in a version that GeckoLib does not read. It has its own place for it.
	const { compile } = Codecs.bedrock;
	Codecs.bedrock.compile = function (...args) {
		if (Format.id !== 'geckolib_model' || !Format.display_mode) return compile.apply(this, args);
		Format.display_mode = false;
		try {
			const model = compile.apply(this, args);
			for (const geometry of model?.['minecraft:geometry'] ?? []) delete geometry.item_display_transforms;
			return model;
		} finally {
			Format.display_mode = true;
		}
	};
	for (const event of ['pointerdown', 'pointermove', 'wheel', 'keydown']) addEventListener(event, busy, { capture: true, passive: true });
	__bbmcp.journal.onEntry(({ rev, actor, label }) => (busy(), tell('change', { rev, actor, label })));
	onPlaying((what) => tell('playing', what));
	Blockbench.on('render_frame', advance);
	// Whoever takes hold of a part wants it at its place. The AI's own steps do not stop a clip.
	Blockbench.on('init_edit', () => calls.size || stop());
	for (const event of ['select_project', 'close_project', 'select_mode']) Blockbench.on(event, stop);
	let last = '';
	const look = () => {
		const picked = selection();
		const key = JSON.stringify(picked);
		if (key !== last) tell('selection', picked);
		last = key;
	};
	// Also when nobody has touched anything: the key for playing, or a script.
	Blockbench.on('timeline_play', busy);
	Blockbench.on('update_selection', look);
	for (const event of ['select_project', 'close_project']) Blockbench.on(event, () => setTimeout(() => (look(), busy(), tell('project', api.facts())), 0));
	busy();
	// Keeps the browser from putting this page away altogether.
	void navigator.locks?.request(`desk-${Math.random()}`, () => new Promise(() => {}));
}

/** GeckoLib's plugin notices only at the next change of tabs that a model has become an item. Until then Blockbench would
 * save it without how it is held, and the engine would export it so. */
function held() {
	if (project() && Project.geckolib_model_type === 'ITEM') Format.display_mode = true;
}
async function answer({ id, act, args = [], call }) {
	let reply;
	try {
		held();
		const value = call
			? await new Promise((resolve) => (calls.set(id, resolve), __engine.postMessage({ call: { id, ...call } }))).finally(held)
			: await api[act](...args);
		reply = { id, value: value ?? null };
	} catch (error) {
		console.error('[desk]', act, error);
		reply = { id, error: String(error?.message ?? error) };
	}
	socket.send(JSON.stringify(reply));
}

function connect(key) {
	socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/frame?key=${key}`);
	socket.onmessage = ({ data }) => {
		const message = JSON.parse(data);
		if (message.start) __engine.postMessage({ start: { ...message.start, door: `${location.origin}/fs/${key}` } });
		else void answer(message);
	};
	socket.onopen = () => {
		tell('ready', { version: Blockbench.version });
		tell('project', api.facts());
	};
	// Closed by the program: another device has taken over, or the desk was put away. The page around us decides.
	socket.onclose = () => parent.postMessage({ desk: 'gone' }, '*');
}

const key = new Promise((resolve) => addEventListener('message', ({ data, source }) => source === parent && data?.key && resolve(data.key)));
parent.postMessage({ desk: 'hello' }, '*');
start().then(async () => connect(await key), (error) => parent.postMessage({ desk: 'failed', problem: error.message }, '*'));
