// Shows a plan inside Blockbench with Blockbench's own objects, panels and tools, one state after another.
import { corners, dressUp } from '../look.js';
import { read } from './model.js';
import { poseOf, shifted } from './plan.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * Two drawn pictures later everything that was changed is to be seen. The model is drawn once, when it is needed.
 * Where the page draws its film itself there is nothing to wait for, and a window that lies behind others gets no pictures.
 */
export const settled = (own) => (own ? Vue.nextTick().then(() => new Promise((resolve) => ((turn.port1.onmessage = resolve), turn.port2.postMessage(0)))) : new Promise((resolve) => requestAnimationFrame(() => {
	if (Project && Preview.selected?.canvas?.isConnected) Preview.selected.render();
	requestAnimationFrame(resolve);
})));
const turn = new MessageChannel();
const tidyName = (name) => String(name).replace(/\.\w+$/, '');
const TOOLS = { add: 'resize_tool', resize: 'resize_tool', copy: 'move_tool', move: 'move_tool', rotate: 'rotate_tool', done: 'move_tool' };
const GROUND = '#343b47';
/** How many times a movement is posed before the rest is filled in, besides the first. */
const POSES = 4;
/** One of the eight marker colours for all pieces of a kind. */
const kindColour = (name) => [...name.replace(/\d/g, '')].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 0) % 8;

export class Stage {
	/** @param {boolean} tall a picture for a phone: the view above, the panels below it */
	constructor(tall) {
		this.tall = tall;
		dressUp();
		const style = document.createElement('style');
		style.textContent = `.preview, #preview, .showing #center { background-color: ${GROUND} !important; }
			.fps_counter_display, #toast_notification_list, #web_download_button, #update_menu, #settings_profiles_header_menu, .showing .panel_container:has(#panel_timeline) { display: none !important; }
			* { transition: none !important; animation: none !important; caret-color: transparent !important; }
			${tall ? `#work_screen { grid-template-columns: 1fr 1fr !important; grid-template-rows: var(--toolbar-height) minmax(200px, 5000px) var(--low, 34vh) var(--status-bar-height) !important;
				grid-template-areas: "toolbar toolbar" "center center" "left_bar right_bar" "status_bar status_bar" !important; }
			.sidebar { overflow: hidden !important; min-height: 0 !important; } .sidebar, .sidebar .panel_container { width: 100% !important; } .resizer { display: none !important; } #menu_bar > li:nth-child(n + 7) { display: none; }` : ''}`;
		document.head.append(style);
		for (const name of ['painting_grid', 'preview_checkerboard', 'brush_cursor_3d', 'brush_cursor_2d']) settings[name]?.set(false);
		// Blockbench would draw all the time beside the encoder. settled() draws instead.
		settings.fps_limit.set(1);
		Blockbench.showQuickMessage = () => {};
	}

	// ---- before the film: what the finished model looks like and how far it reaches

	/** Opens the finished model by itself. */
	async open(content, name) {
		await this.close();
		this.data = JSON.parse(content);
		name ||= this.data.name || 'model';
		Codecs.project.load(structuredClone(this.data), { path: 'model.bbmodel', name, no_file: true });
		await wait(200);
		for (let i = 0; i < 100 && Texture.all.some((texture) => !texture.img?.complete || !texture.img.naturalWidth); i++) await wait(50);
		// As this Blockbench writes it itself: the end of the film is held against this.
		this.data = JSON.parse(Codecs.project.compile({ compressed: false, bitmaps: true }));
		this.data.name = name;
		this.model = read(this.data);
		this.paper = this.#paper();
		this.reach = {};
		this.model.flying = this.#flying();
		for (const clip of this.model.clips) this.reach[clip.name] = this.#reached(clip.name);
		return this.model;
	}
	async close() {
		while (typeof Project === 'object' && Project) (Project.saved = true), await Project.close(true);
	}
	/** Bones that are scaled to nothing at rest: sparks, trails, what shows only while it moves. */
	#flying() {
		const clip = this.model.clips.find((one) => one.loop === 'loop') ?? this.model.clips[0], out = new Set(), size = new THREE.Vector3();
		const made = clip && Blockbench.Animation.all.find((one) => one.name === clip.name);
		if (!made) return out;
		const { time } = Timeline, gone = new Map();
		for (let i = 0; i < 6; i++) {
			Timeline.time = (made.length * (i + 0.02)) / 6;
			Animator.showDefaultPose(true);
			Animator.stackAnimations([made], false, 0, { effects: false });
			Canvas.scene.updateMatrixWorld(true);
			for (const { mesh, uuid } of Group.all) if (mesh && Math.min(...mesh.getWorldScale(size).toArray().map(Math.abs)) < 0.02) gone.set(uuid, (gone.get(uuid) ?? 0) + 1);
		}
		Timeline.time = time;
		Animator.showDefaultPose();
		for (const bone of this.model.bones) if ((gone.get(bone.uuid) ?? 0) >= 4) out.add(bone.name);
		return out;
	}
	/** Corners of a model at some moments of a clip, thinned out: enough to know where to stand. */
	#reached(name) {
		const clip = Blockbench.Animation.all.find((one) => one.name === name), out = [];
		if (!clip) return out;
		const { time } = Timeline;
		for (let i = 0; i <= 12; i++) {
			Timeline.time = (clip.length * i) / 12;
			Animator.showDefaultPose(true);
			Animator.stackAnimations([clip], false, 0, { effects: false });
			// What is scaled to nothing is not there.
			const all = corners();
			for (let c = 0; c < all.length; c += 3) if (Number.isFinite(all[c].x)) out.push([all[c].x, all[c].y, all[c].z]);
		}
		Timeline.time = time;
		Animator.showDefaultPose();
		// Sparks that fly off far do not decide how small the model gets.
		const edge = clip.loop === 'loop' ? 0.04 : 0.01;
		const kept = [0, 1, 2].map((axis) => { const line = out.map((p) => p[axis]).sort((a, b) => a - b); return [line[Math.floor(line.length * edge)], line[Math.ceil(line.length * (1 - edge)) - 1]]; });
		const near = out.filter((p) => p.every((v, axis) => v >= kept[axis][0] && v <= kept[axis][1]));
		return near.length > 400 ? near.filter((_, i) => i % Math.ceil(near.length / 400) === 0) : near;
	}
	/** The sheets that are painted on, first picture only, and where each face lies. */
	#paper() {
		const { textures, resolution } = this.model;
		this.sheets = textures.filter(({ glow }) => !glow).map(({ i, texture }) => {
			const image = Texture.all[i], per = Format.per_texture_uv_size ? [image.uv_width, image.uv_height] : [resolution.width, resolution.height];
			const width = image.img.naturalWidth, whole = image.img.naturalHeight, count = Math.max(1, image.frameCount || 1), height = Math.round(whole / count);
			const canvas = Object.assign(document.createElement('canvas'), { width, height }), pen = canvas.getContext('2d', { willReadFrequently: true });
			pen.drawImage(image.img, 0, 0);
			return { i, texture, width, height, count, uv: per, data: pen.getImageData(0, 0, width, height).data, uuid: texture.uuid };
		});
		const by = new Map();
		this.sheets.forEach((sheet, n) => (by.set(sheet.i, n), by.set(sheet.uuid, n), by.set(sheet.texture.id, n)));
		const single = Format.single_texture && this.sheets.length ? 0 : undefined;
		const sheetOf = (face) => (face.texture === null || face.texture === undefined || face.enabled === false ? undefined : by.get(face.texture) ?? single);
		this.sheetOf = sheetOf;
		return {
			sheets: this.sheets,
			faces: (piece) => Object.entries(piece.element.faces ?? {}).flatMap(([side, face]) => {
				const sheet = sheetOf(face);
				if (sheet === undefined) return [];
				if (Array.isArray(face.uv)) return [{ sheet, uv: face.uv, side }];
				const all = Object.values(face.uv ?? {});
				return all.length ? [{ sheet, uv: [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))], side }] : [];
			}),
		};
	}

	// ---- the empty desk

	async begin(plan, painter) {
		await this.close();
		const { data } = this;
		Object.assign(this, { plan, cubes: new Map(), blocks: new Map(), groups: [], drawn: [], clip: null, clock: 0, mode: 'edit', shown: null, left: null });
		newProject(Formats[data.meta.model_format] ?? Formats.free);
		Object.assign(Project, { name: data.name || 'model', box_uv: !!data.meta.box_uv, texture_width: this.model.resolution.width, texture_height: this.model.resolution.height });
		if ('model_identifier' in Project) Project.model_identifier = data.model_identifier || data.name || 'model';
		Modes.options.edit.select();
		// The last run may have ended with everything folded away.
		this.unfold();
		this.pale = painter.pale(this.model.pieces);
		// Flat pieces with a drawn outline are built with that outline: on a sheet in Blockbench's own marker colours.
		this.spot = null;
		if (painter.cut(this.model.pieces)) {
			const colours = markerColors.map(({ pastel }) => [1, 3, 5].map((at) => parseInt(pastel.slice(at, at + 2), 16)));
			await this.#lay(painter.plain(this.model.pieces, ({ element }) => colours[kindColour(element.name)]));
			if (Format.single_texture) this.spot = this.#spot();
		}
		this.view = Preview.selected;
		if (this.view.isOrtho) this.view.setProjectionMode(false);
		if (Format.display_mode !== undefined) Project.view_mode = 'textured';
		this.uv = { x: 0.5, y: 0.5, z: 1 };
		this.want = { ...this.uv };
		this.bars();
		BarItems.move_tool.select();
		const first = plan.film.find((step) => step.look)?.look;
		if (first) this.stand(first);
		await wait(300);
	}
	/** More room for the view than Blockbench gives it, as people set it up who work on one large screen. */
	bars() {
		const [left, right] = this.tall ? [innerWidth / 2 - 1, innerWidth / 2 - 1] : [286, 268];
		for (const mode of [null, 'edit', 'paint', 'animate', 'display']) Object.assign(mode ? (Interface.data.modes[mode] ??= {}) : Interface.data, { left_bar_width: left, right_bar_width: right });
		resizeWindow();
	}
	/** How wide the view is for its height in each mode, for the plan. */
	async shapes() {
		const out = {}, measure = () => Math.max(0.3, this.view.width / Math.max(1, this.view.height));
		newProject(Formats[this.data.meta.model_format] ?? Formats.free);
		this.view = Preview.selected;
		this.bars();
		for (const mode of ['edit', 'paint', 'animate']) {
			if (Modes.options[mode] && Condition(Modes.options[mode].condition)) Modes.options[mode].select(), mode === 'animate' && this.low();
			await settled();
			out[mode] = measure();
		}
		this.fold();
		await settled();
		out.final = measure();
		this.unfold();
		await this.close();
		return out;
	}
	low() {
		if (!Panels.timeline) return;
		Panels.timeline.position_data.height = this.tall ? 230 : 196;
		Panels.timeline.update?.();
		resizeWindow();
	}
	fold() {
		if (Modes.animate) Panels.timeline?.fold(true);
		document.body.classList.add('showing');
		Interface.toggleSidebar('left', false);
		Interface.toggleSidebar('right', false);
		Interface.work_screen.style.setProperty('--low', '0px');
		resizeWindow();
	}
	unfold() {
		document.body.classList.remove('showing');
		if (Panels.timeline?.folded) Panels.timeline.fold(false);
		this.darkened = this.dark = undefined;
		Interface.toggleSidebar('left', true);
		Interface.toggleSidebar('right', true);
		Interface.work_screen.style.removeProperty('--low');
		resizeWindow();
	}

	// ---- the view and the sheet

	stand({ yaw, pitch, h, middle: at }) {
		const r = Math.PI / 180, a = yaw * r, b = pitch * r, { camPers, controls } = this.view, away = h / 2 / Math.tan((camPers.fov * r) / 2);
		controls.target.set(...at);
		camPers.position.set(at[0] + Math.sin(a) * Math.cos(b) * away, at[1] + Math.sin(b) * away, at[2] - Math.cos(a) * Math.cos(b) * away);
		controls.update?.();
		camPers.lookAt(...at);
	}
	/** The sheet beside it goes where the work is, in jumps when it is far. */
	async ease(share) {
		const { uv, want } = this, half = 0.5 / want.z;
		if (typeof UVEditor === 'undefined' || !UVEditor.vue || Modes.animate) return;
		const area = UVEditor.vue.$refs?.viewport;
		if (!area) return;
		const flat = UVEditor.inner_height / Math.max(1, UVEditor.inner_width);
		const far = Math.abs(want.z / uv.z - 1) > 0.02 || Math.abs(want.x - uv.x) > half * 0.62 || Math.abs(want.y - uv.y) * flat > half * 0.62;
		// Neighbours on the model lie anywhere on the sheet. Nobody turns to each at once, so a jump lasts a while.
		this.rested = (this.rested ?? 0) + 1;
		if (far) { if (this.rested > 26) (Object.assign(uv, want), (this.rested = 0)); }
		else (uv.x += (want.x - uv.x) * share), (uv.y += (want.y - uv.y) * share);
		if (Math.abs(UVEditor.zoom - uv.z) > 1e-3) (UVEditor.setZoom(uv.z), await Vue.nextTick());
		const [left, top] = UVEditor.vue.getFrameMargin?.() ?? [0, 0];
		area.scrollLeft = uv.x * UVEditor.inner_width + left - UVEditor.width / 2;
		area.scrollTop = uv.y * UVEditor.inner_height + top - UVEditor.height / 2;
	}
	/** So close that a pixel of the sheet is some pixels wide on the screen, whatever its size. */
	zoom(pixels) {
		const { width } = this.sheets[this.sheet ?? 0] ?? { width: 64 };
		return Math.max(1, Math.min(24, (width * pixels) / Math.max(100, UVEditor?.width ?? 280)));
	}
	aim(element) {
		let area = 0, best;
		for (const face of Object.values(element.faces ?? {})) {
			if (face.texture === null || !Array.isArray(face.uv)) continue;
			const size = Math.abs((face.uv[2] - face.uv[0]) * (face.uv[3] - face.uv[1]));
			if (size > area) (area = size), (best = face.uv);
		}
		if (best) this.want = { x: (best[0] + best[2]) / 2 / Project.texture_width, y: (best[1] + best[3]) / 2 / Project.texture_height, z: this.zoom(1.3) };
	}
	show(node) { this.shown = node; }
	async reveal() {
		if (!this.shown) return;
		const { uuid } = this.shown;
		this.shown = null;
		await Vue.nextTick();
		// Not scrollIntoView: in a crowded window it would push the whole page along.
		const row = document.getElementById(uuid), list = row?.closest('#cubes_list');
		if (list) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - 26) / 2;
	}
	none() {
		if (Outliner.selected.length || Group.multi_selected?.length) unselectAllElements();
		updateSelection();
	}
	tool(name) {
		const id = TOOLS[name] ?? name;
		if (Toolbox.selected?.id !== id) BarItems[id]?.select();
	}

	// ---- pieces

	folder(n) {
		const bone = this.model.bones[n];
		if (this.groups[n]) return this.groups[n];
		const parent = bone.parent ? this.folder(bone.parent.order) : 'root';
		const group = new Group({ ...bone.data, children: undefined, visibility: true, isOpen: true }, bone.uuid);
		group.addTo(parent).init();
		return (this.groups[n] = group);
	}
	into(n) {
		const line = new Set();
		for (let group = this.folder(n); group instanceof Group; group = group.parent) line.add(group);
		for (const group of this.groups) if (group) group.isOpen = line.has(group);
		this.here = this.groups[n];
		return this.here;
	}
	pose(cube, [from, to, origin, rotation]) {
		cube.from.splice(0, 3, ...from);
		cube.to.splice(0, 3, ...to);
		cube.origin.splice(0, 3, ...origin);
		cube.rotation.splice(0, 3, ...rotation);
		Canvas.updateView({ elements: [cube], element_aspects: { transform: true, geometry: true, uv: true, faces: true } });
	}
	add(i) {
		const old = this.cubes.get(i);
		if (old) return old;
		const element = this.data.elements[i], bone = this.model.pieces.find((piece) => piece.i === i)?.bone ?? this.model.others.find((one) => one.i === i)?.bone;
		const Type = OutlinerElement.types[element.type ?? 'cube'] ?? Cube, copy = structuredClone(element);
		for (const face of Object.values(copy.faces ?? {})) if (face.texture !== null && face.texture !== undefined) { const sheet = this.sheetOf(face); face.texture = this.drawn[sheet]?.uuid ?? false; }
		if (Type === Cube) copy.color = kindColour(element.name);
		const made = new Type(copy, element.uuid);
		made.visibility = !(bone && this.dark?.(bone));
		made.addTo(bone ? this.folder(bone.order) : 'root').init();
		this.cubes.set(i, made);
		return made;
	}
	goal(i, off, share) {
		return shifted(poseOf(this.data.elements[i]), off, share);
	}

	// ---- one method for each kind of step

	on_look() { this.run(); }
	on_wait() {}
	on_group({ bone }) { this.into(bone); this.none(); this.here.select(); this.show(this.here); }
	on_block({ name, poses }, { k }) {
		const [tool, ...pose] = poses[k];
		let cube = this.blocks.get(name);
		if (!cube) {
			cube = new Cube({ name, from: [0, 0, 0], to: [1, 1, 1], box_uv: false, autouv: 0, color: 0 });
			cube.addTo('root').init();
			// Where all faces share one sheet, a rough block takes the colour of one point on it.
			for (const face of Object.values(cube.faces)) this.spot ? Object.assign(face, { texture: this.drawn[0].uuid, uv: [...this.spot] }) : (face.texture = false);
			this.blocks.set(name, cube);
		}
		this.tool(tool);
		this.pose(cube, pose);
		if (!cube.selected || !k) (cube.select(), this.show(cube));
		updateSelection();
	}
	on_drop({ names }, { k, n }) {
		const some = names.map((name) => this.blocks.get(name)).filter(Boolean);
		if (!k) some.forEach((cube, i) => cube.select(i ? { shiftKey: false, ctrlKey: true, ctrlOrCmd: true } : undefined));
		if (k === n - 1) for (const name of names) (this.blocks.get(name)?.remove(false), this.blocks.delete(name));
		updateSelection();
	}
	on_piece({ i, poses }, { k }) {
		const cube = this.add(i), [tool, ...pose] = poses[k];
		if (tool !== 'done' || pose.length) (this.tool(poses.length > 5 ? tool : 'move'), this.pose(cube, pose));
		if (!cube.selected) (this.unfolded(cube), cube.select(), this.show(cube), this.aim(cube));
		updateSelection();
	}
	unfolded(cube) {
		if (cube.parent instanceof Group && !cube.parent.isOpen) { const n = this.groups.indexOf(cube.parent); if (n >= 0) this.into(n); }
	}
	on_pieces({ is, off }) {
		let last;
		is.forEach((i, at) => { last = this.add(i); if (off[at] && last.from) this.pose(last, this.goal(i, off[at], 1)); });
		this.tool('move');
		this.unfolded(last);
		last.select();
		this.show(last);
		updateSelection();
	}
	on_correct({ is, off, tool }, { k, n }) {
		if (!k) { is.forEach((i, at) => this.cubes.get(i)?.select(at ? { ctrlKey: true, ctrlOrCmd: true } : undefined)); this.tool(tool); this.show(this.cubes.get(is[0])); }
		const x = (k + 1) / n;
		is.forEach((i, at) => { const cube = this.cubes.get(i); if (cube?.from) this.pose(cube, this.goal(i, off[at], 1 - x * x * (3 - 2 * x))); });
		updateSelection();
	}
	on_see({ bones, on }) {
		const names = new Set(bones);
		this.darkened ??= new Set();
		for (const name of names) this.darkened[on ? 'delete' : 'add'](name);
		this.dark = (bone) => { for (let up = bone; up; up = up.parent) if (this.darkened.has(up.name)) return true; return false; };
		let shown;
		this.model.bones.forEach((bone, n) => {
			const group = this.groups[n];
			if (!group) return;
			group.visibility = !this.dark(bone);
			if (names.has(bone.name)) shown ??= group;
		});
		for (const piece of [...this.model.pieces, ...this.model.others]) { const made = this.cubes.get(piece.i); if (made) made.visibility = !(piece.bone && this.dark(piece.bone)); }
		if (shown) (this.none(), shown.select(), this.show(shown));
		Canvas.updateVisibility();
		updateSelection();
	}
	/** Bones without cubes, locators and the like: nothing of them is seen, but the model has them. */
	on_rest() {
		this.model.bones.forEach((_, n) => this.folder(n));
		for (const { i } of this.model.others) this.add(i);
	}

	// ---- painting

	image(source) {
		return new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = source; });
	}
	async on_paper({ }, { k, n }) {
		if (!k) {
			this.want = { x: 0.5, y: 0.5, z: 1 };
			this.none();
			await this.#lay(this.pale);
			for (const [i, made] of this.cubes) for (const [side, face] of Object.entries(made.faces ?? {})) {
				const sheet = this.sheetOf(this.data.elements[i].faces?.[side] ?? {});
				if (sheet !== undefined) face.texture = this.drawn[sheet].uuid;
			}
			Canvas.updateAllFaces();
			this.drawn[0]?.select();
			updateSelection();
		}
		if (k === Math.floor(n / 2)) {
			Modes.options.paint.select();
			this.drawn[0]?.select();
			BarItems.brush_tool.select();
		}
	}
	/** Puts a picture on every sheet, and makes the sheets the first time. */
	async #lay(pictures) {
		const canvas = document.createElement('canvas');
		for (const [s, sheet] of this.sheets.entries()) {
			Object.assign(canvas, { width: sheet.width, height: sheet.height });
			canvas.getContext('2d').putImageData(new ImageData(pictures[s], sheet.width, sheet.height), 0, 0);
			const old = this.drawn[s], texture = old ?? new Texture({ ...sheet.texture, source: undefined, frame_time: 1, uv_width: sheet.uv[0], uv_height: sheet.uv[1] }, sheet.uuid);
			texture.fromDataURL(canvas.toDataURL());
			if (!old) texture.add(false);
			await this.#loaded(texture);
			this.drawn[s] = texture;
		}
	}
	/** One point in the middle of a face of the first sheet, where the colour is the same all round. */
	#spot() {
		for (const piece of this.model.pieces) for (const { sheet, uv } of this.paper.faces(piece)) {
			if (sheet) continue;
			const { width, height, uv: [across, down], data } = this.sheets[0], x = (uv[0] + uv[2]) / 2, y = (uv[1] + uv[3]) / 2, at = 4 * (Math.floor((y * height) / down) * width + Math.floor((x * width) / across));
			if (Math.min(Math.abs(uv[2] - uv[0]) * width / across, Math.abs(uv[3] - uv[1]) * height / down) > 4 && data[at + 3] > 200) return [x, y, x + 0.01, y + 0.01];
		}
		return null;
	}
	async #loaded(texture) {
		for (let i = 0; i < 200 && !(texture.img?.complete && texture.img.naturalWidth && texture.canvas?.width === texture.img.naturalWidth); i++) await wait(10);
		await wait(30);
	}
	on_paint({ sheet, tool, run, cuts, bone }, { k }, { ink }) {
		if (!k && Number.isInteger(bone)) this.show(this.into(bone));
		if (Outliner.selected.length) this.none();
		this.tool(tool);
		const texture = this.drawn[sheet], { width, height } = this.sheets[sheet], { index, rgba } = ink[run], a = cuts[k], b = cuts[k + 1];
		if (this.sheet !== sheet) ((this.sheet = sheet), texture.select());
		if (b <= a) return;
		let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
		for (let i = a; i < b; i++) { const x = index[i] % width, y = (index[i] / width) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
		const wide = x1 - x0 + 1, image = texture.ctx.getImageData(x0, y0, wide, y1 - y0 + 1), { data } = image;
		for (let i = a; i < b; i++) { const o = 4 * ((((index[i] / width) | 0) - y0) * wide + (index[i] % width) - x0); for (let c = 0; c < 4; c++) data[o + c] = rgba[4 * i + c]; }
		texture.ctx.putImageData(image, x0, y0);
		this.fresh(texture);
		const last = index[b - 1], { want } = this;
		this.want = { x: want.x + ((last % width) / width - want.x) * 0.35, y: want.y + (((last / width) | 0) / height - want.y) * 0.35, z: this.zoom(2) };
		if (k % 14 === 0) {
			let j = b - 1;
			while (j > a && (rgba[4 * j + 3] < 128 || Math.max(rgba[4 * j], rgba[4 * j + 1], rgba[4 * j + 2]) < 40)) j--;
			if (rgba[4 * j + 3] > 127) ColorPanel.set(`#${[0, 1, 2].map((c) => rgba[4 * j + c].toString(16).padStart(2, '0')).join('')}`);
		}
	}
	fresh(texture) {
		const map = texture.getMaterial?.()?.map ?? texture.getOwnMaterial?.()?.map;
		if (map) map.needsUpdate = true;
		UVEditor.updateOverlayCanvas?.();
		UVEditor.vue?.updateTextureCanvas?.();
	}
	/** The sheets as they are in the finished model: all pictures of an animated one, its glow, what no face shows. */
	async on_dry() {
		for (const [s, sheet] of this.sheets.entries()) {
			const texture = this.drawn[s];
			texture.fromDataURL(sheet.texture.source);
			await this.#loaded(texture);
			Object.assign(texture, { frame_time: sheet.texture.frame_time ?? 1, uv_width: sheet.texture.uv_width ?? sheet.uv[0], uv_height: sheet.texture.uv_height ?? sheet.uv[1], currentFrame: 0 });
		}
		for (const { texture, glow } of this.model.textures) {
			if (!glow) continue;
			const mask = new Texture({ ...texture, source: undefined }, texture.uuid);
			mask.fromDataURL(texture.source);
			mask.add(false);
			await this.#loaded(mask);
		}
		for (const [i, made] of this.cubes) if (this.data.elements[i].color !== undefined && made instanceof Cube) made.color = this.data.elements[i].color;
		Canvas.updateAllFaces();
		this.drawn[0]?.select();
		this.frame(0);
	}
	frame(seconds) {
		const moving = Texture.all.filter((texture) => texture.frameCount > 1);
		for (const texture of moving) texture.currentFrame = Math.floor((seconds * 20) / Math.max(1, texture.frame_time)) % texture.frameCount;
		if (moving.length) TextureAnimator.update(moving);
	}

	// ---- movement

	enter() {
		if (Modes.animate) return;
		Modes.options.animate.select();
		this.bars();
		this.low();
	}
	on_keys({ clip: name, part }, { k, n }) {
		if (!k && part === 'between') (this.clip = null, this.left.made.select(), (this.left.todo = this.left.fine), (this.left.at = 0));
		else if (!k) {
			this.enter();
			const clip = this.model.clips.find((one) => one.name === name).data;
			const made = new Blockbench.Animation({ ...clip, animators: undefined, snapping: Math.max(clip.snapping ?? 24, 60), path: '' }, clip.uuid).add(false);
			this.left = { clip, made, at: 0, todo: [], fine: [] };
			made.select();
			this.wide(clip.length);
			for (const [id, animator] of Object.entries(clip.animators ?? {})) for (const keys of Map.groupBy([...(animator.keyframes ?? [])].sort((a, b) => a.time - b.time), (key) => key.channel).values()) {
				const pose = new Map();
				for (let i = 0; i <= POSES; i++) { const time = (clip.length * i) / POSES, key = keys.reduce((best, one) => (Math.abs(one.time - time) < Math.abs(best.time - time) ? one : best)); if (!pose.has(key)) pose.set(key, i); }
				for (const key of keys) this.left[pose.has(key) ? 'todo' : 'fine'].push([id, key, pose.get(key)]);
			}
			// One pose after the other, each through all bones.
			this.left.todo.sort((a, b) => a[2] - b[2]);
		}
		const { made, todo } = this.left, until = Math.round((todo.length * (k + 1)) / n);
		let last;
		for (; this.left.at < until; this.left.at++) {
			const [id, key] = todo[this.left.at], group = Group.all.find((one) => one.uuid === id) ?? Outliner.elements.find((one) => one.uuid === id);
			if (!group) continue;
			const animator = made.getBoneAnimator(group);
			if (!animator) continue;
			if (last !== group) (animator.addToTimeline?.(), (last = group));
			animator.addKeyframe({ ...key }, key.uuid);
			this.key = [group, key.time];
		}
		if (this.key) {
			const [group, time] = this.key;
			// A bone that holds the whole model would light all of it up.
			if (group.children?.some((one) => one instanceof Group) || !(group instanceof Group)) this.none();
			else if (!group.selected) (group.select(), this.show(group));
			Timeline.setTime(time);
		}
		if (k === n - 1 && part === 'between') made.snapping = this.left.clip.snapping ?? 24;
		Animator.preview();
		Timeline.update?.();
	}
	wide(length) {
		const { vue } = Timeline;
		if (!vue) return;
		vue.size = Math.max(20, (Panels.timeline.node.clientWidth - vue.head_width - 26) / length);
		vue.scroll_left = 0;
		const body = document.getElementById('timeline_body');
		if (body) body.scrollLeft = 0;
	}
	on_play({ clip: name, start, speed = 1 }, { k }) {
		const clip = Blockbench.Animation.all.find((one) => one.name === name);
		this.enter();
		if (!clip.selected) (clip.select(), this.wide(clip.length));
		if (!k) (this.none(), (this.clip = clip), (this.base = start ?? this.clock));
		this.clock = this.base + (k / 60) * speed;
		this.at(this.clock);
	}
	/** What plays goes on while the view changes. */
	run() {
		if (!this.clip || !Modes.animate) return;
		this.clock += 1 / 60;
		if (this.clip.loop === 'loop') this.at(this.clock);
	}
	at(seconds) {
		const { clip } = this, time = clip.loop === 'loop' ? seconds % clip.length : Math.min(seconds, clip.length);
		Timeline.setTime(time);
		Animator.preview();
		this.frame(seconds);
	}
	on_turn(_, { k }) { this.frame(k / 60); }
	on_final() {
		this.fold();
		this.none();
	}

	async step(step, state) {
		if (step.op === 'keys' || step.op === 'play') this.enter();
		if (state.cam) this.stand(state.cam);
		await this[`on_${step.op === 'open' ? 'group' : step.op}`](step, state, this.plan);
		await this.ease(step.op === 'paint' ? 0.12 : 0.1);
		await this.reveal();
	}
	/** Straight to where the model stands after a step. */
	async skip(step) {
		const cam = step.st.findLast((state) => state.cam)?.cam;
		if (cam) this.stand(cam);
		const last = step.st.at(-1), n = last.n;
		if (step.op === 'look') { this.clock += step.live ? step.st.length / 60 : 0; if (this.clip && step.live) this.run(); }
		else if (step.op === 'block' || step.op === 'piece') this[`on_${step.op}`](step, last);
		else if (step.op === 'drop' || step.op === 'correct') { await this[`on_${step.op}`](step, { k: 0, n }); await this[`on_${step.op}`](step, last); }
		else if (step.op === 'paint') this.on_paint({ ...step, cuts: [0, step.cuts.at(-1)] }, { k: 0 }, this.plan);
		else if (step.op === 'paper') for (let k = 0; k < n; k++) await this.on_paper(step, { k, n });
		else if (step.op === 'keys') this.on_keys(step, { k: 0, n: 1 });
		else if (step.op === 'play') { this.on_play(step, { k: 0, n }); this.on_play(step, last); }
		else await this.step(step, last);
		this.rested = 99;
		await this.ease(0.6);
	}

	/** Is what stands there at the end the finished model? Names what differs. */
	differs() {
		const now = JSON.parse(Codecs.project.compile({ compressed: false, bitmaps: true })), before = this.data, found = [];
		const flat = (data) => {
			const home = new Map(), walk = (nodes, parent) => { for (const node of nodes ?? []) typeof node === 'string' ? home.set(node, parent) : (home.set(node.uuid, parent), walk(node.children, node.uuid)); };
			walk(data.outliner, null);
			return home;
		};
		const [homes, old] = [flat(now), flat(before)], same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
		const near = (a, b) => (a ?? [0, 0, 0]).every((v, i) => Math.abs(v - (b ?? [0, 0, 0])[i]) < 1e-3);
		const by = new Map(now.elements.map((element) => [element.uuid, element]));
		if (now.elements.length !== before.elements.length) found.push(`${now.elements.length} pieces instead of ${before.elements.length}`);
		for (const element of before.elements) {
			const twin = by.get(element.uuid);
			if (!twin) { found.push(`${element.name} is missing`); continue; }
			for (const key of ['from', 'to', 'origin', 'rotation']) if (element[key] && !near(element[key], twin[key])) found.push(`${element.name}: ${key}`);
			if ((element.inflate ?? 0) !== (twin.inflate ?? 0)) found.push(`${element.name}: inflate`);
			for (const [side, face] of Object.entries(element.faces ?? {})) if (!same(face.uv, twin.faces[side]?.uv) || (face.texture ?? null) !== (twin.faces[side]?.texture ?? null)) found.push(`${element.name}: ${side}`);
			if (homes.get(element.uuid) !== old.get(element.uuid)) found.push(`${element.name}: folder`);
		}
		for (const bone of before.groups ?? []) { const twin = (now.groups ?? []).find((one) => one.uuid === bone.uuid); if (!twin || !near(bone.origin, twin.origin) || !near(bone.rotation, twin.rotation) || homes.get(bone.uuid) !== old.get(bone.uuid)) found.push(`folder ${bone.name}`); }
		for (const texture of before.textures) { const twin = now.textures.find((one) => one.uuid === texture.uuid); if (!twin || twin.width !== texture.width || twin.height !== texture.height) found.push(`texture ${texture.name}`); }
		if (this.plan.film.some((step) => step.op === 'keys')) for (const clip of before.animations ?? []) {
			const twin = (now.animations ?? []).find((one) => one.uuid === clip.uuid), count = (one) => Object.values(one?.animators ?? {}).reduce((sum, animator) => sum + (animator.keyframes?.length ?? 0), 0);
			if (twin && count(twin) !== count(clip)) found.push(`movement ${clip.name}`);
		}
		return found;
	}
}
export { tidyName, GROUND };
