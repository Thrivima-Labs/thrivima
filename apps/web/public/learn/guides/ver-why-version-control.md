Every design team has seen the folder: `bracket_v3.step`, `bracket_v3_final.step`, `bracket_v3_final_JS_edits.step`, `bracket_USE_THIS.step`. Nobody is sure which one went to the supplier, which one has the fix for the hole that was too small, or whether the two "final" files differ at all. Version control replaces that folder with a record that answers those questions for you.

**What goes wrong with file copies.**

- **No single truth.** Two people copy the same file, each makes a change, and one of the changes is lost when the other saves over it. Nobody notices until a part comes back wrong.
- **No reasons.** A file name can say "v4" but not why v4 exists, who decided it, or what was wrong with v3.
- **No comparison.** To find what changed between two copies you open both and look. A moved hole or a radius of 0.5 mm instead of 5 mm is easy to miss by eye.
- **No safe experiments.** Trying an idea means another copy, and a week later nobody remembers which copy has the idea and which has the production design.
- **No link to manufacturing.** The file a supplier quoted and the file in the folder today drift apart, and a drawing can quietly describe a model that has since changed.

**What a version-controlled design gives you.** In Thrivima a document is never a file you save and copy. It is a model on a server that records every edit as it happens:

- **History**: each change, with who made it and when, on the branch where it was made. You can compare any point with now, restore it, or start a branch from it.
- **Versions**: points in the history you name ("V2, sent for quote"). A version never changes.
- **Branches**: separate lines of changes that start from another branch, so an idea can be tried without touching the design everyone else builds on.
- **Merges and design reviews**: the way a branch's changes come back, compared value by value and in 3D, with a record of who agreed.
- **Releases**: items pinned to a version with a part number and a revision letter, approved and then fixed for good.

**Why a parametric model suits it.** A STEP file is geometry: to compare two of them you compare shapes. A Thrivima Component is a list of features and values: a sketch, an extrude whose depth is `thickness`, a fillet whose radius is `corner_r`. A change is "thickness went from 6 mm to 8 mm", which a person can read and a merge can reason about. Two people changing different values never collide, and when they change the same value, Thrivima can say exactly which one and ask you to choose. See [Merging a parametric model, and conflicts](guide:ver-merging-conflicts).

**How this differs from file-based PDM.** Classic product data management (PDM) systems keep files in a vault and use check-out and check-in: one person locks a file, edits it, and checks in a new copy. That avoids lost edits by making everyone else wait, and it still stores whole files, so comparing and merging remain manual. In Thrivima several people edit the same document at once (each sees the others' changes live), undo takes back only your own edits, and work that must not disturb others goes on a branch instead of behind a lock.

**What it does not do for you.** Version control records decisions; it does not make them. It cannot tell a good change from a bad one, so reviews still need a person who looks. A branch nobody merges is just a forgotten copy with better bookkeeping. And a version is only useful if it is named when it matters: the moment a design leaves the team (for a quote, a print, a customer) is the moment to save one.

**Habits that pay off from the first day.**

- Save a named version whenever the design leaves your hands, and say why in its description.
- Put sizes people will discuss into variables: changes then read as values, not geometry.
- Try risky ideas on a branch; keep main as the design others can trust.
- Compare before you merge or release, in words and in 3D.

Start with the lesson [Save versions and compare them](lesson:ver-save-compare), then read [History, versions, branches and releases](guide:ver-history-versions-branches-releases).
