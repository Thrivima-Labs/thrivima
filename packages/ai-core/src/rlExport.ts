/**
 * One-click Reinforcement Learning (RL) experiment bundle generator for Thrivima
 * Simulation tabs:
 * - `env.py`: standard `gymnasium.Env` wrapping `scene.xml` with exact observation/action
 *   spaces, sensor readings, and built-in domain randomization (mass, friction, gravity, qpos).
 * - `train_ppo.py`: Stable-Baselines3 PPO training script (`--steps`, `--eval`, TensorBoard).
 * - `train_mjx.py`: MuJoCo MJX (JAX) GPU-parallel training starter (`jax.vmap` 4096 envs).
 * - `README.md`: exact install & run instructions for this robot.
 */
import type { SimCompileOutput } from "./sim";
import { mjcfName } from "./sim";

export interface RlBundleFiles {
  stem: string;
  /** UTF-8 text files (`env.py`, `train_ppo.py`, `train_mjx.py`, `README.md`, `robot.xml`, `scene.xml`). */
  textFiles: Record<string, string>;
  /** Binary mesh & heightfield files under `meshes/`. */
  binaryFiles: Record<string, Uint8Array>;
  summary: {
    obs_dim_hint: string;
    act_dim: number;
    actuators: string[];
    sensors: string[];
    has_terrain: boolean;
    timestep: number;
  };
}

export function generateRlBundle(
  compiled: SimCompileOutput,
  options: { robotName?: string; taskHint?: string } = {},
): RlBundleFiles {
  const stem = mjcfName(options.robotName || "robot", "robot");
  const actuators = compiled.jointMap.filter((j) => j.actuatorIndex >= 0).sort((a, b) => a.actuatorIndex - b.actuatorIndex);
  const actNames = actuators.map((a) => a.actuatorName ?? a.jointName);
  const sensorNames = compiled.sensorMap.map((s) => `${s.name} (${s.kind})`);
  const ts = compiled.config.timestep || 0.002;
  const frameSkip = Math.max(1, Math.round(0.02 / ts)); // 50 Hz control policy default
  const taskHint = options.taskHint || (compiled.hasMobileDrive ? "locomotion" : "manipulation");

  const envPy = `"""
Auto-generated Gymnasium RL environment for ${options.robotName || stem} (Thrivima CAD & Physics).

Run:
    pip install gymnasium mujoco stable-baselines3 numpy
    python train_ppo.py --steps 200000
"""
from __future__ import annotations
from pathlib import Path
from typing import Any
import numpy as np
import gymnasium as gym
from gymnasium import spaces
import mujoco


class ThrivimaRobotEnv(gym.Env):
    metadata = {"render_modes": ["human", "rgb_array"], "render_fps": ${Math.round(1 / (ts * frameSkip))}}

    def __init__(
        self,
        xml_path: str | Path = Path(__file__).parent / "scene.xml",
        frame_skip: int = ${frameSkip},
        max_steps: int = 500,
        domain_randomization: bool = True,
        render_mode: str | None = None,
    ):
        super().__init__()
        self.model = mujoco.MjModel.from_xml_path(str(xml_path))
        self.data = mujoco.MjData(self.model)
        self.frame_skip = int(frame_skip)
        self.max_steps = int(max_steps)
        self.domain_randomization = bool(domain_randomization)
        self.render_mode = render_mode
        self._step_count = 0
        self._renderer: mujoco.Renderer | None = None

        # Nominal parameters stored for domain randomization
        self._nom_mass = self.model.body_mass.copy()
        self._nom_friction = self.model.geom_friction.copy()
        self._nom_gravity = self.model.opt.gravity.copy()

        # Action space: normalized [-1, 1] mapped to each actuator's ctrlrange
        nu = max(1, int(self.model.nu))
        self.action_space = spaces.Box(low=-1.0, high=1.0, shape=(nu,), dtype=np.float32)

        obs0 = self._get_obs()
        self.observation_space = spaces.Box(
            low=-np.inf, high=np.inf, shape=obs0.shape, dtype=np.float32
        )

    def _get_obs(self) -> np.ndarray:
        parts = [self.data.qpos.ravel(), self.data.qvel.ravel()]
        if self.model.nsensordata > 0:
            parts.append(self.data.sensordata.ravel())
        return np.concatenate(parts).astype(np.float32)

    def _apply_domain_randomization(self) -> None:
        if not self.domain_randomization:
            return
        rng = self.np_random
        self.model.body_mass[:] = self._nom_mass * rng.uniform(0.85, 1.15, size=self._nom_mass.shape)
        self.model.geom_friction[:] = self._nom_friction * rng.uniform(0.75, 1.25, size=self._nom_friction.shape)
        self.model.opt.gravity[:] = self._nom_gravity + rng.uniform(-0.15, 0.15, size=3)

    def reset(self, *, seed: int | None = None, options: dict[str, Any] | None = None):
        super().reset(seed=seed)
        if self.model.nkey > 0:
            mujoco.mj_resetDataKeyframe(self.model, self.data, 0)
        else:
            mujoco.mj_resetData(self.model, self.data)
        self._apply_domain_randomization()
        if self.domain_randomization and self.model.nq > 0:
            self.data.qpos[:] += self.np_random.normal(0.0, 0.005, size=self.model.nq)
        mujoco.mj_forward(self.model, self.data)
        self._step_count = 0
        return self._get_obs(), {"time": float(self.data.time)}

    def _compute_reward(self, action: np.ndarray) -> tuple[float, bool]:
        # Customize this reward for your task (${taskHint})!
        ctrl_cost = 0.01 * float(np.sum(np.square(action)))
        if "${taskHint}" == "locomotion" and self.model.nq >= 7:
            # Reward forward velocity (+X) while staying upright
            vx = float(self.data.qvel[0]) if self.model.nv >= 1 else 0.0
            qw, qx, qy, qz = self.data.qpos[3:7]
            upright = 1.0 - 2.0 * (qx * qx + qy * qy)
            reward = vx + 0.5 * upright - ctrl_cost
            terminated = upright < 0.25
            return float(reward), bool(terminated)
        # Default manipulation / stability reward: low energy & smooth tracking
        reward = 1.0 - ctrl_cost - 0.05 * float(np.linalg.norm(self.data.qvel))
        return float(reward), False

    def step(self, action: np.ndarray):
        action = np.clip(np.asarray(action, dtype=np.float64), -1.0, 1.0)
        if self.model.nu > 0:
            lo = self.model.actuator_ctrlrange[:, 0]
            hi = self.model.actuator_ctrlrange[:, 1]
            span = np.where(hi > lo, hi - lo, 2.0)
            mid = np.where(hi > lo, 0.5 * (hi + lo), 0.0)
            self.data.ctrl[:] = mid + 0.5 * span * action[: self.model.nu]

        for _ in range(self.frame_skip):
            mujoco.mj_step(self.model, self.data)

        self._step_count += 1
        obs = self._get_obs()
        diverged = not np.all(np.isfinite(obs))
        reward, terminated = (-10.0, True) if diverged else self._compute_reward(action)
        truncated = self._step_count >= self.max_steps
        info = {"time": float(self.data.time), "diverged": diverged, "ncon": int(self.data.ncon)}
        return np.nan_to_num(obs, nan=0.0, posinf=0.0, neginf=0.0), reward, terminated, truncated, info

    def render(self):
        if self.render_mode == "rgb_array":
            if self._renderer is None:
                self._renderer = mujoco.Renderer(self.model, height=480, width=640)
            self._renderer.update_scene(self.data)
            return self._renderer.render()
        return None

    def close(self):
        if self._renderer is not None:
            self._renderer.close()
            self._renderer = None
`;

  const trainPpoPy = `"""
Stable-Baselines3 PPO training script for ${options.robotName || stem}.

Usage:
    python train_ppo.py --steps 250000 --envs 4
"""
import argparse
from stable_baselines3 import PPO
from stable_baselines3.common.env_util import make_vec_env
from stable_baselines3.common.vec_env import VecNormalize
from env import ThrivimaRobotEnv


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--steps", type=int, default=200_000)
    parser.add_argument("--envs", type=int, default=4)
    parser.add_argument("--no-dr", action="store_true", help="Disable domain randomization")
    args = parser.parse_args()

    vec_env = make_vec_env(
        lambda: ThrivimaRobotEnv(domain_randomization=not args.no_dr),
        n_envs=args.envs,
    )
    vec_env = VecNormalize(vec_env, norm_obs=True, norm_reward=True)

    model = PPO(
        "MlpPolicy",
        vec_env,
        verbose=1,
        learning_rate=3e-4,
        n_steps=1024,
        batch_size=64,
        gamma=0.99,
        gae_lambda=0.95,
    )
    model.learn(total_timesteps=args.steps)
    model.save("${stem}_ppo")
    vec_env.save("${stem}_vecnorm.pkl")
    print("Saved policy to ${stem}_ppo.zip")


if __name__ == "__main__":
    main()
`;

  const trainMjxPy = `"""
GPU-accelerated MuJoCo MJX (JAX) parallel rollout starter for ${options.robotName || stem}.

Run 4,096 environments in parallel on a single GPU:
    pip install jax[cuda12] mujoco mujoco-mjx
    python train_mjx.py
"""
from pathlib import Path
import time
import jax
import jax.numpy as jnp
import mujoco
from mujoco import mjx


def main(num_envs: int = 1024, horizon: int = 200):
    mj_model = mujoco.MjModel.from_xml_path(str(Path(__file__).parent / "scene.xml"))
    mjx_model = mjx.put_model(mj_model)
    mjx_data = mjx.make_data(mjx_model)

    batch_data = jax.vmap(lambda _: mjx_data)(jnp.arange(num_envs))
    jit_step = jax.jit(jax.vmap(mjx.step, in_axes=(None, 0)))

    # Warmup JIT compilation
    batch_data = jit_step(mjx_model, batch_data)
    jax.block_until_ready(batch_data.qpos)

    t0 = time.perf_counter()
    for _ in range(horizon):
        batch_data = jit_step(mjx_model, batch_data)
    jax.block_until_ready(batch_data.qpos)
    dt = time.perf_counter() - t0
    total_steps = num_envs * horizon
    print(f"Ran {total_steps:,} MJX steps ({num_envs} parallel envs x {horizon}) in {dt:.2f}s ({total_steps/dt:,.0f} steps/s)")


if __name__ == "__main__":
    main()
`;

  const readmeMd = `# ${options.robotName || stem} — RL Experiment Bundle

Exported from **Thrivima** Physics Simulation.

## Contents
- \`robot.xml\` & \`scene.xml\` + \`meshes/\` — Compiled MuJoCo MJCF model${compiled.config.terrain ? " with interactive `<hfield>` terrain" : ""}
- \`env.py\` — Gymnasium \`ThrivimaRobotEnv\` with domain randomization
- \`train_ppo.py\` — Ready-to-run Stable-Baselines3 PPO trainer
- \`train_mjx.py\` — GPU-parallel MuJoCo MJX (JAX) benchmark & RL starter

## Quickstart (CPU / Gymnasium + PPO)
\`\`\`bash
pip install gymnasium mujoco stable-baselines3 numpy
python train_ppo.py --steps 200000 --envs 4
\`\`\`

## Quickstart (GPU / MuJoCo MJX)
\`\`\`bash
pip install jax mujoco mujoco-mjx
python train_mjx.py
\`\`\`

## Model Summary
- **Actuators (${actNames.length}):** ${actNames.join(", ") || "none"}
- **Configured Sensors (${sensorNames.length}):** ${sensorNames.join(", ") || "default joint/COM sensors"}
- **Timestep:** ${ts} s (policy control at ${Math.round(1 / (ts * frameSkip))} Hz, \`frame_skip = ${frameSkip}\`)
`;

  return {
    stem,
    textFiles: {
      "robot.xml": compiled.robotXml,
      "scene.xml": compiled.sceneXml,
      "env.py": envPy,
      "train_ppo.py": trainPpoPy,
      "train_mjx.py": trainMjxPy,
      "README.md": readmeMd,
    },
    binaryFiles: { ...compiled.meshFiles },
    summary: {
      obs_dim_hint: "qpos + qvel + sensordata",
      act_dim: actNames.length,
      actuators: actNames,
      sensors: sensorNames,
      has_terrain: Boolean(compiled.config.terrain),
      timestep: ts,
    },
  };
}
