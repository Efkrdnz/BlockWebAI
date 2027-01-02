# 2. Model and paint

Axes: **u** along the weapon (tip to the right), **v** up in the picture, **w** towards the viewer. The cutting edge looks **down** (-v). 5 texels per unit. `q.u, q.v, q.w` are the same numbers in every piece, so paint made from them runs on across all pieces. Never paint per piece from `q.x`, except a border or a leaf.

Order: big body, blade or head, guard, grip and pommel, then `look NAME --clay`. It must already look good without paint: clear cut faces, thick and thin. Then paint, then small things.

## Pieces (name first; paint, rim, crease = a material, a ramp name or your own function)
| | |
|---|---|
| `blade(name, edge, back, bevel, flat, ridge=.42, thick=2.2, rim='S', spine=None, double=False)` | real cut blade. edge, back: points from root to the SAME tip point, smoothed. bevel, flat: paint below and above the ridge. Broken teeth: `nicks=poly(..)\|poly(..)` |
| `carve(name, outline, levels, paint, rim='G', crease='G')` | thick body with facets: skulls, axe heads, guards. Outline without holes (holes: `plate`, or build round them). levels `[(0,.5),(1.5,2.2),('s.5',3)]` = (inwards, half depth); `'s.5'` = the outline shrunk to half its size |
| `plate(name, shape, thick, paint, rim='G', rw=.5)` | flat piece with a solid clean border |
| `loft(name, points3d, r, paint, sides=6, rings=8, ridge=None)` | horns, roots, tentacles, curved hafts. r = RADIUS (a `stroke` has its full width): number, list or `lambda s:` |
| `turned(name, [(u,r),...], paint, sides=8, flat=1)` | grips, pommels, collars on the axis |
| `ring(name, (u,v), r, width, depth, paint, rim='G', a0=0, a1=360)` | ring or arc, one drawing, no brick look |
| `rail(name, points, width, depth, paint, taper=lambda t:1-t)` | raised line along a curve: mouldings, vines, inlays |
| `bar(name, p, q, width, depth, paint)`, `box(name, c, size, paint)`, `facet(name, pts3d, paint)`, `ball(name, c, r, paint)` | single pieces |
| `sheet(name, shape, paint, at=, normal=, along=)` | thin drawn sheet: leaves, feathers, membranes. Own place when `at` etc. are left out |
| `ribbon(name, pts, width, paint, parts=6, end='fork')`, `links(name, [a,b], size, paint)` | hanging band, chain. Gives the list of bones: `C = links(...)`, hang the charm with `parent=C[-1]` |

Shapes: `poly(pts)`, `disc(c,r)`, `rect(u0,v0,u1,v1)`, `stroke(line, width)` (width may be `lambda t:`), joined `|`, cut `-`, common `&`, `.grow(d)`. Lines: `curve(pts)` smooth, `arc(u,v,r,a0,a1)`, `join(a,b)` (not `+`), `mirror(half)`, `crack(a,b,seed)`.
Moving parts: `with on('jaw', pivot=(u,v,w)): ...`; `with on('tongue', parent='jaw', pivot=...)` hangs a bone on another (pieces themselves take no `parent`). Turn what you build: `with turned_by((1,0,0), 30, pivot=(u,v,w)): ...`; its paint keeps the u, v, w it was drawn in.

## Paint
`ramp('S', dark, ..., light)` 6 to 8 colours, hue shifting: shadows colder or redder, lights warmer. Large jumps between steps, last step nearly white and rare. `ramp('F', ..., glow=True)` shines in the dark.

Materials: `steel(r, base)`, `metal(r)`, `leather(r, wire='G')`, `crosswrap(r, under)`, `wood`, `bone_`, `stone`, `crystal`, `cloth`, `braid`, `scales(r,size)`, `flesh(r, belly)`, `gem`, `glowing(r, pulse=.5)`, `leaf`, `feather`. `base` = middle level; give neighbours different ones (bevel 4.8, flat 2.8).

**The materials are only a ground. The weapon gets good when you draw on it.** Write a function for the main body, in u and v:
```python
VEIN = [curve([(30,2),(52,-3),(78,1),(104,3)]), curve([(52,-3),(64,-8),(72,-9)])]
def body(base):
    st = steel('S', base)
    def f(q):
        o = st(q)
        r = q.u + 12*noise(q.u/8, q.v/2.5)                                                          # ragged on purpose: a border straight across looks cut with scissors
        o = put(o, r < 44, ink('D', 2 + q.light + noise(q.u/6, q.v/3)))                             # burnt root
        o = tint(o, '#ff7a20', np.clip(1-(r-34)/26, 0, 1)*.5)                                     # its glow falls on the steel
        o = engrave(o, q, [[(60,3.5),(98,3)]], 'G', cut='S')                                        # one thin gold line
        return vein(o, q, VEIN, 'F')                                                                # light that runs; needs live=True
    return f
blade('blade', edge, back, body(4.8), body(2.8), rim='S', live=True)
```
Give every falloff some `noise` as here, or its border is a hard ring. Words for it: `ink(ramp, level)`, `put(o, mask, over)`, `hole(o, mask)`, `tint(o, '#hex', 0..1)`, `noise(x,y,seed)` -1..1, `near(q, line)` -> distance, way, side; `engrave`, `vein`, `rust(o,q,r,amount)`, `stars(o,q,r)`, `stamp(o,q,at,rows,key)` (small pixel picture), `both(a,b,where)` (two whole paints, not inside one). In q: `u v w light s a e rim t lx ly x y`. On blades `q.e` 0 edge .. 1 back, `q.s` 0 root .. 1 tip; on `loft`, `turned` `q.s` way 0..1, `q.a` round it 0..1 (0 = up). `near` measures in u and v only.

What to draw, in this order: 1. a large change along the body (root dark and worn, tip bright); 2. one drawn thing that tells the idea; 3. light from the glowing part on what is near it; 4. few traces of use where use happens: nicks at the edge, worn gold on corners, dirt in the joints.
Leave quiet areas: about half of the blade has nothing but ground. Detail everywhere is noise.

Do not: outlines round every piece; the same mark in even steps; polka dots; soft blur; single stray texels; cracks as a net of cells; a drawn light in the middle of each piece.

## Looking
`look NAME` after the model, after the paint, at the end. `look NAME --zoom 20 50` for the guard region. Then `check NAME` and mend what it says. Ask at each look: is the idea clear? which part looks like a plain box? where do two parts melt into one? is one side empty? Change the worst thing, not ten small ones. 250 to 600 cubes is normal, 1100 the most, for a large round head. After a small change one view is enough: `--views front`.
