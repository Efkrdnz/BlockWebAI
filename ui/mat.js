// The cutting mat: references lie on it, and the user marks the spots that matter.
import { ask, h, quietly, show, toast, touch } from './dom.js';
import { t } from './lang.js';
import { Launch } from './launch.js';
import { post } from './net.js';

/** The engine's own names for what Minecraft can load. */
const TARGETS = [
	['', t('target.any')],
	['java_block.1_20_1', t('target.block', { version: '1.20.1' })],
	['java_block.1_21_1', t('target.block', { version: '1.21.1' })],
	['geckolib4.entity', t('target.geoEntity')],
	['geckolib4.item', t('target.geoItem')],
	['geckolib4.block', t('target.geoBlock')],
	['geckolib4.armor', t('target.geoArmor')],
	['vanilla_entity.1_20_1', t('target.entity', { version: '1.20.1' })],
	['vanilla_entity.1_21_1', t('target.entity', { version: '1.21.1' })],
];
const urlOf = (file) => `/desk/refs/${encodeURIComponent(file)}`;
const load = (url) => new Promise((resolve, reject) => {
	const image = new Image();
	image.onload = () => resolve(image);
	image.onerror = () => reject(new Error(t('mat.badPicture')));
	image.src = url;
});
const clamp = (value) => Math.max(0, Math.min(1, value));

export class Mat {
	constructor(workshop) {
		this.open = null;
		this.launch = new Launch(this, workshop);
		this.files = h('input.away', { type: 'file', multiple: true, accept: 'image/*,.glb,.gltf,.obj,.fbx,.stl,.ply', tabIndex: -1, 'aria-hidden': 'true', onchange: () => (this.add([...this.files.files]), (this.files.value = '')) });
		this.list = h('.refs');
		this.stage = h('.stage');
		this.notes = h('.marks');
		this.brief = h('textarea.brief', {
			placeholder: t('mat.brief'),
			spellcheck: false,
			oninput: () => {
				clearTimeout(this.typing);
				this.typing = setTimeout(() => quietly(this.settle()), 500);
			},
			onkeydown: (e) => {
				if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
				e.preventDefault();
				quietly(this.launch.go());
			},
		});
		this.order = h('input', { type: 'checkbox', onchange: () => quietly(ask('updateDesk', { inOrder: this.order.checked })) });
		this.target = h('select', { 'aria-label': t('mat.target'), onchange: () => quietly(ask('updateDesk', { target: this.target.value })) }, TARGETS.map(([value, name]) => h('option', { value }, name)));
		this.node = h('section.mat', { 'aria-label': t('mat.name') },
			h('.mat-body', this.stage, h('.beside', this.notes, this.list)), this.files,
			h('.task', h('label', h('span.label', t('mat.task')), this.brief), this.target, h('label.check', this.order, t('mat.inOrder')), this.launch.node));
		this.#drops();
	}
	/** What was typed last is not on its way yet: it goes now. */
	async settle() {
		clearTimeout(this.typing);
		this.typing = null;
		if (this.desk && this.brief.value !== this.desk.brief) await ask('updateDesk', { brief: this.brief.value });
	}

	#drops() {
		for (const event of ['dragenter', 'dragover']) this.node.addEventListener(event, (e) => (e.preventDefault(), this.node.classList.add('over')));
		this.node.addEventListener('dragleave', (e) => this.node.contains(e.relatedTarget) || this.node.classList.remove('over'));
		this.node.addEventListener('drop', (e) => {
			e.preventDefault();
			this.node.classList.remove('over');
			this.add([...e.dataTransfer.files]);
		});
		addEventListener('paste', (e) => {
			const files = [...(e.clipboardData?.files ?? [])];
			if (files.length) this.add(files);
		});
	}
	add(files) {
		if (!files.length) return;
		quietly((async () => {
			// One after another: they lie on the mat in the order they were given.
			for (const file of files) {
				try {
					const added = await post(`/api/ref?name=${encodeURIComponent(file.name || 'pasted.png')}`, file);
					this.wanted = added.id;
				} catch (error) {
					toast(error.message, true);
				}
			}
			this.render(this.desk);
		})());
	}

	render(desk) {
		this.desk = desk;
		if (document.activeElement !== this.brief && !this.typing && this.brief.value !== desk.brief) this.brief.value = desk.brief;
		this.launch.render();
		this.order.checked = desk.inOrder;
		this.target.value = desk.target ?? '';
		const { refs } = desk;
		// The answer to an upload and the news of it come in either order.
		if (refs.some((ref) => ref.id === this.wanted)) [this.open, this.wanted] = [this.wanted, null];
		if (!refs.some((ref) => ref.id === this.open)) this.open = refs[0]?.id ?? null;
		const ref = refs.find((item) => item.id === this.open);
		this.ref = ref;
		show(this.list, [refs.map((item) => [item.id, item.marks.length]), this.open], () => [
			refs.map((item) => h('button.ref', { class: item.id === this.open ? 'on' : '', title: item.name, onclick: () => ((this.open = item.id), this.render(this.desk)) },
				item.kind === 'picture' ? h('img', { src: urlOf(item.file), alt: item.name }) : h('span.cube', '3D'),
				item.marks.length ? h('span.count', String(item.marks.length)) : null)),
			refs.length ? h('button.ref.add', { title: t('mat.add'), onclick: () => this.files.click() }, '+') : null,
		]);
		if (show(this.stage, [ref?.id], () => this.#stageOf(ref))) this.stage.onmount?.();
		this.#drawMarks();
		show(this.notes, [ref?.id, ref?.marks.map((mark) => mark.n)], () => this.#notesOf(ref));
	}

	#stageOf(ref) {
		this.viewer?.dispose();
		this.viewer = null;
		this.stage.onmount = null;
		if (!ref) {
			return h('button.empty', { onclick: () => this.files.click() }, h('strong', touch() ? t('mat.add') : t('mat.drop')), h('span', touch() ? t('mat.addAbout') : t('mat.dropAbout')));
		}
		this.layer = h('.layer');
		const isModel = ref.kind === 'model';
		const canvas = isModel ? h('canvas') : null;
		const picture = isModel ? null : h('img.picture', { src: urlOf(ref.file), alt: ref.name, draggable: false });
		this.surface = h('.surface', canvas ?? picture, this.layer);
		// With a finger the same movement scrolls, so there marking is switched on.
		const switched = isModel || touch();
		this.marking = !switched;
		const bar = h('.stage-bar', h('span.name', { title: ref.name }, ref.name),
			switched ? h('button.small', { onclick: (e) => ((this.marking = !this.marking), e.target.classList.toggle('on', this.marking), this.surface.classList.toggle('marking', this.marking)) }, t('mat.mark')) : null,
			h('button.small', { onclick: () => quietly(ask('removeReference', ref.id)) }, t('mat.remove')));
		this.surface.classList.toggle('marking', this.marking);
		this.#drawable(ref, canvas);
		this.stage.onmount = async () => {
			try {
				if (isModel) {
					const { Viewer } = await import('./viewer3d.js');
					this.viewer = new Viewer(canvas);
					const fit = () => this.viewer && this.surface.clientWidth && this.viewer.size(this.surface.clientWidth, this.surface.clientWidth);
					fit();
					new ResizeObserver(fit).observe(this.surface);
					await this.viewer.load(urlOf(ref.file));
					this.viewer.onmove = () => this.#drawMarks();
					this.#drawMarks();
				} else {
					await picture.decode();
					// Pixel art stays sharp.
					picture.classList.toggle('sprite', Math.max(picture.naturalWidth, picture.naturalHeight) <= 128);
				}
			} catch (error) {
				toast(t('mat.badFile', { name: ref.name, problem: error.message }), true);
			}
		};
		return [bar, this.surface];
	}

	/** Dragging on the reference makes a mark. */
	#drawable(ref, canvas) {
		let start, frame;
		const spot = (e) => {
			const box = this.surface.getBoundingClientRect();
			return [clamp((e.clientX - box.left) / box.width), clamp((e.clientY - box.top) / box.height)];
		};
		const boxOf = ([x, y]) => [Math.min(start[0], x), Math.min(start[1], y), Math.abs(x - start[0]), Math.abs(y - start[1])];
		this.surface.addEventListener('pointerdown', (e) => {
			if (!this.marking || e.button || e.target.closest('.mark')) return;
			e.preventDefault();
			// Else the 3D view would turn along.
			e.stopPropagation();
			this.surface.setPointerCapture(e.pointerId);
			start = spot(e);
			frame = this.layer.appendChild(h('.mark.new'));
		}, true);
		this.surface.addEventListener('pointermove', (e) => {
			if (start) place(frame, boxOf(spot(e)));
		});
		this.surface.addEventListener('pointercancel', () => {
			start = null;
			frame?.remove();
		});
		this.surface.addEventListener('pointerup', (e) => {
			if (!start) return;
			let box = boxOf(spot(e));
			// A click is a mark too.
			if (box[2] < 0.02 && box[3] < 0.02) box = [clamp(start[0] - 0.06), clamp(start[1] - 0.06), 0.12, 0.12];
			start = null;
			frame.remove();
			const n = Math.max(0, ...this.ref.marks.map((mark) => mark.n)) + 1;
			const mark = { n, box, note: '' };
			if (canvas) Object.assign(mark, { view: this.#frozen(canvas, mark), eye: this.viewer.eye });
			this.focus = n;
			quietly(this.#save([...this.ref.marks, mark]));
		});
	}
	#frozen(canvas, mark) {
		const copy = h('canvas', { width: canvas.width, height: canvas.height });
		const pen = copy.getContext('2d');
		pen.fillStyle = '#e9ecef';
		pen.fillRect(0, 0, copy.width, copy.height);
		pen.drawImage(canvas, 0, 0);
		drawMark(pen, mark, copy.width, copy.height);
		return copy.toDataURL('image/png');
	}
	async #save(marks) {
		const { ref } = this;
		const extra = { marks };
		if (ref.kind === 'picture') {
			const image = await load(urlOf(ref.file));
			const [w, h_] = [image.naturalWidth || 512, image.naturalHeight || 512];
			extra.size = [w, h_];
			// Small pictures are shown to the AI enlarged, pixel by pixel.
			const scale = Math.max(1, Math.floor(768 / Math.max(w, h_)));
			const sheet = h('canvas', { width: w * scale, height: h_ * scale });
			const pen = sheet.getContext('2d');
			pen.imageSmoothingEnabled = false;
			pen.drawImage(image, 0, 0, sheet.width, sheet.height);
			extra.marks = marks.map((mark) => {
				const [x, y, bw, bh] = mark.box;
				const crop = h('canvas');
				const zoom = Math.max(1, Math.min(8, Math.round(480 / Math.max(bw * w, bh * h_))));
				crop.width = Math.max(1, Math.round(bw * w * zoom));
				crop.height = Math.max(1, Math.round(bh * h_ * zoom));
				const cropPen = crop.getContext('2d');
				cropPen.imageSmoothingEnabled = false;
				cropPen.drawImage(image, x * w, y * h_, bw * w, bh * h_, 0, 0, crop.width, crop.height);
				return { ...mark, crop: crop.toDataURL('image/png') };
			});
			for (const mark of marks) drawMark(pen, mark, sheet.width, sheet.height);
			if (marks.length) extra.sheet = sheet.toDataURL('image/png');
		}
		await ask('setMarks', ref.id, extra);
	}

	#drawMarks() {
		if (!this.ref) return;
		// A mark on a 3D file belongs to the view it was made in.
		const here = this.viewer && JSON.stringify(this.viewer.eye);
		this.layer.replaceChildren(...this.ref.marks.filter((mark) => !mark.eye || JSON.stringify(mark.eye) === here).map((mark) => {
			const node = h('.mark', { class: mark.view ? 'frozen' : '', title: mark.note }, h('span.tag', String(mark.n)));
			place(node, mark.box);
			return node;
		}));
	}
	#notesOf(ref) {
		if (!ref) return null;
		if (!ref.marks.length) return h('p.hint', ref.kind === 'model' || touch() ? t('mat.hintSwitch') : t('mat.hint'));
		const rows = ref.marks.map((mark) => {
			const input = h('input', {
				value: mark.note, placeholder: t('mat.note'), spellcheck: false,
				onchange: () => quietly(this.#save(this.ref.marks.map((item) => (item.n === mark.n ? { ...item, note: input.value } : item)))),
				onkeydown: (e) => e.key === 'Enter' && input.blur(),
			});
			if (this.focus === mark.n) setTimeout(() => input.focus(), 30);
			return h('.mark-row', mark.eye ? h('button.tag', { title: t('mat.view'), onclick: () => this.viewer?.look(mark.eye) }, String(mark.n)) : h('span.tag', String(mark.n)), input, h('button.x', { title: t('mat.unmark'), onclick: () => quietly(this.#save(this.ref.marks.filter((item) => item.n !== mark.n))) }, '×'));
		});
		this.focus = null;
		return rows;
	}
}

function place(node, [x, y, w, h_]) {
	Object.assign(node.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h_ * 100}%` });
}
function drawMark(pen, { n, box: [x, y, w, h_] }, width, height) {
	const unit = Math.max(width, height) / 100;
	pen.lineWidth = Math.max(2, unit * 0.5);
	pen.strokeStyle = '#ffce3a';
	pen.strokeRect(x * width, y * height, w * width, h_ * height);
	const size = Math.max(16, unit * 5);
	pen.fillStyle = '#ffce3a';
	pen.fillRect(x * width, Math.max(0, y * height - size), size, size);
	pen.fillStyle = '#1b1f26';
	pen.font = `700 ${size * 0.75}px sans-serif`;
	pen.textAlign = 'center';
	pen.textBaseline = 'middle';
	pen.fillText(String(n), x * width + size / 2, Math.max(0, y * height - size) + size / 2);
}
