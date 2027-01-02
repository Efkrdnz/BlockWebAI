// A movement as the studio holds it: plain values only, so that it can be kept, undone and written down. Bones have their numbers while it is worked
// on and their names when it is put away, so that it still fits when the model has been changed since.
import { CatmullRomCurve3, Vector3 } from 'three';
import { twin } from './body.js';
import { compose, guess } from './compose.js';
import { poseFrom } from './likeness.js';
import { mirrored } from './stroke.js';
import { clipOf, isOld } from './view.js';

/** The movements every creature needs, with the names the game files go by. */
export const HEADINGS = { idle: 'misc.idle', walk: 'move.walk', attack: 'attack.strike', hurt: 'misc.hurt', death: 'misc.death' };
const MEANS = { idle: /idle|stand/, walk: /walk(?!.*(start|stop|end))|^(move|run)$/, attack: /attack|strike|slam|bite|swing/, hurt: /hurt|damage/, death: /death|die/ };
const ONCE = { hurt: 1, death: 1, attack: 1 };
const tidy = (x) => Math.round(x * 1000) / 1000 || 0;
const V = (a) => new Vector3(...a);

export const fresh = (id, more = {}) => ({ id, heading: null, name: '', seconds: 1.4, loop: false, strokes: [], poses: [], fixes: [], touch: null, help: null, helped: false, fall: false, under: false, changed: false, ...more });
export const empty = (clip) => !clip.under && !clip.strokes.length && !clip.poses.length && !clip.fixes.length && !clip.touch;

/** The same movement gives the same print, whatever program has written it down since. */
export function printOf(animation) {
	const all = Object.values(animation.animators ?? {}).filter((one) => one.type !== 'effect').map((one) => `${one.name}:${(one.keyframes ?? []).map((k) => `${k.channel[0]}${k.time.toFixed(2)}${['x', 'y', 'z'].map((a) => (parseFloat(k.data_points[0]?.[a]) || 0).toFixed(1).replace('-0.0', '0.0'))}`).sort().join()}`).sort().join(';');
	let h = 5381;
	for (let i = 0; i < all.length; i++) h = (h * 33 + all.charCodeAt(i)) % 4294967291;
	return `${h.toString(36)}-${all.length.toString(36)}`;
}

/** The movements of a model, each with the drawings it came from where they are known. */
export function clipsOf(body, model, sketches = {}) {
	const taken = new Set(), clips = [], list = model.animations ?? [];
	const made = (animation, heading, id) => {
		const known = sketches[printOf(animation)];
		return { ...fresh(id, { heading, name: animation.name, seconds: clipOf(body, { ...animation, animators: {} }).seconds, loop: animation.loop === 'loop', under: true, animation }), ...(known ? { ...unpack(body, known), animation: known.animation ?? null, was: animation } : { was: animation }) };
	};
	for (const [heading, name] of Object.entries(HEADINGS)) {
		const found = list.find((one) => !taken.has(one) && MEANS[heading].test(one.name.split('.').at(-1).toLowerCase())) ?? list.find((one) => !taken.has(one) && MEANS[heading].test(one.name.toLowerCase()));
		if (found) taken.add(found);
		clips.push(found ? made(found, heading, heading) : fresh(heading, { heading, name, loop: !ONCE[heading], seconds: heading === 'idle' ? 4 : 1.4 }));
	}
	return [...clips, ...list.filter((one) => !taken.has(one)).map((one, i) => made(one, null, `own${i}`))];
}

/** Worked out: every moment of it. `under`: the movement of the model that lies below the drawings. */
export function work(body, clip, model) {
	const whole = (s) => clip.loop && s.kind === 'swing';
	const strokes = clip.strokes.flatMap((s) => {
		const one = { ...s, way: s.way.map(V), seconds: whole(s) ? clip.seconds : Math.min(s.seconds, clip.seconds), start: whole(s) ? s.start : Math.min(s.start, clip.seconds), back: clip.loop ? true : s.back };
		const feel = guess(body, one);
		one.feel = { ...feel, weight: s.weight, turns: clip.helped ? [] : feel.turns };
		const pair = s.twin ? twin(body, s.bone) : -1;
		return pair < 0 ? [one] : [one, { ...mirrored(one, pair), start: clip.loop ? (s.start + clip.seconds / 2 / (whole(s) ? s.rounds : 1)) % clip.seconds : s.start, feel: { ...one.feel, turns: [] } }];
	});
	const poses = clip.poses.flatMap((p) => {
		if (!p.pose) { const { pose } = poseFrom(body, p.marks, { yaw: p.yaw }); p.pose = { rot: Array.from(pose.rot, tidy), pos: Array.from(pose.pos, tidy) }; }
		const one = { t: p.t, fall: p.fall, stay: p.stay, pose: { rot: Float64Array.from(p.pose.rot), pos: Float64Array.from(p.pose.pos) } };
		return p.hold > 0.02 ? [{ ...one, stay: false }, { ...one, fall: false, t: Math.min(clip.seconds, p.t + p.hold) }] : [one];
	});
	const under = clip.under && clip.animation ? clipOf(body, clip.animation, { old: isOld(model) }) : null;
	return Object.assign(compose(body, { length: clip.seconds, loop: clip.loop, strokes, poses, fixes: clip.fixes, touch: clip.touch, help: clip.helped ? clip.help : null, fall: clip.fall, under }), { stays: clip.was?.loop === 'hold' || clip.poses.some((p) => p.stay) || clip.strokes.some((s) => !clip.loop && s.back === false) });
}

const poseOut = (body, pose) => Object.fromEntries(body.bones.flatMap((b) => { const v = ['rot', 'pos'].map((part) => Array.from(pose[part].slice(b.i * 3, b.i * 3 + 3), tidy)); return v.flat().some(Boolean) ? [[b.name, v]] : []; }));
function poseIn(body, kept) {
	const pose = { rot: Array(body.count * 3).fill(0), pos: Array(body.count * 3).fill(0) };
	for (const [name, [rot, pos]] of Object.entries(kept)) { const i = body.find(name); if (i >= 0) for (let d = 0; d < 3; d++) pose.rot[i * 3 + d] = rot[d], pose.pos[i * 3 + d] = pos[d]; }
	return pose;
}
const named = (body) => ({ bone, ...rest }) => ({ ...rest, bone: body.bones[bone].name });
export function pack(body, { id, was, changed, ...clip }) {
	return {
		...clip,
		strokes: clip.strokes.map(named(body)).map((s) => ({ ...s, way: s.way.filter((_, i) => i % 4 === 0 || s.way.length < 40).map((p) => p.map(tidy)), pen: s.pen?.filter((_, i, all) => i % 3 === 0 || i === all.length - 1).map((p) => ({ t: tidy(p.t), s: tidy(p.s) })) })),
		poses: clip.poses.map(({ pose, marks, ...rest }) => ({ ...rest, marks: marks?.map(named(body)) ?? null, pose: pose ? poseOut(body, pose) : null })),
		fixes: clip.fixes.map(named(body)),
	};
}
/** What belongs to a bone that is gone is left out. Ready-made starts (ready.js) come in the same way. */
export function unpack(body, kept) {
	const find = (one) => ({ ...one, bone: typeof one.bone === 'number' ? one.bone : body.find(one.bone) }), there = (one) => one.bone >= 0;
	return {
		...kept,
		strokes: (kept.strokes ?? []).map(find).filter(there).map((s) => ({ ...s, way: (s.way.length < 3 ? s.way.map(V) : new CatmullRomCurve3(s.way.map(V)).getPoints(160)).map((p) => p.toArray()) })),
		poses: (kept.poses ?? []).map(({ pose, marks, ...rest }) => ({ ...rest, marks: marks?.map(find).filter(there) ?? null, pose: !pose ? null : pose.rot ? { rot: Array.from(pose.rot), pos: Array.from(pose.pos) } : poseIn(body, pose) })),
		fixes: (kept.fixes ?? []).map(find).filter(there),
	};
}

/** What the AI needs to know about a movement, in words. */
export function inWords(body, clip, made, heading) {
	const at = (x) => x.toFixed(2), kinds = { soft: 'starts and ends gently', hit: 'a blow: winds up, strikes fast, comes back', swing: 'goes there and back again and again', shake: 'trembles', pace: 'at the pace it was drawn' };
	const lines = clip.strokes.map((s) => {
		const from = s.way[0], to = s.way.at(-1), go = [0, 1, 2].map((d) => Math.round(to[d] - from[d])), r = made.report.find((q) => q.stroke.id === s.id);
		return `- ${body.bones[s.bone].name}: ${kinds[s.kind]}, ${clip.loop && s.kind === 'swing' ? 'all the time' : `from ${at(s.start)} s to ${at(s.start + s.seconds)} s`}${r?.hit ? `, it lands at ${at(r.hit)} s` : ''}. From its start to its end it goes ${go[0]} px to the creature's right, ${go[1]} up, ${go[2]} back (negative is forward).`;
	});
	return `The movement: ${heading}${clip.loop ? ', repeating' : ''}, ${at(clip.seconds)} s. The creature is ${Math.round(body.size)} px tall.\nDrawn so far:\n${lines.join('\n') || '- nothing but poses'}${clip.poses.length ? `\nPoses at ${clip.poses.map((p) => `${at(p.t)} s`).join(', ')}.` : ''}`;
}
