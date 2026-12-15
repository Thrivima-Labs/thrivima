A robot description is the CAD model reduced to what a controller and a simulator need: rigid links, the joints between them with their axes and limits, each link's mass and inertia, and meshes to draw and collide. Thrivima writes it from the assembly: [Export URDF](cmd:assembly.exportUrdf) for ROS, LeRobot and PyBullet, or [Export MJCF](cmd:assembly.exportMjcf) for MuJoCo.

**Where each part of the file comes from**

| In the file | From the assembly |
|---|---|
| links | rigid groups; a part in no group that a joint touches is a link of its own; fastened hardware joins the link it is fastened to |
| joints | revolute, slider and cylindrical mates; fastened mates become fixed joints |
| joint axis and origin | the mate's connectors |
| limits | the mate's limits (degrees become radians, millimetres metres) |
| mass and inertia | each part's material or density, summed per link |
| meshes | one per link; MuJoCo's 200,000-triangle limit is met by splitting a mesh without simplifying it |
| keyframe | the assembly's pose when you export |

So the work is in the assembly, not in the file:

- **Group parts into links the way they move.** A servo's case belongs to the link it is screwed into; its horn drives the next link. RD-12 has 13 links: the body (pan, shell, roll servos) and per leg a coxa (bracket, pitch servo), a thigh (femur, knee servo) and a shin (tibia, foot).
- **Put joint connectors on the servo's output axis.** The joint then turns about exactly the line the motor does.
- **Point the axes consistently.** RD-12's pitch and knee axes all point +Y, so the same angle means the same motion on every leg.
- **Name the joints for the code.** `fr_hip_pitch`, `rl_knee`: the names go straight into the files and every script.
- **Give every part a mass.** A stand-in servo needs a density that gives its real mass; twelve of them are a third of the robot.

**Joint limits**

Limits are physical stops, set where a part would hit something or a joint would reach a pose the controller should never use:

| Joint | Limits | Why |
|---|---|---|
| hip roll | ±10° | the shoulder bays and the front hips' swept space |
| hip pitch | -45° to 80° | the femur against the bracket and the shell |
| knee | 0° to 120° | straight to folded; one direction only |

Drive every joint to both limits in the assembly and check interference there. The simulator enforces the same limits, so a pose that collides in CAD collides in simulation.

**Fixed or free base**

An arm is welded to the world: its base link is fixed. A walking robot is not: export it with **Base: Free** so the body can fall, stand and walk. Thrivima then stands the robot on the floor and saves the current pose as a keyframe.

**The round-trip check**

After writing the files, Thrivima reads them back, drives them to random poses and compares where each link ends up with where the assembly puts it. A deviation under 0.1 mm means the frames, axes and limits are right. A large one usually means a connector off its axis or a joint axis pointing the wrong way.

**What the simulator needs that CAD does not have**

- **Actuators.** The ST3215 at 12 V: torque limited to ±2.9 N·m (stall), about 4.7 rad/s; position control gains such as kp 18, kv 0.4.
- **Contact.** Rubber-like friction on the TPU feet; the ball foot gives one clean contact point.
- **Anything not modelled.** RD-12's battery was not in the CAD: add its mass to the body.

**Walk it, then read the numbers**

The original RD-12, exported from Thrivima and trotted in MuJoCo with a 0.5 s diagonal gait:

| Measure | Result |
|---|---|
| speed | about 0.19 m/s |
| sideways drift in 10 s | 5–6 cm |
| body roll / pitch | under 5° / under 4° |
| peak servo torque | 0.97 N·m, a third of stall |
| peak joint speed | 4.6 rad/s, just under the servo's limit |

Peak joint speed close to the servo's limit says the gait is as fast as these servos allow. Peak torque at a third of stall says the legs could be longer or the robot heavier, but not both.

**Change, re-export, re-run**

When a design change touches the kinematics (a link length, a joint position, a heavier part), export again and re-run the same checks. A shorter tibia (`tibia_l` 130 to 110 mm) lowers the hips and the knee torque; the simulation tells you whether the gait still clears the ground. See the [RD-12 overview](guide:rd12-overview) for the torque budget behind these numbers.
