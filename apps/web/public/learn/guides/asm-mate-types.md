A free part has **six degrees of freedom**: three slides (X, Y, Z) and three turns (about X, Y, Z). Every mate takes some away and leaves the rest. Choosing a mate is choosing which motions are left.

**The rule.** Use the mate that leaves exactly the motion the real part has. Not a fastened mate on a hinge "for now", not a cylindrical where a revolute belongs. Freedoms you did not mean to leave show up later as parts that drift when dragged, joints that animate wrongly, and robots that export with the wrong joints.

**Every mate type in Thrivima.** The freedoms are between the two connectors, in the first connector's frame. "Limits on" lists the freedoms you can give limits to.

| Mate | Leaves free | DOF | Limits on | Typical use |
|---|---|---|---|---|
| Fastened | nothing | 0 | none | bolted, glued, pressed parts |
| Revolute | turn about Z | 1 | the angle | hinge, axle, servo output |
| Slider | slide along Z | 1 | the distance | drawer, linear guide, carriage |
| Cylindrical | slide along Z, turn about Z | 2 | both | collar on a shaft; with a screw relation, a screw in a nut |
| Pin slot | turn about Z, slide along X | 2 | both | a pin running in a slot |
| Planar | slide in X and Y, turn about Z | 3 | all three | a part resting on a surface |
| Ball | turn about X, Y and Z | 3 | none (drag it) | ball joint, rod end, camera head |
| Universal | turn about X and Y | 2 | none | cardan joint between two shafts |
| Parallel | slide in X, Y, Z, turn about Z | 4 | all four | keeps two axes parallel |
| Tangent | slide in X and Y, all three turns | 5 | the two slides | a point kept on a plane |
| Coincident | all three turns | 3 | none | two points held together |
| Concentric | slide along Z, turn about Z | 2 | both | two axes kept in line |
| Distance | slide in X and Y, all three turns | 5 | none | a point held at a distance (the offset) from a plane |
| Angle | slide in X, Y, Z, turn about Y and Z | 5 | none | two axes held at an angle |
| Perpendicular | slide in X, Y, Z, turn about Y and Z | 5 | none | two axes kept at right angles |
| Width | slide in X and Y, all three turns | 5 | none | a part centred between two faces |

The Joints panel drives revolute, slider, cylindrical and pin slot joints by value; the others are posed by dragging. The first seven are joints: they describe how something really moves. The rest are constraints used to position parts; a part held only by constraints usually still has freedoms left, which is fine for layout and wrong for a finished product.

**Reading the solver.** The status bar and each instance's badge say where you stand:

- **Fully defined**: nothing can move. Right for a structure, wrong for a mechanism.
- **Under-defined, N degrees of freedom**: something can still move. Right if every freedom is one you can name ("the lid's hinge, the carriage's slide"). Wrong if a part that should be still shows a number: it is missing a mate.
- **Over-defined**: two mates say the same thing (a gear with both a fastened mate to its shaft and its own revolute). It may still solve, but it hides mistakes: remove the duplicate.
- **Conflicting**: the mates cannot all be met. Thrivima refuses a mate that would cause this and says which part is held.

**Fixing.** Fix exactly one part per assembly: the frame everything hangs off. Fix ignores mates, so a fixed part never moves to meet them, and fixing several parts hides missing mates. Fasten the rest of the frame to the fixed part instead; it then follows when the frame moves or changes size.

**Limits and driving.** Limits are the real stops of a joint: a hinge's 0° to 110°, a slot's ends, a carriage's travel. Driving, dragging and animations all respect them, and a value outside them is refused. Drive every joint to both limits and check interference there: that is where designs fail.

Try it: [Planar, ball, pin slot and screw](lesson:asm-joint-types), [Revolute mates, limits and driving](lesson:asm-revolute), [Slider and cylindrical](lesson:asm-slider).
