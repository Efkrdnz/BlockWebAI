// The video of how a finished model is built: asked for with one press, made while nobody has to look, played here.
import { ask, dialog, h, head, quietly, show, sure, toast } from './dom.js';
import { said, t } from './lang.js';
import { line } from './net.js';
import { pressed } from './sheets.js';

const LENGTHS = [30, 60, 90];
const CHROME = 'https://www.google.com/chrome/';
const shape = ({ tall }) => t(tall ? 'film.tall' : 'film.wide');
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds) % 60).padStart(2, '0')}`;
const size = (bytes) => t('film.size', { n: Math.max(1, Math.round(bytes / 1e6)) });

/** What a video is to be: what was chosen last, or what fits most. */
const wished = (state) => ({ ...state.settings.film, own: !state.films, fresh: false });
const begin = (job, choice) => ask('film', job.id, choice);

/** Safari gives no picture of a painted window back, so nothing can be filmed in it either. */
const SAFARI = /AppleWebKit/.test(navigator.userAgent) && !/Chrom|CriOS|Edg/.test(navigator.userAgent);

/** The few things that can be chosen about it. */
function choices(job, state) {
	const now = wished(state), body = h('.foot-rows');
	const node = dialog('filming', head(t('film.title', { name: job.name }), t('film.about'), () => node.close()), body);
	const draw = () => show(body, [now], () => !state.films && SAFARI ? without('film.needsChrome') : [
		h('.two', { role: 'group', 'aria-label': t('film.shape') }, [false, true].map((tall) => h('button', { ...pressed(now.tall === tall), onclick: () => ((now.tall = tall), draw()) }, h('strong', h(`i.shape${tall ? '.tall' : ''}`), t(tall ? 'film.tall' : 'film.wide')), t(tall ? 'film.tallAbout' : 'film.wideAbout')))),
		h('.set-row', h('span', t('film.length')), h('.seg', { role: 'group', 'aria-label': t('film.length') }, LENGTHS.map((length) => h('button', { ...pressed(now.length === length), onclick: () => ((now.length = length), draw()) }, t('film.seconds', { n: length }))))),
		h('label.check', h('input', { type: 'checkbox', checked: now.ending, onchange: (e) => ((now.ending = e.target.checked), draw()) }), h('span', t('film.ending'), h('small', t('film.endingAbout')))),
		job.films.length ? h('label.check', h('input', { type: 'checkbox', checked: now.fresh, onchange: (e) => ((now.fresh = e.target.checked), draw()) }), h('span', t('film.fresh'), h('small', t('film.freshAbout')))) : null,
		state.films ? null : without(),
		h('button.main', { onclick: (e) => {
			e.target.disabled = true;
			begin(job, now).then(() => node.close(), () => (e.target.disabled = false));
		} }, t(state.films ? 'film.go' : 'film.goOwn')),
	]);
	draw();
	node.querySelector('.main')?.focus();
}
/** Said before it starts: the window of Blockbench can only be filmed by some browsers. */
const without = (about = 'film.noBrowserAbout') => h('.exists', h('strong', t('film.noBrowser')), h('p', t(about)), line.device.local ? h('a.button', { href: CHROME, target: '_blank', rel: 'noreferrer' }, t('film.getChrome')) : null);

/** In a few words, how far it is. */
export const filming = ({ phase, done }) => (phase === 'filming' ? t('film.filming', { n: Math.floor(done * 100) }) : t(`film.phase.${phase}`));

/** @returns what the page of a finished model says about its video */
export function filmed(job, state, version) {
	const { film, films, filmProblem } = job;
	if (film) {
		const minutes = film.ready ? Math.ceil((film.ready - Date.now()) / 60_000) : 0;
		return h('.film', h('h3', t('film.name')),
			h('.state', h('span.spin'), h('span', filming(film))),
			h('progress', { max: 1, value: film.phase === 'filming' ? film.done : 0, 'aria-label': t('film.name') }),
			film.phase === 'filming' && minutes > 0 ? h('p.dim-text.small', t('film.left', { n: minutes })) : null,
			h('p.dim-text.small', t(film.choice.own ? 'film.keepOpen' : 'film.background')),
			h('.row', h('button', { onclick: () => quietly(ask('filmStop', job.id)) }, t('sheet.cancel'))));
	}
	// A browser that cannot be started unseen still has this window.
	const here = /^@film\.(noStart|noPage|slowPage|pageBroke)/.test(filmProblem ?? '') && !SAFARI;
	const problem = filmProblem ? [h('p.problem', { role: 'alert' }, said(filmProblem)), here ? h('p.dim-text.small', t('film.hereAbout')) : null, here ? h('button.main', { onclick: (e) => {
		e.target.disabled = true;
		begin(job, { ...wished(state), own: true }).catch(() => (e.target.disabled = false));
	} }, t('film.here')) : null] : null;
	if (!films.length) {
		const now = wished(state);
		const go = h('button', { onclick: () => {
			// Where something has to be said first, it is said first.
			if (!state.films) return choices(job, state);
			go.disabled = true;
			begin(job, now).catch(() => (go.disabled = false));
		} }, t('film.open'));
		return h('.film', problem, go, h('p.made.small', h('span', t(now.ending ? 'film.wish' : 'film.wishShort', { shape: shape(now), n: now.length })), h('button.bare', { onclick: () => choices(job, state) }, t('film.change'))));
	}
	return h('.film', h('h3', t('film.name')), problem,
		films.toReversed().map((one, i) => reel(job, one, version, i === 0)),
		h('button', { onclick: () => choices(job, state) }, t('film.another')));
}
/** Shows the finished model until it is played, not the empty desk it begins with. */
function player({ tall, seconds }, src) {
	let fresh = true;
	const video = h(`video${tall ? '.tall' : ''}`, { src, controls: true, playsInline: true, loop: true, preload: 'metadata',
		onloadedmetadata: () => fresh && (video.currentTime = Math.max(0, seconds - 1)),
		onplay: () => fresh && ((fresh = false), (video.currentTime = 0)) });
	return video;
}
function reel(job, one, version, open) {
	const url = job.folder + one.file;
	const about = [clock(one.seconds), ', ', shape(one), ', ', size(one.bytes), one.n === version?.n ? null : [', ', t('film.older')]];
	const inside = [
		player(one, url),
		h('p.dim-text.small', open ? about : null, open && one.by === 'plain' ? [h('br'), t('film.plain')] : null),
		h('.row', h('a.button', { href: url, download: one.file }, t('save.download')),
			line.device.local ? h('button', { onclick: () => quietly(ask('openFolder', job.id, 'films')) }, t('saved.folder')) : null,
			h('button.bare', { onclick: async () => {
				if (!(await sure(t('film.removeTitle'), t('film.removeAbout'), t('remove.yes')))) return;
				await ask('filmRemove', job.id, one.file);
				toast(t('remove.done'));
			} }, t('job.remove'))),
	];
	return open ? h('.reel', inside) : h('details.reel', h('summary', about), inside);
}
