/** Guides (their text is in public/learn/guides/<id>.md, fetched when read) for the "sculpt" track; guides/index.ts combines them. */
import type { Guide } from "../content";

const SRC = {
  ffd: { title: "Sederberg and Parry (1986): Free-form deformation of solid geometric models, SIGGRAPH", url: "https://doi.org/10.1145/15886.15903" },
  zebra: { title: "Rhino 8 help: Zebra (what stripes show for G0, G1 and G2)", url: "https://docs.mcneel.com/rhino/8/help/en-us/commands/zebra.htm" },
  kong: { title: "Kong and Lowe (2005): Optimal cylindrical handle diameter for grip force tasks, Int J Ind Ergon 35(6)", url: "https://stacks.cdc.gov/view/cdc/197408" },
  ansur: { title: "NC State Ergonomics Center: Anthropometric data for U.S. adults (from Gordon et al., 2012 ANSUR II)", url: "https://ergocenter.ncsu.edu/wp-content/uploads/sites/358/2026/02/01-Anthropometry-Summary-Tables.pdf" },
  calosha: { title: "Cal/OSHA and NIOSH: Easy Ergonomics, selecting non-powered hand tools", url: "https://www.dir.ca.gov/dosh/dosh_publications/handtools5.html" },
  formlabs: { title: "Formlabs: Minimum wall thickness for 3D printing", url: "https://formlabs.com/blog/minimum-wall-thickness-3d-printing/" },
  hubsFdm: { title: "Hubs: How to design parts for FDM 3D printing (overhangs)", url: "https://www.hubs.com/knowledge-base/how-design-parts-fdm-3d-printing/" },
};

export const GUIDES: Guide[] = [
  {
    id: "sculpt-vs-parametric",
    title: "Sculpting or parametric modelling: when to use each",
    minutes: 6,
    tags: ["sculpt", "deform", "freeform", "organic", "parametric", "b-rep", "nurbs", "face cage", "body cage"],
    track: "sculpt",
    sources: [SRC.ffd],
  },
  {
    id: "sculpt-cages-lattices",
    title: "How cages and lattices work: points, falloff and continuity",
    minutes: 8,
    tags: ["sculpt", "deform", "face cage", "lattice", "ffd", "falloff", "g0", "g1", "g2", "continuity", "zebra", "refit tolerance"],
    track: "sculpt",
    sources: [SRC.ffd, SRC.zebra],
  },
  {
    id: "sculpt-editable",
    title: "Symmetry and keeping sculpts editable",
    minutes: 6,
    tags: ["sculpt", "deform", "symmetry", "mirror", "variables", "design intent", "feature order"],
    track: "sculpt",
  },
  {
    id: "sculpt-ergonomics",
    title: "Ergonomic design basics: hands, grips and handles",
    minutes: 6,
    tags: ["ergonomics", "grip", "handle", "hand size", "anthropometrics", "palm swell", "mouse"],
    track: "sculpt",
    sources: [SRC.kong, SRC.ansur, SRC.calosha],
  },
  {
    id: "sculpt-quality",
    title: "Checking a sculpted surface before manufacture",
    minutes: 7,
    tags: ["surface quality", "zebra", "curvature", "continuity", "thickness", "3d printing", "deform", "analysis"],
    track: "sculpt",
    sources: [SRC.zebra, SRC.formlabs, SRC.hubsFdm],
  },
];
