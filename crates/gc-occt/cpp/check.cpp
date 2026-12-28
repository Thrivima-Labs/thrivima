// Exact B-Rep validity, tolerance, manifoldness and Betti topology inspection.
#include "internal.h"

#include <BRepCheck_Analyzer.hxx>
#include <BRepCheck_ListIteratorOfListOfStatus.hxx>
#include <BRepCheck_Result.hxx>
#include <BRepCheck_Status.hxx>
#include <BRepGProp.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <GProp_GProps.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Vertex.hxx>

#include <algorithm>
#include <cstdint>
#include <numeric>
#include <set>
#include <tuple>
#include <vector>

namespace gc_occt {

namespace {

constexpr uint32_t kMaxCheckerIssues = 25;

const char *status_name(BRepCheck_Status st) {
  switch (st) {
  case BRepCheck_NoError: return "BRepCheck_NoError";
  case BRepCheck_InvalidPointOnCurve: return "BRepCheck_InvalidPointOnCurve";
  case BRepCheck_InvalidPointOnCurveOnSurface: return "BRepCheck_InvalidPointOnCurveOnSurface";
  case BRepCheck_InvalidPointOnSurface: return "BRepCheck_InvalidPointOnSurface";
  case BRepCheck_No3DCurve: return "BRepCheck_No3DCurve";
  case BRepCheck_Multiple3DCurve: return "BRepCheck_Multiple3DCurve";
  case BRepCheck_Invalid3DCurve: return "BRepCheck_Invalid3DCurve";
  case BRepCheck_NoCurveOnSurface: return "BRepCheck_NoCurveOnSurface";
  case BRepCheck_InvalidCurveOnSurface: return "BRepCheck_InvalidCurveOnSurface";
  case BRepCheck_InvalidCurveOnClosedSurface: return "BRepCheck_InvalidCurveOnClosedSurface";
  case BRepCheck_InvalidSameRangeFlag: return "BRepCheck_InvalidSameRangeFlag";
  case BRepCheck_InvalidSameParameterFlag: return "BRepCheck_InvalidSameParameterFlag";
  case BRepCheck_InvalidDegeneratedFlag: return "BRepCheck_InvalidDegeneratedFlag";
  case BRepCheck_FreeEdge: return "BRepCheck_FreeEdge";
  case BRepCheck_InvalidMultiConnexity: return "BRepCheck_InvalidMultiConnexity";
  case BRepCheck_InvalidRange: return "BRepCheck_InvalidRange";
  case BRepCheck_EmptyWire: return "BRepCheck_EmptyWire";
  case BRepCheck_RedundantEdge: return "BRepCheck_RedundantEdge";
  case BRepCheck_SelfIntersectingWire: return "BRepCheck_SelfIntersectingWire";
  case BRepCheck_NoSurface: return "BRepCheck_NoSurface";
  case BRepCheck_InvalidWire: return "BRepCheck_InvalidWire";
  case BRepCheck_RedundantWire: return "BRepCheck_RedundantWire";
  case BRepCheck_IntersectingWires: return "BRepCheck_IntersectingWires";
  case BRepCheck_InvalidImbricationOfWires: return "BRepCheck_InvalidImbricationOfWires";
  case BRepCheck_EmptyShell: return "BRepCheck_EmptyShell";
  case BRepCheck_RedundantFace: return "BRepCheck_RedundantFace";
  case BRepCheck_InvalidImbricationOfShells: return "BRepCheck_InvalidImbricationOfShells";
  case BRepCheck_UnorientableShape: return "BRepCheck_UnorientableShape";
  case BRepCheck_NotClosed: return "BRepCheck_NotClosed";
  case BRepCheck_NotConnected: return "BRepCheck_NotConnected";
  case BRepCheck_SubshapeNotInShape: return "BRepCheck_SubshapeNotInShape";
  case BRepCheck_BadOrientation: return "BRepCheck_BadOrientation";
  case BRepCheck_BadOrientationOfSubshape: return "BRepCheck_BadOrientationOfSubshape";
  case BRepCheck_InvalidPolygonOnTriangulation: return "BRepCheck_InvalidPolygonOnTriangulation";
  case BRepCheck_InvalidToleranceValue: return "BRepCheck_InvalidToleranceValue";
  case BRepCheck_EnclosedRegion: return "BRepCheck_EnclosedRegion";
  case BRepCheck_CheckFail: return "BRepCheck_CheckFail";
  default: return "BRepCheck_Unknown";
  }
}

void collect_issues(const BRepCheck_Analyzer &analyzer, const TopoDS_Shape &sub,
                    const char *kind, int64_t index, ShapeHealthOut &out) {
  Handle(BRepCheck_Result) res = analyzer.Result(sub);
  if (res.IsNull()) return;
  std::set<BRepCheck_Status> seen;
  for (res->InitContextIterator(); res->MoreShapeInContext(); res->NextShapeInContext()) {
    const BRepCheck_ListOfStatus &list = res->StatusOnShape();
    for (BRepCheck_ListIteratorOfListOfStatus it(list); it.More(); it.Next()) {
      const BRepCheck_Status st = it.Value();
      if (st == BRepCheck_NoError) continue;
      if (!seen.insert(st).second) continue;
      ++out.total_issues;
      if (out.issues.size() < kMaxCheckerIssues) {
        out.issues.push_back(HealthIssueOut{
            rust::String(kind),
            index,
            rust::String(status_name(st)),
        });
      }
    }
  }
}

// Euler-Poincare characteristic of a 2D B-Rep surface (shell or face set):
//   chi = V - E_non_deg + F - sum_f max(0, wires(f) - 1)
// Degenerate UV-pole edges map to 0-cells (vertices) in 3D and are excluded
// from E. Subtracting inner loops (rings) accounts for faces that are multiply
// connected (e.g. an annulus around a through-hole).
int64_t euler_chi(const TopoDS_Shape &sub) {
  auto vmap = map_of(sub, TopAbs_VERTEX);
  auto emap = map_of(sub, TopAbs_EDGE);
  auto fmap = map_of(sub, TopAbs_FACE);
  int64_t v = vmap.Extent();
  int64_t e = 0;
  for (int i = 1; i <= emap.Extent(); ++i) {
    const TopoDS_Edge edge = TopoDS::Edge(emap(i));
    if (BRep_Tool::Degenerated(edge)) continue;
    ++e;
    if (!TopExp_Explorer(edge, TopAbs_VERTEX).More()) ++v;
  }
  const int64_t f = fmap.Extent();
  int64_t rings = 0;
  for (int i = 1; i <= fmap.Extent(); ++i) {
    const int64_t w = map_of(fmap(i), TopAbs_WIRE).Extent();
    if (w > 1) rings += (w - 1);
  }
  return v - e + f - rings;
}

struct UnionFind {
  std::vector<int> parent;
  explicit UnionFind(int n) : parent(static_cast<size_t>(n)) {
    std::iota(parent.begin(), parent.end(), 0);
  }
  int find(int x) {
    while (parent[static_cast<size_t>(x)] != x) {
      parent[static_cast<size_t>(x)] = parent[static_cast<size_t>(parent[static_cast<size_t>(x)])];
      x = parent[static_cast<size_t>(x)];
    }
    return x;
  }
  void unite(int a, int b) {
    a = find(a);
    b = find(b);
    if (a != b) parent[static_cast<size_t>(a)] = b;
  }
};

} // namespace

ShapeHealthOut shape_health(const TopoDS_Shape &s) {
  ShapeHealthOut out{};
  if (s.IsNull()) return out;

  BRepCheck_Analyzer analyzer(s, Standard_True);
  out.valid = analyzer.IsValid();

  auto solids = map_of(s, TopAbs_SOLID);
  auto shells = map_of(s, TopAbs_SHELL);
  auto faces = map_of(s, TopAbs_FACE);
  auto wires = map_of(s, TopAbs_WIRE);
  auto edges = map_of(s, TopAbs_EDGE);
  auto verts = map_of(s, TopAbs_VERTEX);

  out.solids = static_cast<uint32_t>(solids.Extent());
  out.shells = static_cast<uint32_t>(shells.Extent());
  out.faces = static_cast<uint32_t>(faces.Extent());
  out.edges = static_cast<uint32_t>(edges.Extent());
  out.vertices = static_cast<uint32_t>(verts.Extent());

  // Collect structured BRepCheck issues across all topology levels.
  if (!out.valid) {
    for (int i = 1; i <= solids.Extent(); ++i) collect_issues(analyzer, solids(i), "solid", i - 1, out);
    for (int i = 1; i <= shells.Extent(); ++i) collect_issues(analyzer, shells(i), "shell", i - 1, out);
    for (int i = 1; i <= faces.Extent(); ++i) collect_issues(analyzer, faces(i), "face", i - 1, out);
    for (int i = 1; i <= wires.Extent(); ++i) collect_issues(analyzer, wires(i), "wire", i - 1, out);
    for (int i = 1; i <= edges.Extent(); ++i) collect_issues(analyzer, edges(i), "edge", i - 1, out);
    for (int i = 1; i <= verts.Extent(); ++i) collect_issues(analyzer, verts(i), "vertex", i - 1, out);
    if (out.total_issues == 0) {
      collect_issues(analyzer, s, "shape", -1, out);
    }
  }

  // Max tolerances.
  for (int i = 1; i <= verts.Extent(); ++i) {
    out.max_vertex_tol_mm = std::max(out.max_vertex_tol_mm, BRep_Tool::Tolerance(TopoDS::Vertex(verts(i))));
  }
  for (int i = 1; i <= edges.Extent(); ++i) {
    out.max_edge_tol_mm = std::max(out.max_edge_tol_mm, BRep_Tool::Tolerance(TopoDS::Edge(edges(i))));
  }

  // Edge manifoldness: count co-edge (face boundary side) uses per edge.
  // A seam edge appears twice (FORWARD + REVERSED) in its face's wire -> 2 uses.
  std::vector<uint32_t> edge_uses(static_cast<size_t>(edges.Extent()), 0);
  for (int fi = 1; fi <= faces.Extent(); ++fi) {
    for (TopExp_Explorer ex(faces(fi), TopAbs_EDGE); ex.More(); ex.Next()) {
      const int ei = edges.FindIndex(ex.Current());
      if (ei > 0) ++edge_uses[static_cast<size_t>(ei - 1)];
    }
  }
  for (int ei = 1; ei <= edges.Extent(); ++ei) {
    const TopoDS_Edge edge = TopoDS::Edge(edges(ei));
    if (BRep_Tool::Degenerated(edge)) continue;
    const uint32_t u = edge_uses[static_cast<size_t>(ei - 1)];
    if (u < 2) ++out.open_edges;
    else if (u > 2) ++out.non_manifold_edges;
  }

  out.is_watertight = (out.open_edges == 0 && out.non_manifold_edges == 0 && out.solids > 0 && out.faces > 0);

  // Surface area and signed solid volume.
  GProp_GProps sp;
  BRepGProp::SurfaceProperties(s, sp);
  out.area_mm2 = sp.Mass();
  if (out.solids > 0) {
    GProp_GProps vp;
    BRepGProp::VolumeProperties(s, vp);
    out.volume_mm3 = vp.Mass();
    out.inverted_volume = (out.volume_mm3 < 0.0);
  } else {
    out.volume_mm3 = 0.0;
    out.inverted_volume = false;
  }

  // Exact topological Betti numbers [beta0, beta1, beta2].
  if (solids.Extent() > 0) {
    out.beta0 = static_cast<uint32_t>(solids.Extent());
    uint32_t b1 = 0;
    uint32_t b2 = 0;
    for (int si = 1; si <= solids.Extent(); ++si) {
      auto sh_map = map_of(solids(si), TopAbs_SHELL);
      const int n_sh = sh_map.Extent();
      if (n_sh > 1) b2 += static_cast<uint32_t>(n_sh - 1);
      for (int k = 1; k <= n_sh; ++k) {
        const int64_t chi = euler_chi(sh_map(k));
        if (chi < 2) b1 += static_cast<uint32_t>((2 - chi) / 2);
      }
    }
    out.beta1 = b1;
    out.beta2 = b2;
  } else if (faces.Extent() > 0) {
    // Non-solid surface/shell: partition faces into connected components via shared edges.
    const int nf = faces.Extent();
    UnionFind uf(nf);
    std::vector<int> first_face_for_edge(static_cast<size_t>(edges.Extent()), -1);
    for (int fi = 1; fi <= nf; ++fi) {
      for (TopExp_Explorer ex(faces(fi), TopAbs_EDGE); ex.More(); ex.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(ex.Current());
        if (BRep_Tool::Degenerated(edge)) continue;
        const int ei = edges.FindIndex(edge);
        if (ei <= 0) continue;
        int &prev = first_face_for_edge[static_cast<size_t>(ei - 1)];
        if (prev < 0) prev = fi - 1;
        else uf.unite(prev, fi - 1);
      }
    }
    std::vector<std::vector<int>> comps(static_cast<size_t>(nf));
    for (int i = 0; i < nf; ++i) comps[static_cast<size_t>(uf.find(i))].push_back(i);

    BRep_Builder builder;
    for (const auto &comp : comps) {
      if (comp.empty()) continue;
      ++out.beta0;
      TopoDS_Compound cc;
      builder.MakeCompound(cc);
      for (int idx : comp) builder.Add(cc, faces(idx + 1));
      auto c_edges = map_of(cc, TopAbs_EDGE);
      std::vector<uint32_t> c_uses(static_cast<size_t>(c_edges.Extent()), 0);
      for (int idx : comp) {
        for (TopExp_Explorer ex(faces(idx + 1), TopAbs_EDGE); ex.More(); ex.Next()) {
          const int ei = c_edges.FindIndex(ex.Current());
          if (ei > 0) ++c_uses[static_cast<size_t>(ei - 1)];
        }
      }
      bool closed = true;
      for (int ei = 1; ei <= c_edges.Extent(); ++ei) {
        if (BRep_Tool::Degenerated(TopoDS::Edge(c_edges(ei)))) continue;
        if (c_uses[static_cast<size_t>(ei - 1)] != 2) {
          closed = false;
          break;
        }
      }
      const int64_t chi = euler_chi(cc);
      if (closed) {
        ++out.beta2;
        if (2 - chi > 0) out.beta1 += static_cast<uint32_t>(2 - chi);
      } else {
        if (1 - chi > 0) out.beta1 += static_cast<uint32_t>(1 - chi);
      }
    }
  } else if (verts.Extent() > 0) {
    // Wire / edge / vertex graph.
    const int nv = verts.Extent();
    UnionFind uf(nv);
    int64_t e_count = 0;
    for (int ei = 1; ei <= edges.Extent(); ++ei) {
      const TopoDS_Edge edge = TopoDS::Edge(edges(ei));
      if (BRep_Tool::Degenerated(edge)) continue;
      ++e_count;
      int prev = -1;
      for (TopExp_Explorer ex(edge, TopAbs_VERTEX); ex.More(); ex.Next()) {
        const int vi = verts.FindIndex(ex.Current());
        if (vi <= 0) continue;
        if (prev < 0) prev = vi - 1;
        else uf.unite(prev, vi - 1);
      }
    }
    std::set<int> roots;
    for (int i = 0; i < nv; ++i) roots.insert(uf.find(i));
    out.beta0 = static_cast<uint32_t>(roots.size());
    const int64_t chi = static_cast<int64_t>(nv) - e_count;
    const int64_t b1 = static_cast<int64_t>(out.beta0) - chi;
    out.beta1 = b1 > 0 ? static_cast<uint32_t>(b1) : 0;
    out.beta2 = 0;
  }

  return out;
}

} // namespace gc_occt
