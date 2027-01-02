// The skeleton of a model as the studio sees it: which bone hangs on which, which bones act together as one limb, what may bend where.
// Angles are in degrees and added to the resting ones in the order ZYX, exactly as Blockbench and the exported files do it.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';

const RAD = Math.PI / 180;
const LOOSE = /(^|[_ ])(cloak|cape|tabard|tasset|fauld|skirt|scarf|hair|mane|ear|tail|chain|tassel|rope|strap|feather|antenna|whisker|cloth|banner|beard)s?([_ \d]|$)/;
const LEG = /leg|thigh|shin|shank|calf|knee|foot|hoof|paw|ankle/;
const ARM = /arm|hand|fist|claw|shoulder|elbow|wrist|wing/;
const HINGE = /fore|shin|shank|calf|lower|elbow|knee|_2$/;
const END = /hand|foot|hoof|paw|fist|claw|wrist|ankle/;
const RIGID = /pauldron|helmet|horn|turret|thumb|finger/;

/** @param bones [{ name, parent: index or -1, origin: [x,y,z], rest: [x,y,z], box: [[x,y,z],[x,y,z]] or null }], parents first */
export function makeBody(bones, roles = {}) {
	const body = { bones: bones.map((bone, i) => ({ ...bone, i, children: [], at: new Vector3(...bone.origin).sub(new Vector3(...(bones[bone.parent]?.origin ?? [0, 0, 0]))) })) };
	const list = body.bones;
	for (const bone of list) list[bone.parent]?.children.push(bone.i);
	body.find = (name) => list.find((bone) => bone.name === name)?.i ?? -1;
	const side = (bone) => (/(^|_)(left|l)(_|$)/.test(bone.name) ? -1 : /(^|_)(right|r)(_|$)/.test(bone.name) ? 1 : Math.abs(bone.origin[0]) > 1 ? Math.sign(bone.origin[0]) : 0);
	for (const bone of list) {
		const name = bone.name.toLowerCase();
		bone.side = side(bone);
		bone.role = roles[bone.name] ?? (LOOSE.test(name) && !/shoulder/.test(name) ? 'loose' : RIGID.test(name) ? 'rigid' : /jaw|mouth/.test(name) ? 'jaw' : LEG.test(name) ? 'leg' : ARM.test(name) ? 'arm' : /head|neck|skull/.test(name) ? 'neck' : null);
	}
	// What carries limbs is the trunk. What hangs on a limb and has no role of its own is held by it.
	const carries = (i) => list[i].children.some((c) => ['arm', 'leg', 'neck'].includes(list[c].role) || carries(c));
	for (const bone of list) bone.role ??= carries(bone.i) ? 'trunk' : list[bone.parent]?.role === 'trunk' || bone.parent < 0 ? 'rigid' : 'held';
	for (const bone of list) {
		const above = list[bone.parent];
		const first = !above || above.role !== bone.role;
		const name = bone.name.toLowerCase();
		bone.first = first;
		if (bone.role === 'trunk') Object.assign(bone, bone.parent < 0 ? { stiff: [1e4, 1e4, 1e4] } : { stiff: [5, 6, 9], limits: [[-45, 40], [-50, 50], [-22, 22]] });
		else if (bone.role === 'arm' || bone.role === 'leg') {
			const knee = bone.role === 'leg';
			if (first) Object.assign(bone, { stiff: [1, 1.5, 1.3], limits: knee ? [[-60, 95], [-35, 35], [-40, 40]] : [[-75, 190], [-100, 100], [-150, 150]] });
			else if (END.test(name) && !HINGE.test(name)) Object.assign(bone, { end: true, stiff: [3, 14, 5], limits: [[-55, 55], [-35, 35], [-40, 40]] });
			else {
				// A joint that is bent already goes on that way. A straight one bends as elbows and knees do.
				const way = Math.abs(bone.rest[0]) > 3 && !knee ? Math.sign(bone.rest[0]) : knee ? -1 : 1;
				const open = -bone.rest[0];
				bone.hinge = way;
				Object.assign(bone, { stiff: [0.8, 12, 30], limits: [way > 0 ? [open, open + 140] : [open - 140, Math.max(open, 2)], [-35, 35], [-8, 8]] });
			}
		} else if (bone.role === 'neck') Object.assign(bone, { stiff: [1.4, 1.4, 2.2], limits: [[-60, 60], [-65, 65], [-35, 35]] });
		else if (bone.role === 'held') Object.assign(bone, { stiff: [9, 40, 9], limits: [[-40, 40], [-15, 15], [-25, 25]] });
		else if (bone.role === 'jaw') Object.assign(bone, { stiff: [1, 1e3, 1e3], limits: [[-60, 60], [0, 0], [0, 0]] });
		else Object.assign(bone, { stiff: [1, 1.4, 1.4], limits: [[-110, 110], [-80, 80], [-80, 80]] });
	}
	body.size = Math.max(...list.filter((b) => b.box).map((b) => b.box[1][1]), 8);
	body.count = list.length;
	return body;
}

export const restPose = (body) => ({ rot: new Float64Array(body.count * 3), pos: new Float64Array(body.count * 3) });
export const copyPose = (pose) => ({ rot: pose.rot.slice(), pos: pose.pos.slice() });

const euler = new Euler(), one = new Vector3(1, 1, 1);
/** Where every bone is: one matrix each, from the bone's own space (its joint in the middle) to the model's. */
export function place(body, pose, out = []) {
	for (const { i, parent, at, rest } of body.bones) {
		const k = i * 3;
		const quaternion = (out[i] ??= { m: new Matrix4(), q: new Quaternion(), p: new Vector3() }).q.setFromEuler(euler.set((rest[0] + pose.rot[k]) * RAD, (rest[1] + pose.rot[k + 1]) * RAD, (rest[2] + pose.rot[k + 2]) * RAD, 'ZYX'));
		const { m, p } = out[i];
		p.set(at.x + pose.pos[k], at.y + pose.pos[k + 1], at.z + pose.pos[k + 2]);
		m.compose(p, quaternion, one);
		if (parent >= 0) m.premultiply(out[parent].m), quaternion.premultiply(out[parent].q);
		p.setFromMatrixPosition(m);
	}
	return out;
}

/** The bones that move when this one is pulled, from the bone itself upwards. How far up: alone, the limb, or the trunk as well. */
export function chainOf(body, bone, reach = 'limb') {
	const chain = [bone], list = body.bones;
	if (reach === 'alone' || list[bone].role === 'jaw') return chain;
	if (list[bone].role === 'loose') {
		while (list[chain.at(-1)].parent >= 0 && list[list[chain.at(-1)].parent].role === 'loose') chain.push(list[chain.at(-1)].parent);
		return chain;
	}
	let up = list[bone].parent;
	if (list[bone].role !== 'trunk') for (; up >= 0 && list[up].role !== 'trunk'; up = list[up].parent) chain.push(up);
	if (reach === 'body') for (; up >= 0 && list[up].parent >= 0; up = list[up].parent) chain.push(up);
	return chain;
}
/** The bone on the other side that matches this one, or -1. */
export function twin(body, bone) {
	const { name, side, origin } = body.bones[bone];
	if (!side) return -1;
	const other = name.replace(/left|right/, (word) => (word === 'left' ? 'right' : 'left'));
	const named = other === name ? -1 : body.find(other);
	return named >= 0 ? named : body.bones.findIndex((b) => b.i !== bone && Math.hypot(b.origin[0] + origin[0], b.origin[1] - origin[1], b.origin[2] - origin[2]) < 0.6);
}
/** Turns a whole direction in the model into the three angles of one bone, close to the ones it has. */
export function anglesFor(body, bone, quaternion, parent, near) {
	const local = parent.clone().invert().multiply(quaternion);
	const e = new Euler().setFromQuaternion(local, 'ZYX');
	const { rest } = body.bones[bone];
	const a = [e.x / RAD - rest[0], e.y / RAD - rest[1], e.z / RAD - rest[2]];
	const b = [a[0] + 180, 180 - (a[1] + rest[1]) - rest[1], a[2] + 180];
	const close = (v) => v.map((x, i) => x - 360 * Math.round((x - near[i]) / 360));
	const far = (v) => v.reduce((sum, x, i) => sum + (x - near[i]) ** 2, 0);
	const [c, d] = [close(a), close(b)];
	return far(c) <= far(d) + 1e-9 ? c : d;
}
