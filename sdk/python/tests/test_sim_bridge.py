"""Tests for the pure-stdlib Live Simulation Bridge (`graphicad.sim`)."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import socket
import struct
import sys
import threading
import time
import unittest
import urllib.parse
from dataclasses import dataclass
from typing import Any

# Ensure `sdk/python` is importable when running `python3 -m unittest discover -s sdk/python/tests`
_SDK_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _SDK_ROOT not in sys.path:
    sys.path.insert(0, _SDK_ROOT)

from graphicad import Client, SimBridge, SimControlEvent
from graphicad.sim import (
    SimBridgeError,
    _apply_mask,
    _build_arg_parser,
    apply_control_to_mujoco,
)

_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


@dataclass
class _RecordedFrame:
    fin: bool
    opcode: int
    masked: bool
    length_mode: str  # "7bit", "16bit", or "64bit"
    payload: bytes

    @property
    def text(self) -> str:
        return self.payload.decode("utf-8")

    @property
    def json(self) -> Any:
        return json.loads(self.text)


def _encode_server_frame(opcode: int, payload: bytes, fin: bool = True) -> bytes:
    """Encode an unmasked RFC 6455 server -> client frame."""
    header = bytearray()
    header.append((0x80 if fin else 0x00) | (opcode & 0x0F))
    n = len(payload)
    if n < 126:
        header.append(n)
    elif n <= 0xFFFF:
        header.append(126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", n))
    return bytes(header) + payload


class _LocalWsServer:
    """Minimal RFC 6455 loopback TCP server for deterministic unit testing."""

    def __init__(
        self,
        *,
        initial_messages: list[dict[str, Any]] | None = None,
        reject_status: str | None = None,
        bad_accept: bool = False,
    ) -> None:
        self.initial_messages = initial_messages or []
        self.reject_status = reject_status
        self.bad_accept = bad_accept

        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._sock.bind(("127.0.0.1", 0))
        self._sock.listen(5)
        self._sock.settimeout(0.05)
        self.port = self._sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"

        self._stop = threading.Event()
        self._cond = threading.Condition()
        self._send_lock = threading.Lock()
        self._client_sock: socket.socket | None = None

        self.handshakes: list[dict[str, Any]] = []
        self.frames: list[_RecordedFrame] = []

        self._thread = threading.Thread(target=self._serve, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        with self._send_lock:
            if self._client_sock is not None:
                try:
                    self._client_sock.close()
                except OSError:
                    pass
                self._client_sock = None
        try:
            self._sock.close()
        except OSError:
            pass
        self._thread.join(timeout=2.0)

    def __enter__(self) -> _LocalWsServer:
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()

    def wait_for_frames(
        self,
        predicate: Any,
        timeout: float = 2.0,
    ) -> list[_RecordedFrame]:
        deadline = time.monotonic() + timeout
        with self._cond:
            while not predicate(self.frames):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError(
                        f"Timed out waiting for frames (got {len(self.frames)}: "
                        f"{[(f.opcode, len(f.payload)) for f in self.frames]})"
                    )
                self._cond.wait(timeout=remaining)
            return list(self.frames)

    def send_raw_frame(self, opcode: int, payload: bytes, fin: bool = True) -> None:
        raw = _encode_server_frame(opcode, payload, fin=fin)
        with self._send_lock:
            assert self._client_sock is not None, "no connected client"
            self._client_sock.sendall(raw)

    def send_json(self, obj: Any) -> None:
        self.send_raw_frame(0x1, json.dumps(obj).encode("utf-8"))

    def send_ping(self, payload: bytes = b"hi") -> None:
        self.send_raw_frame(0x9, payload)

    def send_fragmented_json(self, obj: Any, chunk_size: int = 10) -> None:
        raw = json.dumps(obj).encode("utf-8")
        chunks = [raw[i : i + chunk_size] for i in range(0, len(raw), chunk_size)]
        for idx, chunk in enumerate(chunks):
            opcode = 0x1 if idx == 0 else 0x0
            fin = idx == len(chunks) - 1
            self.send_raw_frame(opcode, chunk, fin=fin)

    def _serve(self) -> None:
        while not self._stop.is_set():
            try:
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            self._handle_client(conn)

    def _handle_client(self, conn: socket.socket) -> None:
        conn.settimeout(0.5)
        buf = bytearray()
        try:
            # 1. Read HTTP Upgrade request
            while b"\r\n\r\n" not in buf:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                buf.extend(chunk)
            sep = buf.find(b"\r\n\r\n")
            header_text = buf[:sep].decode("iso-8859-1")
            del buf[: sep + 4]

            lines = header_text.split("\r\n")
            method, target, version = lines[0].split(" ", 2)
            headers: dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()

            parsed_target = urllib.parse.urlsplit(target)
            query = dict(urllib.parse.parse_qsl(parsed_target.query))

            with self._cond:
                self.handshakes.append(
                    {
                        "method": method,
                        "target": target,
                        "path": parsed_target.path,
                        "query": query,
                        "version": version,
                        "headers": headers,
                    }
                )
                self._cond.notify_all()

            if self.reject_status:
                resp = f"HTTP/1.1 {self.reject_status}\r\nContent-Length: 0\r\n\r\n"
                conn.sendall(resp.encode("ascii"))
                return

            sec_key = headers["sec-websocket-key"]
            accept = base64.b64encode(
                hashlib.sha1((sec_key + _WS_GUID).encode("ascii")).digest()
            ).decode("ascii")
            if self.bad_accept:
                accept = "INVALID_ACCEPT_DIGEST=="

            resp_bytes = (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n"
                "\r\n"
            ).encode("ascii")

            # Coalesce any initial server frames right after HTTP 101 to verify
            # the client preserves trailing TCP bytes after \r\n\r\n.
            for init_msg in self.initial_messages:
                resp_bytes += _encode_server_frame(0x1, json.dumps(init_msg).encode("utf-8"))

            with self._send_lock:
                self._client_sock = conn
                conn.sendall(resp_bytes)

            # 2. Read incoming client WebSocket frames
            while not self._stop.is_set():
                frame = self._read_frame(conn, buf)
                if frame is None:
                    break
                with self._cond:
                    self.frames.append(frame)
                    self._cond.notify_all()
                if frame.opcode == 0x8:
                    # Echo close frame directly on `conn` if still open
                    try:
                        conn.sendall(_encode_server_frame(0x8, frame.payload[:2]))
                    except OSError:
                        pass
                    break
        except OSError:
            pass
        finally:
            with self._send_lock:
                if self._client_sock is conn:
                    self._client_sock = None
            try:
                conn.close()
            except OSError:
                pass

    def _read_exact(self, conn: socket.socket, buf: bytearray, n: int) -> bytes | None:
        while len(buf) < n:
            if self._stop.is_set():
                return None
            try:
                chunk = conn.recv(max(4096, n - len(buf)))
            except socket.timeout:
                continue
            except OSError:
                return None
            if not chunk:
                return None
            buf.extend(chunk)
        out = bytes(buf[:n])
        del buf[:n]
        return out

    def _read_frame(self, conn: socket.socket, buf: bytearray) -> _RecordedFrame | None:
        head = self._read_exact(conn, buf, 2)
        if head is None:
            return None
        b0, b1 = head[0], head[1]
        fin = bool(b0 & 0x80)
        opcode = b0 & 0x0F
        masked = bool(b1 & 0x80)
        length = b1 & 0x7F
        length_mode = "7bit"

        if length == 126:
            length_mode = "16bit"
            ext = self._read_exact(conn, buf, 2)
            if ext is None:
                return None
            length = struct.unpack("!H", ext)[0]
        elif length == 127:
            length_mode = "64bit"
            ext = self._read_exact(conn, buf, 8)
            if ext is None:
                return None
            length = struct.unpack("!Q", ext)[0]

        mask_key = b""
        if masked:
            mk = self._read_exact(conn, buf, 4)
            if mk is None:
                return None
            mask_key = mk

        payload = self._read_exact(conn, buf, length)
        if payload is None:
            return None
        if masked:
            payload = _apply_mask(payload, mask_key)

        return _RecordedFrame(
            fin=fin,
            opcode=opcode,
            masked=masked,
            length_mode=length_mode,
            payload=payload,
        )


class _MockContact:
    def __init__(
        self,
        pos: list[float],
        frame: list[float],
        geom1: int,
        geom2: int,
        force: float = 0.0,
    ) -> None:
        self.pos = pos
        self.frame = frame
        self.geom1 = geom1
        self.geom2 = geom2
        self.force = force


class _MockMjModel:
    def __init__(self) -> None:
        self.nbody = 2
        self.nq = 2
        self.nv = 2
        self.nu = 2
        self.qpos0 = [0.0, 0.5]
        self.geom_names = ["floor", "robot_foot"]
        self.body_names = ["world", "torso"]
        self.actuator_names = ["hip_motor", "knee_motor"]


class _MockMjData:
    def __init__(self) -> None:
        self.time = 1.25
        self.qpos = [0.1, -0.2]
        self.qvel = [0.5, -0.3]
        self.ctrl = [0.0, 0.0]
        self.xpos = [[0.0, 0.0, 0.0], [0.1, 0.2, 0.85]]
        self.xquat = [[1.0, 0.0, 0.0, 0.0], [0.7071, 0.0, 0.7071, 0.0]]
        self.subtree_com = [[0.05, 0.1, 0.42], [0.1, 0.2, 0.85]]
        self.xfrc_applied = [[0.0] * 6, [0.0] * 6]
        self.ncon = 1
        self.contact = [
            _MockContact(
                pos=[0.1, 0.2, 0.0],
                frame=[0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
                geom1=0,
                geom2=1,
                force=42.5,
            )
        ]


class TestSimBridge(unittest.TestCase):
    def test_masking_edge_cases(self) -> None:
        mask = b"\x37\xfa\x21\x3d"
        for sample in (
            b"",
            b"\x00",
            b"\x00\x00\x00\x00\x00",
            b"hello websocket!",
            bytes(range(256)),
        ):
            masked = _apply_mask(sample, mask)
            self.assertEqual(len(masked), len(sample))
            self.assertEqual(_apply_mask(masked, mask), sample)

    def test_handshake_bearer_and_query_param_and_join_leave_close(self) -> None:
        with _LocalWsServer() as server:
            with SimBridge(
                url=server.url,
                token="gct_secret_123",
                doc_id="doc_abc",
                tab_id="sim_tab_1",
                branch="feat/arm-v2",
                hz=60.0,
            ) as bridge:
                self.assertTrue(bridge.connected)
                frames = server.wait_for_frames(lambda fs: len(fs) >= 1)

                # Verify RFC 6455 HTTP Upgrade handshake
                self.assertEqual(len(server.handshakes), 1)
                hs = server.handshakes[0]
                self.assertEqual(hs["method"], "GET")
                self.assertEqual(hs["path"], "/api/ws/documents/doc_abc/branches/feat%2Farm-v2")
                self.assertEqual(hs["query"].get("token"), "gct_secret_123")
                self.assertEqual(hs["headers"].get("authorization"), "Bearer gct_secret_123")
                self.assertEqual(hs["headers"].get("upgrade").lower(), "websocket")
                self.assertEqual(hs["headers"].get("sec-websocket-version"), "13")

                # Verify sim_join message with is_bridge: True
                join_frame = frames[0]
                self.assertTrue(join_frame.masked)
                self.assertEqual(join_frame.opcode, 0x1)
                self.assertEqual(
                    join_frame.json,
                    {"t": "sim_join", "tab": "sim_tab_1", "is_bridge": True},
                )

            # Exiting context manager must send sim_leave + clean WS Close (1000)
            frames = server.wait_for_frames(
                lambda fs: any(f.opcode == 0x8 for f in fs),
                timeout=2.0,
            )
            text_msgs = [f.json for f in frames if f.opcode == 0x1]
            self.assertIn({"t": "sim_leave", "tab": "sim_tab_1"}, text_msgs)

            close_frame = next(f for f in frames if f.opcode == 0x8)
            self.assertTrue(close_frame.masked)
            code = struct.unpack("!H", close_frame.payload[:2])[0]
            self.assertEqual(code, 1000)

    def test_handshake_rejects_bad_status_and_bad_accept(self) -> None:
        with _LocalWsServer(reject_status="401 Unauthorized") as server:
            bridge = SimBridge(server.url, "bad_tok", "doc1", "tab1")
            with self.assertRaises(SimBridgeError):
                bridge.connect()

        with _LocalWsServer(bad_accept=True) as server:
            bridge = SimBridge(server.url, "tok", "doc1", "tab1")
            with self.assertRaises(SimBridgeError):
                bridge.connect()

    def test_from_client_factory(self) -> None:
        with _LocalWsServer() as server:
            client = Client(server.url, token="gct_from_client")
            self.assertEqual(client.base_url, server.url)
            with SimBridge.from_client(client, "doc_42", "sim_7", branch="main", hz=30.0) as bridge:
                frames = server.wait_for_frames(lambda fs: len(fs) >= 1)
                self.assertEqual(frames[0].json["tab"], "sim_7")
                self.assertEqual(server.handshakes[0]["headers"]["authorization"], "Bearer gct_from_client")
                self.assertEqual(server.handshakes[0]["query"]["token"], "gct_from_client")
                self.assertEqual(bridge.hz, 30.0)

    def test_push_state_small_medium_and_large_frames_and_rate_limit(self) -> None:
        with _LocalWsServer() as server:
            with SimBridge(server.url, "tok", "doc1", "tab1", hz=10.0) as bridge:
                # 1. Small frame (<126 bytes -> 7-bit length)
                sent_small = bridge.push_state(time=0.01, qpos=[0.1], playing=True)
                self.assertTrue(sent_small)
                self.assertEqual(bridge.seq, 1)

                # Immediate second push without force should be rate-limited at 10 Hz
                sent_skipped = bridge.push_state(time=0.02, qpos=[0.2], playing=True)
                self.assertFalse(sent_skipped)
                self.assertEqual(bridge.seq, 1)

                # 2. Medium frame (>126 bytes -> 16-bit extended length) with force=True
                body_poses = [float(i) * 0.1 for i in range(70)]  # 10 bodies
                sent_med = bridge.push_state(
                    time=0.02,
                    qpos=[0.1, 0.2, 0.3],
                    qvel=[0.0, 0.1, -0.1],
                    ctrl=[1.5, -0.5],
                    body_poses=body_poses,
                    com=[0.0, 0.0, 0.5],
                    contacts=[
                        {
                            "pos": [0.0, 0.0, 0.0],
                            "normal": [0.0, 0.0, 1.0],
                            "force": 12.3,
                            "geom_a": "floor",
                            "geom_b": "foot",
                        }
                    ],
                    telemetry={"loss": 0.001, "nan_guard": float("nan")},
                    extra_geoms=[{"type": "sphere", "pos": [1, 2, 3], "size": [0.05]}],
                    playing=True,
                    force=True,
                )
                self.assertTrue(sent_med)
                self.assertEqual(bridge.seq, 2)

                # 3. Large frame (>65535 bytes -> 64-bit extended length)
                huge_poses = [0.12345] * 12000  # > 96 KB JSON
                sent_large = bridge.push_state(
                    time=0.03,
                    qpos=[0.5],
                    body_poses=huge_poses,
                    force=True,
                )
                self.assertTrue(sent_large)
                self.assertEqual(bridge.seq, 3)

                frames = server.wait_for_frames(lambda fs: len(fs) >= 4)
                # frames[0] is sim_join; frames[1..3] are sim_state
                f_small, f_med, f_large = frames[1], frames[2], frames[3]

                self.assertEqual(f_small.length_mode, "7bit")
                self.assertLess(len(f_small.payload), 126)
                self.assertEqual(f_small.json["t"], "sim_state")
                self.assertEqual(f_small.json["seq"], 1)
                self.assertEqual(f_small.json["payload"]["qpos"], [0.1])

                self.assertEqual(f_med.length_mode, "16bit")
                self.assertGreater(len(f_med.payload), 126)
                self.assertLessEqual(len(f_med.payload), 65535)
                med_msg = f_med.json
                self.assertEqual(med_msg["seq"], 2)
                self.assertEqual(med_msg["payload"]["telemetry"]["nan_guard"], 0.0)
                self.assertEqual(len(med_msg["payload"]["body_poses"]), 70)
                self.assertEqual(med_msg["payload"]["contacts"][0]["geom_b"], "foot")

                self.assertEqual(f_large.length_mode, "64bit")
                self.assertGreater(len(f_large.payload), 65535)
                self.assertEqual(f_large.json["seq"], 3)
                self.assertEqual(len(f_large.json["payload"]["body_poses"]), 12000)

    def test_poll_controls_roles_events_pings_fragments_and_non_sim_ignore(self) -> None:
        # Coalesce a document snapshot right behind HTTP 101 to verify leftover handling!
        initial = [{"t": "snapshot", "seq": 10, "doc": {"tabs": {}}}]
        with _LocalWsServer(initial_messages=initial) as server:
            with SimBridge(server.url, "tok", "doc1", "sim_1") as bridge:
                server.wait_for_frames(lambda fs: len(fs) >= 1)

                # Send non-sim op, other-tab control, WS ping, JSON ping, sim_roles,
                # and fragmented sim_control frames!
                server.send_json({"t": "op", "seq": 11, "op": {"op": "noop"}})
                server.send_json({"t": "pong"})
                server.send_json(
                    {"t": "sim_control", "tab": "other_tab", "action": {"kind": "pause"}}
                )
                server.send_ping(b"hb42")
                server.send_json({"t": "ping"})
                server.send_json(
                    {
                        "t": "sim_roles",
                        "tab": "sim_1",
                        "role": "controller",
                        "controller": "user_python",
                        "spectators": 4,
                        "max_spectators": 16,
                    }
                )
                server.send_fragmented_json(
                    {
                        "t": "sim_control",
                        "tab": "sim_1",
                        "action": {"kind": "set_ctrl", "index": 1, "value": 0.75},
                    },
                    chunk_size=12,
                )
                server.send_json(
                    {
                        "t": "sim_control",
                        "tab": "sim_1",
                        "action": {
                            "kind": "perturb",
                            "body": "torso",
                            "force": [15.0, 0.0, 5.0],
                            "torque": [0.0, 1.0, 0.0],
                        },
                    }
                )

                events = bridge.poll_controls(timeout=1.5)
                # Drain in case the second sim_control arrived right after the first
                if len(events) < 2:
                    events.extend(bridge.poll_controls(timeout=1.0))

                self.assertEqual(bridge.role, "controller")
                self.assertEqual(bridge.controller, "user_python")
                self.assertEqual(bridge.spectators, 4)
                self.assertEqual(bridge.max_spectators, 16)

                self.assertEqual(len(events), 2)
                self.assertIsInstance(events[0], SimControlEvent)
                self.assertEqual(events[0].kind, "set_ctrl")
                self.assertEqual(events[0].data, {"index": 1, "value": 0.75})
                self.assertEqual(events[0].raw["t"], "sim_control")

                self.assertEqual(events[1].kind, "perturb")
                self.assertEqual(events[1].data["body"], "torso")
                self.assertEqual(events[1].data["force"], [15.0, 0.0, 5.0])

                # Verify WS Pong and JSON pong replies reached the server
                all_frames = server.wait_for_frames(
                    lambda fs: any(f.opcode == 0xA for f in fs)
                    and any(f.opcode == 0x1 and f.json == {"t": "pong"} for f in fs),
                    timeout=2.0,
                )
                pong_frame = next(f for f in all_frames if f.opcode == 0xA)
                self.assertEqual(pong_frame.payload, b"hb42")

    def test_push_mujoco_with_duck_typed_mock(self) -> None:
        model = _MockMjModel()
        data = _MockMjData()

        with _LocalWsServer() as server:
            with SimBridge(server.url, "tok", "doc1", "sim_mj") as bridge:
                pushed = bridge.push_mujoco(
                    model,
                    data,
                    playing=True,
                    telemetry={"reward": 3.14},
                    extra_geoms=[{"type": "box", "pos": [0, 0, 1], "size": [0.1, 0.1, 0.1]}],
                )
                self.assertTrue(pushed)
                frames = server.wait_for_frames(lambda fs: len(fs) >= 2)
                msg = frames[1].json

                self.assertEqual(msg["t"], "sim_state")
                self.assertEqual(msg["tab"], "sim_mj")
                self.assertEqual(msg["seq"], 1)

                p = msg["payload"]
                self.assertAlmostEqual(p["time"], 1.25)
                self.assertTrue(p["playing"])
                self.assertEqual(p["qpos"], [0.1, -0.2])
                self.assertEqual(p["qvel"], [0.5, -0.3])
                self.assertEqual(p["ctrl"], [0.0, 0.0])
                # Flattened [x,y,z,qw,qx,qy,qz] per body
                self.assertEqual(
                    p["body_poses"],
                    [
                        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
                        0.1, 0.2, 0.85, 0.7071, 0.0, 0.7071, 0.0,
                    ],
                )
                self.assertEqual(p["com"], [0.05, 0.1, 0.42])
                self.assertEqual(
                    p["contacts"],
                    [
                        {
                            "pos": [0.1, 0.2, 0.0],
                            "normal": [0.0, 0.0, 1.0],
                            "force": 42.5,
                            "geom_a": "floor",
                            "geom_b": "robot_foot",
                        }
                    ],
                )
                self.assertEqual(p["telemetry"], {"reward": 3.14})
                self.assertEqual(len(p["extra_geoms"]), 1)

    def test_apply_control_to_mujoco_all_actions(self) -> None:
        model = _MockMjModel()
        data = _MockMjData()
        state: dict[str, Any] = {"playing": True}

        # pause / play
        self.assertTrue(apply_control_to_mujoco(SimControlEvent("pause"), model, data, state))
        self.assertFalse(state["playing"])
        self.assertTrue(apply_control_to_mujoco(SimControlEvent("play"), model, data, state))
        self.assertTrue(state["playing"])

        # set_ctrl by index, by actuator name, and by list
        self.assertTrue(
            apply_control_to_mujoco(
                SimControlEvent("set_ctrl", {"index": 0, "value": 2.5}),
                model,
                data,
                state,
            )
        )
        self.assertEqual(data.ctrl[0], 2.5)

        self.assertTrue(
            apply_control_to_mujoco(
                SimControlEvent("set_ctrl", {"actuator": "knee_motor", "value": -1.25}),
                model,
                data,
                state,
            )
        )
        self.assertEqual(data.ctrl[1], -1.25)

        self.assertTrue(
            apply_control_to_mujoco(
                SimControlEvent("set_ctrl", {"ctrl": [0.4, 0.8]}),
                model,
                data,
                state,
            )
        )
        self.assertEqual(data.ctrl, [0.4, 0.8])

        # perturb by body name + duration, then clear
        self.assertTrue(
            apply_control_to_mujoco(
                SimControlEvent(
                    "perturb",
                    {
                        "body": "torso",
                        "force": [10.0, -2.0, 3.0],
                        "torque": [0.1, 0.2, 0.3],
                        "duration": 0.25,
                    },
                ),
                model,
                data,
                state,
            )
        )
        self.assertEqual(data.xfrc_applied[1], [10.0, -2.0, 3.0, 0.1, 0.2, 0.3])
        self.assertEqual(state["perturb_body"], 1)
        self.assertIn("perturb_until", state)

        # reset restores qpos0, zeroes qvel/ctrl/xfrc/time
        self.assertTrue(apply_control_to_mujoco(SimControlEvent("reset"), model, data, state))
        self.assertEqual(data.time, 0.0)
        self.assertEqual(data.qpos, [0.0, 0.5])
        self.assertEqual(data.qvel, [0.0, 0.0])
        self.assertEqual(data.ctrl, [0.0, 0.0])
        self.assertEqual(data.xfrc_applied[1], [0.0] * 6)
        self.assertNotIn("perturb_until", state)

        # unknown action returns False cleanly
        self.assertFalse(apply_control_to_mujoco(SimControlEvent("unknown_cmd"), model, data, state))

    def test_server_to_client_16bit_64bit_sim_full_ping_and_server_close(self) -> None:
        with _LocalWsServer() as server:
            with SimBridge(server.url, "tok", "doc1", "sim_big") as bridge:
                server.wait_for_frames(lambda fs: len(fs) >= 1)

                # Client heartbeat ping()
                bridge.ping()
                server.wait_for_frames(
                    lambda fs: any(f.opcode == 0x1 and f.json == {"t": "ping"} for f in fs)
                )

                # Server -> Client 16-bit frame (>126 bytes)
                med_note = "m" * 300
                server.send_json(
                    {
                        "t": "sim_control",
                        "tab": "sim_big",
                        "action": {"kind": "set_ctrl", "index": 0, "value": 1.0, "note": med_note},
                    }
                )
                # Server -> Client 64-bit frame (>65535 bytes)
                big_note = "b" * 70000
                server.send_json(
                    {
                        "t": "sim_control",
                        "tab": "sim_big",
                        "action": {"kind": "reset", "note": big_note},
                    }
                )
                # Server -> Client sim_full
                server.send_json(
                    {
                        "t": "sim_full",
                        "tab": "sim_big",
                        "reason": "max spectators reached",
                        "spectators": 16,
                        "max_spectators": 16,
                    }
                )

                events: list[SimControlEvent] = []
                deadline = time.monotonic() + 2.0
                while (len(events) < 2 or bridge.sim_full_reason is None) and time.monotonic() < deadline:
                    events.extend(bridge.poll_controls(timeout=0.05))

                self.assertEqual(len(events), 2)
                self.assertEqual(events[0].kind, "set_ctrl")
                self.assertEqual(events[0].data["note"], med_note)
                self.assertEqual(events[1].kind, "reset")
                self.assertEqual(events[1].data["note"], big_note)
                self.assertEqual(bridge.role, "queued")
                self.assertEqual(bridge.sim_full_reason, "max spectators reached")
                self.assertEqual(bridge.spectators, 16)

                # Server-initiated WS Close frame cleanly marks bridge disconnected
                server.send_raw_frame(0x8, struct.pack("!H", 1000))
                self.assertEqual(bridge.poll_controls(timeout=1.0), [])
                self.assertFalse(bridge.connected)

    def test_cli_arg_parser(self) -> None:
        parser = _build_arg_parser()
        args = parser.parse_args(
            [
                "--url",
                "https://cad.example.com",
                "--token",
                "gct_cli",
                "--doc",
                "doc_9",
                "--tab",
                "tab_sim",
                "--model",
                "scene.xml",
                "--hz",
                "30",
            ]
        )
        self.assertEqual(args.url, "https://cad.example.com")
        self.assertEqual(args.token, "gct_cli")
        self.assertEqual(args.doc, "doc_9")
        self.assertEqual(args.tab, "tab_sim")
        self.assertEqual(args.branch, "main")
        self.assertEqual(args.model, "scene.xml")
        self.assertEqual(args.hz, 30.0)


if __name__ == "__main__":
    unittest.main()
