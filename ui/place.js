// One session: Blockbench above, the AI below, approval in between.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { ask, h, narrow, quietly, show, sure } from './dom.js';
import { line } from './net.js';
import { View } from './view.js';

export const STAGES = { shape: 'Şekil', texture: 'Doku', animation: 'Animasyon' };
const AIS = { claude: 'Claude Code', codex: 'Codex', custom: 'Terminal' };
/** Asked once, when it first makes sense: the user may be in another program when an AI hands something in. */
const mayCall = () => line.device.local && 'Notification' in window && Notification.permission === 'default' && void Notification.requestPermission();
const clock = (at) => new Date(at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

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
		this.input = h('input', { placeholder: 'Yapay zekâya yaz…', spellcheck: false, enterKeyHint: 'send', onkeydown: (e) => e.key === 'Enter' && this.#send() });
		this.chip = h('span.chip-slot');
		this.compose = h('.compose', this.chip, this.input, h('button.small.go', { onclick: () => this.#send() }, 'Gönder'));
		this.lower = h('.lower', this.tabs, h('.talk', this.screen, this.start), this.past, this.compose);
		this.node = h('section.place', { class: `slot-${slot}`, 'aria-label': `Oturum ${slot}` }, this.head, this.view.node, this.approval, this.lower);
		this.terminal = new Terminal({ fontFamily: '"JetBrains Mono Variable", monospace', fontSize: narrow() ? 11 : 12, lineHeight: 1.15, scrollback: 4000, allowProposedApi: false, theme: { background: '#12151a', foreground: '#d9dee7', cursor: '#d9dee7', selectionBackground: '#3a4660' } });
		this.fit = new FitAddon();
		this.terminal.loadAddon(this.fit);
		this.terminal.onData((data) => {
			// Old output that is drawn again must not be answered again.
			if (!this.replaying && (line.device.local || line.device.type)) quietly(line.call('terminalInput', slot, data));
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
		this.view.render(session, { local, visible });
		const here = !!this.view.frame;
		// On a phone Blockbench needs the room more than the conversation does.
		if (here && !this.wasHere && narrow()) this.folded = true;
		this.wasHere = here;
		// What is to be judged is the picture.
		if (waiting && this.judged !== waiting.at) this.folded = narrow();
		this.judged = waiting?.at;
		this.node.classList.toggle('chosen', desk.chosen === this.slot);
		this.node.classList.toggle('waiting', !!waiting);

		show(this.head, [stage, approved, waiting?.stage, live.ai, live.tool?.name, live.blockbench, live.connected, live.paused, this.clean, here, this.workshop.focus, desk.chosen], () => [
			h('span.letter', this.slot),
			h('ol.track', Object.entries(STAGES).map(([key, name]) => h('li', { class: approved[key] ? 'done' : waiting?.stage === key ? 'asked' : key === stage ? 'now' : '' }, name))),
			h('span.doing', this.#doing()),
			h('.head-buttons',
				here && h('button.small', { class: this.clean ? '' : 'on', title: "Blockbench'in yan panellerini aç ya da kapat", onclick: () => this.#toggleClean() }, 'Paneller'),
				h('button.small', { class: live.paused ? 'on' : '', title: "AI'ın modele dokunmasını durdur", onclick: () => quietly(ask('pause', this.slot, !live.paused)) }, live.paused ? 'Devam et' : 'Duraklat'),
				h('button.small.grow', { onclick: () => this.workshop.setFocus(this.workshop.focus === this.slot ? null : this.slot) }, this.workshop.focus === this.slot ? 'Yan yana' : 'Büyüt')),
		]);
		show(this.approval, [waiting], () => (waiting ? this.#ask(waiting) : null));

		show(this.tabs, [this.tab, history.length, ai, running], () => [
			h('button', { role: 'tab', 'aria-selected': String(this.tab === 'talk'), class: this.tab === 'talk' ? 'on' : '', onclick: () => this.#pick('talk') }, running ? AIS[ai] : 'Yapay zekâ'),
			h('button', { role: 'tab', 'aria-selected': String(this.tab === 'past'), class: this.tab === 'past' ? 'on' : '', onclick: () => this.#pick('past') }, history.length ? `Geçmiş (${history.length})` : 'Geçmiş'),
			running ? h('button.end', { onclick: () => quietly(ask('stopAi', this.slot)) }, 'Kapat') : null,
		]);
		this.lower.dataset.tab = this.tab;
		this.node.classList.toggle('folded', !!this.folded && narrow());
		show(this.start, [running, programs, local, this.everRan], () => (running ? null : this.#starter(programs)));
		this.start.hidden = running;
		if (running) this.everRan = true;
		show(this.past, [history.map((entry) => [entry.n, entry.handedIn, entry.approved]).slice(-60)], () => this.#pastOf(history));
		const picked = live.selection;
		show(this.chip, [picked.map((item) => item.ref), this.withoutSelection], () => (picked.length
			? h('button.chip', { class: this.withoutSelection ? 'off' : '', title: picked.map((item) => item.name).join(', '), onclick: () => ((this.withoutSelection = !this.withoutSelection), this.workshop.render()) }, picked.length === 1 ? picked[0].name : `${picked.length} parça seçili`)
			: null));
		this.input.disabled = !running;
		this.input.placeholder = running ? (picked.length ? 'Seçtiğin parça için ne istiyorsun?' : 'Yapay zekâya yaz…') : 'Önce yapay zekâyı başlat';
		// Seen again after another window had the terminal.
		if (appeared) requestAnimationFrame(() => (this.#fit(), this.#size(true)));
	}
	#doing() {
		const { live, waiting } = this.session;
		if (live.paused) return 'Duraklatıldı';
		if (waiting) return 'Onayını bekliyor';
		if (live.tool) return live.tool.label || live.tool.name;
		if (live.ai === 'on') return live.connected ? 'Hazır' : 'Bağlanıyor…';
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
			h('p', this.everRan ? 'Kapandı. Model ve geçmiş duruyor.' : missing ? 'Claude Code ya da Codex bu bilgisayarda bulunamadı. Birini kurup uygulamayı yeniden aç.' : 'Bu oturumda kim çalışsın? Program kendi hesabınla, kendi penceresindeki gibi açılır.'),
			h('.row', Object.entries(AIS).filter(([key]) => programs[key] && (key !== 'custom' || line.device.local)).map(([key, name]) =>
				h('button', { class: key === 'custom' ? 'quiet' : 'primary', onclick: () => (mayCall(), quietly(ask('startAi', this.slot, key, { cols: this.terminal.cols, rows: this.terminal.rows }))) }, name))),
		];
	}
	#ask({ stage, summary }) {
		const text = h('textarea', { rows: 1, placeholder: 'Düzeltilecek bir şey varsa yaz', spellcheck: false });
		const answer = (approve) => quietly(ask('decide', this.slot, { approve, text: text.value.trim() }));
		return [
			h('.asked-text', h('strong', `${STAGES[stage]} hazır`), h('span', summary)),
			h('.asked-row', text, h('button', { onclick: () => answer(false) }, 'Düzelt'), h('button.primary', { onclick: () => answer(true) }, `${STAGES[stage]} onayla`)),
		];
	}
	#pastOf(history) {
		if (!history.length) return h('p.hint', 'Model değiştikçe sürümler burada birikir. Birine tıklayıp geri dönebilirsin.');
		return [...history].reverse().slice(0, 60).map((entry) => h('button.version', {
			class: entry.approved ? 'approved' : '',
			title: `${entry.label}\n${entry.cubes} küp`,
			onclick: async () => (await sure(`${entry.n}. sürüme dönülsün mü?`, 'Şu anki hâl de geçmişte kalır.', 'Bu sürüme dön')) && quietly(ask('restore', this.slot, entry.n)),
		},
			entry.picture ? h('img', { src: `/desk/oturum-${this.slot}/gecmis/${entry.picture}`, alt: '', loading: 'lazy' }) : null,
			h('span.when', `${clock(entry.at)} ${entry.by === 'sen' ? 'sen' : ''}`),
			h('span.what', entry.approved ? `${STAGES[entry.approved]} onaylandı` : entry.label)));
	}
}
