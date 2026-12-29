// Results side by side, turned together.
import { ask, h, narrow, quietly } from './dom.js';
import { line } from './net.js';
import { STAGES } from './place.js';

const STEPS = 24;

export class Compare {
	constructor(workshop) {
		this.workshop = workshop;
		this.at = 2;
		this.pictures = {};
		this.row = h('.compare-row');
		this.slider = h('input', { type: 'range', min: 0, max: STEPS - 1, value: this.at, 'aria-label': 'Modelleri çevir', oninput: () => this.turn(Number(this.slider.value)) });
		this.node = h('section.compare', this.row, h('.turner', h('span', 'Çevir'), this.slider));
		this.row.addEventListener('pointerdown', (e) => {
			if (e.target.closest('button, a')) return;
			this.drag = { x: e.clientX, at: this.at };
			this.row.setPointerCapture(e.pointerId);
		});
		this.row.addEventListener('pointermove', (e) => this.drag && this.turn(this.drag.at - Math.round((e.clientX - this.drag.x) / 22)));
		for (const event of ['pointerup', 'pointercancel']) this.row.addEventListener(event, () => (this.drag = null));
	}
	turn(at) {
		this.at = ((at % STEPS) + STEPS) % STEPS;
		this.slider.value = this.at;
		for (const [slot, image] of Object.entries(this.images ?? {})) if (this.pictures[slot]?.[this.at]) image.src = this.pictures[slot][this.at];
	}
	close() {
		this.wanted = null;
	}
	async open(desk) {
		const turn = (this.wanted = {});
		this.images = {};
		this.pictures = {};
		const live = desk.sessions.filter(({ live }) => live.blockbench === 'ready' && live.facts?.cubes);
		this.row.replaceChildren(...desk.sessions.map((session) => {
			const { slot, live: { facts, blockbench }, history } = session;
			const last = history.at(-1);
			const seen = history.findLast((entry) => entry.picture);
			const done = Object.keys(STAGES).filter((stage) => session.approved[stage]).map((stage) => STAGES[stage]);
			const empty = !facts?.cubes && !last;
			const still = !empty && !(blockbench === 'ready' && facts?.cubes);
			this.images[slot] = h('img', { alt: `Oturum ${slot}`, draggable: false, ...(seen && { src: `/desk/oturum-${slot}/gecmis/${seen.picture}` }) });
			return h('figure', { class: `slot-${slot} ${desk.chosen === slot ? 'chosen' : ''}` },
				empty ? h('p.hint', 'Bu oturumda henüz model yok.') : h('.shot', this.images[slot], still ? h('span.still', 'Çevirmek için bu oturumun Blockbench’i açık olmalı.') : null),
				h('figcaption', h('span.letter', slot), h('.facts', h('strong', empty ? 'Boş' : `${last?.cubes ?? facts.cubes} küp`), h('span', done.length ? `Onaylı: ${done.join(', ')}` : 'Henüz onaylanan aşama yok')),
					empty ? null : h('a.button', { href: `/api/model/${slot}`, download: '' }, 'İndir'),
					empty ? null : h('button', { class: desk.chosen === slot ? 'on' : 'primary', onclick: () => quietly(ask('updateDesk', { chosen: desk.chosen === slot ? '' : slot }).then(() => this.workshop.mode === 'compare' && this.open(this.workshop.state.desk))) }, desk.chosen === slot ? 'Seçildi' : 'Bunu seç')));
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
				if (this.wanted === turn) this.turn(this.at);
			}
		}));
	}
}
