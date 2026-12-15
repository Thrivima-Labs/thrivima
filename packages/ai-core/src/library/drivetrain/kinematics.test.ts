import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  bodyTwist, DriveSim, driveGeometry, driveRig, integrate, limitSpeeds, poseAt, steered, wheelAt, wheelSpeeds, wrap,
  type BodyTwist, type DriveAssembly, type DriveGeometry, type M16,
} from "./kinematics";

const here = dirname(fileURLToPath(import.meta.url));
// Shared with crates/gc-assembly/tests/drive.rs.
const FIXTURE = JSON.parse(readFileSync(resolve(here, "../../../../../testdata/drive/mecanum_base.json"), "utf8")) as {
  assembly: DriveAssembly;
  expect: { wheelbase: number; track_width: number; radius: number; axes: number[][]; cases: { name: string; twist: BodyTwist; speeds: number[] }[] };
};

const near = (a: number, b: number, tol = 1e-9) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol * (1 + Math.abs(b)));
const speeds = (g: DriveGeometry, t: BodyTwist) => wheelSpeeds(g, t).map((c) => c.speed);

/** FL, FR, RL, RR at (±lx, ±ly), every axis +y; mecanum rollers in an X. */
function mecanum(lx = 150, ly = 200, r = 50): DriveGeometry {
  const at: [number, number][] = [[lx, ly], [lx, -ly], [-lx, ly], [-lx, -ly]];
  const g = [-45, 45, 45, -45];
  return { id: "d", kind: "mecanum", wheels: at.map((p, k) => wheelAt(["FL", "FR", "RL", "RR"][k], p, [0, 1, 0], r, g[k])), wheelbase: 2 * lx, track_width: 2 * ly, base_frame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
}
/** The textbook mecanum inverse kinematics. */
const textbook = (lx: number, ly: number, r: number, t: BodyTwist) => {
  const k = lx + ly;
  return [(t.vx - t.vy - k * t.omega) / r, (t.vx + t.vy + k * t.omega) / r, (t.vx + t.vy - k * t.omega) / r, (t.vx - t.vy + k * t.omega) / r];
};

describe("drive kinematics (mirror of gc-assembly drive.rs)", () => {
  it("reads the shared fixture like the solver does", () => {
    const g = driveGeometry(FIXTURE.assembly, "base");
    near(g.wheelbase, FIXTURE.expect.wheelbase);
    near(g.track_width, FIXTURE.expect.track_width);
    g.wheels.forEach((w, k) => {
      near(w.radius, FIXTURE.expect.radius);
      for (let i = 0; i < 3; i++) near(w.axis[i] + 1, FIXTURE.expect.axes[k][i] + 1);
    });
    for (const c of FIXTURE.expect.cases) {
      const s = speeds(g, c.twist);
      c.speeds.forEach((v, k) => near(s[k], v));
      const fk = bodyTwist(g, s);
      near(fk.vx + 1, c.twist.vx + 1, 1e-8);
      near(fk.vy + 1, c.twist.vy + 1, 1e-8);
      near(fk.omega + 1, c.twist.omega + 1, 1e-8);
    }
  });

  it("mecanum: forward, strafe and spin match the textbook", () => {
    const g = mecanum();
    for (const t of [{ vx: 500, vy: 0, omega: 0 }, { vx: 0, vy: 300, omega: 0 }, { vx: 0, vy: 0, omega: 1.5 }, { vx: 220, vy: -130, omega: 0.7 }]) {
      const s = speeds(g, t);
      textbook(150, 200, 50, t).forEach((v, k) => near(s[k], v));
    }
    const strafe = speeds(g, { vx: 0, vy: 300, omega: 0 });
    expect(strafe[0] < 0 && strafe[3] < 0 && strafe[1] > 0 && strafe[2] > 0).toBe(true);
  });

  it("differential: v = r(ωR + ωL)/2, ω = r(ωR − ωL)/W, and no sideways motion", () => {
    const g: DriveGeometry = { id: "d", kind: "differential", wheelbase: 0, track_width: 300, base_frame: [], wheels: [wheelAt("L", [0, 150], [0, 1, 0], 40), wheelAt("R", [0, -150], [0, -1, 0], 40)] };
    const s = speeds(g, { vx: 400, vy: 0, omega: 0.8 });
    near(s[0], (400 - 0.8 * 150) / 40);
    near(s[1], -(400 + 0.8 * 150) / 40);
    const fk = bodyTwist(g, s);
    near(fk.vx, 400, 1e-8);
    near(fk.omega, 0.8, 1e-8);
    expect(Math.abs(bodyTwist(g, speeds(g, { vx: 0, vy: 250, omega: 0 })).vy)).toBeLessThan(1e-9);
  });

  it("swerve: module angles atan2(vy + ωx, vx − ωy), never more than a quarter turn", () => {
    const at: [number, number][] = [[200, 200], [200, -200], [-200, 200], [-200, -200]];
    const g: DriveGeometry = { id: "d", kind: "swerve", wheelbase: 400, track_width: 400, base_frame: [], wheels: at.map((p) => steered(wheelAt("m", p, [0, 1, 0], 38), 0)) };
    const t = { vx: 300, vy: 100, omega: 0.5 };
    const c = wheelSpeeds(g, t);
    c.forEach((m, k) => {
      const [x, y] = at[k];
      near(m.heading!, Math.atan2(t.vy + t.omega * x, t.vx - t.omega * y));
      near(m.speed, Math.hypot(t.vx - t.omega * y, t.vy + t.omega * x) / 38);
    });
    const fk = bodyTwist(g, c.map((m) => m.speed), c.map((m) => m.heading!));
    near(fk.vx, 300, 1e-8);
    near(fk.vy, 100, 1e-8);
    near(fk.omega, 0.5, 1e-8);
    const back = wheelSpeeds(g, { vx: -400, vy: 0, omega: 0 });
    for (const m of back) {
      near(m.steer_delta! + 1, 1);
      near(m.speed, -400 / 38);
    }
  });

  it("omni kiwi: ω·r = sin θ·vx − cos θ·vy − R·ω for wheels on radial axes", () => {
    const R = 180;
    const g: DriveGeometry = {
      id: "d", kind: "omni", wheelbase: 0, track_width: 0, base_frame: [],
      wheels: [90, 210, 330].map((deg) => {
        const a = (deg * Math.PI) / 180;
        return wheelAt("w", [R * Math.cos(a), R * Math.sin(a)], [Math.cos(a), Math.sin(a), 0], 30, 90);
      }),
    };
    const t = { vx: 250, vy: -100, omega: 0.9 };
    const s = speeds(g, t);
    [90, 210, 330].forEach((deg, k) => {
      const a = (deg * Math.PI) / 180;
      near(s[k], (Math.sin(a) * t.vx - Math.cos(a) * t.vy - R * t.omega) / 30);
    });
    const fk = bodyTwist(g, s);
    near(fk.vx, 250, 1e-8);
    near(fk.vy, -100, 1e-8);
    near(fk.omega, 0.9, 1e-8);
  });

  it("motor limits scale every wheel alike", () => {
    const g = mecanum();
    for (const w of g.wheels) w.max_speed = 2 * Math.PI;
    const c = wheelSpeeds(g, { vx: 1000, vy: 500, omega: 0 });
    expect(limitSpeeds(g, c)).toBeLessThan(1);
    near(Math.max(...c.map((x) => Math.abs(x.speed))), 2 * Math.PI);
  });

  it("odometry integrates arcs exactly", () => {
    const w = Math.PI / 2;
    const p = integrate({ x: 0, y: 0, theta: 0 }, { vx: 1000 * w, vy: 0, omega: w }, 1);
    near(p.x, 1000);
    near(p.y, 1000);
    let q = { x: 0, y: 0, theta: 0 };
    for (let k = 0; k < 1000; k++) q = integrate(q, { vx: 1000 * w, vy: 0, omega: w }, 0.001);
    near(q.x, p.x, 1e-9);
    near(q.y, p.y, 1e-9);
  });

  it("the sim moves the robot rigidly and turns each wheel about its axis", () => {
    const rig = driveRig(FIXTURE.assembly, "base");
    const sim = new DriveSim(rig);
    for (let k = 0; k < 50; k++) sim.step({ vx: 500, vy: 0, omega: 0 }, 0.01);
    near(sim.pose.x, 250);
    const t = sim.transforms();
    near(t.chassis[3], 250);
    // FL (its spin axis −y) turned −5 rad about −y: +5 about +y, like the solver's drive_step.
    const fl0 = FIXTURE.assembly.instances.find((i) => i.id === "fl")!.transform, fl = t.fl;
    const rel = (a: M16, b: M16) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => b[i * 4] * a[j * 4] + b[i * 4 + 1] * a[j * 4 + 1] + b[i * 4 + 2] * a[j * 4 + 2]));
    const r = rel(fl0, fl);
    near(wrap(Math.atan2(r[0][2], r[2][2]) - 5) + 1, 1, 1e-9);
    near(fl[3], 150 + 250);
    // poseAt from scratch agrees.
    near(poseAt(rig, sim.pose, sim.spin).chassis[3], 250);
  });
});
