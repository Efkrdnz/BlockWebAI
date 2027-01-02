"""Between BlockWebAI and the weapon kit. The kit stays as it is, so that a newer one takes its place; what the desk wants
differently stands here: ideas in colour, and a model the way the desk keeps it. Everything lies in the browser's memory."""
import argparse, contextlib, importlib, io, json, os, re, sys, traceback
import numpy as np
KIT = '/kit'
NOT_HERE = {'doctor': '', 'film': 'The desk shows the movement to the user.', 'zip': 'The desk saves the model for the game.', 'mod': 'The desk saves the model for the game.', 'build': 'The desk builds by itself when you hand in the animation.'}
GROUND, INK = (236, 234, 228), (18, 18, 20)


def start():
    os.chdir(KIT)
    sys.dont_write_bytecode = True
    sys.path[:0] = [KIT, '/py']


def step(text): return go(**json.loads(text))
def go(name, files, line='', model=False, finish=False):
    """files as the AI wrote them; line = a command of the kit; model = the .bbmodel; finish = as well hand, inventory and ground,
    and a look at it in the game"""
    home = f'{KIT}/weapons/{name}'
    out = f'{home}/out'
    os.makedirs(out, exist_ok=True)
    for f, text in files.items():
        p = f'{home}/{f}'
        if not os.path.exists(p) or open(p, encoding='utf-8').read() != text:
            with open(p, 'w', encoding='utf-8') as h: h.write(text)
    sys.path[:] = [p for p in sys.path if not p.startswith(KIT + '/weapons')] + [home]           # weapon.py may take its outlines from sketch.py
    sys.modules.pop('sketch', None); importlib.invalidate_caches()
    for f in os.listdir(out):
        if f.endswith('.png'): os.remove(f'{out}/{f}')
    said, answer, ok = io.StringIO(), {}, True
    with contextlib.redirect_stdout(said):
        try:
            words = line.split()
            if words: answer.update(command(name, home, words, line) or {})
            if model or finish: answer['model'] = bbmodel(name, out, finish)
            if finish: answer['stance'] = cuts(wk_of(), name, home)
        except SystemExit as e: ok = not e.code
        except Exception:
            ok = False
            last = traceback.format_exc().strip().split('\n')
            print('\n'.join(last[-3:])[:900])
    os.makedirs(out, exist_ok=True)
    answer['files'] = {f: text for f in ('sketch.py', 'weapon.py', 'attacks.py') if os.path.exists(f'{home}/{f}') and (text := open(f'{home}/{f}', encoding='utf-8').read()) != files.get(f)}
    answer['pictures'] = [open(f'{out}/{f}', 'rb').read() for f in sorted(os.listdir(out), key=lambda f: (f == 'attacks.png', f)) if f.endswith('.png')]
    answer['said'], answer['ok'] = clean(said.getvalue()), ok
    return answer


def clean(said):
    """without places on a disk that is not there, and without what the desk does by itself"""
    drop = ('weapons/', 'attacks.py is there', '- bones that never move', '- no idle', '- no swing', '- motion was checked on an older build')
    return '\n'.join(l for l in said.split('\n') if l.strip() and not l.startswith(drop))


def command(name, home, words, line):
    import wk
    do = words[0]
    if do in NOT_HERE: print(NOT_HERE[do] or 'Everything is there.'); return
    if do == 'new' and os.path.exists(f'{home}/weapon.py'): print('It is there already.'); return
    if do == 'new': os.path.isdir(home + '/out') and os.rmdir(home + '/out'); os.path.exists(home) and not os.listdir(home) and os.rmdir(home)
    if do == 'sketch': return sketch(wk, name, home)
    if do == 'take': return take(wk, name, home, line.split(None, 2)[2].strip(' "\'') if len(words) > 2 else '')
    if do in ('hand', 'attacks') and stale(name, home): wk.build(argparse.Namespace(name=name))
    sys.argv = ['wk.py'] + words
    wk.main()
    if do == 'new': print('sketch.py is ready for your ideas. weapon.py begins like this; its colours, shapes and motion are yours:\n' + open(f'{home}/weapon.py', encoding='utf-8').read())


def stale(name, home):
    g = f'{home}/out/game/{name}/weapon.json'
    return not os.path.exists(g) or os.path.getmtime(g) < os.path.getmtime(f'{home}/weapon.py')


def bbmodel(name, out, finish):
    import wk
    from kit import check, out as writer
    if finish:
        wk.build(argparse.Namespace(name=name)); wk.check(argparse.Namespace(name=name)); wk.hand(argparse.Namespace(name=name))
    else:
        wk.load(name); i = writer.bbmodel(f'{out}/{name}.bbmodel'); print(f"{i['cubes']} cubes, {len(wk_bones())} bones, built")
    m = json.load(open(f'{out}/{name}.bbmodel', encoding='utf-8'))
    m['meta']['model_format'], m['geckolib_model_type'] = 'geckolib_model', 'ITEM'          # bones, movement and free turns
    for t in m['textures']: t['render_mode'] = 'default'
    if finish: m['display'] = json.load(open(f'{out}/game/{name}/weapon.json', encoding='utf-8'))['display']
    return json.dumps(m, separators=(',', ':'))


def wk_of():
    import wk
    return wk


def cuts(wk, name, home):
    """how it is held and the cuts of the left click, with names in place of numbers: the desk numbers the bones anew. A weapon is
    finished without them as well."""
    try:
        wk.attacks(argparse.Namespace(name=name))
        d = json.load(open(f'{home}/out/game/{name}/weapon.json', encoding='utf-8'))
    except (Exception, SystemExit) as e:
        print(f'The cuts of the left click could not be made, attacks.py: {type(e).__name__}: {e}'[:400])
        return None
    names, s = [b['name'] for b in d['bones']], d['stance']
    call = lambda b: names[b] if b >= 0 else b
    s['blade'], s['sheath'] = call(s['blade']), call(s['sheath'])
    for kind in ('eyes', 'body'):
        for c in s[kind].values():
            c['still'] = [call(b) for b in c['still']]
            for t in c['tracks'] + c['frames']: t['bone'] = call(t['bone'])
    return json.dumps(s, separators=(',', ':'))


def wk_bones():
    from kit import core
    return core.BONES


# ---- ideas in colour

def ideas(wk, name, home):
    p = wk.Path(f'{home}/sketch.py')
    if not p.exists(): wk.stop(f'First: new {name} --kind sword, or whatever it is')
    g = {'__name__': 'sketch'}
    try: exec(compile(p.read_text(encoding='utf-8'), str(p), 'exec'), g)
    except Exception as e: wk.trouble(e, p)
    from kit import shape
    out = {}
    for n, v in g.get('IDEAS', {}).items():
        parts = [(v, None)] if isinstance(v, shape.Shape) else [(x if isinstance(x, tuple) else (x, None)) for x in v]
        out[str(n)] = [(q if isinstance(q, shape.Shape) else shape.poly(q), c) for q, c, *_ in (p if len(p) > 1 else (*p, None) for p in parts)]
    return out or wk.stop('IDEAS is empty')


def bounds(parts): b = np.array([s.bounds for s, c in parts if c != 'cut']); return b[:, 0].min(), b[:, 1].min(), b[:, 2].max(), b[:, 3].max()


def draw(parts, size, scale, turn=0., black=False, ss=2):
    """colour, then how much of each pixel is covered"""
    from kit import core
    W, H = size; b = bounds(parts); cu, cv = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2; r = np.radians(turn)
    x, y = np.meshgrid(((np.arange(W * ss) + .5) / ss - W / 2) / scale, (H / 2 - (np.arange(H * ss) + .5) / ss) / scale)
    u, v = x * np.cos(r) + y * np.sin(r) + cu, -x * np.sin(r) + y * np.cos(r) + cv
    rgb, a = np.zeros((H * ss, W * ss, 3)), np.zeros((H * ss, W * ss))
    for s, c in parts:
        q = s.bounds; m = (u >= q[0]) & (u <= q[2]) & (v >= q[1]) & (v <= q[3])
        if not m.any(): continue
        k = np.zeros(m.shape, bool); k[m] = s.has(u[m], v[m])
        if c == 'cut': a[k] = 0; continue
        rgb[k] = INK if black or not c else core.hexc(c); a[k] = 1
    rgb = (rgb * a[..., None]).reshape(H, ss, W, ss, 3).sum((1, 3)); a = a.reshape(H, ss, W, ss).sum((1, 3))
    return rgb / np.maximum(a, 1)[..., None], a / ss / ss


def on_paper(p): rgb, a = p; return np.rint(rgb * a[..., None] + np.array(GROUND) * (1 - a[..., None])).astype(np.uint8)


def sketch(wk, name, home):
    from PIL import Image, ImageDraw
    all_ = ideas(wk, name, home); rows = []
    for n, parts in all_.items():
        b = bounds(parts); L, h = b[2] - b[0], b[3] - b[1]; W = 700 if len(all_) > 1 else 1100; k = min((W - 30) / L, 420 / h); H = int(h * k) + 46
        row = Image.new('RGB', (W + 420, max(H, 210)), GROUND); row.paste(Image.fromarray(on_paper(draw(parts, (W, H), k))), (0, 20 if H < 190 else 0))
        q = min(400 / L, 110 / h); row.paste(Image.fromarray(on_paper(draw(parts, (410, 120), q, black=True))), (W + 5, 0))
        d = (L + h) * .7071; slot = Image.fromarray(on_paper(draw(parts, (32, 32), 31 / d, 45, ss=4))); row.paste(slot, (W + 20, 140)); row.paste(slot.resize((84, 84), Image.NEAREST), (W + 90, 122))
        ImageDraw.Draw(row).text((8, 4), n, fill=(150, 50, 20)); rows.append(row)
    from kit import view
    view.stack(rows, bg=(190, 188, 180)).save(f'{home}/out/sketch.png')
    return {'ideas': list(all_)}


def take(wk, name, home, which):
    """the drawing upright, the tip on top, see-through around it"""
    from PIL import Image
    all_ = ideas(wk, name, home); which = next(iter(all_)) if len(all_) == 1 else which
    if which not in all_: wk.stop(f'None is called "{which}". There are: ' + ', '.join(all_))
    parts = all_[which]; b = bounds(parts); k = min(1300 / (b[2] - b[0]), 1300 / (b[3] - b[1]), 40); W, H = int((b[2] - b[0]) * k) + 60, int((b[3] - b[1]) * k) + 60
    rgb, a = draw(parts, (W, H), k); im = np.dstack([np.rint(rgb), np.rint(a * 255)]).clip(0, 255).astype(np.uint8)
    Image.fromarray(np.rot90(im)).save(f'{home}/out/design.png')
    L = b[2] - b[0]; print(f'{L:.0f} long, {b[3] - b[1]:.0f} high')
    from kit import check
    kind = re.search(r"kind='(\w+)'", open(f'{home}/weapon.py', encoding='utf-8').read()); lo, hi = check.LENGTH.get(kind[1] if kind else '', (0, 999))
    if not lo * .9 <= L <= hi * 1.1: print(f'A {kind[1]} is built {lo} to {hi} units long: make it {(lo + hi) / 2 / L:.2f} times as large, all of it')
    return {'took': which}
