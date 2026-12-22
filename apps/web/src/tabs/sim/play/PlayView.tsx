/**
 * The "Try it" view of a simulation that has a scene: push the model along, watch its gears on a stand, take hold of
 * a part and drag it. Loaded only when a scene is opened, and with a MuJoCo worker of its own, so the studio's
 * recording, controls and undo know nothing of the play.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Cog, Hand, RotateCcw, Scan, SlidersHorizontal, X } from "lucide-react";
import type { SimCompileOutput, SimConfig, SimProgram, SimProp, SimScene } from "@graphicad/ai-core/src/sim";
import { phrase } from "../../../i18n";
import { Button, friendlyError, Spinner } from "../../../ui";
import type { ViewBody } from "../../../viewport/types";
import { spinFor } from "../handForces";
import { SimWorkerClient, type SimLiveFrame, type SimModelMeta } from "../simClient";
import { PlayStage } from "./stage";
import "./play.css";

export interface PlayViewProps {
  scene: SimScene;
  config: SimConfig;
  props: SimProp[];
  programs: SimProgram[];
  /** The model's drawn parts, by instance id. */
  bodies: readonly ViewBody[];
  compile(config: SimConfig, props: SimProp[]): SimCompileOutput | null;
  /** To the studio, where the scene is edited. */
  onClose(): void;
}

type Mode = "floor" | "gears";

/** A tap on the button still pushes for this long, or it would hardly move. */
const SHORTEST_PUSH_MS = 700;
/** How often the readouts change. */
const READOUT_MS = 100;

export default function PlayView({ scene, config, props, programs, bodies, compile, onClose }: PlayViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<PlayStage | null>(null);
  const client = useRef<SimWorkerClient | null>(null);
  const loaded = useRef<{ meta: SimModelMeta; compiled: SimCompileOutput } | null>(null);
  const [mode, setMode] = useState<Mode>("floor");
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const [spinning, setSpinning] = useState(true);
  const [readout, setReadout] = useState({ speed: 0, turns: 0 });

  const compiled = useMemo(
    () => (mode === "gears" ? compile({ ...config, floating_base: false, floor: false, unmated_mode: "fixed" }, []) : compile({ ...config, floating_base: true, floor: true }, props)),
    [mode, compile, config, props],
  );
  const spinMate = scene.spin_joint;
  const canSpin = !!compiled?.jointMap.some((j) => j.mateId === spinMate && j.kind !== "fixed");

  // The stage and the worker live as long as the view; models are loaded into them.
  const onFrame = useRef<(f: SimLiveFrame) => void>(() => {});
  useEffect(() => {
    let made: PlayStage;
    try {
      made = new PlayStage(host.current!);
    } catch (e) {
      setError(friendlyError(e));
      setState("failed");
      return;
    }
    const sim = new SimWorkerClient();
    stage.current = made;
    client.current = sim;
    if (import.meta.env.DEV) (window as { __gcPlayStage?: PlayStage }).__gcPlayStage = made;
    const offFrame = sim.onFrame((f) => onFrame.current(f));
    const offError = sim.onError((e) => {
      setError(friendlyError(new Error(e)));
      setState("failed");
    });
    return () => {
      offFrame();
      offError();
      sim.dispose();
      made.dispose();
      stage.current = client.current = null;
    };
  }, []);

  useEffect(() => {
    const at = stage.current, sim = client.current;
    if (!at || !sim) return;
    if (!compiled) {
      setError("This scene has nothing to simulate yet.");
      setState("failed");
      return;
    }
    let live = true;
    loaded.current = null;
    setState("loading");
    setError(null);
    setReadout({ speed: 0, turns: 0 });
    at.load({ bodies, bodyMap: compiled.bodyMap, props, theme: scene.theme, forward: scene.forward, stand: mode === "gears", seeThrough: scene.see_through ?? [] });
    sim.load(compiled, programs).then(
      ({ meta, frame }) => {
        if (!live) return;
        loaded.current = { meta, compiled };
        at.setPoses(frame.bodyPoses, meta.bodyNames);
        setState("ready");
        sim.play();
      },
      (e) => {
        if (!live) return;
        setError(friendlyError(e));
        setState("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [compiled, bodies, props, programs, scene, mode]);

  // Turning the mechanism is on from the start: someone who asked to watch the gears wants them moving.
  useEffect(() => {
    const now = loaded.current;
    if (state !== "ready" || !now) return;
    const speed = ((scene.spin_rpm ?? 40) * 2 * Math.PI) / 60;
    client.current?.setSpin(mode === "gears" && spinning && spinMate ? spinFor(now.compiled.jointMap, now.meta.joints, spinMate, speed) : null);
  }, [state, mode, spinning, spinMate, scene.spin_rpm]);

  // Poses go straight to the stage; React hears of the readouts ten times a second.
  const track = useRef({ t: 0, x: 0, y: 0, shown: 0 });
  onFrame.current = (f) => {
    const now = loaded.current;
    if (!now) return;
    stage.current?.setPoses(f.bodyPoses, now.meta.bodyNames);
    if (f.diverged) {
      setError("The model came apart. Restart to try again.");
      return;
    }
    const wall = performance.now();
    if (wall - track.current.shown < READOUT_MS) return;
    const root = now.meta.bodyNames.indexOf(now.compiled.bodyMap.find((b) => !b.isProp)?.bodyName ?? "");
    const x = f.bodyPoses[root * 7], y = f.bodyPoses[root * 7 + 1];
    const dt = f.simTime - track.current.t;
    const speed = dt > 0 && dt < 1 ? Math.hypot(x - track.current.x, y - track.current.y) / dt : 0;
    const name = now.compiled.jointMap.find((j) => j.mateId === spinMate);
    const joint = now.meta.joints.find((j) => j.name === name?.jointName);
    const turns = joint ? Math.abs(f.qpos[joint.qposAdr] - (name?.initialValueSi ?? 0)) / (2 * Math.PI) : 0;
    track.current = { t: f.simTime, x, y, shown: wall };
    setReadout({ speed, turns });
  };

  const pushedAt = useRef(0);
  const letGo = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(letGo.current), []);
  const startPush = () => {
    const now = loaded.current;
    const root = now?.compiled.bodyMap.find((b) => !b.isProp)?.bodyName;
    if (!now || !root) return;
    clearTimeout(letGo.current);
    pushedAt.current = performance.now();
    setPushing(true);
    stage.current?.setPushing(true);
    client.current?.setPush({ bodyIndex: now.meta.bodyNames.indexOf(root), forward: [scene.forward[0], scene.forward[1], 0], speed: scene.push_speed });
    client.current?.play();
  };
  const endPush = () => {
    clearTimeout(letGo.current);
    letGo.current = setTimeout(() => {
      setPushing(false);
      stage.current?.setPushing(false);
      client.current?.setPush(null);
    }, Math.max(0, SHORTEST_PUSH_MS - (performance.now() - pushedAt.current)));
  };
  const restart = () => {
    clearTimeout(letGo.current);
    setPushing(false);
    stage.current?.setPushing(false);
    client.current?.setPush(null);
    client.current?.setPerturb(null);
    client.current?.reset();
    client.current?.play();
    if (state === "ready") setError(null);
  };
  const switchTo = (next: Mode) => {
    endPush();
    setSpinning(true);
    setMode(next);
  };

  // Drag a part to pull it, the room to look round, the wheel or two fingers to come closer.
  useEffect(() => {
    const at = stage.current;
    if (!at) return;
    const dom = at.dom;
    const down = new Map<number, { x: number; y: number }>();
    let held: { pointer: number; index: number; point: NonNullable<ReturnType<PlayStage["hit"]>>["point"] } | null = null;
    const metres = (p: { x: number; y: number; z: number }): [number, number, number] => [p.x / 1000, p.y / 1000, p.z / 1000];
    const release = () => {
      if (!held) return;
      held = null;
      at.setTether(null, null);
      client.current?.setPerturb(null);
    };
    const spread = () => {
      const [a, b] = [...down.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const press = (e: PointerEvent) => {
      dom.setPointerCapture?.(e.pointerId);
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size > 1) return release();
      const hit = e.button === 0 ? at.hit(e) : null;
      const index = hit ? (loaded.current?.meta.bodyNames.indexOf(hit.bodyName) ?? -1) : -1;
      if (!hit || index < 1) return;
      held = { pointer: e.pointerId, index, point: hit.point };
      client.current?.play();
      client.current?.setPerturb({ bodyIndex: index, targetWorldM: metres(hit.point), grabWorldM: metres(hit.point) });
    };
    const move = (e: PointerEvent) => {
      const was = down.get(e.pointerId);
      if (!was) return;
      if (held?.pointer === e.pointerId) {
        const to = at.onPlane(e, held.point);
        if (!to) return;
        at.setTether(held.point, to);
        client.current?.setPerturb({ bodyIndex: held.index, targetWorldM: metres(to), grabWorldM: metres(held.point) });
        return;
      }
      const before = down.size === 2 ? spread() : 0;
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 2) at.zoom((before - spread()) * 4);
      else at.turn(e.clientX - was.x, e.clientY - was.y);
    };
    const up = (e: PointerEvent) => {
      down.delete(e.pointerId);
      if (held?.pointer === e.pointerId) release();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      at.zoom(e.deltaY * (e.deltaMode === 1 ? 16 : 1));
    };
    dom.addEventListener("pointerdown", press);
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerup", up);
    dom.addEventListener("pointercancel", up);
    dom.addEventListener("wheel", wheel, { passive: false });
    return () => {
      dom.removeEventListener("pointerdown", press);
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerup", up);
      dom.removeEventListener("pointercancel", up);
      dom.removeEventListener("wheel", wheel);
    };
  }, []);

  const ready = state === "ready";
  const gears = mode === "gears";
  return (
    <section className="sim-play" aria-label={phrase("Try it")} data-state={state} data-mode={mode}>
      <div className="sim-play-stage" ref={host} />

      <div className="sim-play-view">
        <Button size="sm" variant="secondary" icon={Scan} onClick={() => stage.current?.resetView()}>Reset view</Button>
        <Button size="sm" variant="secondary" icon={SlidersHorizontal} onClick={onClose}>Edit scene</Button>
      </div>

      {(state === "loading" || error) && (
        <div className="sim-play-note" role={error ? "alert" : "status"}>
          {error ? <span>{phrase(error)}</span> : <Spinner size={16} label={phrase("Setting up the scene")} />}
          {!error && <span>{phrase("Setting up the scene…")}</span>}
          {error && ready && <Button size="sm" variant="secondary" onClick={restart}>Restart</Button>}
          {state === "failed" && <Button size="sm" variant="secondary" icon={X} onClick={onClose}>Close</Button>}
        </div>
      )}

      <div className="sim-play-card">
        <div className="sim-play-words">
          <strong>{scene.title}</strong>
          <span>{phrase(gears ? "Drag a wheel or a gear to turn it yourself" : (scene.hint ?? "Push it along, or drag any part"))}</span>
        </div>
        <dl className="sim-play-readouts">
          {!gears && <div><dt>{phrase("Speed")}</dt><dd>{`${readout.speed.toFixed(1)} m/s`}</dd></div>}
          {spinMate && <div><dt>{phrase("Turns")}</dt><dd>{readout.turns.toFixed(1)}</dd></div>}
        </dl>
        <div className="sim-play-buttons">
          {gears ? (
            canSpin && (
              <Button variant="primary" icon={Cog} disabled={!ready} disabledReason="The scene is not ready yet" aria-pressed={spinning} onClick={() => setSpinning((v) => !v)}>
                {spinning ? "Stop turning" : "Turn the gears"}
              </Button>
            )
          ) : (
            <Button
              variant="primary"
              icon={Hand}
              disabled={!ready} disabledReason="The scene is not ready yet"
              aria-pressed={pushing}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                startPush();
              }}
              onPointerUp={endPush}
              onPointerCancel={endPush}
              onClick={(e) => {
                // The keyboard's click has no press before it.
                if (e.detail !== 0) return;
                startPush();
                endPush();
              }}
            >
              Push it along
            </Button>
          )}
          <Button variant="secondary" icon={gears ? Hand : Cog} onClick={() => switchTo(gears ? "floor" : "gears")}>
            {gears ? "Back to the floor" : "Watch the gears"}
          </Button>
          <Button variant="secondary" icon={RotateCcw} disabled={!ready} disabledReason="The scene is not ready yet" onClick={restart}>Restart</Button>
        </div>
      </div>
    </section>
  );
}
