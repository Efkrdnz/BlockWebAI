// Results side by side, turned together.
import { ask, h, narrow, quietly } from './dom.js';
import { Film, player } from './film.js';
import { t } from './lang.js';
import { line } from './net.js';
import { STAGES } from './place.js';

const STEPS = 24;

export class Compare {
	constructor(workshop) {
		this.workshop = workshop;
		this.at = 2;
		this.pictures = {};
		this.row = h('.compare-row');
		this.slider = h('input', { type: 'range', min: 0, max: STEPS - 1, value: this.at, 'aria-label': t('compare.turnAll'), oninput: () => this.turn(Number(this.slider.value)) });
		this.node = h('section.compare', this.row, h('.turner', (this.motion = h('.motion')), h('span', t('compare.turn')), this.slider));
		this.films = {};
		this.row.addEventListener('pointerdown', (e) => {
			if (e.target.closest('button, a')) return;
			this.drag = { x: e.clientX, at: this.at };
			this.row.setPointerCapture(e.pointerId);
		});
		this.row.addEventListener('pointermove', (e) => this.drag && this.turn(this.drag.at - Math.round((e.clientX - this.drag.x) / 22)));
		for (const event of ['pointerup', 'pointercancel']) this.row.addEventListener(event, () => (this.drag = null));
	}
	turn(at) {
		if (this.playing != null) this.play(null);
		this.at = ((at % STEPS) + STEPS) % STEPS;
		this.slider.value = this.at;
		for (const [slot, image] of Object.entries(this.images ?? {})) if (this.pictures[slot]?.[this.at]) image.src = this.pictures[slot][this.at];
	}
	/** All models move at once, each with its own clip: the one of this name, else its first. */
	play(name) {
		for (const film of Object.values(this.films)) film.stop();
		this.playing = name;
		if (name !== null) this.name = name || this.name;
		if (name === null) this.turn(this.at);
		else {
			const waits = this.live.filter(({ live: { facts } }) => facts.clips?.length || facts.flicker).map(({ slot, live: { facts } }) => {
				this.films[slot] ??= new Film(slot, (url) => (this.images[slot].src = url));
				const clip = facts.clips.find((clip) => clip.name === name) ?? facts.clips[0];
				return this.films[slot].start({ uuid: clip?.uuid ?? null, yaw: (this.at * 360) / STEPS, pitch: 18, size: narrow() ? 420 : 600 });
			});
			this.busy = Promise.all(waits);
			quietly(this.busy.finally(() => ((this.busy = null), this.#buttons())));
		}
		this.#buttons();
	}
	#buttons() {
		const names = [...new Set((this.live ?? []).flatMap(({ live: { facts } }) => (facts.clips ?? []).map(({ name }) => name)))];
		const parts = player({ clips: names.map((name) => ({ uuid: name, name })), flicker: this.live?.some(({ live }) => live.facts.flicker) }, { playing: this.playing ?? null, chosen: this.name, busy: this.busy }, (name) => this.play(name));
		this.motion.replaceChildren(...(parts ?? []).filter(Boolean));
	}
	close() {
		for (const film of Object.values(this.films)) film.stop();
		this.playing = null;
		this.wanted = null;
	}
	async open(desk) {
		const turn = (this.wanted = {});
		this.images = {};
		this.pictures = {};
		for (const film of Object.values(this.films)) film.stop();
		this.playing = null;
		const live = (this.live = desk.sessions.filter(({ live }) => live.blockbench === 'ready' && live.facts?.cubes));
		this.#buttons();
		this.row.replaceChildren(...desk.sessions.map((session) => {
			const { slot, live: { facts, blockbench }, history } = session;
			const last = history.at(-1);
			const seen = history.findLast((entry) => entry.picture);
			const done = Object.keys(STAGES).filter((stage) => session.approved[stage]).map((stage) => STAGES[stage]);
			const empty = !facts?.cubes && !last;
			const still = !empty && !(blockbench === 'ready' && facts?.cubes);
			this.images[slot] = h('img', { alt: `Oturum ${slot}`, draggable: false, ...(seen && { src: `/desk/session-${slot}/history/${seen.picture}` }) });
			return h('figure', { class: `slot-${slot} ${desk.chosen === slot ? 'chosen' : ''}` },
				empty ? h('p.hint', t('compare.empty')) : h('.shot', this.images[slot], still ? h('span.still', t('compare.still')) : null),
				h('figcaption', h('span.letter', slot), h('.facts', h('strong', empty ? t('compare.nothing') : t('past.cubes', { n: last?.cubes ?? facts.cubes })), h('span', done.length ? t('compare.approved', { stages: { toString: () => done.join(', ') } }) : t('compare.notApproved'))),
					empty ? null : h('a.button', { href: `/api/model/${slot}`, download: '' }, t('compare.download')),
					empty ? null : h('button', { class: desk.chosen === slot ? 'on' : 'primary', onclick: () => quietly(ask('updateDesk', { chosen: desk.chosen === slot ? '' : slot }).then(() => this.workshop.mode === 'compare' && this.open(this.workshop.state.desk))) }, desk.chosen === slot ? t('compare.picked') : t('compare.pick'))));
		}));
		const yaws = Array.from({ length: STEPS }, (_, i) => (i * 360) / STEPS);
		const size = narrow() ? 480 : 720;
		const render = (slot, some) => line.call('render', slot, { yaws: some, pitch: 18, size, type: 'image/webp' });
		await Promise.all(live.map(async ({ slot }) => {
			const [first] = await render(slot, [yaws[this.at]]);
			if (this.wanted !== turn || !first) return;
			this.images[slot].src = first;
			const pictures = (this.pictures[slot] = []);
			for (let i = 0; i < STEPS && this.wanted === turn; i += 6) {
				pictures.push(...(await render(slot, yaws.slice(i, i + 6))));
				if (this.wanted === turn && this.playing == null) this.turn(this.at);
			}
		}));
	}
}
