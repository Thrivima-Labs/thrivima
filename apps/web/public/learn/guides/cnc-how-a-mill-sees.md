A milling machine removes material with a spinning round cutter. Almost every CNC design rule follows from two facts: **the tool is round**, and on a 3-axis machine **it only comes from above**.

**The tool is round.** An end mill is a cylinder with cutting edges on its side and its tip. It can cut a straight wall and a flat floor, but where two walls meet inside a pocket it leaves a radius equal to its own radius. A sharp inside vertical corner cannot be milled at all; see [Inside corners](guide:cnc-inside-corners).

**It comes from above.** On a 3-axis mill the tool stays vertical and moves in X, Y and Z. It can reach every face it can see looking straight down. Faces on the sides of a pocket that lean outward (undercuts), holes on the side of the part, and faces underneath need the part to be turned over and clamped again: a new **setup**.

**Setups cost time.** Each setup means unclamping, cleaning, re-clamping and finding zero again: 15 to 30 minutes of a machinist's time, and a chance to misalign the features cut in one setup with those cut in another. Aim for one setup; two (top and bottom) is common; more than three or four is a sign to redesign or pay for 5-axis.

**What the machine is good at.**
- Flat faces, straight walls, pockets with radiused corners, round holes, chamfers and fillets on outside edges.
- Features all facing the same way.
- Depths that are modest compared with the tool's diameter (see [Cavity depth and reach](guide:cnc-depth-walls)).

**What it is bad at.**
- Sharp inside corners, deep narrow slots, thin tall walls, undercuts, and holes that are not round or not perpendicular to a face it can reach.
- Large freeform surfaces: possible with 3D finishing passes, but slow, and the finish shows the stepover.

**Check it in Thrivima.** Open [Design checks](cmd:panel.dfm) and set the part's process to CNC milling. The checks read the real model: inside corner radius against the cutter and the pocket depth, how deep a tool must reach, wall thickness, hole depth, tapped holes, and **area the tool cannot reach** from the setup directions (by default from above and below). Each issue is highlighted on the model with the rule and its source.
