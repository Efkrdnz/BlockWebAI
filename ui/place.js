// One session: Blockbench above, the AI below, approval in between.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { asks } from './asks.js';
import { ask, h, narrow, quietly, show, sure } from './dom.js';
import { date, said, t, Words } from './lang.js';
import { NAMES } from './launch.js';
import { line } from './net.js';
import { View } from './view.js';

export const STAGES = { shape: t('stage.shape'), texture: t('stage.texture'), animation: t('stage.animation') };
const AIS = { ...NAMES, custom: t('place.terminal') };
/** Asked once, when it first makes sense: the user may be in another program when an AI hands something in. */
const mayCall = () => line.device.local && 'Notification' in window && Notification.permission === 'default' && void Notification.requestPermission();
const clock = (at) => date(at, { hour: '2-digit', minute: '2-digit' });

export class Place {
	constructor(slot, workshop) {
		this.slot = slot;
		this.workshop = workshop;
		this.tab = 'talk';
		this.clean = true;
		this.head = h('header.place-head');
		this.view = new View(slot, () => workshop.render());
		this.approval = h('.approval');
		this.tabs = h('.tabs', { role: 'tablist' });
		this.screen = h('.terminal');
		this.start = h('.start');
		this.past = h('.past');
		this.input = h('input', { placeholder: t('place.write'), spellcheck: false, enterKeyHint: 'send', onkeydown: (e) => e.key === 'Enter' && this.#send() });
		this.chip = h('span.chip-slot');
		this.compose = h('.compose', this.chip, this.input, h('button.small.go', { onclick: () => this.#send() }, t('place.send')));
		this.question = h('.question');
		this.lower = h('.lower', this.tabs, this.question, h('.talk', this.screen, this.start), this.past, this.compose);
		this.node = h('section.place', { class: `slot-${slot}`, 'aria-label': t('bar.session', { slot }) }, this.head, this.view.node, this.approval, this.lower);
		this.terminal = new Terminal({ fontFamily: '"JetBrains Mono Variable", monospace', fontSize: narrow() ? 11 : 12, lineHeight: 1.15, scrollback: 4000, allowProposedApi: false, theme: { background: '#12151a', foreground: '#d9dee7', cursor: '#d9dee7', selectionBackground: '#3a4660' } });
		this.fit = new FitAddon();
		this.terminal.loadAddon(this.fit);
		this.terminal.onData((data) => {
			// Old output that is drawn again must not be answered again.
			if (!this.replaying && (line.device.local || line.device.type)) quietly(line.call('terminalInput', slot, data));
		});
		this.terminal.onWriteParsed(() => {
			clearTimeout(this.reading);
			this.reading = setTimeout(() => this.#read(), 400);
		});
		new ResizeObserver(() => this.#fit()).observe(this.screen);
		// Several windows can show one terminal, and it has one size: that of the window used last.
		for (const event of ['pointerdown', 'focusin']) this.screen.addEventListener(event, () => this.#size(true));
	}
	mounted() {
		// Measured before its font is there, the terminal would think its letters are smaller than they are.
		void document.fonts.load('12px "JetBrains Mono Variable"').catch(() => {}).then(() => {
			this.terminal.open(this.screen);
			this.replay();
			this.#fit();
		});
	}
	/** Draws what the AI has shown so far. Until the answer is here, new output is left out: the answer contains it. */
	replay() {
		if (!this.terminal.element) return;
		this.replaying = true;
		line.call('terminalScreen', this.slot).then((text) => {
			this.terminal.reset();
			this.terminal.write(text ?? '', () => (this.replaying = false));
			this.live = true;
		}, () => (this.replaying = false));
		this.live = false;
	}
	dispose() {
		this.view.dispose();
		this.terminal.dispose();
	}
	/** Does the program in the terminal wait for the person? */
	#read() {
		const { live, ai } = this.session ?? {};
		let [needs, renew] = [null, false];
		if (live?.ai === 'on' && ai !== 'custom') {
			const { active } = this.terminal.buffer;
			const rows = Array.from({ length: this.terminal.rows }, (_, row) => active.getLine(active.baseY + row)?.translateToString(true) ?? '');
			needs = asks(rows.join('\n'));
			// Its first lines say with which model it works, and /model says so again.
			const model = /\b(?:Opus|Sonnet|Haiku|Fable|gpt)[ -]\d+(?:\.\d+)?[\w-]*/i.exec(rows.join('\n'))?.[0];
			if (model && model !== this.model) [this.model, renew] = [model, true];
		}
		if (needs === this.needs && !renew) return;
		this.needs = needs;
		if (needs && this.visible && !narrow()) this.terminal.focus();
		this.workshop.render();
	}
	/** Starts the AI in this session. The task is on the desk already. */
	async launch(kind) {
		mayCall();
		this.tab = 'talk';
		await ask('startAi', this.slot, kind, { cols: this.terminal.cols, rows: this.terminal.rows });
	}
	#fit() {
		if (!this.terminal.element || !this.screen.clientHeight || !this.screen.clientWidth) return;
		this.fit.fit();
		this.#size();
	}
	#size(again = false) {
		const { cols, rows } = this.terminal;
		if (!line.open || !this.terminal.element || !this.visible || !this.session || (!again && `${cols}x${rows}` === this.fitted)) return;
		this.fitted = `${cols}x${rows}`;
		if (this.session.live.ai === 'on') quietly(line.call('terminalSize', this.slot, { cols, rows }));
	}
	terminalData({ data, clear }) {
		if (!this.live) return;
		if (clear) this.terminal.reset();
		if (data) this.terminal.write(data);
	}
	#send() {
		const text = this.input.value.trim();
		if (!text) return;
		const withSelection = this.session.live.selection.length > 0 && !this.withoutSelection;
		this.input.value = '';
		quietly(ask('message', this.slot, text, { withSelection }));
	}

	render(session, desk, programs, visible) {
		const appeared = visible && !this.visible;
		this.visible = visible;
		this.session = session;
		this.desk = desk;
		const { live, stage, approved, waiting, ai, history } = session;
		const running = live.ai === 'on';
		const { local } = line.device;
		this.view.render(session, { local, visible, desk, needs: this.needs });
		const here = !!this.view.frame;
		// On a phone Blockbench needs the room more than the conversation does.
		if (here && !this.wasHere && narrow()) this.folded = true;
		this.wasHere = here;
		// What is to be judged is the picture.
		if (waiting && this.judged !== waiting.at) this.folded = narrow();
		this.judged = waiting?.at;
		this.node.classList.toggle('chosen', desk.chosen === this.slot);
		this.node.classList.toggle('waiting', !!waiting);

		show(this.head, [stage, approved, waiting?.stage, live.ai, live.tool?.name, live.blockbench, live.connected, live.paused, this.needs, this.clean, here, this.workshop.focus, desk.chosen], () => [
			h('span.letter', this.slot),
			h('ol.track', Object.entries(STAGES).map(([key, name]) => h('li', { class: approved[key] ? 'done' : waiting?.stage === key ? 'asked' : key === stage ? 'now' : '' }, name))),
			h('span.doing', this.#doing()),
			h('.head-buttons',
				here && h('button.small', { class: this.clean ? '' : 'on', title: t('place.panelsAbout'), onclick: () => this.#toggleClean() }, t('place.panels')),
				h('button.small', { class: live.paused ? 'on' : '', title: t('place.pauseAbout'), onclick: () => quietly(ask('pause', this.slot, !live.paused)) }, live.paused ? t('place.resume') : t('place.pause')),
				h('button.small.grow', { onclick: () => this.workshop.setFocus(this.workshop.focus === this.slot ? null : this.slot) }, this.workshop.focus === this.slot ? t('place.sideBySide') : t('place.enlarge'))),
		]);
		show(this.approval, [waiting], () => (waiting ? this.#ask(waiting) : null));

		show(this.tabs, [this.tab, history.length, ai, running, this.model, programs.versions], () => [
			h('button', { role: 'tab', 'aria-selected': String(this.tab === 'talk'), class: this.tab === 'talk' ? 'on' : '', onclick: () => this.#pick('talk'), title: running ? programs.versions[ai] ?? null : null }, running ? (this.model && ai !== 'custom' ? `${AIS[ai]}, ${this.model}` : AIS[ai]) : t('place.ai')),
			h('button', { role: 'tab', 'aria-selected': String(this.tab === 'past'), class: this.tab === 'past' ? 'on' : '', onclick: () => this.#pick('past') }, history.length ? t('place.historyCount', { n: history.length }) : t('place.history')),
			running ? h('button.end', { onclick: () => quietly(ask('stopAi', this.slot)) }, t('place.stop')) : null,
		]);
		this.lower.dataset.tab = this.tab;
		this.node.classList.toggle('folded', !!this.folded && narrow());
		show(this.start, [running, programs, local, this.everRan], () => (running ? null : this.#starter(programs)));
		this.start.hidden = running;
		if (running) this.everRan = true;
		else this.needs = this.model = null;
		const types = local || line.device.type;
		show(this.question, [this.needs, ai, types], () => (this.needs ? [
			h('strong', t(`asks.${this.needs}`, { ai: AIS[ai] })),
			h('span', t(types ? `asks.${this.needs}How` : 'asks.there')),
		] : null));
		this.node.classList.toggle('asking', !!this.needs);
		if (this.needs && this.tab !== 'talk' && this.asked !== this.needs) this.tab = 'talk';
		this.asked = this.needs;
		show(this.past, [history.map((entry) => [entry.n, entry.handedIn, entry.approved]).slice(-60)], () => this.#pastOf(history));
		const picked = live.selection;
		show(this.chip, [picked.map((item) => item.ref), this.withoutSelection], () => (picked.length
			? h('button.chip', { class: this.withoutSelection ? 'off' : '', title: picked.map((item) => item.name).join(', '), onclick: () => ((this.withoutSelection = !this.withoutSelection), this.workshop.render()) }, picked.length === 1 ? picked[0].name : t('place.selected', { n: picked.length }))
			: null));
		this.input.disabled = !running;
		this.input.words = [() => (this.input.placeholder = this.hint)];
		this.hint = running ? (picked.length ? t('place.writePart') : t('place.write')) : t('place.startFirst');
		this.input.words[0]();
		// Seen again after another window had the terminal.
		if (appeared) requestAnimationFrame(() => (this.#fit(), this.#size(true)));
	}
	#doing() {
		const { live, waiting } = this.session;
		if (live.paused) return t('place.paused');
		if (waiting) return t('place.waiting');
		if (this.needs) return t('place.asks');
		if (live.tool) return live.tool.label || said(`@step.${live.tool.name}`);
		if (live.ai === 'on') return live.connected ? t('place.ready') : t('place.connecting');
		return '';
	}
	#toggleClean() {
		this.clean = !this.clean;
		quietly(ask('clean', this.slot, this.clean));
		this.workshop.render();
	}
	#pick(tab) {
		// On a phone a second tap folds it away, and the model gets the room.
		this.folded = narrow() && this.tab === tab && !this.folded;
		this.tab = tab;
		this.workshop.render();
		if (tab === 'talk') setTimeout(() => this.#fit());
	}
	#starter(programs) {
		const missing = !programs.claude && !programs.codex;
		return [
			h('p', this.everRan ? t('place.ended') : missing ? t('place.missing') : t('place.who')),
			h('.row', Object.entries(AIS).filter(([key]) => programs[key] && (key !== 'custom' || line.device.local)).map(([key, name]) =>
				h('button', { class: key === 'custom' ? 'quiet' : 'primary', onclick: () => quietly(this.workshop.mat.settle().then(() => this.launch(key))) }, key === 'custom' ? name : t('place.start', { ai: name })))),
		];
	}
	#ask({ stage, summary }) {
		const text = h('textarea', { rows: 1, placeholder: t('place.fix'), spellcheck: false });
		const answer = (approve) => quietly(ask('decide', this.slot, { approve, text: text.value.trim() }));
		return [
			h('.asked-text', h('strong', t(`place.done.${stage}`)), h('span', summary)),
			h('.asked-row', text, h('button', { onclick: () => answer(false) }, t('place.sendBack')), h('button.primary', { onclick: () => answer(true) }, t(`place.approve.${stage}`))),
		];
	}
	#pastOf(history) {
		if (!history.length) return h('p.hint', t('past.empty'));
		return [...history].reverse().slice(0, 60).map((entry) => h('button.version', {
			class: entry.approved ? 'approved' : '',
			title: new Words(() => `${said(entry.label)}\n${t('past.cubes', { n: entry.cubes })}`),
			onclick: async () => (await sure(t('past.ask', { n: entry.n }), t('past.about'), t('past.yes'))) && quietly(ask('restore', this.slot, entry.n)),
		},
			entry.picture ? h('img', { src: `/desk/session-${this.slot}/history/${entry.picture}`, alt: '', loading: 'lazy' }) : null,
			h('span.when', clock(entry.at), entry.by === 'user' ? [' ', t('past.you')] : null),
			h('span.what', entry.approved ? t(`past.approved.${entry.approved}`) : said(entry.label))));
	}
}
