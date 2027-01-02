// A weapon in the own hand, as the game shows it: held, and struck with a click. It plays the clips that go into the game's
// files, by the rules of the renderer that draws them there (kit/game).
import * as THREE from 'three';
import { paintHeld } from './model.js';

/** Seconds: how long one clip turns into the next. */
const INTO_CUT = 0.07, INTO_REST = 0.22, INTO_LOOK = 0.15;
const mix = (a, b, k) => a.map((from, i) => from + (b[i] - from) * k);
const smooth = (k) => k * k * (3 - 2 * k);

/** Place, turn and size on a way at a time, or null where there is none. */
function spot(ways, at) {
	const way = ways.find((one) => (one.bone ?? -1) === -1 && one.from - 1e-4 <= at && at < one.from + one.poses.length / 8 / one.rate);
	if (!way) return null;
	const last = way.poses.length / 8 - 1, k = Math.min(Math.max((at - way.from) * way.rate, 0), last), i = Math.min(Math.floor(k), Math.max(0, last - 1)), j = Math.min(i + 1, last);
	const read = (n) => [new THREE.Vector3().fromArray(way.poses, n * 8), new THREE.Quaternion().fromArray(way.poses, n * 8 + 3), way.poses[n * 8 + 7]];
	const [a, b] = [read(i), read(j)];
	return { place: a[0].lerp(b[0], k - i), turn: a[1].slerp(b[1], k - i), size: a[2] + (b[2] - a[2]) * (k - i), grip: way.grip };
}
/** `a` as seen from `b`, and back. */
const against = (a, b) => ({ place: a.place.clone().sub(b.place).applyQuaternion(b.turn.clone().invert()).divideScalar(b.size), turn: b.turn.clone().invert().multiply(a.turn), size: a.size });
const back = (a, b) => ({ place: a.place.clone().multiplyScalar(b.size).applyQuaternion(b.turn).add(b.place), turn: b.turn.clone().multiply(a.turn), size: a.size });

/** A track of the game's files: between the keys it runs straight, or round where it says so. */
function track({ times, values, curved }, at) {
	const key = (n) => values.slice(n * 3, n * 3 + 3);
	const i = times.findIndex((time) => time > at);
	if (i === 0) return key(0);
	if (i < 0) return key(times.length - 1);
	const [a, b] = [key(i - 1), key(i)];
	if (times[i] - times[i - 1] < 0.002) return a;
	const k = (at - times[i - 1]) / (times[i] - times[i - 1]);
	if (!curved[i]) return mix(a, b, k);
	const before = i > 1 ? key(i - 2) : a, after = i + 1 < times.length ? key(i + 1) : b;
	return a.map((from, n) => 0.5 * (2 * from + (b[n] - before[n]) * k + (2 * before[n] - 5 * from + 4 * b[n] - after[n]) * k * k + (3 * from - before[n] - 3 * b[n] + after[n]) * k ** 3));
}

/** A bare hand, a cuff and a dark sleeve. The middle of the fist is nought, the arm goes up from it. */
function arm() {
	const places = [], colours = [], normals = [], group = new THREE.BufferGeometry();
	for (const [low, high, colour] of [[-10, -3, [0.29, 0.32, 0.385]], [-3, -2, [0.77, 0.745, 0.7]], [-2, 2, [0.79, 0.6, 0.475]]]) {
		const box = new THREE.BoxGeometry(4, high - low, 4).toNonIndexed().translate(0, (low + high) / 2, 0);
		places.push(...box.attributes.position.array);
		normals.push(...box.attributes.normal.array);
		for (let i = 0; i < 36; i++) colours.push(...colour);
	}
	for (const [name, list] of Object.entries({ position: places, normal: normals, color: colours })) group.setAttribute(name, new THREE.BufferAttribute(new Float32Array(list), 3));
	const look = new THREE.ShaderMaterial({ vertexColors: true, side: THREE.DoubleSide,
		vertexShader: 'varying vec3 tone; void main() { vec3 n = normalize(mat3(modelMatrix) * normal); tone = color * min(1.0, 0.4 + 0.6 * (max(0.0, dot(n, vec3(0.162, 0.808, -0.566))) + max(0.0, dot(n, vec3(-0.162, 0.808, 0.566))))); gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }',
		fragmentShader: 'varying vec3 tone; void main() { gl_FragColor = vec4(tone, 1.0); }' });
	const mesh = new THREE.Mesh(group, look);
	mesh.frustumCulled = mesh.matrixAutoUpdate = false;
	return mesh;
}

export class Hand {
	#end = new AbortController();
	#arms = new THREE.Group();
	#hands = { right: arm(), left: arm() };
	#play = { name: 'hold_sheathed', start: 0, soft: 1, next: 0, queued: false };
	#shown = null;
	#gap = null;
	#due = 0;
	#model = null;
	/** @param {HTMLCanvasElement} canvas */
	constructor(canvas) {
		Object.assign(this, { canvas, born: performance.now() });
		this.context = canvas.getContext('2d');
		this.#arms.add(this.#hands.right, this.#hands.left);
		const strike = (event) => {
			if (event.type === 'keydown' && event.key.toLowerCase() === 'n') return this.inspect();
			if (event.type === 'keydown' ? event.key !== ' ' || event.repeat : event.button) return;
			event.preventDefault();
			canvas.focus({ preventScroll: true });
			this.strike();
		};
		for (const what of ['pointerdown', 'keydown']) canvas.addEventListener(what, strike, { signal: this.#end.signal });
		this.watcher = new ResizeObserver(([{ contentRect: { width, height } }]) => {
			const dots = Math.min(devicePixelRatio || 1, 2);
			Object.assign(canvas, { width: Math.round(width * dots), height: Math.round(height * dots) });
			this.stir();
		});
		this.watcher.observe(canvas);
	}
	/** @param {import('./model.js').Model} model */
	show(model) {
		model?.hold(1);
		this.#model?.hold(-1);
		this.#model = model;
		// Once by itself, so that it is clear what there is to see.
		this.#play = { name: 'hold_sheathed', start: this.#now(), soft: 1, next: 0, queued: false };
		this.#shown = this.#gap = null;
		clearTimeout(this.first);
		this.first = setTimeout(() => this.strike(model.stance.combo.length), 900);
		this.stir();
	}
	/** As a click in the game; more of them go on one after the other. */
	strike(times = 1) {
		this.#play.queued = Math.max(times, Number(this.#play.queued));
	}
	/** The player looks at it. In the game that comes by itself after a while, or with a key. */
	inspect() {
		if (this.#model?.stance.eyes.inspect && this.#play.name === 'hold_sheathed' && !this.#play.queued) this.#turnTo('inspect', INTO_LOOK, this.#now());
	}
	dispose() {
		this.#end.abort();
		clearTimeout(this.first);
		this.watcher.disconnect();
		cancelAnimationFrame(this.#due);
		this.#due = -1;
		this.#model?.hold(-1);
		for (const { geometry, material } of Object.values(this.#hands)) (geometry.dispose(), material.dispose());
	}
	stir() {
		if (!this.#due) this.#due = requestAnimationFrame(() => ((this.#due = 0), this.#draw()));
	}
	// What a picture that can be turned has as well.
	play() {}
	highlight() {}

	#now = () => (performance.now() - this.born) / 1000;
	#turnTo(name, soft, now) {
		Object.assign(this.#play, { name, start: now, soft });
		this.#gap = this.#shown;
	}
	/** Which clip it is now, by the rules of the game. */
	#step(now) {
		const { eyes, combo } = this.#model.stance, play = this.#play, clip = eyes[play.name], age = now - play.start;
		if (play.queued && (clip.loop || play.name === 'inspect' || age >= Math.min(clip.next ?? 0.18, clip.length))) {
			play.queued = play.queued > 1 ? play.queued - 1 : false;
			if (clip.loop || play.name === 'inspect') play.next = 0;
			this.#turnTo(combo[play.next++ % combo.length], INTO_CUT, now);
		} else if (!clip.loop && age >= clip.length) this.#turnTo('hold_sheathed', INTO_REST, now);
	}
	#draw() {
		const { canvas } = this, model = this.#model;
		if (this.#due < 0 || !model || !canvas.width || !canvas.height) return;
		const now = this.#now();
		this.#step(now);
		const play = this.#play, clip = model.stance.eyes[play.name], age = now - play.start, at = clip.loop ? age % clip.length : Math.min(age, clip.length);
		const k = Math.min(age / play.soft, 1), gone = this.#gap ? 1 - smooth(k) : 0;
		const blade = spot(clip.frames, at), hands = {};
		for (const side of ['right', 'left']) {
			const own = spot(clip[side], at);
			hands[side] = own && against(own, blade);
		}
		const soften = (one, old) => one && old && gone ? Object.assign(one, { place: one.place.lerp(old.place, gone), turn: one.turn.slerp(old.turn, gone), size: one.size + (old.size - one.size) * gone }) : one;
		soften(blade, this.#gap?.blade);
		for (const side of ['right', 'left']) soften(hands[side], this.#gap?.hands[side]);
		const grip = new THREE.Vector3(...blade.grip);
		const root = new THREE.Matrix4().compose(new THREE.Vector3(), blade.turn, new THREE.Vector3(1, 1, 1).multiplyScalar(blade.size));
		root.setPosition(blade.place.clone().sub(grip.applyMatrix4(root)));
		let bones;
		model.pose(model.idle, model.idle ? now % Math.max(model.idle.length, 0.05) : 0, { root, bones: (all) => {
			for (const bone of new Set([...clip.still, ...clip.tracks.map((one) => one.bone)])) all[bone] = { turn: [0, 0, 0], place: [0, 0, 0], size: [1, 1, 1] };
			for (const one of clip.tracks) all[one.bone][['turn', 'place', 'size'][one.channel]] = track(one, at);
			if (gone) all.forEach((bone, i) => {
				const old = this.#gap.bones[i];
				bone.turn = bone.turn.map((angle, n) => angle + (((old.turn[n] - angle + 540) % 360 + 360) % 360 - 180) * gone);
				bone.place = mix(bone.place, old.place, gone);
				bone.size = mix(bone.size, old.size, gone);
			});
			bones = all;
		} });
		for (const [side, mesh] of Object.entries(this.#hands)) {
			const hand = hands[side] && back(hands[side], blade);
			mesh.visible = !!hand;
			if (hand) mesh.matrix.compose(hand.place, hand.turn, new THREE.Vector3(1, 1, 1));
			mesh.matrixWorldNeedsUpdate = true;
		}
		this.#shown = { blade, hands, bones };
		paintHeld(this.context, model, this.#arms, canvas.width, canvas.height, now);
		this.stir();
	}
}
