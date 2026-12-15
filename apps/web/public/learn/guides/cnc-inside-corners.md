Inside vertical corners are the most common reason a CNC part is quoted higher than it should be, or sent back for a redesign.

**The rule.** An inside vertical corner keeps the radius of the cutter that made it. So:

- The corner radius must be at least the radius of the tool that will cut it. Thrivima's check **Inside corner radius / cutter radius** is an error below 1.
- Give it about **1 mm more than the tool radius**. A tool that has to turn exactly a corner of its own radius suddenly has half its circumference in the cut, which chatters and leaves a mark; a slightly larger corner lets it sweep round. Harvey Tool advises slowing the feed 30 to 50 % in tight corners.
- Make the radius at least **one third of the pocket's depth** (Thrivima's warning **Inside corner radius / cavity depth**). A deeper pocket needs a longer tool, and a long thin tool deflects and breaks; a bigger radius lets the shop use a stiffer, larger one. A 12 mm deep pocket wants R5 or more, so an 8 mm tool can cut it quickly.
- Use **one radius** for all inside corners: every different radius can mean a tool change.

**Floors.** The corner between a wall and the floor of a pocket is a different matter: a flat end mill leaves it sharp, which is fine. If you want a radius there, make it 0.5 mm or 1 mm (ball or bull-nose tools exist in those sizes), or leave it sharp.

**When a part must fit in a sharp corner.** If a square part or a sheet has to sit fully into a pocket, a radius would stop it. Cut a **dog-bone** (a small circle drilled into the corner, centred on the diagonal) or a **T-bone** (the circle offset along one wall, which looks neater). The mating part then reaches the corner and the tool still leaves its radius.

**In Thrivima.** Add the radius as a [Fillet](tool:fillet) on the pocket's vertical edges, or draw it into the sketch. In a sketch, draw a circle at each corner and trim. The design check reads the actual corner radius of the model against the smallest end mill in the document's CAM tool library (6 mm when the document has none).
