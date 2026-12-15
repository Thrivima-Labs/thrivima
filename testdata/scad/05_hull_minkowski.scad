$fn = 24;
hull() { cylinder(r = 3, h = 2); translate([20, 0, 0]) cylinder(r = 6, h = 2); }
translate([0, 30, 0]) minkowski() { cube([10, 10, 2], center = true); sphere(1); }
