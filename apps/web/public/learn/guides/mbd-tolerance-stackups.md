Tolerances on single parts add up when parts are put together. A **tolerance stack-up** works out how much a gap, an overhang or a clearance in the assembly can vary, so you can check that the part tolerances you chose still let it work, or loosen the ones that don't matter.

**The loop.** Pick the quantity that matters (the gap), then walk from one side of it to the other through the parts that set it. Each dimension in the walk adds or subtracts. Only dimensions on that path count; everything else is irrelevant to this gap.

**Worst case.** Add the tolerances: T = sum of |a·T| over the chain (a is +1 or −1 for a plain add or subtract). Every part may be at its worst limit at once, and the assembly still works. It is simple and safe, and pessimistic: with many parts, the result is wider than anything you will ever see.

**RSS (root sum of squares).** T = √(sum of T²). It treats each dimension as a random variable and adds their spreads statistically. It assumes:

- each dimension is roughly normally distributed and centred on its nominal;
- each tolerance is ±3σ of its process, so 99.73 % of parts are inside;
- the dimensions are independent (parts from different machines, not one fixture's error repeated).

With n equal tolerances, worst case grows as n·T and RSS as √n·T: for four, RSS is half the worst case.

**Worked example.** A cover closes over three parts stacked in a housing. The gap between the cover and the top part must be positive and under 1 mm.

| Part | Dimension | Sign |
|---|---|---|
| Housing depth A | 40.00 ±0.10 | + |
| Spacer B | 12.00 ±0.05 | − |
| Plate C | 15.00 ±0.20 | − |
| Washer D | 12.50 ±0.15 | − |
| **Gap** | **0.50 nominal** | |

| Method | Gap tolerance | Gap range |
|---|---|---|
| Worst case | 0.10 + 0.05 + 0.20 + 0.15 = ±0.50 | 0.00 to 1.00: touches zero |
| RSS | √(0.10² + 0.05² + 0.20² + 0.15²) = √0.075 = ±0.27 | 0.23 to 0.77 |
| Inflated RSS (×1.5) | ±0.41 | 0.09 to 0.91 |

Worst case says the design can just close up; RSS says it practically never does. The biggest term, the plate's ±0.20, dominates both: tightening it to ±0.10 gives worst case ±0.40 (0.10 to 0.90). Always look at which term contributes most before tightening anything.

**When to use which.**

- **Worst case** when failure is unacceptable (safety, a part that must always assemble), for short chains of three or four parts, and for small batches where statistics do not apply.
- **RSS** for long chains in volume production from capable, centred processes.
- **Inflated RSS** when you are not sure the processes are centred or ±3σ wide. Scholz's review (Boeing) cites Bender's factor of 1.5 (operators tend to quote about two thirds of the true spread) and Gilson's 1.6; other factors are in use.

The sources agree on the formulas and disagree on the factor: there is no single right inflation, it depends on how well you know the processes.

**Stacks with GD&T.** Position, profile and runout tolerances enter a stack too: a position of ⌀0.2 contributes ±0.1 to a location. Bonus tolerance at MMC widens the contribution as the feature gets bigger, which is why a stack that depends on a hole's location is usually worked at RFS or at virtual condition.

**In Thrivima.** Thrivima does not compute stack-ups. Use it to read the inputs: each dimension's tolerance in [3D annotations](cmd:panel.pmi), and **Measure** for the nominal gaps on the assembly. The ± limits and fits come from [Size tolerances and fits](guide:mbd-fits-and-size-tolerances).
