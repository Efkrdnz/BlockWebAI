import { said, t, Words } from './lang.js';
import { line } from './net.js';

/** h('button.primary', { onclick }, 'Approve') */
export function h(tag, props, ...children) {
	const [name, ...classes] = tag.split('.');
	const node = document.createElement(name || 'div');
	if (classes.length) node.className = classes.join(' ');
	// A text in the user's language stays bound to its key: see choose().
	const bind = (to, put) => (put(), (to.words ??= []).push(put));
	if (props instanceof Node || props instanceof Words || typeof props !== 'object' || props === null || Array.isArray(props)) children.unshift(props);
	else {
		for (const [key, value] of Object.entries(props)) {
			if (value === undefined || value === null || value === false) continue;
			if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
			else if (value instanceof Words) bind(node, () => (key in node ? (node[key] = String(value)) : node.setAttribute(key, value)));
			else if (key === 'style') Object.assign(node.style, value);
			else if (key === 'class') node.classList.add(...value.split(' ').filter(Boolean));
			else if (key in node && key !== 'list') node[key] = value;
			else node.setAttribute(key, value === true ? '' : value);
		}
	}
	node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== '').map((child) => {
		if (!(child instanceof Words)) return child;
		const text = document.createTextNode('');
		bind(text, () => (text.data = child));
		return text;
	}));
	return node;
}
/** Replaces the children only when what they show has changed: keeps focus, selection and scroll. */
export function show(node, key, build) {
	const wanted = JSON.stringify(key);
	if (node.shown === wanted) return false;
	node.shown = wanted;
	node.replaceChildren(...h('', [build()]).childNodes);
	return true;
}
let timer;
export function toast(text, bad = false) {
	const node = document.getElementById('toast');
	// An open dialog lies above everything else on the page.
	(document.querySelector('dialog[open]') ?? document.body).append(node);
	node.textContent = text;
	node.className = bad ? 'on bad' : 'on';
	clearTimeout(timer);
	timer = setTimeout(() => (node.className = ''), bad ? 7000 : 3200);
}
export async function ask(name, ...args) {
	try {
		return await line.call(name, ...args);
	} catch (error) {
		toast(said(error.message), true);
		throw error;
	}
}
export const quietly = (promise) => void promise.catch(() => {});

/** A sheet over the page that is gone once it is closed. */
export function dialog(name, ...children) {
	const node = h(`dialog.sheet.${name}`, ...children);
	// Only a press that begins outside closes it, not one that ends there while marking text.
	node.addEventListener('pointerdown', (e) => e.target === node && outside(node, e) && node.close());
	node.addEventListener('close', () => {
		document.body.append(document.getElementById('toast'));
		node.remove();
	});
	document.body.append(node);
	node.showModal();
	// Not on the button that closes it.
	node.querySelector('textarea, .main, select')?.focus();
	return node;
}
function outside(node, { clientX, clientY }) {
	const box = node.getBoundingClientRect();
	return clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom;
}
/** The head of a sheet, with its way out. */
export const head = (title, about, close) => h('header', h('div', h('h2', title), about ? h('p.dim-text', about) : null), h('button.bare.x', { 'aria-label': t('sheet.close'), onclick: close }, '×'));
/** Asks before something that is felt. Unlike confirm() it does not stop the work meanwhile. */
export function sure(title, text, yes) {
	return new Promise((resolve) => {
		let answer = false;
		const node = dialog('sure', h('h2', title), h('p', text), h('.row.end',
			h('button', { onclick: () => node.close() }, t('sheet.no')),
			h('button.main', { onclick: () => ((answer = true), node.close()) }, yes)));
		node.addEventListener('close', () => resolve(answer));
	});
}

const phone = matchMedia('(max-width: 860px)');
export const narrow = () => phone.matches;
export const onNarrow = (listener) => phone.addEventListener('change', listener);
export const touch = () => matchMedia('(pointer: coarse)').matches;
