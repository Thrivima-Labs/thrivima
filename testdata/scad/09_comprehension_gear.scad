teeth = 18; r = 20; h = 5;
function tooth_pts(i) = let(a = i * 360 / teeth) [
  [ (r - 2) * cos(a - 4), (r - 2) * sin(a - 4) ],
  [ (r + 2) * cos(a - 2), (r + 2) * sin(a - 2) ],
  [ (r + 2) * cos(a + 2), (r + 2) * sin(a + 2) ],
  [ (r - 2) * cos(a + 4), (r - 2) * sin(a + 4) ]
];
pts = [for (i = [0 : teeth - 1]) each tooth_pts(i)];
difference() {
  linear_extrude(h) polygon(pts);
  translate([0, 0, -1]) cylinder(r = 5, h = h + 2, $fn = 30);
}
