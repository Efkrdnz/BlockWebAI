// Lets a phone or tablet in, one at a time, and shows who is in.
import { ask, dialog, h, quietly, show, toast } from './dom.js';

const day = (at) => new Date(at).toLocaleString('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export function openDevices(network) {
	const paired = h('.paired');
	const pairing = h('.pairing');
	let code, known;

	const lan = h('input', { type: 'checkbox', role: 'switch', checked: network.on, onchange: () => quietly(ask('network', lan.checked).then(() => fresh(), () => (lan.checked = !lan.checked))) });
	const node = dialog('devices-dialog',
		h('.dialog-head', h('h2', 'Telefon ya da tablet bağla'), h('button.x', { 'aria-label': 'Kapat', onclick: () => node.close() }, '×')),
		h('label.switch-row', lan, h('span', h('strong', 'Evdeki ağdan bağlanmaya izin ver'), h('small', 'Aynı Wi-Fi’daki cihazlar bu sayfayı açabilir, ama yalnızca burada kodla eşleştirdiklerin içeri girer. İnternete açılmaz.'))),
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
			toast('Yeni cihaz bağlandı.');
			known = all.length;
			// Each code lets one device in.
			return fresh();
		}
		known = all.length;
		show(paired, [all, lan.checked], () => (all.length ? [h('h3', 'Bağlı cihazlar'), h('ul.devices', all.map((device) => h('li',
			h('.who', h('strong', device.name), h('small', device.seen ? `Son görülme: ${day(device.seen)}` : '')),
			h('label.check', { title: 'Terminale yazabilen cihaz, bu bilgisayarda komut çalıştırabilir.' }, h('input', { type: 'checkbox', role: 'switch', checked: device.type, onchange: (e) => quietly(ask('allow', device.id, { type: e.target.checked }).catch((error) => ((e.target.checked = !e.target.checked), Promise.reject(error)))) }), 'Terminale yazabilir'),
			h('button.small', { onclick: () => quietly(ask('forget', device.id).then(() => ((known = null), who()))) }, 'Kaldır')))),
			h('p.hint', 'Eşleşen cihaz onay verebilir, işaret koyabilir ve yapay zekâya yazabilir. Terminale yazma izni ayrıdır, çünkü orada bilgisayarda komut çalıştırılabilir.')] : null));
	}
	function left() {
		return code ? Math.max(0, Math.ceil((code.until - Date.now()) / 1000)) : 0;
	}
	function draw() {
		const over = code && !left();
		show(pairing, [lan.checked, code?.code, over], () => {
			if (!lan.checked) return null;
			if (!code) return h('p.hint', 'Ağ açılıyor…');
			return [
				h('img.qr', { class: over ? 'over' : '', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(code.svg)}`, alt: 'Telefonun kamerasıyla okutulacak kod' }),
				h('.by-hand',
					h('p', 'Telefonun kamerasıyla okut ya da adresi elle yaz:'),
					h('p.address', code.address),
					h('p.code', { class: over ? 'over' : '' }, `${code.code.slice(0, 3)} ${code.code.slice(3)}`),
					h('.row', h('span.time', over ? 'Kodun süresi doldu.' : ''), h('button.small', { onclick: () => quietly(fresh()) }, 'Yeni kod'))),
			];
		});
		const time = pairing.querySelector('.time');
		if (time && !over) time.textContent = `${Math.floor(left() / 60)}:${String(left() % 60).padStart(2, '0')} geçerli`;
	}
	quietly(fresh());
	if (!network.on) quietly(who());
	const clock = setInterval(draw, 1000);
	const watch = setInterval(() => lan.checked && !document.hidden && quietly(who()), 3000);
	node.addEventListener('close', () => (clearInterval(clock), clearInterval(watch)));
}
