// The Blockbench-MCP engine, unchanged, in a worker beside Blockbench. No Node: what it needs of it is in shims/.
import { ToolError, type Message, type Peer, type Response } from '@bbmcp/contract';
import features from 'virtual:server-features';
import { toResult } from '@engine/mcp.ts';
import { Runner } from '@engine/runner.ts';
import type { Bridge, OutgoingRequest } from '@engine/link.ts';
import { openDoor } from './shims/fs.ts';

/** To the plugin, over a line inside the page instead of a socket through the computer. */
class Line implements Bridge {
	peers: Peer[] = [];
	#next = 1;
	readonly #waiting = new Map<number, { resolve(answer: Response): void; timer: ReturnType<typeof setTimeout> }>();
	readonly #listeners: ((name: string, data: unknown, instance?: string) => void)[] = [];

	take(message: Message) {
		if (message.t === 'hello' && message.role === 'plugin') this.peers = [message.peer];
		else if (message.t === 'projects' && this.peers[0]) this.peers[0].projects = message.projects;
		else if (message.t === 'event') for (const listener of this.#listeners) listener(message.name, message.data, this.peers[0]?.instance);
		else if (message.t === 'res') {
			const waiting = this.#waiting.get(message.id);
			this.#waiting.delete(message.id);
			clearTimeout(waiting?.timer);
			waiting?.resolve(message);
		}
	}
	onEvent(listener: (name: string, data: unknown, instance?: string) => void) {
		this.#listeners.push(listener);
	}
	async ready() {
		for (let i = 0; i < 80 && !this.peers.length; i++) await new Promise((resolve) => setTimeout(resolve, 100));
		if (!this.peers.length) throw new ToolError('NO_BLOCKBENCH', 'Blockbench is still starting.', 'Try again in a moment.');
	}
	request(request: OutgoingRequest, timeout = 30_000): Promise<Response> {
		const id = this.#next++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#waiting.delete(id);
				reject(new ToolError('NO_BLOCKBENCH', `Blockbench did not answer within ${Math.round(timeout / 1000)} seconds.`, 'It may be showing a dialog that blocks it: ask the user to look. Then call bb_context before repeating a change.'));
			}, timeout);
			this.#waiting.set(id, { resolve, timer });
			postMessage({ to: 'plugin', message: { ...request, t: 'req', id, client } });
		});
	}
}
const client = { id: crypto.getRandomValues(new Uint32Array(1))[0].toString(36), name: 'AI' };
const line = new Line();
let runner: Runner;

addEventListener('message', async ({ data }) => {
	if (data.start) {
		openDoor(data.start.door);
		runner = new Runner(features, line, { roots: data.start.roots, script: false });
	} else if (data.message) line.take(data.message);
	else if (data.call) {
		const { id, name, args } = data.call;
		postMessage({ to: 'desk', id, result: toResult(await runner.run(name, args ?? {})) });
	}
});
