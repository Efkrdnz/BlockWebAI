// What glows is drawn at full light over the picture, as the game does it. Blockbench itself shows the mask only as a file.
import { bare, main, MASK } from './paint.js';

const lights = new WeakMap();
/** Black where nothing glows, so that what stands in front hides the light behind it. */
function light(texture, mask) {
	const known = lights.get(texture);
	if (known) {
		known.uniforms.skin.value = texture.getMaterial().uniforms?.map?.value ?? texture.getMaterial().map;
		known.uniforms.glow.value = mask?.getMaterial().uniforms?.map?.value ?? mask?.getMaterial().map ?? null;
		known.uniforms.on.value = !!mask;
		return known;
	}
	const material = new THREE.ShaderMaterial({
		side: THREE.DoubleSide,
		uniforms: { skin: { value: null }, glow: { value: null }, on: { value: false } },
		vertexShader: 'varying vec2 place; void main() { place = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
		fragmentShader: 'uniform sampler2D skin; uniform sampler2D glow; uniform bool on; varying vec2 place; void main() { if (texture2D(skin, place).a < 0.05) discard; vec4 c = on ? texture2D(glow, place) : vec4(0.0); gl_FragColor = vec4(c.rgb * c.a, 1.0); }',
	});
	lights.set(texture, material);
	return light(texture, mask);
}
export const glows = () => Texture.all.some((texture) => MASK.test(bare(texture.name)));
/** Renders once more with the light alone and lays it over `picture`, a canvas. */
export function shine(view, picture) {
	const skins = main(), kept = new Map(), maskOf = (texture) => Texture.all.find((other) => MASK.test(bare(other.name)) && bare(other.name).replace(MASK, '') === bare(texture.name));
	const change = (material) => { const texture = skins.find((one) => one.getMaterial() === material); return texture ? light(texture, maskOf(texture)) : material; };
	try {
		for (const { mesh } of Cube.all) if (mesh?.material) kept.set(mesh, mesh.material), (mesh.material = Array.isArray(mesh.material) ? mesh.material.map(change) : change(mesh.material));
		view.render();
		const ground = picture.getContext('2d');
		ground.globalCompositeOperation = 'lighten';
		ground.drawImage(view.canvas, 0, 0);
		ground.globalCompositeOperation = 'source-over';
	} finally {
		for (const [mesh, material] of kept) mesh.material = material;
	}
}
