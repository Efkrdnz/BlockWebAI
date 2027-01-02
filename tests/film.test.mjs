// The order of a film and the plan made of it, worked out without Blockbench on a small lantern of our own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pick, read } from '../frame/film/model.js';
import { check, digest, plain } from '../frame/film/order.js';
import { FPS, Painter, plan } from '../frame/film/plan.js';

const side = (n) => ({ uv: [n % 32, 0, (n % 32) + 1, 1], texture: 0 });
function lantern() {
	const elements = [], outliner = [];
	const cube = (name, from, to, rotation = [0, 0, 0]) => {
		const uuid = `cube-${elements.length}`;
		elements.push({ uuid, name, type: 'cube', from, to, origin: from.map((v, i) => (v + to[i]) / 2), rotation, faces: Object.fromEntries(['north', 'east', 'south', 'west', 'up', 'down'].map((name, n) => [name, side(elements.length + n)])) });
		return uuid;
	};
	const bone = (name, children) => ({ uuid: `bone-${name}`, name, origin: [0, 0, 0], rotation: [0, 0, 0], children });
	const posts = [-4, 3].flatMap((x) => [-4, 3].map((z, i) => cube(`post_${x > 0 ? 2 : 1}${i}`, [x, 1, z], [x + 1, 9, z + 1])));
	const rings = Array.from({ length: 6 }, (_, i) => cube(`ring_${i}`, [-0.5, 10 + i * 0.8, -0.5], [0.5, 11 + i * 0.8, 0.5], [0, i * 30, 0]));
	outliner.push(bone('lantern', [bone('body', [cube('floor', [-4, 0, -4], [4, 1, 4]), ...posts, cube('roof', [-4, 9, -4], [4, 10, 4])]), bone('light', [cube('flame', [-1, 1, -1], [1, 5, 1])]), bone('chain', rings)]));
	const animations = [{ uuid: 'clip', name: 'misc.idle', length: 2, loop: 'loop', animators: { 'bone-chain': { name: 'chain', type: 'bone', keyframes: [{ uuid: 'k', time: 0, channel: 'rotation', data_points: [{ x: 0, y: 0, z: 0 }] }] } } }];
	return read({ meta: { format_version: '5.0', model_format: 'geckolib_model', box_uv: false }, name: 'lantern', resolution: { width: 32, height: 32 }, elements, outliner, textures: [{ uuid: 'sheet', name: 'lantern.png', source: '' }], animations });
}
const good = { steps: [
	{ do: 'look', from: [-30, 15], at: 'all' },
	{ do: 'rough', name: 'body', at: [0, 5, 0], size: [8, 10, 8] },
	{ do: 'build', what: 'body/floor', removes: ['body'] },
	{ do: 'build', what: 'body/post_*', first: { move: [0, 1, 0] } },
	{ do: 'correct', what: 'body/post_*' },
	{ do: 'look', from: [40, 30], at: 'chain' }, { do: 'build', what: 'body/roof' }, { do: 'build', what: 'light' }, { do: 'build', what: 'chain', order: 'up' },
	{ do: 'look', from: [150, 10], at: 'body' }, { do: 'paint', what: 'body' }, { do: 'look', from: [-20, 20], at: 'light' }, { do: 'paint', what: ['light', 'chain'] },
], ending: { loop: 'misc.idle' } };
const pieces = ({ steps }, does) => steps.filter((step) => step.do === does).flatMap((step) => step.pieces.map((piece) => piece.name)).sort();
const paper = (model) => {
	const sheets = [{ width: 32, height: 32, count: 1, uv: [32, 32], data: new Uint8ClampedArray(32 * 32 * 4).fill(200) }];
	return { sheets, faces: (piece) => Object.entries(piece.element.faces).map(([side, face]) => ({ sheet: 0, uv: face.uv, side })) };
};
const options = (model, more) => ({ length: 30, ending: true, aspect: { edit: 1.2, paint: 1.2, animate: 1.8, final: 2.3 }, paper: paper(model), ...more });

test('the AI is told every part by name', () => {
	const text = digest(lantern());
	for (const name of ['post_*', 'ring_*', 'floor', 'roof', 'flame', 'misc.idle']) assert.ok(text.includes(name), name);
});

test('a good order passes, and every part is built and painted once', () => {
	const model = lantern(), order = check(model, good), all = model.pieces.map((piece) => piece.name).sort();
	assert.deepEqual(order.problems, []);
	assert.deepEqual([pieces(order, 'build'), pieces(order, 'paint')], [all, all]);
});

test('what is wrong with an order is named or put right', () => {
	const model = lantern(), without = (gone) => ({ ...good, steps: good.steps.filter((step) => !gone(step)) });
	assert.match(check(model, {}).problems[0], /no list of steps/);
	assert.match(check(model, { steps: [{ do: 'fly' }] }).problems.join(), /"do" must be one of/);
	assert.match(check(model, { ...good, steps: [...good.steps, { do: 'paint', what: 'body/window' }] }).problems.join(), /nothing is called body\/window/);
	const all = model.pieces.map((piece) => piece.name).sort();
	for (const broken of [without((step) => step.what === 'body/roof'), without((step) => step.do === 'paint'), without((step) => step.do === 'correct'), { ...good, steps: [...good.steps.slice(0, 5), ...good.steps.slice(3)] }]) {
		const order = check(model, broken);
		assert.deepEqual([pieces(order, 'build'), pieces(order, 'paint')], [all, all], 'whatever it left out or said twice, the film ends with the whole model');
	}
});

test('without an AI the parts themselves give an order', () => {
	const model = lantern(), order = check(model, plain(model));
	assert.deepEqual(order.problems, []);
	assert.equal(pieces(order, 'build').length, model.pieces.length);
});

test('a plan is as long as it was wished, and its view jumps while work is sped up', () => {
	const model = lantern(), order = check(model, good);
	const { film, total } = plan(model, order, options(model));
	assert.ok(Math.abs(total / FPS - 30) < 4, `${total / FPS} s`);
	const shown = film.flatMap((step) => (step.op === 'piece' ? [step.i] : step.op === 'pieces' ? step.is : []));
	assert.deepEqual(shown.toSorted((a, b) => a - b), model.pieces.map((piece) => piece.i).toSorted((a, b) => a - b));
	for (const step of film) if (step.mode === 'edit' || step.mode === 'paint') {
		// A turn that takes more than a few pictures would look like a glide.
		let run = 0;
		for (const { cam, hold } of step.st) { run = cam ? run + 1 : 0; assert.ok(run <= 5 && hold >= 1, `${step.op}: ${run} views in a row`); }
	}
	const moves = film.filter((step) => step.mode === 'animate' && step.op !== 'look').map((step) => step.part ?? step.op);
	assert.deepEqual(moves.slice(0, 4), ['poses', 'play', 'between', 'play'], 'a movement is posed, looked at, filled in and played');
	const short = plan(model, order, options(model, { ending: false }));
	assert.ok(short.total < total && !short.film.some((step) => step.op === 'final'));
	assert.deepEqual(plan(model, order, options(model)).film.map((step) => step.end), film.map((step) => step.end), 'the same film each time, or two could not share the work');
});

test('a bone is found by its own name and with the bone it hangs in', () => {
	const model = lantern(), names = (what) => pick(model, [what]).map((piece) => piece.name);
	assert.deepEqual(names('lantern/chain'), names('chain'));
	assert.equal(names('chain').length, 6);
	assert.deepEqual(names('lantern/*'), [], 'only what lies in the bone itself');
});

test('a piece that is cut out has its outline before it is painted', () => {
	const model = lantern(), sheet = { width: 32, height: 32, uv: [32, 32], data: new Uint8ClampedArray(32 * 32 * 4).fill(200) };
	const clear = (x, y) => 4 * (y * 32 + x) + 3, whole = { sheets: [sheet], faces: () => [{ sheet: 0, uv: [0, 0, 16, 16], side: 'north' }] };
	assert.equal(new Painter(whole, () => 0.5).cut(model.pieces), false);
	for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) sheet.data[clear(x, y)] = 0;
	const painter = new Painter(whole, () => 0.5);
	assert.equal(painter.cut(model.pieces), true);
	for (const picture of [painter.pale(model.pieces)[0], painter.plain(model.pieces, () => [1, 2, 3])[0]]) assert.deepEqual([picture[clear(2, 2)], picture[clear(9, 9)], picture[clear(20, 20)]], [0, 255, 0]);
	painter.paint(model.pieces.slice(0, 1), 40, 'up');
	for (const { index, rgba } of painter.ink()) index.forEach((o, n) => assert.equal(rgba[4 * n + 3] > 0, sheet.data[4 * o + 3] > 0, 'the bucket stays inside the outline'));
});
