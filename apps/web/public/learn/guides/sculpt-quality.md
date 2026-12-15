A sculpted surface can look smooth in shaded view and still carry a crease, a ripple or a wall that is too thin. Shading hides small changes of curvature; manufacturing and the eye do not. Check these before you send the part anywhere.

**1. Read the rebuild report.** Every Deform reports what it achieved, in the Deform panel and on the feature:

- **Max deviation**: how far the refitted exact surface strays from the ideal deformation. It should be under the **Refit tolerance** (0.05 mm by default). If it is over, add cage points or move less.
- **Border gap**: the worst angle, in degrees, between the sculpted face and its neighbour at the border. Under 0.5° is green; above 2° is a visible crease.
- **Warnings**: a G2 border built as G1 because the neighbour is a sharp edge, a move ignored because it was on a locked border, a mirror that found no point. Each one says what to do.

**2. Zebra stripes.** Open **Analysis** on the right-hand rail and choose **Zebra stripes** (or run Zebra stripes from the command palette). The stripes are the reflection of a striped room, the way a car body is checked under a light tunnel. Rotate the part slowly, so the stripes cross the borders at an angle:

| What the stripes do at a border | Continuity | What it means |
|---|---|---|
| Jump sideways or break | G0 | A crease: the faces meet at an angle |
| Meet but turn sharply | G1 | Tangent, but the curvature jumps: a dull line in highlights |
| Flow on smoothly | G2 | Curvature continuous: the highlight runs through |

Inside a face, look for stripes that wobble, pinch together or spread apart suddenly. That is a lump or a flat spot: usually one point moved more than its neighbours on a fine cage. **Smooth** in the Deform panel evens the offsets out.

Not every border must be G2. Visible, touched, glossy surfaces (a mouse top, a bottle) want G2 where it matters; matt, textured or hidden surfaces are fine at G1. A fillet always meets its faces in G1.

**3. Edge continuity.** Select an edge and run **Edge continuity**: the Analysis panel says whether it is G0, G1 or G2, with the angle between the faces and the radius of curvature on each side. Use it to confirm what the stripes suggest.

**4. Curvature.** **Curvature** in the Analysis panel colours the part by curvature and reports each face's smallest radius. It matters for manufacturing:

- A **CNC** ball-end mill cannot reach into a concave radius smaller than its own radius; see [inside corners](guide:cnc-inside-corners).
- A **shell** or **thicken** inward cannot follow a convex radius smaller than the wall: the inside offset folds over itself and the feature fails. Keep the smallest convex radius above the wall thickness.
- A **mould** needs draft; a sculpted side that leans the wrong way is an undercut. Check it with **Draft** in the same panel.

**5. Wall thickness.** Deform moves the outside of a shelled or thickened part, not always the inside. A 3 mm dish pressed into a 2.5 mm wall goes straight through. Run **Thickness** in the Analysis panel (it reports the thinnest wall and where), and either deform before the shell, so the shell follows the sculpted outside, or keep the moves well inside the wall.

**6. For 3D printing.**

- Wall thickness: Formlabs recommends at least **1 mm** for FDM walls and 0.2 mm for SLA. For hand-held parts 2 mm or more feels solid.
- Overhangs: a sculpted underside that leans more than about 45° from vertical needs support on FDM. Print the part on its flattest face.
- The printer sees a mesh: export at a fine tolerance so the facets on a sculpted surface are below what you can see or feel.

**7. Compare with the base.** Suppress the Deform to see the parametric base, or keep a copy of the base as a second part and run **Deviation** to see how far the sculpt moved each region. Big deviations where another part fits mean the sculpt reaches somewhere it should not.

**8. Hold it.** No analysis replaces a print in the hand. Because a Deform keeps its cage, the next iteration is a few numbers away. See [ergonomic design basics](guide:sculpt-ergonomics).
