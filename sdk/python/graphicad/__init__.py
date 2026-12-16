"""GraphiCAD Python SDK — automate documents, features, versions and exports.

Standard library only. Authenticate with a personal API token
(Account → API tokens, or POST /api/auth/tokens):

    from graphicad import Client
    gc = Client("https://cad.example.com", token="gct_...")
    doc = gc.create_document(project_id, "Bracket")
    ps = gc.part_studio(doc["id"])
    sk = ps.add_rectangle_sketch(40, 20, plane="top")
    ps.add_extrude(sk, "10 mm")
    gc.export(doc["id"], "main", ps.tab_id, "step", "bracket.step")
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .sim import SimBridge, SimControlEvent

__all__ = ["Client", "PartStudio", "GraphiCADError", "SimBridge", "SimControlEvent"]
__version__ = "0.1.0"


def __getattr__(name: str) -> Any:
    if name in ("SimBridge", "SimControlEvent"):
        from . import sim

        return getattr(sim, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


class GraphiCADError(Exception):
    def __init__(self, status: int, message: str, body: Any = None):
        super().__init__(f"{status}: {message}")
        self.status, self.message, self.body = status, message, body


class Client:
    """Thin REST client for gc-server (see services/gc-server/README.md)."""

    def __init__(self, base_url: str, token: str | None = None, timeout: float = 60.0):
        self.base_url = base_url.rstrip("/")
        self.base = self.base_url + "/api"
        self.token = token
        self.timeout = timeout

    # ------------------------------------------------------------- transport
    def request(self, method: str, path: str, body: Any = None, raw: bool = False) -> Any:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method)
        if data is not None:
            req.add_header("content-type", "application/json")
        if self.token:
            req.add_header("authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                payload = r.read()
                if raw:
                    return payload
                return json.loads(payload) if payload else None
        except urllib.error.HTTPError as e:
            text = e.read().decode(errors="replace")
            try:
                msg = json.loads(text)["error"]["message"]
            except Exception:  # noqa: BLE001
                msg = text or e.reason
            raise GraphiCADError(e.code, msg, text) from None

    # ------------------------------------------------------------- account
    def login(self, email: str, password: str, code: str | None = None) -> dict:
        """Sign in with a password. Accounts with two-step verification need
        `code`: 6 digits from the authenticator app, or a recovery code.
        (Scripts usually use a personal access token instead: `Client(url, token=...)`.)
        """
        r = self.request("POST", "/auth/login", {"email": email, "password": password})
        if r.get("mfa_required"):
            if r.get("step") == "enroll":
                raise GraphiCADError(403, f"{r.get('required_by') or 'Your organization'} requires two-step verification: set it up by signing in to the web app once", r)
            if code is None:
                raise GraphiCADError(401, "this account uses two-step verification: pass code=", r)
            r = self.request("POST", "/auth/login/2fa", {"pending_token": r["pending_token"], "code": code})
        self.token = r["token"]
        return r

    def me(self) -> dict:
        return self.request("GET", "/auth/me")

    # ------------------------------------------------------------- projects & documents
    def projects(self) -> list[dict]:
        return self.request("GET", "/projects")

    def create_project(self, org_id: str, name: str, description: str = "") -> dict:
        return self.request("POST", "/projects", {"org_id": org_id, "name": name, "description": description})

    def documents(self, q: str | None = None, project_id: str | None = None) -> list[dict]:
        qs = urllib.parse.urlencode({k: v for k, v in {"q": q, "project_id": project_id}.items() if v})
        return self.request("GET", f"/documents?{qs}")

    def create_document(self, project_id: str, name: str, template: str = "default") -> dict:
        return self.request("POST", "/documents", {"project_id": project_id, "name": name, "template": template})

    def head(self, doc_id: str, branch: str = "main") -> dict:
        """Current document state of a branch: {seq, content_hash, doc}."""
        return self.request("GET", f"/documents/{doc_id}/branches/{urllib.parse.quote(branch)}")

    def apply(self, doc_id: str, op: dict, branch: str = "main", label: str | None = None) -> dict:
        """Apply one op (see gc_core::ops::Op). Broadcast live to everyone editing.

        `label` names the edit in history instead of the generated summary,
        e.g. "Script: added 12 mounting holes" for a batch op.
        """
        body: dict[str, Any] = {"op": op}
        if label:
            body["label"] = label
        return self.request("POST", f"/documents/{doc_id}/branches/{urllib.parse.quote(branch)}/ops", body)

    def set_document_variable(self, doc_id: str, name: str, expr: str | None, branch: str = "main") -> dict:
        """Set (or, with expr=None, delete) a document variable, which every Component reads by name."""
        return self.apply(doc_id, {"op": "set_doc_variable", "name": name, "expr": expr}, branch)

    def history(self, doc_id: str, branch: str = "main", limit: int = 50) -> dict:
        return self.request("GET", f"/documents/{doc_id}/branches/{urllib.parse.quote(branch)}/history?limit={limit}")

    def create_version(self, doc_id: str, name: str, description: str = "", branch: str = "main") -> dict:
        return self.request("POST", f"/documents/{doc_id}/versions", {"name": name, "description": description, "branch": branch})

    def create_branch(self, doc_id: str, name: str, source: str = "branch:main") -> dict:
        return self.request("POST", f"/documents/{doc_id}/branches", {"name": name, "from": source})

    def diff(self, doc_id: str, from_ref: str, to_ref: str) -> dict:
        qs = urllib.parse.urlencode({"from": from_ref, "to": to_ref})
        return self.request("GET", f"/documents/{doc_id}/diff?{qs}")

    # ------------------------------------------------------------- geometry
    def regenerate(self, doc_id: str, tab_id: str, branch: str = "main") -> dict:
        """Exact regeneration: bodies, per-feature status, mass properties."""
        return self.request("POST", f"/documents/{doc_id}/branches/{urllib.parse.quote(branch)}/regenerate", {"tab_id": tab_id})

    def export(self, doc_id: str, branch: str, tab_id: str, fmt: str, path: str | None = None) -> bytes:
        """Export `step`, `stl` or `dxf` (flat pattern). Writes to `path` when given."""
        data = self.request("POST", f"/documents/{doc_id}/branches/{urllib.parse.quote(branch)}/export", {"tab_id": tab_id, "format": fmt}, raw=True)
        if path:
            with open(path, "wb") as f:
                f.write(data)
        return data

    def part_studio(self, doc_id: str, tab_id: str | None = None, branch: str = "main") -> "PartStudio":
        doc = self.head(doc_id, branch)["doc"]
        if tab_id is None:
            tab_id = next(t["id"] for t in doc["tabs"].values() if t["kind"]["type"] == "part_studio")
        return PartStudio(self, doc_id, tab_id, branch)

    # ------------------------------------------------------------- reviews
    def review(self, doc_id: str, review_id: str) -> dict:
        """A design review with `merge_status` and `verdicts`, every verdict given (oldest first)."""
        return self.request("GET", f"/documents/{doc_id}/reviews/{review_id}")

    # ------------------------------------------------------------- organisation
    def members(self, org_id: str) -> list[dict]:
        """Org members; admins also get each one's `last_active_at` (ms, or None)."""
        return self.request("GET", f"/orgs/{org_id}/members")

    def invite(self, org_id: str, email: str, role: str = "member") -> dict:
        """Invite by email: an existing user joins at once, others when they sign up (emailed with SMTP)."""
        return self.request("POST", f"/orgs/{org_id}/invites", {"email": email, "role": role})

    def resend_invite(self, org_id: str, invite_id: str) -> dict:
        """Email a pending invitation again: {invite, emailed}. Without SMTP, share invite["signup_url"]."""
        return self.request("POST", f"/orgs/{org_id}/invites/{invite_id}/resend", {})

    def audit(self, org_id: str, **filters: Any) -> list[dict]:
        """Audit entries, newest first. Filters: action, actor_id, target_id, since, until, limit."""
        qs = urllib.parse.urlencode({k: v for k, v in filters.items() if v is not None})
        return self.request("GET", f"/orgs/{org_id}/audit?{qs}")

    def audit_all(self, org_id: str, page: int = 500, **filters: Any):
        """Every matching audit entry, newest first, paged by id so none is skipped."""
        before = None
        while True:
            rows = self.audit(org_id, limit=page, before=before, **filters)
            yield from rows
            if len(rows) < page:
                return
            before = rows[-1]["id"]

    # ------------------------------------------------------------- learn
    def lesson_progress(self) -> dict:
        """Your lesson progress: {lesson_id: {done, total, completed_at, updated_at}}."""
        return self.request("GET", "/me/lessons")

    def record_lesson(self, lesson_id: str, done: int, total: int) -> dict:
        """Record a run of a lesson; the server keeps the best run and the first completion."""
        return self.request("PUT", f"/me/lessons/{urllib.parse.quote(lesson_id)}", {"done": done, "total": total})

    # ------------------------------------------------------------- comments
    # ------------------------------------------------------------- webhooks (org admins)
    def webhooks(self, org_id: str) -> list[dict]:
        return self.request("GET", f"/orgs/{org_id}/webhooks")

    def create_webhook(self, org_id: str, url: str, events: list[str], description: str = "") -> dict:
        """Register a webhook; the result's `secret` (shown once) signs every delivery."""
        return self.request("POST", f"/orgs/{org_id}/webhooks", {"url": url, "events": events, "description": description})

    def webhook_deliveries(self, org_id: str, webhook_id: str, limit: int = 50) -> list[dict]:
        return self.request("GET", f"/orgs/{org_id}/webhooks/{webhook_id}/deliveries?limit={limit}")

    @staticmethod
    def verify_webhook(signature_header: str, body: bytes, secret: str, tolerance: int = 300) -> bool:
        """Check an `X-Thrivima-Signature` header against the raw request body."""
        import hashlib
        import hmac
        import time

        parts = [p.split("=", 1) for p in signature_header.split(",") if "=" in p]
        t = next((v for k, v in parts if k.strip() == "t"), None)
        if t is None or not t.isdigit() or abs(time.time() - int(t)) > tolerance:
            return False
        want = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
        return any(hmac.compare_digest(want, v) for k, v in parts if k.strip() == "v1")

    def comment(self, doc_id: str, body: str, tab_id: str | None = None) -> dict:
        return self.request("POST", f"/documents/{doc_id}/comments", {"body": body, "anchor": {"tab_id": tab_id} if tab_id else None})


def _expr(v: Any) -> dict:
    return {"t": "expr", "v": v if isinstance(v, str) else f"{v} mm"}


class PartStudio:
    """Helpers that create features with ops (same as clicking in the UI)."""

    def __init__(self, client: Client, doc_id: str, tab_id: str, branch: str = "main"):
        self.c, self.doc_id, self.tab_id, self.branch = client, doc_id, tab_id, branch
        self._n = 0

    def _id(self, prefix: str) -> str:
        self._n += 1
        return f"{prefix}{int(time.time() * 1000):x}{self._n}"

    def _order(self) -> str:
        doc = self.c.head(self.doc_id, self.branch)["doc"]
        feats = doc["tabs"][self.tab_id]["kind"]["features"].values()
        last = max((f["order"] for f in feats), default="")
        return last + "V"  # sorts after every existing key

    def add_feature(self, kind: str, name: str, params: dict) -> str:
        fid = self._id("f")
        feature = {"id": fid, "name": name, "order": self._order(), "kind": kind, "params": params, "suppressed": False}
        self.c.apply(self.doc_id, {"op": "add_feature", "tab": self.tab_id, "feature": feature}, self.branch)
        return fid

    def set_variable(self, name: str, expr: str) -> None:
        self.c.apply(self.doc_id, {"op": "set_variable", "tab": self.tab_id, "name": name, "expr": expr}, self.branch)

    def set_param(self, feature_id: str, key: str, value: dict) -> None:
        self.c.apply(self.doc_id, {"op": "set_param", "tab": self.tab_id, "feature": feature_id, "key": key, "value": value}, self.branch)

    def add_rectangle_sketch(self, width: float, height: float, plane: str = "top", width_expr: str | None = None) -> str:
        pts = [("a", 0, 0), ("b", width, 0), ("c", width, height), ("d", 0, height)]
        geometry = {
            "points": [{"id": i, "x": x, "y": y} for i, x, y in pts],
            "entities": [{"type": "line", "id": f"l{k}", "p1": pts[k][0], "p2": pts[(k + 1) % 4][0]} for k in range(4)],
            "constraints": [
                {"type": "fix", "p": "a", "x": 0, "y": 0},
                {"type": "horizontal", "line": "l0"}, {"type": "horizontal", "line": "l2"},
                {"type": "vertical", "line": "l1"}, {"type": "vertical", "line": "l3"},
                {"type": "length", "line": "l0", "d": width, **({"expr": width_expr} if width_expr else {})},
                {"type": "length", "line": "l1", "d": height},
            ],
        }
        return self.add_feature("sketch", "Sketch", {"plane": {"t": "refs", "v": [f"plane:{plane}"]}, "geometry": {"t": "json", "v": geometry}})

    def add_extrude(self, sketch_id: str, depth: Any, region: str = "l0+l1+l2+l3", operation: str = "new") -> str:
        return self.add_feature("extrude", "Extrude", {
            "profiles": {"t": "refs", "v": [f"region:{sketch_id}:{region}"]},
            "depth": _expr(depth),
            "operation": {"t": "choice", "v": operation},
        })

    def add_script(self, source: str, values: dict | None = None, name: str = "Custom feature") -> str:
        return self.add_feature("script", name, {"source": {"t": "text", "v": source}, "values": {"t": "json", "v": values or {}}})

    def regenerate(self) -> dict:
        return self.c.regenerate(self.doc_id, self.tab_id, self.branch)
