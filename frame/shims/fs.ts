// The engine's node:fs/promises. The program on the computer does the work and checks every path itself.
import { Buffer } from 'buffer';

let door = '';
export const openDoor = (address: string) => void (door = address);

async function ask(what: string, path: string, body?: BodyInit, extra = ''): Promise<Response> {
	const answer = await fetch(`${door}/${what}?path=${encodeURIComponent(path)}${extra}`, { method: 'POST', body });
	if (answer.ok) return answer;
	throw Object.assign(new Error((await answer.text()) || `Dosya isteği: ${answer.status}`), { code: answer.status === 404 ? 'ENOENT' : 'EACCES' });
}
interface Info { file: boolean; size: number; modified: number }
const kind = (info: Info) => ({ size: info.size, mtimeMs: info.modified, isFile: () => info.file, isDirectory: () => !info.file });

export const realpath = async (path: string) => (await ask('real', path)).text();
export const stat = async (path: string) => kind(await (await ask('stat', path)).json());
export const mkdir = async (path: string, _options?: unknown) => void (await ask('mkdir', path));
export const rename = async (from: string, to: string) => void (await ask('rename', from, undefined, `&to=${encodeURIComponent(to)}`));
export const rm = async (path: string, _options?: unknown) => void (await ask('remove', path));
export const writeFile = async (path: string, data: string | Uint8Array) => void (await ask('write', path, data as BodyInit));
export async function readFile(path: string, encoding?: string): Promise<any> {
	const bytes = Buffer.from(await (await ask('read', path)).arrayBuffer());
	return encoding ? bytes.toString(encoding as 'utf8') : bytes;
}
export async function readdir(path: string, options?: { withFileTypes?: boolean }): Promise<any[]> {
	const list: ({ name: string } & Info)[] = await (await ask('list', path)).json();
	return options?.withFileTypes ? list.map((entry) => ({ name: entry.name, parentPath: path, ...kind(entry) })) : list.map((entry) => entry.name);
}
