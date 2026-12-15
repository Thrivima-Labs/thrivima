A design review is a request to merge a branch, laid out so someone else can judge it: what changed in words, what it does in 3D, the discussion, and each reviewer's verdict. It is the software pull request applied to a model, and like a code review its value comes from a second pair of eyes before a mistake is built into stock, drawings and suppliers' quotes.

**Requesting a review.** On the branch, open Reviews on the right-hand rail and press **Request review** ([Request review](cmd:review.request)):

- **From** your branch **into** main (or another branch).
- **Title**: the change in a few words ("ECO-1: 8 mm plate").
- **Description**: what changed, why, and what you want checked. "Please check the web between slot and holes" gets a better review than no description.
- **Reviewers**: people with at least comment access to the document. They are notified.

One change per review. A reviewer can judge one slot properly in a few minutes; a branch with five unrelated changes gets a quick approval and no real look.

**The three tabs.**

- **Conversation**: the timeline (opened, comments, every verdict, merged or closed), a box to comment or give your verdict, and the merge box with its checks.
- **Changes**: conflicts to resolve first, then every change the merge brings: features added, removed or changed, parameters and variables with old and new values, assembly mates and instances, drawing sheets, BOM properties.
- **3D**: the target and the branch rebuilt side by side, with **View 3D changes** for the full comparison window.

**Reading the 3D diff.** Thrivima rebuilds both states on the exact kernel and compares the solids. Material that only the branch has is shown as added, material only the target has as removed, the rest as unchanged, and the legend gives each volume. Switch between **Overlay** (where it changed), **Side by side** (both designs as they are, cameras linked), **Before** and **After**. Point at a change in the list to highlight it. Things to look for:

- changes you did not expect from the description (a feature moved by a sketch edit elsewhere);
- material removed where a wall was already thin;
- a volume change far larger or smaller than the change suggests;
- faces a mating part touches: did any of them move?

**What a reviewer checks.**

- **Intent**: does the change do what the description says, and nothing else?
- **Numbers**: read the Changes list, not only the picture. A radius of 0.5 mm where 5 mm was meant looks almost the same in 3D.
- **Robustness**: are new values variables where they should be, are features named, will the model survive the next change?
- **Fit and function**: clearances, hole patterns, mating faces. If the part still fits where the old one fitted, it can be a new revision; if not, it needs a new part number (see [Releases, revisions and part numbers](guide:ver-releases-revisions)).
- **Manufacture**: can it still be made the same way? Design checks in the Component help (see the CNC and sheet-metal guides).

**Verdicts.** A reviewer answers with **Approve** or **Request changes**, each with an optional comment (a change request must say what to change). They can change their mind: every verdict is kept in the timeline, and the latest one counts. The author cannot approve their own review, and comments are open to anyone with comment access.

**The merge checks.** The merge box says what holds the merge back:

- **Conflicts**: each must have a chosen value (on the Changes tab).
- **Reviews**: reviewers still pending, or one who requested changes.
- **Protection**: a protected target needs at least one approval.
- **Nothing to merge**: the branches are already the same.

When only reviews hold it back, **Merge anyway** lets an editor go ahead after a warning; conflicts and protection can never be overridden. Use Merge anyway rarely and say why in the conversation: a reviewer on holiday is a reason, impatience is not.

**After the merge.** The review becomes Merged and keeps its record: who asked, who said what, who merged, and what the merge changed. Delete the merged branch from the merge box to keep the branch list short; its history stays readable. A review that should not go ahead can be **closed** (and reopened later); the branch is left as it is.

**Comment on the review, not elsewhere.** A decision explained in a chat is lost in a month. On the review, the reasoning stays with the change for good, and whoever finds this slot next year can read why it is there.

Practise it in [Request and complete a design review](lesson:ver-review); merging with conflicts through a review is in [Merge a branch, and resolve a conflict](lesson:ver-merge).
