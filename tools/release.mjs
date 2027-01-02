#!/usr/bin/env node
// What the program asks for before it updates itself: the newest version, and the exact size and checksum of every file.
//   node tools/release.mjs <folder with the zips> <version>        NEWS=<a few words for the user>
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, version] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${version} is not a version such as 1.2.3`);
const zips = readdirSync(folder).filter((name) => name.endsWith('.zip')).sort();
if (!zips.length) throw new Error(`No zip in ${folder}`);
const files = Object.fromEntries(zips.map((name) => {
	const data = readFileSync(join(folder, name));
	return [name, { sha256: createHash('sha256').update(data).digest('hex'), size: data.length }];
}));
writeFileSync(join(folder, 'latest.json'), JSON.stringify({ version, news: (process.env.NEWS ?? '').trim(), files }, null, '\t') + '\n');
writeFileSync(join(folder, 'SHA256SUMS.txt'), zips.map((name) => `${files[name].sha256}  ${name}\n`).join(''));
