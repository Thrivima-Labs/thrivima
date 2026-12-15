A **lathe** spins the part and moves a still tool along it. It makes round parts (shafts, pins, bushings, knobs, spacers) faster and more accurately than a mill.

**Design a turned part as a revolve.** In Thrivima, sketch half the profile on a plane through the axis and use [Revolve](tool:revolve). Everything should be round about one axis; flats, cross-holes and slots need a mill (or a lathe with **live tooling**).

**Typical limits** (Protolabs' turning service, a useful guide):
- Diameter 4 to 100 mm, length up to about 229 mm.
- Walls at least 0.5 mm; no diameter below about 0.76 mm.
- Outside grooves at least 1.2 mm wide (0.5 mm in aluminium and brass); inside grooves are harder and often not offered.
- Holes along the axis at least 1 mm; holes across it at least 2 mm, and only parallel or perpendicular to the axis.
- Default tolerance ±0.13 mm; outside corners get a small chamfer.

**Good practice.**
- Long thin shafts bend under the tool: support them (tailstock) or keep length under about 8 to 10 times the diameter.
- Give grooves and shoulders a small radius where the tool's tip can follow it.
- Put a chamfer on every end: it removes the burr and helps assembly.
