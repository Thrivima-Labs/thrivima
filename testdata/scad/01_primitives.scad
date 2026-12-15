cube([10, 20, 30]);
translate([20, 0, 0]) sphere(r = 5);
translate([40, 0, 0]) cylinder(h = 10, r1 = 5, r2 = 2, $fn = 24);
translate([0, 40, 0]) cube(8, center = true);
