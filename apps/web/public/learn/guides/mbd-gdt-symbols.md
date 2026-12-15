GD&T (geometric dimensioning and tolerancing) has fourteen characteristics in five families. The US standard is **ASME Y14.5-2018**; the international one is **ISO 1101:2017** with the GPS standards around it. They share the symbols and most of the meaning, with two important differences at the end of this guide.

**The families.**

| Family | Characteristics | Datums | What it controls |
|---|---|---|---|
| Form | Straightness, flatness, circularity, cylindricity | Never | A feature's shape on its own, compared with a perfect copy of itself |
| Profile | Profile of a line, profile of a surface | Optional | Shape alone (no datums); with datums also orientation and location |
| Orientation | Parallelism, perpendicularity, angularity | Always | Angle to the datums, not location |
| Location | Position (and in ISO concentricity, symmetry) | Position: normally | Where a feature of size's axis or centre plane is |
| Runout | Circular runout, total runout | Always (an axis) | How a surface wobbles as the part turns about a datum axis |

**When to use each.**

| Characteristic | Use it for | Example |
|---|---|---|
| Flatness | A face that seals or seats, or a primary datum | Mounting face 0.02 |
| Straightness | A shaft's axis, or a line on a long face | Ground pin ⌀0.01 axis straightness |
| Circularity | Roundness at each cross-section | A seal bore |
| Cylindricity | Roundness and straightness together | A bearing seat |
| Profile of a surface | Any surface's shape and place, outlines, freeform faces | Machined outline 0.4 to datums A, B, C |
| Profile of a line | Cross-sections of extrusions and blades | An aerofoil section |
| Parallelism | A face that must stay parallel to a datum | Top face 0.05 to A |
| Perpendicularity | A face or bore square to a datum | Bore ⌀0.02 to A |
| Angularity | A face at a basic angle other than 0° or 90° | A 30° ramp |
| Position | Holes, pins, slots, patterns | 4 holes ⌀0.6 at MMC to datums A, B, C |
| Circular runout | Each section of a turned diameter about the axis | A pulley rim |
| Total runout | A whole turned surface about the axis | A bearing journal |

Write the datum letters in a frame in order of precedence, primary first: `A|B|C`.

**Choosing between overlapping controls.**

- **Profile instead of ± on outlines.** One profile frame to A|B|C states every face's place from the inspection frame, instead of chains of ± sizes measured from whichever face they start on.
- **Position for features of size.** Holes and pins are located with position and basic dimensions, not ± coordinates, which give a square zone that is smaller than the round one bolts actually allow.
- **Runout only on turned parts.** It needs a datum axis the part turns about; a prismatic bracket has none.

**Refinement.** Controls nest: a location or profile tolerance also limits orientation and form, and an orientation tolerance limits form. A smaller tolerance of a lower kind **refines** it: parallelism 0.05 with flatness 0.02 on the same face. A refinement larger than the control it sits under says nothing. Form within orientation within location is the usual practice, though the standards state it per control rather than as one rule.

**What Thrivima checks.** Form tolerances with a datum, and orientation or runout without one, are refused before they are saved. MMC and LMC are refused on a feature that is not a feature of size. A frame that names a datum nobody defined shows **Check**.

**Where ASME and ISO disagree.**

- **Size and form (the default rule).** ASME **Rule #1**: the limits of size of a feature of size also control its form (the envelope principle); a bore at its smallest size must be perfectly round and straight. ISO 8015's **independency principle**: every size and geometric tolerance is met independently unless a relationship is stated, so form is not limited by size unless you add the envelope symbol Ⓔ or a form tolerance. Since 2009 ASME has an independency symbol for the opposite exception. Say which standard your model follows in a note.
- **Concentricity and symmetry.** ASME Y14.5-2018 removed them (term, symbol and concept) because they were widely misapplied; use position, runout or profile instead. ISO 1101 keeps them, with concentricity as a location control of a centre point. Thrivima offers both for ISO users; for ASME models, avoid them.

Practice the families in [Profile, orientation and form](lesson:mbd-profile-orientation); material modifiers are in [MMC, LMC and bonus tolerance](guide:mbd-material-condition).
