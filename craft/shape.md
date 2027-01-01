# Shape

First bb_project with the target that desk_task names, then bb_reference (it cuts the thing out and turns it
upright), then build part by part, the large forms first. Say each part with desk_progress. Calculate, do not
guess: desk_script brings helpers for what every model needs and hands their cubes straight to bb_build (always with
exact: true, they are smooth because they are not rounded). Put the outlines into the library, you need them for painting.
- **Blades** and whatever is flat and sharp: skins that lean, cut to the pixel, not piles of plates. Draw the lines of the
  blade from the hilt to the tip: edge, ridge, back. sheet('edge', bone, edge, ridge, 0.12, [1.7, 1.5, 0.1]) is the ground
  bevel, front and back; sheet('flat', bone, ridge, back, [1.7, 1.5, 0.1], [1, 0.9, 0.1]) the rest; holes: [bite, ..] for
  broken places; then rim('spine', bone, back, 0.5, [2, 1.8, 0.2]) closes the back and a rim 0.4 wide the edge.
- **Round things along a line**: limb(name, bone, [[x, y, z], ..], [radius, .., 0]) for what grows and tapers (horn, root,
  tentacle, tail, neck, a bent shaft), smooth, without joints; parts counts between two points: 1 or 2. One limb on
  several bones: make it once, then set bone by the number in each cube's name. tube(..) for grips and bars: a wrapped grip is 8 to 10 short tubes on ONE
  straight line, each tilted by the same 10 degrees and overlapping, thick and thin by turns by 0.2, not a pile of slabs. Very small claws: claw(name, bone, [[x, y, z, width], ..]).
- **Heads, skulls, figures, hats**: one mesh, never a pile of bars. Name its points once, then its faces:
  mesh(name, bone, { brow: [2, 9, -4], cheek: [4, 5, -3], .. }, [['brow', 'cheek', ..], ..], { mirror: true, centre }). 25 to
  60 faces give a real forehead, temples, cheekbones and a round back. A dark box inside shows through eyes and mouth;
  teeth are boxes of their own. Plain bodies: box(name, bone, centre, [w, h, d], { x, y }) and slab(name, bone, [4 corners],
  thick, { centre }). What is
  turned or faceted (ball, bell, crystal, spike, tooth, stone): solid(name, bone, a, b, [[along, radius], ..], { sides, rough }).
  facet(name, bone, corners, { centre }) is a thin skin with an edge cut to the pixel, for wings, fins, folds of cloth.
  Every tooth, rivet, link and finger is a cube of its own, each a little different in length and lean.
- Rings and bars: ring(..), between(name, bone, a, b, width, depth). Outlines that are thick all over: cover(..).
  plate(name, bone, outline, { z, holes }) for a coin, a feather, a rune, a torn cloth.
What makes a shape good:
- A smooth curve is a few long pieces, each turned a little more than the one before. Never a staircase of small unturned
  cubes, never a row of finger joints. What bb_trace gives is a stair: not for these models.
- Everything is deep as well as wide. Guards, rings and heads wrap around, they are no pictures glued on a plate. From the
  side it must be as worth looking at as from the front, and the back is finished too.
- The back is a back: the back of a head, of a hat, of a shield, neither a plain box nor the front once more.
- Thick against thin, large against small. Parts stand in each other, nothing floats (but splinters that are meant to).
A tool that asks for whole pixels, thicker cubes, fewer cubes or less depth there is wrong for these models.
Left and right are the model's own: what stands left in the picture is its right side, +x.
With replace: true every bone you name in bones is emptied first, a parent too: name only those whose cubes you send.
solid, limb and mesh cost a cube for each face: small things 3 or 4 sides, large ones 6 to 8.
With the target plain Java cubes turn by 22.5 and 45 degrees around one axis only: no sheet, plate, facet or tube then.
Bones: one for every main part, with plain names, because the user points at them later.
After every part desk_look from the front, the side and at an angle, and near with parts. bb_match lays picture and model side
by side: now and then, and once after the last change, before desk_submit shape. Repair the largest difference first.
Send the parts and their bones with it.
