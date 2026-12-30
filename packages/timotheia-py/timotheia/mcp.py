"""A thin MCP client (JSON-RPC 2.0 over POST) for the Timotheia MCP server: tools/list and tools/call."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

import requests

from .types import TimotheiaError


class McpClient:
    def __init__(self, url: str = "https://api.timotheia.com/api/mcp", session: Optional[requests.Session] = None, headers: Optional[Dict[str, str]] = None, timeout: float = 30, source: Optional[str] = None, client: Optional[str] = None):
        self.url, self.session, self.timeout, self._n = url, session or requests.Session(), timeout, 0
        self.headers = {"content-type": "application/json", "accept": "application/json, text/event-stream", **(headers or {})}
        if source:  # optional channel tag, see TimotheiaClient
            self.headers.setdefault("x-timotheia-source", str(source))
        if client:
            self.headers.setdefault("x-timotheia-client", str(client))

    def _rpc(self, method: str, params: dict) -> Any:
        self._n += 1
        r = self.session.post(self.url, json={"jsonrpc": "2.0", "id": self._n, "method": method, "params": params}, headers=self.headers, timeout=self.timeout)
        try:
            j = r.json()
        except ValueError:
            j = {}
        if j.get("error"):
            raise TimotheiaError("mcp_%s" % j["error"].get("code"), j["error"].get("message", "MCP error"), {"action": "fix_request", "next": "Correct the call and send it again.", "retryable": False}, r.status_code)
        if not r.ok:
            raise TimotheiaError("http_%d" % r.status_code, "Timotheia MCP answered %d." % r.status_code, {"action": "retry_later", "next": "Try again in a minute; GET /api/v1/status shows the health of the API.", "retryable": r.status_code >= 500 or r.status_code == 429}, r.status_code)
        return j["result"]

    def initialize(self) -> Dict[str, Any]:
        return self._rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "timotheia-py", "version": "0.1.0"}})

    def list_tools(self) -> List[Dict[str, Any]]:
        return self._rpc("tools/list", {})["tools"]

    def call_tool(self, name: str, arguments: Optional[dict] = None) -> Dict[str, Any]:
        """Returns {"is_error": bool, "body": parsed JSON of the answer}; an error body is {"error": {"code", "message", "fix"}}."""
        res = self._rpc("tools/call", {"name": name, "arguments": arguments or {}})
        text = (res.get("content") or [{}])[0].get("text", "null")
        try:
            body = json.loads(text)
        except ValueError:
            body = {"error": {"code": "bad_answer", "message": str(text)}}
        return {"is_error": bool(res.get("isError")), "body": body}
