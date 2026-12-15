#!/usr/bin/env python3
"""Example 3: example 2 in Python. Claude builds a part through GraphiCAD's hosted MCP endpoint with the Claude
API's MCP connector; Anthropic's API connects to <GC_URL>/api/mcp with your personal access token.

NEEDS AN API KEY: ANTHROPIC_API_KEY (or an `ant auth login` profile). Never commit it.
The GraphiCAD server must be reachable from the internet over HTTPS (Anthropic's servers make the MCP connection).

    pip install anthropic
    GC_URL=https://cad.example.com GC_TOKEN=gcp_... ANTHROPIC_API_KEY=sk-ant-... python remote_agent.py ["your request"]
    python remote_agent.py --dry-run     # print the request (token redacted) without calling the API; no SDK needed
    python remote_agent.py --all-tools   # offer every GraphiCAD tool instead of the modelling subset
"""

from __future__ import annotations

import copy
import json
import os
import re
import sys

ASK = (
    "Create a GraphiCAD document named 'Remote MCP example' and model a 60 x 40 x 8 mm mounting plate in its "
    "Component, with a 5 mm through hole 6 mm in from each corner and 3 mm fillets on the four vertical outer "
    "edges. Then read the part's volume with list_bodies and end your answer with one line: VOLUME_MM3=<the volume>."
)

# The tools a modelling task needs; offering ~20 of the ~190 keeps every request smaller and cheaper.
MODELLING = [
    "list_documents", "create_document", "get_document", "get_feature_catalog", "create_sketch", "edit_sketch",
    "add_extrude", "add_revolve", "add_hole", "add_fillet", "add_chamfer", "add_shell", "add_linear_pattern",
    "add_mirror", "edit_feature", "set_variable", "list_features", "list_bodies", "find_faces", "find_edges", "measure",
]

SYSTEM = (
    "You build CAD models in GraphiCAD through its MCP tools. Lengths are millimetres. Never guess face or edge "
    "references: find them with find_faces or find_edges. If a tool call fails, read its error, fix the arguments "
    "and try again."
)


def build_request(gc_url: str, token: str, ask: str, all_tools: bool) -> dict:
    toolset: dict = {"type": "mcp_toolset", "mcp_server_name": "graphicad"}
    if not all_tools:
        toolset["default_config"] = {"enabled": False}
        toolset["configs"] = {name: {"enabled": True} for name in MODELLING}
    return {
        "model": "claude-opus-5-5",
        "max_tokens": 64000,
        "thinking": {"type": "adaptive"},
        "output_config": {"effort": "high"},
        # The MCP connector, plus server-side refusal fallback (a declined request is retried on a fallback model).
        "betas": ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"],
        "fallbacks": "default",
        "system": SYSTEM,
        "mcp_servers": [
            {"type": "url", "name": "graphicad", "url": f"{gc_url}/api/mcp", "authorization_token": token}
        ],
        "tools": [toolset],
        "messages": [{"role": "user", "content": ask}],
    }


def short(value: object, n: int = 160) -> str:
    s = value if isinstance(value, str) else json.dumps(value)
    return s if len(s) <= n else s[:n] + "…"


def main(argv: list[str]) -> int:
    dry_run = "--dry-run" in argv
    all_tools = "--all-tools" in argv
    ask = next((a for a in argv if not a.startswith("--")), ASK)
    gc_url = os.environ.get("GC_URL", "").rstrip("/")
    token = os.environ.get("GC_TOKEN", "")
    if not dry_run and (not gc_url or not token):
        print("Set GC_URL (your GraphiCAD server, https://...) and GC_TOKEN (a personal access token).", file=sys.stderr)
        return 2

    request = build_request(gc_url or "https://cad.example.com", token or "gcp_...", ask, all_tools)
    if dry_run:
        shown = copy.deepcopy(request)
        shown["mcp_servers"][0]["authorization_token"] = "<GC_TOKEN, redacted>"
        print(json.dumps(shown, indent=1))
        return 0

    import anthropic

    client = anthropic.Anthropic()
    message = None
    # A long agentic turn can pause (pause_turn): send the conversation back as it is and it carries on.
    for _ in range(10):
        try:
            with client.beta.messages.stream(**request) as stream:
                message = stream.get_final_message()
        except anthropic.AuthenticationError:
            print("The Anthropic API key was refused: set ANTHROPIC_API_KEY.", file=sys.stderr)
            return 1
        except anthropic.RateLimitError:
            print("Rate limited by the Anthropic API: try again shortly.", file=sys.stderr)
            return 1
        except anthropic.BadRequestError as e:
            print(f"The API refused the request: {e.message}", file=sys.stderr)
            return 1
        except anthropic.APIStatusError as e:
            print(f"Anthropic API error {e.status_code}: {e.message}", file=sys.stderr)
            return 1
        except anthropic.APIConnectionError as e:
            print(f"Cannot reach the Anthropic API: {e}", file=sys.stderr)
            return 1
        for block in message.content:
            if block.type == "mcp_tool_use":
                print(f"→ {block.name} {short(block.input)}")
            elif block.type == "mcp_tool_result":
                text = block.content if isinstance(block.content, str) else "".join(c.text for c in block.content)
                print(f"  {'✗' if block.is_error else '✓'} {short(text)}")
        request["messages"].append({"role": "assistant", "content": message.content})
        if message.stop_reason != "pause_turn":
            break

    assert message is not None
    if message.stop_reason == "refusal":
        details = message.stop_details
        print(f"Declined ({getattr(details, 'category', None)}): {getattr(details, 'explanation', '')}", file=sys.stderr)
        return 1
    text = "\n".join(b.text for b in message.content if b.type == "text")
    print(f"\n{text}")
    m = re.search(r"VOLUME_MM3\s*=\s*([\d.]+)", text)
    print(json.dumps({"stop_reason": message.stop_reason, "volume_mm3": float(m.group(1)) if m else None}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
