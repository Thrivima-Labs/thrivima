**Common materials.**

| Material | Good for | Notes |
|---|---|---|
| Aluminium 6061-T6 | Most machined parts | Easy to machine, weldable, corrosion resistant, cheap |
| Aluminium 7075-T6 | Strong light parts | About 1.8× the yield strength of 6061; harder to weld, pricier |
| Mild steel (1018) | Strong, cheap parts | Rusts: needs a finish |
| Stainless 304 | Corrosion, food, medical | Takes at least twice as long to machine as aluminium |
| Brass | Fittings, low friction | Machines very well |
| POM (Delrin, acetal) | Gears, bushings, jigs | The easiest plastic to machine |
| PEEK | High temperature, chemicals | Very expensive |

Stock cost alone varies a lot. For the same plate (Hubs): 6061 about $25, 7075 about $80, stainless 304 about $90, PEEK about $300.

**What drives the price.**
1. **Machine time.** The biggest factor: how much material is removed, how many tool changes, how fine the finish. Fewer, larger tools and generous radii shorten it.
2. **Setups.** Each one is fixed time (see Setups).
3. **Tolerances and finish.** Only where they are needed.
4. **Quantity.** Setup and programming are paid once: going from 1 to 5 parts roughly halves the price per part; above 1,000, it can fall 5 to 10 times.
5. **Material.** Both its price and how fast it can be cut.

**Cheaper design, in short.**
- Generous inside radii, one size.
- Pockets no deeper than 4× their width.
- Standard holes and threads, not too deep.
- Features on as few sides as possible.
- Default tolerances except where parts fit.
- 6061 unless you need something else.

**In Thrivima.** CAM's **generate toolpaths** reports the cycle time of each operation and of the whole program, a good proxy for machine cost: change a radius or a depth and compare.
