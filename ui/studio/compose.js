// Puts a clip together from what was drawn. Exactly: the way of the gripped point, the time it takes, feet that stay where they stand, cloth that lags.
// Only taste comes from outside (`feel`): how heavy the thing is and what the rest of the body does with it.
import { Quaternion, Vector3 } from 'three';
import { anglesFor, chainOf, copyPose, place, restPose } from './body.js';
import { reachFor } from './reach.js';
import { closed, glide, length, on, pace } from './stroke.js';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

/** A smooth curve through values at times, without swinging past them (monotone cubic). */
function through(times, values) {
	const n = times.length, slope = [], m = [];
	for (let i = 0; i < n - 1; i++) slope.push((values[i + 1] - values[i]) / (times[i + 1] - times[i]));
	for (let i = 0; i < n; i++) {
		const a = slope[i - 1] ?? 0, b = slope[i] ?? 0;
		m.push(i === 0 || i === n - 1 || a * b <= 0 ? 0 : (2 * a * b) / (a + b));
	}
	return (t) => {
		if (t <= times[0]) return values[0];
		if (t >= times[n - 1]) return values[n - 1];
		let i = 0;
		while (times[i + 1] < t) i++;
		const h = times[i + 1] - times[i], x = (t - times[i]) / h, y = x * x, z = y * x;
		return (2 * z - 3 * y + 1) * values[i] + (z - 2 * y + x) * h * m[i] + (3 * y - 2 * z) * values[i + 1] + (z - y) * h * m[i + 1];
	};
}
const depth = (body, i) => { let n = 0; for (; i >= 0; i = body.bones[i].parent) n++; return n; };

/** Poses on the timeline, with smooth ways between. What lies further out arrives a little later. */
function base(body, { length: seconds, loop, poses = [], under }, frames, fps) {
	// A movement that is there already lies underneath, and what is drawn comes on top.
	if (under) return Array.from({ length: frames }, (_, j) => copyPose(poseAt(under, (j / fps) * (under.seconds / seconds))));
	const all = Array.from({ length: frames }, () => restPose(body));
	if (!poses.length) return all;
	const keys = [...poses].sort((a, b) => a.t - b.t);
	if (loop && keys.length > 1) { if (keys[0].t > 0.01) keys.unshift({ t: keys.at(-1).t - seconds, pose: keys.at(-1).pose }); keys.push({ t: keys.find((k) => k.t >= 0).t + seconds, pose: keys.find((k) => k.t >= 0).pose }); }
	else if (!loop) { if (keys[0].t > 0.05) keys.unshift({ t: 0, pose: restPose(body) }); if (!keys.at(-1).stay && keys.at(-1).t < seconds - 0.05) keys.push({ t: seconds, pose: restPose(body) }); }
	const times = keys.map((k) => k.t);
	// What falls gets faster and faster until it lands.
	const fall = (t) => { const n = keys.findIndex((k, i) => i && t < k.t && t >= keys[i - 1].t); if (n < 0 || !keys[n].fall) return t; const a = keys[n - 1].t, h = keys[n].t - a; return a + h * ((t - a) / h) ** 1.5; };
	for (const part of ['rot', 'pos']) for (let c = 0; c < body.count * 3; c++) {
		const values = keys.map((k) => k.pose[part][c]);
		if (values.every((v) => Math.abs(v) < 1e-6)) continue;
		const smooth = times.length > 1 ? through(times, values) : () => values[0], f = body.bones[Math.floor(c / 3)].role === 'trunk' ? (t) => smooth(fall(t)) : smooth, late = loop ? 0 : 0.018 * (depth(body, Math.floor(c / 3)) - 2);
		for (let j = 0; j < frames; j++) all[j][part][c] = f(Math.max(times[0], j / fps - Math.max(0, late)));
	}
	return all;
}

/**
 * The drawn way as one smooth bend of the joints, worked out step by step along the line and not along time: so a fast blow takes the same way
 * as a slow one. What is out of reach becomes the nearest the body can do; `short` says how far that is from the line at most.
 */
function follow(body, origin, chain, { bone, grip, along, way }) {
	const from = -0.3, to = 1.15, count = 146, pose = copyPose(origin), list = [];
	const s = (k) => from + ((to - from) * k) / (count - 1), zero = Math.round((-from / (to - from)) * (count - 1));
	const like = copyPose(origin), held = body.bones.filter((b) => b.box && (b.i === bone || (chain.includes(b.i) && b.role !== 'trunk')));
	const corners = held.flatMap((b) => [0, 1, 2, 3, 4, 5, 6, 7].map((c) => ({ i: b.i, at: new Vector3(...[0, 1, 2].map((d) => b.box[(c >> d) & 1][d] - b.origin[d])) })));
	const p = new Vector3(), low = (by) => { const frames = place(body, pose); return corners.filter(({ i, at }) => p.copy(at).applyMatrix4(frames[i].m).y < by).map(({ i, at }) => ({ bone: i, grip: at, weight: 1.5, to: at.clone().applyMatrix4(frames[i].m).setY(Math.max(floor + 0.3, 0)) })); };
	pose.rot.set(origin.rot);
	const floor = Math.min(0, ...corners.map(({ i, at }) => { const frames = place(body, pose); return p.copy(at).applyMatrix4(frames[i].m).y; }));
	const solve = (k) => {
		// Each step stays close to the one before, with a light pull towards where the body stood: no limb flips over on the way.
		for (const i of chain) for (let d = 0; d < 3; d++) like.rot[i * 3 + d] = origin.rot[i * 3 + d] * 0.1 + pose.rot[i * 3 + d] * 0.9;
		const goal = { bone, grip, to: on(way, s(k)), along };
		reachFor(body, pose, chain, [goal], like, { steps: 8, ease: 0.03 });
		// The floor is hard: what would go through it lies on it.
		for (let turn = 0, under; turn < 4 && (under = low(floor - 0.2)).length; turn++) reachFor(body, pose, chain, [goal, ...under], like, { steps: 4, ease: 0.03 });
		list[k] = chain.flatMap((i) => [...pose.rot.slice(i * 3, i * 3 + 3)]);
	};
	for (let k = zero; k < count; k++) solve(k);
	pose.rot.set(origin.rot);
	for (let k = zero - 1; k >= 0; k--) solve(k);
	// Corners where a joint meets its end are rounded off.
	let round = list;
	for (let pass = 0; pass < 2; pass++) round = round.map((_, k) => round[k].map((_, c) => { let sum = 0, w = 0; for (let j = -4; j <= 4; j++) { const v = round[k + j]?.[c]; if (v === undefined) continue; const g = Math.exp(-j * j / 8); sum += g * v; w += g; } return sum / w; }));
	// The stroke begins exactly where the body is.
	const gap = round[zero].map((v, c) => origin.rot[chain[Math.floor(c / 3)] * 3 + (c % 3)] - v);
	round = round.map((v, k) => v.map((x, c) => x + gap[c] * Math.exp(-(((k - zero) / 8) ** 2))));
	const real = round.map((angles) => { chain.forEach((i, c) => pose.rot.set(angles.slice(c * 3, c * 3 + 3), i * 3)); return grip.clone().applyMatrix4(place(body, pose)[bone].m); });
	let short = 0;
	for (let k = zero; s(k) <= 1; k++) { const miss = on(way, s(k)).sub(real[k]); if (along) miss.addScaledVector(along, -miss.dot(along)); short = Math.max(short, miss.length()); }
	const spot = (x) => { const k = clamp((x - from) / (to - from)) * (count - 1), i = Math.min(Math.floor(k), count - 2); return [i, k - i]; };
	return {
		short, real: real.filter((_, k) => k >= zero && s(k) <= 1.0001),
		angles: (x) => { const [i, f] = spot(x); return round[i].map((v, c) => v + (round[i + 1][c] - v) * f); },
		point: (x) => { const [i, f] = spot(x); return real[i].clone().lerp(real[i + 1], f); },
	};
}

/** What the rest of the body does when nobody has said anything else. The AI's answer replaces it. */
export function guess(body, stroke) {
	const side = body.bones[stroke.bone].side || 1, hit = stroke.kind === 'hit', turns = [];
	const free = body.bones.find((b) => b.role === 'arm' && b.first && b.side === -side);
	if (free && hit && stroke.reach === 'body') turns.push({ bone: free.name, at: 'top', turn: [32, 0, 22 * side] }, { bone: free.name, at: 'hit', turn: [-34, 0, 26 * side] });
	return { weight: body.bones[stroke.bone].role === 'held' ? 0.75 : 0.5, sink: hit ? 0.045 : 0.012, turns };
}

export function compose(body, clip, { fps = 60 } = {}) {
	const { length: seconds, loop = false, strokes = [], fixes = [] } = clip;
	const frames = Math.round(seconds * fps) + 1, all = base(body, clip, frames, fps), before = all.map(copyPose);
	const shape = (t) => (loop ? ((t % seconds) + seconds) % seconds : t), report = [], drawn = new Set();

	// What the rest of the body does goes in first. A line that was drawn is worked out on top of it and stays as it is.
	for (const touch of [clip.touch, clip.help]) if (touch) lay(body, all, touch, { fps, loop, seconds });
	for (const stroke of [...strokes].sort((a, b) => a.start - b.start)) {
		const feel = { ...guess(body, stroke), ...stroke.feel }, list = body.bones;
		const beat = pace(stroke.kind, stroke.way, { seconds: stroke.seconds, back: stroke.back ?? !loop, weight: feel.weight, drawn: stroke.pen, rounds: stroke.rounds ?? 1 });
		const first = Math.round(stroke.start * fps), count = Math.round(stroke.seconds * fps);
		const chain = chainOf(body, stroke.bone, stroke.reach), limb = chain.filter((i) => list[i].role !== 'trunk' || i === stroke.bone), trunk = chain.filter((i) => !limb.includes(i));
		chain.forEach((i) => drawn.add(i));
		if (stroke.kind === 'swing' && loop && list[stroke.bone].end && list[stroke.bone].role === 'leg' && closed(stroke.way)) {
			const stride = step(body, all, stroke, { first, count, before });
			report.push({ stroke, stride, off: 0, short: 0, real: stroke.way, of: length(stroke.way), hit: null, chain });
			continue;
		}
		const grip = new Vector3(...stroke.grip), index = (j) => (loop ? (((first + j) % (frames - 1)) + frames - 1) % (frames - 1) : first + j);
		const inside = (j) => index(j) >= 0 && index(j) < frames;
		const origin = all[clamp(first, 0, frames - 1)], start = place(body, origin), shift = grip.clone().applyMatrix4(start[stroke.bone].m).sub(stroke.way[0]);
		const along = stroke.along && new Vector3(...stroke.along), curve = follow(body, origin, chain, { bone: stroke.bone, grip, along, way: stroke.way.map((p) => p.clone().add(shift)) });
		const target = (t) => curve.point(beat.at(t));

		// 1. How far the trunk comes along. It sets out a little before the hand: the blow comes from the hips.
		if (trunk.length) {
			const turns = [], lead = Math.round((0.03 + 0.05 * feel.weight) * fps);
			for (let j = 0; j <= count; j++) {
				const angles = curve.angles(beat.at(j / fps)), hold = beat.hold(j / fps);
				turns.push(trunk.flatMap((i) => [0, 1, 2].map((d) => (angles[chain.indexOf(i) * 3 + d] - origin.rot[i * 3 + d]) * hold)));
			}
			const soft = (j, c) => { let s = 0, w = 0; for (let k = -4; k <= 4; k++) { const g = Math.exp(-k * k / 8); s += g * (turns[j + k]?.[c] ?? (beat.loops ? turns[(j + k + count) % count][c] : 0)); w += g; } return s / w; };
			const ahead = (x, c) => { const i = Math.floor(x), f = x - i, a = soft(i, c); return f ? a + (soft(Math.min(i + 1, count), c) - a) * f : a; };
			const push = target(beat.hit ?? count / fps / 2).sub(target(0)).setY(0).clampLength(0, 1).multiplyScalar(body.size * 0.03 * (beat.hit ? 1 : 0.4));
			const hips = trunk.at(-1);
			for (let j = beat.loops ? 0 : -lead; j <= count; j++) {
				if (!inside(j) || (beat.loops && j === count)) continue;
				// By the moment it lands, body and hand are together again.
				const early = beat.hit ? lead * (1 - glide((j / fps - beat.up + 0.1) / (beat.land - beat.up + 0.1))) : lead, at = clamp(j + early, 0, count), pose = all[index(j)];
				trunk.forEach((i, c) => [0, 1, 2].forEach((d) => (pose.rot[i * 3 + d] += ahead(beat.loops ? (j + lead) % count : at, c * 3 + d))));
				const t = (j + early) / fps, down = beat.hit ? glide((t - beat.up) / (beat.land - beat.up)) * (1 - glide((t - beat.land - 0.12) / (stroke.seconds - beat.land - 0.12))) : Math.sin(Math.PI * clamp(t / stroke.seconds)) ** 2;
				const rise = beat.hit ? glide(t / beat.up) * (1 - glide((t - beat.up) / (beat.land - beat.up))) : 0;
				pose.pos[hips * 3 + 1] += -body.size * feel.sink * (down + 0.45 * rise);
				pose.pos[hips * 3] += push.x * (down - 0.5 * rise); pose.pos[hips * 3 + 2] += push.z * (down - 0.5 * rise);
			}
		}
		// 2. What else joins in, at the moments of the stroke.
		const moments = { top: beat.up ?? stroke.seconds * 0.4, hit: beat.land ?? stroke.seconds * 0.6, end: stroke.seconds * 0.95 };
		const groups = Map.groupBy ? Map.groupBy(feel.turns ?? [], (turn) => turn.bone) : (feel.turns ?? []).reduce((m, turn) => m.set(turn.bone, [...(m.get(turn.bone) ?? []), turn]), new Map());
		for (const [name, turns] of groups) {
			const i = body.find(name);
			if (i < 0 || limb.includes(i)) continue;
			const keys = [{ t: 0, turn: [0, 0, 0] }, ...turns.map((turn) => ({ t: moments[turn.at] + 0.03, turn: turn.turn })), { t: stroke.seconds, turn: stroke.back === false ? turns.at(-1).turn : [0, 0, 0] }].sort((a, b) => a.t - b.t);
			for (let d = 0; d < 3; d++) { const f = through(keys.map((k) => k.t), keys.map((k) => k.turn[d])); for (let j = 0; j <= count; j++) if (inside(j)) all[index(j)].rot[i * 3 + d] += f(j / fps); }
		}
		// 3. The limb itself: whatever the trunk does, the gripped point stays on the line.
		// Found twice: an arm that is nearly straight can bend two ways and would flicker between them. So the first round only tells
		// what has to be put right, that is made smooth over time, and the second round starts from there and hardly has to move.
		let frame, off = 0;
		const turnsIn = (i) => [0, 1, 2].map((d) => i * 3 + d), slots = limb.flatMap(turnsIn), round = [], needed = [];
		for (let j = 0; j <= count; j++) {
			if (!inside(j) || (beat.loops && j === count)) { round.push(null); needed.push(null); continue; }
			const now = all[index(j)], near = copyPose(now), angles = curve.angles(beat.at(j / fps));
			for (const i of limb) turnsIn(i).forEach((k, d) => (near.rot[k] = now.rot[k] + angles[chain.indexOf(i) * 3 + d] - origin.rot[k]));
			const pose = copyPose(near);
			if (needed[j - 1]) slots.forEach((k, c) => (pose.rot[k] += needed[j - 1][c] * 0.92));
			reachFor(body, pose, limb, [{ bone: stroke.bone, grip, to: target(j / fps) }], near, { steps: 16, ease: 0.014 });
			round.push({ now, near }); needed.push(slots.map((k) => pose.rot[k] - near.rot[k]));
		}
		const wide = Math.max(1, 0.05 * fps), calm = (j, c) => {
			let sum = 0, all = 0;
			for (let n = -Math.ceil(wide * 2.5); n <= wide * 2.5; n++) { const one = needed[beat.loops ? (j + n + count) % count : j + n]; if (one) { const g = Math.exp(-n * n / (2 * wide * wide)); sum += g * one[c]; all += g; } }
			return sum / all;
		};
		for (let j = 0; j <= count; j++) {
			if (!round[j]) continue;
			const { now, near } = round[j], t = j / fps, hold = beat.hold(t), pose = copyPose(near);
			slots.forEach((k, c) => (near.rot[k] = pose.rot[k] = near.rot[k] + calm(j, c)));
			reachFor(body, pose, limb, [{ bone: stroke.bone, grip, to: target(t) }], near, { steps: 16, ease: 0.05 });
			if (hold > 0.999) off = Math.max(off, grip.clone().applyMatrix4((frame = place(body, pose, frame))[stroke.bone].m).distanceTo(target(t)));
			for (const k of slots) now.rot[k] += (pose.rot[k] - now.rot[k]) * hold;
		}
		if (stroke.back === false && !loop) for (let j = first + count + 1; j < frames; j++) for (const i of chain) all[j].rot.set(all[first + count].rot.slice(i * 3, i * 3 + 3), i * 3);
		report.push({ stroke, off, short: curve.short, real: curve.real, of: length(stroke.way), hit: beat.hit === null ? null : stroke.start + beat.hit, chain });
	}
	if (clip.fall) lift(body, all, { fps, loop });
	for (const fix of fixes) amend(body, all, fix, { fps, loop, seconds });
	gaze(body, all, before, drawn);
	if (!clip.fall) stand(body, all, before, drawn, loop);
	if (!clip.under || strokes.length || fixes.length) hang(body, all, { fps, loop, fall: clip.fall, soft: clip.under ? 0 : clip.soft });
	if (loop) all[frames - 1] = copyPose(all[0]);
	return { fps, frames: all, seconds, loop, report, shape };
}

/** A body that goes down does not go through the floor. */
function lift(body, all) {
	const hips = hipsOf(body), corners = cornersOf(body, (b) => !['loose', 'held'].includes(b.role)), p = new Vector3();
	let frames;
	const deep = all.map((pose) => { frames = place(body, pose, frames); return Math.min(...corners.map(({ i, at }) => p.copy(at).applyMatrix4(frames[i].m).y)); }), floor = Math.min(0, deep[0]);
	const need = deep.map((y) => Math.max(0, floor - y)), most = need.map((_, j) => Math.max(...need.slice(Math.max(0, j - 3), j + 4)));
	all.forEach((pose, j) => { let sum = 0, w = 0; for (let k = -3; k <= 3; k++) { const v = most[clamp(j + k, 0, most.length - 1)], g = Math.exp(-k * k / 5); sum += v * g; w += g; } pose.pos[hips * 3 + 1] += sum / w; });
}
/** All corners of the boxes around bones, as points of their bone. */
export const cornersOf = (body, test) => body.bones.filter((b) => b.box && test(b)).flatMap((b) => [0, 1, 2, 3, 4, 5, 6, 7].map((c) => ({ i: b.i, at: new Vector3(...[0, 1, 2].map((d) => b.box[(c >> d) & 1][d] - b.origin[d])) })));

/** Turns of single bones and shifts of the hips, as smooth curves through a few moments. `touch`: { bones: [{ bone, keys: [[t, x, y, z]] }], hips: [[t, x, y, z]] } */
function lay(body, all, { bones = [], hips = [] }, { fps, loop, seconds }) {
	const curves = (given) => {
		const keys = given.map(([t, ...v]) => [clamp(t, 0, seconds), ...v.map(Number)]).filter((k) => k.every(Number.isFinite)).sort((a, b) => a[0] - b[0]);
		if (!keys.length) return null;
		if (loop) {
			const inside = keys.filter((k, n) => k[0] < seconds - 1e-3 && !(n && k[0] - keys[n - 1][0] < 1e-3));
			const round = [-1, 0, 1].flatMap((lap) => inside.map(([t, ...v]) => [t + lap * seconds, ...v]));
			return [1, 2, 3].map((d) => wave(round.map((k) => k[0]), round.map((k) => k[d])));
		}
		if (keys[0][0] > 0.02) keys.unshift([0, 0, 0, 0]);
		if (keys.at(-1)[0] < seconds - 0.02) keys.push([seconds, 0, 0, 0]);
		return [1, 2, 3].map((d) => through(keys.map((k) => k[0]), keys.map((k) => k[d])));
	};
	const write = (given, i, part) => { const f = curves(given); if (f && i >= 0) all.forEach((pose, j) => f.forEach((one, d) => (pose[part][i * 3 + d] += one(j / fps)))); };
	for (const { bone, keys } of bones) write(keys, typeof bone === 'number' ? bone : body.find(bone), 'rot');
	write(hips, hipsOf(body), 'pos');
}
/** Through values that go up and down for ever, with their own slope at each: nothing stops at a turning point for longer than it has to. */
function wave(times, values) {
	const m = values.map((v, i) => (i && i < values.length - 1 ? (values[i + 1] - values[i - 1]) / (times[i + 1] - times[i - 1]) : 0));
	return (t) => {
		let i = 0;
		while (i < times.length - 2 && times[i + 1] < t) i++;
		const h = times[i + 1] - times[i] || 1, x = (t - times[i]) / h, y = x * x, z = y * x;
		return (2 * z - 3 * y + 1) * values[i] + (z - 2 * y + x) * h * m[i] + (3 * y - 2 * z) * values[i + 1] + (z - y) * h * m[i + 1];
	};
}
/** The bone that carries the body: the topmost one of the trunk that something hangs on besides the next. */
export const hipsOf = (body) => (body.bones.find((b) => b.role === 'trunk' && b.children.some((c) => body.bones[c].role === 'leg')) ?? body.bones.find((b) => b.role === 'trunk' && b.parent >= 0) ?? body.bones.find((b) => b.role === 'trunk') ?? { i: 0 }).i;

/**
 * A ring drawn at a foot is a step. Its lower side is the ground: there the foot goes back with the same speed all the time, because the world under it
 * does, and keeps its sole flat. The rest of the ring is the way through the air, where the heel comes up first and the toes come down last.
 */
function step(body, all, stroke, { first, count, before }) {
	const { bone } = stroke, chain = chainOf(body, bone, 'limb'), joints = chain.slice(1), zero = new Vector3(), rounds = stroke.rounds ?? 1;
	const still = place(body, before[0]), home = still[bone].p.clone(), way = stroke.way.map((p) => p.clone().sub(stroke.way[0]));
	const low = Math.min(...way.map((p) => p.y)), high = Math.max(...way.map((p) => p.y)), tall = Math.max(high - low, 0.01);
	// The ends of the lower side: where the foot comes down and where it leaves. It walks forward, to north.
	const down = way.filter((p) => p.y < low + tall * 0.35), front = down.reduce((a, b) => (b.z < a.z ? b : a)), rear = down.reduce((a, b) => (b.z > a.z ? b : a));
	const on = clamp(stroke.ground ?? 0.58, 0.4, 0.8), lift = Math.min(tall, body.size * 0.35);
	const long = rear.z - front.z, aside = (front.x + rear.x) / 2;
	const at = (x) => {
		x -= Math.floor(x);
		if (x < on) return { z: front.z + long * (x / on), y: 0, tip: -8 * glide((0.16 - x) / 0.16) + 22 * glide((x - on + 0.2) / 0.2) };
		const a = (x - on) / (1 - on), e = a * a * (3 - 2 * a);
		// It leaves and arrives with the speed of the ground, so that nothing jerks where the two meet.
		const pull = (long / on) * (1 - on), slow = a * (1 - a) * (1 - a) * pull - a * a * (1 - a) * pull;
		return { z: rear.z - long * e + slow, y: lift * Math.sin(Math.PI * a) ** 1.3 * (1.15 - 0.3 * a), tip: 22 * (1 - glide(a / 0.55)) - 8 * glide((a - 0.5) / 0.5) };
	};
	// The foot rolls: over the heel when it comes down, over the toes when it leaves. The corner it rolls over is what moves with the ground.
	const box = cornersOf(body, (b) => b.i === bone), bottom = [...box].sort((a, b) => a.at.clone().applyQuaternion(still[bone].q).y - b.at.clone().applyQuaternion(still[bone].q).y).slice(0, 4).map((c) => c.at.clone().applyQuaternion(still[bone].q)).sort((a, b) => a.z - b.z);
	const hip = joints.at(-1), leg = joints.reduce((sum, i, c) => sum + still[i].p.distanceTo(still[c ? joints[c - 1] : bone].p), 0);
	const like = restPose(body);
	let frames, kept = null;
	const size = all.length - 1;
	for (let lap = 0; lap < 2; lap++) for (let j = 0; j < size; j++) {
		const pose = all[(first + j) % size], { z, y, tip } = at((j / count) * rounds), to = new Vector3(home.x + aside, home.y + y, home.z + z), turn = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (-tip * Math.PI) / 180);
		if (bottom.length) { const over = tip > 0 ? bottom[0] : bottom.at(-1); to.add(over).sub(over.clone().applyQuaternion(turn)); }
		// A leg never gets quite straight: the knee would snap.
		frames = place(body, pose, frames);
		const far = to.clone().sub(frames[hip].p), d = far.length(), a = leg * 0.93, most = leg * 0.985;
		if (d > a) to.copy(frames[hip].p).addScaledVector(far, (a + (most - a) * (1 - Math.exp(-(d - a) / (most - a)))) / d);
		joints.forEach((i, c) => { if (kept) pose.rot.set(kept[c], i * 3); for (let d = 0; d < 3; d++) like.rot[i * 3 + d] = before[0].rot[i * 3 + d] * 0.25 + pose.rot[i * 3 + d] * 0.75; });
		for (const i of joints) if (body.bones[i].hinge && pose.rot[i * 3] * body.bones[i].hinge < 4) pose.rot[i * 3] = 8 * body.bones[i].hinge;
		reachFor(body, pose, joints, [{ bone, grip: zero, to }], like, { steps: kept ? 14 : 40, ease: 0.003 });
		kept = joints.map((i) => pose.rot.slice(i * 3, i * 3 + 3));
		frames = place(body, pose, frames);
		const sole = turn.multiply(still[bone].q);
		pose.rot.set(anglesFor(body, bone, sole, frames[body.bones[bone].parent].q, pose.rot.slice(bone * 3, bone * 3 + 3)), bone * 3);
	}
	// How far the ground goes by in the whole loop. So the game can walk it as fast as the creature really moves.
	return (long / on) * rounds;
}

/** A correction drawn on a stopped moment: full there, gone a little before and after. No other bone is touched. */
function amend(body, all, { bone, grip, to, along, t, spread = 0.25, reach = 'limb' }, { fps, loop, seconds }) {
	const at = clamp(Math.round(t * fps), 0, all.length - 1), chain = chainOf(body, bone, reach), pose = copyPose(all[at]);
	reachFor(body, pose, chain, [{ bone, grip: new Vector3(...grip), to: new Vector3(...to), along: along && new Vector3(...along) }], all[at], { steps: 30, ease: 0.008 });
	all.forEach((now, j) => {
		let far = Math.abs(j / fps - t);
		if (loop) far = Math.min(far, seconds - far);
		const much = 1 - glide(far / spread);
		if (much > 0) for (const i of chain) for (let d = 0; d < 3; d++) now.rot[i * 3 + d] += (pose.rot[i * 3 + d] - all[at].rot[i * 3 + d]) * (j === at ? 0 : much);
	});
	for (const i of chain) all[at].rot.set(pose.rot.slice(i * 3, i * 3 + 3), i * 3);
}

/** The head goes with the body only in part: eyes stay on what they look at. */
function gaze(body, all, before, drawn) {
	const head = body.bones.filter((b) => b.role === 'neck' && !b.children.some((c) => body.bones[c].role === 'neck')).filter((b) => !drawn.has(b.i));
	if (!head.length) return;
	let a, b;
	all.forEach((pose, j) => {
		a = place(body, pose, a); b = place(body, before[j], b);
		for (const { i, parent } of head) {
			const want = a[i].q.clone().slerp(b[i].q, 0.65);
			pose.rot.set(anglesFor(body, i, want, a[parent].q, pose.rot.slice(i * 3, i * 3 + 3)), i * 3);
		}
	});
}
/** Feet nobody has drawn on stay where they stood, however the hips move. */
function stand(body, all, before, drawn, loop) {
	const legs = body.bones.filter((b) => b.role === 'leg' && b.first && !drawn.has(b.i)).map((b) => {
		const chain = [b.i];
		for (let next; (next = body.bones[chain.at(-1)].children.find((c) => body.bones[c].role === 'leg')) !== undefined;) chain.push(next);
		return chain;
	});
	const zero = new Vector3();
	let a, b;
	for (const chain of legs) {
		const foot = chain.at(-1), joints = chain.length > 1 ? chain.slice(0, -1) : chain;
		const like = restPose(body);
		let kept = null;
		all.forEach((pose, j) => {
			a = place(body, pose, a); b = place(body, before[j], b);
			if (a[foot].p.distanceTo(b[foot].p) < 1e-4 && a[foot].q.angleTo(b[foot].q) < 1e-4) { kept = null; return; }
			if (kept) joints.forEach((i, c) => pose.rot.set(kept[c], i * 3));
			for (const i of joints) for (let d = 0; d < 3; d++) like.rot[i * 3 + d] = before[j].rot[i * 3 + d] * 0.2 + pose.rot[i * 3 + d] * 0.8;
			// A leg that is quite straight does not know which way to bend.
			for (const i of joints) if (body.bones[i].hinge && pose.rot[i * 3] * body.bones[i].hinge < 4 && a[foot].p.distanceTo(a[joints[0]].p) > b[foot].p.distanceTo(a[joints[0]].p)) pose.rot[i * 3] = 5 * body.bones[i].hinge;
			reachFor(body, pose, joints, [{ bone: foot, grip: zero, to: b[foot].p.clone() }], like, { steps: kept ? 8 : 20, ease: 0.015 });
			kept = joints.map((i) => pose.rot.slice(i * 3, i * 3 + 3));
		});
		// A leg that was quite straight bends all at once. That is spread over a few moments, and the sole is laid flat afterwards.
		const was = all.map((pose) => joints.map((i) => Array.from(pose.rot.slice(i * 3, i * 3 + 3)))), last = all.length - 1;
		if (!was.some((one, j) => one.some((v, c) => v.some((x, d) => Math.abs(x - before[j].rot[joints[c] * 3 + d]) > 1e-4)))) continue;
		all.forEach((pose, j) => {
			joints.forEach((i, c) => { for (let d = 0; d < 3; d++) { let sum = 0, w = 0; for (let k = -4; k <= 4; k++) { const n = loop ? (((j + k) % last) + last) % last : clamp(j + k, 0, last), g = Math.exp((-k * k) / 5); sum += was[n][c][d] * g; w += g; } pose.rot[i * 3 + d] = sum / w; } });
			if (chain.length > 1) { a = place(body, pose, a); b = place(body, before[j], b); pose.rot.set(anglesFor(body, foot, b[foot].q, a[body.bones[foot].parent].q, [0, 0, 0]), foot * 3); }
		});
	}
}
/** Cloth, ears, tails and chains: every loose piece is a weight on a spring that is dragged along by what it hangs on. */
function hang(body, all, { fps, loop, soft = 1, fall = false }) {
	const loose = body.bones.filter((b) => b.role === 'loose' && b.box);
	if (!loose.length || !soft) return;
	const fine = 4, dt = 1 / (fps * fine), frames = all.length, run = loop ? (frames - 1) * 3 : frames;
	const state = loose.map((bone) => {
		const middle = new Vector3(...[0, 1, 2].map((d) => (bone.box[0][d] + bone.box[1][d]) / 2 - bone.origin[d]));
		const far = bone.box[0].map((_, d) => (Math.abs(bone.box[0][d] - bone.origin[d]) > Math.abs(bone.box[1][d] - bone.origin[d]) ? bone.box[0][d] : bone.box[1][d]) - bone.origin[d]);
		const tip = new Vector3(...far).add(middle).multiplyScalar(0.5);
		if (tip.length() < 1) tip.set(0, -2, 0);
		const long = tip.length() / body.size;
		return { bone, tip, x: null, v: new Vector3(), w: (2 * Math.PI * clamp(0.55 / Math.sqrt(long), 1.1, 3.6)) / Math.sqrt(soft) };
	});
	let at;
	const want = new Vector3(), from = new Vector3(), to = new Vector3(), turn = new Quaternion();
	for (let j = 0; j < run; j++) {
		const k = loop ? j % (frames - 1) : j, pose = copyPose(all[k]), write = !loop || j >= (frames - 1) * 2;
		at = place(body, pose, at);
		for (const s of state) {
			const { i, parent } = s.bone;
			// What hangs on a lagging piece starts from where that one is now.
			const up = at[parent];
			at = place(body, pose, at);
			want.copy(s.tip).applyMatrix4(at[i].m);
			if (!s.x) s.x = want.clone(), (s.goal = want.clone());
			for (let f = 1; f <= fine; f++) {
				from.lerpVectors(s.goal, want, f / fine).sub(s.x);
				// Who falls takes the cloth down along: it trails a moment, and then it lies down instead of standing up like a flag.
				const high = fall && from.y < 0 ? 1 : 0;
				s.v.addScaledVector(from.clampLength(0, body.size * 0.22), s.w * s.w * (1 + 0.8 * high) * dt).multiplyScalar(Math.exp(-2 * (fall ? 0.8 : 0.42) * s.w * dt));
				s.x.addScaledVector(s.v, dt);
			}
			s.goal.copy(want);
			from.copy(want).sub(at[i].p).normalize(); to.copy(s.x).sub(at[i].p).normalize();
			turn.setFromUnitVectors(from, to);
			// Cloth swings out, it does not turn over.
			const wide = 2 * Math.acos(clamp(Math.abs(turn.w)));
			if (wide > 0.5) turn.slerp(new Quaternion(), 1 - (0.5 + 0.55 * Math.tanh((wide - 0.5) / 0.55)) / wide);
			s.near = anglesFor(body, i, turn.multiply(at[i].q.clone()), up.q, s.near ?? pose.rot.slice(i * 3, i * 3 + 3));
			pose.rot.set(s.near, i * 3);
			if (write) (s.out ??= [])[k] ??= s.near.slice();
		}
	}
	for (const s of state) s.out.forEach((angles, k) => all[k].rot.set(angles, s.bone.i * 3));
}

/** The pose at a moment, between two worked out ones. */
export function poseAt(made, t) {
	const x = clamp(made.loop ? (((t % made.seconds) + made.seconds) % made.seconds) * made.fps : t * made.fps, 0, made.frames.length - 1), i = Math.floor(x), f = x - i;
	const a = made.frames[i], b = made.frames[Math.min(i + 1, made.frames.length - 1)];
	return f ? { rot: a.rot.map((v, c) => v + (b.rot[c] - v) * f), pos: a.pos.map((v, c) => v + (b.pos[c] - v) * f) } : a;
}
