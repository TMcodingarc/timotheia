"""timotheia-crewai: the Timotheia tools (from the MCP tools/list of https://api.timotheia.com/api/mcp) as CrewAI tools.

    from timotheia_crewai import create_timotheia_tools
    tools = create_timotheia_tools(address="0xYourAgentWallet")           # live tools: they plan, your wallet signs and sends
    tools = create_timotheia_tools(url="https://api.timotheia.com/api/v1/sandbox/mcp")   # the sandbox: a simulation, no real funds

Each tool returns the JSON text of the Timotheia call. A failure is the JSON {"error": {"code", "message", "fix"}} (not an exception), so an agent reads error.fix.next.
"""
from __future__ import annotations

import json
from typing import Any, Callable, Dict, List, Optional, Tuple, Type, Union

from timotheia import McpClient
from pydantic import BaseModel, Field, create_model

_JSON_TYPES: Dict[str, Any] = {"string": str, "integer": int, "number": float, "boolean": bool, "array": list, "object": dict}


def args_model(name: str, schema: Dict[str, Any], optional: Tuple[str, ...] = ()) -> Type[BaseModel]:
    """A pydantic model for a tool's JSON input schema (top-level properties; required ones are required)."""
    required = set(schema.get("required") or []) - set(optional)
    fields: Dict[str, Tuple[Any, Any]] = {}
    for k, p in (schema.get("properties") or {}).items():
        typ = _JSON_TYPES.get(p.get("type") if isinstance(p.get("type"), str) else "", Any)
        desc = p.get("description")
        fields[k] = (typ, Field(..., description=desc) if k in required else Field(None, description=desc))
        if k not in required:
            fields[k] = (Optional[typ], fields[k][1])
    return create_model("".join(w.capitalize() for w in name.split("_")) + "Args", **fields)  # type: ignore[call-overload]


def _default_base_tool() -> type:
    try:
        from crewai.tools import BaseTool  # type: ignore
    except ImportError as e:  # pragma: no cover
        raise ImportError("Install crewai (pip install timotheia-crewai[crewai]) or pass base_tool=.") from e
    return BaseTool


def create_timotheia_tools(url: str = "https://api.timotheia.com/api/mcp", address: Optional[str] = None, filter: Union[None, List[str], Callable[[dict], bool]] = None, base_tool: Optional[type] = None, mcp: Optional[McpClient] = None) -> list:
    """One CrewAI tool per Timotheia MCP tool. address fills the acting wallet for tools that ask for one when the call does not give it. base_tool: the CrewAI BaseTool class (default: crewai.tools.BaseTool)."""
    Base = base_tool or _default_base_tool()
    client = mcp or McpClient(url)
    keep = (lambda t: t["name"] in filter) if isinstance(filter, list) else filter or (lambda t: True)
    tools = []
    for t in client.list_tools():
        if not keep(t):
            continue
        takes_address = "address" in (t.get("inputSchema", {}).get("properties") or {})

        def _run(self: Any, _n: str = t["name"], _a: bool = takes_address, **kwargs: Any) -> str:
            args = {k: v for k, v in kwargs.items() if v is not None}
            if address and _a and "address" not in args:
                args["address"] = address
            return json.dumps(client.call_tool(_n, args)["body"])

        tools.append(type("Timotheia_" + t["name"], (Base,), {
            "__module__": __name__, "__annotations__": {"name": str, "description": str, "args_schema": Type[BaseModel]},
            "name": t["name"], "description": t["description"], "args_schema": args_model(t["name"], t.get("inputSchema") or {}, ("address",) if address else ()), "_run": _run,
        })())
    return tools


__all__ = ["create_timotheia_tools", "args_model"]
create_bull_tools = create_timotheia_tools  # compatibility alias for the previous name
