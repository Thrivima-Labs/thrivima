Software teams settled long ago on a way of working that keeps the shared code healthy while many people change it: a protected main line, one short branch per change, a review before anything merges, and tagged releases. It carries over to mechanical design almost unchanged, and Thrivima is built around it.

**The shape of it.**

- **main** is the design everyone trusts. Drawings, assemblies in other documents, quotes and releases come from it.
- **Every change gets its own branch** from main, named after what it is for.
- **A design review** asks to merge the branch into main. A colleague checks it in words and in 3D, and approves or asks for changes.
- **The merge** brings the change to main as one step in its history.
- **A release** pins the merged design as the next revision when it is ready to make.

**Protect main.** In [Versions & history](cmd:panel.versions), right-click main and choose **Protect** (owners only). On a protected branch:

- changes are meant to arrive through design reviews;
- a review can merge into it only with at least one approval;
- a direct merge from the branch menu is refused for editors; owners and organisation admins can still merge directly, which is for emergencies, not for every day.

Protect main as soon as a second person works on the design. Working alone, there is nobody to approve, so leave it open and review your own branches before merging them: the comparison alone catches a surprising number of mistakes.

**Roles.** Each person's role on a document decides what they can do here.

| Role | Can do |
|---|---|
| Viewer | open the document, its versions, reviews and releases |
| Commenter | all that, plus comment, approve or request changes on reviews, approve or reject releases they are named on |
| Editor | all that, plus edit, make branches and versions, request reviews, merge (into an unprotected branch), create releases |
| Owner | all that, plus share, protect branches, delete branches, merge into a protected branch directly |

Reviewers and release approvers need at least commenter access: share the document with them first. Nobody can approve their own review, or approve a release they created.

**Branch names.** Name a branch after the change, with a prefix that says what kind it is:

- `eco-142-thicker-plate` for an engineering change order;
- `idea-cable-slot` for an experiment that may be dropped;
- `fix-hole-clearance` for a correction.

Keep to lowercase letters, digits and `-` so names read the same everywhere they appear. A good name tells a reviewer what to expect before they open anything.

**Keep branches small and short.** One decision per branch. A branch that changes the thickness, moves a hole and renames six features is hard to review and gets approved without a real look. The longer a branch lives, the more main moves under it and the more likely a conflict becomes; merge soon.

**The engineering change, step by step.** This is the workflow of the project lesson [An engineering change, start to finish](lesson:ver-team-project):

- A problem or request arrives as a change order (ECO-1: "plate flexes in the field").
- Make a branch from main for it: `eco-1-stiffer`.
- Make only the change the ECO asks for. Save a version on the branch if you will show it to anyone.
- Request a review into main. Say what changed, why, and whether the part still fits where the old one did.
- The reviewer checks the 3D and the list of changes, comments, and approves or requests changes.
- Merge. Check the model on main afterwards.
- Release the item as the next revision, naming the ECO in the notes.
- Delete the merged branch: its history, versions and review stay readable.

**When main moves while you work.** It will. If someone merged a change into main after your branch started, your review shows whether the two overlap. Changes to different values merge by themselves; the same value changed on both sides is a conflict you resolve in the review. See [Merging a parametric model, and conflicts](guide:ver-merging-conflicts).

**Working with people outside the team.** Suppliers and customers should work from released revisions, not from main: main changes daily. Export the files they need when you release, and label them with the part number and revision. A view-only link shows main as it is now, which is right for a quick look and wrong for anything that will be made.

**A checklist for the team lead.**

- Main is protected; at least one other person can approve.
- Every open branch has an owner and a purpose; stale ones are merged or deleted.
- Every release names its version, and its notes name the change order.
- Nobody exports production files from a branch.
