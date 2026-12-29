// The engine's node:crypto. crypto.subtle is asynchronous and missing outside https, so the two hashes come from a library.
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Buffer } from 'buffer';

export function randomUUID(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 15) | 64;
	bytes[8] = (bytes[8] & 63) | 128;
	const text = Buffer.from(bytes).toString('hex');
	return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}
export const randomBytes = (size: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(size)));
export function createHash(name: 'sha1' | 'sha256') {
	const hash = (name === 'sha1' ? sha1 : sha256).create();
	const self = {
		update: (data: string | Uint8Array) => (hash.update(typeof data === 'string' ? new TextEncoder().encode(data) : data), self),
		digest: (encoding: 'hex' | 'base64') => Buffer.from(hash.digest()).toString(encoding),
	};
	return self;
}
