// Runs the AI's painter. It is asked for hundreds of thousands of pixels, so it runs in the browser's own fast engine: in a
// worker inside a closed frame, without network, without this page, and only as long as it may.
const ROOM = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:"><script>onmessage = ({ data }) => { const w = new Worker(URL.createObjectURL(new Blob([data.source], { type: 'text/javascript' }))); const say = (answer) => parent.postMessage(answer, '*'); w.onmessage = (e) => say(e.data); w.onerror = (e) => say({ problem: e.message, line: e.lineno }); w.postMessage(data.texels); }</script>`;

export function brush({ start, library, code, seconds = 60 }, texels) {
	return new Promise((resolve, reject) => {
		const frame = Object.assign(document.createElement('iframe'), { srcdoc: ROOM, hidden: true });
		frame.sandbox = 'allow-scripts';
		const done = (act, value) => {
			clearTimeout(clock);
			removeEventListener('message', hear);
			frame.remove();
			act(value);
		};
		const clock = setTimeout(() => done(reject, new Error(`That took longer than ${seconds} seconds. Paint fewer parts at once, or measure the distance to fewer points.`)), seconds * 1000);
		const hear = ({ source, data }) => {
			if (source !== frame.contentWindow) return;
			// Lines are counted as the AI wrote them, not with all that stands before.
			const first = start.split('\n').length + 1, own = first + library.split('\n').length + 1, where = !data.line ? '' : data.line > own ? ` (line ${data.line - own} of the code)` : ` (line ${data.line - first} of the library)`;
			if (data.problem) done(reject, new Error(`The script failed: ${data.problem}${where}`));
			else done(resolve, data);
		};
		addEventListener('message', hear);
		frame.onload = () => frame.contentWindow.postMessage({ texels, source: `${start}\nonmessage = ({ data }) => { try { const value = (() => {\n${library}\nreturn __paint((() => {\n${code}\n})(), data);\n})(); postMessage({ ...value, printed: __out.join('\\n').slice(0, 6000) }); } catch (error) { postMessage({ problem: String(error) + (__out.length ? '\\nPrinted before: ' + __out.join('\\n').slice(0, 3000) : '') }); } };` }, '*');
		document.body.append(frame);
	});
}
