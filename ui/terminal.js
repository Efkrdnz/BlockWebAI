// A program on the computer, looked into from here: the user's own AI in the expert view, or Claude Code signing in.
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { h, narrow, quietly } from './dom.js';
import { line } from './net.js';

const open = new Map();
export const news = (data) => open.get(data.id)?.news(data);
export const replay = () => { for (const screen of open.values()) screen.replay(); };

export class Screen {
	constructor(id) {
		this.id = id;
		this.node = h('.terminal');
		this.terminal = new Terminal({ fontFamily: '"JetBrains Mono Variable", monospace', fontSize: narrow() ? 11 : 12, lineHeight: 1.15, scrollback: 4000, allowProposedApi: false, theme: { background: '#0c0e11', foreground: '#cbd3de', cursor: '#cbd3de', selectionBackground: '#3a4660' } });
		this.fit = new FitAddon();
		this.terminal.loadAddon(this.fit);
		this.terminal.onData((data) => this.replaying || quietly(line.call('terminalInput', id, data)));
		this.terminal.onResize(({ cols, rows }) => quietly(line.call('terminalSize', id, { cols, rows })));
		this.watcher = new ResizeObserver(() => this.node.clientHeight > 20 && this.fit.fit());
		open.set(id, this);
	}
	/** Once it stands in the page. */
	mounted() {
		this.terminal.open(this.node);
		this.watcher.observe(this.node);
		this.fit.fit();
		this.replay();
	}
	/** Draws what was shown so far. The answer holds all news before it, so those are left out. */
	async replay() {
		this.replaying = this.behind = true;
		const picture = await line.call('terminalScreen', this.id).catch(() => '');
		this.behind = false;
		this.terminal.reset();
		// Old questions of the program in it are not answered a second time.
		this.terminal.write(picture ?? '', () => (this.replaying = false));
	}
	behind = true;
	news({ clear, data }) {
		if (clear) this.terminal.reset();
		else if (!this.behind) this.terminal.write(data);
	}
	get size() {
		return { cols: this.terminal.cols, rows: this.terminal.rows };
	}
	dispose() {
		open.delete(this.id);
		this.watcher.disconnect();
		this.terminal.dispose();
		this.node.remove();
	}
}
