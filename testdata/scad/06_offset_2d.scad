linear_extrude(3) offset(r = 2, $fn = 32) square([20, 10]);
translate([30, 0, 0]) linear_extrude(3) offset(delta = 2) square([20, 10]);
translate([0, 30, 0]) linear_extrude(3) offset(delta = 2, chamfer = true) square([20, 10]);
translate([30, 30, 0]) linear_extrude(3) difference() { circle(10, $fn = 40); square(8, center = true); }
