import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asks } from '../ui/asks.js';

test('a question in the terminal is noticed, and work is not taken for one', () => {
	assert.equal(asks(' Quick safety check: Is this a project you created or one you trust?\n\n ❯ 1. Yes, I trust this folder\n   2. No, exit\n\n Enter to confirm'), 'trust');
	assert.equal(asks(' Select login method:\n\n ❯ 1. Claude account with subscription\n   2. Anthropic Console account'), 'signIn');
	assert.equal(asks(' Paste code here if prompted >'), 'signIn');
	assert.equal(asks(' Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do'), 'allow');
	assert.equal(asks(' Choose the text style that looks best with your terminal\n ❯ 1. Dark mode'), 'look');
	assert.equal(asks('  3 }\n ↑/↓ to navigate · enter to continue · ctrl+t to disable highlighting'), 'look');
	assert.equal(asks('› 1. Yes, continue\n  2. No, quit'), 'look');
	assert.equal(asks('● blockbench - bb_build (label: "Do you want to")\n  ⎿ 12 cubes\n\n✻ Thinking…\n\n❯ \n  ? for shortcuts'), null);
	assert.equal(asks('  1. First the blade\n  2. Then the grip\n\n❯ '), null);
});
