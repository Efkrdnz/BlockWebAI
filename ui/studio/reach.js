// Finds the angles that bring a point of the model where it should be, with as little turning as possible and only as far as joints bend.
import { Vector3 } from 'three';
import { place } from './body.js';

const RAD = Math.PI / 180;
/** Solves A x = b for a small symmetric matrix (Cholesky). */
function solve(A, b, n) {
	for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
		let s = A[i * n + j];
		for (let k = 0; k < j; k++) s -= A[i * n + k] * A[j * n + k];
		A[i * n + j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / A[j * n + j];
	}
	for (let i = 0; i < n; i++) { for (let k = 0; k < i; k++) b[i] -= A[i * n + k] * b[k]; b[i] /= A[i * n + i]; }
	for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k < n; k++) b[i] -= A[k * n + i] * b[k]; b[i] /= A[i * n + i]; }
	return b;
}
const axis = new Vector3(), arm = new Vector3(), pull = new Vector3(), point = new Vector3();

/**
 * @param goals [{ bone, grip: Vector3 in the bone's space, to: Vector3, along?: Vector3, loose?: number }]: `along` is the line of sight. How far away
 *   a drawn point lies cannot be seen in a drawing, so in that direction the body may choose by itself (`loose`, 0 to 1).
 * @param like the pose to stay close to
 */
export function reachFor(body, pose, chain, goals, like, { steps = 14, ease = 0.02, frames } = {}) {
	const n = chain.length * 3, size = body.size;
	const A = new Float64Array(n * n), b = new Float64Array(n), J = new Float64Array(n * 3);
	for (let step = 0; step < steps; step++) {
		frames = place(body, pose, frames);
		A.fill(0); b.fill(0);
		for (const { bone, grip, to, along, loose = 0.12, weight = 1 } of goals) {
			point.copy(grip).applyMatrix4(frames[bone].m);
			pull.subVectors(to, point);
			const under = new Set();
			for (let up = bone; up >= 0; up = body.bones[up].parent) under.add(up);
			J.fill(0);
			chain.forEach((i, c) => {
				if (!under.has(i)) return;
				const { rest, parent } = body.bones[i], k = i * 3;
				const y = (rest[1] + pose.rot[k + 1]) * RAD, z = (rest[2] + pose.rot[k + 2]) * RAD;
				arm.subVectors(point, frames[i].p);
				// The three axes an angle of this bone turns about, as they lie in its parent.
				const axes = [[Math.cos(z) * Math.cos(y), Math.sin(z) * Math.cos(y), -Math.sin(y)], [-Math.sin(z), Math.cos(z), 0], [0, 0, 1]];
				axes.forEach((a, d) => {
					axis.set(...a);
					if (parent >= 0) axis.applyQuaternion(frames[parent].q);
					axis.cross(arm);
					J[(c * 3 + d) * 3] = axis.x; J[(c * 3 + d) * 3 + 1] = axis.y; J[(c * 3 + d) * 3 + 2] = axis.z;
				});
			});
			// Weight matrix: everything across the line of sight counts fully, along it only a little.
			const W = [1, 0, 0, 0, 1, 0, 0, 0, 1];
			if (along) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) W[r * 3 + c] -= (1 - loose * loose) * along.getComponent(r) * along.getComponent(c);
			const e = [pull.x, pull.y, pull.z], scale = weight / (size * size);
			for (let i = 0; i < n; i++) {
				const w = [0, 1, 2].map((c) => J[i * 3] * W[c] + J[i * 3 + 1] * W[3 + c] + J[i * 3 + 2] * W[6 + c]);
				b[i] += scale * (w[0] * e[0] + w[1] * e[1] + w[2] * e[2]);
				for (let j = 0; j <= i; j++) A[i * n + j] += scale * (w[0] * J[j * 3] + w[1] * J[j * 3 + 1] + w[2] * J[j * 3 + 2]);
			}
		}
		let moved = 0;
		chain.forEach((i, c) => {
			const { stiff, limits } = body.bones[i];
			for (let d = 0; d < 3; d++) {
				const r = c * 3 + d, now = pose.rot[i * 3 + d];
				let s = ease * ease * stiff[d], want = like.rot[i * 3 + d];
				b[r] += s * (want - now) * RAD;
				A[r * n + r] += s;
				// A joint at its end pushes back.
				const [low, high] = limits ? limits[d] : [-180, 180];
				const over = now > high ? high - now : now < low ? low - now : 0;
				if (over) { b[r] += 0.6 * over * RAD; A[r * n + r] += 0.6; }
				A[r * n + r] += 1e-7;
			}
		});
		const x = solve(A, b, n);
		for (let i = 0; i < n; i++) {
			const turn = Math.max(-25, Math.min(25, x[i] / RAD));
			pose.rot[chain[Math.floor(i / 3)] * 3 + (i % 3)] += turn;
			moved = Math.max(moved, Math.abs(turn));
		}
		if (moved < 0.01) break;
	}
	return pose;
}
