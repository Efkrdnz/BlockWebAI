// Draws saved Blockbench models without Blockbench. Its rules are followed: order of rotations, UV, frames, clips, shading.
// One WebGL renderer serves every picture on the page (browsers allow about 16) and each picture is copied to its own canvas.
import * as THREE from 'three';

// ---- reading a model

/** What differs between Blockbench's formats and matters for the look. */
const ONE_TEXTURE = /^(geckolib_model|bedrock|bedrock_old|modded_entity|skin|image)$/;
const OWN_UV_SIZE = /^(free|image|optifine_entity|optifine_part)$/;
const TICKS = /^(geckolib_model|java_block)$/;
const UNRIGGED = /^(java_block|image)$/;
const FRONT_ONLY = /^java_block$/;
/** Files that glow fully lit in the game, by the name of the texture they belong to. */
const MASK = /_(glowmask|eyes|emissive|e)$/;

/** For each face of a cube its direction and its corners, 0 = from, 1 = to, in the order in which Blockbench lays the UV on them. */
const FACES = Object.entries({
	east: [[1, 0, 0], [1, 1, 1], [1, 1, 0], [1, 0, 1], [1, 0, 0]],
	west: [[-1, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 0], [0, 0, 1]],
	up: [[0, 1, 0], [0, 1, 0], [1, 1, 0], [0, 1, 1], [1, 1, 1]],
	down: [[0, -1, 0], [0, 0, 1], [1, 0, 1], [0, 0, 0], [1, 0, 0]],
	south: [[0, 0, 1], [0, 1, 1], [1, 1, 1], [0, 0, 1], [1, 0, 1]],
	north: [[0, 0, -1], [1, 1, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0]],
});
const AXES = ['x', 'y', 'z'];
const radians = (degrees) => (Number(degrees) || 0) * (Math.PI / 180);
const euler = (degrees) => new THREE.Euler(...[0, 1, 2].map((i) => radians(degrees?.[i])), 'ZYX');
const minus = (a, b) => new THREE.Vector3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const ONE = new THREE.Vector3(1, 1, 1);

async function readTexture(raw, format, resolution) {
	const texture = { name: String(raw.name ?? '').replace(/\.\w+$/, ''), mode: raw.render_mode, front: raw.render_sides === 'front' || (raw.render_sides !== 'double' && FRONT_ONLY.test(format)), frames: 1, misty: false };
	let image = null;
	if (raw.source?.startsWith('data:')) {
		const letters = atob(raw.source.slice(raw.source.indexOf(',') + 1));
		const bytes = new Uint8Array(letters.length);
		for (let i = 0; i < bytes.length; i++) bytes[i] = letters.charCodeAt(i);
		// Not premultiplied, and no colour profile: the colours have to stay exactly as painted.
		image = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).catch(() => null);
	}
	[texture.uvWidth, texture.uvHeight] = OWN_UV_SIZE.test(format) && raw.uv_width ? [raw.uv_width, raw.uv_height] : resolution;
	if (!image) return Object.assign(texture, { map: null });
	if (!/^(modded_entity|skin|optifine_\w+)$/.test(format)) texture.frames = Math.max(1, Math.ceil((image.height * texture.uvWidth) / (image.width * texture.uvHeight) - 0.05));
	texture.fps = TICKS.test(format) ? 20 / Math.max(raw.frame_time || 1, 1 / 3) : Math.max(raw.fps || 7, 1);
	texture.order = raw.frame_order_type;
	texture.list = String(raw.frame_order ?? '').trim().split(/\s+/).map((entry) => parseInt(entry));
	texture.map = new THREE.Texture(image);
	Object.assign(texture.map, { magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, generateMipmaps: false, flipY: false, needsUpdate: true });
	if (!MASK.test(texture.name) && texture.mode !== 'emissive') texture.misty = misty(image, Math.ceil(image.height / texture.frames));
	return texture;
}
/** Whether some pixels are half transparent. Only then the faces have to be sorted for every picture. The first frame tells enough. */
function misty(image, height) {
	const context = new OffscreenCanvas(image.width, height).getContext('2d', { willReadFrequently: true });
	context.drawImage(image, 0, 0);
	const { data } = context.getImageData(0, 0, image.width, height);
	for (let i = 3; i < data.length; i += 4) if (data[i] > 25 && data[i] < 252) return true;
	return false;
}
/** The frame a texture shows after some seconds. */
function frameAt({ frames, fps, order, list }, at) {
	if (frames < 2) return 0;
	let frame = Math.floor(at * fps);
	if (order === 'custom') frame = list[frame % list.length] || 0;
	else if (order === 'backwards') frame = frames - (frame % frames) - 1;
	else if (order === 'back_and_forth') {
		const long = frames * 2 - 2;
		frame = Math.min(frame % long, long - (frame % long));
	}
	return frame % frames;
}

/** Keyframes of one channel by time. `pre` counts on the way to a keyframe, `post` on the way on from it. */
function channel(keyframes, name, old) {
	const keys = keyframes.filter((key) => key.channel === name && key.data_points?.length).map((key) => {
		// Before format 5 these axes were saved the other way round.
		const sign = (axis) => (old && ((axis < 2 && name === 'rotation') || (axis === 0 && name === 'position')) ? -1 : 1);
		const read = (point) => AXES.map((axis, i) => (Number.isFinite(parseFloat(point[axis])) ? parseFloat(point[axis]) * sign(i) : name === 'scale' ? 1 : 0));
		const handle = (values, turned) => [0, 1, 2].map((i) => (key.interpolation === 'bezier' ? (values?.[i] ?? 0) * (turned ? sign(i) : 1) : 0));
		return {
			time: Number(key.time) || 0, way: key.interpolation ?? 'linear', pre: read(key.data_points[0]), post: read(key.data_points[1] ?? key.data_points[0]),
			left: [handle(key.bezier_left_time), handle(key.bezier_left_value, true)], right: [handle(key.bezier_right_time), handle(key.bezier_right_value, true)],
		};
	});
	return keys.length ? keys.sort((a, b) => a.time - b.time) : null;
}
function curve(p0, p1, p2, p3, t) {
	const [v0, v1] = [(p2 - p0) / 2, (p3 - p1) / 2];
	return (2 * p1 - 2 * p2 + v0 + v1) * t ** 3 + (3 * p2 - 3 * p1 - 2 * v0 - v1) * t * t + v0 * t + p1;
}
function bezier(before, after, axis, t) {
	const gap = after.time - before.time;
	const times = [0, THREE.MathUtils.clamp(before.right[0][axis], 0, gap), gap + THREE.MathUtils.clamp(after.left[0][axis], -gap, 0), gap];
	const values = [before.post[axis], before.post[axis] + before.right[1][axis], after.pre[axis] + after.left[1][axis], after.pre[axis]];
	const at = (p, s) => (1 - s) ** 3 * p[0] + 3 * (1 - s) ** 2 * s * p[1] + 3 * (1 - s) * s * s * p[2] + s ** 3 * p[3];
	let [low, high] = [0, 1];
	for (let i = 0; i < 20; i++) at(times, (low + high) / 2) < t * gap ? (low = (low + high) / 2) : (high = (low + high) / 2);
	return at(values, low);
}
/** Value of a channel at a time, the way Blockbench works it out. */
function valueAt(keys, time, loops) {
	let next = keys.findIndex((key) => key.time >= time - 1 / 1200);
	if (next < 0) return keys.at(-1).post;
	const [before, after] = [keys[next - 1], keys[next]];
	if (!before || after.time - time < 1 / 1200) return after.pre;
	if (before.way === 'step') return before.post;
	const t = (time - before.time) / (after.time - before.time);
	const ways = [before.way, after.way];
	return AXES.map((_, axis) => {
		const [from, to] = [before.post[axis], after.pre[axis]];
		if (ways.includes('catmullrom')) {
			const round = loops && keys.length > 2;
			const earlier = before.pre === before.post || before.pre[axis] === from ? keys[next - 2] ?? (round && keys.at(-2)) : null;
			const later = after.pre[axis] === after.post[axis] ? keys[next + 1] ?? (round && keys[1]) : null;
			return curve(earlier ? earlier.post[axis] : from, from, to, later ? later.pre[axis] : to, t);
		}
		return ways.includes('bezier') ? bezier(before, after, axis, t) : from + (to - from) * t;
	});
}

/** How a weapon is held and its cuts, as the kit made them: bones by name, all places in pixels before the eye. */
function readStance(data, bones) {
	try {
		const stance = JSON.parse(JSON.parse(data.weapon_kit).stance);
		const number = (name) => (typeof name === 'string' ? bones.findIndex((bone) => bone.name === name) : name);
		for (const clip of Object.values(stance.eyes)) {
			clip.still = clip.still.map(number);
			for (const one of [...clip.tracks, ...clip.frames]) one.bone = number(one.bone);
			if (clip.still.includes(-1) || clip.tracks.some(({ bone }) => bone < 0)) return null;
		}
		return stance.eyes.hold_sheathed && stance.blade === -1 ? stance : null;
	} catch {
		return null;
	}
}

/** claw_left_2 -> Claw left */
function plain(name) {
	const words = String(name).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.\s]+/g, ' ').replace(/( ?\d+)+$/, '').trim().toLowerCase() || String(name);
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * @typedef {{ key: string, name: string, bones: string[] }} Part `bones` are its topmost bones: all that hangs on them belongs to it
 */
export class Model {
	/** Only `open` makes models. */
	constructor(data, textures) {
		const format = data.meta?.model_format ?? 'free';
		/** @type {Part[]} */
		this.parts = [];
		this.textures = textures;
		this.flicker = textures.some((texture) => texture.frames > 1);
		this.misty = textures.some((texture) => texture.misty || texture.mode === 'additive');
		for (const texture of textures) {
			const glow = textures.find((mask) => mask !== texture && MASK.test(mask.name) && mask.name.replace(MASK, '') === texture.name);
			// Of another shape it does not lie on the same pixels.
			if (glow?.map && texture.map && glow.map.image.width * texture.map.image.height === glow.map.image.height * texture.map.image.width) texture.glow = glow.map;
		}
		this.#readBones(data, format);
		const cubes = (data.elements ?? []).filter((element) => !element.type || element.type === 'cube');
		this.cubes = cubes.length;
		this.#readCubes(cubes.filter((cube) => cube.visibility !== false && cube.export !== false), format);
		this.#readClips(data);
		this.stance = readStance(data, this.bones);
		this.#findParts(plain(data.name || 'Model'));
		this.#measure();
		this.holders = 0;
	}

	/** Bones, parents first. `home` tells for each element the bone it lies in. */
	#readBones(data, format) {
		const own = new Map((data.groups ?? []).map((group) => [group.uuid, group]));
		this.bones = [];
		this.home = new Map();
		const rigged = !UNRIGGED.test(format);
		const walk = (list, parent) => {
			for (const node of list ?? []) {
				if (typeof node === 'string') {
					this.home.set(node, parent);
					continue;
				}
				// Up to format 4 the outliner holds the bone itself.
				const { uuid, name = 'bone', origin = [0, 0, 0], rotation } = { ...node, ...own.get(node.uuid) };
				const at = rigged ? origin.map(Number) : [0, 0, 0];
				this.bones.push({ uuid, name, parent, origin: at, place: minus(at, this.bones[parent]?.origin ?? [0, 0, 0]), turn: euler(rigged ? rotation : null), world: new THREE.Matrix4(), cubes: 0 });
				walk(node.children, this.bones.length - 1);
			}
		};
		walk(data.outliner, -1);
	}

	/** All faces as one geometry. `local` holds the corners inside their bone, the geometry where they are now. */
	#readCubes(cubes, format) {
		const [local, normals, uvs, planes, bones] = [[], [], [], [], []];
		const faces = this.textures.map(() => []);
		const bare = [];
		const [place, normal, matrix, turn] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Matrix4(), new THREE.Quaternion()];
		for (const cube of cubes) {
			const bone = this.home.get(cube.uuid) ?? -1;
			const ends = [cube.from.slice(), cube.to.slice()];
			for (let i = 0; i < 3; i++) {
				const half = (cube.to[i] - cube.from[i]) / 2;
				const grown = (half + (cube.inflate || 0)) * (cube.stretch?.[i] ?? 1);
				ends[0][i] = cube.from[i] + half - grown - (cube.origin?.[i] ?? 0);
				ends[1][i] = cube.from[i] + half + grown - (cube.origin?.[i] ?? 0);
				if (ends[0][i] === ends[1][i]) ends[1][i] += 0.001;
			}
			const plane = [0, 1, 2].some((i) => Math.abs(cube.to[i] - cube.from[i]) < 0.01);
			const scale = ONE.clone();
			if (cube.rescale === true) {
				const [x, y, z] = [0, 1, 2].map((i) => {
					const angle = Math.abs(cube.rotation?.[i] ?? 0);
					return 1 / Math.cos(radians(angle > 45 ? 90 - angle : angle));
				});
				scale.set(y * z, x * z, x * y);
			}
			matrix.compose(minus(cube.origin ?? [0, 0, 0], this.bones[bone]?.origin ?? [0, 0, 0]), turn.setFromEuler(euler(cube.rotation)), scale);
			if (bone >= 0) this.bones[bone].cubes++;
			for (const [side, [away, ...corners]] of FACES) {
				const face = cube.faces?.[side];
				if (!face || face.texture === null) continue;
				const index = this.textures[face.texture] && !ONE_TEXTURE.test(format) ? face.texture : 0;
				const texture = this.textures[index];
				(texture?.map && (face.texture !== undefined || ONE_TEXTURE.test(format)) ? faces[index] : bare).push(bones.length);
				bones.push(bone);
				normal.set(...away).transformDirection(matrix);
				const at = uv(face, cube.box_uv, texture);
				corners.forEach(([x, y, z], i) => {
					place.set(ends[x][0], ends[y][1], ends[z][2]).applyMatrix4(matrix);
					local.push(place.x, place.y, place.z);
					normals.push(normal.x, normal.y, normal.z);
					uvs.push(...at[i]);
					planes.push(plane ? 1 : 0);
				});
			}
		}
		Object.assign(this, { local: new Float32Array(local), normals: new Float32Array(normals), faceBones: new Int32Array(bones) });
		const geometry = (this.geometry = new THREE.BufferGeometry());
		geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(local.length), 3).setUsage(THREE.DynamicDrawUsage));
		geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(local.length), 3).setUsage(THREE.DynamicDrawUsage));
		geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
		geometry.setAttribute('plane', new THREE.BufferAttribute(new Uint8Array(planes), 1));
		geometry.setAttribute('part', new THREE.BufferAttribute(new Uint8Array(planes.length), 1));
		// Faces without a picture come last and get a grey one.
		this.textures.push({ map: null, frames: 1 });
		this.order = [...faces, bare].flatMap((list, texture) => list.map((face) => ({ face, texture, depth: 0 })));
		index(geometry, this.order.filter(({ texture }) => this.textures[texture].mode !== 'additive'));
		// The same corners in another order, for what has to be drawn from back to front.
		this.mist = new THREE.BufferGeometry();
		for (const [name, attribute] of Object.entries(geometry.attributes)) this.mist.setAttribute(name, attribute);
	}

	#readClips(data) {
		const old = parseFloat(data.meta?.format_version ?? '4') < 5;
		this.clips = [];
		this.moves = new Map();
		for (const { uuid, name, length, loop, animators } of data.animations ?? []) {
			this.clips.push({ uuid, name, length: Number(length) || 0, loop: loop === true ? 'loop' : loop || 'once' });
			this.moves.set(uuid, this.bones.map((bone) => {
				const keyframes = animators?.[bone.uuid]?.keyframes ?? [];
				return Object.fromEntries(['rotation', 'position', 'scale'].map((which) => [which, channel(keyframes, which, old)]));
			}));
		}
	}

	#findParts(whole) {
		const below = this.bones.map((bone) => bone.cubes);
		for (let i = this.bones.length - 1; i >= 0; i--) if (this.bones[i].parent >= 0) below[this.bones[i].parent] += below[i];
		const inside = (parent) => this.bones.flatMap((bone, i) => (bone.parent === parent && below[i] ? [i] : []));
		// Down through bones that only hold everything together, until there is something to choose from.
		let [top, level] = [-1, inside(-1)];
		let loose = this.faceBones.includes(-1);
		while (level.length === 1 && !loose && inside(level[0]).length) {
			[top] = level;
			level = inside(top);
			loose = this.bones[top].cubes > 0;
		}
		const given = loose ? [{ name: this.bones[top] ? plain(this.bones[top].name) : whole, bone: top }] : [];
		given.push(...level.map((bone) => ({ name: plain(this.bones[bone].name), bone })));
		const names = this.bones.map((_, i) => {
			let at = i;
			while (at >= 0 && !level.includes(at)) at = this.bones[at].parent;
			return at < 0 ? given[0]?.name : plain(this.bones[at].name);
		});
		/** Name of the part each bone belongs to by itself; the last one is for cubes in no bone. */
		this.natural = [...names, given[0]?.name];
		this.tops = given;
		this.#setParts(this.natural, given.map(({ name, bone }) => ({ name, bones: this.bones[bone] ? [this.bones[bone].name] : [] })));
	}

	/**
	 * Replaces the parts by given ones. A cube belongs to the part whose bone is the nearest above it; what is in none keeps its own.
	 * @param {{ name: string, bones: string[] }[]} list bones by name
	 */
	join(list) {
		const names = this.natural.slice();
		this.bones.forEach((bone, i) => {
			const part = list.find(({ bones }) => bones.includes(bone.name));
			// Parents come first, so theirs is already known.
			if (part) names[i] = part.name;
			else if (bone.parent >= 0 && list.some(({ name }) => name === names[bone.parent])) names[i] = names[bone.parent];
		});
		this.#setParts(names, [...list, ...this.tops.map(({ name, bone }) => ({ name, bones: this.bones[bone] ? [this.bones[bone].name] : [] }))]);
	}

	/** `names`: part of every bone. `list`: the parts in the order to show; several may have the same name. */
	#setParts(names, list) {
		const { part } = this.geometry.attributes;
		const used = new Set(Array.from(this.faceBones, (bone) => names.at(bone)));
		const parts = new Map();
		for (const { name, bones } of list) {
			if (!used.has(name)) continue;
			if (!parts.has(name)) parts.set(name, { key: name, name, bones: [] });
			parts.get(name).bones.push(...bones.filter((bone) => this.bones.some((own, i) => own.name === bone && names[i] === name)));
		}
		this.parts = [...parts.values()];
		const keys = [...parts.keys()];
		this.faceBones.forEach((bone, face) => part.array.fill(keys.indexOf(names.at(bone)) + 1, face * 4, face * 4 + 4));
		part.needsUpdate = true;
	}

	/** Centre and size of the model at rest, with room for all it reaches in the clip that `View.play` shows. */
	#measure() {
		this.idle = this.clips.find((clip) => clip.loop === 'loop') ?? null;
		this.pose();
		const box = new THREE.Box3().setFromBufferAttribute(this.geometry.attributes.position);
		this.centre = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
		this.radius = box.isEmpty() ? 1 : Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.5);
		// Turning round, only the widest point at each height matters.
		const step = this.radius / 24;
		/** For each height: how wide, and the lowest and highest point there. */
		const levels = [];
		const reach = () => {
			const { centre, geometry } = this;
			const { array } = geometry.attributes.position;
			for (let i = 0; i < array.length; i += 3) {
				const x = array[i] - centre.x, y = array[i + 1] - centre.y, z = array[i + 2] - centre.z;
				const wide = Math.sqrt(x * x + z * z);
				const ring = (levels[Math.round(y / step) + 1000] ??= [0, y, y]);
				if (wide > ring[0]) ring[0] = wide;
				if (y < ring[1]) ring[1] = y;
				else if (y > ring[2]) ring[2] = y;
			}
		};
		reach();
		if (this.idle) for (let i = 0; i < 8; i++) (this.pose(this.idle, (this.idle.length * i) / 8), reach());
		this.rings = levels.flatMap(([wide, low, high]) => (low === high ? [[wide, low]] : [[wide, low], [wide, high]]));
		for (const ring of this.rings) this.radius = Math.max(this.radius, Math.hypot(...ring));
	}

	/**
	 * Moves the corners to where they are at a time of a clip, or at rest.
	 * @param {{ root: THREE.Matrix4, bones: (moved: { turn: number[], place: number[], size: number[] }[]) => void } | null} [held] in somebody's hand: where all of it is, and what may still change the bones
	 */
	pose(clip = null, at = 0, held = null) {
		const key = held ? '' : clip ? `${clip.uuid} ${at}` : 'rest';
		if (this.posed === key && key) return;
		this.posed = key;
		const moves = clip && this.moves.get(clip.uuid);
		const [place, turn, scale, angles] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(), new THREE.Euler()];
		const all = this.bones.map((bone, i) => {
			const move = moves?.[i];
			const value = (which, still) => (move?.[which] && valueAt(move[which], at, clip.loop === 'loop')) ?? still;
			return { turn: value('rotation', [0, 0, 0]), place: value('position', [0, 0, 0]), size: value('scale', [1, 1, 1]) };
		});
		held?.bones(all);
		this.bones.forEach((bone, i) => {
			place.copy(bone.place);
			angles.copy(bone.turn);
			scale.copy(ONE);
			const { turn: turned, place: moved, size: grown } = all[i];
			angles.set(angles.x + radians(turned[0]), angles.y + radians(turned[1]), angles.z + radians(turned[2]), 'ZYX');
			place.add(scale.set(...moved));
			scale.set(...grown.map((size) => size || 0.00001));
			bone.world.compose(place, turn.setFromEuler(angles), scale);
			if (bone.parent >= 0) bone.world.premultiply(this.bones[bone.parent].world);
			else if (held) bone.world.premultiply(held.root);
		});
		const { local, normals, faceBones } = this;
		const { position, normal } = this.geometry.attributes;
		const [places, ways] = [position.array, normal.array];
		const still = held?.root ?? new THREE.Matrix4();
		for (let face = 0; face < faceBones.length; face++) {
			const m = (this.bones[faceBones[face]]?.world ?? still).elements;
			for (let i = face * 12; i < face * 12 + 12; i += 3) {
				const x = local[i], y = local[i + 1], z = local[i + 2];
				places[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
				places[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
				places[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
				const a = normals[i], b = normals[i + 1], c = normals[i + 2];
				ways[i] = m[0] * a + m[4] * b + m[8] * c;
				ways[i + 1] = m[1] * a + m[5] * b + m[9] * c;
				ways[i + 2] = m[2] * a + m[6] * b + m[10] * c;
			}
		}
		position.needsUpdate = normal.needsUpdate = true;
	}

	/** Lays the faces in order from far to near for a camera. */
	sort(eye) {
		const { array } = this.geometry.attributes.position;
		for (const entry of this.order) {
			const i = entry.face * 12;
			// The middle of a face lies between its first and last corner.
			entry.depth = ((array[i] + array[i + 9]) / 2 - eye.x) ** 2 + ((array[i + 1] + array[i + 10]) / 2 - eye.y) ** 2 + ((array[i + 2] + array[i + 11]) / 2 - eye.z) ** 2;
		}
		index(this.mist, this.order.filter(({ texture }) => this.textures[texture].misty || this.textures[texture].mode === 'additive').sort((a, b) => b.depth - a.depth));
	}

	/** How far away a camera has to stand to have all of it in view from every side. The view reaches `wide` and `tall` to each side at distance 1. */
	distance(pitch, wide, tall) {
		const [sin, cos] = [Math.sin(radians(pitch)), Math.cos(radians(pitch))];
		let far = 0;
		for (const [ring, y] of this.rings) {
			for (let i = 0; i < 12; i++) {
				const [side, front] = [ring * Math.sin((i * Math.PI) / 6), ring * Math.cos((i * Math.PI) / 6)];
				far = Math.max(far, front * cos + y * sin + Math.max(Math.abs(side) / wide, Math.abs(y * cos - front * sin) / tall));
			}
		}
		return Math.max(far, 1);
	}

	/** Views that show it. Without any, and forgotten by `open`, its memory on the graphics card is given back. If it is shown again, it is loaded again. */
	hold(by) {
		this.holders += by;
		if (this.holders || this.kept) return;
		this.geometry.dispose();
		this.mist.dispose();
		for (const { map } of this.textures) map?.dispose();
	}
}

/** Where on its texture the four corners of a face lie: 0 to 1 across, and down one frame of it. */
function uv(face, box, texture) {
	let [left, top, right, bottom] = face.uv ?? [0, 0, 0, 0];
	if (box) {
		// Blockbench keeps a little away from the neighbour here.
		const shrink = (a, b) => (a > b ? [a - 1 / 64, b + 1 / 64] : [a + 1 / 64, b - 1 / 64]);
		[left, right] = shrink(left, right);
		[top, bottom] = shrink(top, bottom);
	}
	const [wide, tall] = [texture?.uvWidth ?? 16, (texture?.uvHeight ?? 16) * (texture?.frames ?? 1)];
	let corners = [[left, top], [right, top], [left, bottom], [right, bottom]].map(([x, y]) => [x / wide, y / tall]);
	for (let turned = face.rotation || 0; turned > 0; turned -= 90) corners = [corners[2], corners[0], corners[3], corners[1]];
	return corners;
}
/** Two triangles for each face, and a group wherever the texture changes. */
function index(geometry, order) {
	if (geometry.index?.count !== order.length * 6) geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(order.length * 6), 1));
	geometry.clearGroups();
	order.forEach(({ face, texture }, i) => {
		const at = face * 4;
		geometry.index.array.set([at, at + 2, at + 1, at + 2, at + 3, at + 1], i * 6);
		if (order[i - 1]?.texture !== texture) geometry.addGroup(i * 6, 0, texture);
		geometry.groups.at(-1).count += 6;
	});
	geometry.index.needsUpdate = true;
}

const models = new Map();
/**
 * Fetches and prepares a model. The last dozen are kept, so what an address leads to must not change.
 * @param {string} url
 * @returns {Promise<Model>}
 */
export function open(url) {
	const known = models.get(url);
	const model = known ?? load(url);
	models.delete(url);
	models.set(url, model);
	if (known) return model;
	model.catch(() => models.delete(url));
	if (models.size > 12) {
		const [oldest, gone] = models.entries().next().value;
		models.delete(oldest);
		gone.then((model) => ((model.kept = false), model.hold(0)), () => {});
	}
	return model;
}
async function load(url) {
	const answer = await fetch(url);
	if (!answer.ok) throw new Error(`${answer.status} ${url}`);
	const data = await answer.json();
	const format = data.meta?.model_format ?? 'free';
	const resolution = [data.resolution?.width || 16, data.resolution?.height || 16];
	const model = new Model(data, await Promise.all((data.textures ?? []).map((texture) => readTexture(texture, format, resolution))));
	model.kept = true;
	return model;
}

// ---- drawing

const VERTEX = `
	attribute float plane;
	attribute float part;
	uniform float frame;
	uniform float frames;
	uniform float lit;
	centroid varying vec2 vUv;
	varying vec3 vNormal;
	varying vec3 vPlace;
	varying float light;
	varying float flatness;
	varying float chosen;
	varying float vPart;
	void main() {
		vUv = uv + vec2(0.0, frame / frames);
		vec3 n = normalize(normal);
		// Blockbench's own light.
		light = (1.0 + n.y) * 0.25 - 0.15 * n.x * n.x + 0.05 * n.z * n.z + 0.5;
		vNormal = mat3(viewMatrix) * n;
		flatness = plane;
		vPart = part;
		chosen = part == lit ? 1.0 : 0.0;
		vec4 place = viewMatrix * vec4(position, 1.0);
		vPlace = place.xyz;
		gl_Position = projectionMatrix * place;
	}`;
const SHARED = `
	precision highp float;
	uniform sampler2D map;
	uniform bool bare;
	uniform bool emissive;
	centroid varying vec2 vUv;
	varying vec3 vNormal;
	varying vec3 vPlace;
	varying float light;
	varying float flatness;
	varying float chosen;
	varying float vPart;
	vec4 painted() {
		return bare ? vec4(0.72, 0.74, 0.76, 1.0) : texture2D(map, vUv);
	}
	const vec3 YELLOW = vec3(1.0, 0.808, 0.227);
	`;
const PAINT = `${SHARED}
	uniform sampler2D glow;
	uniform bool glows;
	uniform bool mist;
	uniform bool sharp;
	void main() {
		vec4 colour = painted();
		if (colour.a < (emissive ? 0.01 : 0.1)) discard;
		bool whole = emissive || sharp || colour.a > 0.985;
		#ifdef MIST
			if (whole && !mist) discard;
			// Both sides of a plane lie in the same place and would count twice.
			if (flatness > 0.5 && dot(vNormal, vPlace) > 0.0) discard;
		#else
			if (!whole) discard;
		#endif
		vec4 shine = glows ? texture2D(glow, vUv) : vec4(0.0);
		float bright = mix(light, 1.0, max(shine.r, max(shine.g, shine.b)) > 0.02 ? shine.a : 0.0);
		if (emissive) bright = mix(1.0, light, colour.a);
		gl_FragColor = vec4(mix(colour.rgb * bright, YELLOW, chosen * 0.22), whole ? 1.0 : colour.a);
	}`;
/** In clay a see-through pixel of a body is only paint that is not there yet. On a plane the drawing is the shape. */
const FACING = `${SHARED}
	uniform float middle;
	vec3 facing() {
		if (flatness > 0.5 && painted().a < 0.1) discard;
		vec3 n = normalize(vNormal);
		// Not gl_FrontFacing: a mirrored part would look away.
		return dot(n, vPlace) > 0.0 ? -n : n;
	}`;
/** Direction and depth of what is in front, for every pixel. */
const MEASURE = `${FACING}
	void main() {
		gl_FragColor = vec4(facing(), -vPlace.z - middle);
	}`;
/**
 * From straight ahead every face of a cube model points the same way and would be one flat grey. So a pixel also gets
 * darker beside something that stands in front of it, lighter the nearer it is, and a line where the depth jumps.
 */
const CLAY = `${FACING}
	uniform sampler2D sheet;
	uniform vec2 pixels;
	uniform float line;
	uniform float unit;
	uniform float reach;
	vec3 n;
	float depth;
	/** How far a neighbour stands in front of this surface, if the surface went on straight. Behind is negative. */
	float before(vec2 way, out bool empty, out vec3 other) {
		vec4 there = texture2D(sheet, (gl_FragCoord.xy + way) / pixels);
		other = there.xyz;
		empty = dot(other, other) < 0.25;
		vec2 step = way / unit;
		return depth + dot(n.xy, step) / max(n.z, 0.12) - there.w;
	}
	void main() {
		n = facing();
		depth = -vPlace.z - middle;
		float lightness = 0.5 + 0.56 * max(dot(n, vec3(-0.35, 0.8, 0.49)), 0.0);
		lightness *= 1.0 - 0.2 * clamp(depth / reach, -1.0, 1.0);
		bool empty;
		vec3 other;
		float shut = 0.0;
		for (int i = 0; i < 16; i++) {
			float turn = float(i) * 0.7854 + (i < 8 ? 0.0 : 0.39);
			float gap = before(vec2(cos(turn), sin(turn)) * max((i < 8 ? 1.1 : 3.4) * unit, 2.0), empty, other);
			if (!empty) shut += smoothstep(0.08, 0.9, gap) * (1.0 - smoothstep(7.0, 16.0, gap));
		}
		lightness *= 1.0 - 0.75 * shut / 16.0;
		float edge = 0.0;
		for (int i = 0; i < 4; i++) {
			vec2 way = i == 0 ? vec2(1, 0) : i == 1 ? vec2(-1, 0) : i == 2 ? vec2(0, 1) : vec2(0, -1);
			float gap = before(way * line, empty, other);
			if (empty) edge = max(edge, 0.3);
			else if (gap < -0.2) edge = max(edge, 0.32);
			else if (dot(n, other) < 0.92) edge = max(edge, 0.12);
		}
		lightness *= 1.0 - edge;
		vec3 colour = vec3(0.8, 0.78, 0.75) * lightness;
		gl_FragColor = vec4(mix(colour, YELLOW * (0.35 + 0.65 * lightness), chosen * 0.45), 1.0);
	}`;
/** Which part each pixel belongs to. With `lit` only that part, and through whatever stands in front of it. */
const NUMBER = `${SHARED}
	uniform float lit;
	uniform bool cut;
	void main() {
		if (lit > 0.0 && chosen < 0.5) discard;
		if ((cut || flatness > 0.5) && painted().a < 0.1) discard;
		gl_FragColor = vec4(vPart, 0.0, 0.0, 1.0);
	}`;
/** A line around what NUMBER has drawn. */
const OUTLINE = `
	precision highp float;
	uniform sampler2D sheet;
	uniform vec2 pixels;
	uniform float line;
	void main() {
		if (texture2D(sheet, gl_FragCoord.xy / pixels).r > 0.5) discard;
		float near = 99.0;
		for (int x = -4; x <= 4; x++) for (int y = -4; y <= 4; y++) {
			vec2 way = vec2(x, y);
			if (texture2D(sheet, (gl_FragCoord.xy + way) / pixels).r > 0.5) near = min(near, length(way));
		}
		float strong = 1.0 - smoothstep(line, line + 1.0, near);
		if (strong <= 0.0) discard;
		gl_FragColor = vec4(1.0, 0.808, 0.227, strong);
	}`;

/** How far a picture reaches up and down at distance 1: 30 degrees in all, as on the desk. */
const HALF = Math.tan(radians(15));
const CLEAR = new THREE.Color(0);

/** The one renderer and what belongs to it, made when the first picture is drawn. */
let studio;
function start() {
	const canvas = document.createElement('canvas');
	const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
	const type = renderer.extensions.has('EXT_color_buffer_float') ? THREE.FloatType : THREE.HalfFloatType;
	const sheet = new THREE.WebGLRenderTarget(16, 16, { type, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
	const uniforms = {
		map: { value: null }, glow: { value: null }, glows: { value: false }, bare: { value: false }, emissive: { value: false }, mist: { value: false }, sharp: { value: false }, frame: { value: 0 }, frames: { value: 1 },
		lit: { value: 0 }, cut: { value: false }, sheet: { value: sheet.texture }, pixels: { value: new THREE.Vector2(16, 16) }, line: { value: 1 }, unit: { value: 1 }, reach: { value: 1 }, middle: { value: 0 },
	};
	const material = (fragmentShader, more) => new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader, side: THREE.DoubleSide, ...more });
	const looks = {
		paint: material(PAINT),
		mist: material(PAINT, { defines: { MIST: 1 }, transparent: true, depthWrite: false }),
		measure: material(MEASURE), clay: material(CLAY), number: material(NUMBER),
	};
	const scene = new THREE.Scene();
	const [body, mist] = [new THREE.Mesh(), new THREE.Mesh()];
	const around = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms, vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: OUTLINE, transparent: true, depthTest: false, depthWrite: false }));
	for (const mesh of [body, mist, around]) {
		mesh.frustumCulled = false;
		scene.add(mesh);
	}
	const arms = new THREE.Group();
	arms.visible = false;
	scene.add(arms);
	studio = { arms, canvas, renderer, sheet, uniforms, looks, scene, body, mist, around, camera: new THREE.Camera(), wide: 0, tall: 0 };
	// One material for all textures: they are changed between the groups of a geometry.
	body.onBeforeRender = mist.onBeforeRender = (_, __, ___, ____, look, { materialIndex }) => {
		const { map, glow, mode, frames, front } = studio.textures[materialIndex];
		uniforms.map.value = map;
		uniforms.bare.value = !map;
		uniforms.glow.value = glow ?? null;
		uniforms.glows.value = !!glow;
		uniforms.emissive.value = mode === 'emissive';
		uniforms.mist.value = mode === 'additive';
		uniforms.frames.value = frames;
		uniforms.frame.value = studio.frames[materialIndex] ?? 0;
		look.side = front && (look === looks.paint || look === looks.mist) ? THREE.FrontSide : THREE.DoubleSide;
		look.blending = mode === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending;
		look.uniformsNeedUpdate = true;
	};
	canvas.addEventListener('webglcontextrestored', () => views.forEach((view) => view.stir()));
	return studio;
}
/** Room for a picture. It only grows: a new size costs more than unused pixels. */
function room(width, height) {
	const { renderer, sheet, uniforms } = studio ?? start();
	if (width > studio.wide || height > studio.tall) {
		studio.wide = Math.max(width, studio.wide);
		studio.tall = Math.max(height, studio.tall);
		renderer.setSize(studio.wide, studio.tall, false);
		sheet.setSize(studio.wide, studio.tall);
		uniforms.pixels.value.set(studio.wide, studio.tall);
	}
	renderer.setViewport(0, 0, width, height);
	sheet.viewport.set(0, 0, width, height);
	renderer.setClearColor(CLEAR, 0);
}
/** As the game shows what is in the hand: the eye at nought, 70 degrees high. `arms`: what else is there to see. */
export function paintHeld(context, model, arms, width, height, at) {
	room(width, height);
	const { camera, uniforms, looks } = studio;
	studio.textures = model.textures;
	studio.frames = model.textures.map((texture) => frameAt(texture, at));
	camera.position.set(0, 0, 0);
	camera.quaternion.identity();
	camera.updateMatrixWorld();
	const top = 0.8 * Math.tan(radians(35)), side = (top * width) / height;
	camera.projectionMatrix.makePerspective(-side, side, top, -top, 0.8, 400);
	camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
	uniforms.lit.value = 0;
	uniforms.cut.value = true;
	uniforms.sharp.value = !model.misty;
	studio.arms.add(arms);
	studio.arms.visible = true;
	pass(model, looks.paint, null, model.misty);
	studio.arms.visible = false;
	studio.arms.remove(arms);
	context.clearRect(0, 0, width, height);
	copy(context, width, height);
}
const copy = (context, width, height, x = 0) => context.drawImage(studio.canvas, 0, studio.tall - height, width, height, x, 0, width, height);

/**
 * Where a picture is taken from. yaw 0 looks at the front (north, -Z).
 * @typedef {{ yaw: number, pitch: number, far: number, frame: [number, number, number, number] }} Shot `frame`: left, right, bottom, top at distance 1
 */
function stand(model, { yaw, pitch, far, frame }) {
	const { camera } = studio;
	const [turn, lean] = [radians(yaw), radians(pitch)];
	camera.position.set(Math.sin(turn) * Math.cos(lean), Math.sin(lean), -Math.cos(turn) * Math.cos(lean)).multiplyScalar(far).add(model.centre);
	camera.lookAt(model.centre);
	camera.updateMatrixWorld();
	// As tight as possible: the two sides of a plane are a thousandth apart.
	const near = Math.max(far - model.radius * 1.02, far / 100);
	const [left, right, bottom, top] = frame.map((side) => side * near);
	camera.projectionMatrix.makePerspective(left, right, top, bottom, near, far + model.radius * 1.02);
	camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}
/** Draws one look of the model, into the canvas or the sheet. */
function pass(model, look, target = null, mist = false) {
	const { renderer, scene, body, around, camera, looks } = studio;
	body.visible = true;
	around.visible = false;
	studio.mist.visible = mist;
	body.geometry = model.geometry;
	body.material = model.textures.map(() => look);
	if (mist) {
		model.sort(camera.position);
		studio.mist.geometry = model.mist;
		studio.mist.material = model.textures.map(() => looks.mist);
	}
	renderer.setRenderTarget(target);
	renderer.render(scene, camera);
}
/**
 * Draws the model as it is posed into the lower left corner of the shared canvas.
 * @param {Model} model
 * @param {Shot} shot
 * @param {{ clay?: boolean, lit?: number, at?: number, dots?: number }} [options] `lit`: number of a part, from 1; `at`: seconds, for animated textures; `dots`: pixels in one of the page's
 */
function paint(model, shot, width, height, { clay = false, lit = 0, at = 0, dots = 1 } = {}) {
	room(width, height);
	const { renderer, sheet, uniforms, looks, body, around, camera, scene } = studio;
	studio.textures = model.textures;
	studio.frames = model.textures.map((texture) => frameAt(texture, at));
	stand(model, shot);
	const naked = clay || model.textures.length < 2;
	uniforms.lit.value = lit;
	uniforms.cut.value = !naked;
	uniforms.sharp.value = !model.misty;
	if (naked) {
		uniforms.middle.value = shot.far;
		uniforms.reach.value = Math.max(model.radius, 1);
		uniforms.unit.value = Math.max(0.01, height / (shot.frame[3] - shot.frame[2]) / shot.far);
		uniforms.line.value = Math.max(1, height / 900);
		pass(model, looks.measure, sheet);
		pass(model, looks.clay);
	} else pass(model, looks.paint, null, model.misty);
	if (!lit) return;
	uniforms.line.value = Math.min(1.6 * dots, 3);
	pass(model, looks.number, sheet);
	body.visible = studio.mist.visible = false;
	around.visible = true;
	renderer.autoClear = false;
	renderer.setRenderTarget(null);
	renderer.render(scene, camera);
	renderer.autoClear = true;
}
/** Number of the part at a pixel of such a picture, counted from its upper left corner, or the nearest one within `slack`. 0 for none. */
function partAt(model, shot, width, height, x, y, clay, slack) {
	room(width, height);
	const { renderer, sheet, uniforms, looks } = studio;
	studio.textures = model.textures;
	studio.frames = [];
	stand(model, shot);
	uniforms.lit.value = 0;
	uniforms.cut.value = !clay;
	pass(model, looks.number, sheet);
	const side = slack * 2 + 1;
	const found = new Float32Array(side * side * 4);
	const [left, low] = [Math.round(x) - slack, height - 1 - Math.round(y) - slack];
	if (left < 0 || low < 0 || left + side > studio.wide || low + side > studio.tall) return 0;
	const numbers = sheet.texture.type === THREE.FloatType ? found : new Uint16Array(found.length);
	renderer.readRenderTargetPixels(sheet, left, low, side, side, numbers);
	let [best, nearest] = [0, Infinity];
	for (let i = 0; i < side * side; i++) {
		const number = numbers === found ? found[i * 4] : THREE.DataUtils.fromHalfFloat(numbers[i * 4]);
		const away = Math.hypot((i % side) - slack, Math.floor(i / side) - slack);
		if (number > 0.5 && away < nearest) [best, nearest] = [Math.round(number), away];
	}
	return best;
}

// ---- one picture that can be turned

const views = new Set();
const HOME = { yaw: 35, pitch: 12 };

export class View {
	#canvas;
	#context;
	#options;
	#model = null;
	#yaw = HOME.yaw;
	#pitch = HOME.pitch;
	#home = HOME;
	#zoom = 1;
	/** Where the middle of the picture lies when zoomed in, in halves of the picture. */
	#shift = [0, 0];
	#lit = null;
	/** When playing began, or null. */
	#since = null;
	#due = 0;
	#drawn = '';
	#dots = 1;
	#seen = true;
	#end = new AbortController();
	#watchers;

	/**
	 * @param {HTMLCanvasElement} canvas its size comes from the style sheet
	 * @param {{ clay?: boolean, onpick?: (part: Part | null, at: { x: number, y: number }) => void, onturn?: (yaw: number, pitch: number) => void }} [options]
	 *   `onpick`: a click, in client coordinates; `onturn`: only when a person turns it, not when `yaw` or `pitch` is set
	 */
	constructor(canvas, { clay = false, onpick, onturn } = {}) {
		this.#canvas = canvas;
		this.#context = canvas.getContext('2d');
		this.#options = { clay, onpick, onturn };
		canvas.style.touchAction = 'pan-y';
		this.#watchers = [
			new ResizeObserver(([{ contentRect }]) => this.#fit(contentRect)),
			new IntersectionObserver((entries) => {
				this.#seen = entries.at(-1).isIntersecting;
				if (this.#seen) this.stir();
			}, { rootMargin: '100px' }),
		];
		for (const watcher of this.#watchers) watcher.observe(canvas);
		this.#listen();
		views.add(this);
	}

	/**
	 * Shows a model, from the side it is looked at now unless told otherwise.
	 * @param {Model} model
	 */
	show(model, { clay, yaw, pitch } = {}) {
		model?.hold(1);
		this.#model?.hold(-1);
		this.#model = model;
		if (clay !== undefined) this.#options.clay = clay;
		if (yaw !== undefined || pitch !== undefined) {
			this.#home = { yaw: yaw ?? this.#yaw, pitch: pitch ?? this.#pitch };
			this.#turn(this.#home.yaw, this.#home.pitch);
		}
		this.stir();
	}
	get yaw() {
		return this.#yaw;
	}
	set yaw(yaw) {
		this.#turn(yaw, this.#pitch);
	}
	get pitch() {
		return this.#pitch;
	}
	set pitch(pitch) {
		this.#turn(this.#yaw, pitch);
	}
	/** @param {string | null} key of a part */
	highlight(key) {
		this.#lit = key;
		this.stir();
	}
	/** Moves the first clip that loops, and the textures. */
	play(on) {
		if (!on) this.#since = null;
		else this.#since ??= performance.now();
		this.stir();
	}
	dispose() {
		this.#end.abort();
		for (const watcher of this.#watchers) watcher.disconnect();
		cancelAnimationFrame(this.#due);
		this.#due = -1;
		this.#model?.hold(-1);
		this.#model = null;
		views.delete(this);
	}

	/** Something changed: draws with the next picture of the screen. */
	stir() {
		this.#drawn = '';
		this.#ask();
	}
	#ask() {
		if (!this.#due) this.#due = requestAnimationFrame(() => ((this.#due = 0), this.#draw()));
	}
	#fit({ width, height }) {
		this.#dots = Math.min(devicePixelRatio || 1, 2);
		const [wide, tall] = [Math.round(width * this.#dots), Math.round(height * this.#dots)];
		if (wide === this.#canvas.width && tall === this.#canvas.height) return;
		// This empties the canvas, so it is drawn at once.
		Object.assign(this.#canvas, { width: wide, height: tall });
		this.#drawn = '';
		this.#draw();
	}
	#shot() {
		const wide = (HALF * this.#canvas.width) / this.#canvas.height;
		const away = (pitch) => this.#model.distance(pitch, wide * 0.94, HALF * 0.94);
		// Not nearer from above, where a sword is only a dot.
		const far = Math.max(away(this.#home.pitch), away(this.#pitch));
		const side = (half, end, shift) => (half * (end + shift)) / this.#zoom;
		const [x, y] = this.#shift.map((shift) => shift * this.#zoom);
		return { yaw: this.#yaw, pitch: this.#pitch, far, frame: [side(wide, -1, x), side(wide, 1, x), side(HALF, -1, y), side(HALF, 1, y)] };
	}
	#pose() {
		const at = this.#since === null ? 0 : (performance.now() - this.#since) / 1000;
		const { idle } = this.#model;
		this.#model.pose(this.#since === null ? null : idle, idle ? at % Math.max(idle.length, 0.05) : 0);
		return at;
	}
	#draw() {
		const { width, height } = this.#canvas;
		if (!this.#model || !width || !height || !this.#seen) return;
		const model = this.#model;
		const at = this.#pose();
		// While only textures move there is not something new each time.
		const now = model.idle && this.#since !== null ? '' : `drawn ${model.textures.map((texture) => frameAt(texture, at))}`;
		if (!now || now !== this.#drawn) {
			paint(model, this.#shot(), width, height, { clay: this.#options.clay, lit: model.parts.findIndex(({ key }) => key === this.#lit) + 1, at, dots: this.#dots });
			this.#context.clearRect(0, 0, width, height);
			copy(this.#context, width, height);
			this.#drawn = now;
		}
		if (this.#since !== null && (model.idle || model.flicker)) this.#ask();
	}

	#turn(yaw, pitch) {
		this.#yaw = ((yaw % 360) + 360) % 360;
		this.#pitch = Math.min(Math.max(pitch, -60), 80);
		this.stir();
	}
	/** Zooms so that the point under the finger stays where it is. */
	#magnify(by, clientX, clientY) {
		const box = this.#canvas.getBoundingClientRect();
		const point = [((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2];
		const zoom = Math.min(Math.max(this.#zoom * by, 1), 4);
		const most = 1 - 1 / zoom;
		this.#shift = this.#shift.map((shift, i) => Math.min(Math.max(shift + point[i] / this.#zoom - point[i] / zoom, -most), most));
		this.#zoom = zoom;
		this.stir();
	}
	#pick({ clientX, clientY }) {
		if (!this.#model || !this.#options.onpick) return;
		const box = this.#canvas.getBoundingClientRect();
		const { width, height } = this.#canvas;
		this.#pose();
		const part = partAt(this.#model, this.#shot(), width, height, ((clientX - box.left) / box.width) * width, ((clientY - box.top) / box.height) * height, this.#options.clay, Math.round(4 * this.#dots));
		this.#options.onpick(this.#model.parts[part - 1] ?? null, { x: clientX, y: clientY });
	}
	#listen() {
		const canvas = this.#canvas;
		const on = (name, act, more) => canvas.addEventListener(name, act, { signal: this.#end.signal, ...more });
		const fingers = new Map();
		/** Where the first finger went down, until it has moved. */
		let still = null;
		const gap = () => {
			const [a, b] = [...fingers.values()];
			return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
		};
		on('pointerdown', (event) => {
			if (event.button) return;
			canvas.setPointerCapture(event.pointerId);
			fingers.set(event.pointerId, event);
			still = fingers.size === 1 ? event : null;
		});
		on('pointermove', (event) => {
			const last = fingers.get(event.pointerId);
			if (!last) return;
			if (still && Math.hypot(event.clientX - still.clientX, event.clientY - still.clientY) < 4) return;
			still = null;
			const before = fingers.size === 2 && gap();
			fingers.set(event.pointerId, event);
			if (fingers.size === 2) {
				const [a, b] = [...fingers.values()];
				return this.#magnify(gap() / Math.max(before, 1), (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
			}
			const up = event.pointerType === 'touch' ? 0 : event.clientY - last.clientY;
			this.#turn(this.#yaw + ((event.clientX - last.clientX) * 0.5) / this.#zoom, this.#pitch + (up * 0.5) / this.#zoom);
			this.#options.onturn?.(this.#yaw, this.#pitch);
		});
		const lift = (event) => {
			const picked = still && fingers.has(event.pointerId) && event.type === 'pointerup';
			fingers.delete(event.pointerId);
			still = null;
			if (picked) this.#pick(event);
		};
		on('pointerup', lift);
		on('pointercancel', lift);
		on('wheel', (event) => {
			// Nothing left to zoom out of: the page scrolls.
			if (event.deltaY > 0 && this.#zoom === 1) return;
			event.preventDefault();
			this.#magnify(Math.exp(-event.deltaY * (event.deltaMode ? 0.05 : 0.0015)), event.clientX, event.clientY);
		}, { passive: false });
		on('dblclick', () => {
			this.#zoom = 1;
			this.#shift = [0, 0];
			this.#turn(this.#home.yaw, this.#home.pitch);
			this.#options.onturn?.(this.#yaw, this.#pitch);
		});
	}
}

// ---- pictures for elsewhere

/**
 * Pictures of a whole turn side by side, cut close to the model. The axis it turns around is the middle of each.
 * @param {Model} model
 * @param {{ clay?: boolean, frames?: number, height?: number, sway?: number, yaw?: number, pitch?: number }} [options]
 *   `height` in real pixels; `sway`: instead of turning round it swings by so many degrees to each side of `yaw` and back
 * @returns {Promise<{ canvas: HTMLCanvasElement, w: number, h: number, n: number }>}
 */
export async function sprite(model, { clay = false, frames: n = 24, height = 300, sway = 0, yaw = HOME.yaw, pitch = HOME.pitch } = {}) {
	const yaws = Array.from({ length: n }, (_, i) => yaw + (sway ? sway * Math.sin((i / n) * Math.PI * 2) : (i / n) * 360));
	model.pose();
	const far = model.distance(pitch, HALF, HALF);
	let [wide, low, high] = [0, Infinity, -Infinity];
	const { array } = model.geometry.attributes.position;
	const [sin, cos] = [Math.sin(radians(pitch)), Math.cos(radians(pitch))];
	for (const turn of new Set(yaws.map(radians))) {
		const [side, front] = [Math.sin(turn), Math.cos(turn)];
		for (let i = 0; i < array.length; i += 3) {
			const [x, y, z] = [array[i] - model.centre.x, array[i + 1] - model.centre.y, array[i + 2] - model.centre.z];
			const nearer = x * side - z * front;
			const away = far - nearer * cos - y * sin;
			wide = Math.max(wide, Math.abs(x * front + z * side) / away);
			low = Math.min(low, (y * cos - nearer * sin) / away);
			high = Math.max(high, (y * cos - nearer * sin) / away);
		}
	}
	if (!wide) [wide, low, high] = [HALF, -HALF, HALF];
	// No browser draws a much wider canvas.
	const tall = (high - low) * 1.02;
	const h = Math.round(Math.min(height, (16000 * tall) / (n * 2 * wide * 1.02)));
	const w = Math.max(2, 2 * Math.ceil((wide * 1.01 * h) / tall));
	const middle = (low + high) / 2;
	const frame = [(-tall * w) / h / 2, (tall * w) / h / 2, middle - tall / 2, middle + tall / 2];
	const canvas = Object.assign(document.createElement('canvas'), { width: w * n, height: h });
	const context = canvas.getContext('2d');
	let busy = performance.now();
	for (let i = 0; i < n; i++) {
		if (performance.now() - busy > 12) {
			await new Promise((resolve) => setTimeout(resolve));
			busy = performance.now();
		}
		// Somebody else may have posed it meanwhile.
		model.pose();
		paint(model, { yaw: yaws[i], pitch, far, frame }, w, h, { clay });
		copy(context, w, h, i * w);
	}
	return { canvas, w, h, n };
}

const solid = (geometry) => {
	if (!geometry.attributes.normal) geometry.computeVertexNormals();
	return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#c9cdd2', vertexColors: !!geometry.attributes.color, roughness: 0.8 }));
};
const LOADERS = {
	glb: async () => [(await import('three/addons/loaders/GLTFLoader.js')).GLTFLoader, (result) => result.scene],
	gltf: async () => LOADERS.glb(),
	obj: async () => [(await import('three/addons/loaders/OBJLoader.js')).OBJLoader, (result) => result],
	fbx: async () => [(await import('three/addons/loaders/FBXLoader.js')).FBXLoader, (result) => result],
	stl: async () => [(await import('three/addons/loaders/STLLoader.js')).STLLoader, solid],
	ply: async () => [(await import('three/addons/loaders/PLYLoader.js')).PLYLoader, solid],
};
/**
 * A picture of a 3D file (glb gltf obj fbx stl ply) from its front right, as a data: address.
 * @param {string} url
 * @param {number} size width and height
 * @param {string} [kind] its ending, where the address does not show it
 */
export async function photo(url, size, kind = new URL(url, location.href).pathname.split('.').pop()) {
	const [Loader, pick] = await LOADERS[kind.toLowerCase()]();
	// Textures that lie in other files arrive only after the model.
	const manager = new THREE.LoadingManager();
	const loaded = new Promise((resolve) => (manager.onLoad = resolve));
	const thing = pick(await new Loader(manager).loadAsync(url));
	await loaded;
	const box = new THREE.Box3().setFromObject(thing);
	const holder = new THREE.Group();
	thing.position.sub(box.getCenter(new THREE.Vector3()));
	holder.add(thing);
	holder.scale.setScalar(2 / (box.getSize(new THREE.Vector3()).length() || 1));
	const scene = new THREE.Scene();
	const sun = new THREE.DirectionalLight('#ffffff', 1.5);
	sun.position.set(-3, 5, 4);
	scene.add(holder, sun, new THREE.HemisphereLight('#ffffff', '#6b7a78', 1.5));
	const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 10);
	camera.position.set(1.8, 1.05, 2.75);
	camera.lookAt(0, 0, 0);
	room(size, size);
	studio.renderer.setRenderTarget(null);
	studio.renderer.render(scene, camera);
	const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
	copy(canvas.getContext('2d'), size, size);
	scene.traverse(({ geometry, material }) => {
		geometry?.dispose();
		for (const one of [material].flat()) {
			for (const value of Object.values(one ?? {})) if (value?.isTexture) value.dispose();
			one?.dispose();
		}
	});
	return canvas.toDataURL('image/png');
}
