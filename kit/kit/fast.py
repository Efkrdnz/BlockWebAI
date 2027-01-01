"""The slow loops. Compiled with numba when it is there, plain numpy when not (works the same, 5 to 20 times slower)."""
import numpy as np
try:
    from numba import njit, prange
    HAVE = True
except Exception: HAVE = False; prange = range

EDD = np.array([(290, 370, 1, 60, .0), (190, -240, 2, 40, .37), (120, 170, 3, 26, .71), (84, 110, 4, 15, .13)], float)
def _gas(u, v, t, k, seed, calm):
    """follows every texel of a fire back through the draught to the line it left: place on the line, age"""
    n = len(u); R = np.empty(n); A = np.empty(n); dt = .03; C1 = 2 * np.pi
    for j in prange(n):
        U, V, age, live = u[j], v[j], 0., v[j] > 0
        for i in range(40):
            if not live: break
            x0 = y0 = 0.; a, b, tt = U, V, t - i * dt
            for h in range(2):
                vv, uu = b / k, a / k; x0 = 104.5 * (.62 + .5 * min(1., max(0., vv / 110))) * calm; m = min(1., max(0., vv / 170)); y0 = 205 * (1 - .55 * m); g = (.18 + .82 * min(1., max(0., vv / 85))) * (1 - .35 * min(1., max(0., (vv - 90) / 80)))
                for e in range(4): q = np.sin(C1 * (uu / EDD[e, 0] + vv / EDD[e, 1] - EDD[e, 2] * tt / 2. + EDD[e, 4] + seed * .137)); y0 += g * EDD[e, 3] * q * .8; x0 -= g * EDD[e, 3] * q * (EDD[e, 0] / EDD[e, 1])
                x0 *= k; y0 = max(y0, min(118.9 * (1 - .45 * m), 200.)) * k
                if h == 0: a, b, tt = U - x0 * dt / 2, V - y0 * dt / 2, t - (i + .5) * dt
            f = min(1., max(0., V / max(y0 * dt, 1e-6))); U -= x0 * dt * f; V -= y0 * dt * f; age += dt * f; live = f >= 1
        R[j] = U; A[j] = 9. if live else age
    return R, A
if HAVE:
    gas = njit(cache=True, fastmath=True, parallel=True)(_gas)
    @njit(cache=True, fastmath=True)
    def psdf(u, v, p):
        m = len(p); o = np.empty(len(u))
        for k in range(len(u)):
            x, y, b, inn = u[k], v[k], 1e18, False
            for i in range(m):
                j = i + 1 if i + 1 < m else 0; ax, ay, bx, by = p[i, 0], p[i, 1], p[j, 0], p[j, 1]; dx, dy = bx - ax, by - ay; t = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy + 1e-12); t = min(1., max(0., t)); ex, ey = x - ax - t * dx, y - ay - t * dy; q = ex * ex + ey * ey
                if q < b: b = q
                if (ay > y) != (by > y) and x < dx * (y - ay) / dy + ax: inn = not inn
            b = np.sqrt(b); o[k] = b if inn else -b
        return o
    @njit(cache=True, fastmath=True)
    def ldist(u, v, p):
        n = len(u); o, w, s = np.empty(n), np.zeros(n), np.zeros(n)
        for k in range(n):
            x, y, b, c = u[k], v[k], 1e18, 0.
            for i in range(len(p) - 1):
                ax, ay = p[i, 0], p[i, 1]; dx, dy = p[i + 1, 0] - ax, p[i + 1, 1] - ay; L = dx * dx + dy * dy + 1e-12; l = np.sqrt(L); t = ((x - ax) * dx + (y - ay) * dy) / L; t = min(1., max(0., t)); ex, ey = x - ax - t * dx, y - ay - t * dy; q = ex * ex + ey * ey
                if q < b: b = q; w[k] = c + t * l; z = dx * (y - ay) - dy * (x - ax); s[k] = 1. if z > 0 else -1. if z < 0 else 0.
                c += l
            o[k] = np.sqrt(b)
        return o, w, s
    @njit(cache=True, fastmath=True)
    def ras(img, zb, f, g, tex, part):
        """f: ox oy oz rx ry rz dx dy dz W H pu pv light; g: width, height, offset of the picture; part 0 solid, 1 see-through"""
        h, w = zb.shape
        for i in range(len(f)):
            q = f[i]; ox, oy, rx, ry, dx, dy = q[0], q[1], q[3], q[4], q[6], q[7]; det = rx * dy - ry * dx
            if abs(det) < 1e-3: continue
            x0 = min(ox, ox + rx, ox + dx, ox + rx + dx); x1 = max(ox, ox + rx, ox + dx, ox + rx + dx); y0 = min(oy, oy + ry, oy + dy, oy + ry + dy); y1 = max(oy, oy + ry, oy + dy, oy + ry + dy)
            for y in range(max(0, int(y0)), min(h - 1, int(y1) + 1) + 1):
                for x in range(max(0, int(x0)), min(w - 1, int(x1) + 1) + 1):
                    gx, gy = x + .5 - ox, y + .5 - oy; s = (gx * dy - gy * dx) / det; t = (rx * gy - ry * gx) / det
                    if s < 0 or s >= 1 or t < 0 or t >= 1: continue
                    z = q[2] + s * q[5] + t * q[8]
                    if z <= zb[y, x]: continue
                    a = min(g[i, 0] - 1, max(0, int(q[11] + s * q[9]))); b = min(g[i, 1] - 1, max(0, int(q[12] + t * q[10]))); c = g[i, 2] + 5 * (b * g[i, 0] + a); al = tex[c + 3]; l = 1. if tex[c + 4] else q[13]
                    if part == 0:
                        if al <= 250: continue
                        zb[y, x] = z
                        for k in range(3): img[y, x, k] = tex[c + k] * l
                    else:
                        if al < 26 or al > 250: continue
                        m = al / 255.
                        for k in range(3): img[y, x, k] = img[y, x, k] * (1 - m) + tex[c + k] * l * m
    @njit(cache=True, fastmath=True)
    def face(color, depth, sheet, o, a, b, n, area, box, cam, tri, lo, hi, rgb, lit, glows, blend):
        """one piece of the game view in perspective. True: see-through, comes later"""
        x0, x1, y0, y1 = box; w, h, focus, k = cam; flat = k > 0; any_ = False; Q = np.zeros(4)
        pn = o[0] * n[0] + o[1] * n[1] + o[2] * n[2]
        for turn in range(2):
            for y in range(y0, y1):
                for x in range(x0, x1):
                    if flat: sx, sy, sz, wx, wy, wz = (x + .5 - w / 2) / k, (h / 2 - y - .5) / k, 500., 0., 0., -1.
                    else: sx, sy, sz, wx, wy, wz = 0., 0., 0., (x + .5 - w / 2) / focus, (h / 2 - y - .5) / focus, -1.
                    d = wx * n[0] + wy * n[1] + wz * n[2]
                    if d == 0: continue
                    far = (pn - sx * n[0] - sy * n[1] - sz * n[2]) / d
                    if not (far > .02 and far < depth[y, x] - (-1e-5 if glows else 1e-5)): continue
                    px, py, pz = sx + far * wx - o[0], sy + far * wy - o[1], sz + far * wz - o[2]
                    s = ((py * b[2] - pz * b[1]) * n[0] + (pz * b[0] - px * b[2]) * n[1] + (px * b[1] - py * b[0]) * n[2]) / area
                    if s < 0 or s >= 1: continue
                    t = ((a[1] * pz - a[2] * py) * n[0] + (a[2] * px - a[0] * pz) * n[1] + (a[0] * py - a[1] * px) * n[2]) / area
                    if t < 0 or t >= 1: continue
                    if rgb[3] > 0: Q[:] = rgb
                    else:
                        i = int(min(hi[0], max(lo[0], tri[0, 0] + s * (tri[1, 0] - tri[0, 0]) + t * (tri[2, 0] - tri[0, 0])))); j = int(min(hi[1], max(lo[1], tri[0, 1] + s * (tri[1, 1] - tri[0, 1]) + t * (tri[2, 1] - tri[0, 1])))); i = min(sheet.shape[1] - 1, max(0, i)); j = min(sheet.shape[0] - 1, max(0, j))
                        for c in range(4): Q[c] = sheet[j, i, c]
                    if Q[3] <= 25: continue
                    if turn == 0 and not blend:
                        if Q[3] < 250: return True
                        any_ = True; continue
                    m = Q[3] / 255.
                    for c in range(3): color[y, x, c] = color[y, x, c] * (1 - m) + Q[c] * lit * m
                    color[y, x, 3] = max(color[y, x, 3], Q[3])
                    if not glows: depth[y, x] = far
            if blend or not any_: break
        return False
    @njit(cache=True, fastmath=True)
    def faces(color, depth, sheet, O, A, B, N, area, box, cam, tri, lo, hi, rgb, lit, glows, blend, late):
        for i in range(len(O)): late[i] = face(color, depth, sheet, O[i], A[i], B[i], N[i], area[i], (box[i, 0], box[i, 1], box[i, 2], box[i, 3]), cam, tri[i], lo[i], hi[i], rgb[i], lit[i], glows[i], blend)
else:
    gas = _gas
    faces = None
    def psdf(u, v, p):
        b = np.full(len(u), 1e18); inn = np.zeros(len(u), bool)
        for a, c in zip(p, np.roll(p, -1, 0)):
            d = c - a; t = np.clip(((u - a[0]) * d[0] + (v - a[1]) * d[1]) / (d @ d + 1e-12), 0, 1); b = np.minimum(b, (u - a[0] - t * d[0])**2 + (v - a[1] - t * d[1])**2)
            if d[1]: inn ^= ((a[1] > v) != (c[1] > v)) & (u < d[0] * (v - a[1]) / d[1] + a[0])
        return np.where(inn, 1, -1) * np.sqrt(b)
    def ldist(u, v, p):
        b = np.full(len(u), 1e18); w = np.zeros(len(u)); s = np.zeros(len(u)); c = 0
        for a, e in zip(p[:-1], p[1:]):
            d = e - a; l = np.hypot(*d); t = np.clip(((u - a[0]) * d[0] + (v - a[1]) * d[1]) / (d @ d + 1e-12), 0, 1); q = (u - a[0] - t * d[0])**2 + (v - a[1] - t * d[1])**2; m = q < b; b = np.where(m, q, b); w = np.where(m, c + t * l, w); s = np.where(m, np.sign(d[0] * (v - a[1]) - d[1] * (u - a[0])), s); c += l
        return np.sqrt(b), w, s
    def ras(img, zb, f, g, tex, part):
        h, w = zb.shape
        for q, (aw, ah, off) in zip(f, g):
            ox, oy, rx, ry, dx, dy = q[0], q[1], q[3], q[4], q[6], q[7]; det = rx * dy - ry * dx
            if abs(det) < 1e-3: continue
            X = (ox, ox + rx, ox + dx, ox + rx + dx); Y = (oy, oy + ry, oy + dy, oy + ry + dy); x0, x1, y0, y1 = max(0, int(min(X))), min(w, int(max(X)) + 2), max(0, int(min(Y))), min(h, int(max(Y)) + 2)
            if x0 >= x1 or y0 >= y1: continue
            gx, gy = np.meshgrid(np.arange(x0, x1) + .5 - ox, np.arange(y0, y1) + .5 - oy); s = (gx * dy - gy * dx) / det; t = (rx * gy - ry * gx) / det; z = q[2] + s * q[5] + t * q[8]; ok = (s >= 0) & (s < 1) & (t >= 0) & (t < 1) & (z > zb[y0:y1, x0:x1])
            if not ok.any(): continue
            a = np.clip((q[11] + s * q[9]).astype(int), 0, aw - 1); b = np.clip((q[12] + t * q[10]).astype(int), 0, ah - 1); c = tex[off:off + 5 * aw * ah].reshape(ah, aw, 5)[b, a]; al = c[..., 3]; l = np.where(c[..., 4] > 0, 1., q[13])[..., None]; v = img[y0:y1, x0:x1]
            if part == 0: ok &= al > 250; v[ok] = (c[..., :3] * l)[ok]; zb[y0:y1, x0:x1][ok] = z[ok]
            else: ok &= (al >= 26) & (al <= 250); m = al[..., None] / 255.; v[ok] = (v * (1 - m) + c[..., :3] * l * m)[ok]
