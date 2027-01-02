// Everything that is asked on a sheet over the page: new models, wishes, settings, saving.
import { openDevices } from './devices.js';
import { ask, dialog, h, head, narrow, quietly, show, sure, toast } from './dom.js';
import { language, LANGUAGES, said, t } from './lang.js';
import { photo } from './model.js';
import { line, post } from './net.js';
import { look } from './update.js';

const WISHES = ['thinner', 'thicker', 'detail', 'glowing'];
const OPPOSITE = { thinner: 'thicker', thicker: 'thinner' };
const PICTURES = /\.(png|jpe?g|webp|gif|svg)$/i, MODELS = /\.(glb|gltf|obj|fbx|stl|ply)$/i, FINISHED = /\.bbmodel$/i;
export const FILES = '.bbmodel,image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.glb,.gltf,.obj,.fbx,.stl,.ply';
export const pressed = (on) => ({ 'aria-pressed': String(!!on) });

/** A phone calls its photos anything, and some of them cannot be read by a program. The browser can. */
async function readable(file) {
	if (PICTURES.test(file.name) || MODELS.test(file.name)) return file;
	if (!file.type.startsWith('image/')) throw new Error(t('start.badFile', { name: file.name }));
	const known = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[file.type];
	const stem = file.name.replace(/\.\w+$/, '') || 'model';
	if (known) return new File([file], `${stem}.${known}`, { type: file.type });
	const picture = await createImageBitmap(file).catch(() => null);
	if (!picture) throw new Error(t('start.badFile', { name: file.name }));
	const canvas = Object.assign(document.createElement('canvas'), { width: picture.width, height: picture.height });
	canvas.getContext('2d').drawImage(picture, 0, 0);
	return new File([await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))], `${stem}.png`, { type: 'image/png' });
}

/** What it becomes in the game: two short choices, with a sensible answer already in them. */
const KINDS = ['', 'item', 'block', 'creature', 'armor'], WAYS = ['plain-1.21.1', 'plain-1.21.4', 'plain-1.20.1', 'geckolib-1.21.1', 'geckolib-1.20.1', 'java-1.21.1', 'java-1.20.1'];
export const wayOf = (way) => t(`way.${way.split('-')[0]}`, { version: way.split('-')[1] });
function target(way, kind = '') {
	const now = { kind, way };
	const pick = (name, options, label) => h('select', { 'aria-label': label, onchange: (e) => ((now[name] = e.target.value), draw()) }, options.map(([value, text]) => h('option', { value, selected: value === now[name] }, text)));
	const ways = pick('way', WAYS.map((way) => [way, wayOf(way)]), t('made.way'));
	const note = h('p.dim-text.small');
	const draw = () => {
		// Armour of plain Minecraft is no model file.
		for (const option of ways.options) option.disabled = now.kind === 'armor' && option.value.startsWith('java');
		if (now.kind === 'armor') ways.value = now.way = now.way.replace('java', 'geckolib');
		// The renderers that come along draw items, and creatures in 1.21.1.
		const drawn = (way) => ['', 'item'].includes(now.kind) || (now.kind === 'creature' && way === 'plain-1.21.1');
		for (const option of ways.options) if (option.value.startsWith('plain')) option.disabled = !drawn(option.value);
		if (!drawn(now.way) && now.way.startsWith('plain')) ways.value = now.way = now.way.endsWith('1.20.1') ? 'geckolib-1.20.1' : 'geckolib-1.21.1';
		const [by] = now.way.split('-');
		show(note, [by, now.kind], () => (now.kind === 'armor' ? t('made.armorAbout') : by === 'plain' ? t(now.kind ? 'made.plainAbout' : 'made.plainItems') : by === 'java' ? t(now.kind === 'creature' ? 'made.creatureAbout' : 'made.javaAbout') : null));
	};
	const node = h('.target', h('span', t('made.title')), h('.row.tight', pick('kind', KINDS.map((kind) => [kind, t(`kind.${kind || 'auto'}`)]), t('made.kind')), ways), note);
	draw();
	return { node, now };
}
/** @param {'madeFor' | 'again'} act for one that waits, or anew beside one that is there */
export function becomes(job, state, act, done) {
	const choice = target(job.made.way || state.settings.made, job.made.kind);
	const go = h('button.main', { onclick: () => {
		go.disabled = true;
		ask(act, job.id, choice.now).then((id) => (node.close(), done?.(id)), () => (go.disabled = false));
	} }, t(act === 'again' ? 'made.again' : 'made.change'));
	const node = dialog('becomes', head(t(act === 'again' ? 'made.againTitle' : 'made.changeTitle', { name: job.name }), act === 'again' ? t('made.againAbout') : null, () => node.close()), choice.node, go);
}

let starting;
/** Pictures that were dropped, chosen or pasted. More can be added while the sheet is open. */
export async function start(files, state, done) {
	// A model that is finished already needs no order: it comes in as it is, to be animated and saved for the game.
	const finished = files.filter((file) => FINISHED.test(file.name)), picks = [];
	for (const file of finished) await post(`/api/new?${new URLSearchParams({ file: file.name })}`, file).catch((error) => toast(said(error.message), true));
	if (finished.length) done();
	for (const given of files.filter((file) => !finished.includes(file))) {
		try {
			const file = await readable(given);
			const url = URL.createObjectURL(file);
			picks.push({ file, src: MODELS.test(file.name) ? photo(url, 160, file.name.split('.').pop()).catch(() => null) : url, wishes: new Set(), note: '' });
		} catch (error) {
			toast(error.message, true);
		}
	}
	if (!picks.length) return;
	if (starting) return starting.add(picks);
	let { quick } = state().settings;
	const list = h('ul.picks'), kinds = h('.two', { role: 'group', 'aria-label': t('settings.quality') }), foot = h('.foot-rows');
	const title = h('header'), choice = target(state().settings.made);
	const node = dialog('start', title, list, choice.node, kinds, foot);
	const close = () => node.close();
	const row = (pick) => {
		const image = h('img', { alt: '' });
		Promise.resolve(pick.src).then((src) => src && (image.src = src));
		const name = pick.file.name.replace(/\.\w+$/, '');
		const chips = h('.chips');
		const draw = () => show(chips, [[...pick.wishes]], () => WISHES.map((wish) => h('button', { ...pressed(pick.wishes.has(wish)), onclick: () => {
			if (!pick.wishes.delete(wish)) pick.wishes.add(wish);
			pick.wishes.delete(OPPOSITE[wish]);
			draw();
		} }, t(`wish.${wish}`))));
		draw();
		return h('li', image, h('input', { placeholder: t('start.wish'), 'aria-label': t('start.wishFor', { name }), value: pick.note, maxLength: 400, oninput: (e) => (pick.note = e.target.value), onkeydown: (e) => e.key === 'Enter' && make() }),
			h('button.bare.x', { 'aria-label': t('start.takeOut', { name }), onclick: (e) => {
				picks.splice(picks.indexOf(pick), 1);
				e.target.closest('li').remove();
				if (picks.length) draw2(); else close();
			} }, '×'), chips);
	};
	const draw2 = () => {
		const { jobs, settings } = state();
		const n = picks.length;
		const room = Math.max(0, settings.many - jobs.filter((job) => ['making', 'waiting'].includes(job.state)).length);
		show(title, [n], () => [...head(t('start.title', { n }), t('start.about'), close).childNodes]);
		show(kinds, [quick], () => [false, true].map((one) => h('button', { ...pressed(quick === one), onclick: () => ((quick = one), draw2()) }, h('strong', t(one ? 'quality.quick' : 'quality.careful')), t(one ? 'quality.quickAbout' : 'quality.carefulAbout'))));
		show(foot, [n, room], () => [h('button.main', { onclick: make }, t('start.make', { n })), n > room ? h('p.dim-text', room ? t('start.some', { n: room }) : t('start.later')) : null]);
	};
	const make = async () => {
		const go = foot.querySelector('.main');
		if (go.disabled) return;
		go.disabled = true;
		let first;
		for (const pick of [...picks]) {
			const wish = [...[...pick.wishes].map((name) => String(t(`wish.${name}`))), pick.note.trim()].filter(Boolean).join(', ');
			try {
				const { id } = await post(`/api/new?${new URLSearchParams({ file: pick.file.name, wish, quick, ...choice.now })}`, pick.file);
				first ??= id;
				picks.splice(picks.indexOf(pick), 1);
				list.firstElementChild.remove();
			} catch (error) {
				toast(error.message, true);
				go.disabled = false;
				draw2();
				return;
			}
		}
		if (quick !== state().settings.quick) quietly(ask('settings', { quick }));
		close();
		done();
	};
	starting = { add(more) {
		picks.push(...more);
		list.append(...more.map(row));
		draw2();
	} };
	node.addEventListener('close', () => (starting = null));
	list.append(...picks.map(row));
	draw2();
	foot.querySelector('.main').focus();
}

/** A few words instead of a picture, or beside one. */
function writing({ title, about, placeholder, value = '', yes, needed, more }, send) {
	const text = h('textarea', { rows: 4, placeholder, 'aria-label': title, value, oninput: () => (go.disabled = needed && !text.value.trim()), onkeydown: (e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !go.disabled && go.click() });
	const go = h('button.main', { disabled: needed && !value, onclick: () => {
		go.disabled = true;
		send(text.value.trim()).then(() => node.close(), () => (go.disabled = false));
	} }, yes);
	const node = dialog('writing', head(title, about, () => node.close()), text, more, go);
	text.focus();
}
export function describe(state, done) {
	const choice = target(state.settings.made);
	writing({ title: t('words.title'), placeholder: t('words.example'), yes: t('start.make', { n: 1 }), needed: true, more: choice.node }, (text) => ask('describe', text, choice.now).then(done));
}
export const wishFor = (job) => writing({ title: t('wish.title'), about: t('wish.about'), placeholder: t('wish.example'), value: job.wish, yes: t('wish.send') }, (text) => ask('wish', job.id, text));

export function settings(state, quit) {
	const { settings: now, programs, network, blockbench, version, home } = state;
	const { local } = line.device;
	const pick = (name, options, value = now[name], put = (chosen) => ask('settings', { [name]: chosen })) => h('select', { onchange: (e) => quietly(put(JSON.parse(e.target.value))) }, options.map(([key, text]) => h('option', { value: JSON.stringify(key), selected: key === value }, text)));
	const row = (name, control, about) => h('label', h('span', t(`settings.${name}`), about ? h('small', about) : null), control);
	const node = dialog('settings', head(t('settings.title'), null, () => node.close()), h('.set',
		row('quality', pick('quick', [[false, t('quality.careful')], [true, t('quality.quick')]])),
		row('many', pick('many', [1, 2, 3, 4].map((n) => [n, n])), t('settings.manyAbout')),
		row('ask', pick('ask', [['never', t('settings.askNever')], ['paint', t('settings.askPaint')], ['step', t('settings.askStep')]])),
		row('made', pick('made', WAYS.map((way) => [way, wayOf(way)])), t('settings.madeAbout')),
		row('maker', pick('maker', [['claude', 'Claude Code'], ['codex', 'Codex (ChatGPT)']], programs.maker), t('settings.makerAbout')),
		programs.maker === 'codex' ? h('.set-row', h('span', t('settings.model'), h('small', programs.versions.codex ? t('settings.claude', { version: programs.versions.codex }) : t('settings.noClaude')))) : row('model', pick('model', [['opus', t('model.opus')], ['sonnet', t('model.sonnet')], ['haiku', t('model.haiku')], ['fable', t('model.fable')], ['own', t('model.own')]]), programs.versions.claude ? t('settings.claude', { version: programs.versions.claude }) : t('settings.noClaude')),
		row('language', pick('language', Object.entries(LANGUAGES), language(), (code) => ask('language', code))),
		local ? h('.set-row', h('span', t('settings.phone')), h('button', { onclick: () => (node.close(), openDevices(network)) }, t('settings.connect'))) : null,
		local ? h('.set-row', h('span', t('settings.files'), h('small', home)), h('button', { onclick: () => quietly(ask('openFolder')) }, t('settings.open'))) : null,
		local ? h('.set-row', h('span', t('settings.newVersions'), h('small', t('settings.newVersionsAbout'))), h('button', { onclick: () => quietly(look().then((found) => found && node.close())) }, t('settings.look'))) : null,
		local ? h('label.check', h('span', t('settings.expert'), h('small', t('settings.expertAbout'))), h('input', { type: 'checkbox', checked: now.expert, onchange: (e) => quietly(ask('settings', { expert: e.target.checked })) })) : null),
		h('p.dim-text.small', t('settings.about', { version, blockbench: blockbench.version })),
		h('.row.apart', local ? h('button.bare', { onclick: () => (node.close(), quit()) }, t('quit.go')) : null, h('button.main', { onclick: () => node.close() }, t('settings.done'))));
}

const SAVED = new Map();
/** What was saved of a model since this page was opened, so that its page can say so. */
export const saved = (id) => SAVED.get(id);
export const forgetSaved = (id) => SAVED.delete(id);

async function download(url, name, busy) {
	busy(true);
	try {
		const answer = await fetch(url);
		if (!answer.ok) throw new Error((await answer.text()) || t('line.refused', { status: answer.status }));
		const file = URL.createObjectURL(await answer.blob());
		const link = h('a', { href: file, download: name });
		document.body.append(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(file), 60_000);
		return true;
	} catch (error) {
		toast(error instanceof TypeError ? t('line.unreachable') : error.message, true);
		return false;
	} finally {
		busy(false);
	}
}
export function save(job, state, version, done) {
	const { local } = line.device;
	const small = narrow() || !local;
	let what = 'mod', working = false, exists = false;
	// Models from before there was a choice are for GeckoLib.
	const drawn = job.made.way.split('-')[0] || 'geckolib';
	const file = job.name.trim().replace(/\s+/g, '_').toLowerCase() || 'model';
	const kinds = h('.two', { role: 'group', 'aria-label': t('save.what') }), body = h('.foot-rows');
	const folder = h('input', { value: state.settings.folder, placeholder: t('save.folderExample'), 'aria-label': t('save.folder'), spellcheck: false, oninput: () => ((exists = false), draw()) });
	const node = dialog('save', head(t('save.title', { name: job.name }), [t('save.version', { version: said(version.title) || t('save.newest') }), job.made.way ? [', ', wayOf(job.made.way)] : ''], () => node.close()), kinds, body);
	const busy = (on) => ((working = on), draw());
	const finish = (result) => {
		SAVED.set(job.id, result);
		node.close();
		done();
	};
	const zip = async () => (await download(`/api/files/${job.id}`, `${file}.zip`, busy)) && finish({ name: `${file}.zip` });
	const model = async () => (await download(`/api/model/${job.id}`, `${file}.bbmodel`, busy)) && finish({ name: `${file}.bbmodel` });
	const write = async (overwrite) => {
		if (!folder.value.trim()) return folder.focus();
		busy(true);
		try {
			const result = await ask('save', job.id, { folder: folder.value.trim(), overwrite });
			if (result.exists) exists = true;
			else finish(result);
		} catch {
		} finally {
			busy(false);
		}
	};
	const choose = async () => {
		const chosen = await ask('chooseFolder');
		if (chosen) folder.value = chosen;
		exists = false;
		draw();
	};
	const draw = () => {
		show(kinds, [what], () => ['mod', 'model'].map((one) => h('button', { ...pressed(what === one), onclick: () => ((what = one), draw()) }, h('strong', t(`save.${one}`)), t(one === 'mod' ? `save.modAbout.${drawn === 'java' && job.made.kind === 'creature' ? 'creature' : drawn}` : 'save.modelAbout'))));
		show(body, [what, working, exists, small], () => {
			if (working) return h('.state', h('span.spin'), t(what === 'mod' && drawn !== 'plain' ? 'save.working' : 'save.moment'));
			const zipped = h(small ? 'button.main' : 'button.bare', { onclick: () => quietly(zip()) }, t(small ? 'save.downloadHere' : 'save.zip'));
			if (what === 'model') return h('button.main', { onclick: () => quietly(model()) }, t('save.download'));
			if (!local) return zipped;
			return [
				small ? zipped : null,
				h('.folder', h('span', t('save.folder')), h('.row.tight', folder, h('button', { onclick: () => quietly(choose()) }, t('save.pick'))), h('p.dim-text.small', t('save.folderAbout'))),
				exists ? h('.exists', h('p', t('save.exists')), h('button', { onclick: () => quietly(write(true)) }, t('save.replace'))) : null,
				h(small || exists ? 'button' : 'button.main', { onclick: () => quietly(write(false)) }, t(exists ? 'save.again' : 'save.go')),
				small ? null : zipped,
			];
		});
	};
	draw();
}

export const removing = (job) => sure(t('remove.title', { name: job.name }), t('remove.about'), t('remove.yes'));
