// The line to the program on the computer: one socket, answers by number, news by name.
const WAITS = [300, 800, 1500, 3000, 5000];

export async function post(path, body) {
	const raw = body instanceof Blob;
	let answer;
	try {
		answer = await fetch(path, { method: 'POST', body: raw ? body : JSON.stringify(body), headers: { 'content-type': raw ? 'application/octet-stream' : 'application/json' } });
	} catch {
		throw new Error('Bilgisayardaki programa ulaşılamıyor.');
	}
	const text = await answer.text();
	if (!answer.ok) throw new Error(text || `İstek geri çevrildi (${answer.status}).`);
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}
export async function me() {
	const answer = await fetch('/api/me', { cache: 'no-store' });
	if (!answer.ok) throw new Error(`me: ${answer.status}`);
	return answer.json();
}

class Line {
	#socket;
	#next = 1;
	#waiting = new Map();
	#tries = 0;
	/** Names this window has had. A new one comes with every connection. */
	pages = new Set();
	device = { local: false, type: false, name: '' };
	open = false;

	/** @param {{ news(event: string, data: any): void, up(again: boolean): void, down(): void, refused(): void }} ear */
	start(ear) {
		this.ear = ear;
		this.#dial();
	}
	stop() {
		this.stopped = true;
		this.#socket?.close();
	}
	#dial() {
		if (this.stopped) return;
		const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`);
		this.#socket = socket;
		let greeted = false;
		socket.onmessage = ({ data }) => {
			const message = JSON.parse(data);
			if (message.event === 'hello') {
				greeted = true;
				this.page = message.data.page;
				this.pages.add(this.page);
				this.device = message.data.device;
				this.open = true;
				this.#tries = 0;
				const again = this.known;
				this.known = true;
				return this.ear.up(!!again);
			}
			if (message.event) return this.ear.news(message.event, message.data);
			const waiting = this.#waiting.get(message.id);
			this.#waiting.delete(message.id);
			if (message.error !== undefined && message.error !== null) waiting?.reject(new Error(message.error));
			else waiting?.resolve(message.value);
		};
		socket.onclose = async () => {
			if (this.#socket !== socket || this.stopped) return;
			this.open = false;
			for (const { reject } of this.#waiting.values()) reject(new Error('Bağlantı koptu. Yeniden bağlanınca tekrar dene.'));
			this.#waiting.clear();
			this.ear.down();
			// Turned away at the door, or nobody home?
			if (!greeted) {
				const now = await me().catch(() => null);
				if (now && !now.in) {
					this.stop();
					return this.ear.refused();
				}
			}
			setTimeout(() => this.#dial(), WAITS[Math.min(this.#tries++, WAITS.length - 1)]);
		};
	}
	call(act, ...args) {
		if (!this.open) return Promise.reject(new Error('Bağlantı yok. Yeniden bağlanınca tekrar dene.'));
		const id = this.#next++;
		return new Promise((resolve, reject) => {
			this.#waiting.set(id, { resolve, reject });
			this.#socket.send(JSON.stringify({ id, act, args }));
		});
	}
}
export const line = new Line();
