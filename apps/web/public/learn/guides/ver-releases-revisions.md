A version is for the design team: a snapshot you can go back to. A **release** is for everyone else: purchasing, production, suppliers, customers. It says "this item, at this revision, is approved to make", and that statement must never change underneath them.

**What a release is in Thrivima.** A release pins one immutable version and lists **items** from it: a whole Component (or other tab), or single parts of a Component. Each item gets:

- a **part number**, free text such as `TH-1001`, that names the item for stores and purchasing;
- a **revision**, the next letter for that item unless you type one (A, then B, and so on).

It also has a title, notes, and optionally **approvers**: people with comment access who must sign it off. Create one in Releases ([New release](cmd:release.create)), or right-click a version and choose **Release this version**. The form can save a new version of the branch for you, or release an existing one.

**States.**

| State | Means | Next |
|---|---|---|
| Waiting for approval | sent to its approvers | approved when every approver approves; rejected if any rejects |
| Approved | everyone approved | released at once (the default), or when the author presses Release |
| Released | official: make this | obsolete, when it must no longer be made |
| Rejected | an approver said no, with a reason | nothing; its revision letters are free again |
| Obsolete | no longer to be made | stays in the history for traceability |

A release with no approvers is approved as soon as it is created. Nothing else about a release can change after creation: not its items, not its revisions, not its version. Every action on it is recorded with who did it and when.

**Revision or new part number?** The rule most companies follow is **form, fit and function**. If the changed part is still interchangeable with the old one (it fits the same places, works the same way, and old and new can be mixed in stock), it is a new **revision** of the same part number. If it is not (a hole pattern moved, a mating face changed, it now needs a different screw), it is a **new part number**, because an old part and a new part in the same bin would be a mistake waiting to happen.

- Plate thickened from 6 to 8 mm, same holes, still fits: revision B.
- Hole pattern changed from 56 to 60 mm: new part number.
- A drawing note corrected, geometry unchanged: a revision of the drawing; many companies also revise the part so the two stay in step.

**Revision letters.** Thrivima counts revisions per item: A, B, … Z, then AA, AB, and so on. You can type a revision instead (letters, digits, `.`, `-` and `_`), for example `01` or `P1` for a prototype, as long as that item has not used it. Many companies follow ASME Y14.35, which leaves out the letters I, O, Q, S, X and Z because they are easily mistaken for digits; if yours does, type the revision yourself when the next letter would be one of those. Some also use numbers for prototypes and letters from the first production release.

**Part numbers.** Keep them simple and unique. "Intelligent" numbers that encode material, size or project (`AL-PLT-80x50-6`) become wrong the moment the part changes and the code no longer fits; a plain sequence (`TH-1001`) never does. Put the description in the part's name and properties, not in the number. When you release the next revision, Thrivima suggests the item's last part number, so revisions of one part stay under one number.

**Approvers.** Name the people who must sign off: typically the design lead, and someone from production or quality. They are notified, see the release with its items and version, and approve or reject it (a rejection must say why). With **Release as soon as everyone approves** turned off, you release it yourself once approved: useful when the release date is a decision of its own.

**Manufacturability check.** If a Component declares its manufacturing process, the release form runs its design checks before the release is created: errors can block the release, warnings must be confirmed, and the report is kept with the release.

**Obsolete.** Releasing revision B does not make A obsolete. Leave A released when parts made to A are still fine to use. Mark it obsolete when it must no longer be made or used, for example because A is unsafe or will not fit the new assembly. Drawings and BOMs then show it as obsolete. Obsoleting cannot be undone; the release and its version stay in the history, so a part found on a shelf can always be traced to its exact geometry.

**Seeing the history of a part.** In Releases, **By part** lists each item's revisions in order, marks the current one, and links each revision to its release. This is the view to give purchasing: which revision to order today, and what came before.

**Releases and change orders.** In most companies a release follows a change order (an ECO or ECN) that says what is changing and why. Name the change order in the release's notes and in the branch and review that made the change, so the trail from "why" to "what" to "approved" is complete. The project lesson [An engineering change, start to finish](lesson:ver-team-project) walks through it; [Release a design with a revision](lesson:ver-release) practises the release form itself.
