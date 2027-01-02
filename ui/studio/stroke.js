// A drawn line becomes a way through space and a pace along it.
import { Vector3 } from 'three';

/** Kinds of movement, one colour each. */
export const KINDS = {
	soft: { colour: '#5cc8ff', seconds: 1.0 },
	hit: { colour: '#ff5a4d', seconds: 1.5 },
	swing: { colour: '#ffce3a', seconds: 1.6 },
	shake: { colour: '#c58bff', seconds: 0.9 },
	pace: { colour: '#f3f4f1', seconds: 1.2 },
};
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
/** From standing to standing with no jolt (minimum jerk). */
export const glide = (x) => ((x = clamp(x)), x * x * x * (10 + x * (6 * x - 15)));

/** Even steps along the line, the tremble of the hand taken out, both ends kept. */
export function clean(points, count = 161, calm = 0.018) {
	const lengths = [0];
	for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + points[i].distanceTo(points[i - 1]));
	const total = lengths.at(-1);
	if (!total) return Array.from({ length: count }, () => points[0].clone());
	let even = [], k = 1;
	for (let i = 0; i < count; i++) {
		const at = (total * i) / (count - 1);
		while (k < points.length - 1 && lengths[k] < at) k++;
		even.push(points[k - 1].clone().lerp(points[k], clamp((at - lengths[k - 1]) / (lengths[k] - lengths[k - 1] || 1))));
	}
	const radius = Math.max(1, Math.round(calm * count));
	for (let round = 0; round < 3; round++) even = even.map((point, i) => {
		const r = Math.min(radius, i, count - 1 - i), sum = new Vector3();
		for (let j = -r; j <= r; j++) sum.add(even[i + j]);
		return sum.divideScalar(2 * r + 1);
	});
	return even;
}
export const closed = (way) => way[0].distanceTo(way.at(-1)) < 0.16 * length(way);
export const length = (way) => way.reduce((sum, p, i) => sum + (i ? p.distanceTo(way[i - 1]) : 0), 0);
/** A point on the way; before its start and after its end it goes straight on. */
export function on(way, s) {
	const last = way.length - 1, x = s * last;
	if (x <= 0) return way[0].clone().addScaledVector(way[0].clone().sub(way[3]), -x / 3);
	if (x >= last) return way[last].clone().addScaledVector(way[last].clone().sub(way[last - 3]), (x - last) / 3);
	const i = Math.floor(x);
	return way[i].clone().lerp(way[Math.min(i + 1, last)], x - i);
}
/** Where a blow stops winding up and begins to fall: the place farthest from where it lands. 0 if the line is the blow alone. */
export function turning(way) {
	const end = way.at(-1), far = way.map((p) => p.distanceTo(end));
	const top = far.indexOf(Math.max(...far));
	return far[top] > far[0] * 1.06 && top > way.length * 0.08 ? top / (way.length - 1) : 0;
}

/**
 * The pace along the way: `at(t)` gives the place on it (0 to 1, a little beyond at the ends), `hold(t)` how much the line has the say (1) or the
 * body goes back to where it was (0). Times in seconds from the start of the stroke.
 */
export function pace(kind, way, { seconds, back = true, weight = 0.5, drawn, rounds = 1 }) {
	const T = seconds;
	if (kind === 'swing') {
		const circle = closed(way);
		return { at: (t) => (circle ? (t / T) * rounds - Math.floor((t / T) * rounds + 1e-9) : 0.5 - 0.5 * Math.cos((2 * Math.PI * rounds * t) / T)), hold: () => 1, hit: null, loops: true };
	}
	if (kind === 'shake') {
		const beats = Math.max(2, Math.round(T * 9));
		return { at: (t) => 0.5 * Math.sin((2 * Math.PI * beats * t) / T) * Math.sin(Math.PI * clamp(t / T)) ** 0.6, hold: () => 1, hit: null };
	}
	const rest = back ? 0.34 : 0;
	if (kind === 'hit') {
		const top = turning(way);
		// Heavy things wind up longer, fall harder and take longer to come back.
		const blow = Math.min(0.2 * T, 0.13 + 0.1 * weight), still = (0.1 + 0.06 * weight) * T, up = T * (1 - rest) - blow - still, land = up + blow;
		const before = top ? 0 : -0.16 - 0.1 * weight, past = 0.035 + 0.03 * (1 - weight);
		return {
			hit: land, up, land,
			at(t) {
				if (t <= up) {
					// It hangs for a moment at the top: most of the way is done early, the last bit creeps.
					const x = clamp(t / up), e = glide(Math.min(1, x / 0.8)) * 0.94 + 0.06 * glide(clamp((x - 0.35) / 0.65));
					return (top || before) * e;
				}
				const from = top || before;
				if (t <= land) return from + (1 - from) * ((t - up) / blow) ** 2.4;
				const x = t - land, slow = 1 / (0.045 + 0.02 * weight);
				return 1 + past * 2.718 * (x * slow) * Math.exp(-x * slow);
			},
			hold: (t) => (rest ? 1 - glide((t - land - still) / (T - land - still)) : 1),
		};
	}
	const go = T * (1 - rest);
	if (kind === 'pace' && drawn) {
		const end = drawn.at(-1).t || 1;
		return { hit: null, at: (t) => { const x = clamp(t / go) * end; let i = 1; while (i < drawn.length - 1 && drawn[i].t < x) i++; const a = drawn[i - 1], b = drawn[i]; return a.s + (b.s - a.s) * clamp((x - a.t) / (b.t - a.t || 1)); }, hold: (t) => (rest ? 1 - glide((t - go) / (T - go)) : 1) };
	}
	return { hit: null, at: (t) => glide(t / go), hold: (t) => (rest ? 1 - glide((t - go) / (T - go)) : 1) };
}

/** The same movement on the other side of the body. */
export const mirrored = (stroke, bone) => ({ ...stroke, bone, grip: [-stroke.grip[0], stroke.grip[1], stroke.grip[2]], way: stroke.way.map((p) => new Vector3(-p.x, p.y, p.z)), along: stroke.along && [-stroke.along[0], stroke.along[1], stroke.along[2]] });
