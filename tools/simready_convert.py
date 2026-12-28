#!/usr/bin/env python3
"""
Convert an NVIDIA SimReady OpenUSD stage (.usda/.usdc/.usd) into:
  1. A watertight/clean triangulated binary STL in millimeters (Z-up) for
     Thrivima's Three.js viewport, Assembly Studio, and geometry kernel.
  2. A rich UsdPhysics & geometric metadata JSON (bbox_mm, mass, joints, links,
     articulation flag, up_axis, meters_per_unit) for CAD & MuJoCo SimStudio.

Uses Pixar/NVIDIA `usd-core` (`pxr`) when installed, with a lightweight
pure-Python `.usda` fallback for simple ASCII USD files when `pxr` is absent.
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


def write_binary_stl(path: str, triangles: List[Tuple[V3, V3, V3]], header_text: str = "Thrivima SimReady OpenUSD") -> None:
    hdr = header_text.encode("ascii", errors="ignore")[:80].ljust(80, b" ")
    with open(path, "wb") as f:
        f.write(hdr)
        f.write(struct.pack("<I", len(triangles)))
        for a, b, c in triangles:
            ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
            vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
            nx = uy * vz - uz * vy
            ny = uz * vx - ux * vz
            nz = ux * vy - uy * vx
            ln = math.sqrt(nx * nx + ny * ny + nz * nz)
            if ln > 1e-12:
                nx, ny, nz = nx / ln, ny / ln, nz / ln
            else:
                nx, ny, nz = 0.0, 0.0, 1.0
            f.write(
                struct.pack(
                    "<12fH",
                    nx, ny, nz,
                    a[0], a[1], a[2],
                    b[0], b[1], b[2],
                    c[0], c[1], c[2],
                    0,
                )
            )


def compute_bbox(triangles: List[Tuple[V3, V3, V3]]) -> Dict[str, Any]:
    if not triangles:
        return {"min": [0.0, 0.0, 0.0], "max": [0.0, 0.0, 0.0], "size": [0.0, 0.0, 0.0]}
    mn = [float("inf"), float("inf"), float("inf")]
    mx = [float("-inf"), float("-inf"), float("-inf")]
    for tri in triangles:
        for p in tri:
            for k in range(3):
                if p[k] < mn[k]:
                    mn[k] = p[k]
                if p[k] > mx[k]:
                    mx[k] = p[k]
    return {
        "min": [round(v, 3) for v in mn],
        "max": [round(v, 3) for v in mx],
        "size": [round(mx[k] - mn[k], 3) for k in range(3)],
    }


def decimate_triangles(triangles: List[Tuple[V3, V3, V3]], max_tris: int) -> List[Tuple[V3, V3, V3]]:
    if max_tris <= 0 or len(triangles) <= max_tris:
        return triangles
    step = len(triangles) / float(max_tris)
    out: List[Tuple[V3, V3, V3]] = []
    idx = 0.0
    n = len(triangles)
    while int(idx) < n and len(out) < max_tris:
        out.append(triangles[int(idx)])
        idx += step
    return out


def convert_with_pxr(usd_path: str, max_tris: int) -> Tuple[List[Tuple[V3, V3, V3]], Dict[str, Any]]:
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
            # Rotate +90° about X so Y-up maps cleanly to Thrivima Z-up.
            return (x, -z, y)
        return (x, y, z)

    xform_cache = UsdGeom.XformCache(Usd.TimeCode.Default())

    visual_tris: List[Tuple[V3, V3, V3]] = []
    proxy_tris: List[Tuple[V3, V3, V3]] = []
    visual_mesh_count = 0
    proxy_mesh_count = 0

    joints: List[Dict[str, Any]] = []
    links: List[Dict[str, Any]] = []
    total_mass_kg = 0.0
    has_articulation = False

    for prim in stage.Traverse():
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

        # Triangulate UsdGeom.Mesh prims
        if prim.IsA(UsdGeom.Mesh):
            mesh = UsdGeom.Mesh(prim)
            img = UsdGeom.Imageable(prim)
            vis = img.ComputeVisibility(Usd.TimeCode.Default())
            if vis == UsdGeom.Tokens.invisible:
                continue
            purpose = img.ComputePurpose()
            if purpose == UsdGeom.Tokens.guide:
                continue
            is_collision = (
                purpose == UsdGeom.Tokens.proxy
                or "collision" in str(prim.GetPath()).lower()
                or "collider" in str(prim.GetPath()).lower()
            )

            pts = mesh.GetPointsAttr().Get()
            counts = mesh.GetFaceVertexCountsAttr().Get()
            indices = mesh.GetFaceVertexIndicesAttr().Get()
            if not pts or not counts or not indices:
                continue

            xf = xform_cache.GetLocalToWorldTransform(prim)
            world_pts: List[V3] = [to_mm_zup(xf.Transform(Gf.Vec3d(p[0], p[1], p[2]))) for p in pts]
            target = proxy_tris if is_collision else visual_tris
            if is_collision:
                proxy_mesh_count += 1
            else:
                visual_mesh_count += 1

            cursor = 0
            n_pts = len(world_pts)
            n_idx = len(indices)
            for fc in counts:
                c_int = int(fc)
                if c_int >= 3 and cursor + c_int <= n_idx:
                    i0 = int(indices[cursor])
                    if 0 <= i0 < n_pts:
                        p0 = world_pts[i0]
                        for k in range(1, c_int - 1):
                            i1 = int(indices[cursor + k])
                            i2 = int(indices[cursor + k + 1])
                            if 0 <= i1 < n_pts and 0 <= i2 < n_pts:
                                target.append((p0, world_pts[i1], world_pts[i2]))
                cursor += c_int

    chosen = visual_tris if visual_tris else proxy_tris
    raw_tris = len(chosen)
    chosen = decimate_triangles(chosen, max_tris)

    meta: Dict[str, Any] = {
        "converter": "pxr-usd",
        "up_axis": up_axis,
        "meters_per_unit": meters_per_unit,
        "visual_meshes": visual_mesh_count,
        "collision_meshes": proxy_mesh_count,
        "raw_triangles": raw_tris,
        "triangles": len(chosen),
        "bbox_mm": compute_bbox(chosen),
        "total_mass_kg": round(total_mass_kg, 4) if total_mass_kg > 0 else None,
        "has_articulation": has_articulation,
        "joints": joints[:64],
        "links": links[:64],
    }
    return chosen, meta


def convert_usda_fallback(usd_path: str, max_tris: int) -> Tuple[List[Tuple[V3, V3, V3]], Dict[str, Any]]:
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

    tris: List[Tuple[V3, V3, V3]] = []
    # Extract inline Mesh blocks with points, faceVertexCounts, faceVertexIndices
    pts_matches = list(re.finditer(r"point3f\[\]\s+points\s*=\s*\[([^\]]+)\]", text))
    cnt_matches = list(re.finditer(r"int\[\]\s+faceVertexCounts\s*=\s*\[([^\]]+)\]", text))
    idx_matches = list(re.finditer(r"int\[\]\s+faceVertexIndices\s*=\s*\[([^\]]+)\]", text))

    for pm, cm, im in zip(pts_matches, cnt_matches, idx_matches):
        pts: List[V3] = []
        for tup in re.findall(r"\(\s*([0-9.eE+-]+)\s*,\s*([0-9.eE+-]+)\s*,\s*([0-9.eE+-]+)\s*\)", pm.group(1)):
            pts.append(to_mm_zup(float(tup[0]), float(tup[1]), float(tup[2])))
        counts = [int(x) for x in re.findall(r"-?\d+", cm.group(1))]
        indices = [int(x) for x in re.findall(r"-?\d+", im.group(1))]
        cursor = 0
        for fc in counts:
            if fc >= 3 and cursor + fc <= len(indices):
                i0 = indices[cursor]
                if 0 <= i0 < len(pts):
                    for k in range(1, fc - 1):
                        i1, i2 = indices[cursor + k], indices[cursor + k + 1]
                        if 0 <= i1 < len(pts) and 0 <= i2 < len(pts):
                            tris.append((pts[i0], pts[i1], pts[i2]))
            cursor += fc

    raw_tris = len(tris)
    tris = decimate_triangles(tris, max_tris)
    meta: Dict[str, Any] = {
        "converter": "usda-fallback",
        "up_axis": up_axis,
        "meters_per_unit": meters_per_unit,
        "visual_meshes": len(pts_matches),
        "collision_meshes": 0,
        "raw_triangles": raw_tris,
        "triangles": len(tris),
        "bbox_mm": compute_bbox(tris),
        "total_mass_kg": None,
        "has_articulation": "PhysicsRevoluteJoint" in text or "PhysicsPrismaticJoint" in text,
        "joints": [],
        "links": [],
    }
    return tris, meta


def main() -> int:
    ap = argparse.ArgumentParser(description="Convert SimReady OpenUSD stage to binary STL + UsdPhysics JSON")
    ap.add_argument("--usd", required=True, help="Path to root .usda/.usdc/.usd file")
    ap.add_argument("--out-stl", required=True, help="Output binary STL path")
    ap.add_argument("--out-meta", required=True, help="Output JSON metadata path")
    ap.add_argument("--max-tris", type=int, default=55000, help="Max triangles in output STL")
    args = ap.parse_args()

    if not os.path.isfile(args.usd):
        print(f"error: USD file not found: {args.usd}", file=sys.stderr)
        return 2

    try:
        try:
            tris, meta = convert_with_pxr(args.usd, args.max_tris)
        except ImportError:
            tris, meta = convert_usda_fallback(args.usd, args.max_tris)

        if not tris:
            print("error: OpenUSD stage contained no convertible 3D mesh triangles", file=sys.stderr)
            return 3

        write_binary_stl(args.out_stl, tris)
        with open(args.out_meta, "w", encoding="utf-8") as mf:
            json.dump(meta, mf)
        print(json.dumps({"ok": True, "triangles": len(tris), "converter": meta["converter"]}))
        return 0
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
