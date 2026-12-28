#!/usr/bin/env python3
"""Unit tests for tools/autodesk_convert.py."""

from __future__ import annotations

import io
import json
import struct
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import autodesk_convert as ac


SAMPLE_STEP = b"""ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic STEP'),'2;1');
FILE_NAME('part.step','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
ENDSEC;
END-ISO-10303-21;
"""

SAMPLE_ASCII_STL = b"""solid tri
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 10 0 0
      vertex 0 10 0
    endloop
  endfacet
endsolid tri
"""


def build_synthetic_ole2(streams: dict[str, bytes]) -> bytes:
    """Build a minimal valid 512-byte-sector OLE2 Compound Binary file with regular FAT streams."""
    sector_size = 512
    # Sector layout:
    #   sector 0: FAT
    #   sector 1: Directory (up to 4 entries of 128 bytes)
    #   sector 2+: Stream payloads (1+ sectors each; pad all streams >= 4096 bytes so regular FAT is used)
    dir_entries: list[bytes] = []
    stream_sectors: list[bytes] = []
    fat = [ac.FREE_SECT] * 128
    fat[0] = ac.FATSECT
    fat[1] = ac.ENDOFCHAIN
    next_sect = 2

    def make_dir_entry(
        name: str,
        obj_type: int,
        start: int,
        size: int,
        left_sib: int = ac.NOSTREAM,
        right_sib: int = ac.NOSTREAM,
        child: int = ac.NOSTREAM,
    ) -> bytes:
        buf = bytearray(128)
        encoded = (name + "\x00").encode("utf-16-le")
        buf[: len(encoded)] = encoded
        struct.pack_into("<H", buf, 64, len(encoded))
        buf[66] = obj_type
        buf[67] = 1  # black node
        struct.pack_into("<III", buf, 68, left_sib, right_sib, child)
        struct.pack_into("<I", buf, 116, start)
        struct.pack_into("<I", buf, 120, size)
        return bytes(buf)

    stream_items = list(streams.items())
    dir_entries.append(
        make_dir_entry("Root Entry", 5, ac.ENDOFCHAIN, 0, child=1 if stream_items else ac.NOSTREAM)
    )
    for idx, (sname, payload) in enumerate(stream_items):
        # Pad payload to >= 4096 bytes so mini-stream isn't needed; store actual size or padded size.
        actual_size = max(len(payload), 4096)
        padded = payload.ljust(actual_size, b"\x00")
        n_sects = (len(padded) + sector_size - 1) // sector_size
        start_sect = next_sect
        for i in range(n_sects):
            chunk = padded[i * sector_size : (i + 1) * sector_size].ljust(sector_size, b"\x00")
            stream_sectors.append(chunk)
            fat[next_sect] = next_sect + 1 if i + 1 < n_sects else ac.ENDOFCHAIN
            next_sect += 1
        right_sib = idx + 2 if idx + 1 < len(stream_items) else ac.NOSTREAM
        dir_entries.append(make_dir_entry(sname, 2, start_sect, actual_size, right_sib=right_sib))

    dir_sector = b"".join(dir_entries).ljust(sector_size, b"\x00")
    fat_sector = struct.pack("<128I", *fat)

    header = bytearray(sector_size)
    header[0:8] = ac.OLE2_MAGIC
    struct.pack_into("<H", header, 24, 0x003E)  # minor version
    struct.pack_into("<H", header, 26, 0x0003)  # major version 3
    struct.pack_into("<H", header, 28, 0xFFFE)  # little-endian BOM
    struct.pack_into("<H", header, 30, 9)  # sector_shift = 9 (512 bytes)
    struct.pack_into("<H", header, 32, 6)  # mini_sector_shift = 6 (64 bytes)
    struct.pack_into("<I", header, 44, 1)  # num_fat_sectors
    struct.pack_into("<I", header, 48, 1)  # first_dir_sector = 1
    struct.pack_into("<I", header, 56, 4096)  # mini_cutoff
    struct.pack_into("<I", header, 60, ac.ENDOFCHAIN)  # first_mini_fat_sector
    struct.pack_into("<I", header, 64, 0)  # num_mini_fat_sectors
    struct.pack_into("<I", header, 68, ac.ENDOFCHAIN)  # first_difat_sector
    struct.pack_into("<I", header, 72, 0)  # num_difat_sectors
    difat = [0] + [ac.FREE_SECT] * 108
    struct.pack_into("<109I", header, 76, *difat)

    return bytes(header) + fat_sector + dir_sector + b"".join(stream_sectors)


class TestAutodeskConvert(unittest.TestCase):
    def test_f3d_with_embedded_step_and_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            f3d_path = tmp_path / "bracket.f3d"
            out_dir = tmp_path / "out"
            manifest = {"name": "MotorBracket", "children": [{"name": "BasePlate", "kind": "part"}]}
            with zipfile.ZipFile(f3d_path, "w", zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("Manifest.json", json.dumps(manifest))
                zf.writestr("FusionAssetName", "MotorBracket")
                zf.writestr("Breps/BasePlate.step", SAMPLE_STEP)

            res = ac.convert_file(f3d_path, out_dir)
            self.assertTrue(res["ok"])
            self.assertEqual(res["format"], "f3d")
            self.assertEqual(res["output_format"], "step")
            self.assertEqual(res["output_file"], "model.step")
            self.assertGreaterEqual(res["part_count"], 1)
            self.assertTrue((out_dir / "model.step").is_file())
            self.assertIn(b"ISO-10303-21", (out_dir / "model.step").read_bytes())
            self.assertTrue((out_dir / "result.json").is_file())

    def test_f3z_with_nested_f3d_and_stl(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            f3z_path = tmp_path / "assembly.f3z"
            out_dir = tmp_path / "out"

            nested_buf = io.BytesIO()
            with zipfile.ZipFile(nested_buf, "w", zipfile.ZIP_DEFLATED) as nzf:
                nzf.writestr("manifest.json", json.dumps({"name": "SubPart"}))
                nzf.writestr("preview.stl", SAMPLE_ASCII_STL)

            with zipfile.ZipFile(f3z_path, "w", zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("sub_assembly.f3d", nested_buf.getvalue())

            res = ac.convert_file(f3z_path, out_dir)
            self.assertTrue(res["ok"])
            self.assertEqual(res["format"], "f3z")
            self.assertEqual(res["output_format"], "stl")
            self.assertEqual(res["triangle_count"], 1)
            stl_bytes = (out_dir / "model.stl").read_bytes()
            self.assertEqual(len(stl_bytes), 84 + 50)
            self.assertEqual(struct.unpack_from("<I", stl_bytes, 80)[0], 1)

    def test_f3d_with_acis_sat_generates_proxy_and_warning(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            f3d_path = tmp_path / "acis_only.f3d"
            out_dir = tmp_path / "out"
            sat_data = (
                "700 0 1 0\n"
                "body $-1 $1 $-1 $-1 #\n"
                "point $-1 0.0 0.0 0.0 #\n"
                "point $-1 20.0 10.0 5.0 #\n"
                "End-of-ACIS-data\n"
            )
            with zipfile.ZipFile(f3d_path, "w") as zf:
                zf.writestr("Breps/solid.sat", sat_data)

            res = ac.convert_file(f3d_path, out_dir)
            self.assertTrue(res["ok"])
            self.assertEqual(res["output_format"], "stl")
            self.assertEqual(res["triangle_count"], 12)
            self.assertTrue(any("ACIS" in w for w in res["warnings"]))

    def test_inventor_ipt_ole2_reader_extracts_streams_and_geometry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            ipt_path = tmp_path / "flange.ipt"
            out_dir = tmp_path / "out"
            ole_bytes = build_synthetic_ole2(
                {
                    "RSeDb": b"Inventor Part Metadata",
                    "BRepStream": b"PREFIX" + SAMPLE_STEP + b"SUFFIX",
                }
            )
            ipt_path.write_bytes(ole_bytes)

            # Verify built-in pure-Python OLE2 reader directly too
            reader = ac.Ole2Reader(ole_bytes)
            self.assertIn("RSeDb", reader.list_streams())
            self.assertIn("BRepStream", reader.list_streams())

            res = ac.convert_file(ipt_path, out_dir)
            self.assertTrue(res["ok"])
            self.assertEqual(res["format"], "ipt")
            self.assertEqual(res["output_format"], "step")
            self.assertTrue((out_dir / "model.step").is_file())
            self.assertIn(b"ISO-10303-21", (out_dir / "model.step").read_bytes())

    def test_rejects_unsupported_extension(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "bad.txt"
            p.write_text("hello", encoding="utf-8")
            with self.assertRaises(ValueError):
                ac.convert_file(p, Path(tmp) / "out")


if __name__ == "__main__":
    unittest.main()
