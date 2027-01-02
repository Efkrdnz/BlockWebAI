// The exact half of the animation studio: what was drawn is what moves, and nothing else does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { chainOf, makeBody, place, restPose, twin } from '../frame/studio/body.js';
import { compose } from '../frame/studio/compose.js';
import { joints, poseFrom, sight } from '../frame/studio/likeness.js';
import { clean, turning } from '../frame/studio/stroke.js';

const bone = (name, parent, origin, from, to, rest = [0, 0, 0]) => ({ name, parent, origin, rest, box: from && [from, to] });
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
