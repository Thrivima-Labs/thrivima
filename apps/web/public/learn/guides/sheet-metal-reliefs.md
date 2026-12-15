When metal bends, the bend region stretches on the outside and squeezes on the inside. If a bend ends in the middle of the sheet, the metal beside it is not bending: the boundary between the two has to tear, or it bulges out of shape. A **relief** is a small cut that gives that boundary somewhere to go.

**Bend relief.** Where a flange is shorter than its edge (an offset flange, or a tab), Thrivima cuts a slot at each end of the bend, set by **Bend relief** on the [Sheet metal base](tool:sheet_metal): Rectangular, Obround (round ends), Tear (a cut with no width) or None.

- Width: at least the thickness, and never less than 0.76 mm.
- Depth: past the bend: at least T + R + 0.4 mm, and at least 1.5 T.
- Round ends (Obround) spread the stress at the bottom of the slot; square ends are where cracks start in hard materials.

**Relief / thickness** sizes the relief as a multiple of the thickness. Raise it for hard or springy material.

**Corner relief.** Where two flanges meet at a corner, the base's corner is caught between two bends and can't follow either. **Corner relief** on the base (or on a flange) cuts it away:

- **Square:** a square notch at the corner. The simplest to program and cut.
- **Round:** a hole centred on the corner. Looks clean and resists cracking; **Corner relief size** is its radius (0 means one thickness).
- **Tear:** a cut with no gap. For thin, soft sheet where a visible hole is not wanted.
- **None:** only when the corner is open far enough that nothing is trapped. Thrivima warns that the corner tears when folded.

**Reading the checks.** [Flat pattern](cmd:sheet.flatPattern) lists bend checks under the drawing. "Bend B2 ends inside material: the sheet tears there when it is bent" means a bend with no relief at one end. "The corner where the flanges meet has no corner relief" means a trapped corner. Each warning says what to change. The Assistant reads the same list from `sheet_metal_info`.

**When a relief isn't the answer.** Sometimes the relief would show on a cosmetic face. Then move the bend's end to an edge (make the flange full length), or end it at a cut-out that already exists.

See it fail and fix it in [Corners and corner relief](lesson:sm-corners).
