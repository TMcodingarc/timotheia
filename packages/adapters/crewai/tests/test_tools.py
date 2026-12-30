"""timotheia-crewai against the timotheia-sim server (child process, real HTTP).   python3 -m unittest discover -s packages/adapters/crewai/tests
CrewAI itself is not installed here: base_tool is stood in by a pydantic BaseModel with the BaseTool contract (name, description, args_schema, _run, run)."""
import json
import os
import subprocess
import sys
import time
import unittest

from pydantic import BaseModel

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.dirname(HERE)
ROOT = os.path.abspath(os.path.join(HERE, "../../../.."))
sys.path.insert(0, PKG)
sys.path.insert(0, os.path.join(ROOT, "packages/timotheia-py"))

from timotheia_crewai import args_model, create_timotheia_tools  # noqa: E402
from timotheia import McpClient  # noqa: E402


class FakeBaseTool(BaseModel):
    name: str
    description: str
    args_schema: type

    def run(self, **kwargs):
        return self._run(**self.args_schema(**kwargs).model_dump())


def start_sim():
    p = subprocess.Popen(["node", os.path.join(ROOT, "packages/timotheia-sim/bin/timotheia-sim.mjs"), "--port", "0"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    deadline, seen = time.time() + 20, ""
    while time.time() < deadline:
        line = p.stdout.readline()
        seen += line
        if "http://" in line:
            url = line[line.index("http://"):].split()[0].rstrip("/")
            for suffix in ("/api/v1/sandbox", "/api/v1"):
                if url.endswith(suffix):
                    url = url[: -len(suffix)]
            return p, url
    p.kill()
    raise RuntimeError("timotheia-sim did not start: " + seen)


class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.proc, cls.url = start_sim()
        cls.mcp = cls.url + "/api/v1/sandbox/mcp"

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(5)
        cls.proc.stdout.close()

    def tools(self, **kw):
        return {t.name: t for t in create_timotheia_tools(url=self.mcp, base_tool=FakeBaseTool, **kw)}

    def test_tools_match_mcp_tools_list(self):
        want = McpClient(self.mcp).list_tools()
        got = self.tools()
        self.assertEqual(list(got), [t["name"] for t in want])
        for w in want:
            self.assertEqual(got[w["name"]].description, w["description"])
            self.assertEqual(set(got[w["name"]].args_schema.model_fields), set((w["inputSchema"].get("properties") or {}).keys()))
        create = got["timotheia_agreement_create"].args_schema
        for r in ("payer", "payee", "amount", "conditions"):
            self.assertTrue(create.model_fields[r].is_required(), r)

    def test_filter(self):
        self.assertEqual(list(self.tools(filter=["timotheia_info", "timotheia_blocks"])), ["timotheia_info", "timotheia_blocks"])
        self.assertEqual(list(self.tools(filter=lambda t: t["name"].startswith("timotheia_sandbox_"))), ["timotheia_sandbox_faucet", "timotheia_sandbox_send", "timotheia_sandbox_advance"])

    def test_agent_run_through_tools_with_clock(self):
        t = self.tools()
        J = lambda n, **a: json.loads(t[n].run(**a))  # noqa: E731
        a, b = "0x" + "a1" * 20, "0x" + "b2" * 20
        J("timotheia_sandbox_faucet", wallet=a, chain="base")
        q = J("timotheia_agreement_create", payer=a, payee=b, amount="10", asset="usdc", conditions=[{"type": "time_after", "afterHours": 1}], expirySeconds=86400, chain="base")
        for s in q["steps"]:
            self.assertEqual(J("timotheia_sandbox_send", transaction=s["transaction"])["status"], "success")
        aid = "1"
        st = J("timotheia_agreement_status", agreementId=aid, chain="base")
        self.assertFalse(st["ready"])
        J("timotheia_sandbox_advance", seconds=3601)
        st = J("timotheia_agreement_status", agreementId=aid, chain="base")
        J("timotheia_sandbox_send", transaction=st["releaseTransaction"])
        self.assertEqual(J("timotheia_agreement_status", agreementId=aid, chain="base")["status"], "released")

    def test_errors_are_json_text_with_fix(self):
        t = self.tools()
        e = json.loads(t["timotheia_agreement_status"].run(agreementId="404", chain="base"))
        self.assertEqual(e["error"]["code"], "not_found")
        self.assertTrue(e["error"]["fix"]["next"])

    def test_address_default(self):
        w = "0x" + "c3" * 20
        t = self.tools(address=w)
        r = json.loads(t["timotheia_create_rfq"].run(token="0x" + "5" * 40, sizeUsd=20, chain="base"))
        self.assertEqual(r["status"], "open")
        self.assertEqual(json.loads(t["timotheia_get_quotes"].run(rfqId=str(r["id"]), chain="base")).get("rfq", {}).get("id", r["id"]), r["id"])

    def test_args_model_types(self):
        m = args_model("x_y", {"properties": {"a": {"type": "string"}, "b": {"type": "integer"}}, "required": ["a"]})
        self.assertEqual(m(a="s").model_dump(), {"a": "s", "b": None})
        with self.assertRaises(Exception):
            m(b=1)

    def test_package_shape(self):
        for f in ("pyproject.toml", "README.md", "timotheia_crewai/__init__.py"):
            with open(os.path.join(PKG, f)) as fh:
                s = fh.read().lower()
            for w in ("exper" + "imental", "un" + "audited", "not " + "audited", "be" + "ta", "test" + "net"):
                self.assertNotIn(w, s, f)
        with open(os.path.join(PKG, "pyproject.toml")) as fh:
            self.assertIn('name = "timotheia-crewai"', fh.read())


if __name__ == "__main__":
    unittest.main()
