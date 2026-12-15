**Default tolerances.** Without a tolerance on a dimension, shops machine to their standard:

| | Typical default |
|---|---|
| Metal | ±0.13 mm (±0.005 in) |
| Plastic | ±0.25 mm |

State a general tolerance on the drawing, for example **ISO 2768-m** (medium), so there is no doubt.

**Tight tolerances cost.** Holding ±0.025 mm (±0.001 in) can double or triple the price of a feature: slower finishing passes, measuring, sometimes a separate operation. Put tight tolerances only where parts fit together:

- a bearing bore or a dowel hole (use a fit such as H7);
- a sliding fit;
- two faces that locate another part.

Everything else, leave at the default. A drawing with every dimension at ±0.01 mm tells the shop you have not thought about which ones matter.

**Surface finish (Ra).**
| Ra | What it is | Use for |
|---|---|---|
| 3.2 µm | As machined, standard | Most faces |
| 1.6 µm | Fine finish | O-ring and seal faces, sliding faces |
| 0.8 µm | Extra finishing passes, costs more | Bearing seats, precise sliding fits |
| 0.4 µm | Usually grinding | Only when required |

**Fits and relations, not just sizes.** If two holes must line up with another part, their *distance* is what matters: dimension them from each other or from a datum, and machine them in the same setup. In Thrivima, add tolerances, fits and GD&T in a drawing or as PMI on the model (see the Drawings track).
