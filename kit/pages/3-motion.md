# 3. Idle, swing, effects

Write at the end of `weapon.py`. Turns in degrees; axis 'w' (the usual one) = in the picture, 'u' = roll.
```python
i = idle(6)                                   # the whole weapon breathes: 1 to 2 degrees, calm
i.sway('charm', 6)                            # a loose part, a little late
i.chain(ROPE, 5)                              # ROPE = ribbon(...) or links(...): each part later than the one before
i.event('jaw', 3.4, deg=-8)                   # ONE small thing that happens once per loop
i.pulse('heart', .06); i.spin('ring', 1, 'u'); i.twinkle('spark')
s = swing()                                   # right for its kind. Own: swing(seconds=.8, turn=64, back=20) = the sword
s.follow('charm'); s.follow(ROPE); s.flash('heart')
```
`flash` swells the part by a quarter: only for one that stands free.

Own keys: `i.turn('jaw', [(0,0),(2,5),(6,0)])`, `.move(b, [(t,(u,v,w))])`, `.scale(b, [(t,1.1)])`. First and last key equal in a loop.

Rules: the weapon stays calm, the small parts live. Loose parts always late and with different lengths of swing. Nothing turns like a machine unless it is one. Every hanging part needs `sway`/`chain` and `follow`. In the swing no extra slash picture.

## Effects (own bones, thin sheets)
- `fire(name, line, height, r)`: r = 6 colours dark red .. white, glow. The line runs towards the tip, flames rise to its left (up); `side=-1` down. Flames 7 to 12 high, roots hidden in the piece; light the metal beneath with `tint`.
- `bolt(name, a, b, r)`: lightning between two parts that carry it, with pauses.
- `mist(name, line, reach, r)`, `rays(name, at, r, n=5, length=14, direction=90)`, `star(name, at, size, r)`, `motes(name, places, r, kind='ember'|'shard'|'petal'|'leaf')`, `drip(name, at, r)`.

One effect is enough, two at most, and each has a cause on the weapon: a drip falls from a wound, a bolt jumps between two horns. The weapon must look finished with `look NAME --nofx`. Glow on a tenth of the surface; more only where the light IS the idea.

Check with `look NAME --tick 12` once if something moves a lot; the rest is seen when it is handed in.
