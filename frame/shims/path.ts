// The engine's node:path. Paths come from the user's computer, also Windows ones: the program hands them out with "/".
const tidy = (path: string) => path.replace(/\\/g, '/');
const rootOf = (path: string) => /^([A-Za-z]:\/|\/\/[^/]+\/[^/]+\/|\/)/.exec(path)?.[0] ?? '';
export const sep = '/';
export const isAbsolute = (path: string) => rootOf(tidy(path)) !== '';
export function normalize(path: string): string {
	const whole = tidy(path);
	const root = rootOf(whole);
	const out: string[] = [];
	for (const part of whole.slice(root.length).split('/')) {
		if (part === '..' && out.length && out.at(-1) !== '..') out.pop();
		else if (part && part !== '.' && !(part === '..' && root)) out.push(part);
	}
	return root + out.join('/') || '.';
}
export const join = (...parts: string[]) => normalize(parts.filter(Boolean).join('/'));
export function resolve(...parts: string[]): string {
	let path = '';
	for (const part of parts) path = isAbsolute(part) ? part : `${path}/${part}`;
	return normalize(path);
}
export function dirname(path: string): string {
	const whole = normalize(path);
	const root = rootOf(whole);
	const at = whole.lastIndexOf('/');
	return at < root.length ? root || '.' : whole.slice(0, at);
}
export function basename(path: string, ending = ''): string {
	const name = normalize(path).split('/').at(-1) ?? '';
	return ending && name.endsWith(ending) && name !== ending ? name.slice(0, -ending.length) : name;
}
export function extname(path: string): string {
	const name = basename(path);
	const at = name.lastIndexOf('.');
	return at > 0 ? name.slice(at) : '';
}
export function relative(from: string, to: string): string {
	const [a, b] = [normalize(from).split('/'), normalize(to).split('/')];
	let same = 0;
	const alike = /^[A-Za-z]:/.test(from) ? (x: string, y: string) => x?.toLowerCase() === y?.toLowerCase() : (x: string, y: string) => x === y;
	while (same < a.length && same < b.length && alike(a[same], b[same])) same++;
	return [...a.slice(same).filter(Boolean).map(() => '..'), ...b.slice(same)].join('/');
}
export default { sep, isAbsolute, normalize, join, resolve, dirname, basename, extname, relative };
