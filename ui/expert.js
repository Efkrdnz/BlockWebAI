// For those who want to look under the hood: Blockbench itself, and a terminal with an AI of their own beside it.
import { ask, h, quietly, show } from './dom.js';
import { bring, follow } from './frames.js';
import { said, t } from './lang.js';
import { line } from './net.js';
import { Screen } from './terminal.js';

export class Expert {
	constructor(id) {
		this.id = id;
		this.note = h('p.dim-text');
		this.hole = h('.hole', this.note);
		this.screen = new Screen(id);
		this.start = h('.row');
		this.node = h('.bench', this.hole, h('.below', this.start, this.screen.node));
		this.watcher = new ResizeObserver(follow);
	}
	mounted() {
		this.watcher.observe(this.hole);
		bring(this.id, this.hole);
		quietly(ask('expert', this.id, true));
	}
	render({ live, state }, { programs }) {
		const on = live.ai === 'on';
		const alone = ['making', 'fixing'].includes(state);
		show(this.note, [live.blockbench, live.problem], () => (live.problem ? said(live.problem) : t('expert.opening')));
		const go = (kind, name) => h('button', { onclick: () => quietly(ask('startAi', this.id, kind, this.screen.size)) }, name);
		show(this.start, [on, alone, programs.claude, programs.codex], () => (on ? h('button', { onclick: () => quietly(ask('stopAi', this.id)) }, t('expert.stop')) : alone ? h('span.dim-text', t('expert.busy')) : [h('span.dim-text', t('expert.talk')), programs.claude ? go('claude', 'Claude Code') : null, programs.codex ? go('codex', 'Codex') : null, go('custom', t('expert.terminal'))]));
		this.screen.node.classList.toggle('idle', !on);
		// A press in Blockbench leaves the keyboard there; a terminal that starts wants it.
		if (on && !this.was) requestAnimationFrame(() => (this.screen.terminal.element ? null : this.screen.mounted(), this.screen.terminal.focus()));
		this.was = on;
	}
	/** What the AI has done, newest first. */
	side({ log, live, plan }) {
		return [
			h('p.lead', h('strong', t('expert.title')), h('span.dim-text', t('expert.about'))),
			live.tool ? h('.state', h('span.spin'), said(`@step.${live.tool.name}`)) : null,
			live.model ? h('p.dim-text', t('expert.model', { model: live.model })) : null,
			log.length ? h('ul.saying', log.map(({ text }) => h('li', said(text)))) : null,
			plan ? h('details', h('summary', t('expert.request')), h('p.dim-text', plan)) : null,
		];
	}
	dispose() {
		this.watcher.disconnect();
		bring(null);
		this.screen.dispose();
		if (line.open) quietly(ask('expert', this.id, false));
	}
}
