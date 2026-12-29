// Lets a phone or tablet in, one at a time, and shows who is in.
import { ask, dialog, h, quietly, show, toast } from './dom.js';
import { date, t } from './lang.js';

const day = (at) => date(at, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export function openDevices(network) {
	const paired = h('.paired');
	const pairing = h('.pairing');
	let code, known;

	const lan = h('input', { type: 'checkbox', role: 'switch', checked: network.on, onchange: () => quietly(ask('network', lan.checked).then(() => fresh(), () => (lan.checked = !lan.checked))) });
	const node = dialog('devices-dialog',
		h('.dialog-head', h('h2', t('phone.title')), h('button.x', { 'aria-label': t('phone.close'), onclick: () => node.close() }, '×')),
		h('label.switch-row', lan, h('span', h('strong', t('phone.allow')), h('small', t('phone.allowAbout')))),
		pairing, paired);

	async function fresh() {
		code = null;
		draw();
		if (!lan.checked) return;
		code = await ask('pairing');
		draw();
		await who();
	}
	async function who() {
		const all = (await ask('devices')).filter((device) => !device.local);
		if (known && all.length > known) {
			toast(t('phone.new'));
			known = all.length;
			// Each code lets one device in.
			return fresh();
		}
		known = all.length;
		show(paired, [all, lan.checked], () => (all.length ? [h('h3', t('phone.devices')), h('ul.devices', all.map((device) => h('li',
			h('.who', h('strong', device.name), h('small', device.seen ? t('phone.seen', { date: day(device.seen) }) : '')),
			h('label.check', { title: t('phone.typesAbout') }, h('input', { type: 'checkbox', role: 'switch', checked: device.type, onchange: (e) => quietly(ask('allow', device.id, { type: e.target.checked }).catch((error) => ((e.target.checked = !e.target.checked), Promise.reject(error)))) }), t('phone.types')),
			h('button.small', { onclick: () => quietly(ask('forget', device.id).then(() => ((known = null), who()))) }, t('mat.remove'))))),
			h('p.hint', t('phone.may'))] : null));
	}
	function left() {
		return code ? Math.max(0, Math.ceil((code.until - Date.now()) / 1000)) : 0;
	}
	function draw() {
		const over = code && !left();
		show(pairing, [lan.checked, code?.code, over], () => {
			if (!lan.checked) return null;
			if (!code) return h('p.hint', t('phone.opening'));
			return [
				h('img.qr', { class: over ? 'over' : '', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(code.svg)}`, alt: t('phone.qr') }),
				h('.by-hand',
					h('p', t('phone.scan')),
					h('p.address', code.address),
					h('p.code', { class: over ? 'over' : '' }, `${code.code.slice(0, 3)} ${code.code.slice(3)}`),
					h('.row', h('span.time', over ? t('phone.over') : ''), h('button.small', { onclick: () => quietly(fresh()) }, t('phone.newCode')))),
			];
		});
		const time = pairing.querySelector('.time');
		if (time && !over) time.textContent = t('phone.valid', { time: `${Math.floor(left() / 60)}:${String(left() % 60).padStart(2, '0')}` });
	}
	quietly(fresh());
	if (!network.on) quietly(who());
	const clock = setInterval(draw, 1000);
	const watch = setInterval(() => lan.checked && !document.hidden && quietly(who()), 3000);
	node.addEventListener('close', () => (clearInterval(clock), clearInterval(watch)));
}
