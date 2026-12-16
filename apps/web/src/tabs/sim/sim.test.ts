import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as THREE from "three";
import { unzipSync, strFromU8 } from "fflate";
import { compileAssemblyToMjcf, type SimCompileOutput, type SimComponentFeedback, type SimLinkFeedback, type SimProp } from "@graphicad/ai-core/src/sim";
import { SIM_TOOL_NAMES } from "@graphicad/ai-core/src/simTools";
import { FEA_COLLECTION } from "@graphicad/ai-core/src/fea";
import type { AssemblyData } from "@graphicad/ai-core/src/assembly";
import { RemoteSession, type SimWsIncoming } from "../../doc/session";
import type { Document } from "../../doc/types";
import type { OverlayContext } from "../../viewport/types";
import { SimFeedbackContent } from "../../partstudio/StudioStatus";
import { JointsPanel } from "../assembly/JointsPanel";
import { buildMjzZip, openInMuJoCoLive, SimWorkerClient, uint8ToBase64, type SimLiveFrame, type SimModelMeta } from "./simClient";
import {
  buildCreateSimTabOp,
  buildPartMaterialOp,
  buildSimFeaLoadOp,
  formatSimComponentStatus,
  mapAssemblySimJointPeaks,
  pickTopSimComponentLink,
} from "./simCadFeedback";
import { SimOverlayLayer } from "./SimOverlayLayer";
import { SimTelemetryChart } from "./SimTelemetryChart";
import { SimCollabPanel, type SimCollabState } from "./SimCollabPanel";

// ------------------------------------------------------------------ 1. .mjz archive & base64 helpers

describe("simClient .mjz archive & MuJoCo Live handoff", () => {
  const sampleCompiled: Pick<SimCompileOutput, "sceneXml" | "robotXml" | "meshFiles"> = {
    sceneXml: '<mujoco model="test_scene"><include file="robot.xml"/></mujoco>',
    robotXml: '<mujoco model="test"><worldbody/></mujoco>',
    meshFiles: {
      "link_1.stl": new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      "link_2.stl": new Uint8Array([9, 10, 11, 12]),
    },
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("packs scene.xml, robot.xml, and meshes/*.stl into a valid .mjz zip", () => {
    const zipBytes = buildMjzZip(sampleCompiled);
    expect(zipBytes.byteLength).toBeGreaterThan(40);
    const files = unzipSync(zipBytes);
    expect(Object.keys(files).sort()).toEqual([
      "meshes/link_1.stl",
      "meshes/link_2.stl",
      "robot.xml",
      "scene.xml",
    ]);
    expect(strFromU8(files["scene.xml"])).toBe(sampleCompiled.sceneXml);
    expect(strFromU8(files["robot.xml"])).toBe(sampleCompiled.robotXml);
    expect(Array.from(files["meshes/link_1.stl"])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Array.from(files["meshes/link_2.stl"])).toEqual([9, 10, 11, 12]);
  });

  it("encodes large binary buffers safely via chunked uint8ToBase64", () => {
    const big = new Uint8Array(96 * 1024);
    for (let i = 0; i < big.length; i++) big[i] = i & 0xff;
    const b64 = uint8ToBase64(big);
    const bin = atob(b64);
    expect(bin.length).toBe(big.length);
    expect(bin.charCodeAt(0)).toBe(0);
    expect(bin.charCodeAt(255)).toBe(255);
    expect(bin.charCodeAt(big.length - 1)).toBe((big.length - 1) & 0xff);
  });

  it("uploads base64 STL bundle to /api/sim/live-bundle and opens live_url", async () => {
    let postedBody: Record<string, unknown> | null = null;
    const opened: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        postedBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            bundle_id: "b123",
            live_url: "https://live.mujoco.org/?model=https%3A%2F%2Fcad.example%2Fb123%2Fscene.xml",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    vi.stubGlobal("window", {
      open: (url: string) => {
        opened.push(url);
        return null;
      },
    });

    const res = await openInMuJoCoLive(sampleCompiled, "arm_test");
    expect(res.mode).toBe("live");
    expect(opened).toEqual(["https://live.mujoco.org/?model=https%3A%2F%2Fcad.example%2Fb123%2Fscene.xml"]);
    const files = (postedBody as { files?: Record<string, string> } | null)?.files;
    expect(files?.["scene.xml"]).toBe(sampleCompiled.sceneXml);
    expect(files?.["robot.xml"]).toBe(sampleCompiled.robotXml);
    expect(files?.["meshes/link_1.stl"]).toBe(`base64:${uint8ToBase64(sampleCompiled.meshFiles["link_1.stl"])}`);
  });
});

// ------------------------------------------------------------------ 2. SimWorkerClient lifecycle & termination

describe("SimWorkerClient lifecycle", () => {
  it("routes load, live frames, control commands, runBatch, and terminates worker on dispose", async () => {
    const posted: unknown[] = [];
    let terminated = false;
    interface FakeWorkerShape {
      onmessage: ((ev: MessageEvent) => void) | null;
      onerror: ((ev: ErrorEvent) => void) | null;
      postMessage(msg: Record<string, unknown>): void;
      terminate(): void;
    }
    const fakeWorker: FakeWorkerShape = {
      onmessage: null,
      onerror: null,
      postMessage(msg: Record<string, unknown>) {
        posted.push(msg);
        if (msg.type === "load") {
          const meta: SimModelMeta = {
            nbody: 2,
            njnt: 1,
            nu: 1,
            nq: 1,
            nv: 1,
            nkey: 1,
            timestep: 0.002,
            bodyNames: ["world", "arm_link"],
            geomNames: ["floor", "arm_geom"],
            joints: [],
          };
          const frame: SimLiveFrame = {
            bodyPoses: new Float32Array(14),
            qpos: new Float32Array([0]),
            qvel: new Float32Array([0]),
            qfrc: new Float32Array([0]),
            ctrl: new Float32Array([0]),
            com: [0, 0, 0.1],
            contacts: [],
            simTime: 0,
            rtf: 1,
            playing: false,
            historyLen: 1,
            historyIdx: 0,
            diverged: false,
          };
          fakeWorker.onmessage?.({ data: { type: "loaded", id: msg.id, meta, frame } } as MessageEvent);
        } else if (msg.type === "runBatch") {
          fakeWorker.onmessage?.({
            data: {
              type: "batchResult",
              id: msg.id,
              result: {
                duration: msg.duration,
                steps: 500,
                diverged: false,
                joint_peaks: [],
                contacts: [],
                prop_displacements: [],
                stability: { max_base_tilt_deg: 0, tipped_over: false, min_com_z_mm: 50, final_com_mm: [0, 0, 50] },
                final_joints: {},
                telemetry: { t: [0, 1], joints: {}, total_contact_force_n: [0, 9.8], com_z_mm: [100, 50] },
              },
            },
          } as MessageEvent);
        }
      },
      terminate() {
        terminated = true;
      },
    };

    const client = new SimWorkerClient(() => fakeWorker as unknown as Worker);
    const seenFrames: SimLiveFrame[] = [];
    client.onFrame((f) => seenFrames.push(f));

    const emptyAsm: AssemblyData = { instances: {}, connectors: {}, mates: {}, relations: {}, groups: {}, explode_steps: {}, path_drives: {} };
    const prop: SimProp = { id: "p1", name: "Cube", shape: "box", size: [50, 50, 50], pos: [0, 0, 100], dynamic: true, mass_kg: 0.5 };
    const compiled = compileAssemblyToMjcf(emptyAsm, new Map(), { floor: true }, [prop], []);

    const loaded = await client.load(compiled, []);
    expect(loaded.meta.nbody).toBe(2);
    expect(seenFrames).toHaveLength(1);

    client.play();
    client.setSpeed(0.5);
    client.setCtrl(0, 1.2);
    client.setPerturb({ bodyIndex: 1, targetWorldM: [0.1, 0, 0.2] });
    client.seek(0);
    client.pause();
    client.reset();

    const batch = await client.runBatch({ duration: 1.0 });
    expect(batch.steps).toBe(500);
    expect(batch.diverged).toBe(false);

    client.dispose();
    expect(terminated).toBe(true);
    expect(posted.map((m) => (m as { type: string }).type)).toEqual([
      "load",
      "play",
      "setSpeed",
      "setCtrl",
      "setPerturb",
      "seek",
      "pause",
      "reset",
      "runBatch",
    ]);
  });
});

// ------------------------------------------------------------------ 3. Real MuJoCo 4.1 WASM physics smoke test

describe("MuJoCo 4.1 WASM physics integration", () => {
  it("compiles a dynamic prop scene via compileAssemblyToMjcf, simulates gravity drop, and reads contact force via DoubleBuffer", async () => {
    const loadMujoco = (await import("@mujoco/mujoco")).default;
    const mj = await loadMujoco();

    const emptyAsm: AssemblyData = { instances: {}, connectors: {}, mates: {}, relations: {}, groups: {}, explode_steps: {}, path_drives: {} };
    const cube: SimProp = {
      id: "cube1",
      name: "Drop Cube",
      shape: "box",
      size: [60, 60, 60],
      pos: [0, 0, 200],
      dynamic: true,
      mass_kg: 0.5,
    };
    const compiled = compileAssemblyToMjcf(emptyAsm, new Map(), { floor: true, gravity: [0, 0, -9.81], timestep: 0.002 }, [cube], []);

    try {
      mj.FS.mkdir("/sim_test");
    } catch {
      // exists
    }
    mj.FS.writeFile("/sim_test/scene.xml", compiled.runnableXml);

    const model = mj.MjModel.mj_loadXML("/sim_test/scene.xml");
    const data = new mj.MjData(model);
    const forceBuf = new mj.DoubleBuffer(6);

    try {
      if (model.nkey > 0) mj.mj_resetDataKeyframe(model, data, 0);
      mj.mj_forward(model, data);
      const startZ = (data.xpos as Float64Array)[1 * 3 + 2];
      expect(startZ).toBeCloseTo(0.2, 3);

      // Step 0.5 s so cube lands cleanly on z = 0 floor (center settles at ~0.03 m).
      for (let i = 0; i < 250; i++) mj.mj_step(model, data);
      const endZ = (data.xpos as Float64Array)[1 * 3 + 2];
      expect(endZ).toBeLessThan(0.06);
      expect(endZ).toBeGreaterThan(0.015);
      expect(data.ncon).toBeGreaterThan(0);

      let totalNormalForce = 0;
      for (let i = 0; i < data.ncon; i++) {
        mj.mj_contactForce(model, data, i, forceBuf);
        const f = forceBuf.GetView() as Float64Array;
        totalNormalForce += Math.max(0, f[0]);
      }
      // Settled 0.5 kg cube exerts ~4.9 N normal reaction force against floor.
      expect(totalNormalForce).toBeGreaterThan(2.0);
    } finally {
      forceBuf.delete();
      data.delete();
      model.delete();
    }
  });
});

// ------------------------------------------------------------------ 4. SimOverlayLayer 3D overlays

describe("SimOverlayLayer", () => {
  it("mounts floor, contacts, COM, perturb tether, and extra_geoms cleanly and disposes without leaking", () => {
    const scene = new THREE.Scene();
    let renders = 0;
    const ctx = {
      scene,
      camera: () => new THREE.PerspectiveCamera(),
      dom: {} as HTMLElement,
      render: () => {
        renders++;
      },
      worldPerPixel: () => 1,
      nav: {} as OverlayContext["nav"],
      project: () => ({ x: 0, y: 0, visible: true }),
      onCameraChange: () => () => {},
      createSketchLayer: () => ({}) as ReturnType<OverlayContext["createSketchLayer"]>,
    } satisfies OverlayContext;

    const layer = new SimOverlayLayer(ctx, "dark");
    expect(scene.children).toHaveLength(1);

    layer.setFloorVisible(true);
    layer.updateContacts(
      [{ pos: [0, 0, 0], normal: [0, 0, 1], force: 12.5, geomA: "floor", geomB: "cube_geom" }],
      true,
    );
    layer.updateCom([0.05, -0.02, 0.12], true);
    layer.updatePerturb([50, 0, 120], [80, 10, 150]);
    layer.updateExtraGeoms([
      { type: "sphere", pos: [0.1, 0, 0.2], size: 0.02, rgba: [0.2, 0.8, 0.6, 0.9] },
      { type: "box", pos: [0.2, 0, 0.1], size: [0.02, 0.02, 0.02] },
      { type: "arrow", pos: [0, 0, 0], to: [0.1, 0, 0.1] },
    ]);
    layer.setTheme("light");
    expect(renders).toBeGreaterThan(4);

    layer.dispose();
    expect(scene.children).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ 5. SimTelemetryChart & SimCollabPanel rendering

describe("SimTelemetryChart & SimCollabPanel", () => {
  it("renders SVG sparklines and saturation limits for telemetry data", () => {
    const html = renderToStaticMarkup(
      createElement(SimTelemetryChart, {
        caption: "Saved run",
        effortLimits: { "Shoulder": 10 },
        telemetry: {
          t: [0, 0.5, 1.0],
          joints: { Shoulder: { pos: [0, 20, 45], torque: [0.5, 6.2, 9.8] } },
          total_contact_force_n: [0, 4.9, 5.1],
          com_z_mm: [120, 118, 115],
        },
      }),
    );
    expect(html).toContain("Joint torque");
    expect(html).toContain("Contact force");
    expect(html).toContain("Center of mass Z");
    expect(html).toContain("Joint position");
    expect(html).toContain("limit 10.0");
    expect(html).toContain("<svg");
  });

  it("renders role pill, spectator count, queue, and copyable Python bridge CLI command", () => {
    const collab: SimCollabState = {
      role: "spectator",
      queuePosition: 0,
      controller: { client: 2, id: "u2", name: "PyBridge", color: "#0f0", is_bridge: true },
      queue: [{ client: 3, id: "u3", name: "Bob", color: "#00f", is_bridge: false }],
      spectators: [{ client: 4, id: "u4", name: "Carol", color: "#f0f", is_bridge: false, can_edit: true }],
      spectatorCount: 1,
      maxSpectators: 8,
      bridgeConnected: true,
      fullReason: null,
    };
    const html = renderToStaticMarkup(
      createElement(SimCollabPanel, {
        mode: "server",
        docId: "doc_42",
        tabId: "sim_1",
        branch: "main",
        canEdit: true,
        collab,
        cameraMode: "follow",
        onCameraModeChange: () => {},
        onRequestControl: () => {},
        onLeaveQueue: () => {},
        onReleaseControl: () => {},
        onStealControl: () => {},
        onMaxSpectatorsChange: () => {},
      }),
    );
    expect(html).toContain("Python Bridge Live");
    expect(html).toContain("1 / 8");
    expect(html).toContain("python -m graphicad.sim");
    expect(html).toContain("--doc doc_42");
    expect(html).toContain("--tab sim_1");
    expect(html).toContain("Bob");
  });
});

// ------------------------------------------------------------------ 6. RemoteSession sim_* WS channel

class SimFakeWebSocket {
  static readonly OPEN = 1;
  static instances: SimFakeWebSocket[] = [];
  readyState = SimFakeWebSocket.OPEN;
  binaryType = "";
  sent: string[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    SimFakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
}

describe("RemoteSession sim_* WS channel", () => {
  beforeEach(() => {
    SimFakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", SimFakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends sim_* messages and dispatches incoming sim_roles/sim_state without triggering doc subscribe()", async () => {
    const session = new RemoteSession("ws://example.test/sim", { id: "d1", name: "Doc", tabs: {} } as unknown as Document);
    const ws = SimFakeWebSocket.instances[0];
    let docEmits = 0;
    const received: SimWsIncoming[] = [];
    session.subscribe(() => {
      docEmits++;
    });
    session.onSimMessage((m) => received.push(m));

    ws.receive(
      JSON.stringify({
        t: "snapshot",
        seq: 1,
        client: 11,
        doc: { id: "d1", name: "Doc", tabs: {} },
        you: { id: "u1", name: "Alice", color: "#fff" },
        users: [],
        role: "owner",
      }),
    );
    await vi.waitFor(() => expect(session.status()).toBe("live"));
    expect(session.clientId()).toBe(11);

    const emitsAfterSnap = docEmits;
    expect(session.sendSim({ t: "sim_join", tab: "sim1" })).toBe(true);
    expect(JSON.parse(ws.sent.at(-1)!)).toEqual({ t: "sim_join", tab: "sim1" });

    ws.receive(
      JSON.stringify({
        t: "sim_roles",
        tab: "sim1",
        controller: { client: 11, id: "u1", name: "Alice", color: "#fff", is_bridge: false },
        queue: [],
        spectators: [],
        spectator_count: 0,
        max_spectators: 8,
        bridge_connected: false,
      }),
    );
    ws.receive(
      JSON.stringify({
        t: "sim_state",
        tab: "sim1",
        seq: 1,
        payload: { time: 0.25, playing: true, body_poses: [0, 0, 0, 1, 0, 0, 0] },
      }),
    );

    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received[0].t).toBe("sim_roles");
    expect(received[1].t).toBe("sim_state");
    // High-frequency sim frames MUST NOT re-render the entire document shell!
    expect(docEmits).toBe(emitsAfterSnap);

    session.close();
  });
});

// ------------------------------------------------------------------ 7. Bidirectional Closed-Loop CAD <-> Assembly <-> Sim UI helpers

describe("Closed-loop Simulation <-> Component <-> Assembly UI helpers", () => {
  const sampleLink: SimLinkFeedback = {
    body: "upper_arm",
    part_studio_tab: "ps_arm",
    part_id: "b_arm",
    part_name: "Upper Arm",
    instance_ids: ["i_arm"],
    mass_kg: 0.42,
    peak_contact_force_n: 18.5,
    contact_count: 14,
    adjacent_joints: [
      { joint: "Shoulder Pitch", peak_torque: 9.8, rated_effort: 10, saturated: true },
    ],
    warnings: ["Joint Shoulder Pitch saturated (9.8 N·m / 10 N·m)"],
  };

  it("includes the three closed-loop CAD tools in SIM_TOOL_NAMES", () => {
    expect(SIM_TOOL_NAMES).toContain("get_sim_cad_links");
    expect(SIM_TOOL_NAMES).toContain("sim_tune_cad_variable");
    expect(SIM_TOOL_NAMES).toContain("sync_sim_load_to_fea");
  });

  it("buildSimFeaLoadOp writes peak contact force or joint reaction force onto top planar face in collections.fea", () => {
    const body = {
      positions: new Float32Array([0, 0, 0, 200, 0, 0, 0, 40, 20]),
      faceInfo: [
        { ref: "face:bottom", start: 0, count: 2, type: "plane", origin: [100, 20, 0] as [number, number, number], area: 8000 },
        { ref: "face:top", start: 2, count: 2, type: "plane", origin: [100, 20, 20] as [number, number, number], area: 8000 },
        { ref: "face:hole", start: 4, count: 2, type: "cylinder", origin: [100, 20, 25] as [number, number, number], area: 200 },
      ],
    };

    const contactLoad = buildSimFeaLoadOp({ simTabId: "sim1", runId: "run1", link: sampleLink, body });
    expect(contactLoad.forceSource).toBe("peak_contact_force");
    expect(contactLoad.forceN).toBe(18.5);
    expect(contactLoad.faces).toEqual(["face:top"]);
    expect(contactLoad.op).toMatchObject({
      op: "set_entry",
      tab: "ps_arm",
      collection: FEA_COLLECTION,
      id: "sim_load_upper_arm",
    });
    expect(contactLoad.entry.force_n).toBe(18.5);
    expect(contactLoad.entry.sim_source).toMatchObject({
      sim_tab: "sim1",
      run_id: "run1",
      body: "upper_arm",
      source: "peak_contact_force",
    });

    // Zero contact force -> converts peak joint torque via half-span lever arm (200 mm / 2 = 0.1 m)
    const torqueLink: SimLinkFeedback = { ...sampleLink, peak_contact_force_n: 0 };
    const torqueLoad = buildSimFeaLoadOp({ simTabId: "sim1", runId: "run2", link: torqueLink, body });
    expect(torqueLoad.forceSource).toBe("joint_torque_reaction");
    expect(torqueLoad.forceN).toBeCloseTo(98, 1);

    // Neither contact nor torque -> gravity weight fallback
    const weightLink: SimLinkFeedback = { ...sampleLink, peak_contact_force_n: 0, adjacent_joints: [] };
    const weightLoad = buildSimFeaLoadOp({ simTabId: "sim1", runId: null, link: weightLink, body: null });
    expect(weightLoad.forceSource).toBe("gravity_weight");
    expect(weightLoad.forceN).toBeCloseTo(0.42 * 9.81, 2);
  });

  it("buildPartMaterialOp preserves part color/name and clears old density/infill overrides", () => {
    const doc = {
      id: "d1",
      name: "Robot",
      tabs: {
        ps_arm: {
          id: "ps_arm",
          name: "Arm",
          order: "a",
          kind: {
            type: "part_studio",
            variables: {},
            features: {},
            collections: {
              parts: {
                b_arm: { name: "Upper Arm", color: [0.2, 0.4, 0.8], material: "PLA", density: 0.62, infill: 50 },
              },
            },
          },
        },
      },
    } as unknown as Document;

    const op = buildPartMaterialOp(doc, "ps_arm", "b_arm", "Aluminium 6061");
    expect(op).toEqual({
      op: "set_entry",
      tab: "ps_arm",
      collection: "parts",
      id: "b_arm",
      value: { name: "Upper Arm", color: [0.2, 0.4, 0.8], material: "Aluminium 6061" },
    });
  });

  it("mapAssemblySimJointPeaks maps MJCF joint peaks onto Assembly mate ids", () => {
    const mapped = mapAssemblySimJointPeaks(
      [
        {
          simTabId: "sim1",
          simTabName: "Simulation 1",
          runId: "r1",
          timestamp: 100,
          stale: true,
          diverged: false,
          tippedOver: false,
          maxContactForceN: 12,
          contactCount: 4,
          jointPeaks: [
            { joint: "shoulder_pitch", mode: "position", peak_torque: 9.8, peak_speed: 1, min_pos: 0, max_pos: 1, rated_effort: 10, saturated: true },
            { joint: "Elbow", mode: "position", peak_torque: 2.4, peak_speed: 1, min_pos: 0, max_pos: 1, rated_effort: 10, saturated: false },
          ],
        },
      ],
      [
        { id: "m1", name: "Shoulder Pitch" },
        { id: "m2", name: "Elbow" },
      ],
    );
    expect(mapped.m1).toMatchObject({ peak_torque: 9.8, saturated: true, simTabId: "sim1", stale: true });
    expect(mapped.m2).toMatchObject({ peak_torque: 2.4, saturated: false, simTabId: "sim1", stale: true });
  });

  it("formatSimComponentStatus, pickTopSimComponentLink, and SimFeedbackContent render Component status and popover cleanly", () => {
    const fb: SimComponentFeedback = {
      simTabId: "sim1",
      simTabName: "Drop Test",
      assemblyTabId: "asm1",
      assemblyTabName: "Arm Assembly",
      runId: "run1",
      timestamp: 123,
      stale: false,
      diverged: false,
      tippedOver: false,
      links: [sampleLink],
      maxContactForceN: 18.5,
      maxJointTorqueNm: 9.8,
      saturatedJoints: ["Shoulder Pitch"],
    };

    expect(formatSimComponentStatus([])).toBeNull();
    expect(formatSimComponentStatus([fb])).toMatchObject({
      label: "Sim saturated · 18.5 N · 9.8 N·m",
      tone: "warning",
    });
    expect(formatSimComponentStatus([{ ...fb, saturatedJoints: [] }])).toMatchObject({
      label: "Sim: 18.5 N · 9.8 N·m",
      tone: "success",
    });
    expect(formatSimComponentStatus([{ ...fb, saturatedJoints: [], stale: true }])).toMatchObject({
      label: "Sim stale · 18.5 N · 9.8 N·m",
      tone: "warning",
    });
    expect(pickTopSimComponentLink([fb])?.link.body).toBe("upper_arm");

    const html = renderToStaticMarkup(
      createElement(SimFeedbackContent, {
        feedback: [fb],
        onOpenTab: () => {},
        onTransferToFea: () => {},
      }),
    );
    expect(html).toContain("Drop Test");
    expect(html).toContain("Arm Assembly");
    expect(html).toContain("Open Assembly");
    expect(html).toContain("Open Simulation");
    expect(html).toContain("18.5 N");
    expect(html).toContain("9.80 N·m (saturated)");
    expect(html).toContain("Transfer peak load to FEA");
  });

  it("buildCreateSimTabOp creates a sim tab linked to the assembly with floating_base matching mobile drive", () => {
    const doc = {
      id: "d1",
      name: "Rover",
      tabs: { asm1: { id: "asm1", name: "Rover Assembly", order: "a", kind: { type: "assembly", collections: {} } } },
    } as unknown as Document;

    const created = buildCreateSimTabOp(doc, "asm1", true, (a) => (a ? `${a}1` : "a"));
    expect(created.op.op).toBe("create_tab");
    if (created.op.op === "create_tab") {
      expect(created.op.tab.kind.type).toBe("sim");
      if (created.op.tab.kind.type === "sim") {
        expect(created.op.tab.kind.collections.config?.main).toMatchObject({
          assembly_tab: "asm1",
          floating_base: true,
        });
      }
    }
  });

  it("JointsPanel renders clickable simulation peak torque badges including saturated state", () => {
    const html = renderToStaticMarkup(
      createElement(JointsPanel, {
        joints: [
          {
            mate: {
              id: "m1",
              name: "Shoulder",
              kind: "revolute",
              a: "c1",
              b: "c2",
              offset: [0, 0, 0],
              angle_offset: 0,
              flip: false,
              limits: [],
              suppressed: false,
            },
            value: 15,
            rotation: true,
            min: -90,
            max: 90,
            atLimit: false,
          },
        ],
        poses: [],
        editReason: null,
        playing: null,
        onDrive: () => {},
        onCommit: () => {},
        onEditLimits: () => {},
        onSavePose: () => {},
        onGoTo: () => {},
        onPlayAll: () => {},
        onStop: () => {},
        onUpdatePose: () => {},
        onRenamePose: () => {},
        onDeletePose: () => {},
        missing: () => 0,
        simJointPeaks: {
          m1: { peak_torque: 9.8, rated_effort: 10, saturated: true, simTabId: "sim1", stale: false },
        },
        onOpenSim: () => {},
      }),
    );
    expect(html).toContain("Sat! 9.8 N·m");
    expect(html).toContain("dt-joint-sim-badge");
  });
});
