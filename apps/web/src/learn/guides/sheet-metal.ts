/** Guides (their text is in public/learn/guides/<id>.md, fetched when read) for the "sheet-metal" track; guides/index.ts combines them. */
import type { Guide } from "../content";

const SRC = {
  plRadii: { title: "Protolabs: The basics of bend radii in sheet metal", url: "https://www.protolabs.com/resources/design-tips/the-basics-of-bend-radii-in-sheet-metal/" },
  plGuide: { title: "Protolabs: Sheet metal fabrication design guidelines", url: "https://www.protolabs.com/services/sheet-metal-fabrication/design-guidelines/" },
  plRelief: { title: "Protolabs: Bend relief in sheet metal", url: "https://www.protolabs.com/resources/blog/bend-relief/" },
  fictiv: { title: "Fictiv: Sheet metal design guide", url: "https://blog.fictiv.com/specifications/sheet-metal" },
  fab6061: { title: "The Fabricator: Press brake bending 6061 with the 20 % rule", url: "https://www.thefabricator.com/thefabricator/article/bending/formable-aluminum-press-brake-bending-6061-with-the-20-rule" },
  fabK: { title: "The Fabricator: Dialing in the K-factor", url: "https://www.thefabricator.com/thefabricator/blog/bending/dialing-in-the-k-factor-for-bending-sheet-metal-parts" },
  swK: { title: "SOLIDWORKS Help: K-factor", url: "https://help.solidworks.com/2022/English/SolidWorks/sldworks/c_K_Factor.htm" },
  swBA: { title: "SOLIDWORKS Help: Bend allowance and bend deduction", url: "https://help.solidworks.com/2013/English/SolidWorks/sldworks/c_Bend_Allowance_and_Bend_Deduction.htm" },
  scsBend: { title: "SendCutSend: Bending guidelines", url: "https://sendcutsend.com/guidelines/bending/" },
  scsSmall: { title: "SendCutSend: Designing and laser cutting small parts", url: "https://sendcutsend.com/blog/best-practices-for-designing-and-laser-cutting-small-parts/" },
  xomGuide: { title: "Xometry: Sheet metal fabrication design guide", url: "https://www.xometry.com/resources/design-guides/design-guide-sheet-metal-fabrication/" },
  xomLaser: { title: "Xometry: Laser cutting design rules", url: "https://www.xometry.com/resources/sheet/laser-cutting-rules/" },
};

export const GUIDES: Guide[] = [
  {
    id: "sheet-metal-fundamentals",
    title: "Sheet-metal fundamentals: thickness, radius and K-factor",
    minutes: 9,
    tags: ["sheet metal", "k-factor", "bend allowance", "bend deduction", "gauge"],
    track: "sheet-metal",
    sources: [SRC.plRadii, SRC.fictiv, SRC.fab6061, SRC.fabK, SRC.swK, SRC.swBA],
  },
  {
    id: "sheet-metal-flanges-corners",
    title: "Flanges and corners",
    minutes: 7,
    tags: ["sheet metal", "flange", "corner", "mitre"],
    track: "sheet-metal",
    sources: [SRC.plGuide, SRC.scsBend, SRC.fictiv],
  },
  {
    id: "sheet-metal-reliefs",
    title: "Bend and corner reliefs: why parts tear",
    minutes: 5,
    tags: ["sheet metal", "relief", "tear", "corner relief"],
    track: "sheet-metal",
    sources: [SRC.plRelief, SRC.plGuide, SRC.xomGuide],
  },
  {
    id: "sheet-metal-hems-jogs-bends",
    title: "Hems, jogs and sketched bends",
    minutes: 6,
    tags: ["sheet metal", "hem", "jog", "sketched bend", "offset"],
    track: "sheet-metal",
    sources: [SRC.xomGuide, SRC.plGuide, SRC.fictiv],
  },
  {
    id: "sheet-metal-flat-dxf",
    title: "Flat patterns and DXF for laser shops",
    minutes: 6,
    tags: ["sheet metal", "flat pattern", "dxf", "laser", "kerf", "export"],
    track: "sheet-metal",
    sources: [SRC.xomLaser, SRC.scsSmall, SRC.scsBend, SRC.plGuide],
  },
  {
    id: "sheet-metal-design-rules",
    title: "Sheet-metal design rules: a checklist",
    minutes: 8,
    tags: ["sheet metal", "dfm", "design rules", "holes", "tolerances", "pem", "countersink"],
    track: "sheet-metal",
    sources: [SRC.plGuide, SRC.plRadii, SRC.plRelief, SRC.scsBend, SRC.scsSmall, SRC.xomGuide, SRC.xomLaser, SRC.fictiv],
  },
  {
    id: "sheet-metal-cost",
    title: "What drives sheet-metal cost",
    minutes: 5,
    tags: ["sheet metal", "cost", "quote", "nesting", "finish"],
    track: "sheet-metal",
    sources: [SRC.plGuide, SRC.xomGuide, SRC.fictiv, SRC.scsBend],
  },
];
