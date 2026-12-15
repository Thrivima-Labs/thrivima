As assemblies grow you need ways to group parts, reuse groups, and try alternatives without copying everything. Thrivima has four, each for a different job.

**Sub-assemblies.** An assembly inserted into another assembly: one instance that moves as one body, with its own mates kept inside it.

- Use one for a unit with its own identity: something built, bought, tested or reused as one (a wheel, a gearbox, a motor with its bracket).
- Change the sub-assembly and every instance of it changes. The BOM shows it as an indented line with its parts under it (Structured), or dissolves it into its parts (Parts only).
- Mate it by its own faces and its children's connectors, like a part.
- Edit in context on a sub-assembly opens its own assembly tab (or its document) to change it there.
- An assembly cannot contain itself, directly or through others: Thrivima refuses the insert and shows the chain.

**Rigid groups.** Several instances in the same assembly that keep their current relative positions and move as one body, with no mates between them.

- Quicker than fastening every pair, and exactly what a robot export reads as one link. [Group into links](cmd:assembly.groupLinks) proposes groups from what touches.
- Place the members first: a group freezes the gap between them as it is, and warns about a member that touches no other.
- Members are not checked against each other for interference. Dissolving a group leaves the parts where they are.

**Which one?** A fastened mate is an interface you may want to change (an offset, a flip). A rigid group is "these are one body for motion". A sub-assembly is "this is a thing with its own name and BOM line".

**Parts from another document.** Insert from another document links a part or an assembly from a library or a supplier document. Pinned to a version it never changes until you update the link; following the workspace it shows the latest. Pin anything you release. Changes made there reach this assembly only through that update.

**Iterations.** Another design of the same part, made with [New iteration](cmd:assembly.newIteration):

- The part's Component is copied as a new tab ("Bracket · B") with the same feature ids, so the part keeps its identity: mates, the BOM row and drawings carry over when an instance switches to it.
- In the Iterations & variants panel, hover an iteration or configuration to **try it on**: it is drawn in place with the old shape outlined and a fit badge (clashes with neighbours, mates that no longer hold). Trying writes nothing; choosing it is one change.
- Use iterations for ideas that may be dead ends, without a branch and without copies named final2.

**Variants.** A variant is a named build: which iteration and configuration each instance uses, and which are suppressed.

- [Save parts as a variant](cmd:assembly.variant.save) records the assembly as it is. Use variant switches every part in one step that Undo reverses exactly.
- [Manage variants](cmd:assembly.variant.manage) shows the matrix: parts down, variants across.
- [Compare](cmd:assembly.variant.compare) shows another variant in place with the differing parts outlined (or hold B to blink).
- Downstream tabs (BOM, drawings, exports) read plain instances, so they always show the active variant.

**Configurations, iterations, variants, versions.** A configuration is one design with different values, all valid (a size family). An iteration is a different design of a part. A variant is a choice of one per part. A version freezes the whole document. Try ideas as iterations, keep build choices as variants, save a version when one is chosen.

Try it: [Rigid groups and sub-assemblies](lesson:asm-rigid-sub), [Iterations and variants](lesson:asm-variants), [Bring parts in](lesson:asm-bring-in).
