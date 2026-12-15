$fn = 32;
for (i = [0 : 5]) rotate([0, 0, i * 60]) translate([15, 0, 0]) scale([1, 2, 0.5]) sphere(3);
mirror([1, 1, 0]) translate([30, 0, 0]) cube([4, 8, 12]);
multmatrix([[1, 0.3, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]) translate([0, -30, 0]) cube(10);
