// How a model gets its skin: outlines cut out of flat cubes, every face its own place in one fine texture, and plain clay as
// long as only the form counts.
import { asAi, bare, bones, corners, FACES, main, MASK, solids } from './paint.js';

/** An outline in the cube's own plane, seen from its middle: outside of it the cube is see-through. Kept in the model. */
new Property(Cube, 'string', 'clip', { default: '', exposed: false });
/** The uuid of the cube that got its place in the texture: a copy has another one and no place yet. */
new Property(Cube, 'string', 'skinned', { default: '', exposed: false });
/** Texture pixels to a model pixel. Worked out anew it could differ, and then nothing that is painted would fit. */
new Property(ModelProject, 'number', 'fine', { default: 0, exposed: false });
new Property(Cube, 'boolean', 'effect', { default: false, exposed: false });
// No model's name makes this one.
const CLAY = 'clay~', BARE = '#9a948c';

/** Has this model been laid out here? */
export const laid = () => Cube.all.some(({ skinned }) => skinned);
export const clips = (named) => {
	let n = 0;
	// A box that takes the place of a cut piece is whole again.
	for (const cube of Cube.all) if (cube.name in named) (cube.clip = named[cube.name] ? JSON.stringify(named[cube.name]) : ''), n++;
	return n;
};
/** Drawn lightning, flames and the like: planes that came without a place in the skin. */
export const effects = () => { for (const cube of Cube.all) if (cube.skinned !== cube.uuid) (cube.effect = true), (cube.skinned = cube.uuid); };
const flat = (cube) => Math.abs(cube.size(2) + 2 * (cube.inflate || 0)) < 0.011;
const clipped = () => Cube.all.some(({ clip }) => clip);

/** Which faces nobody can see, because another cube of the same bone lies over all of them. */
function buried(cubes) {
	const root = Project.model_3d;
	root.updateMatrixWorld(true);
	const inverse = root.matrixWorld.clone().invert(), groups = Map.groupBy(Cube.all, (cube) => bones(cube)[0]), within = new Map([...groups].map(([bone, all]) => [bone, solids(root, all.filter(({ clip }) => !clip))]));
	const out = new Set();
	for (const cube of cubes) {
		if (cube.clip) continue;
		const matrix = inverse.clone().multiply(cube.mesh.matrixWorld), place = cube.mesh.geometry.attributes.position, hides = within.get(bones(cube)[0]);
		FACES.forEach((side, i) => {
			const [a, b, c] = [0, 1, 2].map((j) => new THREE.Vector3().fromBufferAttribute(place, i * 4 + j).applyMatrix4(matrix)), [x, y] = [b.sub(a), c.sub(a)], n = y.clone().cross(x).normalize().multiplyScalar(0.03);
			for (let u = 0; u < 6; u++) for (let v = 0; v < 6; v++) {
				const p = a.clone().addScaledVector(x, (u + 0.1) / 5.2).addScaledVector(y, (v + 0.1) / 5.2).add(n);
				if (!hides(p.x, p.y, p.z, cube)) return;
			}
			out.add(`${cube.uuid} ${side}`);
		});
	}
	return out;
}
const sidesOf = (cube, side) => { const [x, y, z] = cube.size().map((v) => Math.max(0, v + 2 * (cube.inflate || 0))); return side === 'up' || side === 'down' ? [x, z] : side === 'east' || side === 'west' ? [z, y] : [x, y]; };

/** Lays the faces in rows, tallest first. */
function pack(rects) {
	const area = rects.reduce((sum, { w, h }) => sum + w * h, 0), widest = Math.max(...rects.map(({ w }) => w));
	let wide = 64;
	while (wide < widest || wide * wide < area * 0.8) wide *= 2;
	let [x, y, row] = [0, 0, 0];
	for (const rect of [...rects].sort((a, b) => b.h - a.h || b.w - a.w)) {
		if (x + rect.w > wide) [x, y, row] = [0, y + row, 0];
		[rect.x, rect.y] = [x, y];
		x += rect.w;
		row = Math.max(row, rect.h);
	}
	return [wide, Math.ceil((y + row) / 8) * 8];
}
/** Texture pixels to a model pixel: what makes a rich thing rich is how fine its drawing is, not how many cubes it has. */
function fineness(kind) {
	const box = new THREE.Box3().setFromObject(Project.model_3d), long = Math.max(...box.getSize(new THREE.Vector3()).toArray(), 1);
	const area = Cube.all.reduce((sum, cube) => sum + FACES.reduce((all, side) => { const [w, h] = sidesOf(cube, side); return all + w * h; }, 0), 0);
	let fine = kind === 'item' ? Math.min(6, Math.max(1, Math.round(440 / long))) : Math.min(2, Math.max(1, Math.round(220 / long)));
	while (fine > 1 && area * fine * fine > 1_300_000) fine--;
	return fine;
}

/** How fine a skin is that was laid out before: what most of its faces say. */
function found(cubes, texture) {
	const votes = new Map();
	for (const cube of cubes) for (const side of FACES) {
		const face = cube.faces[side], [u, v] = sidesOf(cube, side);
		if (!face.texture || u < 0.4 || v < 0.4) continue;
		const [p, q, r] = corners(face, texture), fine = Math.round((Math.hypot(q[0] - p[0], q[1] - p[1]) / u + Math.hypot(r[0] - p[0], r[1] - p[1]) / v) / 2);
		if (fine > 0) votes.set(fine, (votes.get(fine) ?? 0) + u * v);
	}
	return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}
/**
 * One texture for the whole model, every face with a place of its own in it. What was painted stays where the face has kept
 * its size. Without `again` only if some cube has no skin yet.
 */
export async function unwrap({ kind = 'item', fine, again = false, adopt = false, name } = {}) {
	if (!Cube.all.length || Format.java_block || !Format.optional_box_uv && Format.box_uv) return null;
	const old = main()[0];
	if (main().length > 1) return null;
	const ours = Cube.all.some(({ skinned }) => skinned), placed = (cube) => (ours ? cube.skinned === cube.uuid : FACES.some((side) => cube.faces[side].texture));
	const bald = Cube.all.filter((cube) => !placed(cube) && cube.size().some((v) => v > 0.02));
	const fresh = !old || bare(old.name) === CLAY || again;
	if (!fresh && !bald.length && !(adopt && !ours)) return null;
	for (const texture of Texture.all) if (texture.layers_enabled) (texture.layers_enabled = false), (texture.selected_layer = null), texture.layers.empty();
	await even();
	const frames = fresh ? 1 : old.frameCount || 1;
	const own = Cube.all.filter((cube) => !FACES.some((side) => { const other = cube.faces[side].texture && cube.faces[side].getTexture(); return other && other !== old; }));
	const hidden = buried(own), density = fine ?? (fresh ? fineness(kind) : Project.fine || (Project.fine = found(own, old)) || fineness(kind)), rects = [];
	const keep = old && !fresh ? old.ctx.getImageData(0, 0, old.canvas.width, old.canvas.height) : null, [sx, sy] = old ? [old.width / Project.getUVWidth(old), old.display_height / Project.getUVHeight(old)] : [1, 1];
	const mask = old && !fresh ? Texture.all.find((other) => MASK.test(bare(other.name)) && other.width === old.width) : null, glow = mask?.ctx.getImageData(0, 0, mask.canvas.width, mask.canvas.height);
	for (const cube of own) for (const side of FACES) {
		const [u, v] = sidesOf(cube, side), face = cube.faces[side];
		const out = { cube, side, face, u: u * density, v: v * density, skip: u < 0.012 || v < 0.012 || hidden.has(`${cube.uuid} ${side}`) || (flat(cube) && side === 'south') };
		if (out.skip) continue;
		[out.w, out.h] = [Math.max(1, Math.ceil(out.u - 0.02)), Math.max(1, Math.ceil(out.v - 0.02))];
		// A copy has the paint of what it was copied from, a stretched or turned face its own, drawn anew at its new size.
		if (keep && face.texture && (placed(cube) || cube.skinned)) out.from = corners(face, old);
		rects.push(out);
	}
	if (!rects.length) return null;
	const [wide, tall] = pack(rects), canvas = Object.assign(document.createElement('canvas'), { width: wide, height: tall * frames }), veil = keep && glow ? Object.assign(document.createElement('canvas'), { width: wide, height: tall * frames }) : null;
	const ground = canvas.getContext('2d');
	ground.fillStyle = BARE;
	for (let frame = 0; frame < frames; frame++) for (const { x, y, w, h } of rects) ground.fillRect(x, y + frame * tall, w, h);
	const copy = (data, to) => {
		const sheet = to.getImageData(0, 0, wide, tall * frames), step = data.height / frames, [a, b] = [new Uint32Array(data.data.buffer), new Uint32Array(sheet.data.buffer)];
		for (let frame = 0; frame < frames; frame++) for (const { x, y, w, h, u, v, from } of rects) if (from) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
			const [p, q, r] = from, k = Math.min((i + 0.5) / u, 0.9999), l = Math.min((j + 0.5) / v, 0.9999), at = (n) => p[n] + (q[n] - p[n]) * k + (r[n] - p[n]) * l;
			b[(y + frame * tall + j) * wide + x + i] = a[(Math.floor(at(1)) + frame * step) * data.width + Math.floor(at(0))] ?? 0;
		}
		to.putImageData(sheet, 0, 0);
	};
	if (keep) copy(keep, ground);
	if (veil) copy(glow, veil.getContext('2d'));
	await asAi('Lay out the texture', { elements: own, textures: [old, mask].filter(Boolean), bitmap: true, uv_mode: true }, () => {
		const fill = (texture, from) => {
			[texture.canvas.width, texture.canvas.height] = [texture.width, texture.height] = [wide, tall * frames];
			[texture.uv_width, texture.uv_height] = [wide, tall];
			texture.ctx.drawImage(from, 0, 0);
			texture.keep_size = texture.internal = true;
			texture.updateSource(texture.canvas.toDataURL('image/png', 1));
		};
		let texture = old;
		if (!texture) {
			texture = new Texture({ name: 'skin.png', internal: true });
			texture.img.update_from_canvas = true;
			texture.add(false);
		}
		if (name || !old || fresh) texture.name = `${name || Project.name.replace(/\W+/g, '_').toLowerCase() || 'skin'}.png`;
		Project.texture_width = wide;
		Project.texture_height = tall;
		fill(texture, canvas);
		if (veil) fill(mask, veil);
		Project.fine = density;
		for (const cube of own) {
			cube.box_uv = false;
			cube.skinned = cube.uuid;
			cube.autouv = 0;
			for (const side of FACES) cube.faces[side].extend({ texture: null, rotation: 0 });
		}
		for (const { face, x, y, u, v } of rects) face.extend({ uv: [x, y, x + u, y + v], texture: texture.uuid }); // A flat cube is drawn from both sides: a second face in its plane would only flicker.
		Canvas.updateView({ elements: own, element_aspects: { uv: true, faces: true } });
		return { textures: [texture, ...(veil ? [mask] : [])] };
	});
	return { wide, tall, fine: density, faces: rects.length, fresh };
}

/** Plain clay in which the cut outlines show. Models without any keep Blockbench's own plain view. */
export async function clay() {
	if (!clipped() || (main()[0] && bare(main()[0].name) !== CLAY)) return false;
	await unwrap({ fine: 3, again: true, name: CLAY });
	await trim();
	return true;
}
const inside = (x, y, outline) => { let is = false; for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) if (outline[i][1] > y !== outline[j][1] > y && x < ((outline[j][0] - outline[i][0]) * (y - outline[i][1])) / (outline[j][1] - outline[i][1]) + outline[i][0]) is = !is; return is; };
/** What glows has as many frames as the texture under it. */
async function even() {
	const skin = main()[0], mask = skin && Texture.all.find((other) => MASK.test(bare(other.name)) && bare(other.name).replace(MASK, '') === bare(skin.name) && other.width === skin.width);
	if (!mask || mask.height === skin.height || skin.height % mask.height) return;
	const canvas = Object.assign(document.createElement('canvas'), { width: skin.width, height: skin.height }), ground = canvas.getContext('2d');
	for (let y = 0; y < skin.height; y += mask.height) ground.drawImage(mask.canvas, 0, y);
	await asAi('Give the glow the same frames', { textures: [mask], bitmap: true }, () => {
		[mask.canvas.width, mask.canvas.height] = [mask.width, mask.height] = [canvas.width, canvas.height];
		[mask.uv_width, mask.uv_height] = [skin.uv_width, skin.uv_height];
		for (const key of ['frame_time', 'fps', 'frame_order_type', 'frame_order', 'frame_interpolate']) mask[key] = skin[key];
		mask.ctx.drawImage(canvas, 0, 0);
		mask.updateSource(mask.canvas.toDataURL('image/png', 1));
		return { textures: [mask] };
	});
}
/** The cubes on which nothing has been painted yet. */
export function unpainted() {
	const texture = main()[0];
	if (!texture || bare(texture.name) === CLAY || !Cube.all.some(({ skinned }) => skinned)) return [];
	const { width, data } = texture.ctx.getImageData(0, 0, texture.canvas.width, texture.display_height), [sx, sy] = [texture.width / Project.getUVWidth(texture), texture.display_height / Project.getUVHeight(texture)], [r, g, b] = [1, 3, 5].map((i) => parseInt(BARE.slice(i, i + 2), 16));
	return Cube.all.filter((cube) => FACES.some((side) => {
		const { uv, texture: has } = cube.faces[side];
		if (!has) return false;
		let [all, blank] = [0, 0];
		for (let y = Math.floor(Math.min(uv[1], uv[3]) * sy + 0.01); y < Math.max(uv[1], uv[3]) * sy - 0.01; y++) for (let x = Math.floor(Math.min(uv[0], uv[2]) * sx + 0.01); x < Math.max(uv[0], uv[2]) * sx - 0.01; x++) {
			const i = (y * width + x) * 4;
			if (data[i + 3]) all++, blank += data[i] === r && data[i + 1] === g && data[i + 2] === b;
		}
		return blank > all / 2;
	})).map(({ name }) => name);
}
/** What lies outside of an outline is see-through, whatever was painted there. */
export async function trim() {
	await even();
	const texture = main()[0], cut = Cube.all.filter(({ clip }) => clip);
	if (!texture || !cut.length) return 0;
	const frames = texture.frameCount || 1, step = texture.display_height;
	const sheet = texture.ctx.getImageData(0, 0, texture.canvas.width, texture.canvas.height), data = new Uint32Array(sheet.data.buffer), [sx, sy] = [texture.width / Project.getUVWidth(texture), texture.display_height / Project.getUVHeight(texture)];
	let changed = 0;
	for (const cube of cut) {
		const outlines = JSON.parse(cube.clip), [u1, v1, u2, v2] = cube.faces.north.uv.map((v, i) => v * (i % 2 ? sy : sx)), [w, h] = sidesOf(cube, 'north');
		if (!cube.faces.north.texture) continue;
		for (let y = Math.floor(Math.min(v1, v2) + 0.01); y < Math.max(v1, v2) - 0.01; y++) for (let x = Math.floor(Math.min(u1, u2) + 0.01); x < Math.max(u1, u2) - 0.01; x++) {
			// North is seen from the front: x runs to the left.
			const p = [w / 2 - ((x + 0.5 - u1) / (u2 - u1)) * w, h / 2 - ((y + 0.5 - v1) / (v2 - v1)) * h];
			if (outlines.every(({ points, out }) => inside(p[0], p[1], points) !== !!out)) continue;
			for (let frame = 0; frame < frames; frame++) if (data[(y + frame * step) * sheet.width + x]) (data[(y + frame * step) * sheet.width + x] = 0), changed++;
		}
	}
	if (changed) await asAi('Cut out the outlines', { textures: [texture], bitmap: true }, () => {
		texture.ctx.putImageData(sheet, 0, 0);
		texture.updateChangesAfterEdit();
		return { textures: [texture] };
	});
	return changed;
}
