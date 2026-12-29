import { ask, h, narrow, onNarrow, quietly, show, sure } from './dom.js';
import { Compare } from './compare.js';
import { openDevices } from './devices.js';
import { choose, date, language, LANGUAGES, t } from './lang.js';
import { Mat } from './mat.js';
import { line, me, post } from './net.js';
import { Place } from './place.js';

const app = document.getElementById('app');

class Workshop {
	constructor() {
		this.places = new Map();
		this.mode = 'work';
		this.focus = null;
		/** On a phone: the one thing on the screen, 'mat', 'compare' or a session. */
		this.tab = 'mat';
		this.lost = h('.lost', { role: 'status', hidden: true }, t('bar.lost'));
		this.bar = h('header.bar');
		this.mat = new Mat(this);
		this.floor = h('main.floor');
		this.compare = new Compare(this);
		this.desk = h('.desk', this.mat.node, this.floor, this.compare.node);
		this.home = h('main.home');
		this.nav = h('nav.nav', { 'aria-label': t('bar.parts') });
		app.className = 'workshop at-home';
		app.replaceChildren(this.lost, this.bar, this.desk, this.home, this.nav);
		onNarrow(() => this.state && this.render());
		line.start({
			news: (event, data) => this.#news(event, data),
			up: (again) => this.#up(again),
			down: () => (this.lost.hidden = false),
			refused: () => location.reload(),
		});
	}
	async #up(again) {
		this.lost.hidden = true;
		this.state = await line.call('state');
		this.render();
		if (again) for (const place of this.places.values()) place.replay();
		this.#claim();
	}
	/** The computer itself shows Blockbench without being asked. Other devices only on request. */
	#claim() {
		if (!line.device.local || narrow()) return;
		for (const { slot, live } of this.state?.desk?.sessions ?? []) {
			if (!live.host) quietly(this.places.get(slot).view.claim());
		}
	}
	#news(event, data) {
		if (event === 'state') this.state = data;
		else if (event === 'terminal') return this.places.get(data.slot)?.terminalData(data);
		else if (event === 'device') Object.assign(line.device, data);
		else if (event === 'session' && this.state?.desk) {
			const { sessions } = this.state.desk;
			const index = sessions.findIndex((session) => session.slot === data.slot);
			if (index >= 0) sessions[index] = data.session;
		} else if (event === 'attention' && !document.hasFocus() && 'Notification' in window && Notification.permission === 'granted') {
			// A phone's browser knows the word, but only lets installed pages use it.
			try {
				new Notification(t('bar.notify', { slot: data.slot }));
			} catch {}
		}
		if (this.state) this.render();
	}
	setFocus(slot) {
		this.focus = slot;
		this.render();
	}
	setMode(mode) {
		this.mode = mode;
		this.render();
		if (mode === 'compare') quietly(this.compare.open(this.state.desk));
		else this.compare.close();
	}
	/** The bottom bar of a phone. */
	setTab(tab) {
		this.tab = tab;
		const mode = tab === 'compare' ? 'compare' : 'work';
		if (mode !== this.mode) this.setMode(mode);
		else this.render();
	}
	setDrawer(open) {
		this.drawer = open;
		this.render();
	}
	/** The AI is on its way: look at where it works, not at the task any more. */
	arrive([first]) {
		if (narrow()) return this.setTab(first);
		this.drawer = false;
		this.setMode('work');
		if (this.focus) this.setFocus(first);
	}
	toSession(slot) {
		if (narrow()) return this.setTab(slot);
		this.setMode('work');
		if (this.focus) this.setFocus(slot);
	}
	async quit() {
		if (!(await sure(t('quit.ask'), t('quit.about'), t('quit.yes')))) return;
		await ask('quit');
		line.stop();
		page(t('quit.done'), t('quit.after'));
	}

	render() {
		const { desk, desks, blockbench, programs, home, network } = this.state;
		choose(this.state.language);
		const { local } = line.device;
		const small = narrow();
		app.classList.toggle('at-home', !desk);
		const needs = (session) => !!this.places.get(session.slot)?.needs;
		const asked = desk?.sessions.filter((session) => session.waiting || needs(session)) ?? [];
		document.title = `${asked.length ? '● ' : ''}${desk?.name ? `${desk.name}, ` : ''}BlockWebAI`;
		const drawer = this.drawer ?? (desk ? !desk.refs.length && !desk.brief : false);
		app.classList.toggle('mat-open', drawer);
		show(this.bar, [language(), desk?.name, desk?.id, this.mode, asked.map((s) => [s.slot, needs(s)]), desk?.sessions.length, local, network, small, drawer], () => [
			h('button.brand', { onclick: () => desk && quietly(ask('closeDesk')), title: t('bar.allDesks'), 'aria-label': t('bar.allDesks') }, desk && small ? '‹' : 'BlockWebAI'),
			desk ? h('input.desk-name', { value: desk.name, 'aria-label': t('bar.deskName'), spellcheck: false, onchange: (e) => quietly(ask('updateDesk', { name: e.target.value.trim() || desk.name })) }) : null,
			desk ? h('button.small.mat-toggle', { class: drawer ? 'on' : '', 'aria-expanded': String(drawer), onclick: () => ((this.drawer = !drawer), this.render()) }, t('bar.references')) : null,
			desk && !small ? h('.switch', { role: 'tablist' }, [['work', t('bar.work')], ['compare', t('bar.compare')]].map(([mode, name]) => h('button', { role: 'tab', class: this.mode === mode ? 'on' : '', 'aria-selected': String(this.mode === mode), onclick: () => this.setMode(mode) }, name))) : null,
			h('.bar-end',
				small ? null : asked.map((s) => h('button.small.asked', { onclick: () => this.toSession(s.slot) }, t(needs(s) ? 'bar.asks' : 'bar.waits', { slot: s.slot }))),
				desk && desk.sessions.length < 3 ? h('button.small', { onclick: () => quietly(this.add()) }, t('bar.addSession')) : null,
				desk && local ? h('button.small.folder', { onclick: () => quietly(ask('openFolder')) }, t('bar.openFolder')) : null,
				small || !desk ? null : languages(),
				local ? h('button.small', { class: network?.on ? 'net-on' : '', onclick: () => openDevices(this.state.network) }, !network?.on ? t('bar.phone') : network.devices ? t('bar.networkDevices', { n: network.devices }) : t('bar.network')) : null),
		]);
		if (!desk) {
			for (const place of this.places.values()) place.dispose();
			this.places.clear();
			this.floor.replaceChildren();
			Object.assign(this, { mode: 'work', focus: null, tab: 'mat', deskId: null, drawer: undefined });
			show(this.home, [language(), desks, blockbench, home, local], () => this.#homeOf({ desks, blockbench, home, local }));
			return;
		}
		const opened = this.deskId !== desk.id;
		if (opened) {
			this.deskId = desk.id;
			for (const place of this.places.values()) place.dispose();
			this.places.clear();
			this.floor.replaceChildren();
			// Whoever comes with a phone comes to look, not to set up.
			const busy = desk.sessions.find((session) => session.waiting) ?? desk.sessions.find((session) => session.live.ai === 'on');
			this.tab = busy?.slot ?? 'mat';
		}
		this.desk.dataset.mode = this.mode;
		this.desk.dataset.tab = !small ? '' : this.tab.length === 1 ? 'session' : this.tab;
		this.mat.render(desk);
		const alone = small ? this.tab : this.focus;
		for (const session of desk.sessions) {
			let place = this.places.get(session.slot);
			if (!place) {
				place = new Place(session.slot, this);
				this.places.set(session.slot, place);
				this.floor.append(place.node);
				place.mounted();
			}
			// Hidden, not taken away: Blockbench would start anew.
			const visible = this.mode === 'work' && (!alone || alone === session.slot);
			place.node.classList.toggle('aside', !!alone && alone !== session.slot);
			place.render(session, desk, programs, visible);
		}
		show(this.nav, [small, this.tab, desk.sessions.map((s) => [s.slot, !!s.waiting || needs(s)])], () => (small ? [
			this.#navButton('mat', t('bar.desk')),
			desk.sessions.map((s) => this.#navButton(s.slot, s.slot, `slot-${s.slot} ${s.waiting || needs(s) ? 'waiting' : ''}`)),
			this.#navButton('compare', t('bar.compare')),
		] : null));
		if (opened) this.#claim();
	}
	#navButton(tab, name, more = '') {
		const session = tab.length === 1;
		return h('button', { class: `${this.tab === tab ? 'on' : ''} ${more}`, 'aria-current': this.tab === tab ? 'page' : null, 'aria-label': session ? t(more.includes('waiting') ? 'bar.sessionWaits' : 'bar.session', { slot: tab }) : null, onclick: () => this.setTab(tab) }, session ? h('span.letter', name) : name);
	}
	async add() {
		await ask('addSession');
		this.#claim();
	}
	#homeOf({ desks, blockbench, home, local }) {
		const name = h('input', { placeholder: t('home.placeholder'), 'aria-label': t('home.name'), spellcheck: false, enterKeyHint: 'go', onkeydown: (e) => e.key === 'Enter' && create() });
		const create = () => (name.value.trim() ? quietly(ask('createDesk', name.value.trim())) : name.focus());
		return h('.sheet',
			h('h1', t('home.new')),
			h('.row', name, h('button.primary', { onclick: create }, t('home.create'))),
			desks.length ? [h('h2', t('home.yours')), h('ul.desks', desks.map((desk) => h('li', h('button', { onclick: () => quietly(ask('openDesk', desk.id)) }, h('strong', desk.name), h('span', t(desk.chosen ? 'home.deskChosen' : 'home.desk', { date: date(desk.changed, { day: 'numeric', month: 'long' }), n: desk.refs, slot: desk.chosen }))))))] : null,
			h('.foot', local ? h('p', t('home.about', { version: blockbench?.version ?? '', folder: home })) : null, h('.row.end', languages(), local ? h('button.small', { onclick: () => this.quit() }, t('home.quit')) : null)));
	}
}

/** One choice for the program and every device on it. */
const languages = () => h('select.languages', { 'aria-label': t('bar.language'), onchange: (e) => quietly(ask('language', e.target.value)) }, Object.entries(LANGUAGES).map(([code, name]) => h('option', { value: code, selected: code === language() }, name)));

// ---- before the desk: who are you?

function page(title, text, ...more) {
	document.title = 'BlockWebAI';
	app.className = 'door';
	app.replaceChildren(h('main.home', h('.sheet', h('h1', title), text ? h('p', text) : null, ...more)));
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
	const go = h('button.primary', t('pair.go'));
	const form = h('form.pair', { onsubmit: async (e) => {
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
	if (location.hash) history.replaceState(null, '', location.pathname);
	let problem;
	if (key) await post('/api/enter', { key }).catch((error) => (problem = error.message));
	let who;
	try {
		who = await me();
	} catch {
		page(t('door.unreachable'), t('door.unreachableAbout'), h('button.primary', { onclick: () => location.reload() }, t('door.reload')));
		return;
	}
	choose(who.language);
	if (who.in) return enter();
	if (who.local) return page(t('door.icon'), t('door.iconAbout'), problem ? h('p.problem', problem) : null);
	pair(code?.replace(/\D/g, '').slice(0, 6));
}

// The keyboard of a phone covers the page on some systems and shrinks it on others. Either way the page ends above it.
const fitHeight = () => {
	const { height, offsetTop } = visualViewport;
	document.documentElement.style.setProperty('--high', `${Math.round(height)}px`);
	if (offsetTop) scrollTo(0, 0);
};
visualViewport?.addEventListener('resize', fitHeight);
fitHeight();
for (const event of ['focusin', 'focusout']) document.addEventListener(event, () => setTimeout(() => {
	const writes = document.activeElement?.matches('textarea, input:not([type=checkbox], [type=range], [type=file])');
	document.documentElement.classList.toggle('typing', !!writes && narrow() && matchMedia('(pointer: coarse)').matches);
}));
// The same tab is opened again with a new key.
addEventListener('hashchange', () => /[#&](k|pair)=/.test(location.hash) && location.reload());
addEventListener('unhandledrejection', (e) => console.error(e.reason));
await begin();
