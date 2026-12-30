// Runs before anything of Blockbench. Gives each session a Blockbench of its own inside an ordinary web page.
(() => {
	const slot = new URLSearchParams(location.search).get('s') || 'A';

	// Two sessions may share one address (on a phone they do). Settings live as long as the page: the desk sets them anew.
	const kept = new Map();
	const storage = new Proxy({
		getItem: (key) => (kept.has(String(key)) ? kept.get(String(key)) : null),
		setItem: (key, value) => void kept.set(String(key), String(value)),
		removeItem: (key) => void kept.delete(String(key)),
		clear: () => kept.clear(),
		key: (n) => [...kept.keys()][n] ?? null,
	}, {
		get: (self, key) => (key === 'length' ? kept.size : key in self ? self[key] : kept.get(key)),
		set: (self, key, value) => (kept.set(String(key), String(value)), true),
		deleteProperty: (self, key) => (kept.delete(String(key)), true),
		has: (self, key) => key in self || kept.has(key),
		ownKeys: () => [...kept.keys()],
		getOwnPropertyDescriptor: (self, key) => (kept.has(key) ? { value: kept.get(key), enumerable: true, configurable: true, writable: true } : undefined),
	});
	for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { value: storage, configurable: true });
	// Not the first start, so nobody is counted and no welcome gets in the way.
	// In the language of the desk, not in the browser's.
	kept.set('settings', JSON.stringify({ language: { value: new URLSearchParams(location.search).get('l') || 'en' } }));
	kept.set('startups', '10');
	kept.set('welcomed_version', '5.2.4');
	const open = IDBFactory.prototype.open;
	IDBFactory.prototype.open = function (name, ...rest) {
		return open.call(this, `${slot}:${name}`, ...rest);
	};
	Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: true });

	// Missing outside https, which is how a phone in the same network opens the page.
	crypto.randomUUID ??= () => {
		const b = crypto.getRandomValues(new Uint8Array(16));
		b[6] = (b[6] & 15) | 64;
		b[8] = (b[8] & 63) | 128;
		const t = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
		return `${t.slice(0, 8)}-${t.slice(8, 12)}-${t.slice(12, 16)}-${t.slice(16, 20)}-${t.slice(20)}`;
	};

	// The browser's own waits for the next drawn picture of the page, which never comes while its window is covered.
	HTMLImageElement.prototype.decode = function () {
		const broken = () => new DOMException('The picture cannot be decoded.', 'EncodingError');
		if (this.complete) return this.naturalWidth ? Promise.resolve() : Promise.reject(broken());
		return new Promise((resolve, reject) => {
			this.addEventListener('load', () => resolve(), { once: true });
			this.addEventListener('error', () => reject(broken()), { once: true });
		});
	};

	// A browser puts a page to sleep when its window is covered. The AI works on, so time comes from a worker then.
	const clock = new Worker(URL.createObjectURL(new Blob([`
		const running = new Map();
		onmessage = ({ data: [id, ms, again] }) => {
			if (ms === null) { clearInterval(running.get(id)); running.delete(id); }
			else running.set(id, (again ? setInterval : setTimeout)(() => { if (!again) running.delete(id); postMessage(id); }, ms));
		};`], { type: 'text/javascript' })));
	const FAR = 2 ** 40;
	const calls = new Map();
	let next = FAR;
	clock.onmessage = ({ data: id }) => {
		const call = calls.get(id);
		if (!call) return;
		if (!call.again) calls.delete(id);
		call.run();
	};
	const slept = (run, ms, again) => {
		const id = ++next;
		calls.set(id, { run, again });
		clock.postMessage([id, ms, again]);
		return id;
	};
	const native = { setTimeout: window.setTimeout, clearTimeout: window.clearTimeout, requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame };
	window.setTimeout = (run, ms = 0, ...args) => (document.hidden && typeof run === 'function' ? slept(() => run(...args), ms, false) : native.setTimeout.call(window, run, ms, ...args));
	const clear = (id) => {
		if (!(id > FAR)) return native.clearTimeout.call(window, id);
		calls.delete(id);
		clock.postMessage([id, null]);
	};
	window.clearTimeout = window.clearInterval = clear;
	const frames = new Map();
	const later = (id, run) => frames.set(id, { run, sleeping: slept(() => frames.delete(id) && run(performance.now()), 120, false) });
	window.requestAnimationFrame = (run) => {
		if (document.hidden) {
			const id = ++next;
			later(id, run);
			return id;
		}
		const id = native.requestAnimationFrame.call(window, (time) => (frames.delete(id), run(time)));
		frames.set(id, { run });
		return id;
	};
	window.cancelAnimationFrame = (id) => {
		const frame = frames.get(id);
		frames.delete(id);
		if (frame?.sleeping) clear(frame.sleeping);
		else native.cancelAnimationFrame.call(window, id);
	};
	document.addEventListener('visibilitychange', () => {
		if (!document.hidden) return;
		// These would wait until somebody looks again.
		for (const [id, { run, sleeping }] of [...frames]) {
			if (sleeping) continue;
			native.cancelAnimationFrame.call(window, id);
			later(id, run);
		}
	});
})();
