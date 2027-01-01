# Shape, on the grid of the game

First bb_project with the target that desk_task names, then bb_reference, bb_brief, then build part by part, the large forms
first. Say each part with desk_progress. "How to model" in your instructions has the order of work; here is what counts most.
- Few cubes that carry the outline, then as much form as the picture has. Whole pixels where the target wants them.
- A smooth curve is a few long cubes, each turned a little more than the one before and overlapping it. Never a staircase of
  small ones. Plain Java turns a cube around one axis, by 22.5 or 45 degrees: angular curves are right there.
- Nothing is a flat plate that should be a body. Nothing floats, no crumbs, nothing flickers in the same plane.
- desk_script calculates: between(name, bone, a, b, width, depth), and where cubes turn freely claw(..), ring(..), cover(..).
Left and right are the model's own: what stands left in the picture is its right side, +x.
Bones: one for every main part, with plain names, because the user points at them later.
desk_look after every part, bb_match before desk_submit shape. Repair the largest difference first.
