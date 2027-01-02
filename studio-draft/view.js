// Draws a .bbmodel with three.js, for the draft only: in the app Blockbench itself draws the model.
import * as THREE from 'three';
import { bodyOf } from '../frame/studio/open.js';
import { place, restPose } from '../frame/studio/body.js';

const R = Math.PI / 180;
const CORNERS = { // as seen from outside: top left, top right, bottom right, bottom left
	north: [[1, 1, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0]], south: [[0, 1, 1], [1, 1, 1], [1, 0, 1], [0, 0, 1]],
	east: [[1, 1, 1], [1, 1, 0], [1, 0, 0], [1, 0, 1]], west: [[0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]],
	up: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]], down: [[0, 0, 1], [1, 0, 1], [1, 0, 0], [0, 0, 0]],
};
const LIGHT = { up: 1, north: 0.86, south: 0.8, east: 0.7, west: 0.7, down: 0.52 };

export async function load(model) {
	const { body, cubes } = bodyOf(model);
	const image = new Image(); image.src = model.textures[0].source; await image.decode();
	const texture = new THREE.Texture(image); texture.magFilter = texture.minFilter = THREE.NearestFilter; texture.generateMipmaps = false; texture.colorSpace = THREE.SRGBColorSpace; texture.needsUpdate = true;
	const W = model.textures[0].uv_width ?? model.resolution.width, H = model.textures[0].uv_height ?? model.resolution.height;
	const shapes = cubes.map((list, bone) => {
		const pos = [], uv = [], col = [], ids = [];
		const o = body.bones[bone].origin, v = new THREE.Vector3();
		for (const cube of list) {
			const turn = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...(cube.rotation ?? [0, 0, 0]).map((a) => a * R), 'ZYX')), g = cube.inflate ?? 0;
			const from = cube.from.map((x) => x - g), to = cube.to.map((x) => x + g), c = cube.origin ?? [0, 0, 0];
			for (const [side, corners] of Object.entries(CORNERS)) {
				const face = cube.faces[side];
				if (!face || face.texture === null) continue;
				const [u1, v1, u2, v2] = face.uv; if (u1 === u2 || v1 === v2) continue;
				let t = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]];
				for (let r = (face.rotation ?? 0) / 90; r > 0; r--) t.unshift(t.pop());
				const n = pos.length / 3;
				corners.forEach((k, i) => {
					v.set(...k.map((b, d) => (b ? to[d] : from[d]) - c[d])).applyMatrix4(turn);
					pos.push(v.x + c[0] - o[0], v.y + c[1] - o[1], v.z + c[2] - o[2]);
					uv.push(t[i][0] / W, 1 - t[i][1] / H); col.push(LIGHT[side], LIGHT[side], LIGHT[side]);
				});
				ids.push(n, n + 3, n + 2, n, n + 2, n + 1);
			}
		}
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); geometry.setIndex(ids);
		return geometry;
	});
	return { body, shapes, texture, model };
}
/** One standing copy of the model. */
export function figure({ body, shapes, texture }, look = {}) {
	const group = new THREE.Group(), material = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, alphaTest: 0.1, side: THREE.DoubleSide, ...look });
	const meshes = shapes.map((g, i) => { const mesh = new THREE.Mesh(g, material); mesh.matrixAutoUpdate = false; mesh.userData.bone = i; group.add(mesh); return mesh; });
	let frames;
	const show = (pose) => { frames = place(body, pose, frames); meshes.forEach((mesh, i) => mesh.matrix.copy(frames[i].m)); group.updateMatrixWorld(true); return frames; };
	show(restPose(body));
	return { group, meshes, material, show, get frames() { return frames; } };
}
/** Blockbench's own clips as poses: enough to play the ones a model already has. */
export function clipOf(body, animation, fps = 60) {
	const num = (p) => ['x', 'y', 'z'].map((a) => parseFloat(p[a]) || 0), n = Math.round(animation.length * fps) + 1;
	const frames = Array.from({ length: n }, () => restPose(body));
	for (const [uuid, animator] of Object.entries(animation.animators ?? {})) {
		const bone = body.bones.findIndex((b) => b.uuid === uuid);
		if (bone < 0) continue;
		for (const channel of ['rotation', 'position']) {
			const keys = animator.keyframes.filter((k) => k.channel === channel).sort((a, b) => a.time - b.time);
			if (!keys.length) continue;
			const out = channel === 'rotation' ? 'rot' : 'pos';
			for (let j = 0; j < n; j++) {
				const t = j / fps; let i = 0;
				while (i < keys.length - 1 && keys[i + 1].time <= t) i++;
				const a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)], A = num(a.data_points.at(-1)), B = num(b.data_points[0]), f = b.time > a.time ? Math.min(1, Math.max(0, (t - a.time) / (b.time - a.time))) : 0;
				const P = num((keys[i - 1] ?? a).data_points.at(-1)), Q = num((keys[i + 2] ?? b).data_points[0]), smooth = a.interpolation === 'catmullrom' || b.interpolation === 'catmullrom';
				for (let d = 0; d < 3; d++) frames[j][out][bone * 3 + d] = smooth ? 0.5 * (2 * A[d] + (B[d] - P[d]) * f + (2 * P[d] - 5 * A[d] + 4 * B[d] - Q[d]) * f * f + (3 * A[d] - P[d] - 3 * B[d] + Q[d]) * f ** 3) : A[d] + (B[d] - A[d]) * f;
			}
		}
	}
	return { fps, frames, seconds: animation.length, loop: animation.loop === 'loop', report: [] };
}
