// A window without a browser: for tests and for trying things by hand.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';

export const opened = (home) => JSON.parse(readFileSync(join(home, '.program/running.json'), 'utf8'));

export class Client {
	/** On this computer, the way a second start of the program gets in. */
	static async local(home, look = false) {
		const { port, secret } = opened(home);
		const base = `http://127.0.0.1:${port}`;
		const key = await (await fetch(`${base}/again`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } })).text();
		return Client.enter(base, '/api/enter', { key }, look);
	}
	static async enter(base, path, body, look = false) {
		const answer = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
		if (!answer.ok) throw new Error(await answer.text());
		const client = new Client();
		client.base = base;
		client.look = look;
		client.cookie = answer.headers.get('set-cookie').split(';')[0];
		await client.dial();
		return client;
	}
	dial() {
		this.waiting = new Map();
		this.news = [];
		this.next = 1;
		this.socket = new WebSocket(`${this.base.replace('http', 'ws')}/ws${this.look ? '?only=true' : ''}`, { headers: { cookie: this.cookie, origin: this.base }, maxPayload: 2 ** 28 });
		return new Promise((resolve, reject) => {
			this.socket.on('error', reject);
			this.socket.on('message', (data) => {
				const message = JSON.parse(data);
				if (message.event === 'hello') Object.assign(this, message.data), resolve(this);
				if (message.event) return void this.news.push(message);
				const { resolve: done, reject: failed } = this.waiting.get(message.id);
				this.waiting.delete(message.id);
				message.error ? failed(new Error(message.error)) : done(message.value);
			});
		});
	}
	call(act, ...args) {
		const id = this.next++;
		this.socket.send(JSON.stringify({ id, act, args }));
		return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject }));
	}
	get(path, options = {}) {
		return fetch(this.base + path, { ...options, headers: { cookie: this.cookie, origin: this.base, ...options.headers } });
	}
	add(name, bytes) {
		return this.get(`/api/ref?name=${encodeURIComponent(name)}`, { method: 'POST', body: bytes }).then(async (answer) => (answer.ok ? answer.json() : Promise.reject(new Error(await answer.text()))));
	}
	async until(test, what, ms = 30000) {
		const end = Date.now() + ms;
		for (;;) {
			const state = await this.call('state');
			if (test(state)) return state;
			if (Date.now() > end) throw new Error(`Took too long: ${what}`);
			await new Promise((resolve) => setTimeout(resolve, 150));
		}
	}
	close() {
		this.socket.close();
	}
}
