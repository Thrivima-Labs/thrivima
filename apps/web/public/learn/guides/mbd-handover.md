A model-based definition only pays off if the people who make and inspect the part can use it. This guide covers what to send, what each format carries, and what Thrivima's export does and does not include.

**STEP AP242.** ISO 10303-242, *managed model-based 3D engineering*, is the neutral format for a solid with its PMI. It is now in its fourth edition (2025). It can carry PMI two ways, and good files carry both:

- **semantic (representation)**: dimensions, tolerances and datums as data attached to faces, which CAM and CMM software can act on;
- **presentation**: how each annotation looks and where it sits, for a person to read.

How CAD systems should write PMI is agreed in the MBx Interoperability Forum's (CAx-IF) recommended practice for PMI representation and presentation in AP242; NIST's PMI test models are the usual way vendors check conformance.

**What Thrivima's export writes.** **Export STEP AP242** in [3D annotations](cmd:panel.pmi) writes the parts with:

| Item | In the file |
|---|---|
| Dimensions (linear, diameter, radius, angle) | Semantic, with ± or deviation tolerances, on their faces |
| GD&T frames | Semantic: characteristic, zone, ⌀, MMC or LMC, datum letters; each row of a two-row frame separately |
| Datums | Semantic, on their faces |
| Hole and thread callouts | As notes on their faces, from the Hole feature |
| Fits (H7) | The nominal size only: the fit class is not written |
| Datum modifiers such as B(M) | The letter only |
| Surface finish, notes | Not written (the Assistant's export puts them in a .pmi.json side-car) |

It then **reads the file back** and compares counts and faces: the message says how many dimensions, tolerances and datums came back. Before export:

1. write fits as deviations (`+0.021/0`) and put the class in the item's name;
2. repeat finish and notes on a drawing or in the purchase order;
3. tell the supplier which standard the model follows (ASME Y14.5-2018 or ISO GPS), because the default rules differ.

**Inspection.** A CMM programme built from semantic PMI takes its alignment from the datum reference frame and its measurements from the tolerances, with no one retyping numbers from a PDF. The **QIF** standard (Quality Information Framework, ANSI QIF 3.0, also ISO 23952:2020) carries measurement plans, results and PMI as XML between CAD, CMM and quality systems.

**First article inspection.** In aerospace, AS9102 asks for a document in which **every design characteristic has a unique number** traced to the inspection report (Form 3), and accepts a 3D model with the characteristics displayed. In Thrivima, ask the Assistant to **add inspection balloons** to a drawing: it numbers every dimension, hole callout, GD&T frame and finish on the sheet, with a report of nominal and limits and blank Measured and Result columns. See [Hand it over](lesson:mbd-step-export).

**Surface texture.** The symbols are ISO 21920-1:2021 (which replaced ISO 1302) or ASME Y14.36-2018. Typical machined values:

| Ra | Use |
|---|---|
| 3.2 µm | Standard as-machined finish, most faces |
| 1.6 µm | Good finish: seal faces, mounting faces, IT7 bearing seats (SKF) |
| 0.8 µm | Precision: mating and sliding faces, IT6 bearing seats |
| 0.4 µm | Usually ground |

**A checklist before you send.**

- Every item in 3D annotations is **OK**: none Broken, none Check.
- Datums are on functional features, and every frame's datums exist.
- Fits are written as limits where software must read them.
- Notes state material and temper, finish and thickness, general tolerance and its standard, edge breaks.
- Saved views exist for each audience (machining, finishing, inspection).
- The STEP read-back counts match what you put on the model.
- If the supplier asked for a drawing, it was made from the same model, and it agrees with the PMI.
