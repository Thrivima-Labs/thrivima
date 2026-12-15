Thrivima keeps four kinds of record about a design. They answer different questions, and using the right one for each job is most of what good version control is.

| Record | What it is | Made by | Can it change? | The question it answers |
|---|---|---|---|---|
| History | every edit on a branch, in order | Thrivima, automatically | no, it only grows | What happened, and who did it? |
| Version | a named point on a branch | you, when it matters | never | Which design did we mean? |
| Branch | a separate line of changes from a starting point | you, for an idea or a change | yes, it is where work happens | Where can I work without disturbing others? |
| Release | items of a version with part numbers and revisions, approved | you, then the approvers | no, except its state (released, obsolete) | What is approved to make? |

**History.** Every edit, from a changed dimension to a merge, is an entry in the branch's history with a plain description ("Set Plate depth to thickness", "Merged branch stiffer into main"), the author and the time. Open it in [Versions & history](cmd:panel.versions). Right-click any change to:

- **Compare with current**: what has changed since then.
- **Restore to this change**: make the branch look as it did right after it, as one new change.
- **Branch from this change**: start a branch at that point.

Undo works on your own edits only. If a colleague changed the fillet while you changed the sketch, your undo takes back your sketch change and leaves their fillet alone. Undo is for the last few seconds of your own work; restore and compare are for everything else.

**Versions.** Press **Save version** in the Versions header ([Save version](cmd:version.save)), name it and describe it. A version is a snapshot of the whole document: every Component, assembly, drawing and BOM together, so a drawing and the model it shows can never disagree inside one version. Save one when a design leaves the team: sent for a quote, printed for a test, shown at a design review, released. Name versions so they sort and read well (V1, V2, or "Quote 2026-03"), and use the description for why.

Click a version to open it read-only: its feature list and its geometry rebuilt at that point, with **Compare with main**, **Branch from here** and **Restore on main**. Restoring changes the branch to match the version as one change, named "Restored V1" in the history; it does not delete anything, and undo takes it back.

**Branches.** A new document has one branch, **main**. Make another from the branch menu in the header ([New branch](cmd:branch.create)): name it and you are on it. The branch starts as a copy of where it came from and then has its own history, its own versions and its own undo. Switch between branches from the same menu; the header always shows which branch you are on.

Use a branch when a change:

- might not work out (an experiment);
- will take more than a sitting, and others need main stable meanwhile;
- should be checked by someone else before it counts (a review);
- is an engineering change that will become a new revision.

Changes on a branch reach main only when the branch is **merged**, directly or through a design review. See [Merging a parametric model, and conflicts](guide:ver-merging-conflicts) and [Design reviews](guide:ver-design-reviews).

**Releases.** A release takes items of a version (a whole Component, or single parts of it), gives each a part number and the next revision letter, and sends it to the people who must approve it. Once released, "part TH-1001 revision B" means exactly that geometry for good. See [Releases, revisions and part numbers](guide:ver-releases-revisions).

**Choosing between restore, branch and undo.**

- You made a slip a moment ago: **undo**.
- The design went the wrong way over the last hour or day, and main should go back: **save a version of where you are**, then **restore** the good version. Both states stay on record.
- You want to keep working on the abandoned idea without disturbing main: **branch from** its version.
- You only want to see what was different: **compare**. Comparing never changes anything.

**Comparing.** Every comparison is shown two ways. In words: the features, parameters, variables, OpenSCAD lines, assembly mates and instances, drawing sheets and BOM properties that differ, each with its old and new value. In 3D: **View 3D changes** rebuilds both states and shows added and removed material in colour with their volumes, as an overlay, side by side, or before and after. The words tell you what someone did; the 3D tells you what it does to the part.

Practise all of this in [Save versions and compare them](lesson:ver-save-compare), [Go back to an earlier version safely](lesson:ver-restore) and [Branch to try an idea](lesson:ver-branch).
