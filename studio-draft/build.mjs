// node studio-draft/build.mjs model.bbmodel pictures.json out.html     one file, opens anywhere
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url)), [model, pictures, out] = process.argv.slice(2);
const { outputFiles } = await build({ entryPoints: [join(here, 'draft.js')], bundle: true, format: 'esm', minify: true, target: 'es2022', write: false });
const font = readFileSync(join(here, '../node_modules/@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2')).toString('base64'), ext = readFileSync(join(here, '../node_modules/@fontsource-variable/archivo/files/archivo-latin-ext-standard-normal.woff2')).toString('base64');
const m = JSON.parse(readFileSync(model, 'utf8'));
const small = { resolution: m.resolution, outliner: m.outliner, groups: m.groups, textures: m.textures.map(({ source, uv_width, uv_height }) => ({ source, uv_width, uv_height })), elements: m.elements.map(({ uuid, type, from, to, rotation, origin, inflate, faces }) => ({ uuid, type, from, to, rotation, origin, inflate, faces })), animations: m.animations.filter((a) => /misc\.idle|move\.walk$|misc\.death/.test(a.name)).map(({ name, loop, length, animators }) => ({ name, loop, length, animators: Object.fromEntries(Object.entries(animators).map(([k, v]) => [k, { keyframes: (v.keyframes ?? []).map(({ channel, data_points, time, interpolation }) => ({ channel, data_points, time, interpolation })) }])) })) };
const face = (data, range) => `@font-face{font-family:'Archivo';font-weight:100 900;font-stretch:62% 125%;src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${range}}`;
const safe = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
const put = (s, mark, value) => s.split(mark).join(value);
let page = readFileSync(join(here, 'index.html'), 'utf8');
page = put(page, '/*FONTS*/', face(font, 'U+0000-00FF,U+0131,U+0152-0153,U+2000-206F') + face(ext, 'U+0100-0130,U+0132-0151,U+0154-02BA'));
page = put(page, '/*MODEL*/null', safe(small));
page = put(page, '/*PICTURES*/null', safe(JSON.parse(readFileSync(pictures, 'utf8'))));
page = put(page, '<script>/*SCRIPT*/</script>', `<script type="module">${outputFiles[0].text.replace(/<\/script/g, '<\\/script')}</script>`);
writeFileSync(out, page);
console.log(`${(page.length / 1e6).toFixed(2)} MB`);
