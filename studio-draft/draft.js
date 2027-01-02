// The clickable draft. Everything that moves here is worked out by frame/studio, the same code the app will use.
import * as THREE from 'three';
import { anglesFor, chainOf, copyPose, place, restPose, twin } from '../frame/studio/body.js';
import { compose, guess, poseAt } from '../frame/studio/compose.js';
import { joints, poseFrom, sight } from '../frame/studio/likeness.js';
import { reachFor } from '../frame/studio/reach.js';
import { KINDS, clean, mirrored } from '../frame/studio/stroke.js';
import { clipOf, figure, load } from './view.js';
import { PARTS, WORDS } from './words.js';

const $ = (id) => document.getElementById(id), V = (a) => new THREE.Vector3(...a), clamp = (x, a, b) => Math.min(b, Math.max(a, x));
let lang = 'en';
try { lang = localStorage.getItem('studio-lang') ?? ((navigator.language ?? '').startsWith('tr') ? 'tr' : 'en'); } catch { /* no storage, English */ }
const t = (key, fill = {}) => Object.entries(fill).reduce((s, [k, v]) => s.replace(`{${k}}`, v), WORDS[lang][key]);
const PENS = ['soft', 'hit', 'swing', 'shake', 'pace'];

const model = await load(window.MODEL), { body } = model, puppet = figure(model), scene = new THREE.Scene();
const glow = puppet.material.clone(); glow.color.setRGB(1.55, 1.4, 0.8);
scene.add(puppet.group);
const floor = new THREE.Mesh(new THREE.CircleGeometry(62, 48), new THREE.MeshBasicMaterial({ color: '#1d2229', transparent: true, opacity: 0.55 })); floor.rotation.x = -Math.PI / 2; floor.position.y = -0.15; scene.add(floor);
const part = (i) => { const n = body.bones[i].name; return PARTS[lang][n] ?? PARTS[lang][Object.keys(PARTS[lang]).find((k) => n.includes(k))] ?? n.replace(/_/g, ' '); };
const dots = joints(body), dotKey = (j) => { const n = body.bones[j.bone].name; return n === 'body' ? 'hips' : n === 'hammer' ? 'hammer_end' : n; };

// ---- what has been made
const has = (word) => window.MODEL.animations.find((a) => a.name.includes(word)), ready = (word) => clipOf(body, has(word));
const fresh = (id, name, o = {}) => ({ id, name, seconds: 1.4, loop: false, strokes: [], poses: [], fixes: [], finished: false, ...o });
const under = { idle: ready('misc.idle'), walk: ready('move.walk'), death: ready('misc.death') };
let clips = [fresh('idle', 'idle', { seconds: under.idle.seconds, loop: true }), fresh('walk', 'walk', { seconds: under.walk.seconds, loop: true }), fresh('attack', 'attack', { seconds: 2.3 }), fresh('hurt', 'hurt'), fresh('death', 'death', { seconds: under.death.seconds })];
{
	const rest = place(body, restPose(body)), bone = body.find('hammer'), from = V([15, 66, -6]), s = sight(90);
	const points = [[0, 0], [-22, 2], [-44, -6], [-42, 18], [-8, 33], [30, 24], [50, -14], [50, -56]].map(([r, y]) => from.clone().addScaledVector(s.right, r).addScaledVector(s.up, y));
	clips[2].strokes.push({ id: 1, bone, grip: from.clone().applyMatrix4(rest[bone].m.clone().invert()).toArray(), way: clean(new THREE.CatmullRomCurve3(points, false, 'centripetal').getPoints(90)).map((p) => p.toArray()), along: s.along.toArray(), kind: 'hit', start: 0.1, seconds: 2, reach: 'body', back: true, weight: 0.75 });
}
let at = 'attack', time = 0, playing = true, speed = 1, pen = 'hit', chosen = null, made = {}, past = [], count = 10, touched = false;
const clip = () => clips.find((c) => c.id === at);
/** Only what goes there and back fills a whole loop. Everything else happens once in it. */
const whole = (c, s) => c.loop && s.kind === 'swing';
const keep = () => { past.push(JSON.stringify(clips)); if (past.length > 60) past.shift(); };

/** What an AI would answer about weight and the rest of the body, written beforehand for the draft. */
function touch(stroke) {
	const side = body.bones[stroke.bone].side || 1, other = side > 0 ? 'left' : 'right';
	if (stroke.kind === 'hit') return { sink: 0.085, turns: [{ bone: 'jaw', at: 'top', turn: [-3, 0, 0] }, { bone: 'jaw', at: 'hit', turn: [-30, 0, 0] }, { bone: 'neck', at: 'top', turn: [14, 0, 0] }, { bone: 'neck', at: 'hit', turn: [-13, 0, 0] }, { bone: `${other}_arm`, at: 'top', turn: [48, 0, 26 * side] }, { bone: `${other}_arm`, at: 'hit', turn: [-42, 0, 34 * side] }, { bone: `${other}_forearm`, at: 'top', turn: [38, 0, 0] }, { bone: `${other}_forearm`, at: 'hit', turn: [12, 0, 0] }] };
	return { sink: 0.03, turns: [{ bone: 'neck', at: 'hit', turn: [-5, 4 * side, 0] }, { bone: `${other}_arm`, at: 'hit', turn: [7, 0, 6 * side] }] };
}
function work(c) {
	const strokes = c.strokes.flatMap((s) => {
		const one = { ...s, way: s.way.map(V), seconds: whole(c, s) ? c.seconds : Math.min(s.seconds, c.seconds), start: whole(c, s) ? s.start : Math.min(s.start, c.seconds), back: c.loop ? true : s.back };
		one.feel = { ...(c.finished ? touch(one) : { ...guess(body, one), sink: one.kind === 'hit' ? 0.03 : 0.008 }), weight: s.weight };
		const pair = s.twin ? twin(body, s.bone) : -1;
		return pair < 0 ? [one] : [one, { ...mirrored(one, pair), start: c.loop ? (s.start + c.seconds / 2 / (whole(c, s) ? s.rounds : 1)) % c.seconds : s.start, feel: { ...one.feel, turns: [] } }];
	});
	const poses = c.poses.flatMap((p) => { const pose = (p.pose ??= poseFrom(body, p.marks, { yaw: p.yaw }).pose), q = { t: p.t, pose: { rot: Float64Array.from(Object.values(pose.rot)), pos: Float64Array.from(Object.values(pose.pos)) } }; return p.hold > 0.02 ? [q, { ...q, t: Math.min(c.seconds, p.t + p.hold) }] : [q]; });
	return compose(body, { seconds: c.seconds, length: c.seconds, loop: c.loop, strokes, poses, fixes: c.fixes, under: under[c.id] });
}
function change(what, { silent = false, replay = false } = {}) {
	if (!silent) keep();
	what?.();
	delete made[at];
	if (replay) { time = 0; playing = true; }
	draw();
}
const now = () => (made[at] ??= work(clip()));

// ---- the view
const gl = $('gl'), ink = $('ink'), stage = $('stage'), renderer = new THREE.WebGLRenderer({ canvas: gl, antialias: true, alpha: true }), camera = new THREE.PerspectiveCamera(22, 1, 1, 3000), mid = new THREE.Vector3(0, 46, -6);
let yaw = 78, tilt = 7, wantYaw = null, W = 1, H = 1, over = null, line = null, turning = null, held = null;
function fit() {
	const box = stage.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
	W = box.width; H = box.height; renderer.setPixelRatio(dpr); renderer.setSize(W, H, false); ink.width = W * dpr; ink.height = H * dpr; camera.aspect = W / H; camera.updateProjectionMatrix();
}
function aim() {
	const a = (yaw * Math.PI) / 180, b = (tilt * Math.PI) / 180, far = (62 / Math.tan((11 * Math.PI) / 180)) * Math.max(1, 1.12 / camera.aspect);
	camera.position.set(Math.sin(a) * Math.cos(b), Math.sin(b), -Math.cos(a) * Math.cos(b)).multiplyScalar(far).add(mid); camera.lookAt(mid); camera.updateMatrixWorld();
}
const ray = new THREE.Raycaster(), spot = (e) => { const b = stage.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
const shoot = ([x, y]) => (ray.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, 1 - (y / H) * 2), camera), ray);
const under2 = (p) => shoot(p).intersectObjects(puppet.meshes, false)[0];
const flat = (v) => { const p = v.clone().project(camera); return [((p.x + 1) / 2) * W, ((1 - p.y) / 2) * H]; };
const onPlane = (p, plane) => shoot(p).ray.intersectPlane(plane, new THREE.Vector3());

/** A felt pen's line: wide where it is slow, an arrowhead at its end. */
function marker(g, points, colour, { alpha = 1, wide = 9, dash } = {}) {
	if (points.length < 2) return;
	g.save(); g.globalAlpha = alpha; g.lineJoin = g.lineCap = 'round';
	const path = () => { g.beginPath(); points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); };
	if (dash) { g.setLineDash([2, 9]); g.lineWidth = 3.5; g.strokeStyle = colour; path(); g.stroke(); g.restore(); return; }
	const [x, y] = points.at(-1), back = points[Math.max(0, points.findLastIndex(([a, b]) => Math.hypot(a - x, b - y) > 20))], angle = Math.atan2(y - back[1], x - back[0]), head = 22;
	for (const [extra, style] of [[4, '#14171bcc'], [0, colour]]) {
		g.strokeStyle = g.fillStyle = style; g.lineWidth = wide + extra; path(); g.stroke();
		g.beginPath(); g.moveTo(x + Math.cos(angle) * (head * 0.75 + extra), y + Math.sin(angle) * (head * 0.75 + extra)); for (const s of [1, -1]) g.lineTo(x - Math.cos(angle - s * 0.9) * (head * 0.72 + extra), y - Math.sin(angle - s * 0.9) * (head * 0.72 + extra)); g.closePath(); g.fill();
	}
	g.restore();
}
function paint() {
	const g = ink.getContext('2d'), dpr = ink.width / W, c = clip();
	g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
	c.strokes.forEach((s, i) => {
		const on = chosen?.id === s.id, points = s.way.filter((_, k) => k % 2 === 0).map((p) => flat(V(p))), report = made[at]?.report.find((r) => r.stroke.id === s.id);
		marker(g, points, KINDS[s.kind].colour, { alpha: line ? 0.25 : on ? 1 : playing ? 0.55 : 0.85, wide: on ? 10 : 8 });
		if (report && report.short > body.size * 0.05) marker(g, report.real.filter((_, k) => k % 2 === 0).map(flat), '#ffffff', { dash: true });
		const [x, y] = points[0]; g.fillStyle = '#14171b'; g.beginPath(); g.arc(x, y, 12, 0, 7); g.fill(); g.fillStyle = KINDS[s.kind].colour; g.beginPath(); g.arc(x, y, 10, 0, 7); g.fill(); g.fillStyle = '#14171b'; g.font = "700 13px Archivo, sans-serif"; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(i + 1, x, y + 0.5);
	});
	if (line) marker(g, line.points, KINDS[pen].colour);
	if (held) { const [x, y] = flat(held.to); g.strokeStyle = '#86dbad'; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 13, 0, 7); g.stroke(); const a = flat(held.from); g.setLineDash([3, 6]); g.beginPath(); g.moveTo(...a); g.lineTo(x, y); g.stroke(); g.setLineDash([]); }
}
let before = 0, pause = 0;
function tick(ms) {
	requestAnimationFrame(tick);
	const step = Math.min(0.05, (ms - before) / 1000) * speed; before = ms;
	const c = clip(), m = now();
	if (playing && !line && !held) {
		time += step;
		if (time >= c.seconds) { if (c.loop) time %= c.seconds; else if ((pause += step) > 0.5) { time = 0; pause = 0; } else time = c.seconds; }
		else pause = 0;
	}
	if (wantYaw !== null) { yaw += (wantYaw - yaw) * 0.2; if (Math.abs(wantYaw - yaw) < 0.3) { yaw = wantYaw; wantYaw = null; } }
	aim(); puppet.show(held?.pose ?? poseAt(m, time));
	const lit = line?.chain ?? held?.chain ?? over?.chain ?? (chosen?.bone !== undefined ? [chosen.bone] : []);
	puppet.meshes.forEach((mesh, i) => (mesh.material = lit.includes(i) ? glow : puppet.material));
	renderer.render(scene, camera); paint(); clock();
}

// ---- drawing on the model
const reachOf = (kind, bone) => (kind === 'hit' && ['arm', 'held'].includes(body.bones[bone].role) ? 'body' : 'limb');
stage.addEventListener('pointerdown', (e) => {
	if (e.target.closest('button')) return;
	try { stage.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
	const p = spot(e);
	aim();
	const hit = under2(p);
	if (!hit) { turning = { p, yaw, tilt, moved: false }; return; }
	const bone = hit.object.userData.bone, grip = hit.point.clone().applyMatrix4(puppet.frames[bone].m.clone().invert()), along = ray.ray.direction.clone(), plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), hit.point);
	touched = true; $('hint').hidden = true;
	if (pen === 'fix') { playing = false; const pose = copyPose(poseAt(now(), time)); held = { bone, grip, along, plane, from: hit.point.clone(), to: hit.point.clone(), base: pose, pose, chain: chainOf(body, bone, 'limb') }; }
	else line = { bone, grip, along, plane, points: [p], ways: [hit.point.clone()], times: [e.timeStamp], t: time, chain: chainOf(body, bone, reachOf(pen, bone) === 'body' ? 'limb' : reachOf(pen, bone)) };
	over = null; $('tag').hidden = true;
});
stage.addEventListener('pointermove', (e) => {
	const p = spot(e);
	if (line) { const [x, y] = line.points.at(-1); if (Math.hypot(p[0] - x, p[1] - y) < 2.5) return; const w = onPlane(p, line.plane); if (w) line.points.push(p), line.ways.push(w), line.times.push(e.timeStamp); return; }
	if (held) { const w = onPlane(p, held.plane); if (!w) return; held.to = w; held.pose = reachFor(body, copyPose(held.base), held.chain, [{ bone: held.bone, grip: held.grip, to: w, along: held.along }], held.base, { steps: 30, ease: 0.008 }); return; }
	if (turning) { const dx = p[0] - turning.p[0], dy = p[1] - turning.p[1]; if (Math.hypot(dx, dy) > 4) turning.moved = true; if (turning.moved) { wantYaw = null; yaw = turning.yaw + dx * 0.45; tilt = clamp(turning.tilt + dy * 0.3, -12, 70); } return; }
	if (e.pointerType === 'touch') return;
	const hit = under2(p); over = null;
	if (hit) { const bone = hit.object.userData.bone; over = { chain: [bone] }; $('tag').textContent = part(bone); $('tag').style.left = `${Math.min(p[0], W - 130)}px`; $('tag').style.top = `${p[1]}px`; }
	$('tag').hidden = !hit; stage.classList.toggle('on-part', !!hit);
});
stage.addEventListener('pointerleave', () => { over = null; $('tag').hidden = true; });
const end = () => {
	if (turning) { if (!turning.moved && chosen) { chosen = null; draw(); } turning = null; return; }
	if (held) {
		const h = held; held = null;
		if (h.to.distanceTo(h.from) < 1) return;
		const c = clip();
		change(() => { const fix = { id: ++count, bone: h.bone, grip: h.grip.toArray(), to: h.to.toArray(), along: h.along.toArray(), t: time, spread: Math.min(0.3, c.seconds / 3) }; c.fixes.push(fix); chosen = { type: 'fix', id: fix.id, bone: h.bone }; });
		return;
	}
	if (!line) return;
	const l = line, c = clip(); line = null;
	const long = l.points.reduce((s, p, i) => s + (i ? Math.hypot(p[0] - l.points[i - 1][0], p[1] - l.points[i - 1][1]) : 0), 0);
	if (long < 14) { const on = c.strokes.find((s) => s.bone === l.bone); chosen = on ? { type: 'stroke', id: on.id } : null; draw(); return; }
	change(() => {
		const start = c.loop ? l.t : l.t > c.seconds - 0.35 ? 0 : l.t, first = l.times[0], total = l.ways.reduce((s, p, i) => s + (i ? p.distanceTo(l.ways[i - 1]) : 0), 0);
		let sum = 0; const drawn = l.ways.map((p, i) => ({ t: (l.times[i] - first) / 1000, s: (sum += i ? p.distanceTo(l.ways[i - 1]) : 0) / total }));
		const seconds = pen === 'pace' ? clamp(drawn.at(-1).t / 0.66, 0.4, 5) : KINDS[pen].seconds;
		const s = { id: ++count, bone: l.bone, grip: l.grip.toArray(), way: clean(l.ways).map((p) => p.toArray()), along: l.along.toArray(), kind: pen, start: +start.toFixed(2), seconds, reach: reachOf(pen, l.bone), back: true, weight: body.bones[l.bone].role === 'held' ? 0.75 : 0.5, rounds: Math.max(1, Math.round(c.seconds / 1.6)), pen: drawn };
		c.strokes.push(s); chosen = { type: 'stroke', id: s.id };
		if (!c.loop) c.seconds = Math.max(c.seconds, +(s.start + s.seconds + 0.15).toFixed(2));
	}, { replay: !c.loop });
	playing = true;
};
stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', () => { line = held = turning = null; });

// ---- around it
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`), pressed = (on) => `aria-pressed="${!!on}"`;
const picked = () => { const c = clip(); return chosen && { stroke: c.strokes, pose: c.poses, fix: c.fixes }[chosen.type].find((x) => x.id === chosen.id); };
const nameOf = (c) => WORDS[lang][c.name] ?? t('move', { n: c.name });
function clock() {
	const c = clip(), box = $('rows').querySelector('.head-line');
	$('clock').textContent = t('seconds', { a: time.toFixed(2), b: c.seconds.toFixed(2) });
	if (box) box.style.left = `calc((100% - var(--label)) * ${clamp(time / c.seconds, 0, 1)})`;
}
function draw() {
	const c = clip();
	now();
	document.documentElement.lang = lang;
	document.querySelectorAll('#lang button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.lang === lang));
	$('title').textContent = t('title');
	$('clips').innerHTML = clips.map((x) => `<button data-clip="${x.id}" ${pressed(x.id === at)}>${esc(nameOf(x))}</button>`).join('') + `<button data-do="new">+ ${t('more')}</button>`;
	$('views').innerHTML = `<button data-yaw="25">${t('front')}</button><button data-yaw="78">${t('side')}</button>`;
	$('pens').innerHTML = PENS.map((k) => `<button class="pen" data-pen="${k}" style="--c:${KINDS[k].colour}" ${pressed(pen === k)}>${t(k)}<span>${t(`${k}About`)}</span></button>`).join('') + `<i></i><button class="pen" data-pen="fix" style="--c:#86dbad" ${pressed(pen === 'fix')}>${t('fix')}<span>${t('fixAbout')}</span></button>`;
	const ask = pen === 'fix' ? !clips.some((x) => x.fixes.length) && !chosen : !touched || !(c.strokes.length || c.poses.length || under[c.id]);
	$('hint').hidden = !ask || !!chosen; $('hint').innerHTML = `<strong>${t(pen === 'fix' ? 'hintFixTitle' : 'hintTitle')}</strong>${t(pen === 'fix' ? 'hintFix' : 'hint')}`;
	$('go').innerHTML = `<button class="main" data-do="play">${t(playing ? 'stop' : 'play')}</button><span class="clock" id="clock"></span><button data-do="half" ${pressed(speed < 1)} style="${speed < 1 ? 'background:var(--tape);color:var(--ink);border-color:var(--tape)' : ''}">${t('half')}</button><span class="gap"></span>${under[c.id] ? '' : `<button class="bare" data-do="shorter">${t('shorter')}</button><button class="bare" data-do="longer">${t('longer')}</button>`}<button data-do="undo" ${past.length ? '' : 'disabled'}>${t('undo')}</button>`;
	const x = (v) => `${(100 * v) / c.seconds}%`;
	$('rows').innerHTML = `<span>${t('poses')}</span><div class="row tall" data-row>${c.poses.map((p) => `<button class="shot" data-pose="${p.id}" style="left:${x(p.t)}" ${pressed(chosen?.id === p.id)} aria-label="${t('poses')}"><img src="${p.src}" alt=""></button>`).join('')}</div>
		<span>${t('arrows')}</span><div class="row" data-row style="height:${Math.max(1, c.strokes.length) * 32 + 2}px">${c.strokes.map((s, i) => { const r = made[at].report.find((q) => q.stroke.id === s.id), w = whole(c, s) ? c.seconds : s.seconds, l = whole(c, s) ? 0 : s.start; return `<button class="bar" data-stroke="${s.id}" style="--c:${KINDS[s.kind].colour};left:${x(l)};width:${x(Math.min(w, c.seconds - l))};top:${2 + i * 32}px;bottom:auto;height:30px" ${pressed(chosen?.id === s.id)}>${i + 1} ${esc(part(s.bone))}${r?.hit ? `<u style="left:${(100 * (r.hit - s.start)) / w}%"></u>` : ''}${whole(c, s) ? '' : '<i></i>'}</button>`; }).join('')}</div>
		<span>${t('fixes')}</span><div class="row" data-row>${c.fixes.map((f) => `<button class="dot" data-fix="${f.id}" style="left:${x(f.t)}" ${pressed(chosen?.id === f.id)} aria-label="${t('fix')}"></button>`).join('')}</div><div class="head-line"></div>`;
	$('rows').style.setProperty('--label', matchMedia('(max-width: 900px)').matches ? '58px' : '74px');
	side(); clock();
}
function side() {
	const c = clip(), one = picked(), el = $('side'), scroll = el.scrollTop;
	const slider = (id, label, value, min, max, low, high, step = 0.01) => `<label class="field"><span>${label}</span><input type="range" id="${id}" data-slide="${id}" min="${min}" max="${max}" step="${step}" value="${value}"><div class="ends"><span>${low}</span><span>${high}</span></div></label>`;
	const choice = (label, key, options) => `<div class="field"><span>${label}</span><div class="chips">${options.map(([v, w]) => `<button data-set="${key}" data-value="${v}" ${pressed(String(one[key]) === String(v))}>${w}</button>`).join('')}</div></div>`;
	if (!one) {
		const drawn = c.strokes.length;
		el.innerHTML = `<h2>${esc(nameOf(c))}</h2><p class="lead">${t(under[c.id] ? 'ready' : 'lead')}</p>
			${drawn ? `<div class="field"><button class="main" data-do="finish">${t(c.finished ? 'without' : 'finish')}</button><p class="lead">${t('finishAbout')}</p>${c.finished ? `<p class="note">${t('draftAi')}</p>` : ''}</div>` : ''}
			${under[c.id] ? '' : `<hr><h2>${t('tray')}</h2><p class="lead">${t('trayAbout')}</p><div class="tray">${Object.entries(window.PICTURES).map(([k, p]) => `<button data-picture="${k}"><img src="${p.src}" alt="">${t(k)}</button>`).join('')}<button class="add" data-do="own">+<br>${t('add')}</button></div><input type="file" id="file" accept="image/*" hidden>`}`;
	} else if (chosen.type === 'stroke') {
		const n = c.strokes.indexOf(one) + 1, r = made[at].report.find((q) => q.stroke.id === one.id);
		el.innerHTML = `<h2>${t('arrow', { n, part: esc(part(one.bone)) })}</h2>${r && r.short > body.size * 0.05 ? `<p class="note">${t('short')}</p>` : ''}
			${choice(t('kind'), 'kind', PENS.map((k) => [k, t(k)]))}${chainOf(body, one.bone, 'body').length > 1 ? choice(t('reach'), 'reach', [['alone', t('alone')], ...(chainOf(body, one.bone, 'limb').length > 1 ? [['limb', t(['arm', 'leg', 'held'].includes(body.bones[one.bone].role) ? 'limb' : 'joined')]] : []), ['body', t('body')]]) : ''}
			${whole(c, one) ? slider('rounds', t('rounds'), one.rounds, 1, Math.max(3, Math.round(c.seconds * 2)), t('seldom'), t('often'), 1) : slider('seconds', t('time'), one.seconds, 0.3, 4, t('fast'), t('slow'))}${slider('weight', t('weight'), one.weight, 0, 1, t('light'), t('heavy'))}
			${c.loop ? '' : choice(t('back'), 'back', [[true, t('goesBack')], [false, t('stays')]])}
			${twin(body, one.bone) >= 0 ? `<div class="chips"><button data-do="twin" ${pressed(one.twin)}>${t('twin')}</button></div>` : ''}
			<div class="two push"><button data-do="done">${t('done')}</button><button class="risky" data-do="remove">${t('remove')}</button></div>`;
	} else if (chosen.type === 'pose') {
		const links = one.marks.map((m, i) => { for (let b = body.bones[m.bone].parent; b >= 0; b = body.bones[b].parent) { const j = one.marks.findIndex((o) => o.bone === b); if (j >= 0) return [i, j]; } return null; }).filter(Boolean);
		el.innerHTML = `<h2>${t(one.title)}</h2><p class="lead">${t('poseAbout')}</p>${one.title === 'own' ? `<p class="note">${t('draftDots')}</p>` : ''}
			<div class="paper" id="paper"><img src="${one.src}" alt=""><svg viewBox="0 0 ${one.w} ${one.h}">${links.map(([a, b]) => `<line data-a="${a}" data-b="${b}" x1="${one.marks[a].x}" y1="${one.marks[a].y}" x2="${one.marks[b].x}" y2="${one.marks[b].y}" stroke="${body.bones[one.marks[a].bone].side < 0 ? '#2f8fd0' : body.bones[one.marks[a].bone].side > 0 ? '#e0483c' : '#14171b'}" stroke-width="${one.w / 110}" opacity=".65"/>`).join('')}${one.marks.map((m, i) => `<circle data-dot="${i}" cx="${m.x}" cy="${m.y}" r="${one.w / 48}" fill="${body.bones[m.bone].side < 0 ? '#2f8fd0' : body.bones[m.bone].side > 0 ? '#e0483c' : '#14171b'}" stroke="#fff" stroke-width="${one.w / 160}"><title>${esc(part(m.bone))}</title></circle>`).join('')}</svg></div>
			${slider('yaw', t('from'), one.yaw, 0, 180, t('fromFront'), t('fromBack'), 1)}${slider('hold', t('hold'), one.hold, 0, 1.5, '0', '1.5')}
			<div class="two push"><button data-do="done">${t('done')}</button><button class="risky" data-do="remove">${t('remove')}</button></div>`;
	} else el.innerHTML = `<h2>${t('fixTitle', { t: one.t.toFixed(2), part: esc(part(one.bone)) })}</h2><p class="lead">${t('hintFix')}</p>${slider('spread', t('around'), one.spread, 0.05, Math.max(0.3, c.seconds / 2), t('little'), t('much'))}<div class="two push"><button data-do="done">${t('done')}</button><button class="risky" data-do="remove">${t('remove')}</button></div>`;
	el.scrollTop = scroll;
}
function addPose(title, src, w, h, yaw0, marks) {
	const c = clip();
	change(() => {
		const pose = { id: ++count, title, src, w, h, yaw: yaw0, marks, hold: title === 'landed' ? 0.3 : 0.08, t: +clamp(playing || time < 0.05 ? (c.poses.length ? Math.max(...c.poses.map((p) => p.t + p.hold)) + 0.35 : 0.7) : time, 0.05, 20).toFixed(2) };
		c.poses.push(pose); c.seconds = Math.max(c.seconds, +(pose.t + pose.hold + 0.6).toFixed(2)); chosen = { type: 'pose', id: pose.id }; time = pose.t; playing = false;
	});
}
const picture = (k) => { const p = window.PICTURES[k]; addPose(k, p.src, p.w, p.h, p.yaw, dots.filter((j) => p.joints[dotKey(j)]).map((j) => ({ bone: j.bone, grip: j.grip, ...p.joints[dotKey(j)] }))); };
document.addEventListener('change', async (e) => {
	if (e.target.id !== 'file' || !e.target.files[0]) return;
	const url = URL.createObjectURL(e.target.files[0]), image = new Image(); image.src = url;
	try { await image.decode(); } catch { return; }
	const k = Math.min(1, 700 / Math.max(image.width, image.height)), canvas = Object.assign(document.createElement('canvas'), { width: Math.round(image.width * k), height: Math.round(image.height * k) });
	canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height); URL.revokeObjectURL(url);
	const s = sight(45), w = canvas.width, h = canvas.height, size = (h * 0.7) / 66;
	addPose('own', canvas.toDataURL('image/jpeg', 0.85), w, h, 45, dots.map((j) => ({ bone: j.bone, grip: j.grip, x: w / 2 + V(j.rest).dot(s.right) * size, y: h * 0.9 - j.rest[1] * size })));
});
document.addEventListener('click', (e) => {
	const b = e.target.closest('button'); if (!b) return;
	const d = b.dataset, c = clip(), one = picked();
	if (d.lang) { lang = d.lang; try { localStorage.setItem('studio-lang', lang); } catch { /* fine without */ } draw(); }
	else if (d.clip) { at = d.clip; chosen = null; time = 0; playing = true; draw(); }
	else if (d.pen) { pen = d.pen; if (pen === 'fix') playing = false; if (chosen?.type === 'stroke' && pen !== 'fix') chosen = null; draw(); }
	else if (d.yaw) { wantYaw = +d.yaw; tilt = 7; }
	else if (d.picture) picture(d.picture);
	else if (d.set) change(() => { one[d.set] = d.value === 'true' ? true : d.value === 'false' ? false : d.value; if (d.set === 'kind') one.seconds = KINDS[d.value].seconds; }, { replay: !c.loop });
	else if (d.do === 'play') { playing = !playing; if (playing && time >= c.seconds - 0.01) time = 0; draw(); }
	else if (d.do === 'half') { speed = speed < 1 ? 1 : 0.5; draw(); }
	else if (d.do === 'undo' && past.length) { clips = JSON.parse(past.pop()); made = {}; if (!clip()) at = 'attack'; chosen = null; draw(); }
	else if (d.do === 'new') { keep(); const n = clips.length - 4; clips.push(fresh(`m${++count}`, String(n))); at = clips.at(-1).id; chosen = null; time = 0; draw(); }
	else if (d.do === 'finish') change(() => { c.finished = !c.finished; }, { replay: !c.loop });
	else if (d.do === 'twin') change(() => { one.twin = !one.twin; });
	else if (d.do === 'done') { chosen = null; draw(); }
	else if (d.do === 'remove') change(() => { for (const k of ['strokes', 'poses', 'fixes']) c[k] = c[k].filter((x) => x.id !== chosen.id); chosen = null; });
	else if (d.do === 'own') $('file').click();
	else if (d.do === 'shorter' || d.do === 'longer') change(() => { const k = d.do === 'longer' ? 1.15 : 1 / 1.15, n = clamp(c.seconds * k, 0.4, 12), f = n / c.seconds; for (const s of c.strokes) s.start *= f, (s.seconds *= f); for (const p of c.poses) p.t *= f, (p.hold *= f); for (const x of c.fixes) x.t *= f, (x.spread *= f); c.seconds = +n.toFixed(2); });
});
let sliding = null;
document.addEventListener('input', (e) => { const k = e.target.dataset.slide, one = picked(); if (!k || !one) return; if (sliding !== e.target) keep(), (sliding = e.target); one[k] = +e.target.value; if (k === 'yaw') delete one.pose; if (chosen.type === 'stroke' && !clip().loop) clip().seconds = Math.max(clip().seconds, +(one.start + one.seconds + 0.1).toFixed(2)); delete made[at]; });
document.addEventListener('change', (e) => { if (e.target.dataset.slide) { sliding = null; if (chosen?.type !== 'pose' && !clip().loop && chosen?.type !== 'fix') time = 0, (playing = true); draw(); } });

// ---- dragging on the timeline and on the picture
let grab = null;
document.addEventListener('pointerdown', (e) => {
	const row = e.target.closest('[data-row]'), circle = e.target.closest('[data-dot]'), c = clip();
	if (circle) { keep(); grab = { dot: +circle.dataset.dot, one: picked() }; e.preventDefault(); return; }
	if (!row) return;
	const box = row.getBoundingClientRect(), item = e.target.closest('button'), to = (x) => clamp((x - box.left) / box.width, 0, 1) * c.seconds;
	if (!item) { time = to(e.clientX); playing = false; grab = { to, seek: true }; draw(); return; }
	const type = item.dataset.stroke ? 'stroke' : item.dataset.pose ? 'pose' : 'fix', id = +(item.dataset.stroke ?? item.dataset.pose ?? item.dataset.fix);
	chosen = { type, id }; const one = picked(); if (type === 'fix') chosen.bone = one.bone;
	grab = { to, one, type, x: e.clientX, from: one.start ?? one.t, long: one.seconds, size: e.target.tagName === 'I', scale: c.seconds / box.width, moved: false };
	if (type !== 'stroke') { time = one.t; playing = false; }
	draw();
});
document.addEventListener('pointermove', (e) => {
	if (!grab) return;
	const c = clip();
	if (grab.dot !== undefined) {
		const box = $('paper').querySelector('svg').getBoundingClientRect(), m = grab.one.marks[grab.dot];
		m.x = ((e.clientX - box.left) / box.width) * grab.one.w; m.y = ((e.clientY - box.top) / box.height) * grab.one.h; delete m.hidden;
		const svg = $('paper').querySelector('svg'), dot = svg.querySelector(`[data-dot="${grab.dot}"]`); dot.setAttribute('cx', m.x); dot.setAttribute('cy', m.y);
		svg.querySelectorAll('line').forEach((l) => { if (+l.dataset.a === grab.dot) l.setAttribute('x1', m.x), l.setAttribute('y1', m.y); if (+l.dataset.b === grab.dot) l.setAttribute('x2', m.x), l.setAttribute('y2', m.y); });
		delete grab.one.pose; delete made[at]; return;
	}
	if (grab.seek) { time = grab.to(e.clientX); return; }
	const d = (e.clientX - grab.x) * grab.scale;
	if (!grab.moved && Math.abs(e.clientX - grab.x) < 4) return;
	if (!grab.moved) keep(), (grab.moved = true);
	if (grab.size) grab.one.seconds = clamp(grab.long + d, 0.3, c.seconds - grab.one.start);
	else if (grab.type === 'stroke') { if (!whole(c, grab.one)) grab.one.start = clamp(grab.from + d, 0, Math.max(0, c.seconds - grab.one.seconds)); }
	else { grab.one.t = clamp(grab.from + d, 0, c.seconds); time = grab.one.t; }
	delete made[at]; draw();
});
document.addEventListener('pointerup', () => { if (grab) { grab = null; draw(); } });
document.addEventListener('keydown', (e) => {
	if (e.target.tagName === 'INPUT') return;
	if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); playing = !playing; draw(); }
	else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); document.querySelector('[data-do="undo"]')?.click(); }
	else if ((e.key === 'Delete' || e.key === 'Backspace') && chosen) document.querySelector('[data-do="remove"]')?.click();
});
addEventListener('resize', fit); new ResizeObserver(fit).observe(stage);
fit(); draw(); requestAnimationFrame(tick);
window.studio = { get clip() { return clip(); }, set: (o) => { if ('time' in o) time = o.time; if ('playing' in o) playing = o.playing; if ('yaw' in o) yaw = o.yaw; draw(); }, flat, puppet, body };
