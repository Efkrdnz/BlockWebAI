#!/usr/bin/env python3
"""wk.py - one tool for everything. Run it, don't read it.

  python wk.py doctor                       are Python and the packages there
  python wk.py new NAME --kind sword        a new weapon: weapons/NAME/ (kinds: dagger sword katana greatsword axe hammer scythe staff spear)
  python wk.py sketch NAME                  black outlines of your ideas, large and at 32 pixels
  python wk.py look NAME                    front, angle, side  (--clay without paint, --zoom U0 U1 close, --views front,back, --tick N, --nofx)
  python wk.py check NAME                   what is wrong with model, paint and motion, in words
  python wk.py build NAME                   .bbmodel and the game files
  python wk.py hand NAME                    after build: inventory, in the hand, the swing tick by tick
  python wk.py film NAME                    after build: GIFs for a person to look at
  python wk.py attacks NAME                 after build: own hold and a chain of cuts for the left click (weapons/NAME/attacks.py)
  python wk.py mod NAME PATH_TO_MOD         puts weapon and renderer into a mod (--version 1.21.1 | 1.21.4 | 1.20.1, default: found out)
  python wk.py zip NAME                     a zip with weapon, renderer and steps (--version)
"""
import argparse, os, re, shutil, sys, time
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)); VERS = {'1.21.1': 'neoforge-1.21.1', '1.21.4': 'neoforge-1.21.4', '1.20.1': 'forge-1.20.1'}
if hasattr(sys.stdout, 'reconfigure'): sys.stdout.reconfigure(encoding='utf-8', errors='replace')
def stop(t): print(t); sys.exit(1)
def folder(n): d = HERE / 'weapons' / n; return d if d.exists() else stop(f'there is no weapons/{n}. First: python wk.py new {n} --kind sword')
def doctor(a=None):
    bad = []
    if sys.version_info < (3, 9): bad.append('Python 3.9 or newer is needed')
    for m in ('numpy', 'PIL', 'numba'):
        try: __import__(m)
        except Exception: bad.append(f'{m} is missing: {os.path.basename(sys.executable)} -m pip install {"pillow" if m == "PIL" else m}' + (' (works without it, but 5 to 20 times slower; attacks need it)' if m == 'numba' else ''))
    print('\n'.join(bad) if bad else f'all there. Python {sys.version.split()[0]}'); return bad
def load(n):
    """runs weapons/n/weapon.py; mistakes come back short"""
    from kit import core, fx, motion, view; core.reset(); fx._clear(); motion.ANIMS.clear(); view.CACHE.clear(); p = folder(n) / 'weapon.py'; src = p.read_text(encoding='utf-8'); g = {'__name__': 'weapon', '__file__': str(p)}; sys.modules.pop('sketch', None); sys.path[:] = [str(p.parent)] + [x for x in sys.path if not x.startswith(str(HERE / 'weapons'))]
    try: exec(compile(src, str(p), 'exec'), g)
    except Exception as e: trouble(e, p)
    if not core.BOXES: stop('weapon.py builds nothing yet')
    core.part()
    return view
def trouble(e, p):
    import traceback; tb = [f for f in traceback.extract_tb(e.__traceback__) if os.path.samefile(f.filename, p)] if not isinstance(e, SyntaxError) else []; stop(f'{type(e).__name__}: {e}' + (f'\n  line {tb[-1].lineno}: {tb[-1].line[:200]}' if tb else f'\n  line {getattr(e, "lineno", "?")}'))
def safe(n, f, *a, **k):
    try: return f(*a, **k)
    except SystemExit: raise
    except Exception as e: trouble(e, folder(n) / 'weapon.py')
def save(im, n, f): d = folder(n) / 'out'; d.mkdir(exist_ok=True); im.save(d / f, optimize=True); print(f'weapons/{n}/out/{f}  {im.width}x{im.height}')
def new(a):
    if not re.fullmatch(r'[a-z][a-z0-9_]*', a.name): stop('the name is the item id: a-z, 0-9 and _')
    d = HERE / 'weapons' / a.name
    if d.exists(): stop(f'weapons/{a.name} is there already')
    from kit.check import LENGTH; lo, hi = LENGTH.get(a.kind, (100, 140)); d.mkdir(parents=True); t = (HERE / 'kit' / 'start.txt').read_text(encoding='utf-8'); s, w = t.split('=====\n'); r = lambda x: x.replace('NAME', a.name).replace('KIND', a.kind).replace('LENGTH', f'{lo} to {hi}').replace('GRIPU', '10' if a.kind == 'dagger' else '30' if a.kind in ('axe', 'hammer', 'scythe', 'staff', 'spear') else '17'); (d / 'sketch.py').write_text(r(s), encoding='utf-8'); (d / 'weapon.py').write_text(r(w), encoding='utf-8'); print(f'weapons/{a.name}/sketch.py and weapon.py. Next: pages/1-idea.md')
def sketch(a):
    import numpy as np; from PIL import Image; from kit import shape, view; p = folder(a.name) / 'sketch.py'; g = {'__name__': 'sketch'}
    try: exec(compile(p.read_text(encoding='utf-8'), str(p), 'exec'), g)
    except Exception as e: trouble(e, p)
    ims = []
    for n, s in g['IDEAS'].items():
        s = s if isinstance(s, shape.Shape) else shape.poly(s); b = s.bounds; L = max(b[2] - b[0], (b[3] - b[1]) * 1.8); c = ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)
        def pic(W, H, k, rot, ss=3): x, y = np.meshgrid((np.arange(W * ss) + .5) / ss - W / 2, H / 2 - (np.arange(H * ss) + .5) / ss); r = np.radians(rot); u = (x * np.cos(r) + y * np.sin(r)) / k + c[0]; v = (-x * np.sin(r) + y * np.cos(r)) / k + c[1]; return Image.fromarray(np.where(s.has(u, v), 20, 232).astype(np.uint8)).resize((W, H), Image.BOX).convert('RGB')
        m = Image.new('RGB', (564, 256), (232,) * 3); m.paste(pic(460, 256, 440 / L, 0), (0, 0)); z = pic(32, 32, 31 / (max(b[2] - b[0], b[3] - b[1]) * .76), 45); m.paste(z.resize((96, 96), Image.NEAREST), (464, 156)); d = view.ImageDraw.Draw(m); d.text((6, 3), n, font=view.font(14), fill=(150, 50, 20)); ims.append(m)
    save(view.stack([view.stack(ims[i:i + 2], True) for i in range(0, len(ims), 2)]), a.name, 'sketch.png')
def look(a):
    view = load(a.name); k = dict(clay=a.clay, fx=not (a.nofx or a.clay), tick=a.tick, anim='misc.idle' if 'misc.idle' in view.motion.ANIMS and not a.clay else None); ims = []; names = a.views.split(',') if a.views else ['front', 'angle', 'side'] if not a.zoom else ['front', 'angle']
    for v in names:
        if v not in view.VIEWS: stop('views: ' + ', '.join(view.VIEWS))
        o = dict(view.VIEWS[v]); W = 900
        if a.zoom:
            from kit import core; u0, u1 = a.zoom; q = [b.c[1] + k * b.size[1] / 2 for b in core.BOXES if u0 < b.c[0] < u1 and not core.BONES[b.bone].get('fx') for k in (-1, 1)] or [0]; m = (min(q) + max(q)) / 2; h = min(max((u1 - u0) * .16, (max(q) - min(q)) * .54), (u1 - u0) * .8); W = int(min(1100, (1.2e6 / len(names) / (2 * h / (u1 - u0))) ** .5)); z = (-u1, m - h, -u0, m + h) if v == 'back' else (u0, m - h, u1, m + h); z = z if v != 'angle' else (u0 * .87 - 1, m - h, u1 * .87 + 1, m + h); im = safe(a.name, view.shot, size=(W, int(W * 2 * h / (u1 - u0))), view=z, **o, **k)
        else:
            im = safe(a.name, view.shot, size=(W, 40), ss=1, **o, **k); b = im.info['view']; H = int(min(430, max(90, W * (b[3] - b[1]) / (b[2] - b[0])))); im = safe(a.name, view.shot, size=(W, H), **o, **k)
        ims.append(view.tag(im, v))
    from kit import core; save(view.stack(ims), a.name, 'clay.png' if a.clay else 'zoom.png' if a.zoom else 'look.png'); print(len(core.BOXES), 'cubes,', len(core.BONES), 'bones')
def check(a):
    load(a.name); from kit import check as c, core; s = safe(a.name, c.model_notes) + safe(a.name, c.paint_notes); g = folder(a.name) / 'out' / 'game' / a.name
    if (g / 'weapon.json').exists():
        from kit import gameview; item, _ = gameview.load(g); s += c.motion_notes(item)
        if g.stat().st_mtime < (folder(a.name) / 'weapon.py').stat().st_mtime - 1 and (g / 'weapon.json').stat().st_mtime < (folder(a.name) / 'weapon.py').stat().st_mtime: s.append('motion was checked on an older build: build again')
    print(f'{len(core.BOXES)} cubes, {len(core.BONES)} bones'); print('\n'.join('- ' + x for x in s) if s else 'nothing found. Now use your eyes')
def build(a):
    load(a.name); from kit import out; d = folder(a.name) / 'out'; d.mkdir(exist_ok=True); p = d / f'{a.name}.bbmodel'; i = safe(a.name, out.bbmodel, p); data, im, said = out.game(p, d / 'game' / a.name); from kit import check as ck; l = ck.lift(item(a.name)[1])
    if l: i = out.bbmodel(p); data, im, said = out.game(p, d / 'game' / a.name); print(l)
    print('\n'.join(x for x in said if 'were worked out from the grip' not in x)); mb = im.width * im.height * 4 / 1e6; print(f'in the game {mb:.1f} MB of texture' + ('. That is a lot: fewer live pieces, smaller effects, frames=16' if mb > 24 else '')); print(f'weapons/{a.name}/out/{a.name}.bbmodel and out/game/{a.name}/')
    if (d.parent / 'attacks.py').exists(): print('attacks.py is there: run "attacks" again, the new build does not have it')
def item(n):
    from kit import gameview; g = folder(n) / 'out' / 'game' / n
    if not (g / 'weapon.json').exists(): stop(f'first: python wk.py build {n}')
    return gameview, gameview.load(g)[0]
def hand(a):
    gv, it = item(a.name); from PIL import Image; from kit import view; icon = gv.shot(it, 'gui', size=(16, 16), sharp=8).resize((96, 96), Image.NEAREST); r1 = view.stack([gv.on_slot(icon).convert('RGB'), gv.on_slot(gv.shot(it, 'gui', size=(190, 190))).convert('RGB'), gv.shot(it, 'first', size=(390, 220)).convert('RGB'), gv.shot(it, 'third', size=(260, 220)).convert('RGB')], True); rows = [r1]
    if 'swing' in it.data['animations']:
        for w, z in (('first', (176, 110)), ('third', (176, 150))): rows.append(view.stack([view.tag(gv.shot(it, w, t / 20, t / 20, z, 2 if w == 'third' else 2).convert('RGB'), f'tick {t}') for t in (1, 2, 3, 4, 6, 9)], True))
    save(view.stack(rows), a.name, 'hand.png')
def film(a):
    """four parts side by side"""
    d = folder(a.name) / 'out'; item(a.name)
    if not a.part:
        import subprocess; r = [subprocess.Popen([sys.executable, str(HERE / 'wk.py'), 'film', a.name, '--part', x], stdout=subprocess.PIPE, stderr=subprocess.STDOUT) for x in ('idle', 'turn', 'swing', 'angles')]; t = [(q.communicate()[0].decode('utf-8', 'replace'), q.returncode) for q in r]; bad = [x for x, c in t if c]
        if bad: stop(bad[0][-500:])
        print(f'weapons/{a.name}/out/{a.name}-idle.gif, -turn.gif, -swing.gif, -angles.png. They are for the person, you need not open them'); return
    view = load(a.name); T = view.motion.ANIMS['misc.idle'][0]
    if a.part == 'swing': gv, it = item(a.name); f = gv.film(it, 'first', (480, 270), 20); g = gv.film(it, 'third', (360, 270), 20); gif([view.stack([x, y], True) for x, y in zip(f, g)], d / f'{a.name}-swing.gif', 50); return
    if a.part == 'angles':
        ims = []
        for v in ('front', 'angle', 'side', 'back'): o = view.VIEWS[v]; im = view.shot(size=(1400, 40), ss=1, anim='misc.idle', **o); c = im.info['view']; ims.append(view.shot(size=(1400, int(min(600, max(110, 1400 * (c[3] - c[1]) / (c[2] - c[0]))))), anim='misc.idle', **o))
        view.stack(ims).save(d / f'{a.name}-angles.png'); return
    im = view.shot(size=(900, 40), ss=1, anim='misc.idle'); b = im.info['view']
    if a.part == 'idle': n = int(T * 12.5); H = int(min(460, 900 * (b[3] - b[1]) / (b[2] - b[0]))) + 20; gif([view.shot(size=(900, H), anim='misc.idle', second=i * .08, view=b) for i in range(n)], d / f'{a.name}-idle.gif', 80)
    else: gif([view.shot(yaw=i * 10, pitch=12, size=(640, 340), anim='misc.idle', second=i * .08 % T, view=b) for i in range(36)], d / f'{a.name}-turn.gif', 80)
def gif(fr, p, ms):
    from PIL import Image; w = Image.new('RGB', (fr[0].width, fr[0].height * 5))
    for i in range(5): w.paste(fr[i * len(fr) // 5], (0, i * fr[0].height))
    q = w.quantize(255, dither=Image.Dither.NONE); o = [f.quantize(palette=q, dither=Image.Dither.NONE) for f in fr]; o[0].save(p, save_all=True, append_images=o[1:], duration=ms, loop=0, optimize=False)
def attacks(a):
    d = folder(a.name); gv, it = item(a.name); p = d / 'attacks.py'; sys.path.insert(0, str(HERE / 'attacks')); import chain
    if not p.exists(): p.write_text(chain.starter(a.name, it.data), encoding='utf-8'); print(f'weapons/{a.name}/attacks.py written with the usual cuts for its kind. Change it with pages/5-attacks.md')
    g = d / 'out' / 'game' / a.name; C, notes = chain.made(g, a.name, d); ims, _ = chain.sheet(g, C); save(ims, a.name, 'attacks.png'); print('\n'.join(f'- {n}' for n in notes) or 'the cuts are fine: blade in the picture, edge ahead, nothing in the ground')
def steps(ver, n): return (HERE / 'game' / VERS[ver] / 'STEPS.txt').read_text(encoding='utf-8').replace('NAME', n)
def zip_(a):
    import zipfile; ver = a.version or '1.21.1'; gv, it = item(a.name); g = folder(a.name) / 'out' / 'game' / a.name; p = folder(a.name) / 'out' / f'{a.name}-{VERS[ver]}.zip'
    with zipfile.ZipFile(p, 'w', zipfile.ZIP_DEFLATED) as z:
        for f in ('weapon.json', 'texture.png'): z.write(g / f, f'animated_weapons/{a.name}/{f}')
        z.write(HERE / 'game' / VERS[ver] / 'AnimatedWeapons.java', 'AnimatedWeapons.java'); z.writestr('STEPS.txt', steps(ver, a.name)); z.write(folder(a.name) / 'out' / f'{a.name}.bbmodel', f'{a.name}.bbmodel')
    print(f'weapons/{a.name}/out/{p.name}  {p.stat().st_size // 1024} KB, for Minecraft {ver}')
def mod(a):
    from kit import install; m = Path(a.path).expanduser()
    if not (m / 'src/main/java').is_dir(): stop(f'{m} has no src/main/java. Give the folder with build.gradle')
    ver = a.version or install.version(m) or stop('cannot tell the Minecraft version. Add --version 1.21.1, 1.21.4 or 1.20.1'); modid = install.put(m, HERE / 'game' / VERS[ver] / 'AnimatedWeapons.java', 'forge' if ver == '1.20.1' else 'neoforge', a.modid); item(a.name); g = folder(a.name) / 'out' / 'game' / a.name; t = m / 'src/main/resources/assets' / modid / 'animated_weapons' / a.name; t.mkdir(parents=True, exist_ok=True)
    for f in ('weapon.json', 'texture.png'): shutil.copy2(g / f, t / f)
    print(f'copied to {t}\nStill to do, if the item is not there yet:\n' + steps(ver, a.name).split('ITEM\n')[1].replace('<modid>', modid))
def main():
    ap = argparse.ArgumentParser(usage='see: python wk.py'); ap.add_argument('do', nargs='?'); ap.add_argument('name', nargs='?'); ap.add_argument('path', nargs='?'); ap.add_argument('--kind', default='sword'); ap.add_argument('--clay', action='store_true'); ap.add_argument('--nofx', action='store_true'); ap.add_argument('--zoom', type=float, nargs=2); ap.add_argument('--views'); ap.add_argument('--tick', type=float, default=0); ap.add_argument('--version', choices=VERS); ap.add_argument('--modid'); ap.add_argument('--part', help=argparse.SUPPRESS); ap.add_argument('--slow', action='store_true'); a = ap.parse_args(); do = dict(doctor=doctor, new=new, sketch=sketch, look=look, check=check, build=build, hand=hand, film=film, attacks=attacks, mod=mod, zip=zip_)
    if a.do not in do: stop(__doc__)
    if a.do != 'doctor' and not a.name: stop('which weapon? python wk.py ' + a.do + ' NAME')
    if a.do != 'doctor':
        try: import numpy, PIL
        except ImportError: doctor(); sys.exit(1)
    os.environ.setdefault('NUMBA_CACHE_DIR', str(HERE / '.cache')); do[a.do](a)
if __name__ == '__main__': main()
