// A clip as pictures, for places that have no Blockbench of their own.
import { h } from './dom.js';
import { t } from './lang.js';
import { line } from './net.js';

const FPS = 12;
const PIECE = 8;

export class Film {
	/** @param {string} slot @param {(url: string) => void} show */
	constructor(slot, show) {
		this.slot = slot;
		this.show = show;
	}
	/** Fetches all of it, then repeats it. Resolves when it runs; false if it was stopped before. */
	async start(view) {
		this.stop();
		const turn = (this.turn = {});
		const pictures = [];
		for (let total = 1; pictures.length < total; ) {
			const piece = await line.call('film', this.slot, { ...view, fps: FPS, from: pictures.length, count: PIECE, type: 'image/webp' });
			if (this.turn !== turn) return false;
			if (!piece?.pictures.length) break;
			total = piece.total;
			pictures.push(...piece.pictures);
		}
		// Kept decoded, so that no picture is missing for a moment when its turn comes.
		this.kept = await Promise.all(pictures.map(async (src) => {
			const image = new Image();
			image.src = src;
			await image.decode().catch(() => {});
			return image;
		}));
		if (this.turn !== turn || !pictures.length) return false;
		const since = performance.now();
		let last = -1;
		const next = (now) => {
			if (this.turn !== turn) return;
			const at = Math.floor((Math.max(0, now - since) / 1000) * FPS) % pictures.length;
			if (at !== last) this.show(pictures[(last = at)]);
			requestAnimationFrame(next);
		};
		requestAnimationFrame(next);
		return true;
	}
	stop() {
		this.turn = this.kept = null;
	}
}

/** What can be played: a button, and a choice where there are several clips. */
export function player({ clips = [], flicker }, { playing, chosen, busy }, onpick) {
	if (!clips.length && !flicker) return null;
	const now = clips.find(({ uuid }) => uuid === (playing ?? chosen)) ?? clips[0];
	return [
		h('button.small', { class: playing != null ? 'on' : '', disabled: !!busy, 'aria-pressed': String(playing != null), onclick: () => onpick(playing != null ? null : now?.uuid ?? '') }, busy ? t('motion.preparing') : playing != null ? t('motion.stop') : t('motion.play')),
		clips.length > 1 ? h('select', { 'aria-label': t('motion.clip'), onchange: (e) => onpick(e.target.value) }, clips.map(({ uuid, name }) => h('option', { value: uuid, selected: uuid === now.uuid }, name))) : null,
	];
}
