Most of a part is best drawn with numbers: a sketch, an extrude, holes at stated positions, fillets of a stated radius. Some shapes are not like that. A palm swell, the hump of a mouse, the soft waist of a bottle or the dish your thumb rests in are judged by eye and by hand, not by a dimension. Sculpting is the way to make those shapes without giving up the exact, editable model under them.

**What sculpting means in Thrivima.** [Deform](tool:deform) moves points of a control cage and the part's surfaces follow. There are two modes:

- **Face cage**: a grid of points (2 to 12 each way) laid on one face. Push a point out or pull it in along the face's normal, or move it in x, y, z; the face is rebuilt smoothly through the moved points and stays joined to its neighbours.
- **Body cage**: a lattice of points (2 to 6 per axis) round the part's bounding box. Moving lattice points bends, tapers, crowns or waists the whole part at once.

The result is still an exact boundary representation (B-rep): every face is a precise surface (a NURBS patch where it was bent), the solid stays closed, and the faces keep their names. Fillets, shells, holes and drawings after the Deform still find their faces, and STEP export carries the exact surfaces, not a mesh.

**Sculpting is not mesh sculpting.** Tools such as Blender or ZBrush push millions of triangles. That is ideal for characters and art, but a mesh has no exact faces to dimension, fillet or machine, and a CNC shop or a mould maker will ask for STEP. Thrivima's Deform moves a few control points and refits real surfaces. You get fewer, smoother shapes, which is what a product needs.

**When to use which.**

| Use parametric features when | Use Deform when |
|---|---|
| The shape has a stated size, angle or position (a bore, a mounting face, a slot) | The shape is judged by eye or by hand (a swell, a crown, a dish) |
| Another part fits against it | Nothing fits against it, or only at its edges |
| You will change it by a number later | You will change it by look later |
| It must be machined or measured exactly | It only has to be smooth and within a tolerance |

Most good products use both: a parametric base that carries every fit, and a Deform near the end of the tree for the parts a hand touches.

**A sound order of work.**

1. Model the base parametrically, driven by [variables](guide:sculpt-editable): overall size, wall, the faces other parts touch.
2. Round the edges around the face you will sculpt, so its borders are tangent. Only then can a border be kept curvature-continuous (G2).
3. Add Deform. Use a face cage for one face, a body cage for the whole form.
4. Shell, add holes and fixing bosses after it when they must follow the sculpted shape; before it when they must stay exactly where they are.
5. [Check the surfaces](guide:sculpt-quality) with zebra stripes and the rebuild report.

**What a cage can and cannot take.** A face cage needs a face whose outline is the four sides of its surface: a box side, the top of a slab, a cylinder wall (closed round), a loft or boundary surface. A face with a hole, or a trimmed outline such as the top of a rounded-rectangle extrude (eight edges), cannot carry a cage. Use a body cage instead, or build the shape so the face you want to sculpt is four-sided (round the edges after the extrude, not in the sketch). Deform needs the Thrivima server's geometry kernel.

**How far to push.** Moves of a fraction of the face's size give smooth results. Large moves on a coarse cage bunch up near the moved points; large lattice moves can fold a part over itself, and the rebuild says so. Make big changes in the base and keep Deform for the last tens of percent of the shape.

Start with [Push and pull a slab with a face cage](lesson:sculpt-face-cage).
