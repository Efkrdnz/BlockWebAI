// The exact half of the animation studio: what was drawn is what moves, and nothing else does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { chainOf, makeBody, place, restPose, twin } from '../ui/studio/body.js';
import { compose, cornersOf } from '../ui/studio/compose.js';
import { animationOf } from '../ui/studio/keys.js';
import { joints, poseFrom, sight } from '../ui/studio/likeness.js';
import { ready } from '../ui/studio/ready.js';
import { clipsOf, fresh, HEADINGS, pack, printOf, unpack, work } from '../ui/studio/sketch.js';
import { clean, turning } from '../ui/studio/stroke.js';
import { clipOf } from '../ui/studio/view.js';

const bone = (name, parent, origin, from, to, rest = [0, 0, 0]) => ({ name, uuid: name, parent, origin, rest, box: from && [from, to] });
/** A plain creature on two legs with a cloak and a club. */
const troll = () => makeBody([
	bone('root', -1, [0, 0, 0]), bone('body', 0, [0, 20, 0], [-6, 18, -3], [6, 24, 3]), bone('chest', 1, [0, 24, 0], [-8, 24, -4], [8, 38, 4]), bone('head', 2, [0, 38, 0], [-4, 38, -5], [4, 46, 3]),
	...['left', 'right'].flatMap((side, k) => { const s = k ? 1 : -1, at = 4 + k * 3; return [bone(`${side}_arm`, 2, [10 * s, 36, 0], [10 * s - 2, 24, -2], [10 * s + 2, 38, 2]), bone(`${side}_forearm`, at, [10 * s, 25, 0], [10 * s - 2, 14, -2], [10 * s + 2, 25, 2], [12, 0, 0]), bone(`${side}_hand`, at + 1, [10 * s, 14, 0], [10 * s - 2, 10, -2], [10 * s + 2, 14, 2])]; }),
	bone('club', 9, [10, 12, 0], [9, 4, -1], [11, 44, 1]),
	...['left', 'right'].flatMap((side, k) => { const s = k ? 1 : -1, at = 11 + k * 3; return [bone(`${side}_leg`, 1, [4 * s, 20, 0], [4 * s - 2, 10, -2], [4 * s + 2, 20, 2]), bone(`${side}_shin`, at, [4 * s, 10, 0], [4 * s - 2, 2, -2], [4 * s + 2, 10, 2]), bone(`${side}_foot`, at + 1, [4 * s, 2, 0], [4 * s - 2, 0, -5], [4 * s + 2, 2, 2])]; }),
	bone('cloak', 2, [0, 37, 4], [-7, 12, 4], [7, 37, 5]),
]);
const body = troll(), look = sight(90), rest = place(body, restPose(body));
const draw = (name, from, steps, more) => { const i = body.find(name), a = new Vector3(...from); return { bone: i, grip: a.clone().applyMatrix4(rest[i].m.clone().invert()).toArray(), way: clean(steps.map(([x, y]) => a.clone().addScaledVector(look.right, x).addScaledVector(look.up, y))), along: look.along.toArray(), start: 0.1, seconds: 1.4, reach: 'body', kind: 'hit', ...more }; };
const blow = draw('club', [10, 42, 0], [[0, 0], [-14, 2], [-24, 8], [-18, 24], [0, 32], [20, 24], [32, 4], [32, -28]]);

test('parts are known for what they are', () => {
	assert.equal(body.bones[body.find('left_forearm')].role, 'arm', 'a forearm is not an ear');
	assert.equal(body.bones[body.find('cloak')].role, 'loose');
	assert.deepEqual(chainOf(body, body.find('club'), 'body').map((i) => body.bones[i].name), ['club', 'right_hand', 'right_forearm', 'right_arm', 'chest', 'body']);
	assert.equal(twin(body, body.find('left_hand')), body.find('right_hand'));
});
test('the gripped point follows the line, within a hundredth of its length', () => {
	const { report: [r] } = compose(body, { length: 1.7, strokes: [blow] });
	assert.ok(r.off < 0.01 * r.of, `off by ${r.off} of ${r.of}`);
	assert.ok(r.short < 0.05 * r.of, `short by ${r.short}`);
	assert.ok(turning(blow.way) > 0.2 && turning(blow.way) < 0.6);
});
test('feet stay where they stand and nothing held goes through the floor', () => {
	const { frames } = compose(body, { length: 1.7, strokes: [blow] }), foot = body.find('left_foot'), club = body.find('club');
	for (const pose of frames) {
		const at = place(body, pose);
		assert.ok(at[foot].p.distanceTo(rest[foot].p) < 0.4, `foot slid ${at[foot].p.distanceTo(rest[foot].p)}`);
		assert.ok(new Vector3(0, 32, 0).applyMatrix4(at[club].m).y > -1.5);
	}
});
test('a loop ends as it begins, cloth included', () => {
	const { frames } = compose(body, { length: 1.2, loop: true, strokes: [draw('head', [0, 42, -4], [[0, 0], [1, -4], [0, -7]], { kind: 'swing', start: 0, seconds: 1.2, reach: 'limb' })] });
	const [first, last, near] = [frames[0], frames.at(-1), frames.at(-2)];
	first.rot.forEach((v, i) => { assert.equal(v, last.rot[i]); assert.ok(Math.abs(v - near.rot[i]) < 3); });
});
test('a correction changes that limb around that moment and nothing else', () => {
	const clip = { length: 1.7, strokes: [blow] }, before = compose(body, clip).frames, hand = body.find('left_hand'), at = 54, to = place(body, before[at])[hand].p.clone().add(new Vector3(0, 5, -3));
	const after = compose(body, { ...clip, fixes: [{ bone: hand, grip: [0, 0, 0], to: to.toArray(), t: at / 60, spread: 0.2 }] }).frames, limb = chainOf(body, hand, 'limb');
	after.forEach((pose, j) => pose.rot.forEach((v, c) => { if (!limb.includes(Math.floor(c / 3)) || Math.abs(j - at) > 12) assert.equal(v, before[j].rot[c]); }));
	assert.ok(place(body, after[at])[hand].p.distanceTo(to) < 0.5);
});
test('a pose comes back out of its own picture', () => {
	// Bend the creature, look at it from the side, hand in only where its joints lie in the picture.
	const bent = restPose(body), set = (name, x) => (bent.rot[body.find(name) * 3] = x);
	set('chest', -25); set('right_arm', 80); set('right_forearm', 30); set('left_arm', -30); set('right_leg', 30); set('right_shin', -40);
	const seen = place(body, bent), marks = joints(body).map((j) => { const p = new Vector3(...j.grip).applyMatrix4(seen[j.bone].m); return { ...j, x: p.dot(look.right) * 7 + 300, y: 500 - p.y * 7 }; });
	const { miss } = poseFrom(body, marks, { yaw: 90 });
	assert.ok(miss < 6, `${miss} degrees`);
});

/** Something on four legs, each with a knee. */
function animal() {
	const bones = [['body', null, [0, 11, 0], [[-3, 8, -8], [3, 15, 8]]], ['neck', 'body', [0, 13, -8], [[-2, 11, -11], [2, 16, -7]]], ['head', 'neck', [0, 14, -11], [[-3, 12, -16], [3, 18, -10]]], ['jaw', 'head', [0, 13, -15], [[-1, 12, -20], [1, 14, -16]]], ['tail', 'body', [0, 14, 8], [[-1, 6, 8], [1, 14, 10]]]];
	for (const [z, row] of [[-6, 'front'], [6, 'back']]) for (const [x, side] of [[-2, 'left'], [2, 'right']]) bones.push([`${side}_${row}_leg`, 'body', [x, 9, z], [[x - 1, 5, z - 1], [x + 1, 10, z + 1]]], [`${side}_${row}_shin`, `${side}_${row}_leg`, [x, 5, z], [[x - 1, 1.5, z - 1], [x + 1, 5, z + 1]]], [`${side}_${row}_paw`, `${side}_${row}_shin`, [x, 1.5, z], [[x - 1, 0, z - 2], [x + 1, 1.5, z + 1]]]);
	return makeBody(bones.map(([name, parent, origin, box]) => ({ name, uuid: name, parent: bones.findIndex(([other]) => other === parent), origin, rest: [0, 0, 0], box })));
}
test('ready-made movements fit two legs and four, and no foot goes through the floor', () => {
	for (const body of [troll(), animal()]) for (const heading of Object.keys(HEADINGS)) {
		const given = ready(body, heading), clip = { ...fresh(heading), ...unpack(body, given) }, made = work(body, clip, {}), feet = cornersOf(body, (b) => b.role === 'leg' && b.end), p = new Vector3();
		const floor = Math.min(...feet.map(({ i, at }) => p.copy(at).applyMatrix4(place(body, restPose(body))[i].m).y));
		for (const pose of made.frames) {
			assert.ok(pose.rot.every(Number.isFinite), heading);
			const at = place(body, pose), low = Math.min(...feet.map(({ i, at: corner }) => p.copy(corner).applyMatrix4(at[i].m).y));
			if (heading !== 'death') assert.ok(low > floor - body.size * 0.02, `${heading}: ${low}`);
		}
		if (clip.loop) assert.deepEqual(made.frames.at(-1), made.frames[0]);
		if (heading === 'death') assert.ok(made.stays);
		// It comes back from the file as it was, and from the notes as well.
		let n = 0;
		const back = clipOf(body, animationOf(body, made, { name: HEADINGS[heading], loop: clip.loop, id: () => `k${n++}` }));
		const off = (other, most) => made.frames.forEach((pose, j) => pose.rot.forEach((angle, c) => assert.ok(Math.abs(angle - other.frames[j].rot[c]) < most, `${heading} ${j} ${c}`)));
		off(back, 0.35);
		// The notes round a little, and an arm that is nearly straight answers that with more than a little. What counts is where the parts are.
		const again = work(body, { ...fresh(heading), ...unpack(body, JSON.parse(JSON.stringify(pack(body, clip)))) }, {});
		const apart = made.frames.flatMap((pose, j) => { const b = place(body, again.frames[j]); return place(body, pose).map(({ p }, i) => p.distanceTo(b[i].p) / body.size); });
		assert.ok(Math.max(...apart) < 0.15 && apart.reduce((a, b) => a + b) / apart.length < 0.005, `${heading} ${Math.max(...apart)}`);
		// Nothing flickers: from one picture to the next no joint changes its speed by much.
		for (let j = 2; j < made.frames.length; j++) body.bones.forEach((bone, i) => bone.role !== 'loose' && [0, 1, 2].forEach((d) => { const [x, y, z] = [j, j - 1, j - 2].map((q) => made.frames[q].rot[i * 3 + d]); assert.ok(Math.abs(x - 2 * y + z) < 15, `${heading} ${j} ${bone.name} ${x - 2 * y + z}`); }));
	}
});
test('a walk says how far it goes, and a changed copy of a movement is told from the one that was drawn', () => {
	const body = animal(), clip = { ...fresh('walk'), ...unpack(body, ready(body, 'walk')) }, made = work(body, clip, {}), id = () => 'k';
	const walk = animationOf(body, made, { name: 'move.walk', loop: true, id });
	assert.ok(walk.blockwebai.stride > 4 && walk.blockwebai.stride < 20, walk.blockwebai.stride);
	const sketches = { [printOf(walk)]: pack(body, clip) }, known = (animation) => clipsOf(body, { animations: [animation] }, sketches).find(({ heading }) => heading === 'walk');
	assert.deepEqual([known(walk).under, known(walk).strokes.length], [false, 4]);
	const other = structuredClone(walk);
	Object.values(other.animators)[0].keyframes[0].data_points[0].x = '33';
	assert.deepEqual([known(other).under, known(other).strokes.length], [true, 0], 'somebody has worked on it since: it is taken as it is');
});
