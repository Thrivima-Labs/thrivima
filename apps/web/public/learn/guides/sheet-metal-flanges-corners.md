Most sheet-metal parts are a base with walls bent up from its edges. In Thrivima each wall is an [Edge flange](tool:flange): pick one or more straight edges of the sheet and set its options.

**Length and angle.** **Length** is measured on the outside, from the virtual sharp: the corner the two outside faces would make with no radius. That is the size a drawing shows and an inspector measures. **Angle** is how far it is bent: 90° for a wall, more for an open hood or a drip edge. Use the same angle direction everywhere you can (see [cost drivers](guide:sheet-metal-cost)).

**Minimum flange length.** A press brake bends the sheet over a V-shaped die. The flange must span the die opening, or it falls in and the bend can't be made. Ask for at least 4 times the thickness, or the shop's own table if it is longer (Protolabs and SendCutSend publish one per material and thickness). Thrivima checks against **Minimum flange** on the base, `auto` by default, which is 2.5 t + r: set it to your shop's number if theirs is longer.

**Position: where the wall goes.**

| Position | Wall sits | Use when |
|---|---|---|
| Material inside | inside the edge: outer size = sketch | you drew the part's outside size (enclosures) |
| Material outside | outside the edge: part grows by t | the base is a fixed inside size |
| Bend outside | bend starts at the edge: grows by t + r | the flat face must keep its full size up to the edge |

**Flip** bends the other way.

**Partial flanges.** Set **Extent** to Offsets and give a **Start offset** and **End offset** to stop the flange short of the edge's ends. Where the bend ends inside the sheet, Thrivima cuts a bend relief so it doesn't tear (see [reliefs](guide:sheet-metal-reliefs)).

**Corners.** Pick several edges in one flange and their walls meet at corners. **Corners** says how:

- **Open:** the walls stop at the bends and leave a gap at the corner. Cheapest; nothing to weld; fine for brackets and covers.
- **Closed:** one wall runs past the other and covers the gap, with a small **Corner gap** (0.2 mm by default) so they don't rub and so a welder has something to fill. Keeps dust and fingers out of enclosures.
- **Mitred:** both walls are cut at 45° and meet on the diagonal. Neat, and the usual choice when the corner is welded and ground.

Where the two bends meet, the base's corner must be relieved: **Corner relief** on the flange follows the sheet rules unless you pick Square, Round, Tear or None for that flange.

**One flange or several.** Edges in one flange share length, angle and corners, and their corners are worked out together. Separate flanges are separate bends to the shop as well: use them when walls really differ.

**Common mistakes.**

- Flanges on edges that face each other closer than the flange length: they collide when folded, and Thrivima warns that the flange collides with the part.
- A hole or slot near the bend (keep it 4 t, or 2.5 t + r, away; see the [checklist](guide:sheet-metal-design-rules)).
- A very long flange on very thin stock: it buckles. Add a hem or a return flange to stiffen it.

Practise with [Edge flanges](lesson:sm-flange) and [Corners and corner relief](lesson:sm-corners).
