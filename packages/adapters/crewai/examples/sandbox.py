"""Runnable example: a hire with milestones against the Timotheia sandbox (a simulation: no wallet, no real funds, no chain).
    python3 packages/adapters/crewai/examples/sandbox.py
    TIMOTHEIA_MCP_URL=http://127.0.0.1:8787/api/v1/sandbox/mcp python3 packages/adapters/crewai/examples/sandbox.py   # local timotheia-sim server
Uses the McpClient of the timotheia package (the same calls the CrewAI tools make); no CrewAI install needed. To hand the tools to a crew: create_timotheia_tools(url=...)."""
import os
import random
import string
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../timotheia-py"))
from timotheia import McpClient  # noqa: E402

url = os.environ.get("TIMOTHEIA_MCP_URL", "https://api.timotheia.com/api/v1/sandbox/mcp")
c = McpClient(url)


def call(name, args):
    body = c.call_tool(name, args)["body"]
    if body.get("error"):
        raise SystemExit(f"{name}: {body['error']['message']} ({body['error'].get('fix', {}).get('next')})")
    return body


tag = "".join(random.choices(string.ascii_lowercase, k=8))
w = lambda n: "0x" + (n + tag).encode().hex().ljust(40, "0")[:40]  # noqa: E731
hirer, worker, arbiter = w("a"), w("b"), w("c")
call("timotheia_sandbox_faucet", {"wallet": hirer, "chain": "base"})
plan = call("timotheia_agreement_from_template", {"template": "milestones", "payer": hirer, "payee": worker, "arbiter": arbiter, "amount": "30", "asset": "usdc", "milestones": 3, "chain": "base"})
steps = plan.get("steps") or [s for a in plan.get("agreements", []) for s in a["steps"]]
print(f"planned {len(steps)} steps (nothing is signed by the tools):")
for s in steps:
    r = call("timotheia_sandbox_send", {"transaction": s.get("transaction", s)})
    print(" sent", s.get("name"), r.get("status"))
print("agreements for the worker:", len(call("timotheia_agreement_feed", {"payee": worker, "status": "all", "chain": "base"}).get("agreements", [])))
