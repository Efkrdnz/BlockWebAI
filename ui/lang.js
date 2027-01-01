// Everything a person reads comes from lang/. A text knows its key, so it can change its language where it stands.
import en from '../lang/en.json';
import tr from '../lang/tr.json';

export const LANGUAGES = { en: 'English', tr: 'Türkçe' };
const WORDS = { en, tr };
/** 24 hours in both, as the rest of the page is laid out for that. */
const PLACES = { en: 'en-GB', tr: 'tr-TR' };
let chosen = 'en';
let maker = 'claude';
export const language = () => chosen;

export class Words {
	/** @param {() => string} say */
	constructor(say) {
		this.toString = this.toJSON = say;
	}
}
/** t('home.desk', { n: 3 }): works wherever a string does, and h() keeps it translatable. */
export function t(key, values = {}) {
	return new Words(() => {
		// Some things are called differently when Codex builds.
		let text = WORDS[chosen][`${key}.${maker}`] ?? WORDS[chosen][key];
		if (text === undefined) return key;
		if (typeof text === 'object') text = text[new Intl.PluralRules(chosen).select(Number(values.n))] ?? text.other;
		return text.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
	});
}
export const date = (at, options) => new Words(() => new Date(at).toLocaleString(PLACES[chosen], options));
/** What the program wrote down as '@key' or '@key|value' is ours to translate. All else stands as it was said. */
export function said(text) {
	const [, key, value] = /^@([\w.]+)(?:\|(.*))?$/s.exec(text ?? '') ?? [];
	// A tool of a later engine may have no name yet.
	return key ? t(key in en ? key : 'past.change', { value }) : text;
}

export function choose(code, program = maker) {
	if ((code === chosen && program === maker) || !WORDS[code]) return;
	[chosen, maker] = [code, program];
	document.documentElement.lang = code;
	const all = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
	while (all.nextNode()) for (const again of all.currentNode.words ?? []) again();
}
