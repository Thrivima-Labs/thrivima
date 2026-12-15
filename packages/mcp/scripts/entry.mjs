// Entry of the published bundle (scripts/build.mjs). In the repository the
// MCP server loads the web app's link proposer and robot builder by path at
// run time; the package has no apps/web beside it, so they are bundled here.
import { provideWebModules } from "../src/docTools.ts";
import { provideMassModules } from "../src/massTools.ts";
import { main } from "../src/main.ts";
import * as proposeLinks from "../../../apps/web/src/tabs/assembly/proposeLinks.ts";
import * as urdf from "../../../apps/web/src/tabs/assembly/urdf.ts";
import * as massReport from "../../../apps/web/src/massprops/report.ts";
import * as massRigid from "../../../apps/web/src/massprops/rigid.ts";
import * as massStability from "../../../apps/web/src/massprops/stability.ts";
import * as massMesh from "../../../apps/web/src/massprops/mesh.ts";
import { provideMotionModules } from "../src/motionTools.ts";
import * as motionStudy from "../../../apps/web/src/tabs/assembly/motion/study.ts";
import * as motionMass from "../../../apps/web/src/tabs/assembly/motion/mass.ts";

provideWebModules({ proposeLinks, urdf });
provideMassModules({ report: massReport, rigid: massRigid, stability: massStability, mesh: massMesh });
provideMotionModules({ study: motionStudy, mass: motionMass });
await main(process.argv.slice(2));
