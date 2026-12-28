#!/usr/bin/env python3
"""
Autodesk Fusion 360 (.f3d / .f3z) and Autodesk Inventor (.ipt / .iam) converter.

CLI:
    python3 tools/autodesk_convert.py <input> <output_dir>

Outputs:
    - <output_dir>/result.json  (structured product tree, format, part count, warnings)
    - <output_dir>/model.step   (when embedded STEP / external converter STEP is extracted)
    - <output_dir>/model.stl    (when embedded/extracted triangle mesh is normalized to binary STL)

Clean-room Apache-2.0 implementation using only Python standard library, with optional
runtime hooks for `olefile` and `solidcraft_autodesk_import` when installed.
"""

from __future__ import annotations

import io
import json
import math
import os
import re
import struct
import sys
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

OLE2_MAGIC = b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1"
FREE_SECT = 0xFFFFFFFF
ENDOFCHAIN = 0xFFFFFFFE
FATSECT = 0xFFFFFFFD
DIFSECT = 0xFFFFFFFC
NOSTREAM = 0xFFFFFFFF


# ---------------------------------------------------------------------------
# Minimal pure-Python OLE2 Compound Binary File (CFBF) reader
# ---------------------------------------------------------------------------

class Ole2Reader:
    """Clean-room reader for Microsoft Compound Binary File Format (OLE2 / CFBF)."""

    def __init__(self, data: bytes) -> None:
        if len(data) < 512 or data[:8] != OLE2_MAGIC:
            raise ValueError("not a valid OLE2 compound binary file")
        self.data = data
        self.sector_shift = struct.unpack_from("<H", data, 30)[0]
        self.mini_sector_shift = struct.unpack_from("<H", data, 32)[0]
        if self.sector_shift not in (9, 12):
            raise ValueError(f"unsupported OLE2 sector shift: {self.sector_shift}")
        self.sector_size = 1 << self.sector_shift
        self.mini_sector_size = 1 << self.mini_sector_shift if self.mini_sector_shift in (6, 7, 8, 9) else 64

        self.num_fat_sectors = struct.unpack_from("<I", data, 44)[0]
        self.first_dir_sector = struct.unpack_from("<I", data, 48)[0]
        self.mini_cutoff = struct.unpack_from("<I", data, 56)[0] or 4096
        self.first_mini_fat_sector = struct.unpack_from("<I", data, 60)[0]
        self.num_mini_fat_sectors = struct.unpack_from("<I", data, 64)[0]
        self.first_difat_sector = struct.unpack_from("<I", data, 68)[0]
        self.num_difat_sectors = struct.unpack_from("<I", data, 72)[0]

        self.fat = self._load_fat()
        self.entries = self._load_directory()
        self.mini_fat = self._load_mini_fat()
        self.mini_stream = self._load_mini_stream()

    def _sector_offset(self, sect: int) -> int:
        return (sect + 1) * self.sector_size

    def _read_sector(self, sect: int) -> bytes:
        off = self._sector_offset(sect)
        if off < 0 or off >= len(self.data):
            return b""
        return self.data[off : off + self.sector_size]

    def _read_u32_table(self, buf: bytes) -> List[int]:
        count = len(buf) // 4
        return list(struct.unpack_from(f"<{count}I", buf, 0))

    def _load_fat(self) -> List[int]:
        difat: List[int] = list(struct.unpack_from("<109I", self.data, 76))
        difat_sect = self.first_difat_sector
        seen = set()
        for _ in range(self.num_difat_sectors):
            if difat_sect in (ENDOFCHAIN, FREE_SECT) or difat_sect in seen:
                break
            seen.add(difat_sect)
            raw = self._read_sector(difat_sect)
            if len(raw) < 4:
                break
            entries = self._read_u32_table(raw)
            difat.extend(entries[:-1])
            difat_sect = entries[-1]

        fat: List[int] = []
        for s in difat[: self.num_fat_sectors]:
            if s in (FREE_SECT, ENDOFCHAIN, FATSECT, DIFSECT):
                continue
            raw = self._read_sector(s)
            if raw:
                fat.extend(self._read_u32_table(raw))
        return fat

    def _read_chain(self, start: int, max_len: Optional[int] = None) -> bytes:
        out = bytearray()
        sect = start
        seen = set()
        while sect not in (ENDOFCHAIN, FREE_SECT, FATSECT, DIFSECT) and sect not in seen:
            seen.add(sect)
            chunk = self._read_sector(sect)
            if not chunk:
                break
            out.extend(chunk)
            if max_len is not None and len(out) >= max_len:
                return bytes(out[:max_len])
            if sect >= len(self.fat):
                break
            sect = self.fat[sect]
        return bytes(out[:max_len] if max_len is not None else out)

    def _load_directory(self) -> List[Dict[str, Any]]:
        raw = self._read_chain(self.first_dir_sector)
        entries: List[Dict[str, Any]] = []
        for off in range(0, len(raw) - 127, 128):
            rec = raw[off : off + 128]
            name_len = struct.unpack_from("<H", rec, 64)[0]
            obj_type = rec[66]
            if obj_type == 0:
                continue
            name_bytes = rec[: max(0, min(64, name_len - 2))]
            try:
                name = name_bytes.decode("utf-16-le", errors="replace").rstrip("\x00")
            except Exception:
                name = ""
            start_sect = struct.unpack_from("<I", rec, 116)[0]
            size = struct.unpack_from("<Q", rec, 120)[0]
            if self.sector_size == 512:
                size &= 0xFFFFFFFF
            entries.append(
                {
                    "name": name,
                    "type": obj_type,  # 1=storage, 2=stream, 5=root
                    "start_sector": start_sect,
                    "size": size,
                }
            )
        return entries

    def _load_mini_fat(self) -> List[int]:
        if self.first_mini_fat_sector in (ENDOFCHAIN, FREE_SECT) or self.num_mini_fat_sectors == 0:
            return []
        raw = self._read_chain(self.first_mini_fat_sector)
        return self._read_u32_table(raw)

    def _load_mini_stream(self) -> bytes:
        for e in self.entries:
            if e["type"] == 5 and e["size"] > 0:
                return self._read_chain(e["start_sector"], e["size"])
        return b""

    def list_streams(self) -> List[str]:
        return [e["name"] for e in self.entries if e["type"] == 2 and e["name"]]

    def list_storages(self) -> List[str]:
        return [e["name"] for e in self.entries if e["type"] == 1 and e["name"]]

    def read_stream(self, name: str) -> Optional[bytes]:
        for e in self.entries:
            if e["type"] == 2 and e["name"] == name:
                size = e["size"]
                if size == 0:
                    return b""
                if size < self.mini_cutoff and self.mini_stream and self.mini_fat:
                    out = bytearray()
                    sect = e["start_sector"]
                    seen = set()
                    while sect not in (ENDOFCHAIN, FREE_SECT) and sect not in seen and len(out) < size:
                        seen.add(sect)
                        off = sect * self.mini_sector_size
                        out.extend(self.mini_stream[off : off + self.mini_sector_size])
                        if sect >= len(self.mini_fat):
                            break
                        sect = self.mini_fat[sect]
                    return bytes(out[:size])
                return self._read_chain(e["start_sector"], size)
        return None


# ---------------------------------------------------------------------------
# Mesh / STL / OBJ / ACIS helpers
# ---------------------------------------------------------------------------

def write_binary_stl(triangles: List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]], path: Path) -> int:
    header = b"GraphiCAD Autodesk Converter Binary STL".ljust(80, b"\x00")[:80]
    with open(path, "wb") as f:
        f.write(header)
        f.write(struct.pack("<I", len(triangles)))
        for a, b, c in triangles:
            ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
            vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
            nx = uy * vz - uz * vy
            ny = uz * vx - ux * vz
            nz = ux * vy - uy * vx
            length = math.sqrt(nx * nx + ny * ny + nz * nz)
            if length > 1e-12:
                nx, ny, nz = nx / length, ny / length, nz / length
            else:
                nx, ny, nz = 0.0, 0.0, 0.0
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
    return len(triangles)


def parse_stl_bytes(data: bytes) -> List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]]:
    """Parse ASCII or binary STL into a list of (v0, v1, v2) triangles."""
    if len(data) >= 84:
        tri_count = struct.unpack_from("<I", data, 80)[0]
        if 84 + tri_count * 50 == len(data) and tri_count > 0:
            tris = []
            off = 84
            for _ in range(tri_count):
                vals = struct.unpack_from("<12f", data, off)
                tris.append(
                    (
                        (vals[3], vals[4], vals[5]),
                        (vals[6], vals[7], vals[8]),
                        (vals[9], vals[10], vals[11]),
                    )
                )
                off += 50
            return tris

    # ASCII STL fallback
    try:
        text = data.decode("utf-8", errors="ignore")
    except Exception:
        return []
    verts: List[Tuple[float, float, float]] = []
    for line in text.splitlines():
        s = line.strip()
        if s.lower().startswith("vertex "):
            parts = s.split()
            if len(parts) >= 4:
                try:
                    verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
                except ValueError:
                    pass
    tris = []
    for i in range(0, len(verts) - 2, 3):
        tris.append((verts[i], verts[i + 1], verts[i + 2]))
    return tris


def parse_obj_bytes(data: bytes) -> List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]]:
    text = data.decode("utf-8", errors="ignore")
    verts: List[Tuple[float, float, float]] = []
    tris: List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]] = []
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        parts = line.split()
        if parts[0] == "v" and len(parts) >= 4:
            try:
                verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
            except ValueError:
                pass
        elif parts[0] == "f" and len(parts) >= 4:
            idx: List[int] = []
            for tok in parts[1:]:
                v_str = tok.split("/")[0]
                if not v_str:
                    continue
                try:
                    n = int(v_str)
                except ValueError:
                    continue
                i = n - 1 if n > 0 else len(verts) + n
                if 0 <= i < len(verts):
                    idx.append(i)
            for k in range(1, len(idx) - 1):
                tris.append((verts[idx[0]], verts[idx[k]], verts[idx[k + 1]]))
    return tris


def inspect_acis_sat(text: str) -> Dict[str, Any]:
    """Extract summary counts and 3D point bounds from an ACIS SAT text stream."""
    points: List[Tuple[float, float, float]] = []
    bodies = 0
    faces = 0
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("body ") or " body " in s:
            bodies += 1
        elif s.startswith("face ") or " face " in s:
            faces += 1
        m = re.search(r"\bpoint\b.*?(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s+(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s+(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*#", s)
        if m:
            try:
                points.append((float(m.group(1)), float(m.group(2)), float(m.group(3))))
            except ValueError:
                pass
    bbox = None
    if points:
        xs = [p[0] for p in points]
        ys = [p[1] for p in points]
        zs = [p[2] for p in points]
        bbox = [[min(xs), min(ys), min(zs)], [max(xs), max(ys), max(zs)]]
    return {
        "bodies": bodies,
        "faces": faces,
        "point_count": len(points),
        "bbox": bbox,
    }


def make_box_triangles(lo: List[float], hi: List[float]) -> List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]]:
    x0, y0, z0 = lo
    x1, y1, z1 = hi
    if x1 <= x0 or y1 <= y0 or z1 <= z0:
        return []
    v = [
        (x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
        (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1),
    ]
    idx = [
        (0, 2, 1), (0, 3, 2),
        (4, 5, 6), (4, 6, 7),
        (0, 1, 5), (0, 5, 4),
        (1, 2, 6), (1, 6, 5),
        (2, 3, 7), (2, 7, 6),
        (3, 0, 4), (3, 4, 7),
    ]
    return [(v[a], v[b], v[c]) for a, b, c in idx]


def try_solidcraft_import(input_path: Path, out_dir: Path) -> Optional[Dict[str, Any]]:
    """Optional hook for `solidcraft_autodesk_import` when installed in the environment."""
    try:
        import solidcraft_autodesk_import  # type: ignore
    except ImportError:
        return None
    convert_fn = getattr(solidcraft_autodesk_import, "convert", None)
    if callable(convert_fn):
        res = convert_fn(str(input_path), str(out_dir))
        if isinstance(res, dict) and res.get("ok"):
            return res
    return None


# ---------------------------------------------------------------------------
# Fusion 360 (.f3d / .f3z) converter
# ---------------------------------------------------------------------------

def convert_fusion_archive(input_path: Path, out_dir: Path, fmt: str) -> Dict[str, Any]:
    warnings: List[str] = []
    product_tree: List[Dict[str, Any]] = []
    metadata: Dict[str, Any] = {}
    step_blobs: List[Tuple[str, bytes]] = []
    stl_tris: List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]] = []
    acis_summaries: List[Dict[str, Any]] = []

    def inspect_zip(zf: zipfile.ZipFile, prefix: str = "") -> None:
        for info in zf.infolist():
            if info.is_dir():
                continue
            name = info.filename
            lower = name.lower()
            full_name = f"{prefix}{name}"
            if lower.endswith("manifest.json"):
                try:
                    manifest = json.loads(zf.read(info).decode("utf-8", errors="replace"))
                    metadata.setdefault("manifests", []).append({"path": full_name, "data": manifest})
                    asset_name = (
                        manifest.get("name")
                        or manifest.get("assetName")
                        or manifest.get("designName")
                        or manifest.get("title")
                    )
                    if asset_name:
                        metadata["design_name"] = asset_name
                    for child in manifest.get("children", []) or manifest.get("components", []) or []:
                        if isinstance(child, dict):
                            product_tree.append(
                                {
                                    "name": str(child.get("name") or child.get("id") or "Component"),
                                    "kind": str(child.get("kind") or "part"),
                                    "source": full_name,
                                }
                            )
                except Exception as exc:
                    warnings.append(f"could not parse {full_name}: {exc}")
            elif "fusionassetname" in lower:
                try:
                    raw_name = zf.read(info).decode("utf-8", errors="replace").strip()
                    if raw_name:
                        metadata["fusion_asset_name"] = raw_name
                except Exception:
                    pass
            elif lower.endswith((".step", ".stp")):
                blob = zf.read(info)
                if b"ISO-10303-21" in blob or len(blob) > 32:
                    step_blobs.append((full_name, blob))
                    product_tree.append(
                        {"name": Path(name).stem, "kind": "part", "source": full_name, "embedded_format": "step"}
                    )
            elif lower.endswith(".stl"):
                tris = parse_stl_bytes(zf.read(info))
                if tris:
                    stl_tris.extend(tris)
                    product_tree.append(
                        {"name": Path(name).stem, "kind": "part", "source": full_name, "embedded_format": "stl"}
                    )
            elif lower.endswith(".obj"):
                tris = parse_obj_bytes(zf.read(info))
                if tris:
                    stl_tris.extend(tris)
                    product_tree.append(
                        {"name": Path(name).stem, "kind": "part", "source": full_name, "embedded_format": "obj"}
                    )
            elif lower.endswith((".sat", ".smt", ".smb")):
                raw = zf.read(info)
                if lower.endswith((".sat", ".smt")):
                    summary = inspect_acis_sat(raw.decode("utf-8", errors="ignore"))
                    summary["path"] = full_name
                    acis_summaries.append(summary)
                else:
                    acis_summaries.append({"path": full_name, "binary_acis": True, "bytes": len(raw)})
                product_tree.append(
                    {"name": Path(name).stem, "kind": "part", "source": full_name, "embedded_format": "acis"}
                )
            elif lower.endswith(".f3d"):
                # Nested .f3d inside a .f3z assembly archive
                nested_bytes = zf.read(info)
                try:
                    with zipfile.ZipFile(io.BytesIO(nested_bytes)) as nested_zf:
                        inspect_zip(nested_zf, prefix=f"{full_name}::")
                except zipfile.BadZipFile:
                    warnings.append(f"nested archive {full_name} is not a valid ZIP")

    try:
        with zipfile.ZipFile(input_path, "r") as zf:
            metadata["archive_entries"] = len(zf.infolist())
            inspect_zip(zf)
    except zipfile.BadZipFile as exc:
        raise ValueError(f"invalid Fusion 360 archive ({fmt}): {exc}") from exc

    if acis_summaries:
        metadata["acis_streams"] = acis_summaries

    output_format: Optional[str] = None
    output_file: Optional[str] = None
    triangle_count = 0

    if step_blobs:
        # Write the first (largest) embedded STEP directly.
        step_blobs.sort(key=lambda item: len(item[1]), reverse=True)
        out_step = out_dir / "model.step"
        out_step.write_bytes(step_blobs[0][1])
        output_format = "step"
        output_file = out_step.name
        if len(step_blobs) > 1:
            warnings.append(
                f"archive contains {len(step_blobs)} embedded STEP files; exported largest ({step_blobs[0][0]})"
            )
    elif stl_tris:
        out_stl = out_dir / "model.stl"
        triangle_count = write_binary_stl(stl_tris, out_stl)
        output_format = "stl"
        output_file = out_stl.name
    elif acis_summaries:
        # If ACIS SAT yielded a valid 3D point bounding box, synthesize a bounding proxy STL with warning.
        proxy_tris: List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]] = []
        for s in acis_summaries:
            bb = s.get("bbox")
            if bb:
                proxy_tris.extend(make_box_triangles(bb[0], bb[1]))
        if proxy_tris:
            out_stl = out_dir / "model.stl"
            triangle_count = write_binary_stl(proxy_tris, out_stl)
            output_format = "stl"
            output_file = out_stl.name
            warnings.append(
                "Fusion archive contains proprietary ACIS bodies without embedded STEP/mesh; "
                "generated bounding proxy STL from ACIS vertex extents. Export as STEP from Fusion 360 for exact B-Rep."
            )
        else:
            warnings.append(
                "Fusion archive contains proprietary ACIS/SMB bodies without embedded STEP or mesh preview. "
                "Install solidcraft_autodesk_import or export as STEP (.step) from Fusion 360 for exact B-Rep."
            )
    else:
        warnings.append("no embedded STEP, mesh, or ACIS geometry streams found in Fusion archive")

    if not product_tree:
        design_name = metadata.get("design_name") or metadata.get("fusion_asset_name") or input_path.stem
        product_tree.append({"name": str(design_name), "kind": "assembly" if fmt == "f3z" else "part"})

    return {
        "ok": True,
        "format": fmt,
        "source_file": input_path.name,
        "output_format": output_format,
        "output_file": output_file,
        "part_count": len(product_tree),
        "triangle_count": triangle_count,
        "product_tree": product_tree,
        "metadata": metadata,
        "warnings": warnings,
    }


# ---------------------------------------------------------------------------
# Autodesk Inventor (.ipt / .iam) OLE2 converter
# ---------------------------------------------------------------------------

def _read_ole2_streams(input_path: Path) -> Tuple[List[str], Dict[str, bytes], str]:
    """Read OLE2 streams via optional `olefile` or built-in pure-Python `Ole2Reader`."""
    raw = input_path.read_bytes()
    if len(raw) < 512 or raw[:8] != OLE2_MAGIC:
        raise ValueError("not a valid Inventor OLE2 Compound Binary file")

    try:
        import olefile  # type: ignore

        streams: Dict[str, bytes] = {}
        storages: List[str] = []
        with olefile.OleFileIO(io.BytesIO(raw)) as ole:
            for entry in ole.listdir(streams=True, storages=True):
                joined = "/".join(entry)
                if ole.get_type(entry) == olefile.STGTY_STREAM:
                    streams[joined] = ole.openstream(entry).read()
                elif ole.get_type(entry) == olefile.STGTY_STORAGE:
                    storages.append(joined)
        return storages, streams, "olefile"
    except ImportError:
        reader = Ole2Reader(raw)
        streams = {}
        for name in reader.list_streams():
            data = reader.read_stream(name)
            if data is not None:
                streams[name] = data
        return reader.list_storages(), streams, "builtin_ole2"


def convert_inventor_ole2(input_path: Path, out_dir: Path, fmt: str) -> Dict[str, Any]:
    storages, streams, backend = _read_ole2_streams(input_path)
    warnings: List[str] = []
    product_tree: List[Dict[str, Any]] = []
    metadata: Dict[str, Any] = {
        "ole2_backend": backend,
        "storages": storages,
        "streams": sorted(streams.keys()),
    }

    output_format: Optional[str] = None
    output_file: Optional[str] = None
    triangle_count = 0
    acis_summaries: List[Dict[str, Any]] = []
    step_found: Optional[bytes] = None
    stl_tris: List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]] = []

    for sname, sdata in streams.items():
        # Check for embedded STEP payload
        idx_step = sdata.find(b"ISO-10303-21;")
        if idx_step != -1 and step_found is None:
            end_idx = sdata.find(b"END-ISO-10303-21;", idx_step)
            if end_idx != -1:
                step_found = sdata[idx_step : end_idx + len(b"END-ISO-10303-21;")]
            else:
                step_found = sdata[idx_step:]
        # Check for embedded STL preview stream
        if sname.lower().endswith(".stl") or sdata.startswith(b"solid "):
            tris = parse_stl_bytes(sdata)
            if tris:
                stl_tris.extend(tris)
        # Check for embedded ACIS SAT text stream
        if b"end-of-acis-data" in sdata or b"body $" in sdata:
            summary = inspect_acis_sat(sdata.decode("utf-8", errors="ignore"))
            summary["stream"] = sname
            acis_summaries.append(summary)
        # Extract referenced .ipt/.iam names for assemblies
        if fmt == "iam":
            for m in re.findall(rb"[A-Za-z0-9_\- ]{2,64}\.(?:ipt|iam)", sdata, flags=re.IGNORECASE):
                comp = m.decode("ascii", errors="ignore").strip()
                if comp and not any(n["name"] == comp for n in product_tree):
                    product_tree.append(
                        {
                            "name": comp,
                            "kind": "assembly" if comp.lower().endswith(".iam") else "part",
                            "source": sname,
                        }
                    )

    if acis_summaries:
        metadata["acis_streams"] = acis_summaries

    if step_found is not None:
        out_step = out_dir / "model.step"
        out_step.write_bytes(step_found)
        output_format = "step"
        output_file = out_step.name
    elif stl_tris:
        out_stl = out_dir / "model.stl"
        triangle_count = write_binary_stl(stl_tris, out_stl)
        output_format = "stl"
        output_file = out_stl.name
    elif acis_summaries:
        proxy_tris = []
        for s in acis_summaries:
            bb = s.get("bbox")
            if bb:
                proxy_tris.extend(make_box_triangles(bb[0], bb[1]))
        if proxy_tris:
            out_stl = out_dir / "model.stl"
            triangle_count = write_binary_stl(proxy_tris, out_stl)
            output_format = "stl"
            output_file = out_stl.name
            warnings.append(
                "Inventor OLE2 file contains ACIS SAT geometry; synthesized bounding proxy STL from ACIS extents. "
                "Export as STEP from Inventor for exact B-Rep."
            )
        else:
            warnings.append(
                "Inventor OLE2 file contains proprietary BRep/ACIS streams without embedded STEP/mesh preview. "
                "Install solidcraft_autodesk_import or export as STEP (.step) from Inventor."
            )
    else:
        warnings.append(
            "Inventor OLE2 metadata parsed successfully, but proprietary RSeDb/BRep streams require "
            "solidcraft_autodesk_import or STEP export from Inventor for exact 3D geometry."
        )

    if not product_tree:
        product_tree.append({"name": input_path.stem, "kind": "assembly" if fmt == "iam" else "part"})

    return {
        "ok": True,
        "format": fmt,
        "source_file": input_path.name,
        "output_format": output_format,
        "output_file": output_file,
        "part_count": len(product_tree),
        "triangle_count": triangle_count,
        "product_tree": product_tree,
        "metadata": metadata,
        "warnings": warnings,
    }


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def convert_file(input_path: Path, out_dir: Path) -> Dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    ext = input_path.suffix.lower().lstrip(".")
    if ext not in ("f3d", "f3z", "ipt", "iam"):
        raise ValueError(f"unsupported Autodesk file extension `.{ext}` (expected .f3d, .f3z, .ipt, .iam)")

    external = try_solidcraft_import(input_path, out_dir)
    if external is not None:
        result = external
    elif ext in ("f3d", "f3z"):
        result = convert_fusion_archive(input_path, out_dir, ext)
    else:
        result = convert_inventor_ole2(input_path, out_dir, ext)

    result_path = out_dir / "result.json"
    result_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def main(argv: List[str]) -> int:
    if len(argv) != 3:
        sys.stderr.write("usage: autodesk_convert.py <input> <output_dir>\n")
        return 2
    input_path = Path(argv[1])
    out_dir = Path(argv[2])
    if not input_path.is_file():
        sys.stderr.write(f"error: input file not found: {input_path}\n")
        return 1
    try:
        convert_file(input_path, out_dir)
    except Exception as exc:
        sys.stderr.write(f"error: {exc}\n")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
