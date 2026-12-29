// Takes the place of the plugin's socket: the engine sits in a worker of this same page.
import type { Message, Peer, Request, Response } from '@bbmcp/contract';
import type { ConnectionStatus, Core } from '@plugin/api.ts';

declare global {
	interface Window { __engine: Worker }
}
export class Connection {
	status: ConnectionStatus = { state: 'searching', port: 0 };
	readonly #describe: () => Peer;
	readonly #handle: (request: Request) => Promise<Response>;
	readonly #changed: (status: ConnectionStatus) => void;

	constructor(_timers: Core['timers'], describe: () => Peer, handle: (request: Request) => Promise<Response>, changed: (status: ConnectionStatus) => void) {
		this.#describe = describe;
		this.#handle = handle;
		this.#changed = changed;
	}
	start(): void {
		const engine = window.__engine;
		engine.addEventListener('message', ({ data }) => {
			if (data.to === 'plugin') void this.#handle(data.message).then((message) => engine.postMessage({ message }));
		});
		engine.postMessage({ message: { t: 'hello', role: 'plugin', peer: this.#describe() } });
		this.status = { state: 'connected', port: 0 };
		this.#changed(this.status);
	}
	stop(): void {}
	restart(): void {}
	send(message: Message): void {
		window.__engine.postMessage({ message });
	}
}
