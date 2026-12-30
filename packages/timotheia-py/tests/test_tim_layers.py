"""Python SDK of the layers: offline helpers against shared vectors, calldata builders, error shape, request shapes against a local HTTP server.
   python3 -I staging/tim-layers/sdk/python/test_tim_layers.py   (at go-live the file is packages/timotheia-py/tests/test_tim_layers.py)"""
import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
try:
    from tim_layers import TimLayers, TimotheiaError, attach_policy, keccak256, link_digest, verify_anchor_proof, verify_score_proof  # staged copy
except ImportError:  # packaged: timotheia.tim_layers
    sys.path.insert(0, os.path.abspath(os.path.join(HERE, "..")))
    from timotheia.tim_layers import TimLayers, TimotheiaError, attach_policy, keccak256, link_digest, verify_anchor_proof, verify_score_proof

VEC = None
for cand in (os.path.join(HERE, "..", "..", "vectors.json"), os.path.join(HERE, "..", "..", "..", "staging", "tim-layers", "vectors.json")):
    if os.path.exists(cand):
        VEC = json.load(open(cand))
        break
assert VEC, "vectors.json not found"
A, B = "0x" + "a" * 40, "0x" + "b" * 40


class Handler(BaseHTTPRequestHandler):
    seen = []

    def _do(self):
        n = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(n) or b"null") if n else None
        Handler.seen.append((self.command, self.path, body))
        if self.path.startswith("/api/v1/identity/links/missing"):
            out, code = {"error": {"code": "not_found", "message": "No such wallet.", "fix": {"action": "check", "next": "Use a linked wallet.", "retryable": False}}}, 404
        else:
            out, code = {"ok": True}, 200
        data = json.dumps(out).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = _do

    def log_message(self, *a):
        pass


class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = "http://127.0.0.1:%d" % cls.srv.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def test_keccak(self):
        self.assertEqual("0x" + keccak256(b"").hex(), VEC["keccak"]["empty"])

    def test_anchor_vectors(self):
        for c in VEC["anchor"]["valid"]:
            self.assertTrue(verify_anchor_proof(c["digest"], c["proof"], c["root"]))
        t = VEC["anchor"]["tampered"]
        self.assertFalse(verify_anchor_proof(t["digest"], t["proof"], t["root"]))
        self.assertFalse(verify_anchor_proof("0x12", [], t["root"]))
        self.assertFalse(verify_anchor_proof(t["digest"], ["0x" + "00" * 32] * 33, t["root"]))

    def test_score_vectors(self):
        for c in VEC["score"]["valid"]:
            self.assertTrue(verify_score_proof(c["root"], c["agentId"], c["factsHash"], c["proof"]))
        t = VEC["score"]["tampered"]
        self.assertFalse(verify_score_proof(t["root"], t["agentId"], t["factsHash"], t["proof"]))

    def test_link_digest(self):
        l = VEC["link"]
        d = link_digest(l["registry"]["chainId"], l["registry"]["registry"], l["a"], l["b"], l["nonce"], l["deadline"])
        self.assertEqual(d, l["digest"])
        self.assertEqual(link_digest(l["registry"]["chainId"], l["registry"]["registry"], l["b"], l["a"], l["nonce"], l["deadline"]), l["digestSwapped"])
        self.assertEqual(l["digest"], l["digestSwapped"])  # the pair is sorted: order of the wallets does not matter

    def test_tx_vectors(self):
        c = TimLayers(base_url=self.url)
        t = VEC["tx"]
        i = t["register"]["in"]
        self.assertEqual(c.evaluator_register_tx(i["registry"], i["bondAmount"], i["types"], i["maxDealUsd"], bond_token=i["bondToken"]), t["register"]["out"])
        i = t["bondAdd"]["in"]
        self.assertEqual(c.evaluator_bond_tx(i["registry"], "add", i["amount"], i["bondToken"]), t["bondAdd"]["out"])
        i = t["requestWithdraw"]["in"]
        self.assertEqual(c.evaluator_bond_tx(i["registry"], "request_withdraw", i["amount"]), t["requestWithdraw"]["out"])
        self.assertEqual(c.evaluator_bond_tx(t["cancelWithdraw"]["in"]["registry"], "cancel_withdraw"), t["cancelWithdraw"]["out"])
        self.assertEqual(c.evaluator_bond_tx(t["executeWithdraw"]["in"]["registry"], "execute_withdraw"), t["executeWithdraw"]["out"])
        sel = VEC["keccak"]["selectors"]
        self.assertTrue(t["register"]["out"]["steps"][1]["transaction"]["data"].startswith(sel["register(uint256,uint32,uint64,bytes32)"]))
        self.assertTrue(t["register"]["out"]["steps"][0]["transaction"]["data"].startswith(sel["approve(address,uint256)"]))

    def test_bad_input_never_reaches_network(self):
        c = TimLayers(base_url=self.url)
        n = len(Handler.seen)
        for fn in (lambda: c.agent_identity(""), lambda: c.agent_identity(A, chain="Bad Chain!"), lambda: c.anchor_proof("12"), lambda: c.anchor_epoch(0), lambda: c.anchor_epoch(True),
                   lambda: c.evaluator("0x12"), lambda: c.policy_check({"policy": {}}), lambda: c.evaluator_register_tx("0x1", 1, ["hash"], "1"),
                   lambda: c.evaluator_register_tx(B, "0", ["hash"], "1"), lambda: c.evaluator_register_tx(B, "1", ["nope"], "1"), lambda: c.evaluator_register_tx(B, "1", ["hash"], "1.1234567"),
                   lambda: c.evaluator_register_tx(B, "-1", ["hash"], "1"), lambda: c.evaluator_register_tx(B, True, ["hash"], "1"), lambda: c.evaluator_bond_tx(B, "add", "0"), lambda: c.evaluator_bond_tx(B, "burn", "1"),
                   lambda: c.verify_anchor_proof_remote("0x1", [], "0x2"), lambda: c.reputation_anchor(A, max_age_seconds=0), lambda: attach_policy({}, None)):
            with self.assertRaises(TimotheiaError) as cm:
                fn()
            self.assertEqual(cm.exception.code, "bad_request")
        self.assertEqual(len(Handler.seen), n)

    def test_error_shape(self):
        c = TimLayers(base_url=self.url)
        with self.assertRaises(TimotheiaError) as cm:
            c.agent_identity("missing")
        e = cm.exception
        self.assertEqual((e.code, e.status, e.fix.get("action"), e.retryable), ("not_found", 404, "check", False))

    def test_requests_on_a_server(self):
        c = TimLayers(base_url=self.url + "/api/v1", chain="Base")
        Handler.seen.clear()
        c.agent_identity(A)
        c.reputation_anchor(A, max_age_seconds=60)
        c.anchor_proof("12", contract=B)
        self.assertEqual(Handler.seen[0][1], "/api/v1/identity/links/" + A + "?chain=base")
        self.assertEqual(Handler.seen[1][1], "/api/v1/tim-layers/reputation/" + A + "?chain=base&maxAgeSeconds=60")
        self.assertEqual(Handler.seen[2][1], "/api/v1/anchors/receipts/base/12?contract=" + B)

    def test_attach_policy(self):
        self.assertEqual(attach_policy({"buyer": A}, {"perDealMaxUsd": "5"}, {"requestId": "r1"}), {"buyer": A, "spendPolicy": {"perDealMaxUsd": "5"}, "spendContext": {"requestId": "r1"}})


if __name__ == "__main__":
    unittest.main()
