// What an AI program asks in its own terminal, read off its screen. It decides nothing: it only makes sure that a
// question in a small window is not missed. The answer stays with the person.
const MENU = /^\s*[│|]?\s*[❯›>]\s*\d\.\s/m;
const QUESTIONS = [
	['trust', /trust this folder|(?:do|you) (?:you )?trust the (?:files|contents|authors)|created or one you trust/i],
	['signIn', /select login method|paste code here|sign in with chatgpt|opening browser to sign in|browser didn.t open|press enter to open .*browser/i],
	['look', /choose the text style|enter to (?:continue|confirm|select)\b|press enter to continue|do you want to use this api key/i],
	['allow', /do you want to|would you like to|needs your permission|allow .*\?/i],
];
/** @param {string} screen what stands on the visible screen @returns {'trust' | 'signIn' | 'look' | 'allow' | null} */
export function asks(screen) {
	const found = QUESTIONS.find(([kind, words]) => words.test(screen) && (kind !== 'allow' || MENU.test(screen)));
	return found?.[0] ?? (MENU.test(screen) ? 'look' : null);
}
