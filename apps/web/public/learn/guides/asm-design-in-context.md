**Design in context** means designing a part against its neighbours as they sit in the assembly: a housing whose bore is the bearing's diameter, a cover that matches its base, a jaw that meets the other jaw. It is the most powerful way to keep interfaces right, and the easiest way to make an assembly fragile.

**What goes wrong in other tools.** Live cross-part links rebuild a part whenever its neighbour changes. Users report:

- **Cascades**: one change rebuilds a chain of parts, slowly, and some fail far from where the change was made.
- **Circular references**: part A sized from B, B positioned from A; the model never settles.
- **Opaque out-of-date markers** that say something changed but not what.
- **Surprise**: a part someone else owns changes because you edited yours.

**How Thrivima keeps it explicit.** Parts stay independent. Anything that crosses between parts is captured, frozen and reviewable.

- **Edit in context** opens a part's Component with the other instances around it as see-through ghosts, exactly where the assembly has them. [New part in context](cmd:assembly.newPartInContext) does the same for a new Component, at the assembly's origin.
- **Capturing.** When you click a ghost's face, edge or vertex (to sketch on it, project it, place a hole on it), its numbers (plane, line, circle with centre and radius, point) are copied into this Component as a reference. A sketch or feature then uses that copy, never the other part.
- **Frozen.** Rebuilding the part reads only the captured numbers. It never waits on the assembly, never loops through it, and rebuilds the same way every time, for everyone.
- **Update context.** When the assembly changes, the island at the top of the Component says the context is out of date. Press **Update context** and every reference is captured again; Thrivima tells you how many moved and whether any are gone. A lost reference keeps its last numbers until you pick it again.
- **Reviewable.** An update is one change in the history, with its own entry. In a branch it is merged and reviewed like any other edit, so nobody's part changes without a visible step.
- **Iterations keep them.** A new iteration of a part copies its captured contexts, so its references still resolve.

**Using it well.**

- **Take as few references as you can.** Each is a dependency someone must keep in mind. A cover needs the base's top face and two edges, not every edge.
- **Reference interfaces, not incidental geometry.** The face the cover sits on, the bearing's outside edge, the jaw's face. Never a fillet, a chamfer or an edge that a later feature might split.
- **Keep the direction one way.** Layout parts drive detail parts. If two parts would need each other, put the shared number in a variable or a layout part.
- **Do not link bought parts' sizes into tolerances.** Capture the bearing's edge for the nominal bore, then give the bore its fit as a tolerance.
- **Update deliberately.** After a layout change, open each in-context part, update, and check interference in the assembly.
- **Know when not to.** Parts reused in other products, or owned by a supplier, are designed bottom-up. Bring them in from another document, pinned to a version.

**Where the references live.** A Component can keep several contexts (one per assembly it was edited in). The island's menu lists them with their reference counts, shows or hides one, and deletes one that has no references left.

Try it: [Edit in context](lesson:asm-edit-in-context), [New part in context](lesson:asm-new-in-context), and the [vice project](lesson:asm-project-vice). See also [Top-down or bottom-up](guide:asm-top-down-bottom-up).
