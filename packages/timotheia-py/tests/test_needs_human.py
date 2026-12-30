"""Spend limits as a default: a limit stop is TimotheiaNeedsHuman (status needs_human, nothing sent), a TimotheiaSignError subclass.
Logic only: the class is cut out of signer.py, so this runs without eth_account (the signer tests skip without it)."""
import ast
import os
import unittest
from typing import Any, Dict

SRC = open(os.path.join(os.path.dirname(__file__), "..", "timotheia", "signer.py"), encoding="utf-8").read()


def _classes():
    tree = ast.parse(SRC)
    ns: Dict[str, Any] = {"Dict": Dict, "Any": Any}
    for name in ("TimotheiaSignError", "TimotheiaNeedsHuman"):
        node = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == name)
        exec(compile(ast.Module(body=[node], type_ignores=[]), "signer", "exec"), ns)
    return ns["TimotheiaSignError"], ns["TimotheiaNeedsHuman"]


class NeedsHuman(unittest.TestCase):
    def test_subclass_and_payload(self):
        Sign, NH = _classes()
        e = NH("over the limit.", {"payAmount": "5000"}, "TIMOTHEIA_MAX_STABLE (max_stable)")
        self.assertTrue(isinstance(e, Sign) and e.needs_human is True)
        d = e.to_dict()
        self.assertEqual(d["status"], "needs_human")
        self.assertIs(d["nothingSent"], True)
        self.assertEqual(d["terms"]["payAmount"], "5000")
        self.assertIn("TIMOTHEIA_MAX_STABLE", d["ask"])

    def test_open_deal_uses_it_for_all_three_limits_and_records_spend(self):
        self.assertEqual(SRC.count("raise TimotheiaNeedsHuman("), 3)
        self.assertNotIn("Raise max_native to continue", SRC)
        self.assertIn("self._spent.append((time.time(), want_pay))", SRC)
        self.assertIn('TIMOTHEIA_MAX_DAY_STABLE") or "2000"', SRC)


if __name__ == "__main__":
    unittest.main()
