import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { loadWasm } from "../../testing/wasmHost";
import type { Document } from "../../types";
import { withPlanned, type PlanContext } from "../plan";
import { DriveSim, driveGeometry, driveRig, wheelSpeeds, type DriveAssembly, type M16 } from "./kinematics";
import { planMobileBase, type BaseParams } from "./mobileBase";

function emptyDoc(): Document {
  return { id: "doc1", name: "Robot", tabs: { asm: { id: "asm", name: "Assembly 1", order: "W", kind: { type: "assembly", collections: {} } } } };
}
function ctxFor(doc: Document): PlanContext {
  let n = 0;
  return { doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V") };
}
/** The assembly's collections as the solver and the kinematics read them. */
type Asm = Omit<DriveAssembly, "instances"> & { instances: { id: string; name: string; fixed: boolean; transform: M16 }[] };
function assemblyOf(doc: Document, tab: string): Asm {
  const c = (doc.tabs[tab].kind as { collections: Record<string, Record<string, unknown>> }).collections;
  const list = <T>(k: string) => Object.values(c[k] ?? {}) as T[];
  return { instances: list("instances"), connectors: list("connectors"), mates: list("mates"), groups: list("groups"), drives: list("drives") };
}
function build(params: Partial<BaseParams>) {
  const doc = emptyDoc();
  const plan = planMobileBase(ctxFor(doc), "asm", { kind: "mecanum", wheelDiameter: 100, wheelbase: 400, trackWidth: 450, motor: "pg36", ratio: 19.2, ...params });
  const after = withPlanned(doc, plan.ops);
  return { plan, doc: after, asm: assemblyOf(after, plan.tabId) };
}
interface Solve { status: string; max_residual: number; dof: number; transforms: Record<string, M16>; mates: { id: string; status: string }[] }
const solve = (asm: unknown) => JSON.parse(gc.assembly_solve(JSON.stringify(asm))) as Solve;
const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol);

beforeAll(() => loadWasm());

describe("mobile base configurator plan", () => {
  it("builds a mecanum base the solver accepts as built, with one DOF per wheel", () => {
    const { plan, asm } = build({});
    // Plate, then per wheel: bracket, motor, 4 face screws, bearing, 2 flange screws, hub, wheel, 4 hub screws.
    expect(asm.instances).toHaveLength(1 + 4 * 15);
    expect(asm.instances.filter((i) => i.fixed).map((i) => i.name)).toEqual(["Base plate"]);
    expect(asm.mates).toHaveLength(4);
    expect(asm.groups).toHaveLength(5);
    expect(plan.summary.wheels).toBe(4);
    const r = solve(asm);
    expect(r.max_residual).toBeLessThan(1e-6);
    expect(r.mates.every((m) => m.status === "satisfied")).toBe(true);
    expect(r.dof).toBe(4);
    // Nothing moves: the plan placed every part where its mates and groups put it.
    for (const i of asm.instances) for (let k = 0; k < 12; k++) near(r.transforms[i.id][k], i.transform[k], 1e-6);
  });

  it("the drive reads the wheelbase, track width and radius back from the transforms", () => {
    const { plan, asm } = build({});
    const g = driveGeometry(asm, plan.driveId);
    near(g.wheelbase, 400);
    near(g.track_width, 450);
    for (const w of g.wheels) near(w.radius, 50);
    // Pure forward: every wheel rolls forward at v/r (left wheels spin about +y, right about −y).
    const fwd = wheelSpeeds(g, { vx: 500, vy: 0, omega: 0 });
    g.wheels.forEach((w, k) => near(fwd[k].speed * Math.sign(w.axis[1]), 10));
    // Strafe left: FL and RR back, FR and RL forward (rollers in an X).
    const left = wheelSpeeds(g, { vx: 0, vy: 300, omega: 0 }).map((c, k) => c.speed * Math.sign(g.wheels[k].axis[1]));
    expect(g.wheels.map((w) => w.name)).toEqual(["FL", "FR", "RL", "RR"]);
    expect(left.map(Math.sign)).toEqual([-1, 1, 1, -1]);
  });

  it("the drive sim moves the whole robot and keeps the wheels on their axes", () => {
    const { plan, asm } = build({});
    const sim = new DriveSim(driveRig(asm, plan.driveId));
    for (let k = 0; k < 100; k++) sim.step({ vx: 400, vy: 0, omega: 0 }, 0.01);
    near(sim.pose.x, 400, 1e-9);
    const moved = { ...asm, instances: asm.instances.map((i) => ({ ...i, transform: sim.transforms()[i.id] ?? i.transform })) };
    const r = solve(moved);
    expect(r.max_residual).toBeLessThan(1e-6);
    const plate = asm.instances.find((i) => i.name === "Base plate")!;
    near(r.transforms[plate.id][3], 400, 1e-6);
  });

  it("builds every drive type", () => {
    const cases: [Partial<BaseParams>, number, string][] = [
      [{ kind: "differential", wheel: "traction" }, 4, "Traction wheel Ø100 × 30"],
      [{ kind: "differential", wheel: "pneumatic", wheelDiameter: 200, wheelbase: 500, trackWidth: 520 }, 4, "Pneumatic wheel 8″ (Ø203 × 50)"],
      [{ kind: "omni", omniWheels: 3, trackWidth: 420 }, 3, "Omni wheel Ø100"],
      [{ kind: "omni", omniWheels: 4, wheelbase: 360, trackWidth: 360 }, 4, "Omni wheel Ø100"],
      [{ kind: "swerve", wheel: "traction", wheelbase: 450, trackWidth: 450 }, 4, "Traction wheel Ø100 × 30"],
      [{ kind: "tank", wheelDiameter: 100, wheelbase: 500, trackWidth: 480, trackPitch: 25 }, 4, "Track sprocket"],
    ];
    for (const [params, wheels, wheel] of cases) {
      const { plan, asm } = build(params);
      expect(plan.summary.wheels, params.kind).toBe(wheels);
      expect(plan.summary.wheel, params.kind).toContain(wheel);
      const r = solve(asm);
      expect(r.max_residual, `${params.kind} ${params.wheel ?? ""}`).toBeLessThan(1e-6);
      const g = driveGeometry(asm, plan.driveId);
      // The base can do what its kind says, and forward kinematics undo inverse kinematics.
      const sim = new DriveSim(driveRig(asm, plan.driveId));
      sim.step({ vx: 300, vy: 200, omega: 0.4 }, 0.5);
      near(sim.twist.vx, 300, 1e-6);
      near(sim.twist.omega, 0.4, 1e-6);
      near(sim.twist.vy, params.kind === "differential" || params.kind === "tank" ? 0 : 200, 1e-6);
      if (params.kind === "omni" && params.omniWheels === 3) for (const w of g.wheels) near(Math.hypot(w.position[0], w.position[1]), 210, 1e-6);
      if (params.kind === "swerve") {
        expect(g.wheels.every((w) => w.steer)).toBe(true);
        expect(r.dof).toBe(8);
      }
      if (params.kind === "tank") {
        // The sprockets roll on their pitch radius (rounded to a micrometre); the axles stand above it by the link's half thickness and grouser.
        for (const w of g.wheels) near(w.radius, 25 / (2 * Math.sin(Math.PI / 12)), 1e-3);
        for (const w of g.wheels) near(w.height - w.radius, 3 + 4, 1e-3);
      }
    }
  });

  it("snaps sizes and says so", () => {
    const { plan } = build({ wheelDiameter: 110, ratio: 20 });
    expect(plan.summary.wheelDiameter).toBe(100);
    expect(plan.notes.join(" ")).toMatch(/Ø100.*nearest Ø110/);
    expect(plan.notes.join(" ")).toMatch(/19\.2:1/);
    const tank = build({ kind: "tank", wheelbase: 500, trackWidth: 480 }).plan;
    expect(tank.notes.join(" ")).toMatch(/links close each track/);
  });

  it("refuses a track too narrow for the motors, with the width it needs", () => {
    expect(() => build({ trackWidth: 200 })).toThrow(/track width must be at least \d+ mm/);
  });

  it("reuses library tabs: four wheels of a hand are one part in two configurations at most", () => {
    const { doc } = build({});
    const tabs = Object.values(doc.tabs).filter((t) => t.kind.type === "part_studio").map((t) => t.name).sort();
    expect(tabs).toEqual(["Gearmotor L-bracket", "Hub adapter", "ISO 4762 M3 socket head cap screw", "ISO 4762 M4 socket head cap screw", "Mecanum wheel (left)", "Mecanum wheel (right)", "Robot base plate", "36 mm planetary gearmotor", "Deep-groove ball bearing"].sort());
  });
});
