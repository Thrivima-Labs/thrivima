Go down this list before you send a part out. T is the thickness, R the inside bend radius. Shops publish their own tables: where theirs differ, theirs win.

**Bends**

- One inside radius for the whole part; about T for steel and 5052, 1 to 2 T for stainless, 3 to 6 T for 6061-T6 (better: use 5052-H32). 0.76 mm suits most parts.
- Flanges at least max(4 T, the shop's minimum). Set **Minimum flange** on the base to that number so Thrivima's checks use it.
- Bend relief where a bend ends inside the sheet: width at least max(T, 0.76 mm), depth at least max(T + R + 0.4 mm, 1.5 T).
- Corner relief where two flanges meet.
- Hems: inside at least T, return about 6 T, opening at least T / 4.
- Bend across the grain where you can, and note the grain on the drawing.

**Holes, slots and edges**

- Holes and slots at least 4 T from a bend, or 2.5 T + R at the very least; measure from the hole's edge to where the bend starts. Closer than that, they stretch into ovals.
- Hole diameter at least T (a laser can cut about 0.5 T, but such holes are not round enough for a fastener).
- Holes at least 2 T apart. No vendor publishes a firm number: confirm with yours.
- Holes at least max(2 T, 1.6 mm) from an edge.
- Countersinks: standard angles 82°, 90°, 100° or 120°, no deeper than 0.6 T. Thinner sheet takes a formed (dimpled) countersink instead.
- Self-clinching hardware (PEM nuts, studs, standoffs): hole size and edge distance from the PEM catalogue (Fictiv suggests at least 2.5 times the hole diameter from an edge), and the sheet must be at least the minimum thickness for that part.

**Tolerances: what is normal**

| What | Typical tolerance |
|---|---|
| Bend angle | ±1° |
| Hole to hole, same face | ±0.13 mm |
| Bend to edge or hole | ±0.25 mm |
| Across two bends | ±0.38 mm |
| Across three or more bends | ±0.76 mm (thin stock) |

Tolerances stack with every bend. Put features that must line up (hole patterns for a board, two halves of a hinge) on the same face, or dimension them from one bend, and use slotted or oversized holes where parts meet across bends.

**Laser cutting**

- Kerf 0.1 to 1.0 mm: draw the true size, don't compensate.
- Notches at least max(T, 1 mm), tabs at least max(2 T, 3.2 mm), bridges at least T / 2.
- Stencil text, or etch it.

**Checking in Thrivima.** [Flat pattern](cmd:sheet.flatPattern) checks the bends themselves: short flanges, missing reliefs, overlapping flats and collisions. [Check manufacturability](cmd:panel.dfm) adds the sheet-metal rules for holes near bends, hole size against thickness and the bend radius, with the source of each limit. Practise on [Fix a part that can't be bent](lesson:sm-fix-unbendable).
