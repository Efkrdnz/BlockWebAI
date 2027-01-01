// Every language says everything, the program says nothing that is not in there, and nothing lies there unused.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (...path) => readFileSync(join(root, ...path), 'utf8');
const names = readdirSync(join(root, 'lang')).map((file) => file.replace('.json', ''));
const languages = Object.fromEntries(names.map((name) => [name, JSON.parse(read('lang', `${name}.json`))]));
const files = ['ui', 'src', 'frame'].flatMap((folder) => readdirSync(join(root, folder)).filter((file) => /\.(js|ts|rs|html)$/.test(file)).map((file) => `${folder}/${file}`));
/** Without the tests at the end of a Rust file, which may say what they like. */
const code = files.map((file) => ({ file, text: read(file).split('#[cfg(test)]')[0].replace(/\/\*\*.*?\*\//gs, '') }));

const forms = (text) => (typeof text === 'string' ? [text] : Object.values(text));
/** “Change it” may leave out the number that “Make 3 changes” needs. */
const blanks = (text) => forms(text.other ?? text).map((form) => [...new Set(form.match(/\{\w+\}/g) ?? [])].sort().join());

test('all languages have the same texts, with the same blanks', () => {
	const [first, ...others] = names;
	assert.ok(others.length);
	for (const other of others) {
		assert.deepEqual(Object.keys(languages[other]).sort(), Object.keys(languages[first]).sort(), `${first} and ${other}`);
		for (const key of Object.keys(languages[first])) assert.equal(new Set([...blanks(languages[first][key]), ...blanks(languages[other][key])]).size, 1, `the blanks of ${key}`);
	}
	for (const [name, texts] of Object.entries(languages)) for (const [key, text] of Object.entries(texts)) for (const form of forms(text)) assert.ok(form.trim(), `${name}: ${key} is empty`);
});

test('every text that is used exists, and every text is used', () => {
	const used = new Set();
	const starts = new Set();
	const families = new Set(Object.keys(languages.en).map((key) => key.split('.')[0]));
	for (const { file, text } of code) {
		// 'go.start' as a word of its own, and '@past.back|3' as the program writes it down.
		for (const [, key] of text.matchAll(/['"`]@?([a-z]+(?:\.\w+)+)(?=['"`|])/gi)) {
			if (!families.has(key.split('.')[0]) || /\.(json|js|rs|md|cmd|exe|bbmodel|zip)$/.test(key)) continue;
			assert.ok(key in languages.en, `${file} uses ${key}, which is in no language`);
			used.add(key);
		}
		// t(`place.approve.${stage}`) and format!("@step.{name}")
		for (const [, start] of text.matchAll(/[`"]@?([a-z]+\.(?:\w+\.)?)\$?\{/g)) starts.add(start);
	}
	const unused = Object.keys(languages.en).map((key) => key.replace(/\.codex$/, '')).filter((key) => !used.has(key) && ![...starts].some((start) => key.startsWith(start)));
	assert.deepEqual(unused, []);
});

test('no text stands outside lang/', () => {
	for (const { file, text } of code) {
		const lines = text.split('\n').filter((line) => /[ığşçöüİĞŞÇÖÜ]/.test(line) && !/=> out\.push|Türkçe|^\s*\/\//.test(line));
		assert.deepEqual(lines, [], file);
	}
	// What the page shows goes through t(): a bare word as a child or a label is one that was forgotten.
	for (const { file, text } of code.filter(({ file }) => file.startsWith('ui/'))) {
		const bare = [...text.matchAll(/(?:placeholder|title|alt|'aria-label'): '([A-Za-z][^']*)'|h\('[\w.]*'(?:, \{[^}]*\})?, '([A-Za-z][^']*)'/g)].map((match) => match[1] ?? match[2]).filter((word) => !['3D', 'BlockWebAI', 'AI'].includes(word));
		assert.deepEqual(bare, [], file);
	}
});
