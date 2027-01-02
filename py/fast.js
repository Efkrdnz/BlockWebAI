// The kit's slow loops (kit/fast.py) for Python in the browser: the same sums, done by the browser's own fast engine straight
// in Python's memory.
const EDD = [[290, 370, 1, 60, 0], [190, -240, 2, 40, 0.37], [120, 170, 3, 26, 0.71], [84, 110, 4, 15, 0.13]];
/** Hands the arrays over for as long as the sum takes. */
const with_ = (types, sum) => (...args) => {
	const held = [], list = args.map((arg, i) => {
		if (!types[i]) return arg;
		const got = arg.getBuffer(types[i]), long = got.shape.reduce((a, b) => a * b, 1);
		held.push(got);
		return Object.assign(got.data.subarray(got.offset, got.offset + long), { shape: got.shape });
	});
	try {
		return sum(...list);
	} finally {
		for (const one of held) one.release();
		for (let i = 0; i < args.length; i++) if (types[i]) args[i].destroy?.();
	}
};
const clip = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x), TAU = 2 * Math.PI;

export const gas = with_(['f64', 'f64', 0, 0, 0, 0, 'f64', 'f64'], (u, v, t, k, seed, calm, R, A) => {
	const dt = 0.03;
	for (let j = 0; j < u.length; j++) {
		let U = u[j], V = v[j], age = 0, live = v[j] > 0;
		for (let i = 0; i < 40 && live; i++) {
			let x0 = 0, y0 = 0, a = U, b = V, tt = t - i * dt;
			for (let h = 0; h < 2; h++) {
				const vv = b / k, uu = a / k;
				x0 = 104.5 * (0.62 + 0.5 * clip(vv / 110, 0, 1)) * calm;
				const m = clip(vv / 170, 0, 1), g = (0.18 + 0.82 * clip(vv / 85, 0, 1)) * (1 - 0.35 * clip((vv - 90) / 80, 0, 1));
				y0 = 205 * (1 - 0.55 * m);
				for (const [e0, e1, e2, e3, e4] of EDD) {
					const q = Math.sin(TAU * (uu / e0 + vv / e1 - (e2 * tt) / 2 + e4 + seed * 0.137));
					y0 += g * e3 * q * 0.8;
					x0 -= g * e3 * q * (e0 / e1);
				}
				x0 *= k;
				y0 = Math.max(y0, Math.min(118.9 * (1 - 0.45 * m), 200)) * k;
				if (h === 0) (a = U - (x0 * dt) / 2), (b = V - (y0 * dt) / 2), (tt = t - (i + 0.5) * dt);
			}
			const f = clip(V / Math.max(y0 * dt, 1e-6), 0, 1);
			U -= x0 * dt * f;
			V -= y0 * dt * f;
			age += dt * f;
			live = f >= 1;
		}
		R[j] = U;
		A[j] = live ? 9 : age;
	}
});

export const psdf = with_(['f64', 'f64', 'f64', 'f64'], (u, v, p, o) => {
	const m = p.length / 2;
	for (let k = 0; k < u.length; k++) {
		const x = u[k], y = v[k];
		let b = 1e18, inn = false;
		for (let i = 0; i < m; i++) {
			const j = i + 1 < m ? i + 1 : 0, ax = p[2 * i], ay = p[2 * i + 1], by = p[2 * j + 1], dx = p[2 * j] - ax, dy = by - ay;
			const t = clip(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy + 1e-12), 0, 1), ex = x - ax - t * dx, ey = y - ay - t * dy, q = ex * ex + ey * ey;
			if (q < b) b = q;
			if (ay > y !== by > y && x < (dx * (y - ay)) / dy + ax) inn = !inn;
		}
		o[k] = inn ? Math.sqrt(b) : -Math.sqrt(b);
	}
});

export const ldist = with_(['f64', 'f64', 'f64', 'f64', 'f64', 'f64'], (u, v, p, o, w, s) => {
	const n = p.length / 2 - 1;
	for (let k = 0; k < u.length; k++) {
		const x = u[k], y = v[k];
		let b = 1e18, c = 0;
		for (let i = 0; i < n; i++) {
			const ax = p[2 * i], ay = p[2 * i + 1], dx = p[2 * i + 2] - ax, dy = p[2 * i + 3] - ay, L = dx * dx + dy * dy + 1e-12, l = Math.sqrt(L);
			const t = clip(((x - ax) * dx + (y - ay) * dy) / L, 0, 1), ex = x - ax - t * dx, ey = y - ay - t * dy, q = ex * ex + ey * ey;
			if (q < b) (b = q), (w[k] = c + t * l), (s[k] = Math.sign(dx * (y - ay) - dy * (x - ax)));
			c += l;
		}
		o[k] = Math.sqrt(b);
	}
});

/** f: ox oy oz rx ry rz dx dy dz W H pu pv light; g: width, height, offset of the picture; part 0 solid, 1 see-through. */
export const ras = with_(['f32', 'f32', 'f64', 'f64', 'u8', 0], (img, zb, f, g, tex, part) => {
	const [h, w] = zb.shape;
	for (let i = 0; i * 14 < f.length; i++) {
		const q = f.subarray(i * 14, i * 14 + 14), [ox, oy, oz, rx, ry, rz, dx, dy, dz, W, H, pu, pv, light] = q, det = rx * dy - ry * dx;
		if (Math.abs(det) < 1e-3) continue;
		const wide = g[i * 3], tall = g[i * 3 + 1], off = g[i * 3 + 2];
		const x0 = Math.max(0, Math.trunc(Math.min(ox, ox + rx, ox + dx, ox + rx + dx))), x1 = Math.min(w - 1, Math.trunc(Math.max(ox, ox + rx, ox + dx, ox + rx + dx)) + 1);
		const y0 = Math.max(0, Math.trunc(Math.min(oy, oy + ry, oy + dy, oy + ry + dy))), y1 = Math.min(h - 1, Math.trunc(Math.max(oy, oy + ry, oy + dy, oy + ry + dy)) + 1);
		for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
			const gx = x + 0.5 - ox, gy = y + 0.5 - oy, s = (gx * dy - gy * dx) / det, t = (rx * gy - ry * gx) / det;
			if (s < 0 || s >= 1 || t < 0 || t >= 1) continue;
			const z = oz + s * rz + t * dz, at = y * w + x;
			if (z <= zb[at]) continue;
			const c = off + 5 * (Math.min(tall - 1, Math.max(0, Math.trunc(pv + t * H))) * wide + Math.min(wide - 1, Math.max(0, Math.trunc(pu + s * W)))), al = tex[c + 3], l = tex[c + 4] ? 1 : light;
			if (part === 0) {
				if (al <= 250) continue;
				zb[at] = z;
				for (let k = 0; k < 3; k++) img[at * 3 + k] = tex[c + k] * l;
			} else {
				if (al < 26 || al > 250) continue;
				const m = al / 255;
				for (let k = 0; k < 3; k++) img[at * 3 + k] = img[at * 3 + k] * (1 - m) + tex[c + k] * l * m;
			}
		}
	}
});

/** Pieces of the game view in perspective. late[i]: see-through, comes again with blend. */
export const faces = with_(['f32', 'f32', 'f32', 'f64', 'f64', 'f64', 'f64', 'f64', 'f64', 0, 0, 0, 0, 'f64', 'f64', 'f64', 'f64', 'f64', 'f64', 0, 'f64'], (color, depth, sheet, O, A, B, N, area, box, w, h, focus, k, tri, lo, hi, rgb, lit, glows, blend, late) => {
	const flat = k > 0, wide = depth.shape[1], [sh, sw] = sheet.shape;
	const face = (i) => {
		const o = O.subarray(i * 3, i * 3 + 3), a = A.subarray(i * 3, i * 3 + 3), b = B.subarray(i * 3, i * 3 + 3), n = N.subarray(i * 3, i * 3 + 3), T = tri.subarray(i * 6, i * 6 + 6), whole = rgb[i * 4 + 3] > 0;
		const [x0, x1, y0, y1] = box.subarray(i * 4, i * 4 + 4), pn = o[0] * n[0] + o[1] * n[1] + o[2] * n[2];
		let any = false;
		for (let turn = 0; turn < 2; turn++) {
			for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
				let sx = 0, sy = 0, sz = 0, wx = 0, wy = 0;
				if (flat) (sx = (x + 0.5 - w / 2) / k), (sy = (h / 2 - y - 0.5) / k), (sz = 500);
				else (wx = (x + 0.5 - w / 2) / focus), (wy = (h / 2 - y - 0.5) / focus);
				const d = wx * n[0] + wy * n[1] - n[2];
				if (d === 0) continue;
				const far = (pn - sx * n[0] - sy * n[1] - sz * n[2]) / d, at = y * wide + x;
				if (!(far > 0.02 && far < depth[at] - (glows[i] ? -1e-5 : 1e-5))) continue;
				const px = sx + far * wx - o[0], py = sy + far * wy - o[1], pz = sz - far - o[2];
				const s = ((py * b[2] - pz * b[1]) * n[0] + (pz * b[0] - px * b[2]) * n[1] + (px * b[1] - py * b[0]) * n[2]) / area[i];
				if (s < 0 || s >= 1) continue;
				const t = ((a[1] * pz - a[2] * py) * n[0] + (a[2] * px - a[0] * pz) * n[1] + (a[0] * py - a[1] * px) * n[2]) / area[i];
				if (t < 0 || t >= 1) continue;
				let c0, c1, c2, c3;
				if (whole) (c0 = rgb[i * 4]), (c1 = rgb[i * 4 + 1]), (c2 = rgb[i * 4 + 2]), (c3 = rgb[i * 4 + 3]);
				else {
					const p = clip(Math.trunc(clip(T[0] + s * (T[2] - T[0]) + t * (T[4] - T[0]), lo[i * 2], hi[i * 2])), 0, sw - 1), q = clip(Math.trunc(clip(T[1] + s * (T[3] - T[1]) + t * (T[5] - T[1]), lo[i * 2 + 1], hi[i * 2 + 1])), 0, sh - 1), c = (q * sw + p) * 4;
					(c0 = sheet[c]), (c1 = sheet[c + 1]), (c2 = sheet[c + 2]), (c3 = sheet[c + 3]);
				}
				if (c3 <= 25) continue;
				if (turn === 0 && !blend) {
					if (c3 < 250) return 1;
					any = true;
					continue;
				}
				const m = c3 / 255, l = lit[i] * m, e = at * 4;
				color[e] = color[e] * (1 - m) + c0 * l;
				color[e + 1] = color[e + 1] * (1 - m) + c1 * l;
				color[e + 2] = color[e + 2] * (1 - m) + c2 * l;
				color[e + 3] = Math.max(color[e + 3], c3);
				if (!glows[i]) depth[at] = far;
			}
			if (blend || !any) break;
		}
		return 0;
	};
	for (let i = 0; i < area.length; i++) late[i] = face(i);
});

/** Four-cornered faces as the game draws them, in perspective and cut at the near plane. Row: x y z u v. */
export const fill = with_(['f32', 'f64', 'f64', 'f64', 'f64', 'f64', 'u8', 0, 0, 0], (img, zb, P, UV, N, S, tex, focus, glow, blend) => {
	const [H, W] = zb.shape, [th, tw] = tex.shape, near = 0.8, X = new Float64Array(60), Y = new Float64Array(60), bias = glow ? 1 - 1e-5 : 1;
	for (let f = 0; f < N.length; f++) {
		let n = 0;
		for (let c = 0; c < 4; c++) {
			const d = (c + 1) % 4, a = f * 12 + c * 3, b = f * 12 + d * 3, s = f * 8 + c * 2, t = f * 8 + d * 2, ia = P[a + 2] < -near, ib = P[b + 2] < -near;
			if (ia) X.set([P[a], P[a + 1], P[a + 2], UV[s], UV[s + 1]], 5 * n++);
			if (ia !== ib) {
				const k = (-near - P[a + 2]) / (P[b + 2] - P[a + 2]);
				X.set([P[a] + (P[b] - P[a]) * k, P[a + 1] + (P[b + 1] - P[a + 1]) * k, -near, UV[s] + (UV[t] - UV[s]) * k, UV[s + 1] + (UV[t + 1] - UV[s + 1]) * k], 5 * n++);
			}
		}
		if (n < 3) continue;
		for (let i = 0; i < n; i++) {
			const o = i * 5, iz = -1 / X[o + 2];
			Y[o] = W / 2 + X[o] * iz * focus; Y[o + 1] = H / 2 - X[o + 1] * iz * focus; Y[o + 2] = iz; Y[o + 3] = X[o + 3] * iz; Y[o + 4] = X[o + 4] * iz;
		}
		const light = glow ? 1 : N[f], su = S[f * 2], sv = S[f * 2 + 1];
		for (let i = 1; i < n - 1; i++) {
			const b = i * 5, c = b + 5, ax = Y[0], ay = Y[1], bx = Y[b], by = Y[b + 1], cx = Y[c], cy = Y[c + 1], area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
			if (Math.abs(area) < 1e-9) continue;
			const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 0.5)), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx) - 0.5)), y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - 0.5)), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy) - 0.5));
			for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
				const px = x + 0.5, py = y + 0.5, u = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / area, v = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / area, w = 1 - u - v;
				if (u < 0 || v < 0 || w < 0) continue;
				const at = y * W + x, iz = u * Y[2] + v * Y[b + 2] + w * Y[c + 2];
				if (iz < zb[at] * bias) continue;
				const tu = Math.trunc((u * Y[3] + v * Y[b + 3] + w * Y[c + 3]) / iz + su), tv = Math.trunc((u * Y[4] + v * Y[b + 4] + w * Y[c + 4]) / iz + sv);
				if (tu < 0 || tv < 0 || tu >= tw || tv >= th) continue;
				const q = (tv * tw + tu) * 4, al = tex[q + 3];
				if (al === 0 || (al < 26 && !glow)) continue;
				const k = glow || blend ? al / 255 : 1;
				for (let e = 0; e < 3; e++) img[at * 3 + e] = img[at * 3 + e] * (1 - k) + tex[q + e] * light * k;
				if (!glow) zb[at] = iz;
			}
		}
	}
});
