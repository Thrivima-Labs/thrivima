linear_extrude(2) projection() rotate([45, 0, 0]) cube(10, center = true);
translate([30, 0, 0]) resize([30, 10, 5]) sphere(5, $fn = 30);
translate([0, 30, 0]) linear_extrude(2) projection(cut = true) sphere(8, $fn = 30);
