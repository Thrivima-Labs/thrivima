module tree(depth, len) {
  cylinder(h = len, r = len / 10, $fn = 8);
  if (depth > 0) translate([0, 0, len]) for (a = [-30, 30]) rotate([a, 0, 0]) tree(depth - 1, len * 0.7);
}
tree(4, 20);
