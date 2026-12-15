A sheet-metal part is one sheet of constant thickness, cut flat and then bent. Everything about it follows from three numbers, which Thrivima keeps on the part's [Sheet metal base](tool:sheet_metal) (or on [Convert to sheet metal](tool:convert_sheet_metal)) and applies to every bend: **Thickness**, **Bend radius** and **K-factor**.

**Thickness and gauge.** Shops stock sheet in standard thicknesses, often named by gauge. A gauge is a row in a table, and the tables differ by material, so the same number means different thicknesses:

| Gauge | Mild steel | Aluminium 5052 | Stainless 304 |
|---|---|---|---|
| 20 | 0.91 mm | 0.81 mm | 0.95 mm |
| 18 | 1.21 mm | 1.02 mm | 1.27 mm |
| 16 | 1.52 mm | 1.29 mm | 1.59 mm |
| 14 | 1.90 mm | 1.63 mm | 1.98 mm |
| 10 | 3.42 mm | 2.59 mm | 3.57 mm |

Pick **Material** and **Gauge** on the base and Thrivima fills in thickness, radius and K from these tables. Always give the thickness in millimetres on drawings and quotes: "16 gauge" alone is ambiguous.

**Bend radius.** The inside radius of the bend. Use one radius for the whole part, so the shop can bend it with one punch and die without changing tools. Protolabs bends about 95 % of its parts with a 0.76 mm (0.030 in) radius. Minimums depend on the material:

- Mild steel and 5052 aluminium: 0.5 to 1 times the thickness.
- Stainless 304: 1 to 2 times the thickness (Thrivima's gauge table uses 1.5 t).
- 6061-T6 aluminium: 3 to 6 times the thickness, and it still cracks easily. Bend 5052-H32 instead, or have 6061 bent in the softer O temper and heat treated afterwards.

A flange can override the radius (its **Bend radius** is `auto` by default, meaning the part's radius), but every different radius is another tool change.

**What happens in a bend.** The outside of the bend stretches and the inside is squeezed. Somewhere between them is the **neutral axis**, a layer that keeps its length. The **K-factor** is where it sits, as a fraction of the thickness measured from the inside face: K = 0.5 would be the middle. In real bends it moves towards the inside, so K is always below 0.5.

- About 0.33 for air bending with a tight radius; about 0.42 for bottoming.
- It rises towards 0.5 as the radius grows compared with the thickness. A rule of thumb: 0.33 when R < 2T, 0.5 when R > 2T.
- By material: soft aluminium 0.33 to 0.40, steel 0.40 to 0.45, stainless 0.45 to 0.50.
- 0.4468 is a common CAD default; Thrivima's default is 0.44.

**Three ways to say the same thing.** The flat blank must be the length of the neutral axis. CAD tools and shops describe that with one of three numbers, all for a bend angle A (in degrees), inside radius R, thickness T:

- **Bend allowance**, the length of the neutral axis through the bend: BA = π × A × (R + K × T) / 180.
- **Outside setback**, from the tangent of the bend to the virtual sharp (where the two outside faces would meet): OSSB = tan(A / 2) × (R + T), which is R + T at 90°.
- **Bend deduction**, what to subtract from the outside dimensions: BD = 2 × OSSB − BA.

The flat length of a part with flanges a and b, both measured outside to the virtual sharp, is L = a + b − BD. On the base, **Allowance by** chooses which one you give: K-factor, or a 90° **Bend allowance** or **Bend deduction** from your shop's table (**Value at 90°**).

**A worked example.** An L-bracket in 1.5 mm steel, inside radius 1.5 mm, bent 90°, with legs of 40 mm and 25 mm measured outside:

| Step | Formula | K = 0.44 | K = 0.33 | K = 0.50 |
|---|---|---|---|---|
| Bend allowance | π/2 × (1.5 + K × 1.5) | 3.393 mm | 3.134 mm | 3.534 mm |
| Outside setback | tan 45° × (1.5 + 1.5) | 3.000 mm | 3.000 mm | 3.000 mm |
| Bend deduction | 2 × 3.000 − BA | 2.607 mm | 2.866 mm | 2.466 mm |
| Flat length | 40 + 25 − BD | 62.393 mm | 62.134 mm | 62.534 mm |

Check it another way: the two straight parts are 40 − 3 = 37 mm and 25 − 3 = 22 mm, plus the bend allowance: 37 + 22 + 3.393 = 62.393 mm. Over the whole range of sensible K values the flat moves by 0.4 mm per bend: small for one bend, a lot across five bends that must line up with a hole pattern. That is why you set K (or the shop's deduction) before the part goes out, as the lesson [The K-factor experiment](lesson:sm-k-factor) shows.

**Finding your K.** Cut a strip of known length, bend it once at 90° on the shop's brake, measure both legs to the outside, and work back: BD = leg a + leg b − strip length, then BA = 2 × (R + T) − BD and K = (BA / (π/2) − R) / T. Do it per material, thickness and die.

**In the app.** [Flat pattern](cmd:sheet.flatPattern) shows the flat size and a bend table with each bend's angle, radius, K, allowance and deduction. The Assistant reads the same numbers with `sheet_metal_info` and changes the rules in one step with `set_sheet_metal_rules`. Start with the lesson [Sheet metal base](lesson:sm-base).
