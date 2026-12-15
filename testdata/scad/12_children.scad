module ring_of(n, r) for (i = [0 : n - 1]) rotate([0, 0, i * 360 / n]) translate([r, 0, 0]) children();
module pick() children(1);
ring_of(8, 20) cube(3, center = true);
pick() { sphere(1); cylinder(h = 5, r = 2, $fn = 20); }
