/** Guides (their text is in public/learn/guides/<id>.md, fetched when read) for the "versions" track (Version control and reviews); guides/index.ts combines them. */
import type { Guide } from "../content";

const SRC = {
  vcs: { title: "Wikipedia: Version control", url: "https://en.wikipedia.org/wiki/Version_control" },
  pdm: { title: "Wikipedia: Product data management", url: "https://en.wikipedia.org/wiki/Product_data_management" },
  gitBranch: { title: "Pro Git: Basic branching and merging", url: "https://git-scm.com/book/en/v2/Git-Branching-Basic-Branching-and-Merging" },
  gitFlows: { title: "Pro Git: Branching workflows", url: "https://git-scm.com/book/en/v2/Git-Branching-Branching-Workflows" },
  merge: { title: "Wikipedia: Merge (version control)", url: "https://en.wikipedia.org/wiki/Merge_(version_control)" },
  featureBranch: { title: "Atlassian: Feature branch workflow", url: "https://www.atlassian.com/git/tutorials/comparing-workflows/feature-branch-workflow" },
  protectedBranches: { title: "GitHub Docs: About protected branches", url: "https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches" },
  prReviews: { title: "GitHub Docs: About pull request reviews", url: "https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/about-pull-request-reviews" },
  codeReview: { title: "Wikipedia: Code review", url: "https://en.wikipedia.org/wiki/Code_review" },
  eco: { title: "Wikipedia: Engineering change order", url: "https://en.wikipedia.org/wiki/Engineering_change_order" },
  y1435: { title: "ASME Y14.35: Revision of engineering drawings and associated documents", url: "https://www.asme.org/codes-standards/find-codes-standards/y14-35-revision-engineering-drawings-associated-documents" },
  partNumber: { title: "Wikipedia: Part number", url: "https://en.wikipedia.org/wiki/Part_number" },
};

export const GUIDES: Guide[] = [
  {
    id: "ver-why-version-control",
    title: "Why version control for CAD",
    minutes: 5,
    tags: ["version control", "history", "versions", "branches", "file copies", "PDM"],
    track: "versions",
    sources: [SRC.vcs, SRC.pdm],
  },
  {
    id: "ver-history-versions-branches-releases",
    title: "History, versions, branches and releases",
    minutes: 6,
    tags: ["history", "versions", "branches", "releases", "restore", "compare"],
    track: "versions",
    sources: [SRC.gitBranch, SRC.vcs],
  },
  {
    id: "ver-team-workflow",
    title: "A team workflow: main, branches, reviews, releases",
    minutes: 6,
    tags: ["workflow", "team", "protected branch", "feature branch", "review", "ECO", "roles"],
    track: "versions",
    sources: [SRC.featureBranch, SRC.gitFlows, SRC.protectedBranches, SRC.eco],
  },
  {
    id: "ver-merging-conflicts",
    title: "Merging a parametric model, and conflicts",
    minutes: 6,
    tags: ["merge", "conflict", "three-way merge", "base", "ours", "theirs", "resolve"],
    track: "versions",
    sources: [SRC.merge, SRC.gitBranch],
  },
  {
    id: "ver-design-reviews",
    title: "Design reviews: the 3D diff, approvals and what to check",
    minutes: 6,
    tags: ["design review", "review", "approve", "request changes", "3D diff", "visual diff", "merge"],
    track: "versions",
    sources: [SRC.prReviews, SRC.codeReview, SRC.protectedBranches],
  },
  {
    id: "ver-releases-revisions",
    title: "Releases, revisions and part numbers",
    minutes: 7,
    tags: ["release", "revision", "part number", "obsolete", "approval", "ECO", "form fit function"],
    track: "versions",
    sources: [SRC.y1435, SRC.partNumber, SRC.eco],
  },
];
