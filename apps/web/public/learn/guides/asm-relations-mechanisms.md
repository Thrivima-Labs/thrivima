A mechanism is joints whose motions depend on each other. In Thrivima each joint is a mate, and a **relation** couples two of them so that driving one moves the other.

**Relations couple motions that already exist.** Each turning part needs its own revolute, each sliding part its own slider. Only then can a relation tie them together. A relation never replaces a mate.

**The four relations.**

| Relation | Couples | Its number | Example |
|---|---|---|---|
| Gear | two rotations | ratio: turns of the second per turn of the first | spur gears, pulleys and belts, sprockets and chain |
| Rack and pinion | a rotation and a slide | mm of slide per turn | rack and pinion; a lead screw driving a guided nut |
| Screw | the turn and the slide inside one cylindrical mate | pitch: mm per turn | a bolt in a tapped hole, a jack screw |
| Linear | two slides | ratio | a lever-free linkage, two carriages on one belt |

**Gear ratios.** The ratio is the first gear's teeth over the second's, which is the same as their pitch diameters: a 16-tooth pinion driving a 48-tooth gear is 16 / 48 = 0.333. External gears turn in **opposite** directions, so turn on Reverse. Belts, chains and gears with an idler between them turn the **same** way. Get the sign wrong and the animation shows teeth running through each other.

Model gears at their **pitch diameters** for layout: the centre distance is the sum of the pitch radii, (16 + 48) / 2 = 32 mm here with module 1. Place the axles by that number, never by eye.

**Rack and pinion.** One turn of the pinion moves the rack by the pinion's pitch circumference: π × d. A 40 mm pitch-diameter pinion moves its rack 125.66 mm per turn.

**Lead screws.** The **lead** is how far the nut moves per turn; the **pitch** is the distance between threads; lead = pitch × number of starts. A Tr8×8 screw (common on 3D printers) has a 2 mm pitch and 4 starts, so 8 mm of lead. Model it as:

- a revolute for the screw, a slider for the nut (something real must stop the nut turning), and a rack-and-pinion relation with the lead as mm per turn; or
- a cylindrical mate between a bolt and its tapped hole with a screw relation, when one part both turns and advances.

**Chains of relations.** Ratios multiply. Motor to screw at 1 : 3, screw to nut at 8 mm per turn: 2.67 mm per motor turn. Drive the input in the Joints panel and every coupled joint follows; its value is shown beside it.

**Belts and chains with geometry.** For a belt or chain that must be drawn and counted (length, number of links), use [Conveyor belt](cmd:assembly.conveyor) or [Chain on rail](cmd:assembly.chain): they lay the path over pulleys and couple everything on it.

**Checking a mechanism.**

- Drive the input to both ends of its travel and look at every coupled joint. Limits on any of them stop the whole chain.
- Check interference at both ends, and play an animation with live interference to catch clashes in between.
- If a relation cannot be met (both gears also fastened, say) Thrivima reports it instead of ignoring it.

Try it: [Gear and rack-and-pinion relations](lesson:asm-relations), [A geared lead screw](lesson:asm-gearbox).
