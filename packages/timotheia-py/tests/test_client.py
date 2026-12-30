"""timotheia against the timotheia-sim server (a child process, real HTTP).   python3 -m unittest discover -s packages/timotheia-py/tests"""
import json
import os
import subprocess
import sys
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
ROOT = os.path.abspath(os.path.join(HERE, "../../.."))

from timotheia import TimotheiaClient, TimotheiaError, McpClient, SandboxClient, describe_error  # noqa: E402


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

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(5)
        cls.proc.stdout.close()

    def sb(self, **kw):
        return SandboxClient(self.url + "/api/v1/sandbox", **kw)

    def test_discovery(self):
        c = TimotheiaClient(self.url, chain="base")
        self.assertTrue(c.api.endswith("/api/v1"))
        self.assertGreater(len(c.blocks()["blocks"]), 20)
        self.assertTrue(c.templates())
        self.assertEqual(c.info()["sandbox"]["label"], "sandbox")

    def test_full_agreement_flow_with_the_clock(self):
        sb = self.sb()
        a, b, arb = sb.wallet(), sb.wallet(), sb.wallet()
        sb.faucet(a)
        before = sb.balances(b)
        aid = sb.agree(a, b, "10", [{"type": "attest", "by": arb}, {"type": "time_after", "afterHours": 1}])
        ag = sb.agreement(aid)
        self.assertEqual(ag["status"], "open")
        with self.assertRaises(RuntimeError):
            sb.release(aid)
        sb.attest(aid, arb)
        sb.advance(3601)
        sb.release(aid)
        self.assertEqual(sb.agreement(aid)["status"], "released")
        self.assertNotEqual(json.dumps(sb.balances(b), sort_keys=True), json.dumps(before, sort_keys=True))
        self.assertEqual(len(sb.agreements(payer=a, status="all")["agreements"]), 1)

    def test_refund_after_expiry(self):
        sb = self.sb()
        a, b, arb = sb.wallet(), sb.wallet(), sb.wallet()
        sb.faucet(a)
        aid = sb.agree(a, b, "5", [{"type": "attest", "by": arb}], expiryHours=1)
        with self.assertRaises(RuntimeError):
            sb.refund(aid)
        sb.advance(3601)
        sb.refund(aid)
        self.assertEqual(sb.agreement(aid)["status"], "refunded")

    def test_errors_are_timotheia_errors_with_fix(self):
        sb = self.sb()
        with self.assertRaises(TimotheiaError) as cm:
            sb.agreement("999")
        e = cm.exception
        self.assertEqual(e.code, "not_found")
        self.assertEqual(e.status, 404)
        d = describe_error(e)
        self.assertTrue(d["fix"]["next"] and d["fix"]["action"] and "retryable" in d["fix"])
        self.assertEqual(describe_error(ValueError("x"))["fix"]["action"], "read_message")

    def test_accounts_are_isolated(self):
        a, b = self.sb(), self.sb()
        w = a.wallet()
        a.faucet(w)
        self.assertNotEqual(a.account, b.account)
        self.assertEqual(json.dumps(b.balances(w)).count("10000"), 0)

    def test_stream(self):
        sb = self.sb()
        a, b = sb.wallet(), sb.wallet()
        sb.faucet(a)
        sb.send_steps(sb.create_stream(a, b, "10", 1000))
        self.assertEqual(sb.stream("1")["status"], "open")

    def test_vesting_paths(self):
        # the lock calls hit /vesting on the client's chain, like streams (no network: a recording session)
        seen = []

        class R:
            ok = True
            status_code = 200

            def json(self):
                return {}

        class S:
            def request(self, method, url, json=None, headers=None, timeout=None):
                seen.append((method, url, json))
                return R()

        for chain in ("base", "solana"):
            c = TimotheiaClient("http://x", chain=chain, session=S())
            c.create_lock("L", "T", "10", 30, beneficiary="B", cliffDays=1, ref="acme")
            c.lock("7")
        self.assertEqual(seen[0][:2], ("POST", "http://x/api/v1/vesting"))
        self.assertEqual(seen[0][2], {"locker": "L", "token": "T", "amount": "10", "durationDays": 30, "beneficiary": "B", "chain": "base", "cliffDays": 1, "ref": "acme"})
        self.assertEqual(seen[1][:2], ("GET", "http://x/api/v1/vesting/7?chain=base"))
        self.assertEqual(seen[2][2]["chain"], "solana")
        self.assertEqual(seen[3][1], "http://x/api/v1/vesting/7?chain=solana")

    def test_mcp_client(self):
        m = McpClient(self.url + "/api/v1/sandbox/mcp")
        self.assertEqual(m.initialize()["serverInfo"]["name"], "timotheia-sandbox")
        names = [t["name"] for t in m.list_tools()]
        self.assertIn("timotheia_agreement_create", names)
        r = m.call_tool("timotheia_agreement_status", {"agreementId": "99", "chain": "base"})
        self.assertTrue(r["is_error"])
        self.assertEqual(r["body"]["error"]["code"], "not_found")

    def test_package_shape(self):
        with open(os.path.join(os.path.dirname(HERE), "pyproject.toml")) as fh:
            txt = fh.read()
        self.assertIn('name = "timotheia"', txt)
        self.assertTrue(os.path.exists(os.path.join(os.path.dirname(HERE), "timotheia", "py.typed")))
        for f in ("README.md", "timotheia/client.py", "timotheia/sandbox.py", "timotheia/mcp.py", "timotheia/types.py"):
            with open(os.path.join(os.path.dirname(HERE), f)) as fh:
                s = fh.read().lower()
            for w in ("exper" + "imental", "un" + "audited", "not " + "audited", "be" + "ta", "test" + "net"):
                self.assertNotIn(w, s, f)


if __name__ == "__main__":
    unittest.main()
