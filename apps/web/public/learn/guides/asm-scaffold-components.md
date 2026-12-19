A product grows tabs fast: a frame, a wheel, plates, brackets, an assembly. If each Component types its own copy of the shared sizes and hole patterns, the copies drift apart, and the model breaks as it grows. A Scaffold Component fixes that: it holds the shared geometry once, and every part takes it from there.

**Why.** One source of truth for the sizes and hole patterns several parts share. Change the wheel diameter or the number of bolts in one place and every part that uses them rebuilds to match, so the holes still line up. The assembly then only shows the parts together: it does not decide where their holes go.

**Map the hierarchy first.** Before modelling, sketch the data flow on paper or a whiteboard. It is far easier to plan it than to untangle a model later.

1. [Document variables](cmd:panel.docVariables): the driving numbers (diameter, width, bolt count).
2. The top Scaffold: a Component with only the shared sketches and reference bodies those numbers drive.
3. Sub-Scaffolds, if a sub-system needs its own shared layout (a frame, a hub).
4. Part Components: the real parts, each built from the nearest Scaffold.
5. Assemblies, then drawings.

All the tabs are one design, not separate projects.

**Three rules for the data flow.**

| Rule | What it means |
|---|---|
| Down only | Information flows from variables to Scaffolds to parts, never back up. A Scaffold never reads a part. |
| No sideways links | One part Component never derives from another part Component. If two parts must agree, the shared geometry belongs in their Scaffold. |
| No skipped levels | Take data from the nearest Scaffold. If a part needs a top-level size, pass it down through the sub-Scaffold. |

**Step by step.**

1. Put the driving sizes in [Document variables](cmd:panel.docVariables).
2. Make a Component for the shared geometry. Open the **Relationships** view, select the Component and choose **Mark as Scaffold**.
3. Sketch the shared geometry in it, driven by the variables: the outline, the hole positions, the bolt circle. Keep it minimal: only what parts below need.
4. In each part Component, start with a [Derived](cmd:feature.derived) feature that brings in the Scaffold's sketches (Derived → Sketches) or its bodies.
5. Model the part in place, in world coordinates: extrude from the derived sketch regions, cut the holes from its points, sketch on derived faces.
6. When the derived bodies have done their job, add [Remove parts](cmd:feature.remove_parts) and pick them. Features above it keep their geometry; the part's result no longer contains the scaffold.
7. Insert the parts into the assembly without moving them: they land where they were modelled, already aligned.

**Check it.** Open the [Relationships](cmd:view.relationships) view (the button in the Document navigator header, or Ctrl+Shift+G).

- Pick a variable to see every Component and assembly it rebuilds.
- A red dashed link breaks one of the three rules. Fix it by moving the shared geometry into the Scaffold, or waive it with a reason if it is deliberate.
- A pinned link to another document turns amber when a newer version exists; update it from the link.

See also [Top-down or bottom-up](guide:asm-top-down-bottom-up), [the Scaffold Components lesson](lesson:asm-scaffold-components) and the [top-down vice project](lesson:asm-project-vice).
