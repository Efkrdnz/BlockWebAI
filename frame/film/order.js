// The order in which a model is built on film: what the AI is told about the model, how its answer is checked, and an
// order worked out from the parts alone for when there is no answer.
import { add, box, dot, eyes, flies, islands, kindOf, matcher, neighbours, pick, round, sub, turned } from './model.js';

const FROM = { front: [0, 8], back: [180, 8], left: [90, 8], right: [-90, 8], above: [-20, 55], below: [-20, -35] };
const DOES = ['folder', 'rough', 'reshape', 'remove', 'look', 'build', 'correct', 'hide', 'show', 'paint', 'pause'];
const ORDERS = ['up', 'down', 'left', 'right', 'out', 'in', 'around', 'listed'];
const PACES = { slow: 1.8, normal: 1, fast: 0.5 };
const numbers = (value, n) => Array.isArray(value) && value.length === n && value.every((one) => Number.isFinite(one));

// ---- what the AI reads

/** Families of pieces: names that differ only in their numbers. */
export function families(pieces) {
	const found = new Map();
	for (const piece of pieces) {
		const name = piece.name.replace(/\d+/g, '*');
		if (!found.has(name)) found.set(name, []);
		found.get(name).push(piece);
	}
	const heads = new Map(), inner = new Map();
	for (const name of found.keys()) if (name.includes('*')) heads.set(name.split('*')[0], [...(heads.get(name.split('*')[0]) ?? []), name]);
	for (const [head, names] of heads) {
		if (names.length < 5 || !head) continue;
		const kinds = names.map((name) => name.slice(head.length)).slice(0, 12);
		inner.set(`${head}*`, kinds);
		found.set(`${head}*`, names.flatMap((name) => { const all = found.get(name); found.delete(name); return all; }));
	}
	return [...found].map(([name, pieces]) => ({ name, pieces, inner: inner.get(name) }));
}
const span = ({ low, high }) => `x ${round(low[0], 1)}..${round(high[0], 1)}, y ${round(low[1], 1)}..${round(high[1], 1)}, z ${round(low[2], 1)}..${round(high[2], 1)}`;

/** @param {{ seen?: Map<string, number>, versions?: number }} past when each piece first stood in the saved versions */
export function digest(model, past = {}) {
	const lines = [`${model.pieces.length} pieces in ${model.bones.length} bones, all together ${span(box(model.pieces.flatMap((piece) => piece.corners)))}. y is up, the front looks to -z, +x is on the left when seen from the front.`];
	const own = (bone) => model.pieces.filter((piece) => piece.bone === bone);
	const tell = (bone, pieces) => {
		const list = families(pieces);
		lines.push(`${bone ? `${bone.path}${bone.hidden ? ' (hidden)' : ''}` : '(no bone)'}: ${pieces.length} pieces, ${span(box(pieces.flatMap((piece) => piece.corners)))}`);
		for (const { name, pieces: all, inner } of list) {
			const middle = all[all.length >> 1], when = past.seen && Math.round(100 * all.reduce((sum, piece) => sum + (past.seen.get(piece.element.uuid) ?? past.versions), 0) / all.length / past.versions);
			lines.push(`  ${name}${all.length > 1 ? ` ×${all.length}` : ''}${inner ? ` (${inner.join(', ')})` : ''}  ${all.length > 1 ? span(box(all.map((piece) => piece.middle))) : `at ${round(middle.middle, 1)}`}, ${all.length > 1 ? 'one is ' : ''}${round(middle.half.map((v) => v * 2), 10).join('×')}${when === undefined ? '' : `, stood after ${when}% of the work`}`);
		}
	};
	const loose = own(null);
	if (loose.length) tell(null, loose);
	for (const bone of model.bones) {
		const pieces = own(bone);
		if (pieces.length) tell(bone, pieces);
		else if (bone.pieces.length) lines.push(`${bone.path}: only holds other bones`);
	}
	// Forty links of a chain are one line each: enough for a file, too much to read.
	let text = lines.join('\n');
	if (text.length > 24000) text = lines.map((line) => line.replace(/, one is .*?(?=,|$)/, '')).join('\n');
	const still = model.clips.map((clip) => `${clip.name} (${round(clip.length, 100)} s, ${clip.loop === 'loop' ? 'runs in a loop' : 'plays once'}; moves ${clip.bones.slice(0, 12).map((bone) => bone.name).join(', ')}${clip.bones.length > 12 ? ` and ${clip.bones.length - 12} more` : ''})`);
	const next = neighbours(model.pieces), { island, sizes } = islands(next, model.pieces.map(() => true));
	const main = sizes.indexOf(Math.max(...sizes)), apart = new Set(model.pieces.filter((piece) => island[piece.n] !== main).map((piece) => piece.bone?.name ?? piece.name));
	return `${text.slice(0, 40000)}${model.textures.length ? '' : '\n\nIt has no texture yet: leave the painting out.'}\n\nMovement: ${still.join('; ') || 'none'}${apart.size ? `\nNot touching the rest, also in the finished model: ${[...apart].slice(0, 30).join(', ')}` : ''}${model.flying?.size ? `\nSeen only while it moves, at rest they are scaled to nothing: ${[...model.flying].slice(0, 40).join(', ')}` : ''}`;
}

// ---- what comes back

const say = (at, step) => `Step ${at + 1} (${step.do}${step.name ? ` ${step.name}` : step.what ? ` ${[step.what].flat().join(', ')}` : ''})`;
/** Brings an answer into one form. What makes no sense is named, so that the AI can put it right. */
export function tidy(model, answer) {
	const problems = [], steps = [];
	const list = Array.isArray(answer?.steps) ? answer.steps : [];
	if (!list.length) problems.push('There is no list of steps.');
	const bones = new Set(model.bones.map((bone) => bone.name));
	list.slice(0, 400).forEach((raw, at) => {
		if (!raw || typeof raw !== 'object' || !DOES.includes(raw.do)) return problems.push(`Step ${at + 1}: "do" must be one of ${DOES.join(', ')}.`);
		const step = { do: raw.do, nr: at };
		const what = () => {
			step.what = [raw.what ?? []].flat().map(String);
			const none = step.what.filter((one) => !model.pieces.some(matcher(one)));
			if (!step.what.length) problems.push(`${say(at, step)}: "what" is missing.`);
			if (none.length) problems.push(`${say(at, step)}: nothing is called ${none.join(', ')}.`);
			step.pieces = pick(model, step.what);
		};
		step.pace = PACES[raw.pace] ?? (Number.isFinite(raw.pace) ? Math.min(3, Math.max(0.3, raw.pace)) : 1);
		if (['rough', 'reshape'].includes(step.do)) {
			step.name = String(raw.name ?? '').slice(0, 30) || 'block';
			for (const [key, usual] of [['at', null], ['size', null], ['turn', step.do === 'rough' ? [0, 0, 0] : null]]) {
				if (numbers(raw[key], 3)) step[key] = key === 'size' ? raw[key].map((v) => Math.max(0.1, Math.abs(v))) : raw[key];
				else if (raw[key] !== undefined && raw[key] !== null) problems.push(`${say(at, step)}: "${key}" is three numbers.`);
				else step[key] = usual;
			}
			if (step.do === 'rough' && (!step.at || !step.size)) return problems.push(`${say(at, step)}: a rough block needs "at" (its middle) and "size".`);
		} else if (step.do === 'remove') step.names = [raw.names ?? raw.name ?? raw.what ?? []].flat().map(String);
		else if (step.do === 'look') {
			const from = FROM[raw.from] ?? raw.from;
			if (!numbers(from, 2)) return problems.push(`${say(at, step)}: "from" is [yaw, pitch] or one of ${Object.keys(FROM).join(', ')}.`);
			[step.yaw, step.pitch] = [from[0], Math.max(-80, Math.min(80, from[1]))];
			step.what = [raw.at ?? 'all'].flat().map(String);
			step.pieces = pick(model, step.what);
			if (!step.pieces.length) return problems.push(`${say(at, step)}: nothing is called ${step.what.join(', ')}.`);
			const solid = step.pieces.filter((piece) => !flies(model, piece));
			if (solid.length && solid.length > step.pieces.length * 0.3) step.pieces = solid;
			step.zoom = Number.isFinite(raw.zoom) ? Math.min(4, Math.max(0.3, raw.zoom)) : 1;
		} else if (['build', 'paint', 'correct'].includes(step.do)) {
			what();
			step.order = ORDERS.includes(raw.order) ? raw.order : 'up';
			if (step.do === 'build') {
				step.removes = [raw.removes ?? []].flat().map(String);
				const first = raw.first;
				if (first && typeof first === 'object') step.first = { move: numbers(first.move, 3) ? first.move : [0, 0, 0], scale: Number.isFinite(first.scale) ? Math.min(3, Math.max(0.2, first.scale)) : 1 };
			}
		} else if (['hide', 'show'].includes(step.do)) {
			step.bones = [raw.bones ?? raw.bone ?? raw.what ?? []].flat().map(String);
			const none = step.bones.filter((name) => !bones.has(name));
			if (none.length || !step.bones.length) problems.push(`${say(at, step)}: "bones" are names of bones${none.length ? `, and ${none.join(', ')} is none` : ''}.`);
			step.bones = step.bones.filter((name) => bones.has(name));
			if (!step.bones.length) return;
		} else if (step.do === 'folder') return;
		steps.push(step);
	});
	const end = answer?.ending && typeof answer.ending === 'object' ? answer.ending : {};
	const known = (name) => model.clips.some((clip) => clip.name === name) ? name : null;
	const hero = pick(model, end.hero ?? []);
	const also = pick(model, end.also ?? []);
	const ending = { hero: hero.length ? hero : null, also: also.length ? also : null, also_from: numbers(end.also_from, 2) ? end.also_from : FROM[end.also_from] ?? null, from: numbers(end.hero_from, 2) ? end.hero_from : FROM[end.hero_from] ?? null, front: numbers(end.front, 2) ? end.front : FROM[end.front] ?? null, loop: known(end.loop), action: known(end.action) };
	return { steps, ending, problems };
}

const boxed = (block) => ({ middle: block.at, half: block.size.map((v) => v / 2), axes: turned(block.turn) });
const names = (pieces, most = 14) => {
	const all = [...new Set(pieces.map((piece) => `${piece.bone?.name ?? ''}/${piece.name.replace(/\d+/g, '*')}`))];
	return all.slice(0, most).join(', ') + (all.length > most ? ` and ${all.length - most} more kinds` : '');
};
/** How far a point is from the middle of a look, in halves of the picture. */
function framed(look, pieces, aspect) {
	const { right, up } = eyes(look.yaw, look.pitch);
	const wide = look.h * aspect / 2, tall = look.h / 2;
	return pieces.filter((piece) => { const d = sub(piece.middle, look.middle); return Math.abs(dot(d, right)) < wide && Math.abs(dot(d, up)) < tall; }).length / Math.max(1, pieces.length);
}
/** Where to stand so that these points fill the picture. */
export function fit(yaw, pitch, points, aspect, zoom = 1, margin = 1.22) {
	const { right, up, back } = eyes(yaw, pitch);
	const side = (axis) => { let [low, high] = [Infinity, -Infinity]; for (const p of points) { const v = dot(axis, p); if (v < low) low = v; if (v > high) high = v; } return [low, high]; };
	const [x, y, z] = [right, up, back].map(side), mid = ([low, high]) => (low + high) / 2;
	const middle = [0, 1, 2].map((i) => right[i] * mid(x) + up[i] * mid(y) + back[i] * mid(z));
	const depth = (z[1] - z[0]) / 2;
	return { yaw, pitch, middle, h: Math.max(3, (Math.max(y[1] - y[0], (x[1] - x[0]) / aspect) * margin + depth * 0.5) / zoom) };
}

/**
 * Follows the steps and sees what would stand there after each. Repairs what has one right answer, names the rest.
 * @returns {{ steps: any[], ending: any, problems: string[], notes: string[] }}
 */
export function check(model, answer, aspect = 1.4, most = Infinity) {
	const { steps, ending, problems } = tidy(model, answer);
	const notes = [], out = [];
	const built = new Map(), painted = new Set(), blocks = new Map(), wrong = new Map(), hidden = new Set();
	// Sparks and trails hold nothing.
	const real = model.pieces.map((piece) => !flies(model, piece)), next = neighbours(model.pieces, 0.6).map((list, n) => (real[n] ? list.filter((other) => real[other]) : [])), full = islands(next, real);
	const main = full.sizes.indexOf(Math.max(...full.sizes));
	const hangs = new Map();
	let clock = 0, look = null, rough = 0, looks = 0;
	const isHidden = (piece) => { for (let up = piece.bone; up; up = up.parent) if (hidden.has(up.name)) return true; return false; };
	const see = (pieces) => {
		if (look && framed(look, pieces, aspect) >= 0.55) return;
		const step = { do: 'look', yaw: look ? look.yaw : -24, pitch: 12, what: ['~'], pieces, zoom: 0.8, own: true };
		look = fit(step.yaw, step.pitch, pieces.flatMap((piece) => piece.corners), aspect, step.zoom);
		out.push(step);
	};
	/** What hangs in the air after a step though it does not in the finished model. */
	const float = (step) => {
		const all = [...model.pieces, ...[...blocks.values()].map(boxed)], there = all.map((_, n) => n >= model.pieces.length || (real[n] && built.has(n)));
		// Rough blocks touch loosely: they only stand for something.
		const links = next.map((list) => [...list]);
		for (let n = model.pieces.length; n < all.length; n++) {
			links[n] = [];
			const loose = { ...all[n], half: all[n].half.map((v) => v + 0.6) };
			for (let other = 0; other < n; other++) if (there[other]) { const near = Math.hypot(...sub(all[n].middle, all[other].middle)) < Math.hypot(...loose.half) + Math.hypot(...all[other].half) + 1; if (near && touching(loose, all[other])) (links[n].push(other), links[other].push(n)); }
		}
		const { island } = islands(links, there), weight = [];
		all.forEach((one, n) => { if (there[n]) weight[island[n]] = (weight[island[n]] ?? 0) + one.half.reduce((a, b) => a * (b + 0.1), 8); });
		const largest = weight.indexOf(Math.max(...weight));
		for (const n of built.keys()) {
			const loose = real[n] && island[n] !== largest && full.island[n] === main;
			if (!loose) hangs.delete(n);
			else if (!hangs.has(n)) hangs.set(n, { since: clock, step });
		}
		return () => {
			const long = [...hangs].filter(([, { since, told }]) => !told && clock - since > 14);
			if (!long.length) return;
			problems.push(`${say(long[0][1].step.nr, long[0][1].step)}: ${names(long.map(([n]) => model.pieces[n]), 4)} hang${long.length === 1 ? 's' : ''} in the air for too long. Build what it is attached to first, or leave a rough block there until the real part stands.`);
			for (const [, one] of long) one.told = true;
		};
	};
	const paints = steps.findIndex((step) => step.do === 'paint');
	const shape = paints < 0 ? steps : steps.slice(0, paints), colour = paints < 0 ? [] : steps.slice(paints);
	const late = [];
	const walk = (step, painting) => {
		const at = step.nr ?? steps.length;
		if (step.do === 'rough') {
			if (painting) return void notes.push(`${say(at, step)} comes while painting and is left out.`);
			if (blocks.has(step.name)) return void problems.push(`${say(at, step)}: there is a block of that name already, use reshape.`);
			blocks.set(step.name, { ...step });
			rough++;
			clock += 1;
		} else if (step.do === 'reshape') {
			const block = blocks.get(step.name);
			if (!block) return void problems.push(`${say(at, step)}: there is no such rough block at that moment.`);
			for (const key of ['at', 'size', 'turn']) if (step[key]) block[key] = step[key];
			clock += 1;
		} else if (step.do === 'remove') {
			step.names = step.names.filter((name) => blocks.has(name) || (notes.push(`${say(at, step)}: ${name} is no rough block at that moment.`), false));
			if (!step.names.length) return;
			for (const name of step.names) blocks.delete(name);
		} else if (step.do === 'look') {
			look = fit(step.yaw, step.pitch, step.pieces.flatMap((piece) => piece.corners), aspect, step.zoom);
			looks++;
		} else if (step.do === 'build') {
			step.pieces = step.pieces.filter((piece) => !built.has(piece.n));
			if (!step.pieces.length) {
				notes.push(`${say(at, step)}: all of that stands already.`);
				return void (step.removes.length && walk({ do: 'remove', nr: at, names: step.removes }, painting));
			}
			for (const piece of step.pieces) built.set(piece.n, step);
			if (step.first) for (const piece of step.pieces) wrong.set(piece.n, step);
			if (painting) return void late.push(step);
			see(step.pieces);
			// Work inside a rough block cannot be seen. Its own block goes first then, another one should have gone already.
			for (const [name, block] of blocks) {
				if (step.pieces.filter((piece) => inside(piece, block)).length < step.pieces.length * 0.8) continue;
				if (step.removes.includes(name)) step.early = true;
				else problems.push(`${say(at, step)}: this is built inside the rough block ${name}, where nobody sees it. Remove ${name} with this step or before it.`);
			}
			clock += 1.5 + step.pace * Math.sqrt(step.pieces.length) * 0.5;
			for (const name of step.removes) if (!blocks.delete(name)) notes.push(`${say(at, step)}: ${name} is no rough block at that moment.`);
			step.removes = step.removes.filter((name) => shape.some((one) => one.do === 'rough' && one.name === name));
		} else if (step.do === 'correct') {
			step.pieces = step.pieces.filter((piece) => wrong.has(piece.n));
			if (!step.pieces.length) return void notes.push(`${say(at, step)}: nothing there was built in a first form.`);
			for (const piece of step.pieces) wrong.delete(piece.n);
			see(step.pieces);
			clock += 1;
		} else if (step.do === 'paint') {
			step.pieces = step.pieces.filter((piece) => !painted.has(piece.n));
			if (!step.pieces.length) return void notes.push(`${say(at, step)}: all of that is painted already.`);
			const covered = step.pieces.filter(isHidden);
			if (covered.length > step.pieces.length / 2) problems.push(`${say(at, step)}: it is hidden while it is painted. Show it first.`);
			for (const piece of step.pieces) painted.add(piece.n);
			see(step.pieces);
		} else if (step.do === 'hide') for (const name of step.bones) hidden.add(name);
		else if (step.do === 'show') for (const name of step.bones) hidden.delete(name);
		out.push(step);
		if (['build', 'remove'].includes(step.do) && !painting) float(step)();
	};
	for (const step of shape) walk(step, false);
	const rest = model.pieces.filter((piece) => !built.has(piece.n) && !colour.some((step) => step.do === 'build' && step.pieces.includes(piece)));
	if (rest.length) {
		problems.push(`${rest.length} pieces are never built: ${names(rest)}.`);
		// Where a sister was built, a forgotten piece goes along.
		for (const piece of rest) {
			const home = out.findLast((step) => step.do === 'build' && step.pieces.some((one) => one.bone === piece.bone));
			if (home) (home.pieces.push(piece), built.set(piece.n, home));
		}
		const more = rest.filter((piece) => !built.has(piece.n));
		if (more.length) walk({ do: 'build', what: ['the rest'], pieces: more, order: 'up', pace: 1, removes: [] }, false);
	}
	if (blocks.size) {
		problems.push(`Rough blocks still stand at the end: ${[...blocks.keys()].join(', ')}. Remove each when its real part stands.`);
		out.push({ do: 'remove', names: [...blocks.keys()] });
		blocks.clear();
	}
	if (wrong.size) {
		const pieces = model.pieces.filter((piece) => wrong.has(piece.n));
		problems.push(`Built in a first form and never corrected: ${names(pieces)}.`);
		see(pieces);
		out.push({ do: 'correct', pieces });
		wrong.clear();
	}
	out.push({ do: 'paper' });
	for (const step of colour) walk(step, true);
	const bare = model.textures.length ? model.pieces.filter((piece) => !painted.has(piece.n)) : [];
	if (bare.length) {
		if (paints < 0) problems.push('Nothing is painted. After the shape comes the painting, part by part.');
		else problems.push(`${bare.length} pieces are never painted: ${names(bare)}.`);
		for (const name of [...hidden]) if (bare.some((piece) => { for (let up = piece.bone; up; up = up.parent) if (up.name === name) return true; return false; })) (hidden.delete(name), out.push({ do: 'show', bones: [name] }));
		const groups = Map.groupBy(bare, (piece) => piece.bone);
		for (const pieces of groups.size > 8 ? [bare] : groups.values()) walk({ do: 'paint', what: ['the rest'], pieces, order: 'up', pace: 1 }, true);
	}
	if (hidden.size) out.push({ do: 'show', bones: [...hidden] });
	if (!rough && model.pieces.length > 12) problems.push('It begins without a rough form. Begin with a few rough blocks for the large masses, and replace each by its real part.');
	if (looks < Math.min(6, model.pieces.length / 10)) problems.push('The view hardly changes. Give each part a look of its own, close enough to see the work.');
	const work = steps.filter((step) => ['rough', 'reshape', 'build', 'correct', 'paint'].includes(step.do)).length;
	if (work > most * 1.1) problems.push(`${work} steps that build, block out, correct or paint are too many for the length: they would flash by. Join what belongs together, at most ${most}.`);
	return { steps: out, ending, problems, notes };
}
function inside(piece, block) {
	const axes = turned(block.turn), slack = 0.05;
	return piece.corners.every((corner) => axes.every((axis, i) => Math.abs(dot(axis, sub(corner, block.at))) < block.size[i] / 2 + slack));
}
function touching(a, b) {
	const between = sub(b.middle, a.middle);
	for (const axis of [...a.axes, ...b.axes]) {
		const reach = (one) => one.axes.reduce((sum, side, i) => sum + Math.abs(dot(axis, side)) * one.half[i], 0);
		if (Math.abs(dot(axis, between)) > reach(a) + reach(b)) return false;
	}
	return true;
}

// ---- without an answer

/** One order that always works: large masses first as blocks, then part by part along what hangs together. */
export function plain(model) {
	const effects = model.pieces.filter((piece) => flies(model, piece)), own = Map.groupBy(model.pieces.filter((piece) => !flies(model, piece)), (piece) => piece.bone);
	const volume = (pieces) => pieces.reduce((sum, piece) => sum + piece.half.reduce((a, b) => a * (b + 0.05), 8), 0);
	const next = neighbours(model.pieces);
	// Bones with a handful of pieces go with their parent.
	const parts = [];
	for (const [bone, pieces] of own) {
		const home = pieces.length < 4 && parts.find((part) => part.bone && (part.bone === bone?.parent || part.bone.parent === bone?.parent) && part.small);
		if (home) home.pieces.push(...pieces);
		else parts.push({ bone, pieces: [...pieces], small: pieces.length < 4 });
	}
	const link = new Map([...own.values()].flat().map((piece) => [piece.n, parts.find((part) => part.pieces.includes(piece))]));
	const left = new Set(parts), line = [];
	while (left.size) {
		const near = [...left].filter((part) => part.pieces.some((piece) => next[piece.n].some((n) => line.includes(link.get(n)))));
		const best = (near.length ? near : [...left]).sort((a, b) => volume(b.pieces) - volume(a.pieces))[0];
		line.push(best);
		left.delete(best);
	}
	const steps = [], large = line.filter((part) => part.pieces.length > 3).sort((a, b) => volume(b.pieces) - volume(a.pieces)).slice(0, 5);
	const block = new Map();
	steps.push({ do: 'look', from: [-26, 12], at: 'all' });
	const what = (part) => [...new Set(part.pieces.map((piece) => `${piece.bone?.name ?? ''}/*`))];
	for (const part of large) {
		const name = part.bone?.name ?? 'body', middles = part.pieces.map((piece) => piece.middle), around = box(part.pieces.flatMap((piece) => piece.corners));
		// Long parts lie along a line: the block leans with it.
		const m = around.middle;
		let [xx, yy, xy] = [0, 0, 0];
		for (const p of middles) (xx += (p[0] - m[0]) ** 2), (yy += (p[1] - m[1]) ** 2), (xy += (p[0] - m[0]) * (p[1] - m[1]));
		let lean = 0.5 * Math.atan2(2 * xy, yy - xx) * -180 / Math.PI;
		if (Math.abs(xx - yy) < 0.5 * Math.max(xx, yy) || Math.abs(lean) > 60) lean = 0;
		const axes = turned([0, 0, lean]), side = (axis) => { const all = part.pieces.flatMap((piece) => piece.corners).map((p) => dot(axis, p)); return [Math.min(...all), Math.max(...all)]; };
		const [x, y, z] = axes.map(side), middle = [0, 1, 2].map((i) => axes[0][i] * (x[0] + x[1]) / 2 + axes[1][i] * (y[0] + y[1]) / 2 + axes[2][i] * (z[0] + z[1]) / 2);
		const size = [x, y, z].map(([low, high]) => Math.max(0.6, (high - low) * 0.82));
		steps.push({ do: 'rough', name, at: round(middle, 10), size: round(size, 10), turn: [0, 0, round(lean, 10)] });
		block.set(part, name);
	}
	let side = -1;
	const views = new Map();
	const thin = (part) => box(part.pieces.flatMap((piece) => piece.corners)).size;
	line.forEach((part, i) => {
		if (i % 2 === 0) side = -side;
		const size = thin(part), yaw = size[2] > size[0] * 1.6 ? 62 * side : (22 + (i * 7) % 14) * side;
		const from = [yaw, size[1] < Math.min(size[0], size[2]) ? 34 : 10 + (i * 5) % 9];
		views.set(part, from);
		// A small part gets a look of its own only when it lies outside the one before: check() sees to that.
		const large = part.pieces.length >= Math.max(3, model.pieces.length * 0.03);
		if (large) steps.push({ do: 'look', from, at: what(part), zoom: 0.85 });
		const kinds = families(part.pieces).sort((a, b) => volume(b.pieces) - volume(a.pieces));
		const each = kinds.length > 5 ? [what(part)] : kinds.map(({ name, pieces }) => [...new Set(pieces.map((piece) => piece.bone?.name ?? ''))].map((bone) => `${bone}/${name}`));
		each.forEach((one, k) => steps.push({ do: 'build', what: one, order: 'up', ...(k === each.length - 1 && block.has(part) ? { removes: block.get(part) } : {}) }));
		if (i % 5 === 4) steps.push({ do: 'look', from: [side * 24, 12], at: 'all' }, { do: 'pause' });
	});
	const glowing = [...new Set(effects.map((piece) => piece.bone.name))], sky = glowing.map((name) => `${name}/*`);
	if (effects.length) steps.push({ do: 'build', what: sky, order: 'listed', pace: 0.6 });
	steps.push({ do: 'look', from: [20, 10], at: 'all' }, { do: 'pause' });
	if (effects.length) steps.push({ do: 'paint', what: sky, pace: 0.7 }, { do: 'hide', bones: glowing });
	for (const part of line) {
		if (part.pieces.length >= Math.max(3, model.pieces.length * 0.03)) steps.push({ do: 'look', from: views.get(part), at: what(part), zoom: 0.85 });
		steps.push({ do: 'paint', what: what(part) });
	}
	steps.push({ do: 'look', from: [-24, 10], at: 'all' }, { do: 'pause' });
	return { steps };
}
export { add, box, kindOf };
