linear_extrude(height = 20, twist = 90, slices = 30, scale = 0.5) square(10, center = true);
translate([30, 0, 0]) rotate_extrude($fn = 64) translate([8, 0]) circle(r = 3, $fn = 32);
translate([0, 30, 0]) linear_extrude(5) polygon([[0,0],[20,0],[20,20],[10,5],[0,20]]);
