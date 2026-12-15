[Deform](tool:deform) gives you a handful of points to move instead of a whole surface to model. Knowing what happens between those points is what makes the result predictable.

**The face cage.** When you pick a face, Thrivima lays a grid of **u × v** points on it (2 to 12 each way; 4 × 4 by default). u and v are the face's own directions: on the top of a slab they run along its sides, on a cylinder wall u goes round and v along the axis. The outer ring of points sits on the face's border; the inner points are the ones you move.

- **Move along the normal (dn).** Each point moves square to the face at that point: +5 mm pushes out, −3 mm pulls in. This is what dragging a dot or typing in the Deform panel's table does.
- **Move in x, y, z.** A point can also move by a world vector. Use it when the face's normal is not the direction you want, for example to flatten one side of a round grip in a single direction.
- **Unmoved points stay.** Thrivima builds a smooth displacement through every cage point, moved or not, and rebuilds the face through it. A single point on a fine grid therefore makes a small, steep bump; four neighbouring points make a broad swell.

**Grid size.** Choose the coarsest grid that can hold the shape. A 4 × 4 cage has four inner points: enough for one swell. A 6 × 6 or 8 × 8 cage can hold a crown and a dent side by side. More points mean more control and more places for a lump to hide. The Grid steppers in the panel keep the shape when you change the size: the old moves are carried over to the new points.

**Falloff.** With **Falloff** above zero, each move also drags the cage points around it, fading with distance: at the moved point the follow is 100 %, at the falloff radius it is 0. Two profiles are offered:

- **Cosine**: ½(1 + cos πr), where r is the distance divided by the radius.
- **Cubic**: 1 − 3r² + 2r³ (smoothstep).

Both start and end flat and both give 50 % half way; cubic holds a little less near the centre. The difference is small: the radius matters far more than the profile. Falloff only reaches cage points, so a radius smaller than the grid spacing changes nothing, and points on a locked border never follow. Use falloff to sculpt broad shapes with a single move; keep it at 0 for precise, local edits.

**The border and continuity.** With **Lock border** on (the default) the border ring stays, so the face stays joined to its neighbours and only its inside changes. **Border continuity** says how the new surface leaves that border:

| Setting | What is kept at the border | In zebra stripes |
|---|---|---|
| G0 · position | The border stays in place; the angle may change | Stripes jump or break at the border: a visible crease |
| G1 · tangent | Also the angle the face leaves the border at | Stripes meet but turn sharply: no crease, a dull line in the highlight |
| G2 · curvature | Also the curvature across the border | Stripes flow on smoothly |

G2 only exists across a tangent joint. If the border is a sharp edge (the top of a plain box meets its sides at 90°), G2 is built as G1 and the rebuild says so. Round those edges first, then deform the face between the rounds: every border is then tangent and G2 is possible. The Deform panel shows the worst measured border gap after each rebuild.

**Unlocking the border.** With **Lock border** off, a move on a border point is allowed: the part is warped round the moved point within the falloff radius (at least one grid step), so the neighbouring faces stretch with it. Use it to lift a whole edge of a form; keep it on for everything else.

**The body cage (lattice).** In **Body cage** mode a lattice of **nx × ny × nz** points (2 to 6 per axis) surrounds the part's bounding box. Point (i, j, k) counts from the box's low corner in x, y and z. Move points and the space inside the box bends with them, and every face of the part with it. This is free-form deformation (FFD), as Sederberg and Parry described it in 1986: each lattice point pulls the space round it with a smooth (Bernstein) weight, so the result is always smooth and the whole part takes part.

- **Two points along an axis** bend linearly: move the top two corners at one end and that end tilts or thickens.
- **Three points** let the middle bow: move the middle points up and a bar arches.
- **More points** give local control: a hump at the back of a mouse while its front stays put.
- The lattice follows the bounding box, so it grows with the part when you change the base.

Lattice moves that cross each other fold the part over itself; the rebuild then fails with a message to move the points less.

**Symmetry.** A **Symmetry plane** copies every move onto the point opposite. It needs the cage or lattice to be symmetric about the plane: centre the base on the plane, and the points pair up. A move whose mirror lands on no point is not mirrored, with a warning. See [Symmetry and keeping sculpts editable](guide:sculpt-editable).

**Exact surfaces and the refit tolerance.** After moving the points, Thrivima refits each changed face as a smooth exact surface (NURBS), holding the border rows to the continuity asked for. **Refit tolerance** (0.05 mm by default) is how far the rebuilt surface may stray from the exact deformation. The rebuild reports **max deviation**, the faces it changed and each border's gap in degrees. A green verdict means within tolerance and border gaps under 0.5°; amber means a warning (a G2 that came back G1, a move ignored on a locked border); red means a bad refit or a border gap above 2°. Add grid points or move less to bring it back.

**In the viewport.** Drag a dot to move it; Shift keeps the move square to the face, Alt keeps it in the face's plane, Esc cancels a drag, and every drag is one undo step. The panel's table takes typed offsets in mm or in % of the face, and its quick actions **Smooth**, **Flatten**, **Mirror** and **Reset** tidy a cage. Tab moves between handles and the arrow keys nudge 0.1 mm (1 mm with Shift).
