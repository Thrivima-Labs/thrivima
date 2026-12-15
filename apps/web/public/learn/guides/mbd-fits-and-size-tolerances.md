A size tolerance says how big a feature of size may be. Most sizes on a part need only a general tolerance; the few where parts meet need their own, and where a hole meets a shaft, a **fit**.

**ISO 286 in one paragraph.** A fit class is a letter and a number. The **letter** places the tolerance zone relative to the nominal size (capital for holes, small for shafts): H holes start at zero and go up; h shafts start at zero and go down; letters before h are smaller shafts (clearance), letters after are bigger (interference). The **number** is the IT grade, the zone's width: 6 and 7 are precision machining, 11 is a rough clearance. The values come from ISO 286-2's tables.

**Hole basis.** Make the hole H (H7 is the usual) and choose the shaft's letter for the fit you need. Reamers and plug gauges come in H7, so it is the cheap side to standardise.

**Limit deviations (µm), from ISO 286-2.**

| Class | over 6 to 10 mm | over 18 to 30 mm |
|---|---|---|
| H7 | +15 / 0 | +21 / 0 |
| H8 | +22 / 0 | +33 / 0 |
| H11 | +90 / 0 | +130 / 0 |
| J7 | +8 / −7 | +12 / −9 |
| f7 | −13 / −28 | −20 / −41 |
| g6 | −5 / −14 | −7 / −20 |
| h6 | 0 / −9 | 0 / −13 |
| j6 | +7 / −2 | +9 / −4 |
| k6 | +10 / +1 | +15 / +2 |
| m6 | +15 / +6 | +21 / +8 |
| n6 | +19 / +10 | +28 / +15 |
| p6 | +24 / +15 | +35 / +22 |

So ⌀22 H7 is 22.000 to 22.021, and ⌀22 g6 is 21.980 to 21.993.

**Preferred hole-basis fits** (ISO 286-1, ANSI B4.2):

| Fit | Type | Use |
|---|---|---|
| H11/c11 | Clearance, loose running | Wide commercial tolerances, dirty or hot conditions |
| H9/d9 | Clearance, free running | Large temperature changes, high speeds |
| H8/f7 | Clearance, close running | Accurate running at moderate speed |
| H7/g6 | Clearance, sliding | Parts that slide and turn freely but locate accurately |
| H7/h6 | Clearance, locational | Parts assembled and taken apart freely, located |
| H7/k6 | Transition | Accurate location, a light press or tap |
| H7/n6 | Transition | Tighter location |
| H7/p6 | Interference, locational | Pressed in; rigid location, no torque |
| H7/s6 | Interference, medium drive | Pressed or shrunk; carries some torque |
| H7/u6 | Interference, force | Shrink fits that carry load |

Worked: ⌀22 H7/g6 gives a clearance between 0.007 and 0.041 mm; ⌀22 H7/p6 gives an interference between 0.001 and 0.035 mm.

**Bearings are different.** The bearing's own tolerances are fixed by its maker (a 608's outside diameter is 22.000 to about 21.991), so you choose the seat from the bearing maker's tables, by which ring turns relative to the load. SKF's guide gives **H7** for a housing whose outer ring does not turn relative to the load (the ring can creep, which is fine), **J7** when the load direction is indeterminate, and notes that IT6 (H6) is often better for ball bearings up to 100 mm. Its roughness table ties the seat's Ra to its grade: 1.6 µm for IT7, 0.8 for IT6.

**General tolerances.** Every size without its own tolerance falls under a general tolerance note. The long-used **ISO 2768-1** (classes f, m, c, v; class m is ±0.2 mm from 6 to 30 mm and ±0.3 from 30 to 120) was **withdrawn on 9 November 2026** and replaced by **ISO 2768:2026**. Its form-tolerance partner **ISO 2768-2** (H, K, L) was withdrawn in 2021 and replaced by **ISO 22081**. Shops still quote "ISO 2768-mK"; on new work, name the standard and edition you and the supplier agree on. ASME has no equivalent table: state the default in a note.

**Other ways to state a size.** A symmetric tolerance (±0.1), deviations (+0.1/0, one-sided when only one direction matters), limits (22.021 / 22.000), **basic** (exact, boxed, tolerance carried by GD&T) and **reference** (in brackets, information only, never inspected).

**In Thrivima.** In a dimension's **Tolerance** field type `±0.1`, `+0.1/0`, `H7`, `basic` or `reference`. Thrivima shows the fit class but does not look up its limits, and its STEP export writes a fit as the nominal only: when the file must carry the limits, type them as deviations (`+0.021/0`) and name the item with the fit. See [Size features with fits](lesson:mbd-fits) and [Hand it over](lesson:mbd-step-export).
