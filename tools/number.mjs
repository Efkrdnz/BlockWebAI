#!/usr/bin/env node
// The number of the next release: one more than everything that is out already, by hand or as a release.
//   node tools/number.mjs "<tags of all releases>" [<the number that is wished for>]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [tags = '', wish = ''] = process.argv.slice(2).map((word) => word.trim());
const numbers = (text) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text)?.slice(1).map(Number);
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const own = numbers(/^version = "(.+)"/m.exec(readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), 'Cargo.toml'), 'utf8'))[1]);
const out = tags.split(/\s+/).map((tag) => ({ tag, number: numbers(tag) })).filter(({ number }) => number).sort((a, b) => compare(a.number, b.number));
const last = out.at(-1);
const highest = last && compare(last.number, own) > 0 ? last.number : own;
const next = wish ? numbers(wish) : [highest[0], highest[1], highest[2] + 1];
if (!next) throw new Error(`"${wish}" is not a number such as 1.2.3`);
if (compare(next, highest) <= 0) throw new Error(`${next.join('.')} has to be higher than ${highest.join('.')}, or nobody gets it`);
console.log(`version=${next.join('.')}\nlast=${last?.tag ?? ''}`);
