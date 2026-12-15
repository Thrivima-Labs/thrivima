export const SAMPLE_ENCLOSURE = `// Parametric electronics enclosure — edit the code or use the Customizer.

/* [Size] */
// Inside width
width = 60; // [30:2:120]
// Inside depth
depth = 40; // [20:2:100]
// Inside height
height = 25; // [10:1:60]
wall = 2; // [1:0.5:4]

/* [Features] */
corner_radius = 4; // [0:0.5:10]
vent_slots = 5; // [0:1:10]
mount_holes = true;
lid = "separate"; // [separate, none]

/* [Hidden] */
$fn = 48;
eps = 0.01;

module rounded_box(size, r) {
  hull() for (x = [r, size.x - r], y = [r, size.y - r])
    translate([x, y, 0]) cylinder(r = max(r, eps), h = size.z);
}

module shell() {
  difference() {
    rounded_box([width + 2 * wall, depth + 2 * wall, height + wall], corner_radius + wall);
    translate([wall, wall, wall]) rounded_box([width, depth, height + eps], corner_radius);
    // ventilation slots on the long side
    if (vent_slots > 0)
      for (i = [0 : vent_slots - 1])
        translate([wall + width * (i + 1) / (vent_slots + 1) - 1, -eps, height * 0.45])
          cube([2, wall + 2 * eps, height * 0.4]);
  }
  if (mount_holes)
    for (x = [wall + 6, wall + width - 6], y = [wall + 6, wall + depth - 6])
      translate([x, y, wall]) difference() {
        cylinder(r = 3, h = 5);
        cylinder(r = 1.25, h = 5 + eps);
      }
}

module lid_part() {
  translate([0, depth + 2 * wall + 10, 0]) {
    rounded_box([width + 2 * wall, depth + 2 * wall, wall], corner_radius + wall);
    translate([wall + 0.2, wall + 0.2, wall])
      difference() {
        rounded_box([width - 0.4, depth - 0.4, 3], corner_radius);
        translate([1.2, 1.2, -eps]) rounded_box([width - 2.8, depth - 2.8, 3 + 2 * eps], max(corner_radius - 1.2, eps));
      }
  }
}

color("steelblue") shell();
if (lid == "separate") color("lightgray") lid_part();
`;
