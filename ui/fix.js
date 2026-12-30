// Changing a finished model without writing: a part, and buttons for what people say about parts.
import { h, narrow, show } from './dom.js';
import { t } from './lang.js';

/** Always in the same order, so that a finger finds them again. The words on the right are for the AI. */
export const SIZES = { thicker: 'thicker', thinner: 'thinner', longer: 'longer', shorter: 'shorter' };
const LOOKS = {
	smoother: 'make its outline and surface smoother: long turned cubes instead of steps, no crumbs',
	detail: 'give it more detail, in shape and in texture, as rich as the picture',
	unlike: 'it does not look like the picture yet: lay it beside the picture and make it agree, in outline, proportion and colour',
};
const COLOURS = { red: '#b3262b', orange: '#e0762c', gold: '#d8ab45', bone: '#d9cba6', green: '#3f8f63', blue: '#3f6fc4', violet: '#7d55c7', grey: '#7d8590', black: '#1d1f24' };
const OPPOSITE = { thicker: 'thinner', thinner: 'thicker', longer: 'shorter', shorter: 'longer' };
const MUCH = { little: 'a little', clearly: 'clearly', lot: 'a lot' };

/** What was picked stays while somebody looks at another model. */
const picked = new Map();
export const fixesOf = (id) => picked.get(id) ?? picked.set(id, new Fixes()).get(id);

/** What the user has picked and not yet sent, for one model. */
export class Fixes {
	list = [];
	#of = (part, what) => this.list.find((fix) => fix.part.key === part.key && fix.what === what);
	#drop = (part, what) => (this.list = this.list.filter((fix) => fix.part.key !== part.key || !what.includes(fix.what)));
	has = (part, what, how) => {
		const fix = this.#of(part, what);
		return !!fix && (how === undefined || fix.how === how);
	};
	size = (part) => this.list.find((fix) => fix.part.key === part.key && fix.what in SIZES);
	toggle(part, what) {
		const had = this.has(part, what);
		this.#drop(part, what === 'remove' ? [...Object.keys(SIZES), ...Object.keys(LOOKS), 'colour', what] : [what, OPPOSITE[what], 'remove']);
		if (!had) this.list.push({ part, what, how: 'clearly' });
	}
	colour(part, how) {
		const had = this.has(part, 'colour', how);
		this.#drop(part, ['colour', 'remove']);
		if (!had) this.list.push({ part, what: 'colour', how });
	}
	own(part, words) {
		this.list.push({ part, what: 'own', how: words });
	}
	take(fix) {
		this.list = this.list.filter((other) => other !== fix);
	}
	/** For the program: what the AI reads, and what the version is called afterwards. */
	changes() {
		return this.list.map((fix) => ({ part: fix.part.name, bones: fix.part.bones, label: say(fix), wish: wish(fix) }));
	}
}
const wish = ({ part, what, how }) => {
	const name = `${part.name}${part.bones.length ? ` (bones: ${part.bones.join(', ')})` : ''}`;
	if (what === 'own') return `${name}: the user writes "${how}"`;
	if (what === 'colour') return `${name}: change its main colour to ${how} (about ${COLOURS[how]}), with darker and lighter tones of it; keep the drawing`;
	if (what === 'remove') return `${name}: remove it, and close what it leaves open`;
	return `${name}: ${what in SIZES ? `make it ${MUCH[how]} ${SIZES[what]}` : LOOKS[what]}`;
};
export function say({ part, what, how }) {
	const about = what === 'own' ? how : what === 'colour' ? t('fix.inColour', { colour: String(t(`colour.${how}`)).toLocaleLowerCase() }) : what in SIZES && how !== 'clearly' ? t(`fix.${how}With`, { what: t(`fix.${what}Low`) }) : t(`fix.${what}Low`);
	return `${part.name}: ${about}`;
}

/** The buttons beside the part that was clicked. `at`: where, in client coordinates. */
export class Popover {
	constructor(stage, { part, at, fixes, onchange, onsend, onclose }) {
		Object.assign(this, { stage, part, fixes, onchange });
		// What stands in the field counts, with Enter or without.
		const own = () => {
			const words = this.own.value.trim();
			if (words) fixes.own(part, words);
			this.own.value = '';
		};
		this.onsend = () => (own(), onsend());
		this.own = h('input', { placeholder: t('fix.own'), 'aria-label': t('fix.ownName'), enterKeyHint: 'done', onkeydown: (e) => {
			if (e.key !== 'Enter' || !this.own.value.trim()) return;
			own();
			this.#picked();
		}, oninput: () => this.render() });
		this.top = h('.pop-part');
		this.end = h('.pop-part');
		this.node = h('.pop', { role: 'dialog', 'aria-label': part.name }, h('h3', part.name, h('button.bare.x', { 'aria-label': t('sheet.close'), onclick: onclose }, '×')), this.top, this.own, this.end);
		stage.append(this.node);
		this.render();
		this.#put(at);
	}
	#picked() {
		this.render();
		this.onchange();
	}
	render() {
		const { fixes, part } = this;
		const chip = (what, more = '') => h(`button${more}`, { 'aria-pressed': String(fixes.has(part, what)), onclick: () => (fixes.toggle(part, what), this.#picked()) }, t(`fix.${what}`));
		const size = fixes.size(part);
		show(this.top, [fixes.list.filter((fix) => fix.part.key === part.key).map(({ what, how }) => [what, how])], () => [
			h('.chips', Object.keys(SIZES).map((what) => chip(what))),
			size ? h('.much', t('fix.howMuch'), h('.seg', Object.keys(MUCH).map((how) => h('button', { 'aria-pressed': String(size.how === how), onclick: () => ((size.how = how), this.#picked()) }, t(`fix.${how}`))))) : null,
			h('.chips', Object.keys(LOOKS).map((what) => chip(what))),
			h('.much', t('fix.colour'), h('.chips.colours', Object.entries(COLOURS).map(([name, hex]) => h('button', { 'aria-label': t(`colour.${name}`), title: t(`colour.${name}`), 'aria-pressed': String(fixes.has(part, 'colour', name)), onclick: () => (fixes.colour(part, name), this.#picked()), style: { background: hex } })))),
			h('.chips', chip('remove', '.risky')),
		]);
		const others = fixes.list.filter((fix) => fix.part.key !== part.key).map(say);
		const n = fixes.list.length + (this.own.value.trim() ? 1 : 0);
		show(this.end, [n, others], () => [
			others.length ? h('p.dim-text', t('fix.also', { list: others.join(', ') })) : null,
			n ? [h('button.main', { onclick: this.onsend }, t('fix.make', { n })), h('p.dim-text.small', t(narrow() ? 'fix.nextTap' : 'fix.nextClick'))] : null,
		]);
		this.inside();
	}
	#put({ x, y }) {
		if (narrow()) return;
		const box = this.stage.getBoundingClientRect();
		// At the edge, on the side of the click: the model stands in the middle and stays in sight.
		this.node.style.left = `${x - box.left > box.width / 2 ? Math.min(box.width - 358, box.width / 2 + 300) : Math.max(10, box.width / 2 - 648)}px`;
		this.node.style.top = `${y - box.top - 200}px`;
		this.inside();
	}
	inside() {
		if (narrow()) return;
		this.node.style.top = `${Math.max(10, Math.min(parseFloat(this.node.style.top) || 10, this.stage.clientHeight - this.node.offsetHeight - 10))}px`;
	}
	focus() {
		this.node.querySelector('.chips button').focus();
	}
	dispose() {
		this.node.remove();
	}
}
