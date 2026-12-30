// One model among all: a tile with a picture that sways, and one line that says where it stands.
import { h, show } from './dom.js';
import { filming } from './film.js';
import { t } from './lang.js';
import { open, photo, sprite } from './model.js';

export const STEPS = ['look', 'shape', 'texture', 'animation', 'check'];
const still = matchMedia('(prefers-reduced-motion: reduce)');

/** The version a person means: the one they picked, else the last with a name, else whatever there is. */
export function current(job) {
	const { shown, versions, newest, state } = job;
	if (shown) return versions.find((version) => version.n === shown) ?? newest;
	return state === 'done' ? versions.at(-1) ?? newest : newest;
}
export const clayOf = (version) => version?.stage === 'shape';
export const isDone = (job) => job.state === 'done' || job.state === 'fixing';

/** In a few words, where it stands. */
export function words(job, state) {
	const waits = state.trouble && ['waiting', 'making', 'fixing'].includes(job.state);
	if (waits) return t(`waits.${state.trouble.kind}`);
	if (job.live.ai === 'on') return t('state.terminal');
	if (['waiting', 'making', 'fixing'].includes(job.state) && !state.window) return t('waits.window');
	if (job.state === 'waiting') {
		const first = state.jobs.find((other) => other.state === 'making');
		return first ? t('state.waiting', { name: first.name }) : t('state.soon');
	}
	if (job.state === 'making') return t(job.live.checking && job.step < 4 ? 'state.comparing' : job.still && job.step === 3 ? 'making.hold' : `making.${STEPS[job.step]}`);
	if (job.film && job.state === 'done') return filming(job.film);
	return t(`state.${job.state}`);
}
export const spins = (job, state) => ['making', 'fixing'].includes(job.state) && !state.trouble && state.window;

/** A canvas that shows a model from slightly changing sides. Made once per version and size. */
const sheets = new Map();
export function swaying(version, height, options) {
	const clay = clayOf(version);
	const key = `${version.url} ${height} ${clay} ${options?.sway ?? 0}`;
	if (!sheets.has(key)) {
		sheets.set(key, open(version.url).then((model) => sprite(model, { clay, height, yaw: 0, pitch: 8, ...options })));
		sheets.get(key).catch(() => sheets.delete(key));
		if (sheets.size > 90) sheets.delete(sheets.keys().next().value);
	}
	return sheets.get(key);
}
export function draw(canvas, sheet, n) {
	if (canvas.width !== sheet.w || canvas.height !== sheet.h) Object.assign(canvas, { width: sheet.w, height: sheet.h });
	const pen = canvas.getContext('2d');
	pen.clearRect(0, 0, sheet.w, sheet.h);
	pen.drawImage(sheet.canvas, n * sheet.w, 0, sheet.w, sheet.h, 0, 0, sheet.w, sheet.h);
}

const moving = new Set();
let beat = 0;
setInterval(() => {
	beat++;
	if (still.matches || document.hidden) return;
	for (const card of moving) card.step(beat);
}, 100);

const photos = new Map();
/** The user's picture. Of a 3D file, a picture we take of it. */
export function pictureOf(ref) {
	if (ref.kind === 'picture') return Promise.resolve(ref.url);
	if (!photos.has(ref.url)) photos.set(ref.url, photo(ref.url, 400));
	return photos.get(ref.url);
}
export function picture(ref) {
	const image = h('img', { alt: t('job.yourPicture'), draggable: false });
	pictureOf(ref).then((url) => (image.src = url), () => image.remove());
	return image;
}

export class Card {
	constructor(id, onopen) {
		this.canvas = h('canvas');
		this.empty = h('span.dim-text');
		this.taped = h('span.taped');
		this.foot = h('span.foot');
		this.node = h('button.card', { onclick: () => onopen(id) }, this.taped, h('span.stage', this.canvas, this.empty), this.foot);
		this.shift = Math.random() * 24;
	}
	update(job, state) {
		const version = current(job);
		const [first] = job.refs;
		show(this.taped, [first?.url], () => (first ? h('span.photo', picture(first)) : null));
		show(this.empty, [!!version, job.state], () => (version ? null : t(job.state === 'waiting' ? 'job.notYet' : 'job.nothingYet')));
		this.canvas.hidden = !version;
		if (version && version.url !== this.url) {
			this.url = version.url;
			swaying(version, 420, { sway: 26, yaw: 0 }).then((sheet) => {
				if (this.url !== version.url) return;
				this.sheet = sheet;
				this.step(beat);
				moving.add(this);
			}, () => {});
		}
		this.node.classList.toggle('dim', job.state === 'waiting');
		const spin = spins(job, state) || !!job.film;
		show(this.foot, [job.name, String(words(job, state)), spin, job.step, job.state, !!job.compare], () => [
			h('span.name', job.name),
			h('span.state', spin ? h('span.spin') : job.state === 'done' ? h('span.tick', '✓') : null, ' ', words(job, state)),
			job.state === 'making' ? h('span.steps', { 'aria-label': t('card.step', { n: job.step + 1 }) }, STEPS.map((_, i) => h('i', { class: i < job.step ? 'done' : i === job.step ? 'now' : '' }))) : null,
		]);
	}
	step(at) {
		if (this.sheet && this.node.isConnected) draw(this.canvas, this.sheet, Math.floor(at / 2 + this.shift) % this.sheet.n);
	}
	dispose() {
		moving.delete(this);
		this.node.remove();
	}
}
