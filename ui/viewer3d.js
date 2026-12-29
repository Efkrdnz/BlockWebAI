// Shows a 3D reference on the mat. Orbit with the mouse or a finger; a mark freezes the view it was made in.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const scene = (result) => result.scene;
const same = (result) => result;
const LOADERS = {
	glb: [async () => (await import('three/addons/loaders/GLTFLoader.js')).GLTFLoader, scene],
	gltf: [async () => (await import('three/addons/loaders/GLTFLoader.js')).GLTFLoader, scene],
	obj: [async () => (await import('three/addons/loaders/OBJLoader.js')).OBJLoader, same],
	fbx: [async () => (await import('three/addons/loaders/FBXLoader.js')).FBXLoader, same],
	stl: [async () => (await import('three/addons/loaders/STLLoader.js')).STLLoader, solid],
	ply: [async () => (await import('three/addons/loaders/PLYLoader.js')).PLYLoader, solid],
};
function solid(geometry) {
	if (!geometry.attributes.normal) geometry.computeVertexNormals();
	return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#c9cdd2', vertexColors: !!geometry.attributes.color, roughness: 0.8 }));
}

export class Viewer {
	constructor(canvas) {
		this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
		this.scene = new THREE.Scene();
		this.scene.add(new THREE.HemisphereLight('#ffffff', '#6b7a78', 1.5));
		const sun = new THREE.DirectionalLight('#ffffff', 1.5);
		sun.position.set(-3, 5, 4);
		this.scene.add(sun);
		this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
		this.controls = new OrbitControls(this.camera, canvas);
		this.controls.addEventListener('change', () => (this.draw(), this.onmove?.()));
	}
	async load(url) {
		const [loader, pick] = LOADERS[url.split('.').pop().toLowerCase()];
		const thing = pick(await new (await loader())().loadAsync(url));
		const box = new THREE.Box3().setFromObject(thing);
		const size = box.getSize(new THREE.Vector3()).length() || 1;
		const holder = new THREE.Group();
		thing.position.sub(box.getCenter(new THREE.Vector3()));
		holder.add(thing);
		holder.scale.setScalar(2 / size);
		if (this.model) this.scene.remove(this.model);
		this.scene.add((this.model = holder));
		this.camera.position.set(1.9, 1.1, 2.9);
		this.controls.target.set(0, 0, 0);
		this.controls.update();
		this.draw();
	}
	size(width, height) {
		this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
		this.renderer.setSize(width, height, false);
		this.camera.aspect = width / height;
		this.camera.updateProjectionMatrix();
		this.draw();
	}
	/** Where the camera stands, to come back to a mark. */
	get eye() {
		return [...this.camera.position.toArray(), ...this.controls.target.toArray()].map((value) => Math.round(value * 1000) / 1000);
	}
	look(eye) {
		this.camera.position.fromArray(eye);
		this.controls.target.fromArray(eye, 3);
		this.controls.update();
		this.draw();
		this.onmove?.();
	}
	draw() {
		this.renderer.render(this.scene, this.camera);
	}
	dispose() {
		this.controls.dispose();
		this.renderer.dispose();
	}
}
