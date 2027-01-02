import { ask, h, onNarrow, quietly, show, sure, toast } from './dom.js';
import { Card } from './card.js';
import * as frames from './frames.js';
import { JobPage } from './job.js';
import { MotionPage } from './motion.js';
import { choose, language, t } from './lang.js';
import { line, me, post } from './net.js';
import { describe, FILES, settings, start } from './sheets.js';
import { news as terminalNews, replay } from './terminal.js';
import { helped, strip } from './trouble.js';
import * as update from './update.js';

const app = document.getElementById('app');
const RANK = { asking: 0, making: 1, fixing: 1, waiting: 2 };

class Workshop {
	constructor() {
		this.cards = new Map();
		this.page = null;
		this.lost = h('.lost', { role: 'status', hidden: true }, t('bar.lost'));
		this.update = h('.row');
		this.top = h('header.top', h('button.bare.brand', { onclick: () => this.home() }, 'BlockWebAI'), this.update, h('button.bare', { onclick: () => settings(this.state, () => this.quit()) }, t('settings.title')));
		this.need = h('.needs');
		this.header = h('header');
		this.drop = h('.drop');
		this.example = h('.example', { 'aria-hidden': 'true' });
		this.grid = h('.grid', this.drop, this.example);
		this.list = h('main.home', this.header, this.grid);
		this.files = h('input', { type: 'file', multiple: true, hidden: true, accept: FILES, onchange: () => { this.take([...this.files.files]); this.files.value = ''; } });
		app.className = '';
		app.replaceChildren(this.lost, this.top, this.need, this.list, this.files);
		onNarrow(() => this.state && this.render());
		this.#listen();
		line.start({
			news: (event, data) => this.#news(event, data),
			up: () => quietly(this.#up()),
			down: () => {
				// An update is no trouble, and the top says that it goes on.
				this.lost.hidden = this.state?.update?.step === 'opening';
				// The program has let go of this window's Blockbenches, and gives new ones when it is back.
				frames.none();
			},
			refused: () => location.reload(),
		});
	}
	async #up() {
		this.lost.hidden = true;
		this.state = await line.call('state');
		if (update.changed(this.state)) return;
		this.#route();
		update.greet(this.state);
		replay();
		// The Blockbench of the expert view went with the old line.
		if (this.page?.expert) quietly(ask('expert', this.page.id, true));
	}
	#news(event, data) {
		if (event === 'state') this.state = data;
		else if (event === 'terminal') return terminalNews(data);
		else if (event === 'host') return void quietly(frames.host(data));
		else if (event === 'unhost') return frames.unhost(data);
		else if (event === 'film') return void quietly(frames.film(data));
		else if (event === 'filmEnd') return frames.unhost({ id: data.key });
		else if (event === 'device') Object.assign(line.device, data);
		else if (event === 'job' && this.state) {
			const { jobs } = this.state;
			const index = jobs.findIndex(({ id }) => id === data.id);
			if (index >= 0) jobs[index] = data;
			else return;
		} else if (event === 'attention') return this.#call(data);
		if (this.state) this.render();
	}
	/** Something is ready, and the user may be elsewhere. */
	#call({ id, what }) {
		const job = this.state?.jobs.find((job) => job.id === id);
		if (!job) return;
		const text = t(`notify.${what}`, { name: job.name });
		if (document.hasFocus()) {
			if (this.page?.id !== id) toast(text);
			return;
		}
		if (!('Notification' in window) || Notification.permission !== 'granted') return;
		// A phone's browser knows the word, but only lets installed pages use it.
		try {
			new Notification('BlockWebAI', { body: String(text), tag: id, icon: '/icon.svg' }).onclick = () => (focus(), this.open(id));
		} catch {}
	}
	#listen() {
		const carries = (e) => e.dataTransfer?.types.includes('Files');
		for (const name of ['dragenter', 'dragover']) addEventListener(name, (e) => carries(e) && (e.preventDefault(), document.body.classList.add('over')));
		addEventListener('dragleave', (e) => e.relatedTarget || document.body.classList.remove('over'));
		addEventListener('drop', (e) => {
			document.body.classList.remove('over');
			if (!carries(e)) return;
			e.preventDefault();
			this.take([...e.dataTransfer.files]);
		});
		addEventListener('paste', (e) => {
			const files = [...(e.clipboardData?.files ?? [])];
			if (files.length) this.take(files);
		});
		addEventListener('popstate', () => this.state && this.#route());
	}
	take(files) {
		if (files.length) quietly(start(files, () => this.state, () => this.#begun()));
	}
	/** New models are on the list. The first press for one is also the moment to ask how to say that one is finished. */
	#begun() {
		this.home();
		scrollTo(0, 0);
		if ('Notification' in window && isSecureContext && Notification.permission === 'default') quietly(Notification.requestPermission().then(() => this.render()));
	}

	// ---- which page

	#route() {
		const [id, kind] = location.hash.slice(1).split('/');
		this.#go(this.state.jobs.some((job) => job.id === id) ? id : null, kind);
	}
	home() {
		if (location.hash) history.pushState(null, '', location.pathname);
		this.#go(null);
	}
	/** @param {'move' | undefined} kind the animation studio of a model, or its own page */
	open(id, kind) {
		const hash = `#${id}${kind ? `/${kind}` : ''}`;
		if (location.hash !== hash) history.pushState(null, '', hash);
		this.#go(id, kind);
	}
	#go(id, kind) {
		if ((this.page?.id ?? null) !== id || (id && this.page.kind !== kind)) {
			if (!this.page) this.scrolled = scrollY;
			this.page?.dispose();
			this.page = id && new (kind === 'move' ? MotionPage : JobPage)(id, { home: () => this.home(), open: (id, kind) => this.open(id, kind) });
			if (this.page) app.append(this.page.node);
		}
		this.list.hidden = !!this.page;
		this.render();
		scrollTo(0, this.page ? 0 : this.scrolled ?? 0);
	}
	async quit() {
		if (!(await sure(t('quit.ask'), t('quit.about'), t('quit.yes')))) return;
		await ask('quit');
		line.stop();
		page(t('quit.done'), t('quit.after'));
	}

	render() {
		const { state } = this;
		choose(state.language, state.programs.maker);
		// No window on this computer: whoever looks from a phone should know why nothing moves.
		state.window = line.device.local || !state.jobs.some(({ live }) => live.windowless);
		const wants = state.jobs.some((job) => ['making', 'waiting', 'fixing'].includes(job.state));
		show(this.need, [state.trouble, state.settings.model, line.device.local, wants, state.window, state.update?.problem && state.update], () => strip(state, () => settings(state, () => this.quit())) ?? (wants && !state.window ? h('.need', h('p', h('strong', t('trouble.window')), t('trouble.windowAbout'))) : update.failed(state)));
		update.button(this.update, state);
		helped(state);
		const calls = state.jobs.filter((job) => job.state === 'asking' || job.compare).length + (state.trouble ? 1 : 0);
		const job = this.page && state.jobs.find((job) => job.id === this.page.id);
		document.title = `${calls ? '● ' : ''}${job ? `${job.name}, ` : ''}BlockWebAI`;
		if (this.page && !job) return this.home();
		if (job) return this.page.render(job, state);
		this.#home();
	}
	#home() {
		const { jobs } = this.state;
		const touch = matchMedia('(pointer: coarse)').matches;
		const count = (...states) => jobs.filter((job) => states.includes(job.state)).length;
		const counts = [['making', count('making', 'fixing')], ['asking', count('asking')], ['waiting', count('waiting')], ['stopped', count('paused', 'stopped')], ['done', count('done')]].filter(([, n]) => n);
		show(this.header, [counts], () => [h('h1', t(jobs.length ? 'home.yours' : 'home.first')), h('p', jobs.length ? counts.map(([name, n], i) => [i ? ', ' : '', t(`count.${name}`, { n })]) : t('home.firstAbout'))]);
		show(this.drop, [touch], () => [
			h('strong', t(touch ? 'home.add' : 'home.drop')), h('p', t('home.dropAbout')),
			h('.row', h('button.main', { onclick: () => this.files.click() }, t('home.choose')), h('button.bare', { onclick: () => describe(this.state, () => this.#begun()) }, t('home.describe'))),
		]);
		this.grid.classList.toggle('first', !jobs.length);
		show(this.example, [!jobs.length], () => (jobs.length ? null : [h('span.photo.big', h('img', { src: '/example-picture.webp', alt: '' })), h('span.arrow'), h('img.model', { src: '/example-model.webp', alt: '' })]));
		this.example.hidden = !!jobs.length;
		const rank = (job) => RANK[job.state] ?? 3;
		const when = (job) => (rank(job) === 3 ? -(job.ended || job.created) : job.began || job.queued);
		const sorted = [...jobs].sort((a, b) => rank(a) - rank(b) || when(a) - when(b));
		for (const [id, card] of this.cards) {
			if (jobs.some((job) => job.id === id)) continue;
			card.dispose();
			this.cards.delete(id);
		}
		let before = this.drop;
		for (const job of sorted) {
			let card = this.cards.get(job.id);
			if (!card) this.cards.set(job.id, (card = new Card(job.id, (id) => this.open(id))));
			// Moving one that already stands right would take the focus from it.
			if (before.nextElementSibling !== card.node) before.after(card.node);
			before = card.node;
			card.update(job, this.state);
		}
	}
}

// ---- before the desk: who are you?

function page(title, text, ...more) {
	document.title = 'BlockWebAI';
	app.className = 'door';
	app.replaceChildren(h('main.sheet', h('h1', title), text ? h('p', text) : null, ...more));
}
function deviceName() {
	const agent = navigator.userAgent;
	if (/iPhone/.test(agent)) return 'iPhone';
	if (/iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) return 'iPad';
	if (/Android/.test(agent)) return /Mobile/.test(agent) ? t('device.androidPhone') : t('device.androidTablet');
	return /Windows/.test(agent) ? t('device.windows') : /Mac/.test(agent) ? 'Mac' : t('device.computer');
}
function pair(prefilled = '') {
	const problem = h('p.problem', { role: 'alert' });
	const code = h('input.big-code', { value: prefilled, inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 7, placeholder: '000 000', 'aria-label': t('pair.code') });
	const name = h('input', { value: deviceName(), 'aria-label': t('pair.name'), maxLength: 40 });
	const go = h('button.main', t('pair.go'));
	const form = h('form.join', { onsubmit: async (e) => {
		e.preventDefault();
		const digits = code.value.replace(/\D/g, '');
		if (digits.length !== 6) return void ((problem.textContent = t('pair.short')), code.focus());
		go.disabled = true;
		problem.textContent = '';
		try {
			await post('/api/pair', { code: digits, name: name.value.trim() || deviceName() });
			enter();
		} catch (error) {
			problem.textContent = error.message;
			go.disabled = false;
			code.select();
		}
	} }, h('label', t('pair.shown'), code), h('label', t('pair.name'), name), problem, go);
	page(t('pair.title'), t('pair.about'), form);
	(prefilled ? go : code).focus();
}
const enter = () => new Workshop();

async function begin() {
	const given = new URLSearchParams(location.hash.slice(1));
	const [key, code] = [given.get('k'), given.get('pair')];
	if (key || code) history.replaceState(null, '', location.pathname);
	let problem;
	if (key) await post('/api/enter', { key }).catch((error) => (problem = error.message));
	let who;
	try {
		who = await me();
	} catch {
		page(t('door.unreachable'), t('door.unreachableAbout'), h('button.main', { onclick: () => location.reload() }, t('door.reload')));
		return;
	}
	choose(who.language);
	if (who.in) return enter();
	if (who.local) return page(t('door.icon'), t('door.iconAbout'), problem ? h('p.problem', problem) : null);
	pair(code?.replace(/\D/g, '').slice(0, 6));
}

// The same tab is opened again with a new key.
addEventListener('hashchange', () => /[#&](k|pair)=/.test(location.hash) && location.reload());
addEventListener('unhandledrejection', (e) => console.error(e.reason));
await begin();

// A CSS animation would have the browser draw the whole page anew 60 times a second for as long as a model is made.
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
	let turn = 0;
	setInterval(() => document.hidden || !document.querySelector('.spin, .now') || document.documentElement.style.setProperty('--turn', `${(turn = (turn + 36) % 360)}deg`), 110);
}
