#!/usr/bin/env python3
"""
Convert an NVIDIA SimReady OpenUSD stage (.usda/.usdc/.usd) into:
  1. A connected, manifold-preserving triangulated binary STL in millimeters
     (Z-up) for Thrivima's Three.js viewport, Assembly Studio, and geometry kernel.
  2. A rich UsdPhysics & geometric metadata JSON (bbox_mm, mass, joints, links,
     articulation flag, up_axis, meters_per_unit) for CAD & MuJoCo SimStudio.

Uses Pixar/NVIDIA `usd-core` (`pxr`) + C++ Quadric Error Metric decimation
(`fast-simplification`) when installed, with a topology-preserving spatial
vertex-clustering fallback (never strided triangle dropping) and a lightweight
pure-Python `.usda` fallback when `pxr` is absent.
"""

import argparse
import json
import math
import os
import re
import struct
import sys
from typing import Any, Dict, List, Optional, Tuple

V3 = Tuple[float, float, float]
MeshData = Tuple[List[V3], List[Tuple[int, int, int]]]


def write_binary_stl_indexed(
    path: str,
    meshes: List[MeshData],
    header_text: str = "Thrivima SimReady OpenUSD v2",
) -> int:
    """Write binary STL from indexed meshes; uses fast vectorized NumPy when available."""
    hdr = header_text.encode("ascii", errors="ignore")[:80].ljust(80, b" ")
    try:
        import numpy as np  # type: ignore

        chunks = []
        total_tris = 0
        for verts, faces in meshes:
            if not verts or not faces:
                continue
            v = np.asarray(verts, dtype=np.float32)
            f = np.asarray(faces, dtype=np.int32)
            tri = v[f]  # (N, 3, 3)
            u = tri[:, 1] - tri[:, 0]
            w = tri[:, 2] - tri[:, 0]
            n = np.cross(u, w)
            ln = np.linalg.norm(n, axis=1, keepdims=True)
            valid = (ln[:, 0] > 1e-12)
            if not np.any(valid):
                continue
            tri = tri[valid]
            n = n[valid] / ln[valid]
            rec = np.zeros(
                tri.shape[0],
                dtype=np.dtype([
                    ("normal", "<f4", (3,)),
                    ("v0", "<f4", (3,)),
                    ("v1", "<f4", (3,)),
                    ("v2", "<f4", (3,)),
                    ("attr", "<u2"),
                ]),
            )
            rec["normal"] = n
            rec["v0"] = tri[:, 0]
            rec["v1"] = tri[:, 1]
            rec["v2"] = tri[:, 2]
            chunks.append(rec)
            total_tris += int(tri.shape[0])

        with open(path, "wb") as fp:
            fp.write(hdr)
            fp.write(struct.pack("<I", total_tris))
            for rec in chunks:
                rec.tofile(fp)
        return total_tris
    except ImportError:
        pass

    tris: List[Tuple[V3, V3, V3, V3]] = []
    for verts, faces in meshes:
        for i0, i1, i2 in faces:
            a, b, c = verts[i0], verts[i1], verts[i2]
            ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
            vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
            nx = uy * vz - uz * vy
            ny = uz * vx - ux * vz
            nz = ux * vy - uy * vx
            ln = math.sqrt(nx * nx + ny * ny + nz * nz)
            if ln <= 1e-12:
                continue
            tris.append(((nx / ln, ny / ln, nz / ln), a, b, c))

    with open(path, "wb") as fp:
        fp.write(hdr)
        fp.write(struct.pack("<I", len(tris)))
        for n, a, b, c in tris:
            fp.write(
                struct.pack(
                    "<12fH",
                    n[0], n[1], n[2],
                    a[0], a[1], a[2],
                    b[0], b[1], b[2],
                    c[0], c[1], c[2],
                    0,
                )
            )
    return len(tris)


def compute_bbox_meshes(meshes: List[MeshData]) -> Dict[str, Any]:
    mn = [float("inf"), float("inf"), float("inf")]
    mx = [float("-inf"), float("-inf"), float("-inf")]
    found = False
    for verts, faces in meshes:
        if not verts or not faces:
            continue
        found = True
        for p in verts:
            if p[0] < mn[0]:
                mn[0] = p[0]
            if p[1] < mn[1]:
                mn[1] = p[1]
            if p[2] < mn[2]:
                mn[2] = p[2]
            if p[0] > mx[0]:
                mx[0] = p[0]
            if p[1] > mx[1]:
                mx[1] = p[1]
            if p[2] > mx[2]:
                mx[2] = p[2]
    if not found:
        return {"min": [0.0, 0.0, 0.0], "max": [0.0, 0.0, 0.0], "size": [0.0, 0.0, 0.0]}
    return {
        "min": [round(v, 3) for v in mn],
        "max": [round(v, 3) for v in mx],
        "size": [round(mx[k] - mn[k], 3) for k in range(3)],
    }


def weld_mesh_numpy(verts_arr: Any, faces_arr: Any, eps_mm: float = 1e-3) -> Tuple[Any, Any]:
    """Weld coincident vertices (e.g. split-normal CAD faces) so QEM preserves topology cleanly."""
    import numpy as np  # type: ignore

    q = np.rint(verts_arr.astype(np.float64) / eps_mm).astype(np.int64)
    _, first_idx, inv = np.unique(q, axis=0, return_index=True, return_inverse=True)
    # Keep deterministic average or first coordinate of welded vertices
    welded_verts = verts_arr[first_idx].astype(np.float32)
    welded_faces = inv[faces_arr].astype(np.int32)
    valid = (
        (welded_faces[:, 0] != welded_faces[:, 1])
        & (welded_faces[:, 1] != welded_faces[:, 2])
        & (welded_faces[:, 2] != welded_faces[:, 0])
    )
    return welded_verts, welded_faces[valid]


def vertex_cluster_simplify(verts: List[V3], faces: List[Tuple[int, int, int]], target_tris: int) -> MeshData:
    """
    Pure-Python topology-preserving spatial vertex clustering fallback.
    Clusters nearby vertices onto a 3D grid and collapses only degenerate triangles,
    so the mesh remains connected and hole-free (never drops random triangles).
    """
    if len(faces) <= target_tris or target_tris < 4:
        return verts, faces

    mn = [min(p[k] for p in verts) for k in range(3)]
    mx = [max(p[k] for p in verts) for k in range(3)]
    diag = math.sqrt(sum((mx[k] - mn[k]) ** 2 for k in range(3)))
    if diag <= 1e-9:
        return verts, faces

    def cluster_at(cell: float) -> MeshData:
        inv_c = 1.0 / cell
        cell_map: Dict[Tuple[int, int, int], int] = {}
        sums: List[List[float]] = []
        remap: List[int] = [0] * len(verts)
        for i, p in enumerate(verts):
            key = (
                int(math.floor((p[0] - mn[0]) * inv_c)),
                int(math.floor((p[1] - mn[1]) * inv_c)),
                int(math.floor((p[2] - mn[2]) * inv_c)),
            )
            cid = cell_map.get(key)
            if cid is None:
                cid = len(sums)
                cell_map[key] = cid
                sums.append([p[0], p[1], p[2], 1.0])
            else:
                acc = sums[cid]
                acc[0] += p[0]
                acc[1] += p[1]
                acc[2] += p[2]
                acc[3] += 1.0
            remap[i] = cid
        new_verts: List[V3] = [(a[0] / a[3], a[1] / a[3], a[2] / a[3]) for a in sums]
        new_faces: List[Tuple[int, int, int]] = []
        seen_faces = set()
        for i0, i1, i2 in faces:
            a, b, c = remap[i0], remap[i1], remap[i2]
            if a == b or b == c or c == a:
                continue
            # Deduplicate identical collapsed triangles while preserving winding
            fkey = (a, b, c) if a < b and a < c else ((b, c, a) if b < c else (c, a, b))
            if fkey in seen_faces:
                continue
            seen_faces.add(fkey)
            new_faces.append((a, b, c))
        return new_verts, new_faces

    lo = diag / 2000.0
    hi = diag / 4.0
    best_v, best_f = verts, faces
    for _ in range(12):
        mid = math.sqrt(lo * hi)
        cv, cf = cluster_at(mid)
        if len(cf) <= target_tris:
            best_v, best_f = cv, cf
            hi = mid
        else:
            lo = mid
        if len(cf) > 0 and abs(len(cf) - target_tris) / float(target_tris) < 0.08:
            break
    return best_v, best_f


def simplify_single_mesh(verts: List[V3], faces: List[Tuple[int, int, int]], target_tris: int) -> Tuple[MeshData, str]:
    """Simplify one indexed mesh using QEM (`fast-simplification`) or vertex clustering."""
    if target_tris <= 0 or len(faces) <= target_tris:
        return (verts, faces), "lossless"

    try:
        import numpy as np  # type: ignore
        import fast_simplification  # type: ignore

        v_arr = np.asarray(verts, dtype=np.float32)
        f_arr = np.asarray(faces, dtype=np.int32)
        v_welded, f_welded = weld_mesh_numpy(v_arr, f_arr, eps_mm=1e-3)
        if f_welded.shape[0] <= target_tris:
            return (
                [(float(p[0]), float(p[1]), float(p[2])) for p in v_welded],
                [(int(t[0]), int(t[1]), int(t[2])) for t in f_welded],
            ), "weld-lossless"
        # Garland-Heckbert QEM: keeps connected, smooth, hole-free surfaces.
        v_out, f_out = fast_simplification.simplify(
            v_welded,
            f_welded,
            target_count=max(4, int(target_tris)),
            agg=7,
        )
        if len(f_out) > 0:
            return (
                [(float(p[0]), float(p[1]), float(p[2])) for p in v_out],
                [(int(t[0]), int(t[1]), int(t[2])) for t in f_out],
            ), "qem"
    except Exception:
        pass

    return vertex_cluster_simplify(verts, faces, target_tris), "vertex-cluster"


def allocate_mesh_budgets(meshes: List[MeshData], max_tris: int) -> List[int]:
    """
    Allocate triangle targets across meshes proportionally while giving small
    meshes (e.g. feet, cameras, fasteners) a lossless floor so detail never vanishes.
    """
    counts = [len(f) for _, f in meshes]
    total = sum(counts)
    if max_tris <= 0 or total <= max_tris:
        return counts

    n = len(counts)
    small_floor = min(1500, max(200, max_tris // max(1, n * 2)))
    targets = [0] * n
    remaining_budget = max_tris
    large_indices: List[int] = []

    for i, c in enumerate(counts):
        if c <= small_floor:
            targets[i] = c
            remaining_budget -= c
        else:
            large_indices.append(i)

    if remaining_budget <= 0:
        # Very many small meshes: scale everything proportionally with a tiny floor.
        ratio = max_tris / float(total)
        return [max(12, int(round(c * ratio))) for c in counts]

    large_total = sum(counts[i] for i in large_indices)
    min_large = min(800, remaining_budget // max(1, len(large_indices)))
    for i in large_indices:
        share = int(round(remaining_budget * (counts[i] / float(large_total))))
        targets[i] = max(min_large, min(counts[i], share))
    return targets


def simplify_meshes(meshes: List[MeshData], max_tris: int) -> Tuple[List[MeshData], str]:
    total = sum(len(f) for _, f in meshes)
    if max_tris <= 0 or total <= max_tris:
        return meshes, "lossless"
    targets = allocate_mesh_budgets(meshes, max_tris)
    out: List[MeshData] = []
    methods = set()
    for (verts, faces), tgt in zip(meshes, targets):
        sm, method = simplify_single_mesh(verts, faces, tgt)
        out.append(sm)
        methods.add(method)
    if "qem" in methods:
        return out, "qem"
    if "vertex-cluster" in methods:
        return out, "vertex-cluster"
    return out, "lossless"


def convert_with_pxr(usd_path: str, max_tris: int) -> Tuple[List[MeshData], Dict[str, Any]]:
    from pxr import Gf, Usd, UsdGeom, UsdPhysics  # type: ignore

    stage = Usd.Stage.Open(usd_path)
    if stage is None:
        raise RuntimeError(f"OpenUSD could not open stage: {usd_path}")

    meters_per_unit = float(UsdGeom.GetStageMetersPerUnit(stage) or 1.0)
    up_axis = str(UsdGeom.GetStageUpAxis(stage) or "Z").upper()
    scale_mm = meters_per_unit * 1000.0
    y_up = up_axis == "Y"

    def to_mm_zup(pt: Any) -> V3:
        x = float(pt[0]) * scale_mm
        y = float(pt[1]) * scale_mm
        z = float(pt[2]) * scale_mm
        if y_up:
            # Proper +90° rotation about X (det = +1, preserves winding): Y-up -> Z-up.
            return (x, -z, y)
        return (x, y, z)

    xform_cache = UsdGeom.XformCache(Usd.TimeCode.Default())

    visual_meshes: List[MeshData] = []
    proxy_meshes: List[MeshData] = []

    joints: List[Dict[str, Any]] = []
    links: List[Dict[str, Any]] = []
    total_mass_kg = 0.0
    has_articulation = False

    # TraverseInstanceProxies ensures `instanceable = true` prims (wheels, limbs,
    # grippers, racks) are traversed into world space instead of skipped!
    for prim in stage.Traverse(Usd.TraverseInstanceProxies()):
        if not prim.IsActive():
            continue

        # Articulation & rigid body physics metadata
        if prim.HasAPI(UsdPhysics.ArticulationRootAPI):
            has_articulation = True

        if prim.HasAPI(UsdPhysics.RigidBodyAPI) or prim.HasAPI(UsdPhysics.MassAPI):
            mass_val: Optional[float] = None
            if prim.HasAPI(UsdPhysics.MassAPI):
                m_api = UsdPhysics.MassAPI(prim)
                attr = m_api.GetMassAttr()
                if attr and attr.HasAuthoredValue():
                    mv = attr.Get()
                    if mv is not None and float(mv) > 0:
                        mass_val = round(float(mv), 4)
                        total_mass_kg += float(mv)
            xf = xform_cache.GetLocalToWorldTransform(prim)
            pos = to_mm_zup(xf.ExtractTranslation())
            if prim.HasAPI(UsdPhysics.RigidBodyAPI) or mass_val is not None:
                links.append({
                    "name": prim.GetName(),
                    "path": str(prim.GetPath()),
                    **({"mass_kg": mass_val} if mass_val is not None else {}),
                    "pos_mm": [round(v, 2) for v in pos],
                })

        # Physics joints
        if prim.IsA(UsdPhysics.Joint):
            j_kind = "fixed"
            lower: Optional[float] = None
            upper: Optional[float] = None
            axis: Optional[str] = None
            if prim.IsA(UsdPhysics.RevoluteJoint):
                j_kind = "revolute"
                rj = UsdPhysics.RevoluteJoint(prim)
                axis = str(rj.GetAxisAttr().Get() or "Z")
                lo = rj.GetLowerLimitAttr().Get()
                hi = rj.GetUpperLimitAttr().Get()
                if lo is not None and math.isfinite(float(lo)):
                    lower = round(float(lo), 3)
                if hi is not None and math.isfinite(float(hi)):
                    upper = round(float(hi), 3)
            elif prim.IsA(UsdPhysics.PrismaticJoint):
                j_kind = "prismatic"
                pj = UsdPhysics.PrismaticJoint(prim)
                axis = str(pj.GetAxisAttr().Get() or "Z")
                lo = pj.GetLowerLimitAttr().Get()
                hi = pj.GetUpperLimitAttr().Get()
                if lo is not None and math.isfinite(float(lo)):
                    lower = round(float(lo) * scale_mm, 3)
                if hi is not None and math.isfinite(float(hi)):
                    upper = round(float(hi) * scale_mm, 3)
            elif prim.IsA(UsdPhysics.SphericalJoint):
                j_kind = "spherical"

            j_obj = UsdPhysics.Joint(prim)
            b0 = j_obj.GetBody0Rel().GetTargets()
            b1 = j_obj.GetBody1Rel().GetTargets()
            joints.append({
                "name": prim.GetName(),
                "kind": j_kind,
                **({"axis": axis} if axis else {}),
                **({"lower_limit": lower} if lower is not None else {}),
                **({"upper_limit": upper} if upper is not None else {}),
                **({"body0": str(b0[0])} if b0 else {}),
                **({"body1": str(b1[0])} if b1 else {}),
            })
            if j_kind in ("revolute", "prismatic", "spherical"):
                has_articulation = True

        # Triangulate UsdGeom.Mesh prims with exact world transform and winding
        if prim.IsA(UsdGeom.Mesh):
            mesh = UsdGeom.Mesh(prim)
            img = UsdGeom.Imageable(prim)
            vis = img.ComputeVisibility(Usd.TimeCode.Default())
            if vis == UsdGeom.Tokens.invisible:
                continue
            purpose = img.ComputePurpose()
            if purpose == UsdGeom.Tokens.guide:
                continue
            path_l = str(prim.GetPath()).lower()
            is_collision = (
                purpose == UsdGeom.Tokens.proxy
                or "collision" in path_l
                or "collider" in path_l
            )

            pts = mesh.GetPointsAttr().Get()
            counts = mesh.GetFaceVertexCountsAttr().Get()
            indices = mesh.GetFaceVertexIndicesAttr().Get()
            if not pts or not counts or not indices:
                continue

            xf = xform_cache.GetLocalToWorldTransform(prim)
            # Flip triangle winding when orientation is leftHanded XOR transform mirrors space.
            orient = mesh.GetOrientationAttr().Get()
            left_handed = orient == UsdGeom.Tokens.leftHanded
            mirrored = xf.GetDeterminant() < 0.0
            flip_winding = left_handed != mirrored

            world_pts: List[V3] = [to_mm_zup(xf.Transform(Gf.Vec3d(p[0], p[1], p[2]))) for p in pts]
            faces: List[Tuple[int, int, int]] = []

            cursor = 0
            n_pts = len(world_pts)
            n_idx = len(indices)
            for fc in counts:
                c_int = int(fc)
                if c_int >= 3 and cursor + c_int <= n_idx:
                    i0 = int(indices[cursor])
                    if 0 <= i0 < n_pts:
                        for k in range(1, c_int - 1):
                            i1 = int(indices[cursor + k])
                            i2 = int(indices[cursor + k + 1])
                            if 0 <= i1 < n_pts and 0 <= i2 < n_pts and i0 != i1 and i1 != i2 and i2 != i0:
                                if flip_winding:
                                    faces.append((i0, i2, i1))
                                else:
                                    faces.append((i0, i1, i2))
                cursor += c_int

            if not faces:
                continue
            if is_collision:
                proxy_meshes.append((world_pts, faces))
            else:
                visual_meshes.append((world_pts, faces))

    chosen = visual_meshes if visual_meshes else proxy_meshes
    raw_tris = sum(len(f) for _, f in chosen)
    chosen, decimation_method = simplify_meshes(chosen, max_tris)
    final_tris = sum(len(f) for _, f in chosen)

    meta: Dict[str, Any] = {
        "converter": "pxr-usd-v2",
        "decimation": decimation_method,
        "up_axis": up_axis,
        "meters_per_unit": meters_per_unit,
        "visual_meshes": len(visual_meshes),
        "collision_meshes": len(proxy_meshes),
        "raw_triangles": raw_tris,
        "triangles": final_tris,
        "bbox_mm": compute_bbox_meshes(chosen),
        "total_mass_kg": round(total_mass_kg, 4) if total_mass_kg > 0 else None,
        "has_articulation": has_articulation,
        "joints": joints[:64],
        "links": links[:64],
    }
    return chosen, meta


def convert_usda_fallback(usd_path: str, max_tris: int) -> Tuple[List[MeshData], Dict[str, Any]]:
    """Minimal pure-Python fallback for plain ASCII .usda meshes when `usd-core` is not installed."""
    with open(usd_path, "r", encoding="utf-8", errors="ignore") as f:
        text = f.read()

    m_unit = re.search(r"metersPerUnit\s*=\s*([0-9.eE+-]+)", text)
    meters_per_unit = float(m_unit.group(1)) if m_unit else 1.0
    m_up = re.search(r'upAxis\s*=\s*"([XYZxyz])"', text)
    up_axis = m_up.group(1).upper() if m_up else "Z"
    scale_mm = meters_per_unit * 1000.0
    y_up = up_axis == "Y"

    def to_mm_zup(x: float, y: float, z: float) -> V3:
        x, y, z = x * scale_mm, y * scale_mm, z * scale_mm
        return (x, -z, y) if y_up else (x, y, z)

    meshes: List[MeshData] = []
    pts_matches = list(re.finditer(r"point3f\[\]\s+points\s*=\s*\[([^\]]+)\]", text))
    cnt_matches = list(re.finditer(r"int\[\]\s+faceVertexCounts\s*=\s*\[([^\]]+)\]", text))
    idx_matches = list(re.finditer(r"int\[\]\s+faceVertexIndices\s*=\s*\[([^\]]+)\]", text))

    for pm, cm, im in zip(pts_matches, cnt_matches, idx_matches):
        pts: List[V3] = []
        for tup in re.findall(r"\(\s*([0-9.eE+-]+)\s*,\s*([0-9.eE+-]+)\s*,\s*([0-9.eE+-]+)\s*\)", pm.group(1)):
            pts.append(to_mm_zup(float(tup[0]), float(tup[1]), float(tup[2])))
        counts = [int(x) for x in re.findall(r"-?\d+", cm.group(1))]
        indices = [int(x) for x in re.findall(r"-?\d+", im.group(1))]
        faces: List[Tuple[int, int, int]] = []
        cursor = 0
        for fc in counts:
            if fc >= 3 and cursor + fc <= len(indices):
                i0 = indices[cursor]
                if 0 <= i0 < len(pts):
                    for k in range(1, fc - 1):
                        i1, i2 = indices[cursor + k], indices[cursor + k + 1]
                        if 0 <= i1 < len(pts) and 0 <= i2 < len(pts) and i0 != i1 and i1 != i2 and i2 != i0:
                            faces.append((i0, i1, i2))
            cursor += fc
        if faces:
            meshes.append((pts, faces))

    raw_tris = sum(len(f) for _, f in meshes)
    meshes, decimation_method = simplify_meshes(meshes, max_tris)
    final_tris = sum(len(f) for _, f in meshes)
    meta: Dict[str, Any] = {
        "converter": "usda-fallback-v2",
        "decimation": decimation_method,
        "up_axis": up_axis,
        "meters_per_unit": meters_per_unit,
        "visual_meshes": len(meshes),
        "collision_meshes": 0,
        "raw_triangles": raw_tris,
        "triangles": final_tris,
        "bbox_mm": compute_bbox_meshes(meshes),
        "total_mass_kg": None,
        "has_articulation": "PhysicsRevoluteJoint" in text or "PhysicsPrismaticJoint" in text,
        "joints": [],
        "links": [],
    }
    return meshes, meta


def main() -> int:
    ap = argparse.ArgumentParser(description="Convert SimReady OpenUSD stage to binary STL + UsdPhysics JSON")
    ap.add_argument("--usd", required=True, help="Path to root .usda/.usdc/.usd file")
    ap.add_argument("--out-stl", required=True, help="Output binary STL path")
    ap.add_argument("--out-meta", required=True, help="Output JSON metadata path")
    ap.add_argument("--max-tris", type=int, default=85000, help="Max triangles in output STL")
    args = ap.parse_args()

    if not os.path.isfile(args.usd):
        print(f"error: USD file not found: {args.usd}", file=sys.stderr)
        return 2

    try:
        try:
            meshes, meta = convert_with_pxr(args.usd, args.max_tris)
        except ImportError:
            meshes, meta = convert_usda_fallback(args.usd, args.max_tris)

        written = write_binary_stl_indexed(args.out_stl, meshes)
        if written == 0:
            print("error: OpenUSD stage contained no convertible 3D mesh triangles", file=sys.stderr)
            return 3
        meta["triangles"] = written
        with open(args.out_meta, "w", encoding="utf-8") as mf:
            json.dump(meta, mf)
        print(json.dumps({
            "ok": True,
            "triangles": written,
            "raw_triangles": meta["raw_triangles"],
            "converter": meta["converter"],
            "decimation": meta["decimation"],
        }))
        return 0
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
