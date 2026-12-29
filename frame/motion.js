// Shows clips and animated textures without going into Blockbench's animation mode, so that they can be judged at any time.
import { corners } from './look.js';

const clips = () => Blockbench.Animation?.all ?? [];
const moving = () => Texture.all.filter((texture) => texture.frameCount > 1);
/** Seconds a clip takes until it starts again. One that does not loop rests a moment at its end. */
const lasts = (clip) => Math.max(clip.length, 0.05) + (clip.loop === 'loop' ? 0 : 0.7);

export const motions = () => ({ clips: clips().map(({ uuid, name, length }) => ({ uuid, name, length })), flicker: moving().length > 0 });

/** Blockbench works out the pose itself, so it is the one that is exported. */
function pose(clip, at) {
	const { time } = Timeline;
	Timeline.time = Math.min(at % lasts(clip), clip.length);
	Animator.showDefaultPose(true);
	Animator.stackAnimations([clip], false, 0, { effects: false });
	Timeline.time = time;
}
function rest() {
	Animator.showDefaultPose();
	if (Modes.animate) Animator.preview();
}
const frames = () => new Map(moving().map((texture) => [texture, texture.currentFrame]));
function showFrames(kept) {
	const changed = moving().filter((texture) => texture.currentFrame !== (kept.get(texture) ?? 0));
	for (const texture of changed) texture.currentFrame = kept.get(texture) ?? 0;
	if (changed.length) TextureAnimator.update(changed);
}

let playing = null;
export const isPlaying = () => !!playing;
const listeners = [];
export const onPlaying = (listener) => listeners.push(listener);
const say = () => listeners.forEach((listener) => listener(playing ? playing.uuid ?? true : null));

export function stop() {
	if (!playing) return;
	const { kept } = playing;
	playing = null;
	if (typeof Project === 'object' && Project) {
		rest();
		showFrames(kept);
	}
	say();
}
/** @param {string | null} uuid a clip; without one only the textures move */
export function play(uuid) {
	stop();
	if (uuid ? !clips().some((clip) => clip.uuid === uuid) : !moving().length) return;
	playing = { uuid, since: performance.now(), kept: frames() };
	say();
}
/** Before each picture. A clip that the AI changes meanwhile goes on in its new form. */
export function advance() {
	if (!playing) return;
	const { uuid, since } = playing;
	const clip = uuid && clips().find((clip) => clip.uuid === uuid);
	if (uuid && !clip) return stop();
	const at = (performance.now() - since) / 1000;
	if (clip) pose(clip, at);
	TextureAnimator.playAnimationFrame(at);
}
/** Runs something with the model at rest, as it is saved. */
export function still(run) {
	if (!playing) return run();
	rest();
	return run();
}

/** Length of a film of this clip, or of the slowest texture, in seconds. */
function long(clip) {
	const seconds = clip ? lasts(clip) : Math.max(...moving().map((texture) => texture.frameCount / (Format.texture_mcmeta ? 20 / texture.frame_time : Math.max(texture.fps, 1))));
	return Math.min(Math.max(seconds, 0.2), 6);
}
/** Places the model at some moments of a clip and calls `shoot` for each, given all corners it reaches in that clip. */
export function film({ uuid, fps, from, count }, shoot) {
	const clip = uuid && clips().find((clip) => clip.uuid === uuid);
	if (!clip && !moving().length) return { total: 0, pictures: [] };
	const seconds = long(clip);
	const total = Math.max(2, Math.round(seconds * fps));
	const kept = playing?.kept ?? frames();
	const pictures = [];
	try {
		const reached = [];
		for (let i = 0; i < 8; i++) {
			if (clip) pose(clip, (seconds * i) / 8);
			if (clip || !i) reached.push(...corners());
		}
		for (let i = from; i < Math.min(from + count, total); i++) {
			if (clip) pose(clip, i / fps);
			TextureAnimator.playAnimationFrame(i / fps);
			pictures.push(shoot(reached));
		}
	} finally {
		rest();
		if (!playing) showFrames(kept);
	}
	return { total, pictures };
}
