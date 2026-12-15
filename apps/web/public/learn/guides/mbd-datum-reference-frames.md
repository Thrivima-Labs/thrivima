Every geometric tolerance that locates or orients something is measured *from* something. That something is the **datum reference frame**: three mutually perpendicular planes built from features of the part, in an order.

**Datum features and datums.** A **datum feature** is a real face or hole on the part, imperfect like everything made. A **datum** is the perfect plane, axis or point it establishes. Inspection simulates datums with real, near-perfect things: a granite surface plate for a face, a gauge pin or expanding mandrel for a hole.

**Degrees of freedom.** A free part has six: three translations, three rotations. Datums take them away in order of precedence:

| Datum | Planar case | Contact (3-2-1) | Freedoms removed |
|---|---|---|---|
| Primary (A) | A face the part sits on | 3 points | 3: one translation, two rotations |
| Secondary (B) | A face square to A | 2 points | 2: one translation, one rotation |
| Tertiary (C) | A third face | 1 point | 1: the last translation |

A lower datum only controls the freedoms the higher ones left. That is why order matters: A|B|C and B|A|C are different frames that accept different parts.

The 3-2-1 picture is for flat datum features. A hole or pin as a datum gives an **axis**: a cylinder as primary removes four freedoms, and a hole as secondary on a face removes the two translations in that face. Inspection software uses other combinations too (plane, cylinder, cylinder).

**Choose datums from function.** The frame should copy how the part is held in its assembly, in the order it is assembled:

1. **Primary: what the part sits on.** The largest, most stable mating face. A bracket bolted to a frame: its mounting face.
2. **Secondary: what locates it.** The feature that fixes its position: a spigot, a dowel hole, a bore that carries the shaft.
3. **Tertiary: what stops it turning.** A second dowel hole, a slot, an end face against a stop.

A face that is merely easy to click, or the biggest one, is not a datum unless the part works from it. Auto-dimension in Thrivima picks the largest perpendicular faces because it cannot know the function; [Auto-dimension, then review it](lesson:mbd-auto-review) corrects that.

**Common schemes.**

| Scheme | Datums | When |
|---|---|---|
| Three planes | A face, B side, C end | Parts located against faces and stops |
| Plane, hole, end | A face, B a bore, C an end face | A bore carries the function (the track's bearing bracket) |
| Plane, hole, hole (or slot) | A face, B dowel hole, C second dowel hole or slot | Doweled parts. A slot for C avoids over-constraining C along the line between them; a hole works if C is positioned tightly to A and B |

**Qualify the datum features.** A datum is only as good as the feature: give the primary a flatness, the secondary a perpendicularity to A, the tertiary an orientation or position to A (and B). Otherwise the frame changes each time the part is set down.

**Letters.** Datum letters run A, B, C… but I, O and Q are not used (they look like 1, 0 and O). Thrivima refuses them.

**In Thrivima.** Select a face or a hole, open [3D annotations](cmd:panel.pmi) and press **Datum**. Frames name datums as `A|B|C`; a frame that names a datum nobody defined shows **Check**. Try it in [A datum reference frame from function](lesson:mbd-datum-frame).
