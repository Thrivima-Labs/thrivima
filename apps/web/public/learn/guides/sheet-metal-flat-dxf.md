A laser or punch cuts the flat blank; a press brake bends it. The flat pattern is what you send for the first, and the folded model and drawing tell the shop how to do the second.

**Open it.** [Flat pattern](cmd:sheet.flatPattern), in the Sheet metal menu or on a sheet part's right-click menu, shows the blank with its bend lines, the flat size, the rules and the bend table. Bend checks are listed under it: send nothing with a warning still showing. **Rules** opens the part's sheet-metal rules.

**What the DXF holds.** **DXF** in the panel, or Export, writes the flat as an AutoCAD R12 DXF in millimetres, 1 to 1, on these layers:

| Layer | Holds | The shop |
|---|---|---|
| OUTLINE | the outer boundary | cuts it |
| INNER | holes and cut-outs | cuts them |
| BEND_UP | dashed centre lines of bends towards you | bends, or etches as a guide |
| BEND_DOWN | bends away from you | the same, other way |
| BEND_EXTENT | where each bend starts and ends | uses for checking |
| ANNOTATION | labels such as B1 UP 90° R1.5 | reads |

**SVG** writes the same drawing for a page; **JSON** has the exact outline and bend table for scripts. The Assistant gets the same with `flat_pattern` (format json, dxf or svg).

**Kerf.** The beam removes a strip 0.1 to 1.0 mm wide, depending on the machine and thickness. Don't offset your outline for it: draw the part's true size and the shop's software compensates.

**Small features.** Laser cutting has limits too:

- Holes at least the thickness across (lasers manage about half the thickness, but punches and tolerances don't).
- Notches and slots at least max(T, 1 mm) wide; tabs at least max(2T, 3.2 mm).
- Webs and bridges no thinner than half the thickness, or they warp and burn away.
- Text: cut letters lose their centres (O, A, D, R), so use a stencil font with bridges, or etch the text instead.

**What else the shop needs.** A DXF has no material, no tolerances and no idea which side is up. Send with it:

- Material, temper and thickness in millimetres (not only a gauge), quantity and finish.
- A STEP of the folded part, so they can check bend order and tooling.
- A drawing for toleranced dimensions, the grain direction if it matters, and hardware (PEM nuts, studs) with their sides.
- Which bends go which way, if the layers BEND_UP and BEND_DOWN might be read from the wrong side.

Try it in [Flat pattern and DXF](lesson:sm-flat-dxf).
