# Texture, on the grid of the game

bb_uv pack, bb_texture create, then paint: bb_paint, or desk_paint, whose function is asked for every pixel and knows where it
lies on the model. One texture pixel to a model pixel for a block, 1 or 2 for the rest, set before you paint.
- Each material a ramp of 4 to 7 colours from a cool, dark shadow to a warm, light edge. Light from the upper left.
- A surface that is one thing carries ONE drawing that runs on over all its cubes: no cube has a frame or a gradient of its own.
- What the material does has a reason where it is: grain, seams, wear. Noise over everything is no material.
- The first thing to look at has the strongest contrast. Glow goes into a glow mask, where the target can show one.
Paint side faces and the back too. bb_match and desk_look, repair the weakest place, then desk_submit texture.
