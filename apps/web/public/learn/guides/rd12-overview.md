RD-12 is a 12-servo quadruped designed, checked and simulated in Thrivima before anything was printed. This guide collects the numbers behind the capstone lessons: what goes where, how far the legs reach, how much torque the joints need and what the robot weighs.

**Architecture**

Four legs, three joints each, every joint a servo's output axis:

| Joint | Axis | Range | What it does |
|---|---|---|---|
| hip roll | X (forward) | ±10° | swings the leg sideways; used for balance and turning |
| hip pitch | Y (left) | -45° to 80° | swings the femur fore and aft: the stride |
| knee | Y | 0° to 120° | folds the tibia: the leg's length, so the body's height |

- The **roll servos** stand upright inside the belly pan, two at each end, horns out through the end walls.
- Each **hip bracket** bolts to a roll horn and carries a **pitch servo** just beyond the pan's end, under the top shell's shoulder bays.
- The **femur** clamps the pitch horn at its top and holds the **knee servo** in a pocket at its bottom.
- The **tibia** is a fork round the femur: one arm on the knee horn, the other on a stub axle in a 608 bearing.
- The battery lies under the roll servos, low and central; the ESP32-S3 and the bus adapter sit on top.

**One frame for everything**

X forward, Y left, Z up, origin in the body's centre on the roll axes (the convention of [ROS REP 103](https://www.ros.org/reps/rep-0103.html)). Every part is modelled in place at the zero pose, legs straight down. Parts then go into the assembly where they were modelled, joints are mates on axes you already know, and the robot export needs no frame fixing. The layout sketch and its variables (`hip_x`, `leg_y`, `femur_l`, `tibia_l`) are the single source for all of it.

**Kinematics**

- Pitch axes 247.4 mm apart (`2 × hip_x`), track 156 mm (`2 × leg_y`).
- Hip height at zero pose: `femur_l + tibia_l + foot_d / 2` = 110 + 130 + 14 = **254 mm**. The belly pan's floor is 46 mm under the hip axes, so it clears the ground by about 208 mm standing.
- In a crouch (hip pitch -30°, knee 60°) the knee comes forward 55 mm and the foot comes back under the hip; the hip drops to about 220 mm. Gaits start from a crouch like this, not from straight legs: a straight knee cannot push down any further.
- From above, the four feet make the **support polygon**. Standing, the centre of mass must stay inside it; in a trot only two diagonal feet are down, so it must stay near that diagonal. That is why the battery, the heaviest single item, sits in the middle and low.

**Torque budget**

The Waveshare ST3215 (12 V) stalls at 30 kg·cm = **2.94 N·m**. Running near stall heats the motor fast, so budget:

- continuous load under about a third of stall (about 1 N·m),
- short peaks under half (about 1.5 N·m).

A rough check needs only the layout. RD-12 weighs about 2.4 kg with its battery. Trotting on two feet, each foot carries about 2.4 × 9.81 / 2 ≈ **12 N**. A joint's torque is that force times the foot's horizontal distance from the joint's axis:

| Pose | Knee to foot, horizontally | Knee torque |
|---|---|---|
| straight | 0 mm | 0 |
| crouch, tibia 30° from vertical | 65 mm | 0.77 N·m |
| deep crouch, foot 80 mm off the knee | 80 mm | 0.94 N·m |

The simulation of the exported model agreed: peak servo torque 0.97 N·m while trotting, a third of stall. Longer links mean bigger lever arms: the v2 review recommends a 110 mm tibia, which lowers the hips and cuts knee torque at stance by about 15 %. In Thrivima that is one variable (`tibia_l`).

**Mass budget**

| Item | Mass |
|---|---|
| 12 ST3215 servos | about 0.72 kg |
| printed PETG parts (body halves, 4 legs, brackets, small parts) | about 1.35 kg |
| 4 TPU feet | about 0.03 kg |
| 3S 5000 mAh LiPo | about 0.35–0.40 kg |
| electronics, screws, bearings, wiring | about 0.2 kg |
| **total** | **about 2.6 kg** |

The printed mass is from the print check at 30 % infill and 4 walls; the servo mass from a weighed servo. The export's own estimate without the battery was 2.07 kg. Two things move the total most: infill on the big body parts, and the battery. Every gram low down and central is cheap; every gram at the end of a leg costs knee torque and speed, because a link's inertia grows with the square of its distance from the joint.

**What the lessons simplify**

- The real hip bracket is one part for all four hips; the lessons mirror a left-hand copy.
- The real legs have knee caps, horn adapters, cable windows and a richer femur silhouette.
- The real top shell's shoulder bays are the swept hull of the hip over its roll range; the lessons cut boxes that clear it.
- Screws, the electronics tray and the battery straps are left out of the CAD.

See [Designing around bought parts](guide:rd12-bought-parts) for the fits and [From CAD to a walking robot](guide:rd12-cad-to-robot) for the export.
