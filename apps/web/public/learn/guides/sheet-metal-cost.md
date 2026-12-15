A sheet-metal quote is material, cutting time, bending time, finishing and handling. Each design choice moves one of them.

**Material and nesting.** Parts are nested on standard sheets (in Europe often 1000 × 2000 mm or 1250 × 2500 mm). The flat pattern's bounding box decides how many fit, and the offcut is paid for too. Keep flats compact: a long thin arm sticking out of a part can halve the count per sheet. Choose stock thicknesses the shop keeps, and common alloys: mild steel, 5052 aluminium, 304 stainless.

**Cutting.** Laser time grows with the total cut length and the number of pierces. Many small holes and fine louvres cost more than a few large openings; text and logos are cheaper etched than cut.

**Bending.** Every bend is a setup and a hit on the brake, and an operator handling the part:

- Fewer bends. A part that needs eight bends might be two simpler parts riveted or welded together, or one with a hem instead of a return flange.
- Standard radii, one radius per part: no tool changes.
- Bends in one direction, so the part is never turned over.
- Flanges comfortably above the minimum, so standard tooling works.
- Jogs, small offsets and very short flanges need special tools.

**Finishing.** Powder coat is usually cheaper and tougher than wet paint. Bare 5052 or stainless may need no finish at all. Masking threads and earth points adds labour: say where it is needed, not everywhere.

**Hardware and joins.** Self-clinching nuts and studs are cheap compared with welding, and keep the part flat. Welding, grinding and finishing a corner costs more than a closed or open corner that needs none.

**Tolerances.** Ask for the normal ones (±0.13 mm hole to hole, ±0.25 mm bend to edge, ±1° on angles). Tighter needs slower processes and inspection: keep it to the features that really fit something.

**Quantity.** Setup (programming the laser, setting up the brake) is shared across the batch, so unit price falls quickly from 1 to 10 to 100 parts.

The [design rules checklist](guide:sheet-metal-design-rules) keeps a part makeable; these choices make it cheap. Try them on [the electronics chassis](lesson:sm-chassis).
