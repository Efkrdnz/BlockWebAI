// Brings the model into the pose of a picture. The AI says only where the joints are in it, the turning is worked out here.
import { Quaternion, Vector3 } from 'three';
import { anglesFor, chainOf, place, restPose } from './body.js';
import { reachFor } from './reach.js';

/** Which way the picture looks at the body: 0 from the front, 90 on its right side (its face to the picture's right), 180 from behind. */
export function sight(yaw) {
	const a = (yaw * Math.PI) / 180;
	// The model looks to north (-z). `right` and `up` are the picture's, `along` goes into it.
	return { right: new Vector3(-Math.cos(a), 0, -Math.sin(a)), up: new Vector3(0, 1, 0), along: new Vector3(-Math.sin(a), 0, Math.cos(a)) };
}
/** What is looked for in a picture: one name for each joint of this body, and where it lies in the model. */
export function joints(body) {
	const list = [], at = place(body, restPose(body)), side = (b) => (b.side < 0 ? 'left ' : b.side > 0 ? 'right ' : '');
	const add = (b, name, spot) => list.push({ bone: b.i, name, grip: spot ? new Vector3(...spot).applyMatrix4(at[b.i].m.clone().invert()).toArray() : [0, 0, 0], rest: spot ?? at[b.i].p.toArray() });
	const middle = (b) => [0, 1, 2].map((d) => (b.box[0][d] + b.box[1][d]) / 2), inner = body.bones.filter((b) => b.role === 'trunk' && b.parent >= 0 && b.box);
	const hips = inner[0] ?? body.bones.find((b) => b.role === 'trunk');
	add(hips, 'hips');
	for (const b of body.bones) {
		if (b.role === 'trunk' && inner.includes(b) && b !== hips) add(b, 'chest', middle(b));
		else if (b.role === 'neck') add(b, b.name, /neck/.test(b.name) || !b.box ? null : middle(b));
		else if (b.role === 'arm' || b.role === 'leg') add(b, side(b) + b.name.replace(/left_?|right_?/, '').replace(/_/g, ' '));
		else if (b.role === 'held' && b.box) {
			// The end of it that is farthest from the hand.
			const ends = [b.box[0][1], b.box[1][1]].map((y) => [b.origin[0], y, b.origin[2]]), far = ends.sort((p, q) => Math.abs(q[1] - b.origin[1]) - Math.abs(p[1] - b.origin[1]))[0];
			add(b, `${b.name} end`, [far[0], far[1] * 0.88 + b.origin[1] * 0.12, far[2]]);
		}
	}
	return list;
}
/**
 * @param marks [{ bone, grip, x, y, hidden? }] joints as they lie in the picture, x to the right, y down, any unit
 * A picture shows a body with other proportions than the model. So only the direction from joint to joint is taken from it, never the length.
 * @returns {{ pose, miss: number }} `miss`: how far the limbs still point away from the picture, in degrees on average
 */
export function poseFrom(body, marks, { yaw = 90 } = {}) {
	const { right, up, along } = sight(yaw), pose = restPose(body), rest = restPose(body), like = restPose(body);
	const list = marks.map((m) => ({ ...m, grip: new Vector3(...m.grip) })), above = (m) => { for (let i = body.bones[m.bone].parent; i >= 0; i = body.bones[i].parent) { const found = list.findIndex((o) => o.bone === i); if (found >= 0) return found; } return -1; };
	const hips = list.find((m) => above(m) < 0).bone, used = body.bones.filter((b) => b.i === hips || (b.role && !['loose', 'rigid', 'jaw'].includes(b.role) && list.some((m) => { for (let i = m.bone; i >= 0; i = body.bones[i].parent) if (i === b.i) return true; return false; }))).filter((b) => b.parent >= 0).map((b) => b.i);
	const spot = (frames) => list.map((m) => m.grip.clone().applyMatrix4(frames[m.bone].m)), still = spot(place(body, rest));
	const links = list.map((m, i) => ({ i, from: above(m) })).filter(({ i, from }) => from >= 0 && !(['arm', 'leg'].includes(body.bones[list[i].bone].role) && body.bones[list[i].bone].first)).map(({ i, from }) => {
		const a = list[from], b = list[i], flat = Math.hypot(b.x - a.x, b.y - a.y) || 1;
		const way = new Vector3().addScaledVector(right, (b.x - a.x) / flat).addScaledVector(up, -(b.y - a.y) / flat), role = body.bones[b.bone].role;
		// A person's back and neck stand straight up, an animal's do not: there the lean counts, not the direction itself.
		if (role === 'trunk' || role === 'neck') way.copy(still[i].clone().sub(still[from]).normalize().applyQuaternion(new Quaternion().setFromUnitVectors(up, way)));
		return { i, from, long: still[i].distanceTo(still[from]), way, weight: b.hidden ? 0.4 : 1 };
	});
	let frames, now;
	const ground = Math.min(...body.bones.filter((b) => b.role === 'leg' && b.box).map((b) => b.box[0][1]), 1e3);
	for (let round = 0; round < 90; round++) {
		now = spot((frames = place(body, pose, frames)));
		like.rot.forEach((_, c) => (like.rot[c] = pose.rot[c] * 0.6));
		reachFor(body, pose, used, links.map(({ i, from, long, way, weight }) => ({ bone: list[i].bone, grip: list[i].grip, along, loose: 0.3, weight, to: now[from].clone().addScaledVector(way, long) })), like, { steps: 1, ease: 0.02 });
	}
	// Feet lie flat unless the picture says more, and the lower one stands on the floor.
	frames = place(body, pose, frames);
	const upright = place(body, rest);
	for (const b of body.bones) if (b.role === 'leg' && b.end) pose.rot.set(anglesFor(body, b.i, upright[b.i].q.clone(), frames[b.parent].q, [0, 0, 0]), b.i * 3);
	// Nobody looks straight at the floor because the back is bent: the head comes half of the way up again.
	for (const b of body.bones) if (b.role === 'neck' && !b.children.some((c) => body.bones[c].role === 'neck')) pose.rot.set(anglesFor(body, b.i, frames[b.i].q.clone().slerp(upright[b.i].q, 0.55), frames[b.parent].q, pose.rot.slice(b.i * 3, b.i * 3 + 3)), b.i * 3);
	frames = place(body, pose, frames);
	const low = Math.min(...body.bones.filter((b) => b.role === 'leg' && b.box).flatMap((b) => [0, 1, 2, 3, 4, 5, 6, 7].map((c) => new Vector3(...[0, 1, 2].map((d) => b.box[(c >> d) & 1][d] - b.origin[d])).applyMatrix4(frames[b.i].m).y)), 1e3);
	if (low < 1e3) pose.pos[hips * 3 + 1] += ground - low;
	// What the hand holds does not go through the floor either: the arm gives way.
	const corners = (b) => [0, 1, 2, 3, 4, 5, 6, 7].map((c) => new Vector3(...[0, 1, 2].map((d) => b.box[(c >> d) & 1][d] - b.origin[d])));
	for (const b of body.bones) if (['held', 'arm'].includes(b.role) && b.box) for (let turn = 0; turn < 12; turn++) {
		frames = place(body, pose, frames);
		const under = corners(b).map((grip) => ({ bone: b.i, grip, to: grip.clone().applyMatrix4(frames[b.i].m) })).filter(({ to }) => to.y < ground - 0.3);
		if (!under.length) break;
		under.forEach((goal) => goal.to.setY(ground + 0.2));
		reachFor(body, pose, chainOf(body, b.i, 'limb').filter((i) => body.bones[i].role !== 'trunk'), under, pose, { steps: 2, ease: 0.02 });
	}
	now = spot(place(body, pose, frames));
	const off = links.map(({ i, from, way }) => { const d = now[i].clone().sub(now[from]); d.addScaledVector(along, -d.dot(along)); return (d.angleTo(way) * 180) / Math.PI; });
	return { pose, miss: off.reduce((a, b) => a + b, 0) / off.length, off: links.map(({ i }, k) => [list[i].name ?? body.bones[list[i].bone].name, Math.round(off[k])]) };
}
