// What one session shows of its model: Blockbench itself, when it runs in this window, or a live picture of it.
import { ask, h, narrow, quietly, show } from './dom.js';
import { Film, player } from './film.js';
import { language, said, t } from './lang.js';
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
		this.picture = h('img.mirror', { alt: t('view.live', { slot }), draggable: false });
		this.corner = h('.corner');
		this.motion = h('.motion');
		this.film = new Film(slot, (url) => {
			if (!this.mirrored) return;
			this.picture.src = url;
			this.picture.hidden = false;
		});
		this.guide = h('.guide');
		this.node = h('.hole', this.picture, this.word, this.guide, this.motion, this.corner);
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
			this.spoken = language();
			this.frame = h('iframe', { title: t('view.frame', { slot: this.slot }), src: `${origin}/bb/index.html?s=${this.slot}&l=${language()}`, allow: 'clipboard-read; clipboard-write; fullscreen' });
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
	/** Moves the model: in Blockbench itself when it runs here, else as pictures. null stops it. */
	async play(uuid) {
		if (uuid) this.clip = uuid;
		if (this.frame) return line.call('play', this.slot, uuid);
		this.film.stop();
		this.filming = uuid;
		this.drawn = null;
		this.waits = uuid !== null;
		this.changed();
		if (uuid === null) return;
		try {
			if (await this.film.start({ uuid: uuid || null, yaw: Math.round(this.yaw), pitch: Math.round(this.pitch), size: this.#edge(600) })) this.waits = false;
			else if (this.film.turn) this.filming = null;
		} catch (error) {
			this.film.stop();
			this.filming = null;
			throw error;
		} finally {
			if (this.filming === null) this.waits = false;
			this.changed();
		}
	}
	/** The user is to judge how it moves, so it moves. Once, and where they asked for no movement not at all. */
	#present() {
		const { waiting, live: { facts, blockbench } } = this.session;
		if (waiting?.stage !== 'animation' || waiting.at === this.presented || !this.visible || blockbench !== 'ready' || !(facts?.clips?.length || facts?.flicker) || !(this.mirrored || this.mine)) return;
		this.presented = waiting.at;
		if (!matchMedia('(prefers-reduced-motion: reduce)').matches) quietly(this.play(facts.clips[0]?.uuid ?? ''));
	}
	dispose() {
		this.film.stop();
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
			this.problem = data.problem || '@view.failedPlain';
		}
		this.changed();
	}

	render(session, { local, visible, desk, needs }) {
		this.session = session;
		this.visible = visible;
		const { live, history, stage } = session;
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
			const url = old ? `/desk/session-${this.slot}/history/${old.picture}` : '';
			if (this.picture.getAttribute('src') !== url) url ? (this.picture.src = url) : this.picture.removeAttribute('src');
		}
		this.picture.hidden = here || !this.picture.getAttribute('src');
		show(this.word, [here, ready, problem, mirrored, !!old, !!host, blockbench], () => {
			if (here) return ready ? null : t('view.opening');
			if (problem) return [t('view.failed', { problem: said(problem) })];
			if (mirrored) return null;
			if (host) return ready ? t('view.noModel') : t('view.opening');
			return old ? null : t('view.nowhere');
		});
		this.word.hidden = !this.word.childNodes.length;
		// Blockbench's own start page asks for a kind of model. Whoever lets an AI build has no answer to that.
		const empty = here && ready && !(facts?.cubes > 0) && !history.length && !this.byHand;
		show(this.guide, [empty, live.ai, live.connected, needs, desk.refs.length > 0, !!desk.brief.trim(), desk.sessions[0].slot], () => (!empty ? null : live.ai === 'off' && desk.sessions[0].slot !== this.slot
			? h('.guide-card', h('strong', t('guide.second')), h('p', t('guide.secondAbout', { slot: this.slot })))
			: live.ai !== 'off'
			? h('.guide-card', h('strong', t(needs ? 'guide.asks' : live.connected ? 'guide.working' : 'guide.starting')), h('p', t(needs ? 'guide.asksAbout' : 'guide.workingAbout')))
			: h('.guide-card', h('strong', t('guide.title')), h('ol',
				h('li', { class: desk.refs.length ? 'done' : '' }, t('guide.picture')),
				h('li', { class: desk.brief.trim() ? 'done' : '' }, t('guide.task')),
				h('li', t('guide.start'))),
			h('button.quiet', { onclick: () => ((this.byHand = true), this.changed()) }, t('guide.byHand')))));
		// Blockbench only learns its language when it opens. Not while an AI is at work in it.
		if (here && ready && this.spoken !== language() && live.ai === 'off') quietly(this.claim());
		// A film shows the model as it was. When that changes, the pictures start anew.
		const version = JSON.stringify([facts?.uuid, facts?.rev, stage]);
		if (this.filming != null && (!mirrored || !visible || version !== this.filmed)) {
			const again = mirrored && visible ? this.filming : null;
			this.film.stop();
			this.filming = null;
			this.waits = false;
			this.drawn = null;
			if (again !== null) setTimeout(() => this.mirrored && quietly(this.play(again)), 1500);
		}
		this.filmed = version;
		const playing = here ? live.playing : this.filming;
		show(this.motion, [here || mirrored, ready, facts?.clips, facts?.flicker, playing, this.waits, this.clip], () => (ready && facts && (here || mirrored)
			? player(facts, { playing: playing === true ? '' : playing, chosen: this.clip, busy: this.waits }, (uuid) => quietly(this.play(uuid)))
			: null));
		this.#present();
		show(this.corner, [here, local, problem, host?.name, line.pages.has(host?.page), ready], () => {
			if (here) return local ? null : h('button.small', { onclick: () => this.giveBack() }, t('view.release'));
			const elsewhere = host && !line.pages.has(host.page) ? host.name : null;
			return [
				elsewhere ? h('span', t('view.elsewhere', { device: said(elsewhere) })) : null,
				h('button.small', { onclick: () => quietly(this.claim()) }, problem ? t('view.retry') : t('view.openHere')),
			];
		});
		this.look();
	}

	// ---- the picture

	get #films() {
		return this.filming != null && !this.waits;
	}
	#edge(most) {
		const edge = Math.min(this.node.clientWidth, this.node.clientHeight) * Math.min(devicePixelRatio, 3);
		return Math.min(most, Math.max(240, Math.round(edge / 60) * 60));
	}
	/** Asks for a new picture if this one is out of date. Never two at a time. */
	look() {
		if (!this.mirrored || !this.visible || document.hidden || !this.node.clientWidth || this.#films) return;
		const size = this.turning ? 420 : this.#edge(900);
		const { live, stage } = this.session;
		const wanted = JSON.stringify([live.facts.uuid, live.facts.rev, stage, Math.round(this.yaw), Math.round(this.pitch), size]);
		if (wanted === this.drawn || this.asking) return;
		this.asking = true;
		// webp keeps the background see-through and is small. A browser without it sends png.
		line.call('render', this.slot, { yaws: [Math.round(this.yaw)], pitch: Math.round(this.pitch), size, type: 'image/webp' }).then(([url] = []) => {
			this.drawn = wanted;
			if (url && this.mirrored && !this.#films) {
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
			if (!this.mirrored || e.button || e.target.closest('button, select')) return;
			from = { x: e.clientX, y: e.clientY, yaw: this.yaw, pitch: this.pitch };
			this.node.setPointerCapture(e.pointerId);
		});
		this.node.addEventListener('pointermove', (e) => {
			if (!from) return;
			this.turning = true;
			// Goes on from the new side once it is let go.
			if (this.filming != null) (this.resume = this.filming), quietly(this.play(null));
			this.yaw = (((from.yaw + (e.clientX - from.x) * 0.6) % 360) + 360) % 360;
			this.pitch = clamp(from.pitch + (e.clientY - from.y) * 0.4, -10, 80);
			this.look();
		});
		for (const event of ['pointerup', 'pointercancel']) this.node.addEventListener(event, () => {
			from = null;
			this.turning = false;
			if (this.resume != null) quietly(this.play(this.resume));
			this.resume = null;
			this.look();
		});
	}
}
