**Model-based definition (MBD)** means the 3D model, with its annotations, is the authoritative definition of a part. The sizes, tolerances, datums, surface finish and notes that a drawing would carry are attached to the model's faces and edges as **PMI** (product and manufacturing information). A drawing, if there is one, is made from the model and is no longer the master.

**The standards.**

| Standard | What it covers |
|---|---|
| ASME Y14.41 (current edition 2026) | Requirements for preparing and revising digital product definition data: how annotations, views and the model relate. Where it says nothing, the other ASME Y14 standards (Y14.5 for GD&T) apply. |
| ISO 16792:2021 | The ISO counterpart, built on Y14.41. It allows a **model only** data set or a **model with a 2D drawing** in digital form. A revision is under way. |
| ASME Y14.5-2018 and ISO 1101:2017 | The tolerancing language itself, the same on a model as on paper. |

**Semantic and presentation PMI.** There are two kinds of annotation data, and the difference is the whole point of MBD:

- **Presentation (graphic) PMI** is lines and text that look right to a person: a picture of a tolerance.
- **Semantic PMI** (NIST calls it *PMI representation*) is data a program can read: this face, this datum, a position tolerance of 0.6 at MMC. Only semantic PMI lets CAM and CMM software use the tolerances without someone retyping them.

Thrivima's 3D annotations are semantic: each item names the faces it is on (by their persistent names), and the server measures and checks it against the model.

**Why bother: what NIST measured.** NIST's MBE study (Hedberg et al., 2016) had parts made and inspected from drawings and from models. Cycle time averaged 60.3 hours drawing-based against 18.5 model-based; the slides quote a 74.8 % average reduction (an average of per-part reductions; the averages alone give about 69 %). The drawing-based supplier asked 12 interpretation questions, each costing about 2.8 days; the model-based one asked none.

**What changes in practice.**

- **One source of truth.** A drawing and a model can disagree; a model and its own annotations can't, because each annotation is measured on the model. In Thrivima a dimension shows the size the model measures, a hand-typed nominal the model does not meet shows **Check**, and an item whose face is gone shows **Broken**. See [Keep the PMI true through a design change](lesson:mbd-design-change).
- **Views replace sheets.** Saved annotation views (Y14.41 calls the organising idea annotation planes and saved views) show a reader the items that belong together from one direction. In Thrivima: **Capture view** in [3D annotations](cmd:panel.pmi).
- **The supplier must be ready.** MBD only pays off when the shop's CAM and inspection software read the PMI. Ask before you drop the drawing; many shops still want one, and Thrivima can make it from the PMI ([Hand it over](lesson:mbd-step-export)).

**When a drawing is still right.** Simple parts made by hand, suppliers without MBD-capable software, and contracts that name a drawing. ISO 16792 allows a model with a drawing for exactly that; the model is still where the definition is kept.

**Where to start.** Begin with the datums: see [Datum reference frames](guide:mbd-datum-reference-frames) and the lesson [A datum reference frame from function](lesson:mbd-datum-frame).
