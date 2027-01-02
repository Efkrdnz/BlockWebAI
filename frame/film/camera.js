// The film's camera and its developing room, in a worker of its own: takes a picture of the whole window through the
// browser's own developer line, turns it into H.264 with the browser's own encoder, and hands the finished piece over.
let line, encoder, size, fps, sink, bits = 4_000_000;
let next = 1, count = 0, problem = null, page = null;
const calls = new Map(), sizes = [], keys = [], pieces = [];
let last = -1;
/** As mp4 numbers them: primaries, curve, matrix, full range. */
const colourOf = (space) => (space?.matrix ? [{ bt709: 1, bt470bg: 5, smpte170m: 6 }[space.primaries] ?? 1, { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 }[space.transfer] ?? 1, { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 }[space.matrix] ?? 1, space.fullRange ? 1 : 0] : [0, 0, 0, 0]);
let about = null, raw = false, sending = Promise.resolve();
const KEY_EVERY = 4;

const say = (message, transfer) => postMessage(message, transfer ?? []);
function call(method, params = {}, session = page) {
	return new Promise((resolve, reject) => {
		const id = next++;
		calls.set(id, { resolve, reject });
		line.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
	});
}
async function connect(address, here) {
	line = new WebSocket(address);
	await new Promise((resolve, reject) => ((line.onopen = resolve), (line.onerror = () => reject(new Error('The browser does not let its window be filmed.')))));
	line.onmessage = ({ data }) => {
		const message = JSON.parse(data), waiting = calls.get(message.id);
		if (!waiting) return;
		calls.delete(message.id);
		if (message.error) waiting.reject(new Error(message.error.message)); else waiting.resolve(message.result);
	};
	line.onclose = () => { for (const { reject } of calls.values()) reject(new Error('The browser was closed.')); };
	const { targetInfos } = await call('Target.getTargets'), target = targetInfos.find((one) => one.type === 'page' && one.url === here);
	page = (await call('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
}
const bytes = (text) => (Uint8Array.fromBase64 ? Uint8Array.fromBase64(text) : Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)));

/** The best H.264 that this browser can write. None: raw pictures go out, for a program on the computer that can. */
async function develop() {
	const [width, height] = size;
	for (const codec of ['avc1.64002a', 'avc1.640033', 'avc1.4d002a', 'avc1.42002a', 'avc1.420033']) for (const how of [{ hardwareAcceleration: 'no-preference' }, { hardwareAcceleration: 'prefer-software' }]) {
		const wish = { codec, width, height, framerate: fps, bitrate: bits, bitrateMode: 'variable', latencyMode: 'quality', avc: { format: 'avc' }, ...how };
		if (typeof VideoEncoder !== 'function') return null;
		if ((await VideoEncoder.isConfigSupported(wish).catch(() => null))?.supported) return wish;
	}
	return null;
}
function begin(wish) {
	encoder = new VideoEncoder({
		output(chunk, meta) {
			if (chunk.timestamp < last) problem = new Error('The pictures came out of order.');
			last = chunk.timestamp;
			if (meta?.decoderConfig) about ??= { colour: colourOf(meta.decoderConfig.colorSpace), codec: meta.decoderConfig.codec, description: new Uint8Array(meta.decoderConfig.description).toBase64?.() ?? btoa(String.fromCharCode(...new Uint8Array(meta.decoderConfig.description))) };
			const data = new Uint8Array(chunk.byteLength);
			chunk.copyTo(data);
			pieces.push(data);
			sizes.push(data.length);
			if (chunk.type === 'key') keys.push(sizes.length - 1);
		},
		error(error) { problem = error; },
	});
	encoder.configure(wish);
}
let sheet;
/**
 * The picture in the colours of television, as every player and every phone expects them. Left to the browser, each
 * system would choose something else, and some players would show it washed out.
 */
function tuned(picture) {
	const [width, height] = size, half = width >> 1;
	sheet ??= new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false });
	sheet.drawImage(picture, 0, 0, width, height);
	picture.close?.();
	const pixels = new Uint32Array(sheet.getImageData(0, 0, width, height).data.buffer), out = new Uint8Array((width * height * 3) / 2), u = width * height, v = u + (u >> 2);
	for (let y = 0; y < height; y += 2) {
		for (let x = 0; x < width; x += 2) {
			let r = 0, g = 0, b = 0;
			for (let n = 0; n < 4; n++) {
				const at = (y + (n >> 1)) * width + x + (n & 1), p = pixels[at], pr = p & 255, pg = (p >> 8) & 255, pb = (p >> 16) & 255;
				out[at] = (11966 * pr + 40254 * pg + 4064 * pb + 1081344) >> 16;
				(r += pr), (g += pg), (b += pb);
			}
			const at = (y >> 1) * half + (x >> 1);
			out[u + at] = (-6596 * r - 22189 * g + 28784 * b + 33685504) >> 18;
			out[v + at] = (28784 * r - 26145 * g - 2639 * b + 33685504) >> 18;
		}
	}
	return out;
}
async function put(picture, hold) {
	const data = tuned(picture), about = { format: 'I420', codedWidth: size[0], codedHeight: size[1], colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } };
	for (let i = 0; i < hold; i++, count++) {
		const frame = new VideoFrame(data, { ...about, timestamp: Math.round((count * 1e6) / fps), duration: Math.round(1e6 / fps) });
		encoder.encode(frame, { keyFrame: count % (fps * KEY_EVERY) === 0 });
		frame.close();
	}
	while (encoder.encodeQueueSize > 24 && !problem) await new Promise((resolve) => setTimeout(resolve, 4));
	if (problem) throw problem;
}
/** One after another, though the next picture is already being taken. */
let room = Promise.resolve();
const spent = { shot: 0, read: 0, all: 0 };
const later = (work) => (room = room.then(work));

const does = {
	async open({ devtools, here, width, height, scale, rate, to }) {
		(size = [width, height]), (fps = rate), (sink = to);
		if (devtools) {
			await connect(devtools, here);
			await call('Emulation.setDeviceMetricsOverride', { width: Math.round(width / scale), height: Math.round(height / scale), deviceScaleFactor: scale, mobile: false });
		}
	},
	/** The whole browser goes, also one that the program has lost sight of. */
	async quit() {
		await call('Browser.close', {}, null);
	},
	async codec() {
		return { codec: (await develop())?.codec ?? null };
	},
	async start({ bitrate = bits }) {
		bits = bitrate;
		(count = 0), (last = -1), (about = null), (problem = null);
		sizes.length = keys.length = pieces.length = 0;
		const wish = await develop();
		raw = !wish;
		if (wish) begin(wish);
		return { codec: wish?.codec ?? null, how: wish?.hardwareAcceleration };
	},
	/** Answers as soon as the picture is taken. It is developed while the next one is being set up. */
	async shot({ hold }) {
		const from = performance.now();
		const { data } = await call('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
		await room;
		spent.shot += performance.now() - from;
		later(async () => {
			const at = performance.now();
			const picture = bytes(data);
			if (raw) { sending = fetch(`${sink}/picture?hold=${hold}`, { method: 'POST', body: picture }).then((answer) => { if (!answer.ok) throw new Error('The pictures could not be handed over.'); }); await sending; count += hold; return; }
			const drawn = await createImageBitmap(new Blob([picture], { type: 'image/png' }));
			spent.read += performance.now() - at;
			await put(drawn, hold);
			spent.all += performance.now() - at;
		});
	},
	/** A picture that the page has drawn itself, where the window cannot be filmed. */
	async picture({ picture, hold }) {
		await room;
		later(() => put(picture, hold));
	},
	async still({ type = 'jpeg', quality = 80 }) {
		return `data:image/${type};base64,${(await call('Page.captureScreenshot', { format: type, quality: type === 'jpeg' ? quality : undefined })).data}`;
	},
	/** Hands over what was filmed: how large each picture is, then the pictures. */
	async end({ part }) {
		await room;
		if (raw) return { frames: count, raw: true };
		await encoder.flush();
		encoder.close();
		if (problem) throw problem;
		const head = new TextEncoder().encode(JSON.stringify({ ...about, width: size[0], height: size[1], fps, sizes, keys })), length = new Uint8Array(4);
		new DataView(length.buffer).setUint32(0, head.length);
		const answer = await fetch(`${sink}/part?n=${part}`, { method: 'POST', body: new Blob([length, head, ...pieces]) });
		if (!answer.ok) throw new Error((await answer.text()) || 'The film could not be handed over.');
		return { frames: count, bytes: sizes.reduce((a, b) => a + b, 0), camera: spent };
	},
};
onmessage = async ({ data: { id, act, ...what } }) => {
	try {
		say({ id, value: await does[act](what) });
	} catch (error) {
		say({ id, error: String(error?.message ?? error) });
	}
};
