**Count the directions.** List the directions a tool must come from to reach every face. Each direction is a setup on a 3-axis mill. In Thrivima, set them in Design checks (**access**: for example top and bottom) and the reach check shows what is left.

**Make one setup do most of the work.**
- Put features that must be accurate relative to each other (a bore and its bolt holes) on the same side: machined in one clamping, they line up to the machine's accuracy, not the re-clamping's.
- Avoid a single small feature on another side: it costs a whole setup.
- A part that is flat on one side can sit on that side in a vise and be finished from above in one go.

**Holding the part.**
- Most parts are held in a **vise**: they need two parallel faces to grip and enough height above the jaws.
- Shops start from **stock** a few millimetres bigger than the part (about 3 mm per side) and face it down. Thrivima's CAM setup has **stock to the side**, **above** and **below** for this.
- Thin plates are held with clamps, tabs or a vacuum table; tabs leave small marks to file off.
- Tall, thin features need support; keep them under about 4:1 height to width.

**3-axis or 5-axis?** A 5-axis machine tilts the part or the tool, reaching several sides and angled holes in one setup. The hour costs more, but for a part that would need four or five 3-axis setups, it is often cheaper overall and more accurate. For simple prismatic parts, 3-axis is cheapest.

**Work origin.** The CAM setup also sets the zero point (X0 Y0 Z0): usually the top centre or a top corner of the stock. Choose one the machinist can find easily with a probe or an edge finder, and put it on the setup sheet.
