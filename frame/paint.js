// What a painter needs to know of every pixel, and the brush for what the desk's script answers.
export const MASK = /_(glowmask|eyes|emissive|e)$/;
export const FACES = ['east', 'west', 'up', 'down', 'south', 'north'];
export const bare = (name) => name.replace(/\.\w+$/, '');
const handle = (item) => `${String(item.name).replace(/[^\w.-]+/g, '_')}~${item.uuid.replace(/-/g, '').slice(0, 6)}`;
const MOST = 1_800_000;

/** The textures that carry colours. */
export const main = () => Texture.all.filter((texture) => !MASK.test(bare(texture.name)));
/** The bones a cube hangs from, nearest first. */
export function bones(cube) {
	const out = [];
	for (let parent = cube.parent; parent && parent !== 'root'; parent = parent.parent) out.push(parent);
	return out;
}
/** Where a face's four corners lie in the texture, in the order of its corners in space: as Blockbench lays them. */
export function corners(face, texture) {
	const [sx, sy] = [texture.width / Project.getUVWidth(texture), texture.display_height / Project.getUVHeight(texture)];
	const [x1, y1, x2, y2] = [face.uv[0] * sx, face.uv[1] * sy, face.uv[2] * sx, face.uv[3] * sy];
	let uv = [[x1, y1], [x2, y1], [x1, y2], [x2, y2]];
	for (let turn = face.rotation ?? 0; turn > 0; turn -= 90) uv = [uv[2], uv[0], uv[3], uv[1]];
	return uv;
}
/** Turned boxes, found quickly by place. */
export function solids(root, all = Cube.all) {
	const cell = 4, shelves = new Map(), inverse = root.matrixWorld.clone().invert();
	for (const cube of all) {
		// A plane hides nothing.
		if (cube.clip || cube.visibility === false || cube.export === false || cube.size().some((side) => side + 2 * cube.inflate < 0.02)) continue;
		const box = cube.mesh.geometry.boundingBox ?? (cube.mesh.geometry.computeBoundingBox(), cube.mesh.geometry.boundingBox);
		const there = inverse.clone().multiply(cube.mesh.matrixWorld);
		const solid = { cube, box, back: there.clone().invert() }, hull = box.clone().applyMatrix4(there);
		for (let x = Math.floor(hull.min.x / cell); x <= Math.floor(hull.max.x / cell); x++) for (let y = Math.floor(hull.min.y / cell); y <= Math.floor(hull.max.y / cell); y++) for (let z = Math.floor(hull.min.z / cell); z <= Math.floor(hull.max.z / cell); z++) {
			const key = `${x},${y},${z}`;
			if (!shelves.has(key)) shelves.set(key, []);
			shelves.get(key).push(solid);
		}
	}
	const at = new THREE.Vector3();
	return (x, y, z, own) => {
		for (const { cube, box, back } of shelves.get(`${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`) ?? []) {
			if (cube !== own && box.containsPoint(at.set(x, y, z).applyMatrix4(back))) return true;
		}
		return false;
	};
}

/** What two flat outlines have in common, both going round the same way. */
function common(a, b) {
	let out = a;
	for (let i = 0; i < b.length && out.length; i++) {
		const [p, q] = [b[i], b[(i + 1) % b.length]], side = ([x, y]) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]), from = out;
		out = [];
		from.forEach((now, j) => {
			const next = from[(j + 1) % from.length], [s, t] = [side(now), side(next)];
			if (s >= 0) out.push(now);
			if (s * t < 0) out.push([now[0] + ((next[0] - now[0]) * s) / (s - t), now[1] + ((next[1] - now[1]) * s) / (s - t)]);
		});
	}
	return out;
}
const area = (outline) => outline.reduce((sum, [x, y], i) => sum + x * outline[(i + 1) % outline.length][1] - outline[(i + 1) % outline.length][0] * y, 0) / 2;

/**
 * Faces of two cubes that lie in one plane, look the same way and cover each other: in the game they flicker. With how much
 * each cube would have to be inflated so that none does.
 */
export function flicker() {
	const root = Project.model_3d;
	root.updateMatrixWorld(true);
	const within = solids(root), inverse = root.matrixWorld.clone().invert(), planes = new Map(), pairs = new Map();
	for (const cube of Cube.all) {
		// A drawn outline carries the same drawing as its neighbour: nothing to see.
		if (cube.clip || cube.visibility === false || cube.export === false) continue;
		const matrix = inverse.clone().multiply(cube.mesh.matrixWorld), place = cube.mesh.geometry.attributes.position;
		FACES.forEach((side, i) => {
			const p = [0, 1, 3, 2].map((j) => new THREE.Vector3().fromBufferAttribute(place, i * 4 + j).applyMatrix4(matrix));
			const normal = p[3].clone().sub(p[0]).cross(p[1].clone().sub(p[0]));
			if (normal.lengthSq() < 1e-6) return;
			normal.normalize();
			const far = normal.dot(p[0]), face = { cube, p, normal, far }, key = [normal.x, normal.y, normal.z].map((v) => Math.round(v * 50));
			if (!planes.has(`${key}`)) planes.set(`${key}`, []);
			planes.get(`${key}`).push(face);
		});
	}
	for (const faces of planes.values()) {
		faces.sort((a, b) => a.far - b.far);
		faces.forEach((a, i) => {
			const x = a.p[1].clone().sub(a.p[0]).normalize(), y = a.normal.clone().cross(x), flat = ({ p }) => { const out = p.map((q) => [q.dot(x), q.dot(y)]); return area(out) < 0 ? out.reverse() : out; };
			for (let j = i + 1; j < faces.length && faces[j].far - a.far < 0.5; j++) {
				const b = faces[j];
				// Turned a little against each other they may still be far apart at their ends.
				if (b.cube === a.cube || a.normal.dot(b.normal) < 0.99999 || Math.abs(a.normal.dot(b.p[0]) - a.far) > 0.008) continue;
				const both = common(flat(a), flat(b));
				if (both.length < 3 || area(both) < 0.5) continue;
				const [u, v] = both.reduce(([su, sv], [pu, pv]) => [su + pu / both.length, sv + pv / both.length], [0, 0]);
				const at = x.clone().multiplyScalar(u).addScaledVector(y, v).addScaledVector(a.normal, a.far + 0.03);
				if (within(at.x, at.y, at.z, null)) continue;
				const key = [a.cube.uuid, b.cube.uuid].sort().join();
				pairs.set(key, [a.cube, b.cube]);
			}
		});
	}
	const near = new Map(), lift = new Map();
	for (const [a, b] of pairs.values()) for (const [one, other] of [[a, b], [b, a]]) near.set(one, [...(near.get(one) ?? []), other]);
	for (const cube of near.keys()) {
		const taken = new Set(near.get(cube).map((other) => lift.get(other)));
		let n = 0;
		while (taken.has(n)) n++;
		lift.set(cube, n);
	}
	return { pairs: pairs.size, names: [...pairs.values()].slice(0, 6).map(([a, b]) => `${a.name} and ${b.name}`), lift: [...lift].filter(([, n]) => n).map(([cube, n]) => ({ cube: handle(cube), inflate: Math.round(((cube.inflate || 0) + n * 0.015) * 1000) / 1000 })) };
}

/** Every visible pixel's place on the model, face by face: a corner, the way to the next column and row, and how deep it lies in a nook. */
export function texels({ parts = [], now = false }) {
	const root = Project.model_3d;
	root.updateMatrixWorld(true);
	const within = solids(root), inverse = root.matrixWorld.clone().invert();
	const textures = main();
	if (!textures.length) throw new Error('There is no texture yet: bb_uv pack, then bb_texture create, then paint.');
	const known = new Set(), wanted = parts.map((part) => part.toLowerCase());
	const is = (item) => [item.name.toLowerCase(), handle(item).toLowerCase()].some((name) => wanted.includes(name) && known.add(name));
	const cubes = [], faces = [];
	let count = 0;
	for (const cube of Cube.all) {
		if (cube.visibility === false || cube.export === false) continue;
		const above = bones(cube);
		// '=head' is the head alone, without what hangs on it.
		const own = above[0] && [above[0].name, handle(above[0])].map((name) => `=${name.toLowerCase()}`).find((name) => wanted.includes(name));
		if (own) known.add(own);
		if (wanted.length && !own && ![cube, ...above].filter(is).length) continue;
		// A flame in front of the blade is no part of the blade.
		if (cube.effect && !is(cube)) continue;
		const matrix = inverse.clone().multiply(cube.mesh.matrixWorld), place = cube.mesh.geometry.attributes.position;
		cubes.push([cube.name, above.map((bone) => bone.name)]);
		FACES.forEach((side, i) => {
			const face = cube.faces[side], texture = face?.texture !== null && face?.getTexture();
			const t = textures.indexOf(texture);
			if (t < 0) return;
			// A flat cube is one drawing, seen from both sides.
			const thin = Math.abs(cube.size(2) + 2 * (cube.inflate || 0)) < 0.011;
			if (thin && side !== 'north') return;
			const p = [0, 1, 2, 3].map((j) => new THREE.Vector3().fromBufferAttribute(place, i * 4 + j).applyMatrix4(matrix)), uv = corners(face, texture);
			const [a, b, c, d] = [uv[1][0] - uv[0][0], uv[2][0] - uv[0][0], uv[1][1] - uv[0][1], uv[2][1] - uv[0][1]], size = a * d - b * c;
			const [right, down] = [p[1].clone().sub(p[0]), p[2].clone().sub(p[0])];
			if (Math.abs(size) < 1e-6 || right.lengthSq() < 1e-8 || down.lengthSq() < 1e-8) return;
			const normal = down.clone().cross(right).normalize();
			// Mirrored cubes and cubes without depth: away from the middle of the cube, else as Blockbench draws them.
			const across = right.clone().multiplyScalar(d / size).addScaledVector(down, -c / size), along = right.clone().multiplyScalar(-b / size).addScaledVector(down, a / size);
			const [us, vs] = [uv.map(([u]) => u), uv.map(([, v]) => v)], [u1, u2, v1, v2] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
			const [x, y] = [Math.floor(u1 + 0.01), Math.floor(v1 + 0.01)], [w, h] = [Math.max(1, Math.ceil(u2 - 0.01) - x), Math.max(1, Math.ceil(v2 - 0.01) - y)];
			count += w * h;
			if (count > MOST) throw new Error(`More than ${MOST} pixels at once. Paint the bones one after another: parts: ["blade"].`);
			const origin = p[0].clone().addScaledVector(across, -uv[0][0]).addScaledVector(along, -uv[0][1]);
			const limit = (value, low, high) => Math.min(Math.max(value, low + 0.02), Math.max(high - 0.02, low + 0.02));
			const n = normal, s1 = across.clone().normalize().multiplyScalar(0.8), s2 = along.clone().normalize().multiplyScalar(0.8);
			let nooks = '';
			for (let row = 0; row < h; row++) for (let column = 0; column < w; column++) {
				const u = limit(x + column + 0.5, u1, u2), v = limit(y + row + 0.5, v1, v2);
				const [px, py, pz] = [origin.x + across.x * u + along.x * v, origin.y + across.y * u + along.y * v, origin.z + across.z * u + along.z * v];
				if (within(px + n.x * 0.05, py + n.y * 0.05, pz + n.z * 0.05, cube)) { nooks += 'x'; continue; }
				let deep = 0;
				for (const [k, l] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (within(px + n.x * 0.5 + s1.x * k + s2.x * l, py + n.y * 0.5 + s1.y * k + s2.y * l, pz + n.z * 0.5 + s1.z * k + s2.z * l, cube)) deep++;
				nooks += deep;
			}
			const out = { c: cubes.length - 1, f: side, t, x, y, w, h, u: [u1, u2, v1, v2], o: origin.toArray(), a: across.toArray(), b: along.toArray(), n: n.toArray(), s: nooks };
			if (cube.clip) {
				const [wide, tall] = [cube.size(0), cube.size(1)];
				out.cut = { outlines: JSON.parse(cube.clip), x: [wide / 2 + (uv[0][0] / (uv[1][0] - uv[0][0])) * wide, -wide / (uv[1][0] - uv[0][0])], y: [tall / 2 + (uv[0][1] / (uv[2][1] - uv[0][1])) * tall, -tall / (uv[2][1] - uv[0][1])] };
			}
			if (now) out.now = Array.from(new Uint32Array(texture.ctx.getImageData(x, y, w, h).data.buffer), (rgba) => rgba >>> 0);
			faces.push(out);
		});
	}
	const missing = wanted.filter((name) => !known.has(name));
	if (missing.length) throw new Error(`No bone or cube is called ${missing.join(', ')}. Bones: ${Group.all.map((bone) => bone.name).join(', ')}.`);
	if (!faces.length) throw new Error('These parts have no faces that anybody could see.');
	return { cubes, faces, frames: Math.max(...textures.map((texture) => texture.frameCount || 1)), textures: textures.map((texture) => ({ name: texture.name, frames: texture.frameCount || 1 })) };
}

/**
 * Puts colours on: for each face of `texels` a list of numbers, red + green * 256 + blue * 65536 + alpha * 16777216, null for
 * what stays, frame after frame. glow: the same places as 0 and 1. One undo step, in the AI's name.
 */
export async function pixels({ label, faces, glow }) {
	const textures = main();
	const touched = [...new Set(faces.map(({ t }) => textures[t]))], suffix = Format.id === 'geckolib_model' ? '_glowmask' : Format.id === 'modded_entity' ? '_eyes' : '_emissive';
	const maskOf = (texture) => Texture.all.find((other) => bare(other.name) === bare(texture.name) + suffix);
	const before = touched.flatMap((texture) => [texture, maskOf(texture)]).filter(Boolean);
	await asAi(label, { textures: before, bitmap: true }, () => {
		const after = [...before];
		for (const texture of touched) {
			const t = textures.indexOf(texture), mine = faces.map((face, i) => [face, i]).filter(([face]) => face.t === t);
			const mark = (target, colour) => {
				const surface = target.getActiveCanvas?.() ?? target, [dx, dy] = target.layers_enabled ? surface.offset : [0, 0];
				const sheet = surface.ctx.getImageData(0, 0, surface.canvas.width, surface.canvas.height), data = new Uint32Array(sheet.data.buffer);
				for (const [{ x, y, w, h, px }, i] of mine) px.forEach((value, k) => {
					if (value === null) return;
					const at = (y + Math.floor(k / w) - dy) * sheet.width + x + (k % w) - dx;
					data[at] = colour(value, i, k);
				});
				surface.ctx.putImageData(sheet, 0, 0);
				target.updateChangesAfterEdit();
			};
			// Frames stand below each other, each face's rows go on in the next.
			for (const [face, i] of mine) if (face.frames > 1) {
				face.px = spread(face, face.px, texture);
				if (glow?.[i]) glow[i] = spread(face, glow[i], texture);
			}
			mark(texture, (value) => value);
			let mask = maskOf(texture);
			if (!mask && glow && mine.some(([, i]) => glow[i]?.some(Boolean))) {
				mask = new Texture({ name: `${bare(texture.name)}${suffix}.png`, render_mode: 'emissive' });
				[mask.canvas.width, mask.canvas.height] = [mask.width, mask.height] = [texture.width, texture.height];
				mask.keep_size = mask.internal = true;
				mask.source = mask.canvas.toDataURL('image/png', 1);
				mask.img.update_from_canvas = true;
				mask.img.src = mask.source;
				mask.updateMaterial();
				mask.add(false);
				after.push(mask);
			}
			if (mask) mark(mask, (value, i, k) => (glow?.[i]?.[k] ? value : 0));
		}
		return { textures: after };
	});
	return { textures: touched.map((texture) => texture.name) };
}
/** One undo step in the AI's name. The engine counts what changes during a call as the AI's and not as the user's, and a texture is only settled when its picture has been loaded. */
export async function asAi(label, before, change) {
	const core = window.__bbmcp, { journal } = core, last = journal.current().entries.findLast(({ actor }) => actor === 'ai');
	// Whoever hears of a finished edit first puts it down to the user. So nobody hears of it before it is written down.
	const { dispatchEvent } = Blockbench, held = [];
	Blockbench.dispatchEvent = (name, data) => (name === 'finished_edit' ? held.push(data) : dispatchEvent.call(Blockbench, name, data));
	core.emit('call', { phase: 'start' });
	try {
		Undo.initEdit(before);
		const after = change();
		Undo.finishEdit(`AI: ${label}`, { ...before, ...after });
		await new Promise((resolve) => setTimeout(resolve, 60));
		await Promise.all((after.textures ?? []).map((texture) => texture.img.decode?.().catch(() => {})));
		await new Promise((resolve) => setTimeout(resolve, 60));
		journal.record({ actor: 'ai', client: last?.client && { id: last.client }, label, textures: 'all' });
	} finally {
		Blockbench.dispatchEvent = dispatchEvent;
		for (const data of held) dispatchEvent.call(Blockbench, 'finished_edit', data);
		core.emit('call', { phase: 'end' });
	}
}
/** Turns a face of several frames into one tall face, for which the rows between two frames stay as they are. */
function spread({ w, h, frames }, values, texture) {
	const tall = texture.display_height, out = [];
	for (let frame = 0; frame < frames; frame++) for (let row = 0; row < (frame === frames - 1 ? h : tall); row++) for (let column = 0; column < w; column++) out.push(row < h ? values[(frame * h + row) * w + column] : null);
	return out;
}
