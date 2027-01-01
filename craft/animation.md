# Movement, and how it sits in the hand

Small and smooth, what fits the thing: fire flickers, chains swing, a jaw opens a little, splinters float, light runs along
a crack. Nothing moves without a reason, but a person sees something within a few seconds. One clip "misc.idle" that
loops, 60 to 120 ticks, with bb_animate; what floats in several pieces gets a few bones, not one each.
Light that runs or flickers: bb_texture { action: "animate", texture, frames: 4 to 6 }, then desk_paint with phase. Each
frame is a whole texture, so few. Lightning, flames and smoke: bb_effect, one plane, calm, at the edges, never in front of the
body. Check with desk_look { moving: true }.
For something that is held: bb_display with fit handheld, the grip, and size about 40 divided by the length in model pixels (a
great sword 50), so that what was built large sits in the hand as a weapon does. Look at it in first and third person, in the
slot and on the ground. In first person the working end is seen, not the back of the hilt: turn it with yaw, or set the
slot. Then desk_submit animation.
