// What nearly every model needs worked out, in front of every desk_script. Points are model pixels, [x, y] seen from the
// front or [x, y, z]. Every helper returns cubes for bb_build, which wants exact: true for them.
const near = (value) => Math.round(value * 1000) / 1000;
const V = {
	add: (a, b) => a.map((v, i) => v + b[i]),
	sub: (a, b) => a.map((v, i) => v - b[i]),
	mul: (a, k) => a.map((v) => v * k),
	dot: (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0),
	len: (a) => Math.hypot(...a),
	unit: (a) => V.mul(a, 1 / (V.len(a) || 1)),
	cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
	mid: (a, b, k = 0.5) => a.map((v, i) => v * (1 - k) + b[i] * k),
};
/** From the grid of bb_reference (column, row) to the model: the front looks at you, so left in the picture is +x. */
const grid = (middle, bottom, scale = 1) => ([column, row, ...rest]) => [near((middle - column) * scale), near((bottom - row) * scale), ...rest];
/** A cube around `centre` with its own x and y axis. size: along x, y and the third. */
function turned(name, bone, centre, x, y, size) {
	const z = V.cross(x, y), degrees = 180 / Math.PI, pole = Math.abs(x[2]) > 0.99999;
	const cube = {
		name, bone, size: size.map(near), from: centre.map((v, i) => near(v - size[i] / 2)), pivot: centre.map(near),
		// Straight towards the viewer two of the angles turn the same way: then one of them does all of it.
		rotation: (pole ? [Math.atan2(-Math.sign(x[2]) * y[0], y[1]), -Math.sign(x[2]) * Math.PI / 2, 0] : [Math.atan2(y[2], z[2]), Math.asin(-x[2]), Math.atan2(x[1], x[0])]).map((angle) => near(angle * degrees)),
	};
	// [...between(..)] is as good as between(..) in a list.
	return Object.defineProperty(cube, Symbol.iterator, { value: function* () { yield cube; } });
}
/** A bar from a to b. `face`: where its depth points, the front if left out. over: how far it goes on at both ends. */
function between(name, bone, a, b, width, depth = width, { over = 0, face = [0, 0, 1] } = {}) {
	[a, b] = [a, b].map(([x, y, z = 0]) => [x, y, z]);
	const y = V.unit(V.sub(b, a));
	let x = V.cross(y, face);
	if (V.len(x) < 1e-6) x = V.cross(y, [1, 0, 0]);
	return turned(name, bone, V.mid(a, b), V.unit(x), y, [width, V.len(V.sub(b, a)) + 2 * over, depth]);
}
/** A smooth line through the points, `parts` pieces between two of them. Further numbers of a point go along. */
function smooth(points, parts = 3) {
	const out = [];
	for (let i = 0; i + 1 < points.length; i++) {
		const [p, q, r, s] = [points[i - 1] ?? points[i], points[i], points[i + 1], points[i + 2] ?? points[i + 1]];
		for (let j = 0; j < parts; j++) {
			const t = j / parts;
			out.push(q.map((v, k) => 0.5 * (2 * v + (r[k] - p[k]) * t + (2 * p[k] - 5 * v + 4 * r[k] - s[k]) * t * t + (3 * v - p[k] - 3 * r[k] + s[k]) * t * t * t)));
		}
	}
	return [...out, [...points.at(-1)]];
}
/** Claw, horn, tail, vine: points [x, y, z, width], thick first, the last with width 0.3 to 0.4. depth: of the width, 1 is round. */
function claw(name, bone, points, { parts = 2, depth = 0.8, over = 0.25 } = {}) {
	const line = smooth(points, parts);
	return line.slice(1).map((b, i) => {
		const a = line[i], width = (a[3] + b[3]) / 2, last = i === line.length - 2;
		const [from, to] = [a.slice(0, 3), b.slice(0, 3)], way = V.unit(V.sub(to, from));
		// Each reaches into the one before it, and no two next to each other end in the same plane.
		return between(`${name}_${i + 1}`, bone, V.sub(from, V.mul(way, i ? over * width : 0)), V.add(to, V.mul(way, last ? 0 : over * width)), width, width * depth + (i % 2) * 0.08);
	});
}
/** A ring or a part of one, in degrees, seen from the front. */
function ring(name, bone, [x, y, z = 0], radius, width, depth, { count = 12, from = 0, to = 360 } = {}) {
	const at = (angle) => [x + radius * Math.cos(angle * Math.PI / 180), y + radius * Math.sin(angle * Math.PI / 180), z];
	const step = (to - from) / count, over = width / 2 * Math.tan(Math.abs(step) * Math.PI / 360);
	return Array.from({ length: count }, (_, i) => between(`${name}_${i + 1}`, bone, at(from + i * step), at(from + (i + 1) * step), width, depth + (i % 2) * 0.06, { over }));
}
/** The outline made smaller by d on all sides, for the thicker middle of a blade. */
function shrink(outline, d) {
	const n = outline.length, sign = area(outline) > 0 ? 1 : -1;
	return outline.map((p, i) => {
		const a = V.unit(V.sub(p, outline[(i + n - 1) % n])), b = V.unit(V.sub(outline[(i + 1) % n], p));
		const inward = V.unit([-(a[1] + b[1]) * sign, (a[0] + b[0]) * sign]);
		return V.add(p, V.mul(inward, Math.min(d / Math.max(0.35, V.dot(inward, [-a[1] * sign, a[0] * sign])), d * 2.5)));
	});
}
const area = (outline) => outline.reduce((sum, a, i) => { const b = outline[(i + 1) % outline.length]; return sum + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
function inside([x, y], outline) {
	let is = false;
	for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
		const a = outline[i], b = outline[j];
		if (a[1] > y !== b[1] > y && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) is = !is;
	}
	return is;
}
/** Is the point in the outline, or no more than `slack` beside it? */
function holds(p, outline, slack) {
	if (inside(p, outline)) return true;
	for (let i = 0; i < outline.length; i++) {
		const a = outline[i], b = outline[(i + 1) % outline.length], dx = b[0] - a[0], dy = b[1] - a[1];
		const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
		if ((p[0] - a[0] - t * dx) ** 2 + (p[1] - a[1] - t * dy) ** 2 <= slack * slack) return true;
	}
	return false;
}
/**
 * Fills an outline [[x, y], ..] with long turned cubes that lie flush along its edges: smooth outside, no steps, points
 * that end in points. strip: widest cube along an edge. z: its middle. Sharp blade: cover(whole outline, 0.5 deep), then
 * cover(shrink(outline, 1.5), 1.4 deep), then cover(shrink(outline, 3), 2.2 deep).
 */
function cover(name, bone, outline, depth, { strip = 3, slack = 0.12, z = 0, fill = 14, step = 0.5 } = {}) {
	const P = area(outline) > 0 ? outline : [...outline].reverse(), n = P.length, laid = [], out = [];
	const at = (r, u, v) => [r.c[0] + r.d[0] * u - r.d[1] * v, r.c[1] + r.d[1] * u + r.d[0] * v];
	const meet = (p, q) => [p.d, [-p.d[1], p.d[0]], q.d, [-q.d[1], q.d[0]]].every((axis) => {
		const reach = (r) => r.u * Math.abs(V.dot(r.d, axis)) + r.v * Math.abs(r.d[0] * axis[1] - r.d[1] * axis[0]);
		return Math.abs(V.dot(V.sub(p.c, q.c), axis)) < reach(p) + reach(q) - 0.04;
	});
	const lay = (c, d, long, wide) => {
		const r = { c, d, u: long / 2, v: wide / 2, level: 0 };
		// Where two lie over each other one is a little deeper, or they would flicker.
		const taken = laid.filter((other) => meet(other, r)).map(({ level }) => level);
		while (taken.includes(r.level)) r.level++;
		laid.push(r);
		out.push(between(`${name}_${out.length + 1}`, bone, [...at(r, -r.u, 0), z], [...at(r, r.u, 0), z], wide, depth + r.level * 0.06));
	};
	const bent = (i) => { const [a, b, c] = [P[(i + n - 1) % n], P[i % n], P[(i + 1) % n]]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < -0.02; };
	const widest = (a, d, long) => {
		const fits = (w) => {
			const count = Math.min(14, Math.max(2, Math.ceil(long / 0.4)));
			for (let i = 0; i <= count; i++) if (!holds([a[0] + d[0] * long * i / count - d[1] * w, a[1] + d[1] * long * i / count + d[0] * w], P, slack)) return false;
			return true;
		};
		let w = 0.2;
		while (w < strip && fits(w + 0.2)) w += 0.2;
		return Math.max(0.35, w);
	};
	const along = (a, d, long, again) => {
		const w = widest(a, d, long), half = long / 2, m = [a[0] + d[0] * half, a[1] + d[1] * half];
		if (again && long > 1.6 && w < strip * 0.7 && Math.max(widest(a, d, half), widest(m, d, half)) > w * 1.6 + 0.3) return void (along(a, d, half, again - 1), along(m, d, half, again - 1));
		lay([m[0] - d[1] * w / 2, m[1] + d[0] * w / 2], d, long, w);
	};
	// At a sharp point both edges stay back a little, or their corners would stick out of it.
	const back = P.map((p, i) => {
		if (bent(i)) return 0;
		const u = V.sub(P[(i + n - 1) % n], p), v = V.sub(P[(i + 1) % n], p), angle = Math.acos(Math.max(-1, Math.min(1, V.dot(V.unit(u), V.unit(v)))));
		return angle > 1.25 ? 0 : Math.min(0.5 / Math.tan(angle), V.len(u) * 0.4, V.len(v) * 0.4, 2);
	});
	for (let i = 0; i < n; i++) {
		const next = (i + 1) % n, way = V.sub(P[next], P[i]), whole = V.len(way), d = V.unit(way);
		if (whole < 0.05) continue;
		const start = bent(i) ? -Math.min(0.5, whole * 0.3) : back[i], stop = whole + (bent(next) ? Math.min(0.5, whole * 0.3) : -back[next]);
		along(V.add(P[i], V.mul(d, start)), d, stop - start, 2);
	}
	// What is still open in the middle: again and again the cube that closes most of it.
	const within = (p, r) => { const x = p[0] - r.c[0], y = p[1] - r.c[1]; return Math.abs(x * r.d[0] + y * r.d[1]) <= r.u + 0.03 && Math.abs(-x * r.d[1] + y * r.d[0]) <= r.v + 0.03; };
	const [xs, ys] = [P.map(([x]) => x), P.map(([, y]) => y)];
	let open = [], all = 0;
	for (let x = Math.min(...xs) + step / 2; x < Math.max(...xs); x += step) for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step) if (inside([x, y], P) && ++all && !laid.some((r) => within([x, y], r))) open.push([x, y]);
	const ways = [0];
	for (const [, angle] of P.map((a, i) => { const e = V.sub(P[(i + 1) % n], a); return [V.len(e), ((Math.atan2(e[1], e[0]) % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2)]; }).sort((a, b) => b[0] - a[0])) if (ways.length < 5 && ways.every((other) => Math.abs(other - angle) > 0.08)) ways.push(angle);
	for (let round = 0; round < fill && open.length > Math.max(1, all * 0.012); round++) {
		let best = null;
		for (let k = 0; k < open.length; k += Math.max(1, Math.floor(open.length / 8))) for (const angle of ways) {
			const middle = { c: open[k], d: [Math.cos(angle), Math.sin(angle)] }, e = [0.15, 0.15, 0.15, 0.15], grows = [true, true, true, true];
			for (let g = 0; g < 80 && grows.includes(true); g++) for (let side = 0; side < 4; side++) if (grows[side]) {
				e[side] += 0.5;
				const [low, high] = side < 2 ? [-e[3], e[2]] : [-e[1], e[0]], count = Math.min(12, Math.max(2, Math.ceil((high - low) / 0.5)));
				for (let i = 0; i <= count && grows[side]; i++) {
					const v = low + (high - low) * i / count;
					grows[side] = holds(side === 0 ? at(middle, e[0], v) : side === 1 ? at(middle, -e[1], v) : side === 2 ? at(middle, v, e[2]) : at(middle, v, -e[3]), P, 0.05);
				}
				if (!grows[side]) e[side] -= 0.5;
			}
			const r = { c: at(middle, (e[0] - e[1]) / 2, (e[2] - e[3]) / 2), d: middle.d, u: (e[0] + e[1]) / 2, v: (e[2] + e[3]) / 2 };
			if (Math.min(r.u, r.v) < 0.25) continue;
			const closes = open.reduce((sum, p) => sum + within(p, r), 0);
			if (!best || closes > best.closes) best = { closes, r };
		}
		if (!best?.closes) break;
		lay(best.r.c, best.r.d, best.r.u * 2, best.r.v * 2);
		open = open.filter((p) => !within(p, best.r));
	}
	print(`${name}: ${out.length} cubes, ${Math.round(100 - 100 * open.length / (all || 1))}% of the outline closed`);
	return out;
}
// Outlines for desk_design, and for cover() afterwards.
/** A band along points that changes its width: sweep([[0, 0], [4, 20], [0, 40]], [6, 3, 0.2]) is a curved fang. */
const sweep = (points, widths, parts = 5) => {
	const along = smooth(points.map(([x, y]) => [x, y, 0]), parts), list = [widths].flat(), last = along.length - 1;
	const sides = along.map(([x, y], i) => {
		const [a, b] = [along[Math.max(0, i - 1)], along[Math.min(last, i + 1)]], k = (i / last) * (list.length - 1), n = Math.min(Math.floor(k), list.length - 2);
		const half = (list.length < 2 ? list[0] : list[n] + (list[n + 1] - list[n]) * (k - n)) / 2, long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		const side = [(-(b[1] - a[1]) / long) * half, ((b[0] - a[0]) / long) * half];
		return [[near(x + side[0]), near(y + side[1])], [near(x - side[0]), near(y - side[1])]];
	});
	return [...sides.map((side) => side[0]), ...sides.map((side) => side[1]).reverse()];
};
/** The right half from bottom to top becomes the whole. */
const mirrored = (half) => [...half, ...half.filter(([x]) => x > 0.001).map(([x, y, ...more]) => [-x, y, ...more]).reverse()];
const disc = ([x, y], radius, count = 24) => Array.from({ length: count }, (_, i) => [near(x + Math.cos((i / count) * 2 * Math.PI) * radius), near(y + Math.sin((i / count) * 2 * Math.PI) * radius)]);
const __along = (value) => { const list = typeof value === 'function' ? value : [value].flat(); return typeof list === 'function' ? list : (t) => { if (list.length < 2) return list[0]; const k = Math.min(0.99999, Math.max(0, t)) * (list.length - 1), n = Math.floor(k); return list[n] + (list[n + 1] - list[n]) * (k - n); }; };
/** n points at equal distances along a line. */
const spaced = (points, n) => {
	const at = [0];
	for (let i = 1; i < points.length; i++) at.push(at[i - 1] + V.len(V.sub(points[i], points[i - 1])));
	let k = 0;
	return Array.from({ length: n }, (_, i) => { const s = (at.at(-1) * i) / (n - 1); while (k < points.length - 2 && at[k + 1] < s) k++; const t = Math.min(1, Math.max(0, (s - at[k]) / (at[k + 1] - at[k] || 1))); return points[k].map((v, j) => v + (points[k + 1][j] - v) * t); });
};
/** A flat cube in the plane o, x, y from which the outlines are cut, in the coordinates of that plane. Its drawn side looks along -(x × y). */
function __cut(name, bone, o, x, y, outlines) {
	const [xs, ys] = [0, 1].map((i) => outlines[0].points.map((p) => p[i])), [l, r, b, t] = [Math.min(...xs) - 0.05, Math.max(...xs) + 0.05, Math.min(...ys) - 0.05, Math.max(...ys) + 0.05], c = [(l + r) / 2, (b + t) / 2];
	return { ...turned(name, bone, o.map((v, i) => v + x[i] * c[0] + y[i] * c[1]), x, y, [r - l, t - b, 0]), clip: outlines.map(({ points, out }) => ({ points: points.map((p) => [near(p[0] - c[0]), near(p[1] - c[1])]), ...(out ? { out } : {}) })) };
}
/** One flat piece with exactly this outline, sharp to the pixel. At depth z, or with plane: { o, x, y } anywhere in space. holes: outlines that are cut out. It is thin: give things that are seen from the side two of them and a rim between. */
function plate(name, bone, outline, { z = 0, plane = { o: [0, 0, z], x: [1, 0, 0], y: [0, 1, 0] }, holes = [] } = {}) {
	return [__cut(name, bone, plane.o, V.unit(plane.x), V.unit(plane.y), [{ points: outline }, ...holes.map((points) => ({ points, out: true }))])];
}
/**
 * A flat piece through three or more corners [x, y, z] anywhere in space, one after another around it: wing, fin, cloth, plate.
 * Its outer side looks away from centre. thick: a body with these edges instead, closed on all sides (corners + 2 cubes).
 */
function facet(name, bone, corners, { thick = 0, grow = 0.1, centre } = {}) {
	const count = corners.length, middle = (...all) => [0, 1, 2].map((k) => all.reduce((sum, v) => sum + v[k], 0) / all.length), o = middle(...corners), edge = corners.map((v, i) => V.len(V.sub(corners[(i + 1) % count], v)));
	let normal = V.unit(corners.reduce((sum, a, i) => V.add(sum, V.cross(V.sub(a, o), V.sub(corners[(i + 1) % count], o))), [0, 0, 0]));
	if (V.dot(normal, centre ? V.sub(o, centre) : [o[0], 0, o[2]]) < 0) normal = V.mul(normal, -1);
	// The pixels run along its middle line, so that both sides of a tapering piece look alike.
	const small = edge.indexOf(Math.min(...edge)), lines = count === 3 ? [[middle(corners[small], corners[(small + 1) % 3]), corners[(small + 2) % 3]]] : count === 4 ? [0, 1].map((k) => [middle(corners[k], corners[k + 1]), middle(corners[k + 2], corners[(k + 3) % 4])]) : [[corners[0], corners[1]]];
	const along = lines.map(([a, b]) => V.sub(b, a)).sort((a, b) => V.len(b) - V.len(a))[0], x = V.unit(V.sub(along, V.mul(normal, V.dot(along, normal)))), y = V.cross(x, normal);
	const outline = shrink(corners.map((v) => { const d = V.sub(v, o); return [V.dot(d, x), V.dot(d, y)]; }), -grow), out = [__cut(name, bone, o, x, y, [{ points: outline }])];
	if (!thick) return out;
	const inner = corners.map((v) => V.sub(v, V.mul(normal, thick)));
	out.push(__cut(`${name}_in`, bone, V.sub(o, V.mul(normal, thick)), x, y, [{ points: outline }]));
	corners.forEach((a, i) => { const k = (i + 1) % count; out.push(...facet(`${name}_side${i + 1}`, bone, [a, corners[k], inner[k], inner[i]], { centre: V.sub(o, V.mul(normal, thick / 2)), grow: 0.04 })); });
	return out;
}
/** The skin between rings of points, each ring with the same number of them or a single one; the ends are closed. */
function __skin(name, bone, rings, hearts) {
	const out = [], letter = (k) => 'abcdefghijklmnop'[k];
	rings.slice(1).forEach((next, i) => {
		const last = rings[i], n = Math.max(last.length, next.length), heart = V.mul(V.add(hearts[i], hearts[i + 1]), 0.5);
		if (n < 3) return;
		for (let k = 0; k < n; k++) {
			const ends = (ring) => (ring.length < 2 ? [ring[0]] : [ring[k], ring[(k + 1) % n]]);
			out.push(...facet(`${name}_${i + 1}${letter(k)}`, bone, [...ends(last), ...ends(next).reverse()], { centre: heart, grow: 0.06 }));
		}
	});
	[[0, 1], [rings.length - 1, rings.length - 2]].forEach(([end, from], i) => { if (rings[end].length > 2) out.push(...facet(`${name}_end${i + 1}`, bone, rings[end], { centre: hearts[from], grow: 0.03 })); });
	return out;
}
const __ring = (o, x, z, r, { sides, turn = 0, flat = 1, rough = 0, seed = 0 }, i) => (r < 0.01 ? [o] : Array.from({ length: sides }, (_, k) => {
	const angle = ((k + turn) / sides) * 2 * Math.PI, chance = Math.sin(k * 127.1 + i * 311.7 + seed * 74.7) * 43758.5453, R = r * (1 + rough * (2 * (chance - Math.floor(chance)) - 1));
	return V.add(o, V.add(V.mul(x, Math.cos(angle) * R), V.mul(z, Math.sin(angle) * R * flat)));
}));
const __side = (y) => V.unit(V.cross(y, Math.abs(y[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]));
/**
 * A closed, faceted body around the line from a to b, edges cut to the pixel: shape is [[how far along 0..1, radius], ..].
 * Spike, icicle, tooth: [[0, 1.5], [1, 0]]. Crystal: [[0, 1], [0.7, 1.4], [1, 0]]. Ball: [[0, 0], [0.15, 0.7], [0.5, 1], [0.85, 0.7], [1, 0]] times its radius. Bell, cup, knob likewise.
 * rough 0.1 to 0.25 with a seed: stone, lump, clod. One cube for each of the sides of each section.
 */
function solid(name, bone, a, b, shape, { sides = 6, ...more } = {}) {
	const way = V.sub(b, a), y = V.unit(way), x = __side(y), z = V.cross(x, y), hearts = shape.map(([t]) => V.add(a, V.mul(way, t)));
	return __skin(name, bone, shape.map(([, r], i) => __ring(hearts[i], x, z, r, { sides, ...more }, i)), hearts);
}
/** The same along a curve, smooth and without joints: root, horn, tail, tentacle, neck. radius: a list from start to end, 0 is a point. sides x sections cubes. */
function limb(name, bone, points, radius, { sides = 5, parts = 2, ...more } = {}) {
	const line = points.length > 2 ? smooth(points, parts) : points, n = line.length - 1, r = __along(radius);
	let x = null;
	const rings = line.map((o, i) => {
		const y = V.unit(V.sub(line[Math.min(n, i + 1)], line[Math.max(0, i - 1)]));
		x = x ? V.unit(V.sub(x, V.mul(y, V.dot(x, y)))) : __side(y);
		return __ring(o, x, V.cross(x, y), r(i / n), { sides, ...more }, i);
	});
	return __skin(name, bone, rings, line);
}
/**
 * Something with a form of its own, from named points and the faces between them: { brow: [2, 9, -4], .. }, [['brow', 'cheek', 'jaw'], ..].
 * mirror: every face also on the other side (x becomes -x), except those that lie across the middle already.
 */
function mesh(name, bone, points, faces, { mirror = false, centre, grow = 0.06, thick = 0 } = {}) {
	const all = Object.values(points), heart = centre ?? [0, 1, 2].map((k) => (k || !mirror ? all.reduce((sum, p) => sum + p[k], 0) / all.length : 0)), out = [];
	faces.forEach((face, i) => {
		const corners = face.map((point) => { if (Array.isArray(point)) return point; if (!points[point]) throw new Error(`There is no point called ${point}.`); return points[point]; });
		out.push(...facet(`${name}_${i + 1}`, bone, corners, { centre: heart, grow, thick }));
		if (!mirror) return;
		const other = corners.map(([x, y, z]) => [-x, y, z]), same = other.every((a) => corners.some((b) => V.len(V.sub(a, b)) < 0.01));
		if (!same) out.push(...facet(`${name}_${i + 1}m`, bone, other, { centre: [-heart[0], heart[1], heart[2]], grow, thick }));
	});
	return out;
}
/** One solid rectangle laid on four corners in space, thick inwards: bone, armour, planks, brims. Corners that taper: facet with thick. */
function slab(name, bone, corners, thick = 1, { centre = [0, 0, 0] } = {}) {
	const o = [0, 1, 2].map((k) => corners.reduce((sum, v) => sum + v[k], 0) / corners.length), x = V.unit(V.sub(V.add(corners[1], corners[2]), V.add(corners[0], corners[3])));
	let n = V.unit(V.cross(V.sub(corners[2], corners[0]), V.sub(corners[3], corners[1])));
	if (V.dot(n, V.sub(o, centre)) < 0) n = V.mul(n, -1);
	const y = V.cross(n, x), wide = (axis) => { const all = corners.map((v) => V.dot(V.sub(v, o), axis)); return Math.max(...all) - Math.min(...all); };
	return [turned(name, bone, V.sub(o, V.mul(n, thick / 2)), x, y, [wide(x), wide(y), thick])];
}
/** A cube around `centre`, its own x and y axis pointing wherever you like, size along x, y and the third. */
const box = (name, bone, centre, size, { x = [1, 0, 0], y = [0, 1, 0] } = {}) => turned(name, bone, centre, V.unit(x), V.unit(V.sub(y, V.mul(V.unit(x), V.dot(y, V.unit(x))))), size);
/**
 * The ground face of a blade: a skin between two lines, front and back, in flat pieces that lean. za, zb: half the thickness
 * along a and along b, a number, a list from start to end, or t => number. outline: only what lies in it stays. holes: bites.
 */
function sheet(name, bone, a, b, za, zb, { parts = 6, outline, holes = [], sides = [-1, 1] } = {}) {
	const fine = 8, [A, B] = [a, b].map((line) => spaced(line.map((p) => p.slice(0, 2)), parts * fine + 1)), [ha, hb] = [__along(za), __along(zb)], out = [];
	for (let i = 0; i < parts; i++) {
		const [p, q] = [A, B].map((line) => line.slice(i * fine, (i + 1) * fine + 1)), cell = [...p, ...[...q].reverse()];
		if (Math.abs(area(cell)) < 0.05) continue;
		const all = [...p.map((v, k) => [...v, ha((i + k / fine) / parts)]), ...q.map((v, k) => [...v, hb((i + k / fine) / parts)])], m = [0, 1, 2].map((k) => all.reduce((sum, v) => sum + v[k], 0) / all.length);
		// The plane that fits these points best: z = m + gx (x - mx) + gy (y - my).
		let [xx, xy, yy, xz, yz] = [0, 0, 0, 0, 0];
		for (const v of all) { const [dx, dy, dz] = V.sub(v, m); xx += dx * dx; xy += dx * dy; yy += dy * dy; xz += dx * dz; yz += dy * dz; }
		const det = xx * yy - xy * xy || 1e-9, [gx, gy] = [(xz * yy - yz * xy) / det, (yz * xx - xz * xy) / det], grown = shrink(cell, -0.14);
		for (const side of sides) {
			const on = ([x, y]) => [x, y, side * (m[2] + (i % 2) * 0.05 + gx * (x - m[0]) + gy * (y - m[1]))], o = on(m), way = V.unit(V.sub(on(p.at(-1)), on(p[0])));
			// The drawn side looks outwards.
			const normal = V.unit([-gx * side, -gy * side, 1].map((v) => v * side)), y = V.unit(V.sub(V.sub([0, 1, 0], V.mul(normal, normal[1])), [0, 0, 0])), lean = Math.abs(V.dot(way, y)) > 0.3 ? V.mul(way, Math.sign(V.dot(way, y))) : y, x = V.unit(V.cross(normal, lean));
			const local = (points) => points.map((v) => { const d = V.sub(on(v), o); return [V.dot(d, x), V.dot(d, lean)]; });
			out.push(__cut(`${name}_${side < 0 ? 'front' : 'back'}_${i + 1}`, bone, o, x, lean, [{ points: local(grown) }, ...(outline ? [{ points: local(outline) }] : []), ...holes.map((points) => ({ points: local(points), out: true }))]));
		}
	}
	return out;
}
/** A narrow band of cubes along a line: closes the edge of plates and sheets. width across the line in the picture, depth from front to back; numbers, lists or t => number. */
function rim(name, bone, points, width, depth, { parts = 1, z = 0 } = {}) {
	const line = parts > 1 ? smooth(points.map(([x, y]) => [x, y, 0]), parts) : points, [w, d] = [__along(width), __along(depth)], n = line.length - 1;
	return line.slice(1).map((b, i) => between(`${name}_${i + 1}`, bone, [line[i][0], line[i][1], z], [b[0], b[1], z], w((i + 0.5) / n), d((i + 0.5) / n) + (i % 2) * 0.03, { over: 0.06 }));
}
/** Something round along points [x, y, z]: a grip, a neck, a horn, a tentacle. radius: a number, a list from start to end, or t => number. sides: 3 gives six corners, 4 eight. */
function tube(name, bone, points, radius, { sides = 3, parts = 2, over = 0.06 } = {}) {
	sides = Math.min(6, Math.max(1, sides === 2 ? 1 : Math.round(sides)));
	const line = points.length > 2 ? smooth(points, parts) : points, r = __along(radius), n = line.length - 1, out = [];
	line.slice(1).forEach((b, i) => {
		const a = line[i], y = V.unit(V.sub(b, a)), side = V.unit(V.cross(y, Math.abs(y[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1])), face = V.cross(side, y), R = r((i + 0.5) / n);
		for (let k = 0; k < sides; k++) {
			const angle = (Math.PI * k) / sides, turnedTo = V.add(V.mul(face, Math.cos(angle)), V.mul(side, Math.sin(angle)));
			out.push(between(`${name}_${i + 1}${'abcdef'[k]}`, bone, a, b, sides > 1 ? 2 * R * Math.tan(Math.PI / 2 / sides) : 2 * R, 2 * R + (i % 2) * 0.06, { over: over + k * 0.012 + (i % 2) * 0.006, face: turnedTo }));
		}
	});
	return out;
}
/** Steps for bb_paint in the same coordinates, on over all cubes of a bone, both sides and the edges. */
const line = (on, points, color, width = 0.5, more = {}) => ({ op: 'line', on, points, color, width, side: 'front', both: true, walls: true, space: 'model', ...more });
const patch = (on, points, color, more = {}) => ({ op: 'area', on, points, color, side: 'front', both: true, walls: true, space: 'model', ...more });
