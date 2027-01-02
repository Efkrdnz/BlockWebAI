// The animation studio: movements are drawn onto the model. A line becomes a movement at once, here in the window, without asking an AI.
import * as THREE from 'three';
import { ask, h, quietly, show, sure, toast } from './dom.js';
import { t } from './lang.js';
import { current } from './card.js';
import { chainOf, copyPose, place, restPose, twin } from './studio/body.js';
import { poseAt } from './studio/compose.js';
import { animationOf } from './studio/keys.js';
import { joints, sight } from './studio/likeness.js';
import { reachFor } from './studio/reach.js';
import { ready } from './studio/ready.js';
import { clipsOf, empty, fresh, HEADINGS, inWords, pack, printOf, unpack, work } from './studio/sketch.js';
import { clean, KINDS } from './studio/stroke.js';
import { figure, isOld, load } from './studio/view.js';

const PENS = ['soft', 'hit', 'swing', 'shake', 'pace'], FIX = '#86dbad', PAPER = '#f3f4f1';
const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), V = (a) => new THREE.Vector3(...a), pressed = (on) => ({ 'aria-pressed': String(!!on) }), two = (x) => +x.toFixed(2);
const SIDES = { left: '#2f8fd0', right: '#e0483c', middle: '#14171b' };
const WORDS = ['left', 'right', 'front', 'back', 'upper', 'lower', 'head', 'neck', 'jaw', 'chest', 'body', 'hips', 'arm', 'forearm', 'hand', 'leg', 'thigh', 'shin', 'foot', 'paw', 'tail', 'ear', 'wing', 'horn', 'cloak', 'hammer', 'sword', 'axe', 'staff', 'shield', 'root', 'pauldron'];
/** A bone by the words its name is made of, as far as they are known here. */
export const partName = (name) => name.split(/[_\s]+/).filter(Boolean).map((word) => (WORDS.includes(word.toLowerCase()) ? String(t(`bone.${word.toLowerCase()}`)) : word)).join(' ');
/** Only what goes there and back fills a whole loop. Everything else happens once in it. */
const whole = (c, s) => c.loop && s.kind === 'swing';
const svg = (tag, props, ...children) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) node.setAttribute(k, v); node.append(...children); return node; };
const drawn = async (file) => { const url = URL.createObjectURL(file), image = new Image(); image.src = url; try { await image.decode(); return image; } catch { throw new Error(t('start.badFile', { name: file.name })); } finally { URL.revokeObjectURL(url); } };
const sheet = (wide, tall) => { const canvas = h('canvas', { width: wide, height: tall }); return [canvas, canvas.getContext('2d')]; };

export class MotionPage {
	/** @param {string} id @param {{ home(): void, open(id: string): void }} app */
	constructor(id, app) {
		Object.assign(this, { id, app, kind: 'move', clips: [], at: null, time: 0, playing: true, speed: 1, pen: 'hit', chosen: null, made: {}, past: [], count: 100, yaw: 52, tilt: 9, wantYaw: null, touched: false, busy: null, ears: new AbortController() });
		const on = { signal: this.ears.signal };
		this.title = h('h1');
		this.tabs = h('.clips', { role: 'group', 'aria-label': t('move.title') });
		this.keepIt = h('.keep');
		this.gl = h('canvas');
		this.ink = h('canvas');
		this.hint = h('.hint', { hidden: true });
		this.tag = h('.tag', { hidden: true });
		this.stage = h('.stage', this.gl, this.ink, this.hint, this.tag, h('.seg.views', h('button', { onclick: () => this.#turn(28) }, t('move.front')), h('button', { onclick: () => this.#turn(90) }, t('move.side'))));
		this.pens = h('.pens', { role: 'group', 'aria-label': t('move.pens') });
		this.go = h('.go');
		this.rows = h('.rows');
		this.side = h('aside.side');
		this.files = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: () => { const [file] = this.files.files; this.files.value = ''; if (file) quietly(this.#picture(file)); } });
		this.node = h('.studio', h('.head', h('button.bare', { onclick: () => app.open(id) }, t('move.back')), this.title, this.tabs, this.keepIt), this.stage, this.pens, h('.time', this.go, this.rows), this.side, this.files);
		this.node.page = this;
		this.scene = new THREE.Scene();
		this.camera = new THREE.PerspectiveCamera(22, 1, 1, 9000);
		this.renderer = new THREE.WebGLRenderer({ canvas: this.gl, antialias: true, alpha: true, preserveDrawingBuffer: false });
		this.ray = new THREE.Raycaster();
		this.size = new ResizeObserver(() => this.#fit());
		this.size.observe(this.stage);
		this.#drawing();
		this.node.addEventListener('pointerdown', (e) => this.#grab(e));
		addEventListener('pointermove', (e) => this.#drag(e), on);
		addEventListener('pointerup', () => { if (this.grabbed) { this.grabbed = null; this.draw(); } }, on);
		addEventListener('keydown', (e) => this.#key(e), on);
		// A name, a length or a correction of a second ago is not lost when the window closes.
		addEventListener('pagehide', () => this.#note(true), on);
		const tick = (ms) => { this.frame = requestAnimationFrame(tick); this.#tick(ms); };
		this.frame = requestAnimationFrame(tick);
	}
	dispose() {
		cancelAnimationFrame(this.frame);
		this.#note(true);
		this.ears.abort();
		this.size.disconnect();
		this.puppet?.dispose();
		this.renderer.dispose();
		this.renderer.forceContextLoss();
		this.node.remove();
	}

	// ---- the model and what is known of it

	render(job) {
		this.job = job;
		const version = current(job);
		this.title.textContent = job.name;
		if (!version) return this.app.open(this.id);
		if (!this.version) quietly(this.#open(version));
		// The model itself has been changed meanwhile, here or elsewhere: what is drawn stays and is worked out for the new one.
		else if (version.n !== this.version.n && !this.busy && job.state === 'done') quietly(this.#open(version));
		else this.draw();
	}
	async #open(version) {
		this.version = version;
		let model, notes;
		try {
			const answer = await fetch(version.url);
			if (!answer.ok) throw new Error(version.url);
			[model, notes] = [await answer.json(), await ask('studio', this.id)];
			const loaded = await load(model);
			if (this.ears.signal.aborted || this.version !== version) return;
			this.puppet?.dispose();
			this.scene.clear();
			Object.assign(this, { model, body: loaded.body, puppet: figure(loaded) });
		} catch (error) {
			console.error(error);
			return toast(t('job.noLoad'), true);
		}
		const { body } = this;
		this.scene.add(this.puppet.group);
		this.sketches = notes?.sketches ?? {};
		const frames = place(body, restPose(body)), corner = new THREE.Vector3(), box = new THREE.Box3();
		for (const b of body.bones) if (b.box) for (let c = 0; c < 8; c++) box.expandByPoint(corner.set(...[0, 1, 2].map((d) => b.box[(c >> d) & 1][d] - b.origin[d])).applyMatrix4(frames[b.i].m));
		box.getCenter((this.middle = new THREE.Vector3()));
		this.span = Math.max(box.max.y - box.min.y, (box.max.x - box.min.x) * 0.8, (box.max.z - box.min.z) * 0.8, 4);
		const ground = new THREE.Mesh(new THREE.CircleGeometry(this.span * 0.85, 48), new THREE.MeshBasicMaterial({ color: '#1d2229', transparent: true, opacity: 0.55 }));
		ground.rotation.x = -Math.PI / 2;
		ground.position.y = Math.min(0, box.min.y) - 0.15;
		this.scene.add(ground);
		this.dots = joints(body);
		const clips = clipsOf(body, model, this.sketches);
		// What had not been put into the model when the page was left.
		const open = (this.clips.length ? this.clips.filter((c) => c.changed).map((c) => pack(body, c)) : notes?.open ?? []).map((kept) => unpack(body, kept));
		for (const one of open) {
			const at = clips.findIndex((c) => c.name === one.name || (one.heading && c.heading === one.heading));
			const clip = { ...fresh(at < 0 ? `own${++this.count}` : clips[at].id), ...one, was: clips[at]?.was, changed: true };
			if (at < 0) clips.push(clip); else clips[at] = clip;
		}
		this.gone ??= [];
		Object.assign(this, { clips, made: {}, past: [], chosen: null });
		// A number that is given out once more would choose two things at a time.
		this.count = Math.max(this.count, ...clips.flatMap((c) => [...c.strokes, ...c.poses, ...c.fixes].map(({ id }) => Number(id) || 0)));
		if (!this.clip()) this.at = (clips.find((c) => !empty(c)) ?? clips[0]).id;
		this.#fit();
		this.draw();
	}
	/** What is drawn is written down a moment after it stands still, and at once when the page is left. */
	#note(now = false) {
		clearTimeout(this.later);
		if (!this.body || !this.stirred) return;
		const write = () => { this.stirred = false; quietly(ask('studioNotes', this.id, { v: 1, sketches: this.sketches, open: this.clips.filter((c) => c.changed).map((c) => pack(this.body, c)) })); };
		if (now) write(); else this.later = setTimeout(write, 900);
	}
	clip = () => this.clips.find((c) => c.id === this.at);
	#now() {
		const clip = this.clip();
		return (this.made[clip.id] ??= work(this.body, clip, this.model));
	}
	/** For going back. The movements of the model file are large and never change, so they are not copied. */
	#keep() {
		this.past.push({ text: JSON.stringify(this.clips, (key, value) => (key === 'was' || key === 'animation' ? undefined : value)), files: new Map(this.clips.map(({ id, was, animation }) => [id, { was, animation }])), gone: [...this.gone] });
		if (this.past.length > 50) this.past.shift();
	}
	#change(what, { silent = false, replay = false } = {}) {
		if (!silent) this.#keep();
		const clip = this.clip();
		what(clip);
		// A change made while the AI thinks about it would not fit its answer.
		clip.changed = true;
		delete this.made[clip.id];
		this.stirred = true;
		this.#note();
		if (replay) Object.assign(this, { time: 0, playing: true });
		this.draw();
	}
	part = (i) => partName(this.body.bones[i].name);
	#picked() {
		const c = this.clip();
		return this.chosen && c ? { stroke: c.strokes, pose: c.poses, fix: c.fixes }[this.chosen.type].find((x) => x.id === this.chosen.id) : null;
	}
	nameOf = (c) => (c.heading ? t(`heading.${c.heading}`) : partName(c.name.split('.').at(-1)));

	// ---- the view

	#fit() {
		const box = this.stage.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
		if (!box.width || !box.height) return;
		[this.W, this.H] = [box.width, box.height];
		this.renderer.setPixelRatio(dpr);
		this.renderer.setSize(this.W, this.H, false);
		Object.assign(this.ink, { width: this.W * dpr, height: this.H * dpr });
		this.camera.aspect = this.W / this.H;
		this.camera.updateProjectionMatrix();
	}
	#turn(yaw) { Object.assign(this, { wantYaw: yaw, tilt: 8 }); }
	/** Room around the body for a raised arm and for where a line wants to go. */
	#aim(camera = this.camera, yaw = this.yaw, room = 0.74) {
		const a = (yaw * Math.PI) / 180, b = (this.tilt * Math.PI) / 180, far = ((this.span * room) / Math.tan((11 * Math.PI) / 180)) * Math.max(1, 1.1 / camera.aspect);
		camera.position.set(Math.sin(a) * Math.cos(b), Math.sin(b), -Math.cos(a) * Math.cos(b)).multiplyScalar(far).add(this.middle);
		camera.lookAt(this.middle);
		camera.updateMatrixWorld();
	}
	#shoot([x, y]) {
		this.ray.setFromCamera(new THREE.Vector2((x / this.W) * 2 - 1, 1 - (y / this.H) * 2), this.camera);
		return this.ray;
	}
	flat(v) {
		const p = v.clone().project(this.camera);
		return [((p.x + 1) / 2) * this.W, ((1 - p.y) / 2) * this.H];
	}
	/** A felt pen's line, with an arrowhead at its end. */
	#marker(g, points, colour, { alpha = 1, wide = 9, dash } = {}) {
		if (points.length < 2) return;
		const path = () => { g.beginPath(); points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); };
		g.save();
		g.globalAlpha = alpha;
		g.lineJoin = g.lineCap = 'round';
		if (dash) {
			g.setLineDash([2, 9]);
			Object.assign(g, { lineWidth: 3.5, strokeStyle: colour });
			path();
			g.stroke();
			return g.restore();
		}
		const [x, y] = points.at(-1), back = points[Math.max(0, points.findLastIndex(([a, b]) => Math.hypot(a - x, b - y) > 20))], angle = Math.atan2(y - back[1], x - back[0]), head = 22;
		for (const [extra, style] of [[4, '#14171bcc'], [0, colour]]) {
			Object.assign(g, { strokeStyle: style, fillStyle: style, lineWidth: wide + extra });
			path();
			g.stroke();
			g.beginPath();
			g.moveTo(x + Math.cos(angle) * (head * 0.75 + extra), y + Math.sin(angle) * (head * 0.75 + extra));
			for (const s of [1, -1]) g.lineTo(x - Math.cos(angle - s * 0.9) * (head * 0.72 + extra), y - Math.sin(angle - s * 0.9) * (head * 0.72 + extra));
			g.closePath();
			g.fill();
		}
		g.restore();
	}
	#paint() {
		const g = this.ink.getContext('2d'), dpr = this.ink.width / this.W, { chosen, line, held } = this;
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, this.W, this.H);
		const c = this.clip();
		c.strokes.forEach((s, i) => {
			const on = chosen?.id === s.id, points = s.way.filter((_, k) => k % 2 === 0).map((p) => this.flat(V(p))), report = this.made[c.id]?.report.find((r) => r.stroke.id === s.id);
			this.#marker(g, points, KINDS[s.kind].colour, { alpha: line ? 0.25 : on ? 1 : this.playing ? 0.55 : 0.85, wide: on ? 10 : 8 });
			if (report && report.short > this.body.size * 0.05) this.#marker(g, report.real.filter((_, k) => k % 2 === 0).map((p) => this.flat(p)), '#ffffff', { dash: true });
			const [x, y] = points[0];
			for (const [r, colour] of [[12, '#14171b'], [10, KINDS[s.kind].colour]]) { g.fillStyle = colour; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
			Object.assign(g, { fillStyle: '#14171b', font: "700 13px 'Archivo Variable', sans-serif", textAlign: 'center', textBaseline: 'middle' });
			g.fillText(i + 1, x, y + 0.5);
		});
		if (line) this.#marker(g, line.points, KINDS[this.pen].colour);
		if (!held) return;
		const [x, y] = this.flat(held.to), from = this.flat(held.from);
		Object.assign(g, { strokeStyle: FIX, lineWidth: 3 });
		g.beginPath(); g.arc(x, y, 13, 0, 7); g.stroke();
		g.setLineDash([3, 6]);
		g.beginPath(); g.moveTo(...from); g.lineTo(x, y); g.stroke();
		g.setLineDash([]);
	}
	#tick(ms) {
		const step = Math.min(0.05, (ms - (this.before ?? ms)) / 1000) * this.speed;
		this.before = ms;
		if (!this.body || !this.W || document.hidden) return;
		const c = this.clip(), made = this.#now();
		if (this.playing && !this.line && !this.held && !empty(c)) {
			this.time += step;
			// What happens once stands still for a moment before it happens again.
			if (this.time >= c.seconds) { if (c.loop) this.time %= c.seconds; else if ((this.rest = (this.rest ?? 0) + step) > 0.5) Object.assign(this, { time: 0, rest: 0 }); else this.time = c.seconds; } else this.rest = 0;
		}
		if (this.wantYaw !== null) { this.yaw += (this.wantYaw - this.yaw) * 0.2; if (Math.abs(this.wantYaw - this.yaw) < 0.3) Object.assign(this, { yaw: this.wantYaw, wantYaw: null }); }
		this.#aim();
		this.puppet.show(this.held?.pose ?? poseAt(made, this.time));
		const lit = (this.line?.chain ?? this.held?.chain ?? this.over ?? (this.chosen?.bone !== undefined ? [this.chosen.bone] : [])).join();
		if (lit !== this.lit) this.puppet.light((this.lit = lit) ? lit.split(',').map(Number) : []);
		this.renderer.render(this.scene, this.camera);
		this.#paint();
		this.#clock();
	}
	#clock() {
		const c = this.clip();
		this.clock && (this.clock.textContent = t('move.seconds', { a: this.time.toFixed(2), b: c.seconds.toFixed(2) }));
		this.needle && (this.needle.style.left = `calc((100% - var(--label)) * ${clamp(this.time / c.seconds, 0, 1)})`);
	}

	// ---- drawing on the model

	#drawing() {
		const { stage } = this, spot = (e) => { const b = stage.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
		const reachOf = (kind, bone) => (kind === 'hit' && ['arm', 'held'].includes(this.body.bones[bone].role) ? 'body' : 'limb');
		const onPlane = (p, plane) => this.#shoot(p).ray.intersectPlane(plane, new THREE.Vector3());
		stage.addEventListener('pointerdown', (e) => {
			if (!this.body || e.target.closest('button') || e.button) return;
			try { stage.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
			const p = spot(e);
			this.#aim();
			const hit = this.puppet.pick(this.#shoot(p));
			if (!hit) return void (this.turning = { p, yaw: this.yaw, tilt: this.tilt, moved: false });
			const { bone } = hit.object.userData, grip = hit.point.clone().applyMatrix4(this.puppet.frames[bone].m.clone().invert()), along = this.ray.ray.direction.clone(), plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), hit.point);
			this.touched = true;
			this.hint.hidden = true;
			if (this.pen === 'fix') {
				this.playing = false;
				const pose = copyPose(poseAt(this.#now(), this.time));
				this.held = { bone, grip, along, plane, from: hit.point.clone(), to: hit.point.clone(), base: pose, pose, chain: chainOf(this.body, bone, 'limb') };
			} else this.line = { bone, grip, along, plane, points: [p], ways: [hit.point.clone()], times: [e.timeStamp], t: this.time, chain: chainOf(this.body, bone, 'limb') };
			this.over = null;
			this.tag.hidden = true;
		});
		stage.addEventListener('pointermove', (e) => {
			if (!this.body) return;
			const p = spot(e), { line, held, turning } = this;
			if (line) {
				const [x, y] = line.points.at(-1);
				if (Math.hypot(p[0] - x, p[1] - y) < 2.5) return;
				const w = onPlane(p, line.plane);
				if (w) line.points.push(p), line.ways.push(w), line.times.push(e.timeStamp);
			} else if (held) {
				const w = onPlane(p, held.plane);
				if (!w) return;
				held.to = w;
				held.pose = reachFor(this.body, copyPose(held.base), held.chain, [{ bone: held.bone, grip: held.grip, to: w, along: held.along }], held.base, { steps: 30, ease: 0.008 });
			} else if (turning) {
				const dx = p[0] - turning.p[0], dy = p[1] - turning.p[1];
				if (Math.hypot(dx, dy) > 4) turning.moved = true;
				if (turning.moved) Object.assign(this, { wantYaw: null, yaw: turning.yaw + dx * 0.45, tilt: clamp(turning.tilt + dy * 0.3, -12, 70) });
			} else if (e.pointerType !== 'touch') {
				const hit = this.puppet.pick(this.#shoot(p));
				this.over = hit ? [hit.object.userData.bone] : null;
				if (hit) { this.tag.textContent = this.part(hit.object.userData.bone); Object.assign(this.tag.style, { left: `${Math.min(p[0], this.W - 130)}px`, top: `${p[1]}px` }); }
				this.tag.hidden = !hit;
				stage.classList.toggle('on-part', !!hit);
			}
		});
		stage.addEventListener('pointerleave', () => { this.over = null; this.tag.hidden = true; });
		stage.addEventListener('pointercancel', () => { this.line = this.held = this.turning = null; });
		stage.addEventListener('pointerup', () => {
			const { turning, held, line } = this;
			this.turning = this.held = this.line = null;
			if (turning) { if (!turning.moved && this.chosen) { this.chosen = null; this.draw(); } return; }
			const id = ++this.count;
			if (held) {
				if (held.to.distanceTo(held.from) < this.body.size * 0.01) return;
				return this.#change((c) => {
					c.fixes.push({ id, bone: held.bone, grip: held.grip.toArray(), to: held.to.toArray(), along: held.along.toArray(), t: two(this.time), spread: two(Math.min(0.3, c.seconds / 3)) });
					this.chosen = { type: 'fix', id, bone: held.bone };
				});
			}
			if (!line) return;
			const c = this.clip(), long = line.points.reduce((s, p, i) => s + (i ? Math.hypot(p[0] - line.points[i - 1][0], p[1] - line.points[i - 1][1]) : 0), 0);
			// A tap, not a line: it chooses the arrow of this part.
			if (long < 14) { const on = c.strokes.find((s) => s.bone === line.bone); this.chosen = on ? { type: 'stroke', id: on.id, bone: on.bone } : null; return this.draw(); }
			this.#change(() => {
				const start = c.loop ? line.t : empty(c) || line.t > c.seconds - 0.35 ? 0 : line.t, [first] = line.times, steps = line.ways.map((p, i) => (i ? p.distanceTo(line.ways[i - 1]) : 0)), total = steps.reduce((a, b) => a + b, 0) || 1;
				// Drawn once more: the new line takes the place of the one it is meant to better. Undo brings that back.
				const again = (s) => s.bone === line.bone && s.kind === this.pen && (c.loop || Math.min(s.start + s.seconds, start + KINDS[this.pen].seconds) - Math.max(s.start, start) > s.seconds * 0.5);
				c.strokes = c.strokes.filter((s) => !again(s));
				let sum = 0;
				const pen = line.ways.map((_, i) => ({ t: (line.times[i] - first) / 1000, s: (sum += steps[i]) / total }));
				const seconds = this.pen === 'pace' ? clamp(pen.at(-1).t / 0.66, 0.4, 5) : KINDS[this.pen].seconds;
				c.strokes.push({ id, bone: line.bone, grip: line.grip.toArray(), way: clean(line.ways).map((p) => p.toArray()), along: line.along.toArray(), kind: this.pen, start: two(start), seconds: two(seconds), reach: reachOf(this.pen, line.bone), back: true, weight: this.body.bones[line.bone].role === 'held' ? 0.75 : 0.5, rounds: Math.max(1, Math.round(c.seconds / 1.6)), pen });
				this.chosen = { type: 'stroke', id, bone: line.bone };
				if (!c.loop) c.seconds = Math.max(c.seconds, two(start + seconds + 0.15));
			}, { replay: !c.loop });
			this.playing = true;
		});
	}

	// ---- around it

	draw() {
		if (!this.body) return;
		const { clips, chosen, pen, job } = this, c = this.clip(), made = this.#now(), one = this.#picked();
		if (chosen && !one) this.chosen = null;
		const waiting = clips.filter((x) => x.changed).length + this.gone.length, free = job.state === 'done' && !this.busy;
		show(this.keepIt, [waiting, free], () => h('button.main', { disabled: !waiting || !free, onclick: () => quietly(this.#save()) }, t('move.save')));
		show(this.tabs, [clips.map((x) => [x.id, this.nameOf(x), empty(x), x.changed, x.id === c.id])], () => [
			clips.map((x) => h('button', { class: [empty(x) && 'empty', x.changed && 'changed'].filter(Boolean).join(' '), ...pressed(x.id === c.id), onclick: () => { Object.assign(this, { at: x.id, chosen: null, time: 0, playing: true }); this.draw(); } }, this.nameOf(x))),
			h('button.bare', { onclick: () => this.#another() }, t('move.more')),
		]);
		show(this.pens, [pen], () => [
			PENS.map((k) => h('button.pen', { ...pressed(pen === k), onclick: () => { this.pen = k; if (chosen?.type === 'stroke') this.chosen = null; this.draw(); } }, t(`pen.${k}`), h('span', t(`pen.about.${k}`)))), h('i'),
			h('button.pen', { ...pressed(pen === 'fix'), onclick: () => { Object.assign(this, { pen: 'fix', playing: false }); this.draw(); } }, t('pen.fix'), h('span', t('pen.about.fix'))),
		]);
		[...this.pens.querySelectorAll('.pen')].forEach((node, i) => node.style.setProperty('--c', i < PENS.length ? KINDS[PENS[i]].colour : FIX));
		const fixing = pen === 'fix', hint = !chosen && (fixing ? !clips.some((x) => x.fixes.length) : !this.touched && !c.strokes.length && !c.poses.length && !c.under);
		this.hint.hidden = !hint;
		show(this.hint, [fixing], () => [h('strong', t(fixing ? 'move.hintFixTitle' : 'move.hintTitle')), t(fixing ? 'move.hintFix' : 'move.hint')]);
		show(this.go, [this.playing, this.speed, this.past.length > 0, empty(c)], () => {
			this.clock = h('span.clock');
			return [
				h('button.main', { disabled: empty(c), onclick: () => this.#play() }, t(this.playing ? 'move.stop' : 'move.play')), this.clock,
				h('button', { ...pressed(this.speed < 1), onclick: () => { this.speed = this.speed < 1 ? 1 : 0.5; this.draw(); } }, t('move.half')), h('span.gap'),
				h('button.bare', { onclick: () => this.#stretch(1 / 1.15) }, t('move.shorter')), h('button.bare', { onclick: () => this.#stretch(1.15) }, t('move.longer')),
				h('button', { disabled: !this.past.length, onclick: () => this.#undo() }, t('move.undo')),
			];
		});
		const left = (v) => `${(100 * v) / c.seconds}%`, mine = (x) => pressed(chosen?.id === x.id);
		show(this.rows, [c.id, c.seconds, c.loop, c.poses.map((p) => [p.id, p.t, p.src?.length]), c.strokes.map((s) => [s.id, s.kind, s.start, s.seconds, s.weight, s.back]), c.fixes.map((f) => [f.id, f.t]), chosen?.id], () => {
			this.needle = h('.needle');
			const bars = h('.row', { 'data-row': '', style: { height: `${Math.max(1, c.strokes.length) * 32 + 2}px` } }, c.strokes.map((s, i) => {
				const r = made.report.find((q) => q.stroke.id === s.id), wide = whole(c, s) ? c.seconds : s.seconds, from = whole(c, s) ? 0 : s.start;
				const bar = h('button.bar', { 'data-stroke': s.id, ...mine(s), style: { left: left(from), width: left(Math.min(wide, c.seconds - from)), top: `${2 + i * 32}px` } }, `${i + 1} ${this.part(s.bone)}`, r?.hit ? h('u', { style: { left: `${(100 * (r.hit - s.start)) / wide}%` } }) : null, whole(c, s) ? null : h('i'));
				bar.style.setProperty('--c', KINDS[s.kind].colour);
				return bar;
			}));
			return [
				h('span', t('move.poses')), h('.row.tall', { 'data-row': '' }, c.poses.map((p) => h('button.shot', { 'data-pose': p.id, ...mine(p), 'aria-label': t('move.poses'), style: { left: left(p.t) } }, p.src ? h('img', { src: p.src, alt: '' }) : h('span', '◆')))),
				h('span', t('move.arrows')), bars,
				h('span', t('move.fixes')), h('.row', { 'data-row': '' }, c.fixes.map((f) => h('button.dot', { 'data-fix': f.id, ...mine(f), 'aria-label': t('pen.fix'), style: { left: left(f.t) } }))), this.needle,
			];
		});
		const scroll = this.side.scrollTop;
		// A slider under the finger must not be built anew.
		if (!this.sliding) show(this.side, [c.id, one, one ? null : [empty(c), c.under, c.strokes.length, c.poses.length, c.fixes.length, !!c.help, c.helped, c.name, c.loop, !!c.was], this.busy, job.state, chosen && made.report.find((r) => r.stroke.id === chosen.id)?.short > this.body.size * 0.05], () => (one ? this.#about(c, one, made) : this.#clip(c)));
		this.side.scrollTop = scroll;
		this.#clock();
	}
	#slider(label, one, key, [min, max, step], low, high) {
		const box = h('input', { type: 'range', min, max, step, value: one[key], oninput: () => {
			if (!this.sliding) this.#keep();
			this.sliding = true;
			one[key] = +box.value;
			if (key === 'yaw') one.pose = null;
			const c = this.clip();
			if (this.chosen?.type === 'stroke' && !c.loop) c.seconds = Math.max(c.seconds, two(one.start + one.seconds + 0.1));
			this.#change(() => {}, { silent: true });
		}, onchange: () => { this.sliding = false; if (this.chosen?.type === 'stroke' && !this.clip().loop) Object.assign(this, { time: 0, playing: true }); this.draw(); } });
		return h('label.field', h('span', label), box, h('.ends', h('span', low), h('span', high)));
	}
	#choice(label, one, key, options, after) {
		return h('.field', h('span', label), h('.chips', options.map(([value, words]) => h('button', { ...pressed(one[key] === value), onclick: () => this.#change((c) => { one[key] = value; after?.(value, c); }, { replay: !this.clip().loop }) }, words))));
	}
	#end = () => h('.two.push', h('button', { onclick: () => { this.chosen = null; this.draw(); } }, t('move.done')), h('button.risky', { onclick: () => this.#remove() }, t('move.remove')));
	/** Nothing is chosen: the movement as a whole. */
	#clip(c) {
		const can = c.heading && ready(this.body, c.heading), { busy } = this, stands = this.job.state !== 'done';
		const pictures = [h('hr'), h('h2', t('move.tray')), h('p.dim-text', t('move.trayAbout')), h('button', { disabled: !!busy, onclick: () => this.files.click() }, busy === 'pose' ? h('span.spin') : null, t(busy === 'pose' ? 'move.reading' : 'move.add'))];
		return [
			h('h2', this.nameOf(c)),
			stands ? h('p.note', t('move.changing')) : null,
			h('p.dim-text', t(empty(c) ? (can ? 'move.emptyReady' : 'move.empty') : c.under ? 'move.ready' : 'move.lead')),
			empty(c) && can ? h('button.main', { onclick: () => this.#start(c) }, t('move.start')) : null,
			c.strokes.length || c.poses.length ? h('.field', c.help
				? h('button', { onclick: () => this.#change(() => (c.helped = !c.helped), { replay: !c.loop }) }, t(c.helped ? 'move.without' : 'move.with'))
				: h('button.main', { disabled: !!busy, onclick: () => quietly(this.#finish(c)) }, busy === 'finish' ? h('span.spin') : null, t(busy === 'finish' ? 'move.finishing' : 'move.finish')),
			h('p.dim-text', t('move.finishAbout')), c.help ? h('button.bare', { disabled: !!busy, onclick: () => quietly(this.#finish(c)) }, t(busy === 'finish' ? 'move.finishing' : 'move.finishAgain')) : null) : null,
			c.under ? null : pictures,
			h('hr'),
			this.#choice(t('move.repeats'), c, 'loop', [[true, t('move.loops')], [false, t('move.once')]]),
			h('label.field', h('span', t('move.name')), h('input', { value: c.name, spellcheck: false, maxLength: 60, onchange: (e) => {
				const name = e.target.value.trim().toLowerCase().replace(/[^a-z0-9_.]+/g, '_');
				if (!name || this.clips.some((x) => x !== c && x.name === name)) return void (e.target.value = c.name);
				this.#change(() => { if (c.was && c.was.name === c.name) this.gone.push(c.name); c.name = name; });
			} })),
			empty(c) ? null : h('.push', h('button.bare.risky', { onclick: () => quietly(this.#drop(c)) }, t('move.drop'))),
		];
	}
	#about(c, one, made) {
		if (this.chosen.type === 'fix') return [h('h2', t('move.fixTitle', { t: one.t.toFixed(2), part: this.part(one.bone) })), h('p.dim-text', t('move.hintFix')), this.#slider(t('move.around'), one, 'spread', [0.05, Math.max(0.3, c.seconds / 2), 0.01], t('move.little'), t('move.much')), this.#end()];
		if (this.chosen.type === 'pose') return [
			h('h2', t(one.src ? 'move.fromPicture' : 'move.readyPose')), one.src ? h('p.dim-text', t('move.poseAbout')) : null, one.src ? this.#paper(one) : null,
			one.src ? this.#slider(t('move.from'), one, 'yaw', [-180, 180, 1], t('move.fromLeft'), t('move.fromRight')) : null, this.#slider(t('move.hold'), one, 'hold', [0, 1.5, 0.01], '0', '1.5'), this.#end(),
		];
		const { body } = this, r = made.report.find((q) => q.stroke.id === one.id), chain = (reach) => chainOf(body, one.bone, reach).length > 1;
		return [
			h('h2', t('move.arrow', { n: c.strokes.indexOf(one) + 1, part: this.part(one.bone) })), r && r.short > body.size * 0.05 ? h('p.note', t('move.short')) : null,
			this.#choice(t('move.kind'), one, 'kind', PENS.map((k) => [k, t(`pen.${k}`)]), (kind) => (one.seconds = KINDS[kind].seconds)),
			chain('body') ? this.#choice(t('move.reach'), one, 'reach', [['alone', t('reach.alone')], ...(chain('limb') ? [['limb', t(['arm', 'leg', 'held'].includes(body.bones[one.bone].role) ? 'reach.limb' : 'reach.joined')]] : []), ['body', t('reach.body')]]) : null,
			whole(c, one) ? this.#slider(t('move.rounds'), one, 'rounds', [1, Math.max(3, Math.round(c.seconds * 2)), 1], t('move.seldom'), t('move.often')) : this.#slider(t('move.time'), one, 'seconds', [0.3, 4, 0.01], t('move.fast'), t('move.slow')),
			this.#slider(t('move.weight'), one, 'weight', [0, 1, 0.01], t('move.light'), t('move.heavy')),
			c.loop ? null : this.#choice(t('move.after'), one, 'back', [[true, t('move.goesBack')], [false, t('move.stays')]]),
			twin(body, one.bone) >= 0 ? h('.chips', h('button', { ...pressed(one.twin), onclick: () => this.#change(() => (one.twin = !one.twin)) }, t('move.twin'))) : null,
			this.#end(),
		];
	}
	/** The picture with its joints, which can be put right by hand. */
	#paper(one) {
		const { bones } = this.body, colour = (i) => SIDES[bones[i].side < 0 ? 'left' : bones[i].side > 0 ? 'right' : 'middle'];
		const above = (m) => { for (let b = bones[m.bone].parent; b >= 0; b = bones[b].parent) { const j = one.marks.findIndex((o) => o.bone === b); if (j >= 0) return j; } return -1; };
		const links = one.marks.map((m, i) => [i, above(m)]).filter(([, j]) => j >= 0);
		return h('.paper', h('img', { src: one.src, alt: '' }), svg('svg', { viewBox: `0 0 ${one.w} ${one.h}` },
			...links.map(([a, b]) => svg('line', { 'data-a': a, 'data-b': b, x1: one.marks[a].x, y1: one.marks[a].y, x2: one.marks[b].x, y2: one.marks[b].y, stroke: colour(one.marks[a].bone), 'stroke-width': one.w / 110, opacity: 0.65 })),
			...one.marks.map((m, i) => svg('circle', { 'data-dot': i, cx: m.x, cy: m.y, r: one.w / 48, fill: colour(m.bone), stroke: '#fff', 'stroke-width': one.w / 160 }, Object.assign(svg('title', {}), { textContent: this.part(m.bone) })))));
	}

	// ---- what the buttons do

	#play() { this.playing = !this.playing; if (this.playing && this.time >= this.clip().seconds - 0.01) this.time = 0; this.draw(); }
	#undo() {
		if (!this.past.length) return;
		const { text, files, gone } = this.past.pop();
		const clips = JSON.parse(text).map((c) => ({ ...c, ...files.get(c.id) })), plain = ({ changed, was, animation, ...c } = {}) => JSON.stringify(c);
		for (const c of clips) c.changed ||= plain(c) !== plain(this.clips.find((x) => x.id === c.id));
		Object.assign(this, { clips, gone, made: {}, chosen: null, stirred: true });
		if (!this.clip()) this.at = this.clips[0].id;
		this.#note();
		this.draw();
	}
	#another() {
		this.#keep();
		const names = this.clips.map((c) => c.name);
		let n = 1;
		while (names.includes(`own.move_${n}`)) n++;
		this.at = `own${++this.count}`;
		this.clips.push(fresh(this.at, { name: `own.move_${n}` }));
		Object.assign(this, { chosen: null, time: 0 });
		this.draw();
	}
	#remove() {
		const { id } = this.chosen;
		this.#change((c) => { for (const k of ['strokes', 'poses', 'fixes']) c[k] = c[k].filter((x) => x.id !== id); this.chosen = null; });
	}
	async #drop(c) {
		if (!(await sure(t('move.dropAsk', { name: this.nameOf(c) }), t('move.dropAbout'), t('move.drop')))) return;
		this.#keep();
		if (c.was) this.gone.push(c.was.name);
		if (c.heading) Object.assign(c, fresh(c.id, { heading: c.heading, name: HEADINGS[c.heading], loop: c.loop }), { was: undefined, animation: undefined });
		else { this.clips.splice(this.clips.indexOf(c), 1); this.at = this.clips[0].id; }
		Object.assign(this, { made: {}, chosen: null, stirred: true, time: 0 });
		this.#note();
		this.draw();
	}
	#start(c) { this.#change(() => Object.assign(c, unpack(this.body, ready(this.body, c.heading))), { replay: true }); }
	#stretch(by) {
		this.#change((c) => {
			const seconds = two(clamp(c.seconds * by, 0.3, 20)), f = seconds / c.seconds, touch = (one) => one && { ...one, hips: (one.hips ?? []).map(([at, ...v]) => [at * f, ...v]), bones: one.bones.map(({ bone, keys }) => ({ bone, keys: keys.map(([at, ...v]) => [at * f, ...v]) })) };
			for (const s of c.strokes) Object.assign(s, { start: s.start * f, seconds: s.seconds * f });
			for (const p of c.poses) Object.assign(p, { t: p.t * f, hold: p.hold * f });
			for (const x of c.fixes) Object.assign(x, { t: x.t * f, spread: x.spread * f });
			Object.assign(c, { seconds, touch: touch(c.touch), help: touch(c.help) });
			this.time *= f;
		});
	}
	#key(e) {
		if (!this.body || e.target.matches?.('input, textarea') || document.querySelector('dialog[open]')) return;
		if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); if (!empty(this.clip())) this.#play(); }
		else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); this.#undo(); }
		else if ((e.key === 'Delete' || e.key === 'Backspace') && this.chosen) this.#remove();
		else if (e.key === 'Escape' && this.chosen) { this.chosen = null; this.draw(); }
	}

	// ---- dragging on the timeline and on the picture

	#grab(e) {
		const row = e.target.closest?.('[data-row]'), circle = e.target.closest?.('[data-dot]');
		if (circle) { this.#keep(); this.grabbed = { dot: +circle.dataset.dot, one: this.#picked(), svg: circle.ownerSVGElement }; return e.preventDefault(); }
		if (!row || !this.body) return;
		const c = this.clip(), box = row.getBoundingClientRect(), item = e.target.closest('button'), to = (x) => clamp((x - box.left) / box.width, 0, 1) * c.seconds;
		if (!item) { Object.assign(this, { time: to(e.clientX), playing: false, grabbed: { to, seek: true } }); return this.draw(); }
		const { stroke, pose, fix } = item.dataset;
		this.chosen = { type: stroke ? 'stroke' : pose ? 'pose' : 'fix', id: [stroke, pose, fix].find(Boolean) };
		const all = [...c.strokes, ...c.poses, ...c.fixes], one = all.find((x) => String(x.id) === this.chosen.id);
		this.chosen.id = one.id;
		if (one.bone !== undefined) this.chosen.bone = one.bone;
		this.grabbed = { to, one, stroke: !!stroke, x: e.clientX, from: one.start ?? one.t, long: one.seconds, size: e.target.tagName === 'I', scale: c.seconds / box.width, moved: false };
		if (!stroke) Object.assign(this, { time: one.t, playing: false });
		this.draw();
	}
	#drag(e) {
		const grab = this.grabbed;
		if (!grab) return;
		const c = this.clip();
		if (grab.svg) {
			const box = grab.svg.getBoundingClientRect(), { one, dot } = grab, m = one.marks[dot], put = (node, more) => { for (const [k, v] of Object.entries(more)) node.setAttribute(k, v); };
			Object.assign(m, { x: clamp((e.clientX - box.left) / box.width, 0, 1) * one.w, y: clamp((e.clientY - box.top) / box.height, 0, 1) * one.h, hidden: false });
			put(grab.svg.querySelector(`[data-dot="${dot}"]`), { cx: m.x, cy: m.y });
			for (const line of grab.svg.querySelectorAll('line')) { if (+line.dataset.a === dot) put(line, { x1: m.x, y1: m.y }); if (+line.dataset.b === dot) put(line, { x2: m.x, y2: m.y }); }
			one.pose = null;
			c.changed = this.stirred = true;
			delete this.made[c.id];
			return this.#note();
		}
		if (grab.seek) return void (this.time = grab.to(e.clientX));
		const d = (e.clientX - grab.x) * grab.scale, { one } = grab;
		if (!grab.moved && Math.abs(e.clientX - grab.x) < 4) return;
		if (!grab.moved) this.#keep(), (grab.moved = true);
		this.#change(() => {
			if (grab.size) one.seconds = two(clamp(grab.long + d, 0.3, Math.max(0.3, c.seconds - one.start)));
			else if (!grab.stroke) this.time = one.t = two(clamp(grab.from + d, 0, c.seconds));
			else if (!whole(c, one)) one.start = two(clamp(grab.from + d, 0, Math.max(0, c.seconds - one.seconds)));
		}, { silent: true });
	}

	// ---- what the AI is asked

	async #during(what, act) {
		this.busy = what;
		this.draw();
		try { return await act(); } finally { this.busy = null; if (!this.ears.signal.aborted) this.draw(); }
	}
	/** A picture becomes a pose: the AI says where the joints are, the rest is worked out. Without an answer they wait to be put right by hand. */
	async #picture(file) {
		const image = await drawn(file).catch((error) => (toast(error.message, true), null));
		if (!image) return;
		const k = Math.min(1, 900 / Math.max(image.width, image.height)), w = Math.round(image.width * k), tall = Math.round(image.height * k), [canvas, g] = sheet(w, tall), id = ++this.count, { at } = this;
		Object.assign(g, { fillStyle: '#fff' });
		g.fillRect(0, 0, w, tall);
		g.drawImage(image, 0, 0, w, tall);
		const names = this.dots.map((dot) => dot.name.replace(/ /g, '_')), s = sight(90), size = (tall * 0.7) / this.body.size;
		const answer = await this.#during('pose', () => ask('studioPose', this.id, { picture: canvas.toDataURL('image/png'), wide: w, tall, joints: names })).catch(() => null);
		if (this.ears.signal.aborted || this.at !== at) return;
		const marks = this.dots.flatMap((dot, i) => {
			const found = answer?.joints[names[i]];
			if (answer && !found) return [];
			return [{ bone: dot.bone, grip: dot.grip, ...(found ?? { x: w / 2 + V(dot.rest).dot(s.right) * size, y: tall * 0.9 - dot.rest[1] * size }) }];
		});
		this.#change((c) => {
			const last = c.poses.length ? Math.max(...c.poses.map((p) => p.t + p.hold)) + 0.35 : 0.5, t0 = two(clamp(this.playing || this.time < 0.05 ? last : this.time, 0.05, 20));
			c.poses.push({ id, src: canvas.toDataURL('image/jpeg', 0.82), w, h: tall, yaw: answer?.yaw ?? 90, marks, hold: 0.1, t: t0, pose: null });
			if (!c.loop || t0 > c.seconds) c.seconds = Math.max(c.seconds, two(t0 + 0.7));
			this.chosen = { type: 'pose', id };
			Object.assign(this, { time: t0, playing: false });
		});
	}
	/** Eight moments of the movement on one sheet. */
	#moments(c, made) {
		const W = 300, H = 320, [canvas, g] = sheet(W * 4, H * 2), camera = new THREE.PerspectiveCamera(22, W / H, 1, 9000), other = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
		const puppet = this.puppet, scene = new THREE.Scene();
		scene.background = new THREE.Color('#3a424e');
		other.setSize(W, H);
		const parent = puppet.group.parent;
		scene.add(puppet.group);
		puppet.light([]);
		this.lit = '';
		for (let n = 0; n < 8; n++) {
			const at = (c.seconds * n) / (c.loop ? 8 : 7);
			puppet.show(poseAt(made, at));
			this.#aim(camera, 55, 0.95);
			other.render(scene, camera);
			g.drawImage(other.domElement, (n % 4) * W, Math.floor(n / 4) * H);
			Object.assign(g, { fillStyle: PAPER, font: '600 20px sans-serif' });
			g.fillText(`${at.toFixed(2)} s`, (n % 4) * W + 10, Math.floor(n / 4) * H + 28);
		}
		parent.add(puppet.group);
		other.dispose();
		other.forceContextLoss();
		return canvas.toDataURL('image/png');
	}
	async #finish(c) {
		const { body } = this, made = work(body, { ...c, helped: false }, this.model), moved = new Set(made.report.flatMap((r) => r.chain).filter((i) => body.bones[i].role !== 'trunk'));
		const bones = body.bones.filter((b) => b.parent >= 0 && !moved.has(b.i) && ['trunk', 'neck', 'arm', 'jaw'].includes(b.role)).map((b) => b.name);
		if (!bones.length) return toast(t('move.nothingLeft'));
		const answer = await this.#during('finish', () => ask('studioFinish', this.id, { picture: this.#moments(c, made), bones, seconds: c.seconds, loop: c.loop, size: body.size, about: inWords(body, c, made, c.heading ?? c.name) }));
		if (this.ears.signal.aborted) return;
		const now = this.clips.find((x) => x.id === c.id);
		if (!now) return;
		this.at = now.id;
		this.#change(() => {
			Object.assign(now, { help: { bones: answer.bones, hips: answer.hips }, helped: true });
			for (const s of now.strokes) s.weight = s.heavy ?? answer.weight;
		}, { replay: !now.loop });
	}

	/** All movements that were changed go into the model, as one new version of it. */
	async #save() {
		const { body, model } = this, done = this.clips.filter((c) => c.changed && !empty(c)), id = () => crypto.randomUUID?.() ?? `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
		const clips = done.map((c) => animationOf(body, this.made[c.id] ?? work(body, c, model), { name: c.name, loop: c.loop, old: c.was ?? null, signs: isOld(model), id }));
		const gone = this.gone.filter((name) => !clips.some((clip) => clip.name === name));
		await this.#during('save', async () => {
			const n = await ask('studioSave', this.id, this.version.n, clips, gone);
			done.forEach((c, i) => { this.sketches[printOf(clips[i])] = pack(body, c); });
			// Drawings of versions long ago make room.
			this.sketches = Object.fromEntries(Object.entries(this.sketches).slice(-30));
			for (const c of this.clips) c.changed = false;
			Object.assign(this, { gone: [], stirred: true, version: { ...this.version, n } });
			this.#note(true);
			for (const [i, c] of done.entries()) c.was = clips[i];
		});
		toast(t('move.saved'));
	}
}
