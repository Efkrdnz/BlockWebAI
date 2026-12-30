// The Blockbenches in which the AIs build. They run in this window, out of sight, and come forward only in the expert view.
import { h, quietly } from './dom.js';
import { language, t } from './lang.js';
import { line } from './net.js';

const layer = h('.benches', { 'aria-hidden': 'true' });
document.body.prepend(layer);
/** @type {Map<string, { frame: HTMLIFrameElement, origin: string, key: string | null, style?: object }>} */
const open = new Map();
let front = null;
/** The latest wish for each. */
const wanted = {};

let own;
/** A name of its own for each Blockbench gives it a process of its own. Only this computer's browsers know these names. */
const originOf = (letter) => (own ??= fetch(`http://a.localhost:${location.port}/ping`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(1500) }).then(() => true, () => false)).then((known) => (known ? `http://${letter}.localhost:${location.port}` : location.origin));

const draws3d = () => {
	const drawing = document.createElement('canvas').getContext('webgl2');
	drawing?.getExtension('WEBGL_lose_context')?.loseContext();
	return !!drawing;
};
export async function host({ id, letter, key }) {
	unhost({ id });
	const turn = (wanted[id] = {});
	const origin = await originOf(letter);
	// Taken back or asked for anew meanwhile.
	if (wanted[id] !== turn) return;
	if (!draws3d()) return quietly(line.call('opened', id, '@view.no3d'));
	const frame = h('iframe', { title: t('expert.frame'), src: `${origin}/bb/index.html?s=${encodeURIComponent(id)}&l=${language()}`, allow: 'clipboard-read; clipboard-write; fullscreen' });
	open.set(id, { frame, origin, key });
	layer.append(frame);
	place();
}
/** A Blockbench that builds a model for its video, where no other browser can do it unseen. */
export async function film({ key, width, height }) {
	const turn = (wanted[key] = {});
	const origin = await originOf('h');
	if (wanted[key] !== turn) return;
	const frame = h('iframe', { title: t('film.name'), src: `${origin}/bb/index.html?film=${key}&l=${language()}` });
	open.set(key, { frame, origin, key: null, style: { width: `${width}px`, height: `${height}px` } });
	layer.append(frame);
	place();
}
export function unhost({ id }) {
	delete wanted[id];
	open.get(id)?.frame.remove();
	open.delete(id);
}
export function none() {
	for (const id of new Set([...open.keys(), ...Object.keys(wanted)])) unhost({ id });
}
addEventListener('message', ({ source, data }) => {
	const [id, bench] = [...open].find(([, { frame }]) => frame.contentWindow === source) ?? [];
	if (!bench || !data?.desk) return;
	if (data.desk === 'hello') {
		// Once per key: a page that loads a second time is a stranger.
		if (bench.key) source.postMessage({ key: bench.key }, bench.origin);
		bench.key = null;
	} else if (data.desk === 'gone') unhost({ id });
	else if (data.desk === 'failed') {
		quietly(line.call('opened', id, data.problem || '@view.failedPlain'));
		unhost({ id });
	}
});

/** Lays the Blockbench of a model over an element of the page, or none. Moving it there would start it anew. */
export function bring(id, node) {
	front = id && { id, node };
	place();
}
export const here = (id) => open.has(id);
function place() {
	for (const [id, { frame, style }] of open) {
		const forward = front?.id === id && front.node.isConnected;
		frame.classList.toggle('front', forward);
		if (!forward) {
			frame.removeAttribute('style');
			Object.assign(frame.style, style);
			continue;
		}
		const box = front.node.getBoundingClientRect();
		// Blockbench's own type is large. In a narrow place it is drawn on a larger sheet and shown smaller.
		const shrink = box.width < 900 ? 0.8 : 1;
		Object.assign(frame.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width / shrink}px`, height: `${box.height / shrink}px`, scale: String(shrink) });
	}
}
for (const event of ['resize', 'scroll']) addEventListener(event, place, { passive: true });
export const follow = place;
