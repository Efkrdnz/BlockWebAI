// From worked out pictures to keyframes: as few as it takes so that nobody can see a difference. Cloth may be off by a little more.
const near = { rot: 0.1, pos: 0.015 };
const tidy = (x) => String(Math.round(x * 1000) / 1000 || 0);

/** The moments to keep. Between them it goes straight, and no angle is off by more than `off`. */
function few(list, off) {
	const keep = new Set([0, list.length - 1]), open = [[0, list.length - 1]];
	while (open.length) {
		const [a, b] = open.pop();
		let worst = off, at = -1;
		for (let j = a + 1; j < b; j++) { const f = (j - a) / (b - a); for (let d = 0; d < 3; d++) { const miss = Math.abs(list[j][d] - (list[a][d] + (list[b][d] - list[a][d]) * f)); if (miss > worst) [worst, at] = [miss, j]; } }
		if (at > 0) keep.add(at), open.push([a, at], [at, b]);
	}
	return [...keep].sort((a, b) => a - b);
}
/**
 * A clip as Blockbench keeps it. `signs`: files from before format 5 want some axes the other way round. `old`: the clip of this name that is there already: its uuid, its sounds and what it does with sizes stay.
 * @param made what compose() gave
 */
export function animationOf(body, made, { name, loop, old, signs = false, id }) {
	const { fps, frames } = made, animators = {};
	for (const [key, one] of Object.entries(old?.animators ?? {})) { const rest = one.type === 'effect' ? one.keyframes ?? [] : (one.keyframes ?? []).filter((k) => !['rotation', 'position'].includes(k.channel)); if (rest.length) animators[key] = { ...one, keyframes: rest }; }
	for (const bone of body.bones) {
		const keyframes = [];
		for (const [part, channel] of [['rot', 'rotation'], ['pos', 'position']]) {
			const list = frames.map((pose) => Array.from(pose[part].slice(bone.i * 3, bone.i * 3 + 3)));
			if (list.every((v) => v.every((x) => Math.abs(x) < near[part] / 2))) continue;
			for (const j of few(list, near[part] * (bone.role === 'loose' ? 3 : 1))) { const [x, y, z] = list[j].map((v, d) => tidy(signs && (d === 0 || (d === 1 && part === 'rot')) ? -v : v)); keyframes.push({ channel, data_points: [{ x, y, z }], uuid: id(), time: Math.round((j / fps) * 1e4) / 1e4, color: -1, interpolation: 'linear' }); }
		}
		if (keyframes.length) { const key = bone.uuid; animators[key] = { name: bone.name, type: 'bone', ...animators[key], keyframes: [...(animators[key]?.keyframes ?? []), ...keyframes] }; }
	}
	// What the renderer of the game wants to know besides: when the blow lands, and how far one round of a walk goes.
	const hit = Math.max(0, ...made.report.map((r) => r.hit ?? 0)), stride = Math.max(0, ...made.report.map((r) => r.stride ?? 0)), facts = { ...(hit ? { hit } : {}), ...(stride ? { stride } : {}) };
	return { ...old, ...(hit || stride ? { blockwebai: facts } : {}), uuid: old?.uuid ?? id(), name, loop: loop ? 'loop' : made.stays ? 'hold' : 'once', override: old?.override ?? false, length: made.seconds, snapping: fps, selected: false, anim_time_update: old?.anim_time_update ?? '', blend_weight: old?.blend_weight ?? '', start_delay: old?.start_delay ?? '', loop_delay: old?.loop_delay ?? '', animators };
}
