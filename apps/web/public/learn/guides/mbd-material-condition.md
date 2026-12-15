A **feature of size** (a hole, a pin, a slot, a tab: anything with two opposed surfaces you can measure across) has a size that varies within its tolerance. Material condition modifiers say how a geometric tolerance on it reacts to that size.

**The three conditions.**

| Modifier | Symbol | Hole | Pin | Meaning |
|---|---|---|---|---|
| MMC, maximum material condition | Ⓜ | Smallest size | Largest size | The tolerance applies at this size and grows as the feature departs from it |
| LMC, least material condition | Ⓛ | Largest size | Smallest size | The tolerance applies at this size and grows towards MMC |
| RFS, regardless of feature size | (none) | | | The tolerance is the same at any size |

RFS is the default in ASME Y14.5 (Rule #2 since 1994) and, in effect, in ISO, where material requirements (ISO 2692) only apply when you write Ⓜ or Ⓛ.

**Bonus tolerance, worked.** A hole of ⌀10.0 to 10.2 with position ⌀0.1 at MMC:

| Hole made at | Departure from MMC | Position zone allowed |
|---|---|---|
| 10.0 (MMC) | 0 | ⌀0.1 |
| 10.1 | 0.1 | ⌀0.2 |
| 10.2 (LMC) | 0.2 | ⌀0.3 |

The extra is **bonus tolerance**: bonus = actual size minus MMC size. It is free because a bigger hole leaves a bolt more room: the worst case for assembly is always the hole at its smallest and furthest from true position.

**Virtual condition.** The worst-case boundary the mating part must clear:

- hole: MMC size − geometric tolerance (10.0 − 0.1 = ⌀9.9);
- pin: MMC size + geometric tolerance.

A **functional gauge** is built at virtual condition: pins of ⌀9.9 at the exact (basic) positions. If the part drops on, the pattern is good, whatever the individual sizes are. That is why MMC suits holes for fasteners.

**Working out the position tolerance from the fasteners** (ASME Y14.5 appendix, with H the hole's MMC size and F the fastener's MMC size):

| Case | Formula | Example: M6 bolt (F = 6.0), hole 6.6 |
|---|---|---|
| Floating fastener: clearance holes in both parts, a nut or loose bolt | T = H − F for each part | T = 0.6 in each part |
| Fixed fastener: one part threaded or pressed | H = F + T1 + T2, so T = (H − F) / 2 when equal | T = 0.3 in each part |

Some calculators split the floating case's H − F between the two parts; the standard's formula gives each part the whole of it. The formulas assume the fasteners are all that align the parts; dowels or other locators change the picture.

**When not to use MMC.**

- **Bearing and shaft seats.** A bearing runs on the bore's real axis whatever its size: use RFS.
- **Features that must be centred for balance or sealing**, and anything whose function does not get easier as it gets bigger.
- **LMC** protects minimum wall thickness: a hole near an edge, positioned at LMC, keeps the wall when the hole is large.

**Datum features at MMB.** A datum letter may carry Ⓜ too (`A|B(M)|C`): the datum is then simulated at its maximum material boundary, a fixed-size gauge pin for a bore. A bore made larger can shift on that pin, and the controlled pattern shifts with it. This **datum shift** is not bonus tolerance: it moves the pattern as a whole, it does not enlarge each zone.

**In Thrivima.** In a GD&T frame set **Material condition** to MMC or LMC (only on round features of size), and write datum modifiers as `B(M)`. Try it in [Position a bolt pattern at MMC](lesson:mbd-position-mmc).
