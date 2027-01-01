// For desk_paint, behind helpers.js: what paints a surface as one thing. p is a pixel's place on the model.
const hash = (x, y = 0, z = 0) => {
	if (Array.isArray(x)) [x, y = 0, z = 0] = x;
	if (typeof x === 'string') x = [...x].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7);
	 const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };
/** Smooth, 0 to 1. noise(p, 4): patches of about 4 model pixels; noise([p.y / 9, a], 1): stretched as you like. */
const noise = (p, size = 4, seed = 0) => {
	const [x, y, z] = (Array.isArray(p) ? [p[0], p[1] ?? 0, p[2] ?? 0] : [p.x, p.y, p.z]).map((v) => v / size);
	const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)], ease = (t) => t * t * (3 - 2 * t), [a, b, c] = [ease(x - i), ease(y - j), ease(z - k)];
	let sum = 0;
	for (let n = 0; n < 8; n++) sum += hash(i + (n & 1) + seed * 17, j + (n >> 1 & 1), k + (n >> 2)) * (n & 1 ? a : 1 - a) * (n & 2 ? b : 1 - b) * (n & 4 ? c : 1 - c);
	return sum;
};
/** Wherever a pixel is wanted, [x, y] or [x, y, z] will do as well. */
const __place = (p) => (Array.isArray(p) ? { x: p[0], y: p[1] ?? 0, z: p[2] ?? 0 } : p);
const clamp = (v, low = 0, high = 1) => Math.min(high, Math.max(low, v));
/** Colours dark to light. The answer takes 0 to 1 and gives one of them, never something between: pixel art. */
const ramp = (...colors) => (colors = colors.flat(), (k) => colors[Math.round(clamp(k) * (colors.length - 1))]);
const __rgb = (color) => (Array.isArray(color) ? color : [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)));
const mix = (a, b, k) => { const [p, q] = [__rgb(a), __rgb(b)]; return '#' + p.map((v, i) => Math.round(v + (q[i] - v) * clamp(k)).toString(16).padStart(2, '0')).join(''); };
/** A line through points [x, y] or [x, y, z]. For a pixel: d distance to it, t 0 to 1 along it, s the same in model pixels, side -1 or 1, turn 0 to 1 around it. */
const path = (points, { curve = 0 } = {}) => {
	const line = curve ? smooth(points, curve) : points, flat = line[0].length < 3, at = [0];
	for (let i = 1; i < line.length; i++) at.push(at[i - 1] + V.len(V.sub(line[i], line[i - 1])));
	return (q) => {
		const p = __place(q);
		let best = 1e18, s = 0, side = 1, turn = 0;
		for (let i = 0; i + 1 < line.length; i++) {
			const a = line[i], b = line[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], dz = flat ? 0 : b[2] - a[2];
			const ex = p.x - a[0], ey = p.y - a[1], ez = flat ? 0 : p.z - a[2], long = dx * dx + dy * dy + dz * dz || 1e-9, t = clamp((ex * dx + ey * dy + ez * dz) / long);
			const rx = ex - dx * t, ry = ey - dy * t, rz = ez - dz * t, d = rx * rx + ry * ry + rz * rz;
			if (d >= best) continue;
			best = d; s = at[i] + Math.sqrt(long) * t; side = dx * ey - dy * ex < 0 ? -1 : 1;
			if (!flat) { const f = 1 / Math.sqrt(long), across = (-rx * dy + ry * dx) * f; turn = Math.atan2(rz, across) / (2 * Math.PI) + 0.5; }
		}
		return { d: Math.sqrt(best), t: s / (at.at(-1) || 1), s, side, turn };
	};
};
/** How far inside an outline [[x, y], ..] a pixel lies: 0 on the edge, more towards the middle, negative outside. */
const depthIn = (outline) => { const rim = path([...outline, outline[0]].map((q) => q.slice(0, 2))); return (at) => { const p = __place(at); return rim(p).d * (inside([p.x, p.y], outline) ? 1 : -1); }; };
/** Broken into uneven cells, as crystal, dry earth, scales, cobble. stretch: [x, y, z]. id 0 to 1 is the same all over a cell, rim is the distance to its border. */
const cells = (size, { seed = 0, stretch = [1, 1, 1] } = {}) => (p) => {
	const q = (Array.isArray(p) ? [p[0], p[1] ?? 0, p[2] ?? 0] : [p.x, p.y, p.z]).map((v, i) => v / size / stretch[i]), base = q.map(Math.floor);
	let first = 9, second = 9, id = 0;
	for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (let k = -1; k < 2; k++) {
		const c = [base[0] + i, base[1] + j, base[2] + k], h = hash(c[0] + seed, c[1], c[2]);
		const d = Math.hypot(c[0] + h - q[0], c[1] + hash(c[1], c[2] + seed, c[0]) - q[1], c[2] + hash(c[2], c[0], c[1] + seed) - q[2]);
		if (d < first) { second = first; first = d; id = h; } else if (d < second) second = d;
	}
	return { id, rim: (second - first) * size / 2 };
};
/** Rows of overlapping scales or feathers: s along the body (from the tail on), a across it, both in model pixels. tip 0 to 1 towards the free end, rim: the shadow line between them. */
const scales = (long, wide) => (s, a) => {
	const row = Math.floor(s / long), odd = row & 1 ? 0.5 : 0, c = a / wide + odd, x = (c - Math.floor(c)) * 2 - 1, y = s / long - row, low = Math.abs(x) ** 2 * 0.55;
	return y < low ? { id: hash(row - 1, Math.floor(a / wide + 0.5 - odd)), tip: clamp(1 - low + y), rim: true } : { id: hash(row, Math.floor(c)), tip: clamp((y - low) / (1 - low)) * 0.8, rim: y - low < 0.12 };
};
/** A crack or vein that glows, over what lies under it: vein(points, { color, core, width, curve })(p, '#under'). Bright in the middle, dark along its border, its light falls on what is near; it runs out thin. */
const vein = (points, { color = '#3ee08a', core = '#e8fff2', width = 0.5, reach = 4, curve = 0 } = {}) => {
	const line = path(points, { curve });
	return (p, under) => {
		const { d, t } = line(p), w = width * (1 - 0.6 * t);
		if (d < w * 0.5) return { color: core, glow: true };
		if (d < w) return { color, glow: true };
		if (under === null || typeof under === 'object') return under;
		if (d < w + 0.3) return mix(under, '#04060c', 0.55);
		return d < w * reach ? mix(under, color, Math.round(4 * (1 - d / (w * reach))) * 0.11) : under;
	};
};
/** Light on a pixel, 0 to 1, from the upper left, on the back as on the front, darker in nooks. rough: patches of brush strokes. */
const lit = (p, { rough = 0.1, size = 5 } = {}) => clamp(p.light - p.deep * 0.45 + (rough ? (noise(p, size) - 0.5) * 2 * rough : 0));

const __number = new Map();
const __colour = (c) => {
	if (Array.isArray(c)) return Math.round(c[0]) + Math.round(c[1]) * 256 + Math.round(c[2]) * 65536 + Math.round(c[3] ?? 255) * 16777216;
	if (c === 'clear') return 0;
	if (typeof c !== 'string') return null;
	if (!__number.has(c)) {
		if (!/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(c)) throw new Error('Not a colour: ' + c + '. Use "#rrggbb", [r, g, b, a] or { color, glow: true }.');
		__number.set(c, parseInt(c.slice(1, 3), 16) + parseInt(c.slice(3, 5), 16) * 256 + parseInt(c.slice(5, 7), 16) * 65536 + (c.length > 7 ? parseInt(c.slice(7), 16) : 255) * 16777216);
	}
	return __number.get(c);
};
const __paint = (make, { cubes, faces, frames }) => {
	if (typeof make !== 'function') throw new Error('Return a function: const metal = ramp("#1b1d2a", ..); return (p) => metal(lit(p));');
	const out = [], glow = [], L = [0.45, 0.76, -0.47], colours = new Set(), p = {}, moves = frames > 1 && make.toString().match(/\bframe\b|\bphase\b/) ? frames : 1;
	let shines = 0, painted = 0;
	for (const face of faces) {
		const [x1, x2, y1, y2] = face.u, px = [], shine = [], [name, bones] = cubes[face.c], limit = (v, low, high) => Math.min(Math.max(v, low + 0.02), Math.max(high - 0.02, low + 0.02));
		Object.assign(p, { nx: face.n[0], ny: face.n[1], nz: face.n[2], light: clamp(0.5 + 0.55 * V.dot([face.n[0], face.n[1], -Math.abs(face.n[2])], L)), cube: name, bone: bones[0] ?? '', bones, face: face.f, w: face.w, h: face.h });
		for (let frame = 0; frame < frames; frame++) for (let i = 0; i < face.w * face.h; i++) {
			if (frame >= moves) { px.push(px[i]); shine.push(shine[i]); continue; }
			const column = i % face.w, row = (i - column) / face.w, u = limit(face.x + column + 0.5, x1, x2), v = limit(face.y + row + 0.5, y1, y2);
			p.x = face.o[0] + face.a[0] * u + face.b[0] * v; p.y = face.o[1] + face.a[1] * u + face.b[1] * v; p.z = face.o[2] + face.a[2] * u + face.b[2] * v;
			if (face.cut && !face.cut.outlines.every(({ points, out }) => inside([face.cut.x[0] + face.cut.x[1] * u, face.cut.y[0] + face.cut.y[1] * v], points) !== !!out)) { px.push(0); shine.push(0); continue; }
			p.u = column; p.v = row; p.deep = face.s[i] === 'x' ? 1 : face.s[i] / 4; p.frame = frame; p.phase = frame / frames;
			if (face.now) { const c = face.now[i]; p.now = [c % 256, Math.floor(c / 256) % 256, Math.floor(c / 65536) % 256, Math.floor(c / 16777216)]; }
			const c = make(p), full = c && typeof c === 'object' && !Array.isArray(c), value = __colour(full ? c.color : c);
			px.push(value); shine.push(full && c.glow ? 1 : 0);
			if (value !== null) { painted++; colours.add(value); if (full && c.glow) shines++; }
		}
		out.push({ t: face.t, x: face.x, y: face.y, w: face.w, h: face.h, frames, px });
		glow.push(shine);
	}
	if (!painted) throw new Error('The function gave no colour for any of ' + out.reduce((sum, { px }) => sum + px.length, 0) + ' pixels: it answered null or nothing everywhere.');
	return { faces: out, glow, painted, colours: colours.size, shines };
};
