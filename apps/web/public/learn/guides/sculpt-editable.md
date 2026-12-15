A sculpted shape is only useful in a product if it survives the next change: a longer body, a thicker wall, a new fixing. Deform is a feature in the tree like any other, so with a little care a sculpt stays as editable as a fillet.

**What a Deform stores.** Not a mesh and not a copy of the surface: it stores the faces it works on, the grid size, and the point moves as grid indices and millimetres (or, for a body cage, the lattice size and the moves of lattice points). Each rebuild lays the cage on the face as it is now and applies the same moves. So:

- Make the base longer and the cage stretches with the face; the swell stays in the same place relative to it.
- Make the base taller and a body cage's lattice grows with the part's bounding box.
- Faces keep their names through a Deform, so a shell, a hole or a fillet after it still finds its faces.

**Deform last, on a clean base.**

1. **Drive the base with variables.** Put the overall length, width, height and wall in [variables](guide:variables) and use them in the sketch and the extrude. Change the variable, not the sketch.
2. **Make the face you sculpt four-sided.** Round the edges round it with Fillet after the extrude, rather than drawing round corners in the sketch: a sketch with rounded corners makes an eight-sided top face, which cannot take a cage.
3. **Fillets that border the sculpted face go before the Deform.** Then the face's borders are tangent and you can ask for G2.
4. **Deform near the end.** Features that must follow the sculpted shape (a shell that keeps an even wall, a thumb dish on a side) go after it; features that must stay exactly where they are (mounting holes, a battery pocket) can go before it, and if they sit on a face the Deform changes, check them afterwards.
5. **One Deform per idea.** A crown, a thumb dish and a waist in three Deform features are easier to change, suppress and compare than one cage carrying all three.

**Symmetry.** Most hand-held products are mirror-symmetric. Model the base centred on a plane (a rectangle centred on the origin is symmetric about **Right**, X = 0, and **Front**, Y = 0) and set the Deform's **Symmetry plane** to it. Each move is copied onto the cage point opposite, so you sculpt one half and get both. It works for face cages and body cages.

Symmetry needs the points to pair up across the plane:

- Centre the base on the plane. A part offset from the plane makes a cage whose mirror points land between grid points: those moves are not mirrored, and the rebuild warns you.
- On a face cage, the points pair along u or v. With an odd number of points (5, 7, 9) the middle row lies on the plane and moves there are their own mirror; with an even number every point has a partner.
- Move only one half. A move on each side as well as the mirror adds the two together.

The Deform panel's **Mirror** button does something related but different: it copies one half of the current cage onto the other once, so later moves are not mirrored.

**Changing the sculpt.** Edit the Deform and drag or type new offsets; every change is one undo step. To try a variant, duplicate the document or work on a branch rather than stacking Deforms. To see the plain base again, suppress the Deform: the part returns to its parametric shape at once.

**What breaks a sculpt.**

- **The face it uses is gone.** If a change to the base removes or splits the picked face (a new fillet that cuts across it, a sketch with rounded corners), the Deform reports that the face no longer exists or cannot take a cage. Reselect the face.
- **The grid no longer fits.** Changing the grid size from the panel keeps the shape; changing the numbers by hand moves the indices.
- **Moves too large for the new size.** A 10 mm swell on a 120 mm slab is gentle; on a 40 mm slab it is a spike. Check the moves when you change the base a lot, and scale them by hand if needed.

Practise this in [Symmetric sculpting across a plane](lesson:sculpt-symmetry).
