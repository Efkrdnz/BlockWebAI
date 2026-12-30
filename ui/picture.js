// The user's own picture the way it is best compared: cut out of a plain background and standing upright, as the model does.
const SMALL = 220;
const known = new Map();

/** @param {string} url @returns {Promise<string>} the same address when there is nothing to cut */
export function upright(url) {
	if (!known.has(url)) known.set(url, cut(url).catch(() => url));
	return known.get(url);
}
async function cut(url) {
	const image = new Image();
	image.src = url;
	await image.decode();
	const scale = Math.min(1, 1100 / Math.max(image.naturalWidth, image.naturalHeight));
	const [w, h] = [image.naturalWidth, image.naturalHeight].map((side) => Math.max(1, Math.round(side * scale)));
	const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
	const pen = canvas.getContext('2d', { willReadFrequently: true });
	pen.imageSmoothingEnabled = scale !== 1;
	pen.drawImage(image, 0, 0, w, h);
	const sheet = pen.getImageData(0, 0, w, h);
	const { data } = sheet;
	const border = [];
	for (let x = 0; x < w; x += 3) border.push(x * 4, ((h - 1) * w + x) * 4);
	for (let y = 0; y < h; y += 3) border.push(y * w * 4, (y * w + w - 1) * 4);
	const clear = border.filter((at) => data[at + 3] < 20).length > border.length * 0.6;
	if (!clear) {
		const back = [0, 1, 2].map((i) => border.map((at) => data[at + i]).sort((a, b) => a - b)[border.length >> 1]);
		const far = (at) => Math.max(...back.map((value, i) => Math.abs(data[at + i] - value)));
		// A photo of a room has no background to take away.
		if (border.filter((at) => far(at) < 24).length < border.length * 0.85) return url;
		// From the edges inwards, so that white parts of the thing itself stay.
		const seen = new Uint8Array(w * h);
		const line = border.map((at) => at / 4);
		while (line.length) {
			const at = line.pop();
			if (seen[at]) continue;
			seen[at] = 1;
			const away = far(at * 4);
			if (away > 60) continue;
			data[at * 4 + 3] = away < 18 ? 0 : Math.round(((away - 18) / 42) * 255);
			const x = at % w;
			if (x) line.push(at - 1);
			if (x < w - 1) line.push(at + 1);
			if (at >= w) line.push(at - w);
			if (at < w * (h - 1)) line.push(at + w);
		}
		pen.putImageData(sheet, 0, 0);
	}
	const turn = lean(canvas);
	const [sin, cos] = [Math.abs(Math.sin(turn)), Math.abs(Math.cos(turn))];
	const big = Object.assign(document.createElement('canvas'), { width: Math.ceil(w * cos + h * sin), height: Math.ceil(w * sin + h * cos) });
	const brush = big.getContext('2d', { willReadFrequently: true });
	brush.translate(big.width / 2, big.height / 2);
	brush.rotate(turn);
	brush.drawImage(canvas, -w / 2, -h / 2);
	const [left, top, right, bottom] = bounds(big);
	if (right <= left) return url;
	const out = Object.assign(document.createElement('canvas'), { width: right - left + 1, height: bottom - top + 1 });
	out.getContext('2d').drawImage(big, -left, -top);
	return out.toDataURL('image/webp', 0.9);
}
function points(canvas, step) {
	const { width, height } = canvas;
	const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
	const found = [];
	for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) if (data[(y * width + x) * 4 + 3] > 110) found.push([x, y]);
	return found;
}
function bounds(canvas) {
	let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
	for (const [x, y] of points(canvas, 1)) [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
	return [left, top, right, bottom];
}
/** How far a long thing has to be turned to stand. What is up stays up. */
function lean(canvas) {
	const all = points(canvas, Math.max(1, Math.round(Math.max(canvas.width, canvas.height) / SMALL)));
	if (all.length < 30) return 0;
	const [mx, my] = [0, 1].map((i) => all.reduce((sum, point) => sum + point[i], 0) / all.length);
	let [xx, yy, xy] = [0, 0, 0];
	for (const [x, y] of all) (xx += (x - mx) ** 2), (yy += (y - my) ** 2), (xy += (x - mx) * (y - my));
	const spread = Math.hypot(xx - yy, 2 * xy);
	if ((xx + yy + spread) / (xx + yy - spread || 1) < 4) return 0;
	const axis = Math.atan2(2 * xy, xx - yy) / 2;
	const turn = axis > 0 ? Math.PI / 2 - axis : -Math.PI / 2 - axis;
	return Math.abs(turn) < 0.05 || Math.abs(turn) > 1.45 ? 0 : turn;
}
