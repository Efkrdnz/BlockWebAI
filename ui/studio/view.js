// Draws a .bbmodel with three.js, bone by bone, so that every pose can be shown at once and a pen can find what lies under it.
import * as THREE from 'three';
import { bodyOf } from './open.js';
import { place, restPose } from './body.js';

const R = Math.PI / 180;
const CORNERS = { // as seen from outside: top left, top right, bottom right, bottom left
	north: [[1, 1, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0]], south: [[0, 1, 1], [1, 1, 1], [1, 0, 1], [0, 0, 1]],
	east: [[1, 1, 1], [1, 1, 0], [1, 0, 0], [1, 0, 1]], west: [[0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]],
	up: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]], down: [[0, 0, 1], [1, 0, 1], [1, 0, 0], [0, 0, 0]],
};
const LIGHT = { up: 1, north: 0.86, south: 0.8, east: 0.7, west: 0.7, down: 0.52 };

export async function load(model) {
	const { body, cubes } = bodyOf(model);
	const paints = await Promise.all((model.textures ?? []).map((one) => paintOf(one, model.resolution)));
	const shapes = cubes.flatMap((list, bone) => (paints.length ? paints : [null]).map((paint, number) => {
		const pos = [], uv = [], col = [], ids = [];
		const o = body.bones[bone].origin, v = new THREE.Vector3();
		for (const cube of list) {
			const turn = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...(cube.rotation ?? [0, 0, 0]).map((a) => a * R), 'ZYX')), g = cube.inflate ?? 0;
			const from = cube.from.map((x) => x - g), to = cube.to.map((x) => x + g), c = cube.origin ?? [0, 0, 0];
			for (const [side, corners] of Object.entries(CORNERS)) {
				const face = cube.faces[side];
				if (!face || (paint ? paint.key !== face.texture && number !== face.texture : face.texture === null)) continue;
				const [u1, v1, u2, v2] = face.uv; if (u1 === u2 || v1 === v2) continue;
				let t = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]];
				for (let r = (face.rotation ?? 0) / 90; r > 0; r--) t.unshift(t.pop());
				const n = pos.length / 3;
				corners.forEach((k, i) => {
					v.set(...k.map((b, d) => (b ? to[d] : from[d]) - c[d])).applyMatrix4(turn);
					pos.push(v.x + c[0] - o[0], v.y + c[1] - o[1], v.z + c[2] - o[2]);
					uv.push(t[i][0] / (paint?.across ?? 16), 1 - t[i][1] / (paint?.down ?? 16)); col.push(LIGHT[side], LIGHT[side], LIGHT[side]);
				});
				ids.push(n, n + 3, n + 2, n, n + 2, n + 1);
			}
		}
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); geometry.setIndex(ids);
		return { bone, geometry, paint };
	})).filter(({ geometry }) => geometry.index.count);
	return { body, shapes, model };
}
/** A texture with what its faces need to know: how long it is in steps of the UV. One that moves shows its first picture. */
async function paintOf(one, resolution) {
	const image = new Image(); image.src = one.source; await image.decode();
	const texture = new THREE.Texture(image); texture.magFilter = texture.minFilter = THREE.NearestFilter; texture.generateMipmaps = false; texture.colorSpace = THREE.SRGBColorSpace; texture.needsUpdate = true;
	const across = one.uv_width || resolution?.width || 16, down = one.uv_height || resolution?.height || 16, frames = Math.max(1, Math.ceil((image.height * across) / (image.width * down) - 0.05));
	const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }), pen = canvas.getContext('2d', { willReadFrequently: true });
	pen.drawImage(image, 0, 0);
	const { data } = pen.getImageData(0, 0, image.width, image.height);
	return { key: one.uuid, texture, across, down: down * frames, solid: ({ x, y }) => data[(Math.min(image.height - 1, Math.max(0, Math.floor((1 - y) * image.height))) * image.width + Math.min(image.width - 1, Math.max(0, Math.floor(x * image.width)))) * 4 + 3] > 25 };
}
/** One standing copy of the model. */
export function figure({ body, shapes }, look = {}) {
	const group = new THREE.Group(), materials = new Map(shapes.map(({ paint }) => [paint, new THREE.MeshBasicMaterial({ map: paint?.texture ?? null, vertexColors: true, alphaTest: 0.1, side: THREE.DoubleSide, ...look })]));
	const lit = new Map([...materials].map(([paint, one]) => { const more = one.clone(); more.color.setRGB(1.55, 1.4, 0.8); return [paint, more]; }));
	
	const meshes = shapes.map(({ bone, geometry, paint }) => { const mesh = new THREE.Mesh(geometry, materials.get(paint)); mesh.matrixAutoUpdate = false; mesh.userData = { bone, paint }; group.add(mesh); return mesh; });
	let frames;
	const show = (pose) => { frames = place(body, pose, frames); meshes.forEach((mesh) => mesh.matrix.copy(frames[mesh.userData.bone].m)); group.updateMatrixWorld(true); return frames; };
	show(restPose(body));
	return {
		group, show, get frames() { return frames; },
		light: (bones) => meshes.forEach((mesh) => (mesh.material = (bones.includes(mesh.userData.bone) ? lit : materials).get(mesh.userData.paint))),
		/** What a ray meets first. It goes through holes in the paint. */
		pick: (ray) => ray.intersectObjects(meshes, false).find(({ object, uv }) => object.userData.paint?.solid(uv) ?? true),
		dispose() { for (const { geometry, paint } of shapes) geometry.dispose(), paint?.texture.dispose(); for (const one of [...materials.values(), ...lit.values()]) one.dispose(); },
	};
}
/** Blockbench's own clips as poses: enough to play the ones a model already has. */
export const isOld = (model) => parseInt(model.meta?.format_version ?? '4', 10) < 5;
export function clipOf(body, animation, { fps = 60, old = false } = {}) {
	const seconds = animation.length || Math.max(0.05, ...Object.values(animation.animators ?? {}).flatMap((one) => (one.keyframes ?? []).map((key) => key.time))), n = Math.round(seconds * fps) + 1;
	const frames = Array.from({ length: n }, () => restPose(body));
	for (const [uuid, animator] of Object.entries(animation.animators ?? {})) {
		const bone = [body.bones.findIndex((b) => b.uuid === uuid), animator.type === 'effect' ? -1 : body.find(animator.name)].find((i) => i >= 0) ?? -1;
		if (bone < 0) continue;
		for (const channel of ['rotation', 'position']) {
			const keys = (animator.keyframes ?? []).filter((k) => k.channel === channel && k.data_points?.length).sort((a, b) => a.time - b.time);
			if (!keys.length) continue;
			// Before format 5 these axes were written the other way round.
			const signs = old ? [-1, channel === 'rotation' ? -1 : 1, 1] : [1, 1, 1], num = (p) => ['x', 'y', 'z'].map((a, d) => (parseFloat(p[a]) || 0) * signs[d]);
			const out = channel === 'rotation' ? 'rot' : 'pos';
			for (let j = 0; j < n; j++) {
				const t = j / fps; let i = 0;
				while (i < keys.length - 1 && keys[i + 1].time <= t) i++;
				const a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)], A = num(a.data_points.at(-1)), B = num(b.data_points[0]), f = b.time > a.time ? Math.min(1, Math.max(0, (t - a.time) / (b.time - a.time))) : 0;
				const P = num((keys[i - 1] ?? a).data_points.at(-1)), Q = num((keys[i + 2] ?? b).data_points[0]), smooth = a.interpolation === 'catmullrom' || b.interpolation === 'catmullrom';
				for (let d = 0; d < 3; d++) frames[j][out][bone * 3 + d] = a.interpolation === 'step' ? A[d] : smooth ? 0.5 * (2 * A[d] + (B[d] - P[d]) * f + (2 * P[d] - 5 * A[d] + 4 * B[d] - Q[d]) * f * f + (3 * A[d] - P[d] - 3 * B[d] + Q[d]) * f ** 3) : A[d] + (B[d] - A[d]) * f;
			}
		}
	}
	return { fps, frames, seconds, loop: animation.loop === 'loop', report: [] };
}
