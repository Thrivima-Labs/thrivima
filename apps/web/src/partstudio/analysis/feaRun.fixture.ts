// A real run reply from gc-server (the e2e L-bracket: PETG, base fixed, 50 N on the upright, 1.5 mm elements), less
// the field arrays: FeaReadout.test.ts checks that every value in it stays reachable in the panel.
export const FEA_RUN: Record<string, any> = {
 "classifier": "OCCT BRepClass3d_SolidClassifier",
 "coverage": [
  {
   "area_mm2": 2400.000000000024,
   "facets": 2160,
   "label": "Bolted base",
   "nodes": 1148
  },
  {
   "area_mm2": 355.55555555555395,
   "facets": 320,
   "label": "50 N push",
   "nodes": 205
  }
 ],
 "criterion": "u = max(√((max(σ_nn,0)/Y_z)² + (τ_layer/S_z)²), σ_vm/Y_xy), S_z = Y_z/√3; safety factor = 1/u (capped at 100)",
 "critical_layer_band": {
  "across_layers_mpa": 4.77,
  "at_mm": [
   26.63,
   39.26,
   7.79
  ],
  "band_mm": 1.49,
  "element": 27702,
  "from_mm": 7.44,
  "governed_by": "layer_tension",
  "height_mm": 7.79,
  "print_height_total_mm": 46,
  "safety_factor": 4.67,
  "shear_between_layers_mpa": 0.415,
  "to_mm": 8.93
 },
 "element_size_auto": false,
 "element_size_mm": 1.5,
 "equilibrium": {
  "applied_n": [
   0,
   -50,
   0
  ],
  "imbalance_n": 9.23e-09,
  "reaction_n": [
   0,
   50,
   0
  ]
 },
 "field_hash": "9e4d404cfb3dd3ca",
 "loads": [
  "50 N push: force (0.0, -50.0, 0.0) N"
 ],
 "material": {
  "density_g_cm3": {
   "source": "typical",
   "value": 1.27
  },
  "e_xy_mpa": {
   "source": "typical",
   "value": 2000
  },
  "e_z_mpa": {
   "source": "typical",
   "value": 1600
  },
  "g_xz_mpa": {
   "source": "derived",
   "value": 664.4518272425248
  },
  "key": "petg",
  "name": "PETG",
  "note": "Printed, 100 % infill, in the layer plane. Class range: E 1.7–2.2 GPa, tensile yield 40–55 MPa.",
  "poisson_xy": {
   "source": "typical",
   "value": 0.38
  },
  "poisson_xz": {
   "source": "derived",
   "value": 0.38
  },
  "printed": true,
  "shear_z_mpa": {
   "source": "derived",
   "value": 12.99038105676658
  },
  "yield_xy_mpa": {
   "source": "typical",
   "value": 45
  },
  "yield_z_mpa": {
   "source": "typical",
   "value": 22.5
  }
 },
 "max_deflection": {
  "at_mm": [
   25.5,
   40,
   46
  ],
  "mm": 0.566,
  "node": 11251,
  "vector_mm": [
   0.000659,
   -0.563,
   0.0603
  ]
 },
 "max_von_mises": {
  "at_mm": [
   27.75,
   34.39,
   7.06
  ],
  "element": 26032,
  "mpa": 3.95
 },
 "mesh": {
  "asked_element_size": 1.5,
  "body_volume": 28800,
  "boundary_facets": 10144,
  "boundary_nodes": 5074,
  "cells": 8640,
  "classified_points": 6650,
  "dropped_cells": 0,
  "dropped_islands": 0,
  "dropped_volume": 0,
  "element_size": [
   1.5,
   1.4814814814814814,
   1.4838709677419355
  ],
  "max_surface_gap": 0,
  "mesh_volume": 28786.24970130168,
  "ms": 279.867044,
  "nodes": 11275,
  "refined_cells": 0,
  "snapped_nodes": 1911,
  "tets": 51840,
  "unsnapped_nodes": 0,
  "volume_error_pct": -0.047744092702499887
 },
 "min_safety_factor": {
  "at_mm": [
   26.63,
   39.26,
   7.79
  ],
  "element": 27702,
  "governed_by": "layer_tension",
  "value": 4.67
 },
 "notes": [
  "Linear static, small strain: valid while deflections stay small and the stress stays below the strength.",
  "Linear tetrahedra are stiff in bending: on a coarse mesh deflection is under-predicted (see the crate's cantilever test); refine element_size to check the numbers move by little.",
  "Voxel mesh: its volume differs from the part's by -0.05 %; 1911 of 5074 boundary nodes were fitted to the surface, the rest sit within 0.00 mm of it.",
  "Solid (100 % infill) assumed: no wall/infill correction applied."
 ],
 "part": {
  "id": "fmx00wo3d1k73",
  "name": "Part 1"
 },
 "print": {
  "infill": null,
  "up": [
   0,
   0,
   1
  ]
 },
 "print_settings": {
  "infill": null,
  "line_width": null,
  "rotate_deg": 0,
  "up": "+z",
  "walls": null
 },
 "result_id": "b3897616d428dcd8",
 "reused": false,
 "sentence": "Lowest safety factor 4.67 at 7.8 mm of print height (band 7.4–8.9 mm, at (26.6, 39.3, 7.8) mm), governed by the layer bond in tension across layers. Max von Mises 3.95 MPa, max deflection 0.566 mm.",
 "solved_ms": 1133.5,
 "solver": {
  "free_dofs": 30381,
  "iterations": 1168,
  "method": "pcg",
  "nonzeros": 1178775,
  "relative_residual": 9.67725068559283e-10
 },
 "timings_ms": {
  "assemble": 89.3,
  "mesh": 279.9,
  "solve": 721.9,
  "stress": 4.8,
  "total": 1101.7
 },
 "worst_elements": [
  {
   "across_layers_mpa": 4.77,
   "at_mm": [
    26.63,
    39.26,
    7.79
   ],
   "element": 27702,
   "governed_by": "layer_tension",
   "print_height_mm": 7.79,
   "safety_factor": 4.67,
   "shear_between_layers_mpa": 0.415,
   "von_mises_mpa": 3.58
  },
  {
   "across_layers_mpa": 4.77,
   "at_mm": [
    25.13,
    39.26,
    7.79
   ],
   "element": 27696,
   "governed_by": "layer_tension",
   "print_height_mm": 7.79,
   "safety_factor": 4.67,
   "shear_between_layers_mpa": 0.416,
   "von_mises_mpa": 3.58
  },
  {
   "across_layers_mpa": 4.77,
   "at_mm": [
    28.13,
    39.26,
    7.79
   ],
   "element": 27708,
   "governed_by": "layer_tension",
   "print_height_mm": 7.79,
   "safety_factor": 4.67,
   "shear_between_layers_mpa": 0.415,
   "von_mises_mpa": 3.57
  },
  {
   "across_layers_mpa": 4.77,
   "at_mm": [
    26.25,
    39.63,
    7.79
   ],
   "element": 27704,
   "governed_by": "layer_tension",
   "print_height_mm": 7.79,
   "safety_factor": 4.67,
   "shear_between_layers_mpa": 0.414,
   "von_mises_mpa": 3.58
  },
  {
   "across_layers_mpa": 4.76,
   "at_mm": [
    24.75,
    39.63,
    7.79
   ],
   "element": 27698,
   "governed_by": "layer_tension",
   "print_height_mm": 7.79,
   "safety_factor": 4.67,
   "shear_between_layers_mpa": 0.416,
   "von_mises_mpa": 3.58
  }
 ]
};
