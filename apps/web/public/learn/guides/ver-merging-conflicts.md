A merge brings the changes made on one branch into another. In Thrivima the branch you merge **into** (usually main) is called **ours**, and the branch you merge **from** is **theirs**. Understanding how a merge decides is what lets you trust it, and tells you what to check afterwards.

**Three states, not two.** Comparing only the two branches cannot tell who changed what: if main says 10 mm and the branch says 5 mm, which one moved? So a merge also looks at the **base**, the state both started from:

- where the branch was made from (the fork point recorded when the branch was created);
- or, if the two branches were merged before, the point of that last merge.

Then, for every value, the rule is simple:

| Base | ours (main) | theirs (branch) | Result |
|---|---|---|---|
| 6 mm | 6 mm | 8 mm | 8 mm: only the branch changed it |
| 6 mm | 10 mm | 6 mm | 10 mm: only main changed it |
| 6 mm | 8 mm | 8 mm | 8 mm: both made the same change |
| 6 mm | 10 mm | 5 mm | conflict: both changed it, differently |

This is a three-way merge, the same idea version control systems for software use, applied to a model instead of lines of text.

**Per value, not per file.** Thrivima merges at the level of single properties: each feature parameter, each variable, each configuration value, each feature's name and suppression, each assembly mate and instance, each drawing sheet and BOM property. So:

- one person changing the extrude depth and another the fillet radius never conflict;
- one person adding a hole while another adds a chamfer never conflict: both features arrive;
- two people changing the same variable to different values do.

OpenSCAD code is merged line by line, like text. Changes in different parts of the file merge; overlapping changes are a text conflict, shown with the conflicting lines marked so you can choose or rewrite.

**Kinds of conflict.**

- **Value conflict**: the same property changed differently on both sides. Choose main's value, the branch's value, or (where it makes sense) the original.
- **Text conflict**: overlapping edits to the same lines of an OpenSCAD file.
- **Delete and modify**: one side deleted something (a feature, a mate) that the other side changed. Choose to keep it deleted or to keep the changed one.

**Two ways to merge.**

- **Merge directly** from Versions & history (right-click the branch, Merge into main, or [Merge branch](cmd:branch.merge)) is quick. With no conflicts it just merges. With conflicts it asks first, and if you go ahead it keeps the branch's value everywhere the two disagree.
- **Merge through a design review** ([Request review](cmd:review.request)) lists each conflict on the review's **Changes** tab with both values (and the original) and lets you choose one by one. Merge stays off until every conflict has a choice, and the Changes list updates to show exactly what the merge will do.

Use the review whenever there is a conflict you have not already discussed: the choice is then recorded with the review, and so is who made it.

**How to choose.** A conflict is two people's decisions about the same value. Do not pick the newer one, or your own, by habit. Ask why each was made: a value from a test or a calculation outranks a guess; a value that something else depends on (a hole that must match a mating part) outranks one that does not. When neither is right, choose one and change it after the merge, then say so in the review.

**After the merge.** A merge lands as **one** change in the target's history ("Merged branch thin-plate into main"), so one undo takes it all back. The values are right by construction, but the model is rebuilt from them, and a combination nobody tried can still fail: a fillet too big for a thinner plate, a hole that now breaks through a wall, a sketch reference to an edge the other branch removed. Check after every merge:

- the feature list has no errors or warnings;
- the 3D looks as both changes intended;
- mass, critical dimensions and clearances in assemblies that use the part.

If something broke, fix it on main right away, or undo the merge and fix it on the branch.

**Keeping conflicts rare.** Merge often, keep branches short and small, put shared values in variables that one person owns, and talk before two people change the same thing. A conflict is not an error; it is the merge asking a question only a person can answer.

Practise both kinds in [Merge a branch, and resolve a conflict](lesson:ver-merge).
