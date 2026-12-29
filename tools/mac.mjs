#!/usr/bin/env node
// Makes BlockWebAI.app and a zip of it. Runs on a Mac.
//   node tools/mac.mjs <out> <program for one processor> [<program for the other>]
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [out, ...programs] = process.argv.slice(2);
const run = (...words) => execFileSync(words[0], words.slice(1), { stdio: 'inherit' });
const app = join(out, 'BlockWebAI.app');
const inside = join(app, 'Contents');
const version = /^version = "(.+)"/m.exec(readFileSync(join(root, 'Cargo.toml'), 'utf8'))[1];

rmSync(app, { recursive: true, force: true });
for (const folder of ['MacOS', 'Resources']) mkdirSync(join(inside, folder), { recursive: true });
writeFileSync(join(inside, 'Info.plist'), readFileSync(join(root, 'mac/Info.plist'), 'utf8').replaceAll('VERSION', version));
cpSync(join(root, 'mac/icon.icns'), join(inside, 'Resources/icon.icns'));
run('lipo', '-create', ...programs, '-output', join(inside, 'MacOS/blockwebai'));
chmodSync(join(inside, 'MacOS/blockwebai'), 0o755);
// Without a paid certificate of Apple. A Mac with Apple silicon starts nothing that has no signature at all.
run('codesign', '--force', '--sign', '-', app);
run('codesign', '--verify', '--strict', '--verbose=2', app);
rmSync(join(out, 'BlockWebAI-mac.zip'), { force: true });
run('ditto', '-c', '-k', '--keepParent', app, join(out, 'BlockWebAI-mac.zip'));
