// Reads the bones out of a .bbmodel file.
import { makeBody } from './body.js';

export function bodyOf(model, roles) {
	const groups = new Map((model.groups ?? []).map((g) => [g.uuid, g])), cubes = new Map(model.elements.map((e) => [e.uuid, e])), bones = [], own = [];
	(function walk(nodes, parent) {
		for (const node of nodes) {
			if (typeof node === 'string') continue;
			const g = { ...groups.get(node.uuid), ...node }, i = bones.length;
			own.push(node.children.filter((c) => typeof c === 'string').map((c) => cubes.get(c)).filter((c) => c && c.type !== 'locator' && c.from));
			const all = own[i], box = all.length ? [[0, 1, 2].map((d) => Math.min(...all.map((c) => c.from[d]))), [0, 1, 2].map((d) => Math.max(...all.map((c) => c.to[d])))] : null;
			bones.push({ name: g.name, uuid: node.uuid, parent, origin: g.origin ?? [0, 0, 0], rest: g.rotation ?? [0, 0, 0], box });
			walk(node.children, i);
		}
	})(model.outliner, -1);
	return { body: makeBody(bones, roles), cubes: own };
}
