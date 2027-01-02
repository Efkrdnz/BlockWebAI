// A newer version of BlockWebAI: a button at the top, what happens after it is pressed, and the way back to this page.
import { ask, h, quietly, show, toast } from './dom.js';
import { t } from './lang.js';
import { line } from './net.js';

const PAGE = 'https://github.com/Efkrdnz/BlockWebAI/releases/latest';
const get = () => quietly(ask('getUpdate'));

/** Beside the settings. Empty as long as there is nothing newer. */
export function button(node, { update }) {
	// What went wrong has a strip and a button of its own.
	const shown = line.device.local && !update?.problem ? update : null;
	show(node, [shown], () => {
		if (!shown) return null;
		const { step, version, percent, news } = shown;
		if (step === 'there') return h('button.update', { onclick: get, title: news || null }, t('update.get', { version }));
		const text = { loading: () => t('update.loading', { percent }), waiting: () => t('update.waiting'), opening: () => t('update.opening', { version }) }[step]();
		return [h('span.state', { role: 'status' }, h('span.spin'), text), step === 'opening' ? null : h('button.bare', { onclick: () => quietly(ask('noUpdate')) }, t('update.stop'))];
	});
}
/** @returns the strip that says what went wrong, or null */
export function failed({ update }) {
	if (!line.device.local || !update?.problem) return null;
	return h('.need', { role: 'alert' }, h('p', h('strong', t('update.failed', { version: update.version })), update.problem), h('.row', h('button', { onclick: get }, t('update.again')), h('a.button', { href: PAGE, target: '_blank', rel: 'noreferrer' }, t('update.page'))));
}

let version;
/** The program behind this page has become another one. @returns true when the page is on its way out */
export function changed(state) {
	version ??= state.version;
	if (version === state.version) return false;
	sessionStorage.setItem('updated', '1');
	location.reload();
	return true;
}
/** On the page that comes after it. */
export function greet(state) {
	if (!sessionStorage.getItem('updated')) return;
	sessionStorage.removeItem('updated');
	toast(t('update.done', { version: state.version }));
}
export async function look() {
	const found = await ask('lookForUpdate');
	if (!found) toast(t('settings.newest'));
	return found;
}
