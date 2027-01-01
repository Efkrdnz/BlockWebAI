// Reads a finished model for the film of how it is built: every piece with its bone, its place in the world and its kind.
// Plain arithmetic without Blockbench, so that it can be tested by itself.

const RAD = Math.PI / 180;
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const round = (value, to = 10) => (Array.isArray(value) ? value.map((one) => round(one, to)) : Math.round(value * to) / to);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Columns of the matrix that Blockbench turns with: x first, then y, then z. */
export function turned([x = 0, y = 0, z = 0]) {
	const [a, b, c, d, e, f] = [Math.cos(x * RAD), Math.sin(x * RAD), Math.cos(y * RAD), Math.sin(y * RAD), Math.cos(z * RAD), Math.sin(z * RAD)];
	return [[c * e, c * f, -d], [b * d * e - a * f, b * d * f + a * e, b * c], [a * d * e + b * f, a * d * f - b * e, a * c]];
}
const apply = (m, v) => [0, 1, 2].map((i) => m[0][i] * v[0] + m[1][i] * v[1] + m[2][i] * v[2]);
const times = (m, n) => n.map((column) => apply(m, column));
const PLAIN = { m: turned([0, 0, 0]), t: [0, 0, 0] };
/** A turn around a point, inside another one. */
const inside = (outer, origin, rotation) => {
	const m = turned(rotation ?? [0, 0, 0]);
	return { m: times(outer.m, m), t: add(outer.t, apply(outer.m, sub(origin, apply(m, origin)))) };
};
const place = (space, v) => add(space.t, apply(space.m, v));

/** Looks around a model: yaw 0 is its front, pitch leans over it. */
export function eyes(yaw, pitch) {
	const [a, b] = [yaw * RAD, pitch * RAD];
	const back = [Math.sin(a) * Math.cos(b), Math.sin(b), -Math.cos(a) * Math.cos(b)];
	const right = [-Math.cos(a), 0, -Math.sin(a)];
	return { back, right, up: cross(back, right) };
}
export function box(points) {
	const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
	for (const p of points) for (let i = 0; i < 3; i++) (low[i] = Math.min(low[i], p[i])), (high[i] = Math.max(high[i], p[i]));
	return { low, high, middle: low.map((v, i) => (v + high[i]) / 2), size: high.map((v, i) => v - low[i]) };
}
export const kindOf = (name) => name.replace(/(_?\d+)+[a-l]{0,2}$|\d+/g, '');

/** @param {any} data a .bbmodel, parsed */
export function read(data) {
	const kept = new Map((data.groups ?? []).map((group) => [group.uuid, group]));
	const bones = [], byId = new Map(), home = new Map();
	const walk = (nodes, parent) => {
		for (const node of nodes ?? []) {
			if (typeof node === 'string') { home.set(node, parent); continue; }
			const group = { ...node, ...kept.get(node.uuid) };
			const bone = { name: group.name, uuid: group.uuid, origin: group.origin ?? [0, 0, 0], rotation: group.rotation ?? [0, 0, 0], parent, order: bones.length, data: group, pieces: [], hidden: group.visibility === false };
			bone.path = parent ? `${parent.path}/${bone.name}` : bone.name;
			bone.space = inside(parent?.space ?? PLAIN, bone.origin, bone.rotation);
			bones.push(bone);
			byId.set(bone.uuid, bone);
			walk(node.children, bone);
		}
	};
	walk(data.outliner, null);
	const pieces = [], others = [];
	(data.elements ?? []).forEach((element, i) => {
		const bone = home.get(element.uuid) ?? null;
		const cube = (element.type ?? 'cube') === 'cube' && element.from && element.to;
		const solid = cube || element.type === 'mesh';
		if (!solid) return others.push({ i, element, bone });
		const space = inside(bone?.space ?? PLAIN, element.origin ?? [0, 0, 0], element.rotation);
		let corners, middle, half, axes = null;
		if (cube) {
			const grow = element.inflate ?? 0;
			const from = element.from.map((v, k) => Math.min(v, element.to[k]) - grow), to = element.to.map((v, k) => Math.max(v, element.from[k]) + grow);
			corners = Array.from({ length: 8 }, (_, n) => place(space, [n & 1 ? to[0] : from[0], n & 2 ? to[1] : from[1], n & 4 ? to[2] : from[2]]));
			middle = place(space, from.map((v, k) => (v + to[k]) / 2));
			half = from.map((v, k) => (to[k] - v) / 2);
			axes = space.m;
		} else {
			corners = Object.values(element.vertices ?? {}).map((v) => place(space, add(v, element.origin ?? [0, 0, 0])));
			if (!corners.length) return others.push({ i, element, bone });
			const around = box(corners);
			[middle, half, axes] = [around.middle, around.size.map((v) => v / 2), PLAIN.m];
		}
		const piece = { n: pieces.length, i, element, cube, name: element.name ?? 'cube', bone, corners, middle, half, axes, key: `${bone?.name ?? ''}/${element.name ?? 'cube'}`, kind: kindOf(element.name ?? 'cube') };
		pieces.push(piece);
		for (let up = bone; up; up = up.parent) up.pieces.push(piece);
	});
	const textures = (data.textures ?? []).map((texture, i) => ({ i, texture, glow: texture.render_mode === 'emissive' || /glow(mask)?\.?/i.test(texture.name ?? '') && (data.textures.length > 1) }));
	const clips = (data.animations ?? []).map((clip) => ({ name: clip.name, length: clip.length, loop: clip.loop, data: clip, bones: Object.keys(clip.animators ?? {}).map((id) => byId.get(id)).filter(Boolean) })).filter((clip) => clip.length > 0 && clip.bones.length);
	return { data, pieces, others, bones, textures, clips, resolution: data.resolution ?? { width: 16, height: 16 }, name: data.name || 'model' };
}

/** "blade/edge_*" are pieces of one bone, "sheath/**" everything in it and below, "rose" the same. */
export function matcher(pattern) {
	const text = String(pattern).trim();
	const make = (glob) => new RegExp(`^${glob.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
	const at = text.lastIndexOf('/');
	if (text === '*' || text === 'all') return () => true;
	if (at < 0 || text.endsWith('/**')) {
		const bone = make(at < 0 ? text : text.slice(0, -3).split('/').pop());
		return (piece) => { for (let up = piece.bone; up; up = up.parent) if (bone.test(up.name)) return true; return at < 0 && bone.test(piece.name); };
	}
	const bone = make(text.slice(0, at).split('/').pop()), name = make(text.slice(at + 1));
	return (piece) => {
		if (bone.test(piece.bone?.name ?? '') && name.test(piece.name)) return true;
		// "shaft/wheel" may also be the bone wheel in the bone shaft, as the list of bones writes it.
		for (let up = piece.bone; up; up = up.parent) if (name.test(up.name) && bone.test(up.parent?.name ?? '')) return !/^\*+$/.test(text.slice(at + 1));
		return false;
	};
}
export function pick(model, patterns) {
	const tests = [patterns ?? []].flat().map(matcher);
	return model.pieces.filter((piece) => tests.some((test) => test(piece)));
}

// ---- what hangs together

/** Do two turned boxes touch, or nearly? */
export function touch(a, b, slack = 0.3) {
	const between = sub(b.middle, a.middle);
	const reach = (axis, one) => Math.abs(dot(axis, one.axes[0])) * one.half[0] + Math.abs(dot(axis, one.axes[1])) * one.half[1] + Math.abs(dot(axis, one.axes[2])) * one.half[2];
	const apart = (axis) => Math.abs(dot(axis, between)) > reach(axis, a) + reach(axis, b) + slack;
	for (const axis of [...a.axes, ...b.axes]) if (apart(axis)) return false;
	for (const x of a.axes) for (const y of b.axes) {
		const axis = cross(x, y), long = Math.hypot(...axis);
		if (long > 1e-3 && apart(axis.map((v) => v / long))) return false;
	}
	return true;
}
/** Everything that touches, as lists of neighbours. */
export function neighbours(boxes, slack = 0.3) {
	const flat = boxes.map((one) => ({ one, reach: Math.hypot(...one.half) })), next = boxes.map(() => []);
	const order = flat.map((_, n) => n).sort((a, b) => boxes[a].middle[1] - flat[a].reach - boxes[b].middle[1] + flat[b].reach);
	for (let x = 0; x < order.length; x++) for (let y = x + 1; y < order.length; y++) {
		const [a, b] = [order[x], order[y]];
		if (boxes[b].middle[1] - flat[b].reach > boxes[a].middle[1] + flat[a].reach + slack) break;
		if (Math.hypot(...sub(boxes[a].middle, boxes[b].middle)) > flat[a].reach + flat[b].reach + slack) continue;
		if (touch(boxes[a], boxes[b], slack)) (next[a].push(b), next[b].push(a));
	}
	return next;
}
/** Numbers the islands: which ones hang together. -1 for what is not there. */
export function islands(next, there) {
	const island = next.map(() => -1);
	let count = 0;
	const sizes = [];
	for (let n = 0; n < next.length; n++) {
		if (!there[n] || island[n] >= 0) continue;
		const heap = [n];
		island[n] = count;
		sizes[count] = 0;
		while (heap.length) {
			const at = heap.pop();
			sizes[count]++;
			for (const other of next[at]) if (there[other] && island[other] < 0) (island[other] = count), heap.push(other);
		}
		count++;
	}
	return { island, sizes };
}
/** Effects that are scaled to nothing at rest, see Stage.open(). */
export const flies = (model, piece) => { for (let up = piece.bone; up; up = up.parent) if (model.flying?.has(up.name)) return true; return false; };
