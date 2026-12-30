"""Timotheia quickstart 4 of 4: Python + requests, plain REST. Real flow, nothing sent, no key: discover blocks -> plan -> open a delivery-vs-payment.
The chain is a parameter: CHAIN=base | robinhood | arc | elysium | solana (live list: GET /api/v1 supportedChains). Same steps, same output on every chain.

    pip install requests
    CHAIN=base BUYER=<buyer wallet> SELLER=<seller wallet> SELL_TOKEN=<token the seller delivers> SELL_AMOUNT=100 PAY_AMOUNT=5 python rest.py

Only addresses are needed, never a key. The API returns the typed data the seller signs and the transaction the buyer sends; sign and send with your own wallet library.
Every failure prints {"ok": false, "step", "error": {"code", "message", "fix": {"action", "next", "endpoint", "retryable"}}} and exits 1: an agent follows error["fix"]["next"].
"""
import json
import os
import sys

import requests

DEFAULT_URL = "https://api.timotheia.com"


class QuickstartError(Exception):
    def __init__(self, step, code, message, fix=None):
        super().__init__(message)
        self.step, self.code, self.fix = step, code, fix


def describe_error(e):
    """Any failure as {code, message, fix: {action, next, endpoint?, retryable}}."""
    code = str(getattr(e, "code", None) or "failed")
    message = str(e)
    f = getattr(e, "fix", None)
    retryable = bool(getattr(e, "retryable", False))
    if isinstance(f, dict) and isinstance(f.get("next"), str):
        fix = {"action": f.get("action", "fix_request"), "next": f["next"], "retryable": bool(f.get("retryable"))}
        if f.get("endpoint"):
            fix["endpoint"] = f["endpoint"]
        return {"code": code, "message": message, "fix": fix}
    if isinstance(f, str):
        return {"code": code, "message": message, "fix": {"action": "follow_fix", "next": f, "retryable": retryable}}
    return {"code": code, "message": message, "fix": {"action": "read_message", "next": "Read the message, correct the input and run again. Live chains and fields: GET /api/v1. Nothing was sent.", "endpoint": {"method": "GET", "path": "/api/v1"}, "retryable": False}}


def api(session, base, method, path, body=None):
    r = session.request(method, base + path, json=body, timeout=30)
    try:
        j = r.json()
    except ValueError:
        j = {}
    if not r.ok:
        err = j.get("error") if isinstance(j, dict) else None
        err = err if isinstance(err, dict) else {}
        e = QuickstartError(None, err.get("code") or "http_%d" % r.status_code, err.get("message") or "Timotheia API %d" % r.status_code, err.get("fix"))
        e.retryable = bool(err.get("retryable"))
        raise e
    return j


def run(env=None, session=None, log=lambda *a: None):
    env = os.environ if env is None else env
    session = session or requests.Session()
    base = (env.get("TIMOTHEIA_URL") or DEFAULT_URL).rstrip("/")
    chain = (env.get("CHAIN") or "base").lower()
    out = {"chain": chain, "steps": {}}

    def need(key, hint):
        if not env.get(key):
            raise QuickstartError("setup", "missing_env", "%s is not set." % key, {"action": "set_env", "next": "Set %s: %s" % (key, hint), "retryable": False})
        return env[key]

    def step(name, fn):
        try:
            r = fn()
        except QuickstartError as e:
            e.step = e.step or name
            raise
        out["steps"][name] = r
        log(name, r)
        return r

    def discover():
        root = api(session, base, "GET", "/api/v1")
        live = [c for c in root.get("supportedChains", []) if c.get("deals") is not False and c.get("status") == "live"]
        info = next((c for c in live if c["key"] == chain), None)
        if not info:
            raise QuickstartError("discover", "chain_not_supported", "%s is not a live deal chain." % chain, {"action": "use_chain", "next": "Set CHAIN to one of: %s." % ", ".join(c["key"] for c in live), "endpoint": {"method": "GET", "path": "/api/v1"}, "retryable": False})
        return info

    info = step("discover", discover)

    def blocks():
        t = api(session, base, "GET", "/api/v1/templates?chain=" + chain)
        names = [x["name"] for x in t.get("templates", []) if x.get("supported") is not False]
        if "delivery_vs_payment" not in names:
            raise QuickstartError("blocks", "block_not_supported", "delivery_vs_payment is not available on %s." % chain, {"action": "use_block", "next": "Pick a block from this list: %s." % ", ".join(names), "endpoint": {"method": "GET", "path": "/api/v1/templates?chain=" + chain}, "retryable": False})
        return {"count": len(names), "names": names}

    step("blocks", blocks)
    buyer = need("BUYER", "the paying agent's wallet address on this chain (address only, never a key).")
    seller = need("SELLER", "the delivering agent's wallet address on this chain.")
    terms = {"sellToken": need("SELL_TOKEN", "the token (contract address or mint) the seller delivers."), "sellAmount": env.get("SELL_AMOUNT") or "100", "payAsset": info["asset"], "payAmount": env.get("PAY_AMOUNT") or "5"}

    step("plan", lambda: api(session, base, "POST", "/api/v1/settle-plan", {"buyer": buyer, "seller": seller, "amountUsd": float(terms["payAmount"]), "constraints": {"chain": chain}, "withTransactions": False}))

    def open_deal():
        body = {"chain": chain, "buyer": buyer, "seller": seller, **terms}
        r = api(session, base, "POST", "/api/v1/settle", {**body, "consentOnly": True})  # 1) the terms the seller signs
        if not env.get("SELLER_SIG"):
            return r
        if not (env.get("VALID_UNTIL") and env.get("DEADLINE")):
            raise QuickstartError("open", "missing_env", "VALID_UNTIL and DEADLINE are not set.", {"action": "set_env", "next": "Set VALID_UNTIL and DEADLINE to the values the consentOnly call returned.", "retryable": False})
        extra = {"feeBps": int(env["FEE_BPS"])} if env.get("FEE_BPS") else {}
        return api(session, base, "POST", "/api/v1/settle", {**body, "sellerSig": env["SELLER_SIG"], "validUntil": int(env["VALID_UNTIL"]), "deadline": int(env["DEADLINE"]), **extra})  # 2) the createDeal transaction

    opened = step("open", open_deal)
    out["next"] = "The buyer wallet sends the returned transaction; GET /api/v1/settle/<dealId>?chain=%s lists approve and fund for both sides." % chain if env.get("SELLER_SIG") else opened.get("next") or "The seller signs the returned typedData, then run again with SELLER_SIG, VALID_UNTIL and DEADLINE set."
    return out


if __name__ == "__main__":
    try:
        o = run(log=lambda n, r: print("%s: %s" % (n, json.dumps(r)[:300])))
        print(json.dumps({"ok": True, "chain": o["chain"], "next": o["next"]}))
    except QuickstartError as e:
        print(json.dumps({"ok": False, "step": e.step, "error": describe_error(e)}, indent=2), file=sys.stderr)
        sys.exit(1)
    except requests.RequestException as e:
        print(json.dumps({"ok": False, "step": "network", "error": {"code": "network_error", "message": str(e), "fix": {"action": "retry_later", "next": "Check your connection and TIMOTHEIA_URL, then run again. GET /api/v1/status shows the health of the API.", "retryable": True}}}, indent=2), file=sys.stderr)
        sys.exit(1)
