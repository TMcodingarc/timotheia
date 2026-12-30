"""Runner for tests/signer-parity.cjs: one Python signer operation against the mock Timotheia server and RPC. Reads a JSON job from stdin, prints a JSON result.
Job: {"key", "chain", "base", "rpc", "op": sign_terms | fund_tokens | open_deal | pin_create | auth_headers | whoami, "args": {...}}"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from timotheia import TimotheiaWallet  # noqa: E402
from timotheia.signer import TimotheiaSignError  # noqa: E402


def main() -> None:
    job = json.load(sys.stdin)
    a = job.get("args") or {}
    try:
        w = TimotheiaWallet(job["key"], chain=job["chain"], rpc=job.get("rpc"), base_url=job["base"])
        op = job["op"]
        if op == "sign_terms":
            out = w.sign_terms(a["quoteId"], buyer=a["buyer"], sell_token=a["sellToken"], tokens=a["tokens"], pay_asset=a["payAsset"], pay_amount=a["payAmount"], payout=a.get("payout"))
        elif op == "fund_tokens":
            out = w.fund_tokens(a["quoteId"])
        elif op == "open_deal":
            out = w.open_deal(a["quoteId"], seller=a["seller"], sell_token=a["sellToken"], tokens=a["tokens"], pay_asset=a["payAsset"], pay_amount=a["payAmount"])
        elif op == "pin_create":
            out = w.pin_create(job["tool"], a, job["answer"])
        elif op == "whoami":
            out = w.whoami()
        else:
            raise ValueError("unknown op " + op)
        print(json.dumps({"ok": True, "result": out}))
    except (TimotheiaSignError, Exception) as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(e), "type": type(e).__name__}))


main()
