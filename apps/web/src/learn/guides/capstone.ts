/** Guides (their text is in public/learn/guides/<id>.md, fetched when read) for the "capstone" track (RD-12 robot dog); guides/index.ts combines them. */
import type { Guide } from "../content";

const SRC = {
  st3215: { title: "Waveshare: ST3215 servo wiki (dimensions, horn, wiring)", url: "https://www.waveshare.com/wiki/ST3215_Servo" },
  rep103: { title: "ROS REP 103: Standard units of measure and coordinate conventions", url: "https://www.ros.org/reps/rep-0103.html" },
  urdfJoint: { title: "ROS wiki: URDF joint element (axis, limit)", url: "https://wiki.ros.org/urdf/XML/joint" },
  mjcf: { title: "MuJoCo documentation: XML reference", url: "https://mujoco.readthedocs.io/en/stable/XMLreference.html" },
  petg: { title: "Prusa Knowledge Base: PETG", url: "https://help.prusa3d.com/article/petg_2059" },
};

export const GUIDES: Guide[] = [
  {
    id: "rd12-overview",
    title: "RD-12: architecture, kinematics, torque and mass",
    minutes: 8,
    tags: ["robot", "quadruped", "rd-12", "capstone", "servo", "torque", "kinematics", "mass budget", "layout"],
    track: "capstone",
    sources: [SRC.st3215, SRC.rep103],
  },
  {
    id: "rd12-bought-parts",
    title: "Designing around bought parts: servos, bearings and inserts",
    minutes: 7,
    tags: ["servo", "bearing", "608", "heat-set insert", "clearance", "fit", "3d printing", "fdm", "tolerance", "coupon"],
    track: "capstone",
    sources: [SRC.st3215, SRC.petg],
  },
  {
    id: "rd12-cad-to-robot",
    title: "From CAD to a walking robot: URDF, MJCF and simulation",
    minutes: 7,
    tags: ["urdf", "mjcf", "mujoco", "ros", "robot export", "joint limits", "simulation", "rigid group", "links"],
    track: "capstone",
    sources: [SRC.urdfJoint, SRC.mjcf, SRC.rep103],
  },
];
