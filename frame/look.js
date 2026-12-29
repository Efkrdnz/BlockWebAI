// How the model is drawn: clay that shows its form from every side, and glow masks as bright as in the game.

const VERTEX = `
	attribute float highlight;
	varying vec3 vNormal;
	varying vec3 vPlace;
	varying vec2 vUv;
	varying float lift;
	void main() {
		vUv = uv;
		vNormal = normalMatrix * normal;
		lift = highlight == 2.0 ? 0.3 : highlight == 1.0 ? 0.12 : 0.0;
		vec4 place = modelViewMatrix * vec4(position, 1.0);
		vPlace = place.xyz;
		gl_Position = projectionMatrix * place;
	}`;
const SHARED = `
	precision highp float;
	uniform sampler2D map;
	uniform bool CUT;
	uniform float middle;
	varying vec3 vNormal;
	varying vec3 vPlace;
	varying vec2 vUv;
	vec3 facing() {
		if (CUT && texture2D(map, vUv).a < 0.1) discard;
		vec3 n = normalize(vNormal);
		// Not gl_FrontFacing: a mirrored part would look away.
		return dot(n, vPlace) > 0.0 ? -n : n;
	}`;
/** Direction and depth of what is in front, for every pixel. */
const MEASURE = `${SHARED}
	void main() {
		gl_FragColor = vec4(facing(), -vPlace.z - middle);
	}`;
/**
 * From straight ahead every face of a cube model points the same way and would be one flat grey. So a pixel also gets
 * darker beside something that stands in front of it, lighter the nearer it is, and a line where the depth jumps.
 */
const CLAY = `${SHARED}
	uniform sampler2D sheet;
	uniform vec2 pixels;
	uniform float unit;
	uniform float reach;
	uniform float BRIGHTNESS;
	varying float lift;
	vec3 n;
	float depth;
	/** How far a neighbour stands in front of this surface, if the surface went on straight. Behind is negative. */
	float before(vec2 way, out bool bare, out vec3 other) {
		vec4 there = texture2D(sheet, (gl_FragCoord.xy + way) / pixels);
		other = there.xyz;
		bare = dot(other, other) < 0.25;
		vec2 step = way / unit;
		return depth + dot(n.xy, step) / max(n.z, 0.12) - there.w;
	}
	void main() {
		n = facing();
		depth = -vPlace.z - middle;
		float light = 0.5 + 0.56 * max(dot(n, vec3(-0.35, 0.8, 0.49)), 0.0);
		light *= 1.0 - 0.2 * clamp(depth / reach, -1.0, 1.0);
		if (pixels.x > 0.0) {
			bool bare;
			vec3 other;
			float shut = 0.0;
			for (int i = 0; i < 16; i++) {
				float turn = float(i) * 0.7854 + (i < 8 ? 0.0 : 0.39);
				float gap = before(vec2(cos(turn), sin(turn)) * max((i < 8 ? 1.1 : 3.4) * unit, 2.0), bare, other);
				if (!bare) shut += smoothstep(0.08, 0.9, gap) * (1.0 - smoothstep(7.0, 16.0, gap));
			}
			light *= 1.0 - 0.75 * shut / 16.0;
			float edge = 0.0;
			for (int i = 0; i < 4; i++) {
				vec2 way = i == 0 ? vec2(1, 0) : i == 1 ? vec2(-1, 0) : i == 2 ? vec2(0, 1) : vec2(0, -1);
				float gap = before(way * max(1.0, pixels.y / 900.0), bare, other);
				if (bare) edge = max(edge, 0.3);
				else if (gap < -0.2) edge = max(edge, 0.32);
				else if (dot(n, other) < 0.92) edge = max(edge, 0.12);
			}
			light *= 1.0 - edge;
		}
		gl_FragColor = vec4(lift + vec3(0.8, 0.78, 0.75) * light * BRIGHTNESS, 1.0);
		if (lift > 0.1) gl_FragColor.gb *= vec2(1.04, 1.16);
		if (lift > 0.2) gl_FragColor.rg *= vec2(0.6, 0.7);
	}`;

const values = { sheet: { value: null }, pixels: { value: new THREE.Vector2() }, middle: { value: 0 }, unit: { value: 1 }, reach: { value: 1 } };
const cut = (map) => ({ map: { value: map }, CUT: { value: !!map } });
const measure = (map) => new THREE.ShaderMaterial({ uniforms: { ...values, ...cut(map) }, vertexShader: VERTEX, fragmentShader: MEASURE, side: THREE.DoubleSide });
const whole = measure(null);
/** For planes: a drawing on a plane is its shape. Per texture. */
const planes = new Map();

function clay(map) {
	const old = Canvas.monochromaticSolidMaterial;
	return new THREE.ShaderMaterial({ uniforms: { ...old.uniforms, ...values, ...cut(map) }, vertexShader: VERTEX, fragmentShader: CLAY, side: THREE.DoubleSide });
}
const flat = (cube) => [0, 1, 2].some((axis) => Math.abs(cube.to[axis] - cube.from[axis]) < 0.01);
/** On a body, see-through pixels are only paint that is not there yet, and nobody can paint in this stage. */
function shape({ element }) {
	if (Project.view_mode !== 'solid' || !flat(element)) return;
	const texture = Object.values(element.faces).map((face) => face.texture !== null && face.getTexture()).find(Boolean) ?? (Format.single_texture && Texture.getDefault());
	if (!texture) return;
	if (!planes.has(texture)) planes.set(texture, { clay: clay(texture.getMaterial().map), measure: measure(texture.getMaterial().map) });
	element.mesh.material = planes.get(texture).clay;
}

/** Everything of the model that is drawn. */
export const solids = () => Outliner.elements.filter(({ mesh, export: counts, visibility }) => mesh?.isMesh && counts !== false && visibility !== false && mesh.geometry?.attributes.position?.count).map(({ mesh }) => mesh);
/** Where all its corners are now. */
export function corners(meshes = solids()) {
	const out = [];
	const point = new THREE.Vector3();
	Canvas.scene.updateMatrixWorld();
	for (const mesh of meshes) {
		const { position } = mesh.geometry.attributes;
		for (let i = 0; i < position.count; i++) out.push(point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).clone());
	}
	return out;
}
/** How far from `centre`, in the direction `away`, a camera must stand to see all the points. */
export function distance(points, centre, away, wide, tall) {
	const right = new THREE.Vector3(0, 1, 0).cross(away).normalize();
	const up = away.clone().cross(right);
	const point = new THREE.Vector3();
	return points.reduce((most, corner) => {
		point.copy(corner).sub(centre);
		return Math.max(most, point.dot(away) + Math.max(Math.abs(point.dot(right)) / wide, Math.abs(point.dot(up)) / tall));
	}, 1);
}

const sheets = new WeakMap();
const size = new THREE.Vector2();
const colour = new THREE.Color();
const ball = { sphere: new THREE.Sphere(), until: 0 };
function measured(view) {
	const { renderer, camera } = view;
	const meshes = solids();
	renderer.getDrawingBufferSize(size);
	if (!meshes.length || !size.x || !size.y) return;
	let sheet = sheets.get(view);
	// The stencil is not used: with it the depth has 24 bits. 16 are too few for thin parts.
	if (!sheet) sheets.set(view, (sheet = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.FloatType, stencilBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })));
	if (sheet.width !== size.x || sheet.height !== size.y) sheet.setSize(size.x, size.y);

	Canvas.scene.updateMatrixWorld();
	// Only a scale and a middle for the depth, so it need not be right to the pixel.
	if (ball.of !== Project || ball.count !== meshes.length || performance.now() > ball.until) {
		new THREE.Box3().setFromPoints(corners(meshes)).getBoundingSphere(ball.sphere);
		Object.assign(ball, { of: Project, count: meshes.length, until: performance.now() + 1000 });
	}
	camera.updateMatrixWorld();
	const place = ball.sphere.center.clone().applyMatrix4(camera.matrixWorldInverse);
	values.middle.value = -place.z;
	values.reach.value = Math.max(ball.sphere.radius, 1);
	values.unit.value = Math.max(0.01, (size.y / 2) * camera.projectionMatrix.elements[5] / (camera.isPerspectiveCamera ? Math.max(-place.z, 1) : 1));
	values.pixels.value.copy(size);

	// Only the model: selection lines, pivots and the like are drawn by Blockbench afterwards.
	const hidden = [];
	Project.model_3d.traverse((node) => (node.isLine || node.isPoints || node.isSprite) && node.visible && (hidden.push(node), (node.visible = false)));
	const worn = meshes.map((mesh) => mesh.material);
	const own = new Map([...planes.values()].map((plane) => [plane.clay, plane.measure]));
	const others = [];
	const ours = new Set(meshes);
	Project.model_3d.traverse((node) => node.isMesh && !ours.has(node) && node.visible && (others.push(node), (node.visible = false)));
	const [before, alpha] = [renderer.getRenderTarget(), renderer.getClearAlpha()];
	renderer.getClearColor(colour);
	try {
		meshes.forEach((mesh) => (mesh.material = own.get(mesh.material) ?? whole));
		renderer.setClearColor(0, 0);
		renderer.setRenderTarget(sheet);
		renderer.render(Project.model_3d, camera);
	} finally {
		renderer.setRenderTarget(before);
		renderer.setClearColor(colour, alpha);
		meshes.forEach((mesh, i) => (mesh.material = worn[i]));
		for (const node of [...hidden, ...others]) node.visible = true;
	}
	values.sheet.value = sheet.texture;
}

const MASK = /_(glowmask|eyes|emissive|e)$/;
const bare = ({ name }) => name.replace(/\.\w+$/, '');
const patched = new WeakSet();
/** Blockbench shades a mask's pixels like any others. In the game they are always fully lit. */
function glow() {
	const masks = new Map(Texture.all.filter((texture) => MASK.test(bare(texture))).map((texture) => [bare(texture).replace(MASK, ''), texture]));
	for (const texture of Texture.all) {
		const material = texture.getMaterial();
		const mask = masks.get(bare(texture));
		if (!material?.uniforms?.map || (!mask && !patched.has(material))) continue;
		if (!patched.has(material)) {
			patched.add(material);
			const shader = material.fragmentShader
				.replace('uniform sampler2D map;', 'uniform sampler2D map;\nuniform sampler2D GLOW;\nuniform bool GLOWS;')
				.replace('vec4 color = texture2D(map, vUv);', '$&\n\tvec4 shine = GLOWS ? texture2D(GLOW, vUv) : vec4(0.0);\n\tfloat lit = mix(light, max(light, 1.0), max(shine.r, max(shine.g, shine.b)) > 0.02 ? shine.a : 0.0);')
				.replace('color.rgb * light', 'color.rgb * lit');
			if (!shader.includes('color.rgb * lit')) console.warn("Blockbench's own drawing looks different now: glow is not shown.");
			Object.assign(material.uniforms, { GLOW: { value: null }, GLOWS: { value: false } });
			material.fragmentShader = shader;
			material.needsUpdate = true;
		}
		// Of another shape it does not lie on the same pixels.
		const fits = mask && mask.width * texture.height === mask.height * texture.width;
		material.uniforms.GLOWS.value = !!fits;
		material.uniforms.GLOW.value = fits ? mask.getMaterial().map : null;
	}
}

export function dressUp() {
	Canvas.monochromaticSolidMaterial = clay(null);
	Cube.preview_controller.on('update_faces', shape);
	const { render } = Preview.prototype;
	Preview.prototype.render = function () {
		if (project()) {
			try {
				if (Project.view_mode === 'solid') {
					for (const [texture, plane] of planes) {
						if (!Texture.all.includes(texture)) planes.delete(texture);
						plane.clay.uniforms.map.value = plane.measure.uniforms.map.value = texture.getMaterial().map;
					}
					this.controls.update();
					measured(this);
				} else if (Project.view_mode === 'textured') glow();
			} catch (error) {
				// A poorer picture is better than none.
				values.pixels.value.set(0, 0);
				if (!broken) console.error('[desk] look', (broken = error));
			}
		}
		return render.call(this);
	};
}
let broken;
const project = () => typeof Project === 'object' && Project;
