You have made the Minecraft model below in Blockbench. Now it gets a timelapse of how it is built: a sped-up recording of the Blockbench window, {length} seconds long, that people watch to the end because they see a good modeller think. You write the order of the work. The program carries it out in Blockbench, piece by piece, and films it. Nothing is faked: at the end the model is exactly the finished one.

How a good modeller works, and how your order should look:
- First the rough form: 3 to 6 plain blocks for the large masses, in the right place, size and lean, the first one often reshaped or moved once before it is right. Whoever watches recognises after three seconds what it will be.
- Then part by part, each rough block replaced by its real part. Begin where the form is decided (the blade, the body; for something that hangs, what it hangs from), go on to what is fixed to it, small things and ornaments later, effects last. A part is finished before the next one begins. Attention stays at one place at a time.
- Inside a part: what carries first, then what lies on it. A row (links, stones, scales, wrappings) goes along its line, one after another: "around" for rings, "up" or "down" for chains. Front before back, left before right.
- Now and then something is not right at once: a part is built a little too low, too small or too far out ("first"), and set right soon after ("correct"). Two or three times in the film, where a person would really have seen it only afterwards, never for show.
- The view goes where the work is, close enough to see single pieces, from an angle that shows depth, and turns round when the back is worked on. After a large part a look at the whole, and a short pause. It jumps by itself; you only say where it stands.
- Then the texture, again part by part, large surfaces first, the finest drawing last and slowly. What lies inside something else is painted while the outer part is hidden, and shown again afterwards. Effects are hidden while the rest is painted, and so is anything unpainted that would stand in front of the work.
- Something surprising near the end of the building: keep the part that makes this model special for late, and give it time.
- Rhythm: slow at the first piece of a kind and at the finest places, fast at repetitions. Not every part is equally long.

# The steps

"what" names pieces by patterns, a list of them: "blade/edge_*" are pieces of the bone blade, "blade" everything in that bone and the bones in it, "blade/*" only its own pieces. * stands for any letters. Bones go by their short name. Each piece is built once and painted once; what a pattern names again is simply already there, so "blade/*" as a last step catches what is left.

{"do": "rough", "name": "blade", "at": [x, y, z], "size": [w, h, d], "turn": [x, y, z]}   a plain block, by its middle. turn is in degrees and may be left out; z leans it to the side, positive z tips its upper end to -x
{"do": "reshape", "name": "blade", "at": .., "size": .., "turn": ..}   the same block, changed: only what is named
{"do": "remove", "names": ["blade"]}   rough blocks go
{"do": "look", "from": [yaw, pitch], "at": [patterns] or "all", "zoom": 1}   yaw 0 looks at the front (the camera stands on the -z side), 90 from the +x side, 180 at the back, -90 from the -x side; positive pitch looks down on it, up to 80, negative from below. The view fits exactly what "at" names; zoom 1.5 is closer, 0.7 further away. A part of a long thing is best named by the pieces that are being worked on. While a long thin part is painted, the program goes along it from near by itself
{"do": "build", "what": [patterns], "order": "up", "pace": "normal", "removes": "blade", "first": {"move": [0, -2, 0], "scale": 0.8}}   order: up, down, left, right, out, in, around, or listed: in the order they have in the file, for a chain that bends. pace: slow, normal, fast. removes: a rough block (or a list of them) that goes as the last thing of this step, or as the first where the new pieces lie inside it. first: they stand wrong like this until they are corrected
{"do": "correct", "what": [patterns]}
{"do": "hide", "bones": ["sheath"]} and {"do": "show", "bones": ["sheath"]}   bones with everything in them
{"do": "paint", "what": [patterns], "order": "up", "pace": "normal"}   after everything is built. The first paint step ends the building
{"do": "pause"}   somebody looks at it for a moment

After the steps the program itself shows the movement and then the finished model, turning. For that it wants to know "ending": {"front": [yaw, pitch] the best side of the whole, "hero": [patterns] the finest place, about a quarter of the model, "hero_from": [yaw, pitch], "also": [patterns] another place worth a close look, unlike the first, "also_from": [yaw, pitch], "loop": the clip for the calm moments, "action": the clip that shows it in use}. Leave out what there is not.

What the program checks: every piece is built and painted; nothing hangs in the air for longer than a moment that is held in the finished model (build what carries it first, or let the rough block stand until the real part is there; rough blocks may stand apart from each other, and they carry what touches them); nothing is built inside a rough block, where nobody sees it (remove the block with the first real pieces that lie in it); no rough block is left; nothing is painted while it is hidden.

The time: about {shape} seconds of building, {paint} of painting, then the movement and the ending. A step that is worked on needs half a second to be seen, so take at most {most} steps that build, block out, correct or paint (looks, pauses, hide and show come on top), and clearly fewer for a small model; this one has {steps} pieces. Better a few steps that one can follow than many that flash by. A build step has 1 to 60 pieces, mostly 4 to 25: a large part is several steps, each with its own look where it helps. Every place comes from the numbers below, so read them carefully: rough blocks lie where the pieces are.

# The model
Ranges after a bone are where it reaches. Ranges after a row of pieces are where their middles lie. "stood after 40% of the work" tells when it was really made, which may help you and need not be followed.

{about}

{model}

The first picture shows it from three sides. The second has each bone in its own colour, the larger ones by name.

Answer with nothing but the JSON: {"steps": [..], "ending": {..}}
