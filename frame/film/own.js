// A picture of Blockbench's window without a browser that takes one: reads off the page where everything stands and paints
// it over again. Knows what Blockbench's panels are made of and no more: areas, lines, writing, icons, canvases.
const seen = (colour) => colour && colour !== 'transparent' && !/, 0\)$|\/ 0\)$/.test(colour);
const px = (value) => Number.parseFloat(value) || 0;

let sheet, taken = 0;
/**
 * Now and then Safari loses the canvas it is asked to read, when the graphics are busy. A new one, a moment later, is fine.
 * @returns {Promise<ImageBitmap>}
 */
export async function draw(stage, size) {
	for (let go = 1; ; go++) {
		try {
			const picture = await once(stage, size);
			taken++;
			return picture;
		} catch (error) {
			sheet = null;
			console.warn('[film] picture', taken, 'try', go, error);
			if (go === 8) throw new Error(`${error?.message ?? error} (picture ${taken}, window ${innerWidth} x ${innerHeight})`);
			await new Promise((resolve) => setTimeout(resolve, go * 250));
		}
	}
}
function once(stage, { width, height }) {
	sheet ??= Object.assign(document.createElement('canvas'), { width, height });
	const pen = sheet.getContext('2d'), scale = width / innerWidth;
	pen.setTransform(scale, 0, 0, scale, 0, 0);
	pen.globalAlpha = 1;
	pen.fillStyle = getComputedStyle(document.body).backgroundColor;
	pen.fillRect(0, 0, innerWidth, innerHeight);
	// A drawn canvas is empty again once the browser has shown it.
	stage.view.render();
	paint(document.body, pen, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, scale);
	return createImageBitmap(sheet);
}

function paint(node, pen, room, scale) {
	const style = getComputedStyle(node);
	if (style.display === 'none' || style.opacity === '0') return;
	const box = node.getBoundingClientRect(), contents = style.display === 'contents';
	const cuts = !contents && (style.overflowX !== 'visible' || style.overflowY !== 'visible') && node !== document.body;
	const inside = cuts ? { left: Math.max(room.left, box.left), top: Math.max(room.top, box.top), right: Math.min(room.right, box.right), bottom: Math.min(room.bottom, box.bottom) } : room;
	if (cuts && (inside.right <= inside.left || inside.bottom <= inside.top)) return;
	const near = box.right > room.left && box.left < room.right && box.bottom > room.top && box.top < room.bottom;
	pen.save();
	pen.globalAlpha *= Number(style.opacity);
	if (near && style.visibility === 'visible' && !contents) {
		area(style, box, pen);
		if (node instanceof HTMLCanvasElement || node instanceof HTMLImageElement) {
			pen.imageSmoothingEnabled = style.imageRendering === 'auto';
			if (node.width && node.height && (node.complete ?? true)) try { pen.drawImage(node, box.left, box.top, box.width, box.height); } catch {}
		} else if (node instanceof HTMLInputElement || node instanceof HTMLSelectElement) field(node, style, box, pen);
	}
	if (cuts) {
		pen.beginPath();
		pen.rect(inside.left, inside.top, inside.right - inside.left, inside.bottom - inside.top);
		pen.clip();
	}
	if (node instanceof SVGSVGElement) lines(node, pen, scale);
	else {
		if (near) before(node, box, pen);
		for (const child of node.childNodes) {
			if (child.nodeType === 1) paint(child, pen, inside, scale);
			else if (child.nodeType === 3 && near && style.visibility === 'visible' && child.data.trim()) writing(child, style, inside, pen);
		}
	}
	pen.restore();
}
function area(style, box, pen) {
	const round = Math.min(px(style.borderTopLeftRadius), box.height / 2, box.width / 2);
	if (seen(style.backgroundColor)) {
		pen.fillStyle = style.backgroundColor;
		pen.beginPath();
		pen.roundRect(box.left, box.top, box.width, box.height, round);
		pen.fill();
	}
	if (style.backgroundImage.includes('linear-gradient')) for (const fill of gradients(style.backgroundImage, box, pen).reverse()) {
		pen.fillStyle = fill;
		pen.fillRect(box.left, box.top, box.width, box.height);
	}
	for (const [side, x, y, w, h] of [['Top', 0, 0, 1, 0], ['Bottom', 0, 1, 1, 0], ['Left', 0, 0, 0, 1], ['Right', 1, 0, 0, 1]]) {
		const thick = px(style[`border${side}Width`]), colour = style[`border${side}Color`];
		if (!thick || style[`border${side}Style`] === 'none' || !seen(colour)) continue;
		pen.fillStyle = colour;
		pen.fillRect(box.left + x * (box.width - thick), box.top + y * (box.height - thick), w ? box.width : thick, h ? box.height : thick);
	}
}
/** Plain runs from side to side, such as the fields one picks a colour from. Patterns that repeat are left out. */
function gradients(images, { left, top, width, height }, pen) {
	return [...images.matchAll(/(?<!repeating-)linear-gradient\((?:([-\d.]+)deg|(to [a-z ]+))?,? ?((?:[^()]|\([^()]*\))*)\)/g)].map(([, degrees, to, stops]) => {
		const angle = ((degrees !== undefined ? Number(degrees) : { 'to top': 0, 'to right': 90, 'to left': 270 }[to] ?? 180) * Math.PI) / 180, [x, y] = [Math.sin(angle), -Math.cos(angle)];
		const half = (Math.abs(x) * width + Math.abs(y) * height) / 2, [cx, cy] = [left + width / 2, top + height / 2], fill = pen.createLinearGradient(cx - x * half, cy - y * half, cx + x * half, cy + y * half);
		const all = [...stops.matchAll(/((?:rgba?|color)\([^)]*\))(?: ([\d.]+)%)?/g)];
		all.forEach(([, colour, at], i) => fill.addColorStop(Math.min(1, at === undefined ? i / Math.max(1, all.length - 1) : at / 100), colour));
		return fill;
	});
}
function set(style, pen) {
	pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
	pen.fillStyle = style.color;
	pen.textBaseline = 'alphabetic';
	pen.textAlign = 'left';
}
function put(text, style, box, pen) {
	set(style, pen);
	const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = pen.measureText(text);
	pen.fillText(style.textTransform === 'uppercase' ? text.toUpperCase() : style.textTransform === 'capitalize' ? text.replace(/\b\w/g, (letter) => letter.toUpperCase()) : text, box.left, box.top + (box.height - up - down) / 2 + up);
}
const range = document.createRange();
function writing(node, style, room, pen) {
	range.selectNodeContents(node);
	const all = range.getClientRects(), [box] = all;
	if (!box || box.left > room.right || box.right < room.left || box.top > room.bottom || all[all.length - 1].bottom < room.top) return;
	const text = node.data.replace(/\s+/g, ' ');
	if (all.length < 2) return put(node.previousSibling ? text.trimEnd() : text.trim(), style, box, pen);
	// Several lines: a word belongs to the line it stands on.
	const rows = new Map();
	for (const { index, 0: word } of node.data.matchAll(/\S+/g)) {
		range.setStart(node, index);
		range.setEnd(node, index + word.length);
		const at = range.getBoundingClientRect(), key = Math.round(at.top);
		if (rows.has(key)) rows.get(key).text += ` ${word}`; else rows.set(key, { at, text: word });
	}
	for (const { at, text } of rows.values()) put(text, style, at, pen);
}
/** Icons are letters of a font, some of them put there by the style sheet. */
function before(node, box, pen) {
	const style = getComputedStyle(node, '::before'), text = /^"(.+)"$/.exec(style.content)?.[1];
	if (!text || style.display === 'none') return;
	set(style, pen);
	const wide = pen.measureText(text).width;
	put(text, style, { left: box.left + (box.width - wide) / 2, top: box.top, height: box.height }, pen);
}
function field(node, style, box, pen) {
	if (node.type === 'checkbox' || node.type === 'range' || node.type === 'color') return;
	const text = node instanceof HTMLSelectElement ? node.selectedOptions[0]?.text ?? '' : node.value;
	set(style, pen);
	const wide = pen.measureText(text).width, left = style.textAlign === 'center' ? (box.width - wide) / 2 : px(style.paddingLeft) + px(style.borderLeftWidth);
	pen.save();
	pen.beginPath();
	pen.rect(box.left, box.top, box.width, box.height);
	pen.clip();
	put(text, style, { left: box.left + left, top: box.top, height: box.height }, pen);
	pen.restore();
}
function lines(svg, pen, scale) {
	for (const shape of svg.querySelectorAll('path, line, rect, circle')) {
		const at = shape.getScreenCTM(), style = getComputedStyle(shape);
		if (!at || style.display === 'none') continue;
		const get = (name) => Number(shape.getAttribute(name)) || 0;
		const way = new Path2D(shape.tagName === 'path' ? shape.getAttribute('d') ?? '' : undefined);
		if (shape.tagName === 'line') (way.moveTo(get('x1'), get('y1')), way.lineTo(get('x2'), get('y2')));
		if (shape.tagName === 'rect') way.rect(get('x'), get('y'), get('width'), get('height'));
		if (shape.tagName === 'circle') way.arc(get('cx'), get('cy'), get('r'), 0, 7);
		pen.save();
		pen.setTransform(scale * at.a, scale * at.b, scale * at.c, scale * at.d, scale * at.e, scale * at.f);
		if (style.fill !== 'none' && seen(style.fill)) (pen.fillStyle = style.fill), pen.fill(way);
		if (style.stroke !== 'none' && seen(style.stroke)) (pen.strokeStyle = style.stroke), (pen.lineWidth = px(style.strokeWidth) || 1), pen.stroke(way);
		pen.restore();
	}
}
export async function probe(stage, { width, height }, say) {
	const make = (options) => { const canvas = Object.assign(document.createElement('canvas'), { width, height }); return [canvas, canvas.getContext('2d', options)]; };
	const attempt = async (name, work) => { const at = performance.now(); let end; try { end = `ok ${(await work()) ?? ''}`; } catch (error) { end = `NO ${error.message}`; } await say(`${name}: ${end} (${Math.round(performance.now() - at)} ms)`); };
	const fill = (pen, less = {}) => {
		const scale = width / innerWidth, before = pen.drawImage.bind(pen);
		if (less.canvas || less.image) pen.drawImage = (node, ...rest) => { if (less.canvas && node instanceof HTMLCanvasElement) return; if (less.image && node instanceof HTMLImageElement) return; before(node, ...rest); };
		if (less.text) pen.fillText = () => {};
		if (less.lines) pen.stroke = () => {}, pen.fill = () => {};
		if (less.clip) pen.clip = () => {};
		pen.setTransform(scale, 0, 0, scale, 0, 0);
		pen.fillStyle = '#123';
		pen.fillRect(0, 0, innerWidth, innerHeight);
		if (!less.render) stage.view.render();
		paint(document.body, pen, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, scale);
	};
	await say(`window ${innerWidth} x ${innerHeight}, ${document.querySelectorAll('canvas').length} canvases: ${[...document.querySelectorAll('canvas')].map((c) => `${c.width}x${c.height}`).join(' ')}`);
	await attempt('blank', async () => { const [c, pen] = make(); pen.fillRect(0, 0, 9, 9); await createImageBitmap(c); });
	const all = { plain: {}, 'no canvases': { canvas: 1 }, 'no images': { image: 1 }, 'no text': { text: 1 }, 'no lines': { lines: 1 }, 'no clip': { clip: 1 }, 'no pictures': { canvas: 1, image: 1 } };
	for (const [name, less] of Object.entries(all)) await attempt(name, async () => { const [c, pen] = make(); fill(pen, less); await createImageBitmap(c); });
	for (const [name, less] of Object.entries(all)) await attempt(`read often, ${name}`, async () => { const [c, pen] = make({ willReadFrequently: true }); fill(pen, less); await createImageBitmap(c); });
	for (const options of [undefined, { willReadFrequently: true }]) {
		const n = options ? 'read often' : 'plain';
		await attempt(`${n}, getImageData`, async () => { const [, pen] = make(options); fill(pen); const { data } = pen.getImageData(0, 0, width, height); return [data[0], data[1], data[2], data[3], data[(900 * width + 500) * 4]]; });
		await attempt(`${n}, VideoFrame`, async () => { const [c, pen] = make(options); fill(pen); const frame = new VideoFrame(c, { timestamp: 0 }); const text = `${frame.format} ${frame.codedWidth}`; frame.close(); return text; });
		await attempt(`${n}, toBlob`, async () => { const [c, pen] = make(options); fill(pen); return (await new Promise((done) => c.toBlob(done)))?.size; });
		await attempt(`${n}, by way of another`, async () => { const [c, pen] = make(options); fill(pen); const [d, second] = make(options); second.drawImage(c, 0, 0); await createImageBitmap(d); });
		await attempt(`${n}, a moment later`, async () => { const [c, pen] = make(options); fill(pen); await new Promise((done) => setTimeout(done, 500)); await createImageBitmap(c); });
	}
	await attempt('blank again', async () => { const [c, pen] = make(); pen.fillRect(0, 0, 9, 9); await createImageBitmap(c); });
}
