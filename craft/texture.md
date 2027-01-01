# Texture

When the shape stands the desk lays out one fine texture for all of it, 3 to 5 texture pixels to a model
pixel: no bb_uv, no bb_texture create. A shape that changes later gets its place by itself. Paint with desk_paint: your
function is asked for every pixel and knows where it lies on the model, so light, grain, cracks and edges run on over all
borders. One call for each material or part, with parts and close, and look after each. Colours first, as one table in
the library:
- each material a ramp of 6 to 8 colours from a cool, dark shadow to a warm, light edge: the hue moves with the light
  (bone: #2b1f1c #54413a #86705a #b39a78 #d3c19b #e8dcbc), and neighbours in the ramp can be told apart. Materials that
  touch differ in colour and in brightness. Nothing is plain grey, nothing is a ramp of one colour made darker. The game
  shows the front about a fifth darker than painted: bone and steel want light colours
- base: ramp(lit(p) and the height on the part). Dark in nooks and under overhangs, bright at edges: depthIn(outline)(p)
  of a BLADE below 0.5 is a lighter line, 0.5 to 1 a darker one, and its edge looks cut. Round metal, a pommel, a helmet:
  no light line along each facet, only light that turns with the form; soft things have no web of cracks
- then what the material does, along the form: strands of rope that run aslant, grain along the wood, folds in cloth, cast
  metal with a worn rim, patina in the nooks, rust in patches with a darker border, scales that grow smaller to the tip,
  suckers on a tentacle. It has a reason where it is. Blotches or noise over everything are no material
- then what tells the story: a seam sewn up again, a nick, a row of stitches, wear where a hand rubs. And light: vein(..)
  for cracks that glow, with dark along them and a shine on what is near
- the first thing to look at has the strongest contrast; the large quiet areas stay quiet, but no part is left plain: grip,
  shaft, pommel and the far end of the blade each get their material and one thing that happened to them
- along a limb, horn or rope: const way = path(points); way(p) gives s (how far along), turn (0 to 1 around it) and d, for
  spots, rings and suckers; let their size and distance change along it
A head, a skull, a figure made of several plates is ONE thing under one light: no edge line around each plate, its light
and its cracks run on over all of them.
Small things are painted one by one too: every tooth, coin and rivet has a light side and a dark side.
Then bb_match and desk_look from all sides and from near, repair the weakest place, and desk_submit texture.
