// A first movement for every heading, worked out from the body alone: how many legs it has, how long they are, what it holds. It costs no question to
// an AI, and everything in it is an arrow, a pose or a turn that can be changed like one that was drawn.
import { Quaternion, Vector3 } from 'three';
import { anglesFor, chainOf, place, restPose } from './body.js';
import { hipsOf } from './compose.js';
import { reachFor } from './reach.js';
import { clean, pace } from './stroke.js';

const SIDE = [-1, 0, 0];
const round = (x) => Math.round(x * 100) / 100;
/** The legs as they stand, from front to back, left before right. */
export function legsOf(body) {
	const at = place(body, restPose(body));
	return body.bones.filter((b) => b.role === 'leg' && b.first).map((b) => {
		const chain = [b.i];
		for (let next; (next = body.bones[chain.at(-1)].children.find((c) => body.bones[c].role === 'leg')) !== undefined;) chain.push(next);
		const foot = chain.at(-1);
		return { chain, foot, side: b.side, hip: at[b.i].p, ankle: at[foot].p, long: at[b.i].p.distanceTo(at[foot].p) };
	}).sort((a, b) => a.hip.z - b.hip.z || a.side - b.side);
}
/** When each leg sets out, as a share of the walk: two legs take turns, four go crosswise, more go in a wave. */
function order(legs) {
	const rows = [];
	for (const leg of legs) { const row = rows.find((r) => Math.abs(r[0].hip.z - leg.hip.z) < leg.long * 0.4); if (row) row.push(leg); else rows.push([leg]); }
	return new Map(rows.flatMap((row, r) => row.map((leg) => [leg, ((leg.side > 0 ? 0.5 : 0) + r * 0.5 + (rows.length === 2 ? 0.06 * r : 0)) % 1])));
}
const named = (body, role, test = () => true) => body.bones.filter((b) => b.role === role && test(b));
const waves = (seconds, list) => list.map(([x, ...v]) => [round(x * seconds), ...v.map(round)]);

function walk(body) {
	const legs = legsOf(body).filter((leg) => leg.chain.length > 1);
	if (!legs.length) return null;
	const long = legs.reduce((sum, leg) => sum + leg.long, 0) / legs.length, seconds = round(Math.max(0.6, Math.min(1.7, 0.42 * Math.sqrt(long)))), starts = order(legs), two = legs.length < 3;
	const strokes = legs.map((leg, n) => {
		const half = leg.long * (two ? 0.4 : 0.34), lift = leg.long * 0.26, points = [];
		for (let k = 0; k <= 40; k++) { const a = (k / 40 - 0.25) * 2 * Math.PI; points.push(new Vector3(leg.ankle.x, leg.ankle.y + Math.max(0, Math.sin(a)) * lift, leg.ankle.z + Math.cos(a) * half)); }
		return { id: `step${n}`, bone: leg.foot, grip: [0, 0, 0], way: clean(points, 81).map((p) => p.toArray().map(round)), along: SIDE, kind: 'swing', start: round(starts.get(leg) * seconds), seconds, reach: 'limb', rounds: 1, weight: 0.5 };
	});
	const hips = hipsOf(body), size = body.size, trunk = named(body, 'trunk', (b) => b.i !== hips && b.parent >= 0), bones = [];
	// Two steps in a round: lowest just after a foot comes down, highest when the other passes by.
	const drop = -long * (two ? 0.085 : 0.05), up = -long * 0.012;
	const bob = waves(seconds, [[0.06, two ? size * 0.012 : 0, drop, 0], [0.31, two ? -size * 0.012 : 0, up + drop * 0.35, 0], [0.56, two ? -size * 0.012 : 0, drop, 0], [0.81, two ? size * 0.012 : 0, up + drop * 0.35, 0]]);
	if (two) {
		bones.push({ bone: body.bones[hips].name, keys: waves(seconds, [[0, -4, 5, 1.5], [0.25, -2.5, 0, 3], [0.5, -4, -5, -1.5], [0.75, -2.5, 0, -3]]) });
		for (const b of trunk.slice(0, 1)) bones.push({ bone: b.name, keys: waves(seconds, [[0.04, -3, -9, -2], [0.29, -1.5, 0, -3], [0.54, -3, 9, 2], [0.79, -1.5, 0, 3]]) });
	} else {
		bones.push({ bone: body.bones[hips].name, keys: waves(seconds, [[0, 1, 1.5, 1.5], [0.25, -1, 0, 0], [0.5, 1, -1.5, -1.5], [0.75, -1, 0, 0]]) });
		for (const b of trunk.slice(0, 1)) bones.push({ bone: b.name, keys: waves(seconds, [[0.08, -1.2, -2, -1.5], [0.33, 1.2, 0, 0], [0.58, -1.2, 2, 1.5], [0.83, 1.2, 0, 0]]) });
	}
	for (const b of named(body, 'arm', (b) => b.first)) {
		// An arm swings against the leg of its side. One that carries something swings less.
		const loaded = chainBelow(body, b.i).some((i) => body.bones[i].role === 'held'), a = loaded ? 9 : 24, way = b.side > 0 ? -1 : 1, late = loaded ? 0.06 : 0.03;
		bones.push({ bone: b.name, keys: waves(seconds, [[late, -a * way, 0, 0], [late + 0.25, 1, 0, 2 * b.side], [late + 0.5, a * way, 0, 0], [late + 0.75, 1, 0, 2 * b.side]]) });
		const low = body.bones[b.i].children.find((c) => body.bones[c].hinge);
		if (low !== undefined) bones.push({ bone: body.bones[low].name, keys: waves(seconds, [[late + 0.08, 8 - 8 * way, 0, 0], [late + 0.33, 7, 0, 0], [late + 0.58, 8 + 8 * way, 0, 0], [late + 0.83, 7, 0, 0]]) });
	}
	tails(body).forEach((b, n) => bones.push({ bone: b.name, keys: waves(seconds, [[0.05 + n * 0.07, 4, 12, 0], [0.3 + n * 0.07, 0, 0, 0], [0.55 + n * 0.07, 4, -12, 0], [0.8 + n * 0.07, 0, 0, 0]]) }));
	const neck = named(body, 'neck')[0];
	if (neck) bones.push({ bone: neck.name, keys: waves(seconds, [[0.1, 2.5, 0, 0], [0.36, -2, 0, 0], [0.6, 2.5, 0, 0], [0.86, -2, 0, 0]]) });
	return { seconds, loop: true, strokes, poses: [], fixes: [], touch: { bones, hips: bob } };
}
/** A tail is moved by the animal itself, not only by the wind: its first three pieces, from the body outwards. */
const tails = (body) => body.bones.filter((b) => /(^|[_ ])tail/i.test(b.name)).slice(0, 3);
function chainBelow(body, i) { return [i, ...body.bones[i].children.flatMap((c) => chainBelow(body, c))]; }

function idle(body) {
	const seconds = 4, hips = hipsOf(body), trunk = named(body, 'trunk', (b) => b.i !== hips && b.parent >= 0), bones = [], long = legsOf(body)[0]?.long ?? body.size * 0.3;
	// Breathing in is quicker than breathing out, and nothing on the body answers at the same moment.
	for (const b of trunk.slice(0, 1)) bones.push({ bone: b.name, keys: waves(seconds, [[0, 0, 0, 0], [0.2, 2.2, 0.6, 0], [0.5, 0.2, 0, 0.3], [0.7, 2, -0.6, 0]]) });
	named(body, 'neck').slice(0, 2).forEach((b, n) => bones.push({ bone: b.name, keys: waves(seconds, [[0.05 + n * 0.04, 0, 0, 0], [0.27 + n * 0.04, -1.6, n ? 3 : 0, 0], [0.55 + n * 0.04, 0.6, n ? 2 : 0, 0], [0.76 + n * 0.04, -1.4, n ? -3 : 0, 0]]) }));
	for (const b of named(body, 'arm', (b) => b.first)) bones.push({ bone: b.name, keys: waves(seconds, [[0.08, 0, 0, 0], [0.3, -1.5, 0, 1.6 * b.side], [0.58, 0.4, 0, 0.2 * b.side], [0.8, -1.2, 0, 1.4 * b.side]]) });
	const two = legsOf(body).length < 3, deep = long * (two ? 0.02 : 0.05);
	if (!two && !trunk.length) bones.push({ bone: body.bones[hips].name, keys: waves(seconds, [[0, 0, 0, 0], [0.22, 0.9, 0, 0.5], [0.5, 0, 0, 0], [0.72, 0.8, 0, -0.5]]) });
	tails(body).forEach((b, n) => bones.push({ bone: b.name, keys: waves(seconds, [[0.1 + n * 0.05, 2, 9, 0], [0.34 + n * 0.05, 0, -3, 0], [0.62 + n * 0.05, 3, -9, 0], [0.86 + n * 0.05, 0, 4, 0]]) }));
	return { seconds, loop: true, strokes: [], poses: [], fixes: [], touch: { bones, hips: waves(seconds, [[0.02, 0, -deep, 0], [0.22, 0, 0, 0], [0.52, 0, -deep * 1.3, 0], [0.72, 0, 0, 0]]) } };
}
/** Thrown back in an instant, back in place slowly. */
function hurt(body) {
	const hips = hipsOf(body), trunk = named(body, 'trunk', (b) => b.i !== hips && b.parent >= 0), bones = [], size = body.size;
	const jolt = (x, y = 0, z = 0, late = 0) => [[0, 0, 0, 0], [0.09 + late, x, y, z], [0.24 + late, x * 0.45, y * 0.6, z * 0.5], [0.6, 0, 0, 0]].map((k) => k.map(round));
	bones.push({ bone: body.bones[hips].name, keys: jolt(8, 4, 0) });
	for (const b of trunk.slice(0, 1)) bones.push({ bone: b.name, keys: jolt(26, 13, 6, 0.01) });
	named(body, 'neck').slice(0, 2).forEach((b, n) => bones.push({ bone: b.name, keys: jolt(n ? -14 : -9, n ? 8 : 0, 0, 0.03) }));
	for (const b of named(body, 'arm', (b) => b.first)) bones.push({ bone: b.name, keys: jolt(-34, 0, 28 * b.side, 0.03) });
	for (const b of named(body, 'jaw')) bones.push({ bone: b.name, keys: jolt(-16, 0, 0, 0.02) });
	return { seconds: 0.6, loop: false, strokes: [], poses: [], fixes: [], touch: { bones, hips: [[0, 0, 0, 0], [0.1, 0, -size * 0.02, size * 0.035], [0.3, 0, -size * 0.012, size * 0.015], [0.6, 0, 0, 0]].map((k) => k.map(round)) } };
}
/** Hit, the knees give way, it falls and stays. On two legs forward onto its front, on more to the side. */
function death(body) {
	const legs = legsOf(body), hips = hipsOf(body), at = place(body, restPose(body)), poses = [], two = legs.length < 3, size = body.size;
	const trunk = named(body, 'trunk', (b) => b.i !== hips && b.parent >= 0), set = (pose, i, x, y = 0, z = 0) => pose.rot.set([x, y, z], i * 3);
	const feet = (pose, share = 1) => { for (const leg of legs) { if (leg.chain.length < 2) continue; const joints = leg.chain.slice(0, -1); reachFor(body, pose, joints, [{ bone: leg.foot, grip: new Vector3(), to: leg.ankle.clone().multiplyScalar(1) }], pose, { steps: 30, ease: 0.01 * share }); const f = place(body, pose); pose.rot.set(anglesFor(body, leg.foot, at[leg.foot].q, f[body.bones[leg.foot].parent].q, [0, 0, 0]), leg.foot * 3); } };
	const arms = (pose, x, z, bend) => { for (const b of named(body, 'arm', (b) => b.first)) { set(pose, b.i, x + 6 * b.side, 0, z * b.side); const low = b.children.find((c) => body.bones[c].hinge); if (low !== undefined) set(pose, low, bend); } };
	const neck = (pose, x, z = 0) => named(body, 'neck').slice(0, 2).forEach((b) => set(pose, b.i, x / 2, 0, z / 2));
	const long = legs[0]?.long ?? size * 0.3, add = (t, pose, hold = 0) => poses.push({ id: `fall${poses.length}`, title: 'ready', t, hold, marks: null, pose, stay: false });

	const struck = restPose(body);
	struck.pos.set([0, -long * 0.08, size * 0.05], hips * 3); set(struck, hips, 8); if (trunk[0]) set(struck, trunk[0].i, 16, 8); neck(struck, 24); arms(struck, -18, 16, 10); feet(struck); add(0.22, struck);
	const bent = restPose(body);
	bent.pos.set([0, -long * 0.5, -size * 0.02], hips * 3); set(bent, hips, two ? -12 : -4, 0, two ? 0 : 6); if (trunk[0]) set(bent, trunk[0].i, two ? -22 : -5, -6); neck(bent, -30); arms(bent, 24, 8, 12); for (const b of named(body, 'held')) set(bent, b.i, -62); feet(bent); add(0.75, bent);

	// Lying: turned as a whole, and as deep as its body is thick.
	const lying = restPose(body);
	if (two) { set(lying, hips, -84, 0, 4); if (trunk[0]) set(lying, trunk[0].i, -4, 0, 3); neck(lying, 74, 22); arms(lying, 128, 26, 24); legs.forEach((leg, n) => leg.chain.forEach((i, c) => set(lying, i, c === 0 ? (n ? 10 : -4) : c === leg.chain.length - 1 ? -50 : n ? -24 : -6, 0, c ? 0 : 7 * leg.side))); }
	else { set(lying, hips, 0, 4, 86); neck(lying, 6, 16); legs.forEach((leg, n) => leg.chain.forEach((i, c) => set(lying, i, c ? 0 : (n % 2 ? 14 : -10), 0, c ? 0 : leg.side < 0 ? 3 : -12))); }
	// What it held lies flat beside it.
	for (const b of named(body, 'held', (b) => b.box)) {
		const f = place(body, lying), long = [0, 1, 2].map((d) => b.box[1][d] - b.box[0][d]), d = long.indexOf(Math.max(...long)), way = b.box[0][d] + b.box[1][d] > 2 * b.origin[d] ? 1 : -1, axis = new Vector3().setComponent(d, way).applyQuaternion(f[b.i].q), flat = two ? new Vector3(0.55 * (b.side || 1), 0, -0.84) : axis.clone().setY(0);
		if (flat.length() > 0.05) lying.rot.set(anglesFor(body, b.i, new Quaternion().setFromUnitVectors(axis, flat.normalize()).multiply(f[b.i].q), f[b.parent].q, [0, 0, 0]), b.i * 3);
	}
	const settle = (pose) => {
		const frames = place(body, pose), corner = new Vector3(), lows = body.bones.filter((b) => b.box && !['loose', 'held'].includes(b.role)).flatMap((b) => [0, 1, 2, 3, 4, 5, 6, 7].map((c) => corner.set(...[0, 1, 2].map((d) => b.box[(c >> d) & 1][d] - b.origin[d])).applyMatrix4(frames[b.i].m).y)).sort((a, b) => a - b);
		// A beak or an elbow may sink in a little. That is better than a body that floats on it.
		pose.pos[hips * 3 + 1] += size * 0.012 - lows[Math.floor(lows.length * 0.06)];
	};
	lying.pos.set([0, 0, two ? -size * 0.12 : 0], hips * 3); settle(lying);
	const bounce = { rot: lying.rot.slice(), pos: lying.pos.slice() };
	bounce.pos[hips * 3 + 1] += size * 0.03; if (two) { bounce.rot[hips * 3] += 5; neck(bounce, 80, 18); } else bounce.rot[hips * 3 + 2] -= 5;
	add(1.28, lying); poses.at(-1).fall = true; add(1.44, bounce); add(1.66, { rot: lying.rot.slice(), pos: lying.pos.slice() }); poses.at(-1).stay = true;
	return { seconds: 2.2, loop: false, strokes: [], poses, fixes: [], touch: null, fall: true };
}
/** One blow with what it holds, a bite where there are no arms. */
function attack(body) {
	const at = place(body, restPose(body)), size = body.size, held = named(body, 'held', (b) => b.box)[0];
	const hand = named(body, 'arm', (b) => b.end && b.side > 0)[0] ?? named(body, 'arm').at(-1), head = named(body, 'neck').at(-1), bone = held ?? hand ?? head;
	if (!bone) return null;
	const far = bone.box ? [0, 1, 2].map((d) => (bone === head ? (d === 2 ? bone.box[0][2] : (bone.box[0][d] + bone.box[1][d]) / 2) : bone === held && d === 1 ? [bone.box[0][1], bone.box[1][1]].sort((a, b) => Math.abs(b - bone.origin[1]) - Math.abs(a - bone.origin[1]))[0] * 0.88 + bone.origin[1] * 0.12 : d === 1 && bone === hand ? bone.box[0][1] + 1 : bone.origin[d])) : bone.origin;
	const start = new Vector3(...far).sub(new Vector3(...bone.origin)).applyQuaternion(at[bone.i].q.clone()).add(at[bone.i].p), grip = start.clone().applyMatrix4(at[bone.i].m.clone().invert());
	const chain = chainOf(body, bone.i, 'limb'), root = at[chain.at(-1)].p, arm = at[bone.i].p.distanceTo(root), full = arm + start.distanceTo(at[bone.i].p), rest = start.distanceTo(root), from = Math.atan2(start.y - root.y, -(start.z - root.z));
	const points = [];
	if (bone === head) for (const [z, y] of [[0, 0], [0.35, 0.25], [0.6, 0.4], [0.2, 0.25], [-0.5, -0.2], [-0.8, -0.45]]) points.push(start.clone().add(new Vector3(0, y * size * 0.18, z * size * 0.18)));
	else {
		// Back and up behind the shoulder, over the top, down in front. Measured as an angle around the shoulder, 0 is straight ahead.
		const up = [from, from + (2.55 - from) * 0.4, from + (2.55 - from) * 0.8, 2.55, 2.2, 1.5, 0.75, 0.05, -0.5];
		const wide = [rest, rest + (full * 0.8 - rest) * 0.3, rest + (full * 0.8 - rest) * 0.7, full * 0.78, full * 0.84, full * 0.9, full * 0.94, full * 0.94, full * 0.9];
		up.forEach((a, n) => points.push(new Vector3(start.x * (n > 5 ? 0.6 : 1), Math.max(root.y + Math.sin(a) * wide[n], 0.5), root.z - Math.cos(a) * wide[n])));
		points[0].copy(start);
	}
	const curve = []; for (let k = 0; k < points.length - 1; k++) for (let f = 0; f < 12; f++) { const P = (n) => points[Math.max(0, Math.min(points.length - 1, n))], t = f / 12; curve.push(new Vector3(...['x', 'y', 'z'].map((d) => 0.5 * (2 * P(k)[d] + (P(k + 1)[d] - P(k - 1)[d]) * t + (2 * P(k - 1)[d] - 5 * P(k)[d] + 4 * P(k + 1)[d] - P(k + 2)[d]) * t * t + (3 * P(k)[d] - P(k - 1)[d] - 3 * P(k + 1)[d] + P(k + 2)[d]) * t ** 3)))); }
	curve.push(points.at(-1));
	const seconds = round(Math.max(0.9, Math.min(2, 0.24 * Math.sqrt(size))));
	const way = clean(curve), kind = { weight: held ? 0.7 : 0.5, back: true }, hips = hipsOf(body);
	let touch = null;
	if (bone === head) {
		// Without hands it jumps at it: the whole body draws back and shoots forward, on feet that stay where they are.
		const beat = pace('hit', way, { seconds, ...kind }), at = (t) => round(0.05 + t);
		touch = { bones: [...named(body, 'jaw').map((b) => ({ bone: b.name, keys: [[0, 0, 0, 0], [at(beat.up * 0.6), -4, 0, 0], [at(beat.up), -34, 0, 0], [at(beat.land), 0, 0, 0]] })), { bone: body.bones[hips].name, keys: [[0, 0, 0, 0], [at(beat.up * 0.8), 5, 0, 0], [at(beat.land), -5, 0, 0], [at(beat.land + 0.15), -3, 0, 0]] }], hips: [[0, 0, 0, 0], [at(beat.up * 0.8), 0, -size * 0.05, size * 0.06], [at(beat.land), 0, -size * 0.04, -size * 0.14], [at(beat.land + 0.15), 0, -size * 0.03, -size * 0.1]].map((k) => k.map(round)) };
	}
	return { seconds: round(seconds + 0.2), loop: false, strokes: [{ id: 'blow', bone: bone.i, grip: grip.toArray().map(round), way: way.map((p) => p.toArray().map(round)), along: null, kind: 'hit', start: 0.05, seconds, reach: bone === head ? 'limb' : 'body', ...kind }], poses: [], fixes: [], touch };
}
const READY = { idle, walk, attack, hurt, death };
/** @returns a clip to begin with, or null when this body has nothing to do it with */
export const ready = (body, heading) => READY[heading]?.(body) ?? null;
