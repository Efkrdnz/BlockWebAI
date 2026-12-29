// What one session shows of its model: Blockbench itself, when it runs in this window, or a live picture of it.
import { ask, h, narrow, quietly, show } from './dom.js';
import { line } from './net.js';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

let home;
/** A name of its own for each Blockbench gives it a process of its own. Only this computer's browsers know these names. */
function originOf(slot) {
	home ??= (async () => {
		if (!['127.0.0.1', 'localhost'].includes(location.hostname)) return false;
		return fetch(`http://a.localhost:${location.port}/ping`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
	})();
	return home.then((own) => (own ? `http://${slot.toLowerCase()}.localhost:${location.port}` : location.origin));
}

export class View {
	/** @param {string} slot @param {() => void} changed */
	constructor(slot, changed) {
		this.slot = slot;
		this.changed = changed;
		this.yaw = 35;
		this.pitch = 20;
		this.word = h('p.word');
		this.picture = h('img.mirror', { alt: `Oturum ${slot}, canlı görüntü`, draggable: false });
		this.corner = h('.corner');
		this.node = h('.hole', this.picture, this.word, this.corner);
		addEventListener('message', (e) => this.#heard(e));
		document.addEventListener('visibilitychange', () => this.look());
		new ResizeObserver(() => {
			this.look();
			// Blockbench's own type is large. In a narrow place it is drawn on a larger sheet and shown smaller.
			this.node.style.setProperty('--shrink', this.node.clientWidth < 760 ? 0.85 : 1);
		}).observe(this.node);
		this.#turnable();
	}
	/** Runs Blockbench here. If it runs elsewhere, it closes there and the model moves over. */
	async claim() {
		if (this.claiming) return;
		this.claiming = true;
		this.problem = null;
		this.missed = false;
		try {
			const [{ key }, origin] = await Promise.all([ask('host', this.slot), originOf(this.slot)]);
			this.#drop();
			this.key = key;
			this.origin = origin;
			this.frame = h('iframe', { title: `Blockbench, oturum ${this.slot}`, src: `${origin}/bb/index.html?s=${this.slot}`, allow: 'clipboard-read; clipboard-write; fullscreen' });
			this.node.prepend(this.frame);
			// The program closes it on its own when somebody else takes over. That one gets it back afterwards.
			this.lent = false;
		} finally {
			this.claiming = false;
			this.changed();
		}
	}
	giveBack() {
		quietly(ask('unhost', this.slot));
		this.#drop();
		this.changed();
	}
	#drop() {
		this.frame?.remove();
		this.frame = null;
		this.framed = false;
	}
	dispose() {
		this.#drop();
		this.gone = true;
	}
	get mine() {
		return !!this.frame && line.pages.has(this.session?.live.host?.page);
	}

	async #heard({ source, data }) {
		if (!this.frame || source !== this.frame.contentWindow || !data?.desk) return;
		if (data.desk === 'hello') {
			// Once per key: a page that loads a second time gets a new one.
			const key = this.key ?? (await ask('host', this.slot)).key;
			this.key = null;
			source.postMessage({ key }, this.origin);
		} else if (data.desk === 'gone') {
			this.#drop();
			this.lent = true;
		} else if (data.desk === 'failed') {
			this.#drop();
			this.problem = data.problem || 'Blockbench açılamadı.';
		}
		this.changed();
	}

	render(session, { local, visible }) {
		this.session = session;
		this.visible = visible;
		const { live, history } = session;
		const { host, blockbench, facts } = live;
		// Taken over by another device and free again: back to the computer it came from.
		clearTimeout(this.back);
		if (this.lent && !host && local && !narrow()) this.back = setTimeout(() => !this.gone && !this.session.live.host && quietly(this.claim()), 1200);

		const here = !!this.frame;
		const ready = blockbench === 'ready';
		this.node.classList.toggle('here', here);
		if (here && ready && !this.framed) {
			this.framed = true;
			setTimeout(() => quietly(line.call('frame', this.slot)), 500);
		}
		const old = [...history].reverse().find((entry) => entry.picture);
		const mirrored = !here && ready && facts?.cubes > 0;
		this.mirrored = mirrored;
		this.node.classList.toggle('turnable', mirrored);
		const problem = this.problem ?? (blockbench === 'failed' ? live.problem : null);
		if (!here && !mirrored) {
			this.drawn = null;
			const url = old ? `/desk/oturum-${this.slot}/gecmis/${old.picture}` : '';
			if (this.picture.getAttribute('src') !== url) url ? (this.picture.src = url) : this.picture.removeAttribute('src');
		}
		this.picture.hidden = here || !this.picture.getAttribute('src');
		show(this.word, [here, ready, problem, mirrored, !!old, !!host, blockbench], () => {
			if (here) return ready ? null : 'Blockbench açılıyor…';
			if (problem) return [`Blockbench açılamadı. ${problem}`];
			if (mirrored) return null;
			if (host) return ready ? 'Henüz model yok.' : 'Blockbench açılıyor…';
			return old ? null : 'Blockbench hiçbir yerde açık değil.';
		});
		this.word.hidden = !this.word.childNodes.length;
		show(this.corner, [here, local, problem, host?.name, line.pages.has(host?.page), ready], () => {
			if (here) return local ? null : h('button.small', { onclick: () => this.giveBack() }, "Blockbench'i bırak");
			const elsewhere = host && !line.pages.has(host.page) ? host.name : null;
			return [
				elsewhere ? h('span', `${elsewhere} üzerinde açık`) : null,
				h('button.small', { onclick: () => quietly(this.claim()) }, problem ? 'Yeniden dene' : "Blockbench'i burada aç"),
			];
		});
		this.look();
	}

	// ---- the picture

	/** Asks for a new picture if this one is out of date. Never two at a time. */
	look() {
		if (!this.mirrored || !this.visible || document.hidden || !this.node.clientWidth) return;
		const edge = Math.min(this.node.clientWidth, this.node.clientHeight) * Math.min(devicePixelRatio, 3);
		const size = this.turning ? 420 : Math.min(900, Math.max(240, Math.round(edge / 60) * 60));
		const { live, stage } = this.session;
		const wanted = JSON.stringify([live.facts.uuid, live.facts.rev, stage, Math.round(this.yaw), Math.round(this.pitch), size]);
		if (wanted === this.drawn || this.asking) return;
		this.asking = true;
		// webp keeps the background see-through and is small. A browser without it sends png.
		line.call('render', this.slot, { yaws: [Math.round(this.yaw)], pitch: Math.round(this.pitch), size, type: 'image/webp' }).then(([url] = []) => {
			this.drawn = wanted;
			if (url && this.mirrored) {
				this.picture.src = url;
				this.picture.hidden = false;
			}
		}, () => new Promise((resolve) => setTimeout(resolve, 1500))).finally(() => {
			this.asking = false;
			setTimeout(() => this.look(), this.turning ? 0 : 250);
		});
	}
	#turnable() {
		let from;
		this.node.addEventListener('pointerdown', (e) => {
			if (!this.mirrored || e.button || e.target.closest('button')) return;
			from = { x: e.clientX, y: e.clientY, yaw: this.yaw, pitch: this.pitch };
			this.node.setPointerCapture(e.pointerId);
		});
		this.node.addEventListener('pointermove', (e) => {
			if (!from) return;
			this.turning = true;
			this.yaw = (((from.yaw + (e.clientX - from.x) * 0.6) % 360) + 360) % 360;
			this.pitch = clamp(from.pitch + (e.clientY - from.y) * 0.4, -10, 80);
			this.look();
		});
		for (const event of ['pointerup', 'pointercancel']) this.node.addEventListener(event, () => {
			from = null;
			this.turning = false;
			this.look();
		});
	}
}
