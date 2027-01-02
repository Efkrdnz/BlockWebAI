// One model: how it comes about, and what can be done with it once it is there.
import { clayOf, current, isDone, pictureOf, spins, STEPS, swaying, draw, words } from './card.js';
import { ask, h, narrow, quietly, show, toast } from './dom.js';
import { Expert } from './expert.js';
import { filmed } from './film.js';
import { Hand } from './hand.js';
import { fixesOf, Popover, say } from './fix.js';
import { date, said, t } from './lang.js';
import { open, View } from './model.js';
import { line, post } from './net.js';
import { upright } from './picture.js';
import { becomes, forgetSaved, pressed, removing, save, saved, wayOf, wishFor } from './sheets.js';

const still = matchMedia('(prefers-reduced-motion: reduce)');
const FRONT = { yaw: 0, pitch: 8 };
/** Where one button was, the next one appears: a double click is meant for the first. */
let pressedAt = 0;
const press = (name, act, more = '') => h(`button${more}`, { onclick: () => {
	if (performance.now() - pressedAt < 450) return;
	pressedAt = performance.now();
	quietly(Promise.resolve(act()));
} }, t(name));

/** What has joints that move. Weapons made with the kit have their movements from there, blocks and armour move with the world or their wearer. */
const moves = (job, model) => !job.made.still && !model?.stance && !['block', 'armor'].includes(job.made.kind) && (model?.bones.length ?? 0) > 1;

export class JobPage {
	/** @param {string} id @param {{ home(): void, open(id: string): void, state(): any }} app */
	constructor(id, app) {
		Object.assign(this, { id, app, fixes: fixesOf(id), beside: false, held: false, handy: false, looks: false, expert: null });
		this.name = h('input.name-edit', { 'aria-label': t('job.name'), title: t('job.rename'), spellcheck: false, maxLength: 60, onchange: () => quietly(ask('rename', id, this.name.value)), onkeydown: (e) => e.key === 'Enter' && this.name.blur() });
		this.modes = h('span.modes');
		this.scene = h('.scene');
		this.under = h('p.under');
		this.bar = h('.fixbar', { hidden: true });
		this.stage = h('.stage', this.scene, this.under, this.bar);
		this.versions = h('.versions', { role: 'group', 'aria-label': t('job.versions') });
		this.side = h('aside.side');
		this.film = h('.films');
		this.left = h('section.left', h('.head', h('button.bare', { onclick: () => app.home() }, t('job.back')), this.name, this.modes), this.stage, this.versions);
		this.node = h('.job', this.left, this.side);
		this.views = [];
		this.sway = setInterval(() => this.#swing(), 40);
		this.clock = setInterval(() => this.job && this.#aside(), 30_000);
		this.escape = (e) => e.key === 'Escape' && this.pop && !document.querySelector('dialog[open]') && this.#unpick();
		addEventListener('keydown', this.escape);
	}
	dispose() {
		clearInterval(this.sway);
		clearInterval(this.clock);
		removeEventListener('keydown', this.escape);
		this.#clear();
		if (this.expert) this.#closeExpert();
		this.node.remove();
	}

	render(job, state) {
		Object.assign(this, { job, state });
		if (document.activeElement !== this.name) this.name.value = job.name;
		const version = current(job);
		const [first] = job.refs;
		this.comparing = job.compare && job.state === 'done' && job.compare.map((n) => job.versions.find((one) => one.n === n)).every(Boolean);
		const expert = !!this.expert;
		show(this.modes, [!!version && !!first && !this.comparing && !expert, this.beside, this.held, this.handy, state.settings.expert && line.device.local, expert], () => [
			version && (first || this.handy) && !this.comparing && !expert ? h('.seg', { role: 'group', 'aria-label': t('job.show') }, [[false, false, 'job.model'], first && [true, false, first.kind === 'design' ? 'job.pairDesign' : 'job.pair'], this.handy && [false, true, 'job.held']].filter(Boolean).map(([beside, held, name]) => h('button', { ...pressed(this.beside === beside && this.held === held), onclick: () => (Object.assign(this, { beside, held }), this.#unpick(), this.render(this.job, this.state)) }, t(name)))) : null,
			(state.settings.expert || expert) && line.device.local ? h('button', { ...pressed(expert), onclick: () => this.#toggleExpert() }, t(expert ? 'expert.close' : 'expert.open')) : null,
		]);
		this.expert?.render(job, state);
		if (!expert) this.#scene(version, first);
		this.#row(version);
		this.#aside();
		this.#bar();
	}

	// ---- the stage

	#clear() {
		for (const view of this.views) view.dispose();
		this.views = [];
		this.pop?.dispose();
		this.pop = null;
		this.shown = null;
	}
	#picture(ref, more = '') {
		const image = h(`img.ref${more}`, { alt: t(ref.kind === 'design' ? 'job.design' : 'job.yourPicture'), draggable: false });
		pictureOf(ref).then(upright).then((url) => (image.src = url), () => {});
		return image;
	}
	#view(version, options = {}) {
		const canvas = h('canvas');
		const view = new View(canvas, options);
		this.views.push(view);
		this.#load(view, version, true);
		return canvas;
	}
	#load(view, version, fresh) {
		const { parts } = this.job;
		open(version.url).then((model) => {
			if (!this.views.includes(view) || view.wanted !== version.url) return;
			// Read off the picture they have no bones yet, and then the model knows its parts better.
			if (parts.some(({ bones }) => bones.length)) model.join(parts.filter(({ bones }) => bones.length));
			view.model = model;
			const [handy, looks] = [!!model.stance, !!model.stance?.eyes.inspect];
			if ((this.handy !== handy || this.looks !== looks) && !this.comparing) {
				Object.assign(this, { handy, looks });
				if (!this.handy && this.held) this.held = false;
				return void this.render(this.job, this.state), view.show(model, { clay: clayOf(version), ...(fresh ? FRONT : {}) }), view.play(!still.matches);
			}
			view.show(model, { clay: clayOf(version), ...(fresh ? FRONT : {}) });
			view.play(!still.matches);
			this.#aside();
		}, () => toast(t('job.noLoad'), true));
		view.wanted = version.url;
	}
	/** As the player has it before the eyes. */
	#inHand(version) {
		const canvas = h('canvas.held', { tabIndex: 0, 'aria-label': t('job.strike') });
		const view = new Hand(canvas);
		this.views.push(view);
		this.#load(view, version, true);
		return canvas;
	}
	/** What stands there changes only when it has to: turning goes on while a newer version comes in. */
	#scene(version, first) {
		const { job } = this;
		const small = narrow();
		const kind = this.comparing ? `compare ${job.compare}` : !version ? `none ${first?.url} ${job.state === 'waiting'}` : this.held ? 'held' : this.beside && first ? 'beside' : 'model';
		const fixable = this.#fixable();
		if (this.shown !== kind) {
			this.#clear();
			this.shown = kind;
			this.touched = kind !== 'model';
			if (this.comparing) {
				const [before, after] = job.compare.map((n) => job.versions.find((one) => one.n === n));
				const together = (one) => ({ onturn: (yaw, pitch) => { for (const view of this.views) if (view !== this.views[one]) Object.assign(view, { yaw, pitch }); } });
				this.scene.replaceChildren(h('.pair', h('figure', h('figcaption', t('job.before')), this.#view(before, together(0))), h('figure', h('figcaption', t('job.after')), this.#view(after, together(1)))));
			} else if (!version) this.scene.replaceChildren(first ? this.#picture(first, '.alone') : h('p.dim-text.alone', job.brief || job.name));
			else if (this.held) this.scene.replaceChildren(this.#inHand(version));
			else if (this.beside && first) this.scene.replaceChildren(h('.pair', h('figure', h('figcaption', t(first.kind === 'design' ? 'job.design' : 'job.yourPicture')), this.#picture(first)), h('figure', h('figcaption', t('job.theModel')), this.#view(version))));
			else this.scene.replaceChildren(this.#view(version, { onturn: () => { this.touched = true; if (this.pop) this.#unpick(); }, onpick: (part, at) => this.#pick(part, at) }));
		} else if (version && !this.comparing && this.views[0].wanted !== version.url) {
			this.#unpick();
			this.#load(this.views[0], version);
		}
		const under = !version ? '' : job.state === 'fixing' ? 'job.restStays' : this.comparing ? 'job.turnBoth' : this.held ? (small ? 'job.strikeTap' : 'job.strike') : this.beside || !fixable ? 'job.turn' : small ? 'job.turnTap' : 'job.turnClick';
		const looks = this.held && !this.comparing && this.looks;
		show(this.under, [under, looks], () => (under ? [t(under), looks ? [' ', h('button.bare', { onclick: () => this.views[0].inspect() }, t('job.inspect'))] : null] : null));
	}
	#swing() {
		const [view] = this.views;
		if (this.touched || !view?.model || still.matches || document.hidden || !['making', 'waiting', 'paused'].includes(this.job.state)) return;
		view.yaw = 26 * Math.sin(performance.now() / 2600);
	}

	// ---- picking a part and what should change

	#fixable = () => ['done', 'asking'].includes(this.job.state) && !this.comparing && !this.beside && !this.held && !this.expert && !!current(this.job);
	#pick(part, at) {
		this.pop?.dispose();
		this.pop = null;
		if (!this.#fixable()) return;
		const [view] = this.views;
		view.highlight(part?.key ?? null);
		if (!part) return this.#bar();
		this.touched = true;
		this.pop = new Popover(this.stage, { part, at, fixes: this.fixes, onchange: () => this.#aside(), onsend: () => quietly(this.#send()), onclose: () => this.#unpick() });
		this.#bar();
	}
	#unpick() {
		this.pop?.dispose();
		this.pop = null;
		this.views[0]?.highlight(null);
		this.#bar();
	}
	#bar() {
		const { list } = this.fixes;
		const on = list.length > 0 && !this.pop && this.#fixable();
		this.bar.hidden = !on;
		this.node.classList.toggle('picked', on);
		show(this.bar, [on, list.map((fix) => say(fix))], () => (on ? [h('span', list.length === 1 ? say(list[0]) : t('fix.picked', { n: list.length })), press('fix.go', () => this.#send(), '.main')] : null));
	}
	async #send() {
		const { list } = this.fixes;
		const changes = this.fixes.changes();
		if (!changes.length) return;
		// Empty at once: a second press finds nothing to send.
		this.fixes.list = [];
		try {
			await ask('change', this.id, changes);
		} catch (error) {
			this.fixes.list = list;
			throw error;
		}
		this.#unpick();
		forgetSaved(this.id);
		if (narrow()) scrollTo(0, 0);
	}

	// ---- all versions

	#row(version) {
		const { job } = this;
		const on = isDone(job) && job.versions.length > 0 && !this.expert;
		const shown = this.comparing ? null : version?.n;
		this.versions.hidden = !on;
		show(this.versions, [on, shown, job.versions.map(({ n, title }) => [n, title]), job.state === 'done'], () => (on ? job.versions.toReversed().map((one) => {
			const canvas = h('canvas');
			swaying(one, 100, { frames: 1 }).then((sheet) => draw(canvas, sheet, 0), () => {});
			return h('button', { 'aria-current': one.n === shown ? 'true' : null, disabled: job.state !== 'done', onclick: () => (forgetSaved(this.id), quietly(ask('show', this.id, one.n))) }, canvas, h('span', said(one.title), h('small', one.n === shown ? t('job.seen') : date(one.at, { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }))));
		}) : null));
	}

	// ---- what it says beside it

	#aside() {
		const { job, state } = this;
		if (this.expert) return void show(this.side, ['expert', job.log, job.live], () => this.expert.side(job, state));
		if (isDone(job)) return void this.#finished();
		if (job.state === 'asking') return void this.#asking();
		this.#making();
	}
	#show(job) {
		const files = h('input', { type: 'file', accept: 'image/*', onchange: () => files.files[0] && quietly(post(`/api/new?${new URLSearchParams({ file: files.files[0].name, for: job.id })}`, files.files[0])) });
		files.click();
	}
	#problem = (job) => (job.problem ? h('p.wish.problem', { role: 'alert' }, said(job.problem)) : null);
	#wish = (job) => (job.wish ? h('p.wish', t('job.wish', { wish: job.wish })) : null);
	/** The parts by name, for those that lie behind others, and for the keyboard. */
	#names() {
		const parts = this.views[0]?.model?.parts ?? [];
		return parts.length > 1 && this.#fixable() ? h('.chips.names', parts.map((part) => h('button', { onclick: () => {
			const { left, top, width, height } = this.stage.getBoundingClientRect();
			this.#pick(part, { x: left + width * 0.7, y: top + height / 2 });
			if (!narrow()) this.pop?.focus();
		} }, part.name))) : null;
	}
	/** What it becomes in the game, and the way to another. */
	#made(job, state) {
		const { kind, way } = job.made;
		const open = job.state === 'waiting' && !job.began;
		return h('p.made', h('span', way ? [t(`kind.${kind || 'auto'}`), ', ', wayOf(way)] : t('made.unknown')), press(open ? 'made.change' : 'made.other', () => becomes(job, state, open ? 'madeFor' : 'again', open ? null : () => toast(t('job.againDone'))), '.bare'));
	}
	#fixList(empty) {
		const { list } = this.fixes;
		return list.length ? h('ul.fixes', list.map((fix) => h('li', h('span', say(fix)), h('button.bare.x', { 'aria-label': t('fix.takeOut'), onclick: () => { this.fixes.take(fix); this.pop?.render(); this.#aside(); this.#bar(); } }, '×')))) : h('p.dim-text', empty);
	}

	#plan(job, state) {
		const going = job.state === 'making' && !state.trouble && state.window;
		const { parts, ready, busy, lines } = job;
		return h('ol.plan', STEPS.map((name, i) => {
			const done = i < job.step, now = i === job.step;
			const log = i === 0 && done && parts.length ? [
				h('.log', t(job.step === 1 ? 'plan.partsBusy' : 'plan.parts', { n: parts.length })),
				h('.parts', parts.map(({ name }) => h('span', { class: job.step > 1 || ready.includes(name) ? 'ok' : name === busy ? 'busy' : '' }, name))),
			] : null;
			const said = i > 0 && (done || now) ? lines[['', 'shape', 'texture', 'animation', 'check'][i]] ?? [] : [];
			return h('li', { class: done ? 'done' : now && going ? 'now' : 'later' }, h('strong', t(job.still && name === 'animation' ? (done ? 'done.hold' : 'plan.hold') : done ? `done.${name}` : `plan.${name}`)), log,
				said.length ? h('.log', said.map(({ saw, does }) => h('span', saw, ' ', h('b', does)))) : i === 4 ? h('.log', t(job.quick ? 'plan.quickCheck' : 'plan.checkAbout')) : null);
		}));
	}
	#making() {
		const { job, state } = this;
		const { local } = line.device;
		const minutes = job.began ? Math.floor((Date.now() - job.began) / 60_000) : null;
		const heard = 'Notification' in window && Notification.permission === 'granted';
		const about = job.state === 'making' ? t(!local ? 'making.phone' : heard ? 'making.freeHeard' : 'making.free') : job.state === 'waiting' ? t('waiting.about', { n: state.settings.many }) : job.state === 'paused' ? t('paused.about') : job.versions.length || job.newest ? t('stopped.about') : t('stopped.empty');
		show(this.side, [job, words(job, state).toString(), about.toString(), minutes, !!state.trouble, state.window], () => [
			h('p.lead', h('strong', spins(job, state) ? h('span.spin') : null, words(job, state)), h('span.dim-text', about)),
			this.#problem(job), this.#wish(job), this.#made(job, state),
			job.state === 'waiting' && !job.parts.length ? null : this.#plan(job, state),
			minutes !== null && job.state === 'making' ? h('p.dim-text', minutes ? t('making.since', { n: minutes }) : t('making.now')) : null,
			h('.push', press('wish.add', () => wishFor(job)), h('.row', {
				making: () => [press('job.pause', () => ask('pause', job.id)), press('job.stop', () => ask('stop', job.id))],
				waiting: () => [press('job.startNow', () => ask('startNow', job.id)), press('job.remove', () => this.#remove())],
				paused: () => [press('job.stop', () => ask('stop', job.id)), press('job.goOn', () => ask('goOn', job.id), '.main')],
				// What the words point at is not known here: a picture helps more than anything, and it also goes without.
				stopped: () => job.problem.startsWith('@problem.unseen') ? [press('job.remove', () => this.#remove()), press('unseen.without', () => ask('goOn', job.id)), press('unseen.picture', () => this.#show(job), '.main')] : [press('job.remove', () => this.#remove()), press('job.goOn', () => ask('goOn', job.id), '.main')],
			}[job.state]()), ['stopped', 'paused'].includes(job.state) && job.newest ? press('job.takeIt', () => ask('takeIt', job.id), '.bare') : null),
		]);
	}
	/** Only for those who want to be asked on the way. */
	#asking() {
		const { job, state } = this;
		const stage = job.stage === 'texture' ? 'shape' : 'texture';
		show(this.side, [job, this.views[0]?.model?.parts.map(({ key }) => key), this.beside, this.fixes.list.map((fix) => say(fix)), narrow()], () => [
			h('p.lead', h('strong', t(`asking.${stage}`)), h('span.dim-text', t('asking.about'))),
			this.#problem(job), this.#wish(job),
			h('.push.first', press(`asking.go.${stage}`, () => ask('goOn', job.id), '.main')),
			h('.right', h('h3', t('job.notRight')), this.#fixList(t(narrow() ? 'job.tapPart' : 'job.clickPart')), this.#names()),
			this.#plan(job, state),
			h('.row', press('wish.add', () => wishFor(job)), press('job.stop', () => ask('stop', job.id))),
		]);
	}
	#finished() {
		const { job, state } = this;
		const version = current(job);
		const last = job.versions.at(-1);
		const kept = saved(job.id);
		// Has its own rhythm: progress must not redraw the rest, and the rest must not stop a video that plays.
		show(this.film, [version?.n, job.film, job.film ? Math.ceil((job.film.ready - Date.now()) / 60_000) : 0, job.films, job.filmProblem, state.films, state.settings.film, narrow()], () => (version ? filmed(job, state, version) : null));
		const { film, films, filmProblem, ...rest } = job;
		show(this.side, [rest, this.views[0]?.model?.parts.map(({ key }) => key), this.beside, words(job, state).toString(), kept, this.fixes.list.map((fix) => say(fix)), narrow(), state.settings.expert, state.trouble?.kind], () => {
			if (job.state === 'fixing') return [
				h('p.lead', h('strong', spins(job, state) ? h('span.spin') : null, t('fixing.title', { n: job.changes.length })), h('span.dim-text', job.changes.map(({ label }) => [label, h('br')]))),
				h('p.dim-text', state.trouble || !state.window ? words(job, state) : t(job.live.checking ? 'state.comparing' : job.quick ? 'fixing.quick' : 'fixing.about')),
				...(job.lines[job.stage] ?? []).filter(({ saw }) => !saw).slice(-1).map(({ does }) => h('p.dim-text', does)),
				press('sheet.cancel', () => ask('stop', job.id)),
			];
			if (this.comparing) return [
				h('p.lead', h('strong', t('compare.title')), h('span.dim-text', said(last.title))),
				press('compare.keep', () => ask('show', job.id, job.compare[1]), '.main'),
				press('compare.back', () => ask('show', job.id, job.compare[0])),
				h('p.dim-text', t('compare.about')),
			];
			const old = version && version.n !== last?.n;
			return [
				h('p.lead', h('strong', t(old ? 'finished.old' : 'finished.title')), h('span.dim-text', old ? t('finished.oldAbout', { title: said(version.title) }) : [job.about, ' ', version ? t('finished.cubes', { n: version.cubes }) : ''])),
				this.#problem(job),
				!version ? null : kept ? this.#kept(kept, version) : press('save.open', () => save(job, state, version, () => this.#aside()), '.main'),
				version && moves(job, this.views[0]?.model) ? h('.field', press('move.open', () => this.app.open(job.id, 'move')), h('p.dim-text.small', t('move.openAbout'))) : null,
				version ? this.film : null,
				version ? h('.right', h('h3', t('job.notRight')), this.#fixList(t(narrow() ? 'job.tapPart' : 'job.clickPart')), this.#names()) : null,
				h('.right', press('job.again', async () => {
					await ask('again', job.id);
					toast(t('job.againDone'));
				}), h('p.dim-text.small', t('job.againAbout')), this.#made(job, state)),
				h('.last', line.device.local && !state.settings.expert && version ? press('expert.edit', () => this.#toggleExpert(), '.bare') : null, press('job.remove', () => this.#remove(), '.bare')),
			];
		});
	}
	#kept(result, version) {
		const n = result.files?.length;
		return h('.saved', h('strong', t(result.folder ? 'saved.mod' : 'saved.download')), h('span.dim-text', result.folder ? t('saved.modAbout', { n, folder: result.folder }) : t('saved.downloadAbout', { name: result.name })),
			this.job.made.way.startsWith('plain') && !result.name?.endsWith('.bbmodel') ? h('span.dim-text', t('saved.plainAbout')) : null,
			h('.row', result.folder && line.device.local ? press('saved.folder', () => ask('openFolder', '', 'mod')) : null, press('saved.again', () => save(this.job, this.state, version, () => this.#aside()), '.bare')));
	}
	async #remove() {
		if (!(await removing(this.job))) return;
		await ask('remove', this.id);
		toast(t('remove.done'));
		this.app.home();
	}

	// ---- Blockbench itself

	#toggleExpert() {
		if (this.expert) this.#closeExpert();
		else {
			this.#clear();
			this.expert = new Expert(this.id);
			this.stage.replaceWith(this.expert.node);
			this.expert.mounted();
		}
		this.node.classList.toggle('expert', !!this.expert);
		this.render(this.job, this.state);
	}
	#closeExpert() {
		this.expert.node.replaceWith(this.stage);
		this.expert.dispose();
		this.expert = null;
	}
}
