Every mate in Thrivima joins two **connectors**. Understanding them is the difference between an assembly that survives design changes and one that falls apart after the first edit.

**What a connector is.** A frame on one part: an origin and three axes, red X, green Y and blue Z. A mate puts the second part's connector onto the first part's connector, then leaves free whatever the mate type allows. Z is the important axis: a revolute turns about it, a slider moves along it, a planar mate keeps the parts in its XY plane.

**Where a connector lands, by what you click.**

| You pick | Origin | Z axis |
|---|---|---|
| A flat face | the face's centre (or a corner, an edge's midpoint or a circle's centre on it, when you snap there) | out of the part, normal to the face |
| A round face (a hole's wall, a shaft) | on the axis, at the middle of the face | along the axis |
| A circular edge | the circle's centre | along the circle's axis |
| A straight edge | the edge's midpoint | along the edge |
| Numbers | any point you type, in the part's own coordinates | any direction you type |

Two faces mated face to face are turned to meet: the second connector is flipped so the faces touch rather than overlap.

**Adjusting a connector.** Instead of picking something else, adjust:

- **Offset** moves the connector along its own X, Y and Z, not the world's: look at its triad before you type. On a hinge edge with X pointing up, an offset of 0.5 mm in X lifts the lid clear of its seat.
- **Flip** reverses Z. Use it when a part lands upside down or a joint turns the wrong way. On a straight edge, Z runs whichever way the kernel made the edge, so check it and flip it on purpose.
- **X axis.** Give the connector an X direction when its turn about Z matters (a hinge, a part that must land square). Thrivima keeps it as a reference, so a design change cannot turn the part half a turn.
- **Angle** turns the second part about Z. Use it when a part lands rotated.
- A mate's own **offset** and **angle** do the same for the pair: a fastened cap moved 20 mm along the face, a carriage starting 30 mm along its rail.

Offsets and flips are numbers stored with the mate, so they stay exact. Dragging a part until it looks right is never as good.

**Connectors follow their geometry.** A connector made on a face or edge remembers what it was made from. When the part is rebuilt (a plate gets thicker, a hole moves), the connector is found again on the new geometry and the mated parts follow. A connector made by numbers stays at its numbers.

**What to reference so assemblies survive edits.**

- Reference the faces and edges that **define the function**: the face a lid closes on, the bore a pin goes through, the hinge edge. Those survive redesigns because they are what the design is for.
- Prefer **holes and round faces** for anything that turns or locates: their axis is exact and does not move when the part's outline changes.
- Avoid **fillet and chamfer faces**, edges of cosmetic features and faces that a later feature might split. Removing a fillet deletes the face and loses the connector.
- Avoid edges of a face that may grow: a connector at the midpoint of an edge moves when the edge gets longer. Snap to a hole, a corner that is meant to stay, or give numbers relative to the origin.
- Model parts so their **origin means something**: the centre of the mounting face, the axis of the shaft. Connectors by numbers are then short and stable.
- Name mates for what they are (Hinge, Lid on base): joints, poses and exports use the names.

**Checking.** After a design change, the Assistant's connector check reports each attached connector as ok, moved (followed to its geometry), or lost (its face or edge is gone). A lost connector keeps its last position until you pick it again.

Try it: [Connectors on edges and axes](lesson:asm-connectors).
