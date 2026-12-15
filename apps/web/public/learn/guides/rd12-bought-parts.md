Bought parts do not change to suit your design: you design round them. On RD-12 that means 12 servos, 8 bearings, about 100 heat-set inserts and a pile of screws. The rule that makes it work: **model each bought part as a stand-in first, from its datasheet and a caliper, and size every pocket, hole and seat from the stand-in's variables plus a clearance.**

**Model the stand-in, not the part**

A stand-in has what touches your parts and nothing else:

- the **envelope** (case size, every bump and boss on it),
- the **interfaces** (the output axis, the horn and its holes, mounting holes),
- the **mass** (a density that makes its volume weigh what the real part weighs).

For the ST3215: a 45.2 × 24.7 mm case, 32 mm between its main faces, the output axis 10.1 mm from the output end, a Ø19.2 metal horn 4.7 mm proud of the case with 4 × M3 tapped holes on a 14 mm pitch circle, and a 1.5 mm boss on the back face. That boss is the classic miss: leave it out and every pocket is 1.5 mm too shallow. Check the datasheet against the part in your hand; vendors change suppliers.

Place the stand-in by its **output axis**, because the axis is the joint. Every part it drives is then placed from the same point.

**Fits for FDM parts (PETG, 0.4 mm nozzle)**

A printer makes holes and pockets small and bosses big. Start from these, then confirm them on a coupon:

| Feature | Size | Why |
|---|---|---|
| servo pocket | servo + 0.25 mm per side, floor 0.25 past the lowest point | slides in by hand, no rattle |
| M3 clearance | Ø3.3 | 3.2 binds in a print, 3.4 lets the part shift |
| M2 clearance | Ø2.4 | for the servo's self-tapping screws through a plate |
| M2 self-tapper pilot (in the servo) | Ø1.6 | the servo's own holes |
| 608 bearing seat | Ø22.05 × 7 | a light press for a Ø22 outer race |
| bearing axle | Ø8 | the 608's bore; a steel dowel for heavy loads |
| M3 heat-set insert | hole Ø4.0, depth over 5.7 | the insert melts in and grips |
| Ø3 dowel pin (m6) | print Ø3.1, or ream | m6 pins are a press fit even in a reamed hole |

Make clearance a variable (`gap` in the lessons). When the coupon says your printer needs 0.3 mm, one change updates every pocket in the robot.

**Servo horns and screw length**

The ST3215's metal horn is tapped M3. The screws therefore go through your part into the horn, and their length matters: a screw that reaches more than about 3.5 mm into the horn touches the case and stalls the servo. Work it out for every joint:

- knee and pitch: 6 mm clamp + 3 mm of thread = M3 × 12 cap screw (with a 3 mm adapter),
- roll: 4 mm clamp + Ø6.5 × 2 counterbore for a button head + 3 mm of thread = M3 × 10 button head.

Put the holes **on the axes** like the horn's (here at 0°, 90°, 180°, 270° on PCD 14), and give the horn's centre screw a Ø7 access hole.

**Bearings: support both sides of a joint**

A servo's output bearing is made for torque, not for a leg's side loads. RD-12's tibia is a fork: one arm on the horn, the other on a stub axle in a **608-2RS** (8 × 22 × 7) in the femur. Rules for printed seats:

- support the bearing over its full width; a seat shorter than the bearing lets it tilt,
- press the outer race, never the seals,
- line the seat up with the servo's axis exactly: it is placed from the same axis variables.

**Heat-set inserts**

Brass M3 inserts (Ø4.6 × 5.7 mm) take far more screw cycles than threads cut in plastic. Give each a boss at least 2–2.5 mm thick round the Ø4.0 hole, a hole a little deeper than the insert, and press it in with a soldering iron and an insert tip at about the filament's printing temperature. Put them where the robot is opened often: the seam, the electronics tray, the battery straps.

**Check with interference, not by eye**

With the stand-ins in the assembly, the [interference check](cmd:assembly.interference) finds a boss without a relief, a pocket that is short or a screw head in a moving part's way. Run it at the zero pose and at the joints' limits.

**Print the coupon first**

Before any structural part, print a coupon with the real features: the servo pocket, M2 and M3 holes, a bearing seat and an insert hole. Measure it with calipers and try the real parts in it. If anything is tight, change the variable and re-check: it costs one hour, not a 14-hour leg plate.
