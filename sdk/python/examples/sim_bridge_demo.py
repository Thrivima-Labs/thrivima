"""Stream a local Python physics simulation into a live Thrivima Simulation tab.

Demonstrates how a robotics engineer connects a local MuJoCo model + custom
PD/PID (or PyTorch / LeRobot) controller to Thrivima over the zero-dependency
`graphicad.SimBridge` WebSocket bridge, while accepting live Play / Pause /
Reset / Actuator / Perturb controls from teammates watching in the browser.

Usage with a local MuJoCo MJCF model:

    python examples/sim_bridge_demo.py \\
        --url http://localhost:8080 \\
        --token gct_... \\
        --doc doc_123 \\
        --tab tab_sim_1 \\
        --model scene.xml

Usage without MuJoCo installed (synthetic pendulum to verify connectivity):

    python examples/sim_bridge_demo.py \\
        --url http://localhost:8080 \\
        --token gct_... \\
        --doc doc_123 \\
        --tab tab_sim_1 \\
        --synthetic
"""
from __future__ import annotations

import argparse
import math
import sys
import time
from typing import Any

from graphicad import Client, SimBridge, SimControlEvent


def compute_policy_action(
    sim_time: float,
    qpos: Any,
    qvel: Any,
    nu: int,
    kp: float = 20.0,
    kd: float = 2.5,
) -> tuple[list[float], float]:
    """Example PD tracking controller (replace with your PyTorch / LeRobot policy).

    Returns ``(ctrl_commands, tracking_error_rms)``.
    """
    if nu == 0:
        return [], 0.0

    cmds: list[float] = []
    sq_err = 0.0
    n_qpos = len(qpos)
    n_qvel = len(qvel)
    for i in range(nu):
        # Smooth sinusoidal reference trajectory per actuator.
        target = 0.6 * math.sin(1.5 * sim_time + i * 0.5)
        q = float(qpos[i]) if i < n_qpos else 0.0
        qd = float(qvel[i]) if i < n_qvel else 0.0
        err = target - q
        sq_err += err * err
        cmds.append(kp * err - kd * qd)

    rms_err = math.sqrt(sq_err / nu)
    return cmds, rms_err


def run_mujoco_loop(bridge: SimBridge, model_path: str, kp: float, kd: float) -> None:
    """Run a live MuJoCo physics + controller loop streamed at 60 Hz."""
    try:
        import mujoco  # type: ignore[import-not-found]
    except ImportError:
        print(
            "The 'mujoco' package is not installed. Install with `pip install mujoco`, "
            "or pass `--synthetic` to run the built-in pendulum demo.",
            file=sys.stderr,
        )
        raise SystemExit(2)

    model = mujoco.MjModel.from_xml_path(model_path)
    data = mujoco.MjData(model)
    mujoco.mj_forward(model, data)

    dt = float(model.opt.timestep) if model.opt.timestep > 0 else 0.002
    state: dict[str, Any] = {"playing": True, "manual_ctrl_override": False}

    bridge.push_mujoco(model, data, playing=True, force=True)
    print(f"Streaming MuJoCo model '{model_path}' (nq={model.nq}, nu={model.nu}). Ctrl+C to stop.")

    last_wall = time.monotonic()
    last_ping = last_wall
    accum = 0.0

    try:
        while bridge.connected:
            # 1. Poll browser interactions (Play/Pause/Reset/Actuator sliders/Perturb).
            for ev in bridge.poll_controls(timeout=0.0 if state["playing"] else 0.02):
                _handle_browser_event(bridge, ev, model, data, state)

            # 2. Clear timed body perturbations once their impulse window ends.
            now = time.monotonic()
            if "perturb_until" in state and now >= state["perturb_until"]:
                bid = state.pop("perturb_body", None)
                state.pop("perturb_until", None)
                if bid is not None and 0 <= bid < model.nbody:
                    data.xfrc_applied[bid] = 0.0

            # 3. Advance physics + controller at real-time pace.
            wall_dt = min(now - last_wall, 0.1)
            last_wall = now
            rms_err = 0.0

            if state["playing"]:
                accum += wall_dt
                steps = 0
                while accum >= dt and steps < 50:
                    if not state["manual_ctrl_override"] and model.nu > 0:
                        t0 = time.perf_counter()
                        cmds, rms_err = compute_policy_action(
                            data.time, data.qpos, data.qvel, model.nu, kp=kp, kd=kd
                        )
                        for i, u in enumerate(cmds):
                            data.ctrl[i] = u
                        policy_ms = (time.perf_counter() - t0) * 1000.0
                    else:
                        policy_ms = 0.0

                    mujoco.mj_step(model, data)
                    accum -= dt
                    steps += 1

                # 4. Publish physics poses, contacts, telemetry, and debug target sphere.
                target_x = 0.25 * math.cos(1.5 * data.time)
                target_y = 0.25 * math.sin(1.5 * data.time)
                bridge.push_mujoco(
                    model,
                    data,
                    playing=True,
                    telemetry={
                        "tracking_error_rms": round(rms_err, 5),
                        "policy_ms": round(policy_ms, 3),
                        "spectators": bridge.spectators,
                    },
                    extra_geoms=[
                        {
                            "type": "sphere",
                            "pos": [target_x, target_y, 0.45],
                            "size": [0.025],
                            "rgba": [0.15, 0.85, 0.45, 0.85],
                            "label": "target",
                        }
                    ],
                )
                if accum < dt:
                    time.sleep(min(0.002, dt - accum))
            else:
                accum = 0.0
                bridge.push_mujoco(model, data, playing=False)

            if now - last_ping >= 20.0:
                bridge.ping()
                last_ping = now
    except KeyboardInterrupt:
        print("\nStopping MuJoCo simulation bridge.")


def _handle_browser_event(
    bridge: SimBridge,
    ev: SimControlEvent,
    model: Any,
    data: Any,
    state: dict[str, Any],
) -> None:
    print(f"[control] {ev.kind} {ev.data}")
    bridge.apply_control_to_mujoco(ev, model, data, state)
    if ev.kind == "set_ctrl":
        # Respect manual actuator slider adjustments from the browser UI.
        state["manual_ctrl_override"] = True
    elif ev.kind == "reset":
        state["manual_ctrl_override"] = False
        bridge.push_mujoco(model, data, playing=state["playing"], force=True)


def run_synthetic_pendulum(bridge: SimBridge) -> None:
    """Zero-dependency damped pendulum streamed with `push_state()`."""
    theta = 1.2
    omega = 0.0
    torque = 0.0
    sim_time = 0.0
    dt = 0.005
    playing = True

    print("Streaming synthetic pendulum (no MuJoCo required). Ctrl+C to stop.")
    try:
        while bridge.connected:
            for ev in bridge.poll_controls(timeout=0.0 if playing else 0.02):
                print(f"[control] {ev.kind} {ev.data}")
                if ev.kind == "play":
                    playing = True
                elif ev.kind == "pause":
                    playing = False
                elif ev.kind == "reset":
                    theta, omega, torque, sim_time = 1.2, 0.0, 0.0, 0.0
                elif ev.kind == "set_ctrl":
                    torque = float(ev.data.get("value", 0.0))
                elif ev.kind == "perturb":
                    force = ev.data.get("force", [0.0, 0.0, 0.0])
                    omega += 0.25 * float(force[0])

            if playing:
                # Simple pendulum dynamics: theta'' = -9.81 * sin(theta) - 0.2 * omega + torque
                alpha = -9.81 * math.sin(theta) - 0.2 * omega + torque
                omega += alpha * dt
                theta += omega * dt
                sim_time += dt

            # Bob pose in [x, y, z, qw, qx, qy, qz]
            bob_x = 0.5 * math.sin(theta)
            bob_z = 0.6 - 0.5 * math.cos(theta)
            half = 0.5 * theta
            body_poses = [
                0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,  # world
                bob_x, 0.0, bob_z, math.cos(half), 0.0, math.sin(half), 0.0,  # bob
            ]
            bridge.push_state(
                time=sim_time,
                qpos=[theta],
                qvel=[omega],
                ctrl=[torque],
                body_poses=body_poses,
                com=[bob_x, 0.0, bob_z],
                telemetry={"energy": round(0.5 * omega * omega + 9.81 * (1.0 - math.cos(theta)), 4)},
                playing=playing,
            )
            time.sleep(dt)
    except KeyboardInterrupt:
        print("\nStopping synthetic pendulum bridge.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Thrivima Python SDK live simulation bridge demo")
    parser.add_argument("--url", required=True, help="Thrivima server URL, e.g. http://localhost:8080")
    parser.add_argument("--token", required=True, help="Personal API token (gct_...)")
    parser.add_argument("--doc", required=True, help="Document ID")
    parser.add_argument("--tab", required=True, help="Simulation tab ID")
    parser.add_argument("--branch", default="main", help="Branch name (default: main)")
    parser.add_argument("--hz", type=float, default=60.0, help="Publish rate in Hz (default: 60)")
    parser.add_argument("--model", help="Path to a MuJoCo MJCF .xml file")
    parser.add_argument("--synthetic", action="store_true", help="Run zero-dependency pendulum demo")
    parser.add_argument("--kp", type=float, default=20.0, help="PD proportional gain")
    parser.add_argument("--kd", type=float, default=2.5, help="PD derivative gain")
    args = parser.parse_args()

    if not args.synthetic and not args.model:
        parser.error("Provide --model path/to/scene.xml or pass --synthetic")

    # Reuse credentials from graphicad.Client via SimBridge.from_client(...)
    client = Client(args.url, token=args.token)
    with SimBridge.from_client(
        client,
        doc_id=args.doc,
        tab_id=args.tab,
        branch=args.branch,
        hz=args.hz,
    ) as bridge:
        if args.synthetic:
            run_synthetic_pendulum(bridge)
        else:
            run_mujoco_loop(bridge, args.model, kp=args.kp, kd=args.kd)


if __name__ == "__main__":
    main()
