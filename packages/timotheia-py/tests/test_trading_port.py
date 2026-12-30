"""Trading toolkit port parity (lib/trading.ts, lib/trading2.ts, public/sdk/timotheia-trading.mjs): vectors in vectors.json come from node (gen_vectors.mjs).
Offline:  python3 -m unittest discover -s packages/timotheia-py/tests -p 'test_trading_port.py'"""
import json
import os
import random
import shutil
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from timotheia import trading as T  # noqa: E402

V = json.load(open(os.path.join(HERE, "vectors.json"), encoding="utf-8"))


def run(f, *a, **k):
    try:
        return {"out": f(*a, **k)}
    except T.TradingError as e:
        return {"error": e.code}


def exp(c):
    return {k: c[k] for k in ("out", "error") if k in c}


class Vectors(unittest.TestCase):
    def test_strict_time(self):
        self.assertGreaterEqual(len(V["times"]), 40)
        for c in V["times"]:
            st = {"navStart": "1", "navEnd": "1", "periodStart": -1e14, "periodEnd": 3e14, "flows": [{"t": c["in"], "amount": "1000000000"}]}
            self.assertEqual(run(T.recompute_return, st), exp(c), repr(c["in"]))

    def test_time_fuzz_matches_node(self):
        if not shutil.which("node"):
            self.skipTest("node not available")
        rnd = random.Random(7)
        parts = ["0000", "1969", "2024", "2026", "9999", "12", "13", "00", "02", "31", "32", "24", "23", "59", "60", "01"]
        cases = []
        for _ in range(1500):
            tz = rnd.choice(["Z", "+00:00", "-23:59", "+24:00", "+01:60", "+05:30", ""])
            fr = rnd.choice(["", ".5", ".000", ".123456789", ".", ".0"])
            cases.append(f"{rnd.choice(parts[:5])}-{rnd.choice(parts[5:])}-{rnd.choice(['01', '29', '30', '31', '32', '00'])}T{rnd.choice(['00', '23', '24', '25'])}:{rnd.choice(['00', '59', '60'])}:{rnd.choice(['00', '59', '60'])}{fr}{tz}")
        js = "const c=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(JSON.stringify(c.map(s=>{const n=/^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(\\.\\d+)?(Z|[+-]\\d\\d:\\d\\d)$/.test(s)?Date.parse(s):NaN;return Number.isSafeInteger(n)?n:null})))"
        out = json.loads(subprocess.run(["node", "-e", js], input=json.dumps(cases), capture_output=True, text=True, check=True).stdout)
        for s, want in zip(cases, out):
            try:
                got = T._ms(s, "t")
            except T.TradingError:
                got = None
            self.assertEqual(got, want, s)

    def test_dec(self):
        for c in V["decs"]:
            st = {"navStart": c["in"], "navEnd": "1", "periodStart": 0, "periodEnd": 1}
            self.assertEqual(run(T.recompute_return, st), exp(c), repr(c["in"]))
        for bad in ([1], ["1"], {}, True, None):
            self.assertEqual(run(T.dec, bad, "x"), {"error": "bad_number"})
        self.assertEqual(run(T.dec, float("nan"), "x"), {"error": "bad_number"})
        self.assertEqual(run(T.dec, "1" * 41, "x"), {"error": "bad_number"})

    def test_canonical_edges(self):
        for c in V["canonical"][3:]:
            self.assertEqual(run(T.canonical_json, c["in"]), exp(c))
        for bad in ({1, 2}, b"x", object(), float("nan"), float("inf"), {1: 2}, lambda: 1, ...):
            self.assertEqual(run(T.canonical_json, bad), {"error": "bad_json"}, repr(bad))
        self.assertEqual(run(T.canonical_json, {"a": [None, True]}), {"out": '{"a":[null,true]}'})
        self.assertEqual(T.canonical_json({"k": "\ud800"}), '{"k":"\\ud800"}')

    def test_commit_nonce(self):
        for c in V["commitNonce"]:
            self.assertEqual(run(T.commit_signals, c["signals"], require_nonce=not c.get("noNonce")), exp(c), repr(c["signals"]))

    def test_merkle_proofs_matches_single(self):
        for n in (1, 2, 3, 5, 8, 33):
            lv = [T.leaf_hash({"i": i}) for i in range(n)]
            self.assertEqual(T.merkle_proofs(lv), [T.merkle_proof(lv, i) for i in range(n)])
        proofs = [c for c in V["k2"] if c["op"] == "proofs"][0]
        lv = [T.leaf_hash(x) for x in proofs["sig"]]
        self.assertEqual((T.merkle_root(lv), T.merkle_proofs(lv)), (proofs["root"], proofs["pr"]))
        big = [T.leaf_hash({"i": i}) for i in range(T.MAX_LEAVES)]
        self.assertEqual(len(T.merkle_proofs(big)), T.MAX_LEAVES)  # O(N): returns at once

    def test_ladder_edges(self):
        for c in V["ladders"]:
            self.assertEqual(run(T.fee_ladder, c["in"], c["returnBps"]), exp(c), repr(c["in"]))
        for r in (1.5, "5", True, 5.0):
            self.assertEqual(run(T.fee_ladder, {"maxFeeUsd": "1", "thresholdsBps": [1, 2]}, r), {"error": "bad_number"})

    def test_fills_and_profiles_edges(self):
        for c in V["fills"]:
            self.assertEqual(run(T.check_fill, c["fill"], c["limit"]), exp(c), repr((c["fill"], c["limit"])))
        for c in V["profiles"]:
            self.assertEqual(run(T.profile_to_policy, c["in"]), exp(c), repr(c["in"]))
        self.assertEqual(run(T.check_fill, {"side": "buy", "qty": "0", "px": "1", "ts": 1}, {"side": "buy", "maxPx": "1"}), {"error": "bad_number"})
        self.assertEqual(run(T.check_fill, {"side": "x", "qty": "1", "px": "1", "ts": 1}, {"side": "buy", "maxPx": "1"}), {"error": "bad_side"})
        self.assertEqual(run(T.check_fill, {"side": "buy", "qty": "1", "px": "1", "ts": 1}, {"side": "buy"}), {"error": "bad_limit"})
        self.assertEqual(run(T.check_fill, {"side": "buy", "qty": "1", "px": "1", "ts": 1}, {"side": "sell", "maxPx": "1"}), {"error": "bad_limit"})

    def test_journal(self):
        self.assertGreaterEqual(len(V["journal"]), 10)
        for c in V["journal"]:
            self.assertEqual(T.verify_journal(c["entries"], c["startPrev"]), c["out"])
        good = V["journal"][0]
        self.assertTrue(good["out"]["ok"])
        self.assertTrue(any(e.get("agreementId") for e in good["entries"]))

    def test_k2(self):
        ops = {"chain": T.verify_statement_chain, "flowRatio": T.flow_ratio, "statementHash": T.statement_hash, "hwm": T.hwm_fee, "evaluate": T.evaluate}
        seen = {}
        for c in V["k2"]:
            if c["op"] in ops:
                self.assertEqual(run(ops[c["op"]], c["in"]), exp(c), f"{c['op']} {json.dumps(c['in'])[:200]}")
                seen[c["op"]] = seen.get(c["op"], 0) + 1
            elif c["op"] == "start":
                if c["chain"] is None and not c["noChain"]:
                    continue  # JS null chain is refused; in Python None means "not given"
                self.assertEqual(run(T.start_kit, c["role"], None if c["noChain"] else c["chain"]), exp(c), f"start {c['role']} {c['chain']}")
                seen["start"] = seen.get("start", 0) + 1
            elif c["op"] == "roles":
                self.assertEqual(T.ROLE_IDS, c["out"])
        self.assertEqual({k: v > 5 for k, v in seen.items()}, {k: True for k in ("chain", "flowRatio", "statementHash", "hwm", "evaluate", "start")})

    def test_start_kit_uses_dict_lookup(self):
        for role in ("constructor", "__class__", "__init__", "__dict__", "_ROLES", "ROLE_IDS", "toString", "__proto__", None, 5, ["signal_buyer"]):
            self.assertEqual(run(T.start_kit, role), {"error": "bad_role"}, repr(role))
        k = T.start_kit("signal_buyer", "SOLANA")
        self.assertEqual(k["chain"], "solana")
        self.assertEqual(k["mandate"]["body"]["policy"]["allowedChains"], ["solana"])
        self.assertIn("capRequestToRemaining: true", k["guard"])

    def test_hwm_max_fee_and_example(self):
        s1 = {"navStart": "1000", "navEnd": "1100", "periodStart": 1000, "periodEnd": 2000}
        h1 = T.statement_hash(s1)
        s2 = {"navStart": "1100", "navEnd": "990", "periodStart": 2000, "periodEnd": 3000, "prevStatementHash": h1}
        s3 = {"navStart": "990", "navEnd": "1200", "periodStart": 3000, "periodEnd": 4000, "prevStatementHash": T.statement_hash(s2)}
        f = T.hwm_fee({"feeRateBps": 2000, "statements": [s1, s2, s3]})
        self.assertEqual([p["feeUsd"] for p in f["periods"]][:2], ["20.000000", "0.000000"])
        self.assertEqual(T.hwm_fee({"feeRateBps": 2000, "statements": [s1, s2, s3], "maxFeeUsd": "21"})["totalFeeUsd"], "21.000000")
        self.assertTrue(T.verify_statement_chain([s1, s2, s3])["chainOk"])
        self.assertFalse(T.verify_statement_chain([s1, {**s2, "prevStatementHash": "x"}])["chainOk"])


class GuardPort(unittest.TestCase):
    def mk(self, **kw):
        self.t = 1_800_000_000_000
        kw.setdefault("now", lambda: self.t)
        return T.DrawdownGuard(**kw)

    def test_cap_request_to_remaining(self):
        g = self.mk(max_loss_usd="100", cap_request_to_remaining=True)
        g.record("loss", "60")
        g.preflight({"usd": "40"})  # exactly the budget left is fine
        with self.assertRaises(T.TradingError) as c:
            g.preflight({"usd": "40.000001"})
        self.assertEqual(c.exception.code, "exposure_above_limit")
        self.assertTrue(c.exception.needs_human)
        self.assertIn("40.000000 USD", str(c.exception))
        self.assertFalse(g.tripped)
        g.preflight({})  # no usd: nothing to cap
        plain = self.mk(max_loss_usd="100")
        plain.record("loss", "60")
        plain.preflight({"usd": "5000"})  # off by default

    def test_authorize_reset(self):
        seen = []
        g = self.mk(max_loss_usd="1", authorize_reset=lambda tok: seen.append(tok) or tok == "secret")
        g.record("loss", "1")
        for tok in (None, "nope"):
            with self.assertRaises(T.TradingError) as c:
                g.reset(ack=True, authorization=tok)
            self.assertEqual(c.exception.code, "reset_not_authorized")
            self.assertTrue(c.exception.needs_human)
        self.assertTrue(g.tripped)
        with self.assertRaises(T.TradingError) as c:
            g.reset(authorization="secret")  # no ack
        self.assertEqual(c.exception.code, "ack_required")
        g.reset(ack=True, authorization="secret")
        g.preflight()
        self.assertEqual(seen, [None, "nope", "secret"])

    def test_reset_keeps_ledger_and_survives_restart(self):
        store = {}

        class S:
            def get(self, k):
                return store.get(k)

            def set(self, k, v):
                store[k] = v
        g = self.mk(max_loss_usd="5", store=S())
        g.record("loss", "5")
        g.reset(ack=True)
        raw = json.loads(list(store.values())[0])
        self.assertEqual([e["kind"] for e in raw["ledger"]], ["loss", "reset"])
        g2 = self.mk(max_loss_usd="5", store=S())  # restart after the reset: old loss does not count again
        g2.preflight()
        self.assertEqual(g2.status()["realisedLossUsd"], "0.000000")

    def test_default_key_has_limits(self):
        a, b, c = self.mk(max_loss_usd="5"), self.mk(max_loss_usd="6"), self.mk(max_drawdown_pct=5, start_equity_usd="100", window="utc_day")
        self.assertEqual(a._key, "timotheia:trading-guard:v1:5:-:since_start")
        self.assertEqual(c._key, "timotheia:trading-guard:v1:-:5:utc_day")
        self.assertNotEqual(a._key, b._key)
        self.assertEqual(self.mk(max_loss_usd=5.5, key="k")._key, "k")

    def test_revoke_runs_before_store_and_failures_do_not_skip(self):
        order = []

        class S:
            def get(self, k):
                return None

            def set(self, k, v):
                order.append("save")
        g = self.mk(max_loss_usd="1", store=S(), revoke=lambda: order.append("revoke"))
        g.record("loss", "1")
        self.assertEqual(order[:2], ["revoke", "save"])

        class Broken:
            def get(self, k):
                return None

            def set(self, k, v):
                raise OSError("disk full")
        revoked = []
        g = self.mk(max_loss_usd="1", store=Broken(), revoke=lambda: revoked.append(1))
        with self.assertRaises(OSError):
            g.record("loss", "1")  # the store error surfaces, but the stop already ran
        self.assertEqual(revoked, [1])
        self.assertTrue(g.tripped)
        with self.assertRaises(T.TradingError) as c:
            g.preflight()
        self.assertEqual(c.exception.code, "drawdown_stop")
        g = self.mk(max_loss_usd="1", revoke=lambda: 1 / 0)
        g.record("loss", "1")
        self.assertIn("the mandate revoke failed", g.reason)


if __name__ == "__main__":
    unittest.main()


class DuelContest(unittest.TestCase):
    """Agent Duel and contest: same verdicts and card hashes as lib/trading2.ts (duel_vectors.json from gen_duel_vectors.cjs)."""

    @classmethod
    def setUpClass(cls):
        cls.D = json.load(open(os.path.join(HERE, "duel_vectors.json"), encoding="utf-8"))

    def test_duels(self):
        for i, c in enumerate(self.D["duels"]):
            self.assertEqual(run(T.duel, c["in"]), exp(c), f"duel vector {i}")

    def test_contests(self):
        for i, c in enumerate(self.D["contests"]):
            self.assertEqual(run(T.contest, c["in"]), exp(c), f"contest vector {i}")


class SlipAuction(unittest.TestCase):
    """Copy slippage warranty and sealed quote auction: same verdicts and card hashes as lib/trading3.ts (slip_vectors.json from gen_slip_vectors.cjs)."""

    @classmethod
    def setUpClass(cls):
        cls.D = json.load(open(os.path.join(HERE, "slip_vectors.json"), encoding="utf-8"))

    def test_slippage(self):
        for i, c in enumerate(self.D["slips"]):
            self.assertEqual(run(T.slippage, c["in"]), exp(c), f"slippage vector {i}")

    def test_auctions(self):
        for i, c in enumerate(self.D["auctions"]):
            self.assertEqual(run(T.auction, c["in"]), exp(c), f"auction vector {i}")


class Prediction(unittest.TestCase):
    """Forecast score and forecast contest: same verdicts and card hashes as lib/prediction.ts (pred_vectors.json from gen_pred_vectors.cjs)."""

    @classmethod
    def setUpClass(cls):
        cls.D = json.load(open(os.path.join(HERE, "pred_vectors.json"), encoding="utf-8"))

    def test_scores(self):
        for i, c in enumerate(self.D["scores"]):
            self.assertEqual(run(T.forecast_score, c["in"]), exp(c), f"score vector {i}")

    def test_contests(self):
        for i, c in enumerate(self.D["contests"]):
            self.assertEqual(run(T.forecast_contest, c["in"]), exp(c), f"contest vector {i}")


class Markets(unittest.TestCase):
    """Perps and memecoin checks: same verdicts and card hashes as lib/markets.ts (mk_vectors.json from gen_mk_vectors.cjs)."""

    @classmethod
    def setUpClass(cls):
        with open(os.path.join(HERE, "mk_vectors.json"), encoding="utf-8") as fh:
            cls.D = json.load(fh)

    def test_all(self):
        fns = {"drawdown": T.drawdown, "navSharePrice": T.nav_share_price, "leverageCap": T.leverage_cap, "deltaBand": T.delta_band, "spreadDepth": T.spread_depth, "concentration": T.concentration}
        for k, f in fns.items():
            self.assertGreaterEqual(len(self.D[k]), 4)
            for i, c in enumerate(self.D[k]):
                self.assertEqual(run(f, c["in"]), exp(c), f"{k} vector {i}")


class Markets2(unittest.TestCase):
    """More niches (hash lock, uptime, band hit, meter, accrual, waterfall, prize split, yield floor, cross chain): same verdicts and card hashes as lib/markets2.ts (m2_vectors.json)."""

    @classmethod
    def setUpClass(cls):
        with open(os.path.join(HERE, "m2_vectors.json"), encoding="utf-8") as fh:
            cls.D = json.load(fh)

    def test_all(self):
        fns = {"hashlock": T.hashlock, "uptimeShare": T.uptime_share, "bandHitShare": T.band_hit_share, "meterProrata": T.meter_prorata, "accrual": T.accrual, "waterfall": T.waterfall, "bracketSplit": T.bracket_split, "yieldFloor": T.yield_floor, "xchainAmount": T.xchain_amount}
        for k, f in fns.items():
            self.assertGreaterEqual(len(self.D[k]), 4)
            for i, c in enumerate(self.D[k]):
                self.assertEqual(run(f, c["in"]), exp(c), f"{k} vector {i}")
