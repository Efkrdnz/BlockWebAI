// What keeps every model waiting, in plain words, with the one thing to do about it.
import { ask, dialog, h, head, quietly, show, toast } from './dom.js';
import { date, t } from './lang.js';
import { line } from './net.js';
import { Screen } from './terminal.js';

const SETUP = { claude: 'https://code.claude.com/docs/en/setup', codex: 'https://developers.openai.com/codex/cli' };
const again = (name = 'trouble.again') => h('button', { onclick: () => quietly(ask('tryAgain')) }, t(name));
const clock = (at) => date(at, { hour: '2-digit', minute: '2-digit', ...(at - Date.now() > 20 * 3600_000 ? { day: 'numeric', month: 'long' } : {}) });

/** @returns the yellow strip, or null when nothing is in the way */
export function strip(state, settings) {
	const { trouble } = state;
	const { local } = line.device;
	if (!trouble) return null;
	const { kind, text, until } = trouble;
	const { maker } = state.programs;
	const way = (name) => h('a.button', { href: SETUP[name], target: '_blank', rel: 'noreferrer' }, t(name === 'codex' ? 'trouble.installCodex' : 'trouble.install'));
	// Codex says in its own words when there is room again.
	const [, room] = /try again at (.+?)\.?$/i.exec(text) ?? [];
	const what = {
		missing: () => [t('trouble.missing'), t(local ? 'trouble.missingAbout' : 'trouble.atComputer'), local ? [...(maker === 'codex' ? [way('codex')] : [way('claude'), way('codex')]), again('trouble.installed')] : null],
		old: () => [t('trouble.old', { version: text }), t(local ? 'trouble.oldAbout' : 'trouble.atComputer'), local ? [h('button', { onclick: () => helper(state, 'update') }, t('trouble.update')), maker === 'codex' ? null : h('button', { onclick: () => quietly(ask('oldIsFine')) }, t('trouble.oldIsFine'))] : null],
		signin: () => [t('trouble.signin'), t(local ? 'trouble.signinAbout' : 'trouble.atComputer'), local ? h('button', { onclick: () => helper(state, 'signin') }, t('trouble.signinGo')) : null],
		limit: () => [t('trouble.limit'), maker === 'codex' ? (room ? t('trouble.limitRoom', { time: room }) : t('trouble.limitAbout')) : until ? t('trouble.limitUntil', { time: clock(until) }) : t('trouble.limitAbout'), again()],
		busy: () => [t('trouble.busy'), t('trouble.busyAbout'), again()],
		model: () => [t('trouble.model', { model: state.settings.model }), t('trouble.modelAbout'), h('button', { onclick: settings }, t('trouble.modelGo'))],
	}[kind]();
	return h('.need', { role: 'alert' }, h('p', h('strong', what[0]), what[1]), h('.row', what[2]));
}

/** Claude Code's own sign-in or update, started for the user and shown when they want to see it. */
let sheet;
export function helper(state, what) {
	if (sheet) return;
	const screen = new Screen('helper');
	const begin = () => ask(what === 'signin' ? 'signIn' : 'update').then(() => ((begun = true), draw()));
	let begun = false;
	const steps = h('div'), foot = h('.row'), says = h('.says', { hidden: true }, h('p.dim-text.small', t('help.signin.says')), screen.node);
	const node = dialog('helper', head(t(`help.${what}.title`), t(`help.${what}.about`), () => node.close()), steps, foot, says);
	const look = () => {
		says.hidden = !says.hidden;
		if (!says.hidden && !screen.terminal.element) screen.mounted();
	};
	const draw = () => {
		show(steps, [begun], () => (what === 'signin' ? h('ol.plan', [1, 2, 3].map((n) => h('li', { class: begun && n === 1 ? 'done' : 'later' }, h('strong', t(`help.signin.step${n}`)), h('.log', t(`help.signin.step${n}About`))))) : null));
		show(foot, [begun], () => [
			begun ? h('span.state', h('span.spin'), t(`help.${what}.waiting`)) : null,
			h(begun ? 'button' : 'button.main', { onclick: () => quietly(begin()) }, t(begun ? `help.${what}.again` : `help.${what}.go`)),
			begun ? h('button.bare', { onclick: look }, t('help.signin.trouble')) : null,
		]);
	};
	sheet = {
		update({ trouble }) {
			if (trouble?.kind !== (what === 'signin' ? 'signin' : 'old')) {
				if (!trouble) toast(t(`help.${what}.done`));
				return node.close();
			}
			// It has ended and the trouble is still there: what it said is worth seeing.
			if (begun && !trouble.helping && this.helping) {
				if (says.hidden) look();
				toast(t(`help.${what}.failed`), true);
				begun = false;
				draw();
			}
			this.helping = trouble.helping;
		},
	};
	node.addEventListener('close', () => {
		screen.dispose();
		sheet = null;
	});
	draw();
	foot.querySelector('.main')?.focus();
	// Updating needs no choice of the user's.
	if (what === 'update') quietly(begin());
}
export const helped = (state) => sheet?.update(state);
