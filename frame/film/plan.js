// From an order to a film: which picture shows what, and for how long. The same order fits a film of any length: what
// has a weight shares the time that is left.
import { add, box, dot, eyes, flies, round, sub, turned } from './model.js';
import { fit } from './order.js';

export const FPS = 60;
const PASTEL = [[188, 205, 232], [205, 196, 226], [226, 204, 196], [198, 220, 204], [224, 214, 190], [196, 214, 222]];
const LIGHT = { up: 1.06, north: 1, south: 0.97, east: 0.92, west: 0.92, down: 0.84 };
const sum = (list) => list.reduce((a, b) => a + b, 0);
const ease = (x) => x * x * (3 - 2 * x), late = (x) => 1 - (1 - x) ** 2;
/** Chance that is the same each time, so that a film can be made again and in pieces. */
export function dice(seed) {
	let state = 7;
	for (const letter of String(seed)) state = (state * 33 + letter.charCodeAt(0)) >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const natural = new Intl.Collator('en', { numeric: true }).compare;

// ---- time

/** How the length is shared out. */
export function budget(length, { clips, ending }) {
	const end = ending ? Math.min(15, Math.max(6, length * 0.16)) : 0, left = length - end;
	const move = clips ? Math.min(18, left * 0.24) : 0, paint = (left - move) * 0.37;
	return { shape: left - move - paint, paint, move, end };
}
/** How many steps with work in them can be followed in that time. */
export const most = (length, how) => { const { shape, paint } = budget(length, how); return Math.round((shape + paint) * 1.6); };
/** Fixed times and shares, brought to the frames that are there. */
function share(list, frames) {
	let fixed = sum(list.map((item) => item.fixed ?? 0));
	const squeeze = fixed > frames * 0.45 ? (frames * 0.45) / fixed : 1;
	for (const item of list) if (item.fixed) item.frames = Math.max(item.least ?? 2, Math.round(item.fixed * squeeze));
	const parts = list.filter((item) => item.weight);
	let left = frames - sum(list.map((item) => (item.fixed ? item.frames : 0)));
	// Nothing flashes by: small parts get their least, the others share what remains.
	const open = new Set(parts);
	for (let again = true; again; ) {
		again = false;
		const all = sum([...open].map((item) => item.weight));
		for (const item of open) if ((left * item.weight) / all < item.least) { item.frames = item.least; left -= item.least; open.delete(item); again = true; }
	}
	const all = sum([...open].map((item) => item.weight));
	for (const item of open) item.frames = Math.max(item.least, Math.round((left * item.weight) / all));
	return list;
}

// ---- the plan

/**
 * @param {ReturnType<import('./model.js').read>} model
 * @param {{ steps: any[], ending: any }} order as check() returns it
 * @param {{ length: number, ending: boolean, aspect: { edit: number, paint: number, animate: number, final: number }, paper: any, reach?: Record<string, number[][]>, seed?: string }} options
 */
export function plan(model, order, options) {
	// Small things take their least time, so the first try comes out too long. The second knows by how much.
	let trim = { shape: 1, paint: 1 }, made;
	for (let i = 0; i < 3; i++) {
		made = lay(model, order, options, trim);
		const { shape, paint } = budget(options.length, { clips: model.clips.length > 0, ending: options.ending }), over = (from, wish) => sum(made.film.filter((step) => step.mode === from).map((step) => step.end - step.t)) / FPS / wish;
		const [a, b] = [over('edit', shape), over('paint', paint)];
		if (a < 1.02 && b < 1.02) break;
		trim = { shape: trim.shape / Math.max(1, a), paint: trim.paint / Math.max(1, b) };
	}
	return made;
}
function lay(model, order, options, trim) {
	const { aspect } = options, chance = dice(options.seed ?? model.name);
	const time = budget(options.length, { clips: model.clips.length > 0, ending: options.ending }), bare = !options.paper.sheets.length;
	time.shape *= trim.shape;
	// Nobody watches a face being painted for long.
	time.paint = Math.min(time.paint, (model.pieces.length * 26 + 90) / FPS) * trim.paint;
	const at = order.steps.findIndex((step) => step.do === 'paper');
	const list = [
		...share(order.steps.slice(0, at).map(weigh), time.shape * FPS),
		...(bare ? [] : share(order.steps.slice(at).map(weigh), time.paint * FPS)),
	];
	const film = [], open = new Set(), wrong = new Map(), painter = new Painter(options.paper, chance);
	let mode = 'edit', bone = null, hidden = new Set();
	let from = null, seen = null;
	const push = (op, data, st) => { if (st.length) film.push({ op, mode, from, ...data, st }); };
	const hold = (frames) => [{ k: 0, n: 1, hold: Math.max(1, Math.round(frames)) }];
	const solid = model.pieces.filter((piece) => !flies(model, piece)), everything = (solid.length ? solid : model.pieces).flatMap((piece) => piece.corners);

	/** The folder a piece belongs to, with those around it. Opening one is a click. */
	const enter = (to, frames) => {
		if (to === bone && (to === null || open.has(to))) return;
		const line = [];
		for (let up = to; up && !open.has(up); up = up.parent) line.unshift(up);
		for (const one of line) (open.add(one), push('group', { bone: one.order }, hold(line.length > 1 ? 2 : frames)));
		if (!line.length && to) push('open', { bone: to.order }, hold(frames));
		bone = to;
	};
	const build = (step, frames) => {
		if (step.early) push('drop', { names: step.removes }, [{ k: 0, n: 2, hold: 5 }, { k: 1, n: 2, hold: 6 }]);
		const todo = ordered(step, chance), seen = new Map();
		const off = step.first && shiftOf(step);
		if (off) for (const piece of todo) wrong.set(piece.n, off(piece));
		// The first of a kind gets time: a new cube, its size, its turn. The next are copies moved into place. Then it goes quickly.
		const few = todo.length <= 9, detail = frames * (few ? 1 : 0.6);
		const falls = 0.66, many = Math.min(todo.length, 9);
		let first = (detail * (1 - falls)) / (1 - falls ** many);
		first = Math.min(first, 64);
		const lead = [];
		for (let i = 0; i < many; i++) { const f = first * falls ** i * (0.8 + chance() * 0.4); if (f < 5) break; lead.push(Math.round(f)); }
		if (!lead.length && todo.length === 1) lead.push(Math.max(4, Math.round(frames)));
		const quick = todo.length - lead.length;
		let left = Math.max(quick ? 2 : 0, frames - sum(lead));
		const pictures = Math.max(1, Math.min(quick, Math.floor(left / 2))), each = quick / pictures, stay = Math.max(2, Math.min(5, Math.round(left / pictures)));
		// Kinds take turns at the front, so that the slow ones are not all alike.
		todo.forEach((piece, j) => {
			if (j >= lead.length) return;
			enter(piece.bone, 4);
			const prev = seen.get(piece.kind);
			seen.set(piece.kind, piece);
			const poses = piece.cube ? posing(piece, prev?.bone === piece.bone ? prev : null, Math.max(3, Math.round(lead[j] / 2)), wrong.get(piece.n)) : [['done']];
			push('piece', { i: piece.i, poses }, poses.map((_, k) => ({ k, n: poses.length, hold: poses.length === 1 ? lead[j] : 2 })));
		});
		const rest = todo.slice(lead.length);
		for (let p = 0; p < pictures && rest.length; p++) {
			const some = rest.slice(Math.round(p * each), Math.round((p + 1) * each));
			if (!some.length) continue;
			// A chain of forty bones would be forty clicks: their folders come with them.
			const bones = [...new Set(some.map((piece) => piece.bone))];
			for (const one of bones) for (let up = one; up; up = up.parent) open.add(up);
			bone = bones.at(-1);
			push('pieces', { is: some.map((piece) => piece.i), off: some.map((piece) => wrong.get(piece.n) ?? null) }, hold(stay));
		}
		if (step.removes?.length && !step.early) push('drop', { names: step.removes }, [{ k: 0, n: 2, hold: 5 }, { k: 1, n: 2, hold: 6 }]);
	};
	const blocks = new Map();
	for (const step of list) {
		const { frames } = step;
		// As the AI counts them.
		from = Number.isInteger(step.nr) ? step.nr + 1 : null;
		if (step.do === 'look') {
			const points = step.pieces.flatMap((piece) => piece.corners);
			seen = step;
			push('look', { look: { ...fit(step.yaw, step.pitch, points, aspect[mode], step.zoom) } }, hold(frames));
		} else if (step.do === 'rough') {
			const block = { at: step.at, size: step.size, turn: step.turn };
			blocks.set(step.name, block);
			const long = block.size.indexOf(Math.max(...block.size)), small = block.size.map((v) => Math.min(v, 3)), from = [...block.at];
			from[long] += (small[long] - block.size[long]) / 2;
			const poses = [['add', ...cube(from, small, [0, 0, 0])]], n = Math.max(3, Math.round(frames / 4) - 1), turns = block.turn.some((v) => Math.abs(v) > 0.05);
			const grow = turns ? Math.ceil(n * 0.6) : n;
			for (let i = 1; i <= grow; i++) { const x = late(i / grow); poses.push(['resize', ...cube(mix(from, block.at, x), mix(small, block.size, x), [0, 0, 0])]); }
			for (let i = 1; i <= n - grow; i++) poses.push(['rotate', ...cube(block.at, block.size, block.turn.map((v) => v * late(i / (n - grow))))]);
			push('block', { name: step.name, poses }, poses.map((_, k) => ({ k, n: poses.length, hold: 4 })));
		} else if (step.do === 'reshape') {
			const old = blocks.get(step.name);
			if (!old) continue;
			const now = { at: step.at ?? old.at, size: step.size ?? old.size, turn: step.turn ?? old.turn }, n = Math.max(3, Math.round(frames / 4));
			const tool = step.size ? 'resize' : step.turn ? 'rotate' : 'move';
			const poses = Array.from({ length: n }, (_, i) => { const x = ease((i + 1) / n); return [tool, ...cube(mix(old.at, now.at, x), mix(old.size, now.size, x), mix(old.turn, now.turn, x))]; });
			blocks.set(step.name, now);
			push('block', { name: step.name, poses }, poses.map((_, k) => ({ k, n, hold: 4 })));
		} else if (step.do === 'remove') push('drop', { names: step.names }, [{ k: 0, n: 2, hold: 5 }, { k: 1, n: 2, hold: 6 }]);
		else if (step.do === 'build') build(step, frames);
		else if (step.do === 'correct') {
			const n = Math.max(4, Math.round(frames / 3)), offs = step.pieces.map((piece) => wrong.get(piece.n));
			for (const piece of step.pieces) wrong.delete(piece.n);
			push('correct', { is: step.pieces.map((piece) => piece.i), off: offs, tool: step.pieces.length && offs[0]?.scale !== 1 ? 'resize' : 'move' }, Array.from({ length: n }, (_, k) => ({ k, n, hold: 3 })));
		} else if (step.do === 'hide' || step.do === 'show') {
			for (const name of step.bones) hidden[step.do === 'hide' ? 'add' : 'delete'](name);
			push('see', { bones: step.bones, on: step.do === 'show' }, hold(frames));
		} else if (step.do === 'pause') push('wait', {}, hold(frames));
		else if (step.do === 'paper') {
			push('rest', {}, hold(1));
			mode = 'paint';
			push('paper', {}, Array.from({ length: 3 }, (_, k) => ({ k, n: 3, hold: Math.max(2, Math.round(frames / 3)) })));
		} else if (step.do === 'paint') {
			const strokes = painter.paint(step.pieces, frames, step.order), places = strokes.length ? along(step.pieces, seen?.yaw ?? -24) : null;
			strokes.forEach((stroke, i) => push('paint', { ...stroke, bone: i ? null : step.pieces[0].bone?.order ?? null, near: i === strokes.length - 1 ? places : null }, stroke.st));
		}
	}
	if (bare) push('rest', {}, hold(1));
	else push('dry', {}, hold(8));

	// ---- movement, in real time
	const loop = model.clips.find((clip) => clip.name === order.ending.loop) ?? model.clips.find((clip) => clip.loop === 'loop') ?? null;
	const action = model.clips.find((clip) => clip.name === order.ending.action) ?? model.clips.find((clip) => clip.loop !== 'loop' && /attack|swing|hit|use|strike/i.test(clip.name)) ?? model.clips.find((clip) => clip !== loop) ?? null;
	const front = order.ending.front ?? [-24, 9], hero = order.ending.hero, close = order.ending.from ?? [front[0] - 8, 14];
	const reach = (clip) => { const more = options.reach?.[clip?.name]; return more?.length ? [...everything, ...more] : everything; };
	/** A long thin part is painted from nearer, one stretch after another: from afar nobody sees what is drawn on it. */
	function along(pieces, yaw) {
		const { size, low } = box(pieces.flatMap((piece) => piece.corners)), long = size.indexOf(Math.max(...size)), wide = Math.max(...size.filter((_, i) => i !== long));
		if (wide * 2.6 > size[long] || pieces.length < 3) return null;
		const n = Math.min(3, Math.round(size[long] / wide / 2.2) + 1), parts = Array.from({ length: n }, (_, i) => pieces.flatMap((piece) => piece.corners).filter((p) => { const x = (p[long] - low[long]) / size[long]; return x >= i / n - 0.04 && x <= (i + 1) / n + 0.04; }));
		return parts.filter((points) => points.length > 7).map((points) => fit(yaw, 10, points, aspect.paint, 1, 1.12));
	}
	const look = ([yaw, pitch], points, zoom = 1) => push('look', { look: fit(yaw, pitch, points, aspect[mode], zoom, 1.1), live: true }, hold(12));
	const play = (clip, start, seconds, more = {}) => push('play', { clip: clip.name, start, ...more }, Array.from({ length: Math.round(seconds * FPS) }, (_, k, n = Math.round(seconds * FPS)) => ({ k, n, hold: 1 })));
	const second = order.ending.also?.flatMap((piece) => piece.corners);
	const parts = hero ? hero.flatMap((piece) => piece.corners) : dense(model);
	if (time.move) {
		mode = 'animate';
		const clips = [loop, action].filter((clip, i, all) => clip && all.indexOf(clip) === i), each = time.move / clips.length;
		for (const clip of clips) {
			// As it is animated by hand: a few poses of the whole model, a quick look at them, then what lies between.
			const keys = Math.min(5.2, each * 0.56), points = reach(clip), glance = Math.min(0.7, keys * 0.2);
			const pass = (part, seconds) => push('keys', { clip: clip.name, part }, Array.from({ length: Math.round(seconds * FPS) }, (_, k, n = Math.round(seconds * FPS)) => ({ k, n, hold: 1 })));
			look(clip.loop === 'loop' ? front : [0, 6], points);
			pass('poses', (keys - glance) * 0.5);
			play(clip, 0, glance, { speed: clip.length / glance });
			pass('between', (keys - glance) * 0.5);
			let left = each - keys;
			if (clip.loop === 'loop') {
				play(clip, 0, left * 0.45);
				look(close, parts);
				play(clip, null, left * 0.55 - 0.4);
			} else {
				const slow = Math.min(clip.length * 2, left * 0.6);
				play(clip, 0, slow, { speed: 0.5 });
				while ((left -= slow) > 0) { play(clip, 0, Math.min(clip.length + 0.15, Math.max(left, 0.3))); left -= clip.length + 0.15 + slow; }
			}
		}
	}
	if (time.end) {
		mode = 'final';
		push('final', {}, hold(4));
		const live = (clip, start, seconds, more) => (clip ? play(clip, start, seconds, more) : push('turn', more ?? {}, Array.from({ length: Math.round(seconds * FPS) }, (_, k, n = Math.round(seconds * FPS)) => ({ k, n, hold: 1 }))));
		const steps = loop ?? null;
		const act = action && action !== loop ? Math.min(3.2, Math.max(1, Math.ceil(time.end * 0.2 / action.length)) * (action.length + 0.25)) : 0, left = time.end - act;
		look(front, reach(loop));
		live(steps, 0, left * 0.46, { orbit: 360 });
		look(close, parts);
		live(steps, null, left * (second ? 0.18 : 0.26), { orbit: 30 });
		if (second) {
			look(order.ending.also_from ?? [front[0] + 16, 12], second);
			live(steps, null, left * 0.18, { orbit: -24 });
		}
		if (act) {
			look([0, 6], reach(action));
			for (let t = act; t > 0.2; t -= action.length + 0.25) play(action, 0, Math.min(t, action.length + 0.25));
		}
		look(front, reach(loop));
		live(steps, null, left * (second ? 0.18 : 0.28), {});
	}
	let total = 0;
	const frames = shoot(film, { chance });
	for (const step of frames) (step.t = total), (total += sum(step.st.map((state) => state.hold))), (step.end = total);
	return { film: frames, total, ink: painter.ink(), order: order.steps.length };
}

function weigh(step) {
	if (step.do === 'look') return { ...step, fixed: 13, least: 7 };
	if (step.do === 'rough') return { ...step, fixed: 34, least: 14 };
	if (step.do === 'reshape') return { ...step, fixed: 22, least: 12 };
	if (step.do === 'correct') return { ...step, fixed: 26, least: 12 };
	if (step.do === 'remove') return { ...step, fixed: 11, least: 11 };
	if (step.do === 'hide' || step.do === 'show') return { ...step, fixed: 9, least: 5 };
	if (step.do === 'pause') return { ...step, fixed: 12, least: 4 };
	if (step.do === 'paper') return { ...step, fixed: 40, least: 18 };
	if (step.do === 'build') return { ...step, weight: step.pace * (1.2 + step.pieces.length ** 0.55), least: 8 };
	const area = sum(step.pieces.map(({ half: [x, y, z] }) => x * y + y * z + x * z));
	return { ...step, weight: step.pace * (0.6 + area ** 0.5 * 0.12 + step.pieces.length ** 0.5 * 0.12), least: 10 };
}
const mix = (a, b, x) => a.map((v, i) => v + (b[i] - v) * x);
const cube = (middle, size, turn) => [round(middle.map((v, i) => v - size[i] / 2), 1e4), round(middle.map((v, i) => v + size[i] / 2), 1e4), round(middle, 1e4), round(turn, 1e4)];

function ordered({ pieces, order }, chance) {
	const middle = box(pieces.map((piece) => piece.middle)).middle, away = (piece) => Math.hypot(...sub(piece.middle, middle));
	const by = {
		up: (piece) => piece.middle[1], down: (piece) => -piece.middle[1], left: (piece) => -piece.middle[0], right: (piece) => piece.middle[0], out: away, in: (piece) => -away(piece),
		around: (piece) => Math.atan2(piece.middle[2] - middle[2] || piece.middle[1] - middle[1], piece.middle[0] - middle[0]), listed: (piece) => piece.n,
	}[order];
	// What belongs to one row goes in its row, not zigzag through all of them by a hair's breadth.
	const kinds = new Map();
	for (const piece of pieces) kinds.set(piece.kind, [...(kinds.get(piece.kind) ?? []), piece]);
	const rows = [...kinds.values()].map((row) => row.sort((a, b) => by(a) - by(b) || natural(a.name, b.name)));
	return rows.length > 6 || order !== 'up' ? pieces.toSorted((a, b) => by(a) - by(b) || natural(a.name, b.name)) : rows.flat();
}
/** The part with the most pieces in the least room: what is worth a closer look when nobody has said it. */
function dense(model) {
	const groups = [...Map.groupBy(model.pieces.filter((piece) => !flies(model, piece)), (piece) => piece.bone).values()].filter((pieces) => pieces.length > 5);
	const best = groups.sort((a, b) => score(b) - score(a))[0] ?? model.pieces;
	return best.flatMap((piece) => piece.corners);
	function score(pieces) { const { size } = box(pieces.flatMap((piece) => piece.corners)); return pieces.length ** 0.7 / (Math.max(...size) + 6); }
}
/** A part first stands a little wrong: moved or scaled around its middle, in the space of each piece's bone. */
function shiftOf({ pieces, first: { move, scale } }) {
	const middle = box(pieces.flatMap((piece) => piece.corners)).middle;
	return ({ bone }) => {
		const m = bone?.space.m ?? turned([0, 0, 0]), back = (v) => m.map((axis) => dot(axis, v));
		return { move: round(back(move), 1e3), scale, middle: round(back(sub(middle, bone?.space.t ?? [0, 0, 0])), 1e3) };
	};
}
export function shifted([from, to, origin, turn], off, x = 1) {
	if (!off || x <= 0) return [from, to, origin, turn];
	const s = 1 + (off.scale - 1) * x, go = (v) => v.map((one, i) => off.middle[i] + (one - off.middle[i]) * s + off.move[i] * x);
	// Its own middle moves, its sides shrink with it.
	const pivot = go(origin), way = sub(pivot, origin);
	const about = (v) => v.map((one, i) => origin[i] + (one - origin[i]) * s + way[i]);
	return [about(from), about(to), pivot, turn];
}
export const poseOf = (element) => [element.from, element.to, element.origin ?? [0, 0, 0], element.rotation ?? [0, 0, 0]];

/** How one piece comes into place: pulled out of a small cube, or copied from its sister. */
function posing(piece, prev, n, off) {
	const goal = shifted(poseOf(piece.element), off), size = sub(goal[1], goal[0]), middle = goal[0].map((v, i) => v + size[i] / 2), pivot = sub(goal[2], middle);
	const at = (c, z, q) => [round(c.map((v, i) => v - z[i] / 2), 1e4), round(c.map((v, i) => v + z[i] / 2), 1e4), round(add(c, pivot), 1e4), round(q, 1e4)];
	const poses = [], turn = goal[3], turns = turn.some((v) => Math.abs(v) > 0.05);
	if (!prev) {
		const small = size.map((v) => (v > 0 ? Math.min(Math.max(v, 0.01), 1.5) : v)), a = Math.max(1, Math.round((n - 2) * (turns ? 0.55 : 1))), b = turns ? Math.max(1, n - 2 - a) : 0;
		poses.push(['add', ...at(middle, small, [0, 0, 0])]);
		for (let k = 1; k <= a; k++) poses.push(['resize', ...at(middle, mix(small, size, late(k / a)), [0, 0, 0])]);
		for (let k = 1; k <= b; k++) poses.push(['rotate', ...at(middle, size, turn.map((v) => v * late(k / b)))]);
	} else {
		const old = poseOf(prev.element), oldSize = sub(old[1], old[0]), from = old[0].map((v, i) => v + oldSize[i] / 2), way = turn.map((v, i) => ((v - old[3][i] + 540) % 360) - 180);
		const a = Math.max(1, Math.round((n - 2) * 0.55)), b = way.some((v) => Math.abs(v) > 0.05) ? Math.max(1, n - 2 - a) : 0;
		poses.push(['copy', ...at(from, oldSize, old[3])]);
		for (let k = 1; k <= a; k++) poses.push(['move', ...at(mix(from, middle, late(k / a)), oldSize, old[3])]);
		if (size.some((v, i) => Math.abs(v - oldSize[i]) > 0.05)) poses.push(['resize', ...at(middle, size, old[3])]);
		for (let k = 1; k <= b; k++) poses.push(['rotate', ...at(middle, size, old[3].map((v, i) => v + way[i] * late(k / b)))]);
	}
	poses.push(['done', ...goal.map((v) => [...v])]);
	return poses;
}

// ---- the texture

/** As good as nothing there. */
const CLEAR = 10;

/** The first picture of a texture that may be a strip of many, as RGBA, and where each face lies on it. */
export class Painter {
	/** @param {{ sheets: { data: Uint8ClampedArray, width: number, height: number, uv: [number, number] }[], faces(piece: any): { sheet: number, uv: number[], side: string }[] }} paper */
	constructor(paper, chance) {
		Object.assign(this, { paper, chance, runs: [] });
		for (const sheet of paper.sheets) (sheet.seen = new Uint8Array(sheet.width * sheet.height)), (sheet.blank = new Uint8ClampedArray(sheet.data.length));
	}
	rect({ sheet, uv }) {
		const { width, height, uv: [across, down] } = this.paper.sheets[sheet], x = [uv[0], uv[2]].map((v) => (v * width) / across), y = [uv[1], uv[3]].map((v) => (v * height) / down);
		const low = (pair, end) => Math.max(0, Math.min(end, Math.floor(Math.min(...pair) + 1e-3))), high = (pair, end) => Math.max(0, Math.min(end, Math.ceil(Math.max(...pair) - 1e-3)));
		return [low(x, width), low(y, height), high(x, width), high(y, height)];
	}
	/** Every face in the pale colour of its kind, as a sheet looks before anybody has painted on it. */
	pale(pieces) {
		for (const piece of pieces) {
			const tint = PASTEL[sum([...piece.kind].map((letter) => letter.charCodeAt(0))) % PASTEL.length];
			for (const face of this.paper.faces(piece)) {
				const [x0, y0, x1, y1] = this.rect(face), { blank, data, width } = this.paper.sheets[face.sheet], light = LIGHT[face.side] ?? 1;
				for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = 4 * (y * width + x); for (let c = 0; c < 3; c++) blank[o + c] = tint[c] * light; blank[o + 3] = data[o + 3] > CLEAR ? 255 : 0; }
			}
		}
		return this.paper.sheets.map((sheet) => sheet.blank);
	}
	/** Whether flat pieces get their outline from the picture on them. Without it a wheel stands there as a square until it is painted. */
	cut(pieces) {
		return pieces.some((piece) => this.paper.faces(piece).some((face) => {
			const [x0, y0, x1, y1] = this.rect(face), { data, width } = this.paper.sheets[face.sheet];
			let clear = 0;
			for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (data[4 * (y * width + x) + 3] <= CLEAR) clear++;
			return clear > 12 && clear > 0.08 * (x1 - x0) * (y1 - y0);
		}));
	}
	/** Every face in one plain colour and cut to its outline: what the building is done with where pieces are cut out. */
	plain(pieces, colour) {
		const sheets = this.paper.sheets.map((sheet) => new Uint8ClampedArray(sheet.data.length));
		for (const piece of pieces) {
			const tint = colour(piece);
			for (const face of this.paper.faces(piece)) {
				const [x0, y0, x1, y1] = this.rect(face), { data, width } = this.paper.sheets[face.sheet], out = sheets[face.sheet];
				for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = 4 * (y * width + x); if (data[o + 3] > CLEAR) out.set([...tint, 255], o); }
			}
		}
		return sheets;
	}
	/** Flat colour by the bucket, then broad patches, then the pixels, face after face in strokes. */
	paint(pieces, frames, order) {
		const faces = [];
		for (const piece of ordered({ pieces, order }, this.chance)) for (const face of this.paper.faces(piece)) {
			const rect = this.rect(face), [x0, y0, x1, y1] = rect, sheet = this.paper.sheets[face.sheet];
			if (x1 <= x0 || y1 <= y0) continue;
			let fresh = false;
			for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (!sheet.seen[y * sheet.width + x]) (sheet.seen[y * sheet.width + x] = 1), (fresh = true);
			if (fresh) faces.push({ sheet: face.sheet, rect, w: x1 - x0, h: y1 - y0 });
		}
		const steps = [];
		for (let s = 0; s < this.paper.sheets.length; s++) {
			const some = faces.filter((face) => face.sheet === s);
			if (some.length) steps.push(...this.#sheet(s, some, Math.max(6, Math.round((frames * some.length) / faces.length))));
		}
		return steps;
	}
	#sheet(s, faces, frames) {
		const { data, width } = this.paper.sheets[s], all = [[], [], []];
		for (const face of faces) {
			const [x0, y0] = face.rect, found = [];
			for (let y = 0; y < face.h; y++) for (let x = 0; x < face.w; x++) { const o = 4 * ((y + y0) * width + x + x0); if (data[o + 3] > 128) found.push(o); }
			face.mean = [0, 1, 2].map((c) => median(found.map((o) => data[o + c])));
			face.any = found.length > 0;
		}
		const part = [0, 1, 2].map((c) => median(faces.filter((face) => face.any).map((face) => face.mean[c]))) ;
		const out = [], shares = [0.16, 0.3, 0.54];
		for (let stage = 0; stage < 3; stage++) {
			const count = sum(faces.map((face) => face.w * face.h)), index = new Uint32Array(count), rgba = new Uint8Array(count * 4), ends = [];
			let at = 0;
			const put = (o, r, g, b, a) => { index[at] = o; rgba.set([r, g, b, a], at * 4); at++; };
			for (const { rect: [x0, y0], w, h, mean, any } of faces) {
				const base = any ? mean : part, flat = base.map((v, c) => v * 0.55 + part[c] * 0.45), wide = [0, 3, 2][stage];
				const one = (x, y) => {
					const o = (y + y0) * width + x + x0;
					if (data[4 * o + 3] <= CLEAR) return put(o, 0, 0, 0, 0);
					if (stage === 0) return put(o, ...flat, 255);
					if (stage === 2) return put(o, data[4 * o], data[4 * o + 1], data[4 * o + 2], data[4 * o + 3]);
					const q = 4 * ((Math.min(Math.floor(y / 3) * 3 + 1, h - 1) + y0) * width + Math.min(Math.floor(x / 3) * 3 + 1, w - 1) + x0);
					return data[q + 3] > 128 ? put(o, data[q], data[q + 1], data[q + 2], 255) : put(o, ...base, 255);
				};
				if (!wide) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) one(x, y);
				// To and fro along the longer side, as wide as the brush.
				else for (let band = 0, along = Math.max(w, h), across = Math.min(w, h); band * wide < across; band++) for (let k = 0; k < along; k++) for (let b = band * wide; b < Math.min(across, (band + 1) * wide); b++) {
					const a = band % 2 ? along - 1 - k : k;
					if (w >= h) one(a, b); else one(b, a);
				}
				ends.push(at);
			}
			const n = Math.max(3, Math.round(frames * shares[stage])), paces = Array.from({ length: n }, () => Math.exp((this.chance() + this.chance() + this.chance() - 1.5) * 0.9)), whole = sum(paces), cuts = [0];
			let gone = 0;
			for (const pace of paces) { gone += pace / whole; cuts.push(stage === 0 ? ends[Math.min(ends.length, Math.round(gone * ends.length)) - 1] ?? 0 : Math.round(gone * count)); }
			cuts[n] = count;
			out.push({ sheet: s, tool: stage ? 'brush_tool' : 'fill_tool', run: this.runs.length, cuts, st: Array.from({ length: n }, (_, k) => ({ k, n, hold: 1 })) });
			this.runs.push({ index, rgba });
		}
		return out;
	}
	ink() { return this.runs; }
}
function median(list) {
	if (!list.length) return 120;
	const all = list.toSorted((a, b) => a - b);
	return all[all.length >> 1];
}

// ---- the view

/**
 * While work is sped up the view jumps as in a sped-up recording: a turn takes two or three coarse pictures, then it
 * stands still, and small corrections come in between. Only what plays in real time moves smoothly.
 */
function shoot(film, { chance }) {
	const any = (list) => list[Math.floor(chance() * list.length)], sign = () => (chance() < 0.5 ? -1 : 1);
	const between = (from, to, x) => { const turn = ((to.yaw - from.yaw + 540) % 360) - 180; return { yaw: from.yaw + turn * x, pitch: from.pitch + (to.pitch - from.pitch) * x, h: from.h * (to.h / from.h) ** x, middle: mix(from.middle, to.middle, x) }; };
	const first = film.find((step) => step.op === 'look')?.look ?? { yaw: -26, pitch: 12, h: 60, middle: [0, 20, 0] };
	let base = first, now = first, clock = 0, next = 70, back = false;
	const jump = (to) => {
		const turn = Math.abs(((to.yaw - now.yaw + 540) % 360) - 180), zoom = Math.abs(Math.log(to.h / now.h)), far = turn > 50 || zoom > 0.6 || Math.hypot(...sub(to.middle, now.middle)) > now.h * 0.5;
		const from = now, stops = far ? any([[0.3, 0.75, 1.07, 1], [0.42, 0.9, 1], [0.25, 0.8, 1.05, 1]]) : any([[0.55, 1], [0.6, 1.1, 1]]);
		now = to;
		return stops.map((x) => between(from, to, x));
	};
	for (const step of film) {
		if (step.op === 'look') {
			const stops = jump(step.look), frames = Math.max(stops.length + 1, step.st[0].hold), each = Math.max(1, Math.min(3, Math.floor(frames / (stops.length + 1))));
			(base = step.look), (back = false), (next = clock + 45 + chance() * 40);
			// In real time the picture goes on moving, so each frame is drawn anew.
			step.st = step.live ? Array.from({ length: frames }, (_, f) => ({ k: 0, n: 1, hold: 1, cam: f % each === 0 ? stops[f / each] : undefined })) : stops.map((cam, i) => ({ k: 0, n: 1, hold: i < stops.length - 1 ? each : frames - each * (stops.length - 1), cam }));
		} else if (step.orbit) {
			const from = now, n = step.st.length, soft = step.orbit > 180 ? (x) => (x < 0.1 ? 5 * x * x : x > 0.9 ? 0.9 - 5 * (1 - x) ** 2 : x - 0.05) / 0.9 : (x) => ease(Math.min(1, x / 0.9));
			step.st.forEach((state, k) => (state.cam = { ...from, yaw: from.yaw + step.orbit * soft((k + 1) / n) }));
			now = step.st.at(-1).cam;
		} else if (['piece', 'pieces', 'paint', 'keys'].includes(step.op)) {
			let t = clock, waiting = [], due = (step.near ?? []).map((cam, i, all) => ({ cam, at: Math.floor((step.st.length * i) / all.length) }));
			const whole = base;
			for (const state of step.st) {
				if (due.length && state.k >= due[0].at && step.near) {
					(base = due.shift().cam), (back = false);
					waiting = jump(base).flatMap((cam) => [cam, null, null]);
					next = t + 40 + chance() * 40;
				} else if (!waiting.length && t >= next) {
					const paint = step.op === 'paint', round = paint && !back && Math.abs(base.middle[0]) < 3 && chance() < 0.28;
					let to;
					if (back || chance() < 0.3) (to = base), (back = false);
					else if (round) (to = { ...base, yaw: base.yaw + sign() * (130 + chance() * 50) }), (back = true);
					else to = { yaw: base.yaw + sign() * (7 + chance() * (paint ? 26 : 17)), pitch: base.pitch + (chance() - 0.4) * 11, h: base.h * (0.86 + chance() * 0.26), middle: base.middle };
					waiting = jump(to).flatMap((cam) => [cam, null, null]);
					next = t + (back ? 35 + chance() * 25 : 38 + chance() * 62);
				}
				for (let f = 0; f < state.hold; f++) { const cam = waiting.shift(); if (cam && !(f && state.cam && waiting.length)) state.cam = cam; }
				t += state.hold;
			}
			const last = waiting.filter(Boolean).at(-1);
			if (last) step.st.at(-1).cam = last;
			base = whole;
		}
		clock += sum(step.st.map((state) => state.hold));
	}
	return film;
}
export { eyes };
