// The way from a written task to an AI at work: one button right under the task.
import { ask, h, quietly, show, toast } from './dom.js';
import { t } from './lang.js';
import { line } from './net.js';

export const NAMES = { claude: 'Claude Code', codex: 'Codex' };
const mac = /Mac|iP/.test(navigator.platform);
/** From Claude Code's own quickstart. */
const INSTALL = { windows: 'irm https://claude.ai/install.ps1 | iex', other: 'curl -fsSL https://claude.ai/install.sh | bash' };
const UPDATE = 'claude update';

export class Launch {
	/** @param mat holds the task @param workshop holds the sessions */
	constructor(mat, workshop) {
		this.mat = mat;
		this.workshop = workshop;
		this.picked = new Set(['A']);
		this.node = h('.launch');
	}
	get sessions() {
		return this.workshop.state.desk?.sessions ?? [];
	}
	/** What the button does now. */
	get #plan() {
		const picked = this.sessions.filter((session) => this.picked.has(session.slot));
		const idle = picked.filter((session) => session.live.ai === 'off');
		const behind = picked.filter((session) => session.live.ai !== 'off' && !session.live.knows);
		return { picked, idle, behind };
	}
	/** @param {boolean} [twice] a second AI makes its own version beside the first */
	async go(twice) {
		const { desk, programs, ai } = this.workshop.state;
		let { idle, behind } = this.#plan;
		if (!programs[ai] || (!idle.length && !behind.length)) return;
		await this.mat.settle();
		if (!this.mat.brief.value.trim() && !desk.refs.length) {
			this.workshop.setDrawer(true);
			this.mat.brief.focus();
			return toast(t('go.empty'));
		}
		if (twice) {
			if (desk.sessions.length < 2) await this.workshop.add();
			idle = this.sessions.filter((session) => session.live.ai === 'off').slice(0, 2);
			this.picked = new Set(idle.map((session) => session.slot));
		}
		for (const session of idle) await this.workshop.places.get(session.slot).launch(ai);
		for (const session of behind) await ask('tellTask', session.slot);
		this.workshop.arrive([...idle, ...behind].map((session) => session.slot));
	}

	render() {
		const { desk, programs, ai, os, model } = this.workshop.state;
		if (!this.sessions.some((session) => this.picked.has(session.slot))) this.picked = new Set([desk.sessions[0].slot]);
		const { local } = line.device;
		const { picked, idle, behind } = this.#plan;
		const slots = (list) => list.map((session) => session.slot).join(' + ');
		show(this.node, [programs, model, ai, os, local, [...this.picked], desk.sessions.map((session) => [session.slot, session.live.ai, session.live.knows])], () => {
			if (!programs.claude && !programs.codex) return this.#missing(local, INSTALL[os] ?? INSTALL.other);
			const chips = desk.sessions.length > 1 ? h('.slots', { role: 'group', 'aria-label': t('go.where') }, desk.sessions.map(({ slot, live }) => h('button', {
				class: `slot-${slot} ${this.picked.has(slot) ? 'on' : ''}`, 'aria-pressed': String(this.picked.has(slot)), title: t(live.ai === 'off' ? 'go.idle' : 'go.busy', { slot }),
				onclick: () => {
					if (!this.picked.delete(slot)) this.picked.add(slot);
					if (!this.picked.size) this.picked.add(slot);
					this.render();
				},
			}, h('span.letter', slot)))) : null;
			const choice = programs.claude && programs.codex ? h('select', { 'aria-label': t('go.which'), onchange: (e) => quietly(ask('useAi', e.target.value)) }, Object.entries(NAMES).map(([value, name]) => h('option', { value, selected: value === ai }, name))) : null;
			const models = ai === 'claude' ? h('select', { 'aria-label': t('go.model'), title: t('go.modelAbout'), onchange: (e) => quietly(ask('useModel', e.target.value)) }, [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['fable', 'Fable'], ['own', t('go.ownModel')]].map(([value, name]) => h('option', { value, selected: value === model }, name))) : null;
			const text = idle.length ? desk.sessions.length > 1 ? t('go.startIn', { ai: NAMES[ai], slot: slots(idle) }) : t('place.start', { ai: NAMES[ai] }) : behind.length ? t('go.tell', { slot: slots(behind) }) : null;
			return [
				idle.length ? h('.go-row.choices', choice, models) : null,
				h('.go-row', chips, text
					? h('button.primary.go-button', { onclick: () => quietly(this.go()) }, text, line.device.local ? h('kbd', mac ? '⌘ ↩' : 'Ctrl ↩') : null)
					: h('span.going', t('go.working', { slot: slots(picked) }))),
				idle.length === 1 && this.sessions.every((session) => session.live.ai === 'off') ? h('button.quiet.small', { title: t('go.each'), onclick: () => quietly(this.go(true)) }, t('go.two')) : null,
				ai === 'claude' && programs.old ? this.#old(programs.versions.claude) : null,
				h('p.hint', idle.length > 1 ? t('go.each') : idle.length ? null : behind.length ? t('go.changed') : t('go.talk')),
			];
		});
	}
	#old(version) {
		return h('.missing',
			h('strong', t('go.old', { version })),
			h('p.hint', t('go.oldAbout')),
			h('code', UPDATE),
			h('.go-row', this.#copy(UPDATE), h('button', { onclick: () => quietly(ask('lookForAi')) }, t('go.check'))));
	}
	#copy(command) {
		return h('button', { onclick: () => navigator.clipboard.writeText(command).then(() => toast(t('go.copied')), () => {}) }, t('go.copy'));
	}
	#missing(local, command) {
		if (!local) return h('p.hint', t('go.missingThere'));
		return h('.missing',
			h('strong', t('go.missing')),
			h('p.hint', t('go.missingAbout')),
			h('code', command),
			h('.go-row',
				this.#copy(command),
				h('button.primary', { onclick: () => quietly(ask('lookForAi')) }, t('go.check'))));
	}
}
