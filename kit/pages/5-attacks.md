# 5. The hold and the cuts of the left click

They are made when the weapon is handed in: a hold that breathes and three cuts that flow into each other, in the player's own eyes and with the whole body from outside. One hand: flat, back upwards, down from above. Two hands: wide swing, up from the hip, over the shoulder. Dagger: two cuts and a thrust. And an inspect: across the view, a slow turn to the light, the other side, a spin round the fist (key N in the game, or after a while). Often that is enough. `attacks NAME` shows them, own eyes left, outside right, and says what is wrong; the numbers stand in `attacks.py`.

Change one number at a time:
- `plane=((a),(b))`: the plane of the cut, x right, y up, z towards you. The blade starts along the first and sweeps towards the second. `start` = where on it, `sweep` = how far, in degrees. The edge leads by itself as long as the hand goes along with the cut.
- `eye=(from, to, bow)`, `body=(...)`: where the fist is, in pixels, for both views; bow = how far its way bends out.
- `body_sweep=.85`: shorter from outside only, when a long weapon reaches the ground. `over=(x,y,z)`: how the hand bows on its way to the next cut.
- `TEMPO` for all, `tempo=` for one cut; larger is slower. Dagger .8, sword .95, great sword 1.15.
- `INSPECT = 6.6`: seconds of the inspect, 0 for none.
- `move` = what the body does: fore, back, down, lift, wheel, thrust.

Right when: the blade is in the picture through most of each cut, the edge is ahead, one cut ends near where the next begins, nothing goes into the ground. No slash pictures: the blade itself is what one sees.
