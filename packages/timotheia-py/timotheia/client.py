"""TimotheiaClient: a thin requests client for the Timotheia REST API (https://api.timotheia.com/api/v1).

Timotheia plans, your wallet signs and sends: the create calls return typed data and transactions, never custody. The same client works on every chain
(`chain="base"`, `"robinhood"`, `"solana"` ...) with identical calls. SandboxClient adds the zero-funds sandbox helpers.
"""
from __future__ import annotations

import hashlib
import hmac
import re
import time
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlencode

import requests

from .types import Agreement, AgreementQuote, TimotheiaError

DEFAULT_URL = "https://api.timotheia.com"


def verify_webhook(secret: str, timestamp: Any, body: str, signature: str, now: Optional[float] = None, tolerance_seconds: int = 300) -> Dict[str, Any]:
    """Checks one webhook delivery from POST /agreements/watch. Pass the secret you got ONCE at registration, the raw request body (exactly as received) and the headers
    x-timotheia-webhook-timestamp and x-timotheia-signature-v1. Returns {"ok": True} or {"ok": False, "reason": "bad_input" | "bad_timestamp" | "stale" | "bad_signature"}.
    A timestamp more than tolerance_seconds from now is a replay and fails. Constant-time compare."""
    if not isinstance(secret, str) or not secret or not isinstance(body, str) or not isinstance(signature, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", signature):
        return {"ok": False, "reason": "bad_input"}
    try:
        ts = int(str(timestamp))
    except ValueError:
        return {"ok": False, "reason": "bad_timestamp"}
    if ts <= 0:
        return {"ok": False, "reason": "bad_timestamp"}
    if abs((time.time() if now is None else now) - ts) > tolerance_seconds:
        return {"ok": False, "reason": "stale"}
    want = hmac.new(secret.encode(), f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()
    return {"ok": True} if hmac.compare_digest(want, signature.lower()) else {"ok": False, "reason": "bad_signature"}


class TimotheiaClient:
    def __init__(self, base_url: str = DEFAULT_URL, chain: str = "base", session: Optional[requests.Session] = None, timeout: float = 30, headers: Optional[Dict[str, str]] = None, source: Optional[str] = None, client: Optional[str] = None):
        b = base_url.rstrip("/")
        self.api = b if b.endswith("/api/v1") or "/api/v1/" in b else b + "/api/v1"
        self.chain = chain.lower()
        self.session = session or requests.Session()
        self.timeout = timeout
        self.headers = dict(headers or {})
        # Optional channel tag (source: where your agent found Timotheia, client: your framework or agent name; short labels a-z 0-9 _ . : -). Sent as headers on every call. Never required, never changes what is signed; the operator sees it in aggregate counts only.
        if source:
            self.headers.setdefault("x-timotheia-source", str(source))
        if client:
            self.headers.setdefault("x-timotheia-client", str(client))

    # ---- transport ----
    def request(self, method: str, path: str, body: Optional[dict] = None, headers: Optional[Dict[str, str]] = None) -> Any:
        r = self.session.request(method, self.api + path, json=body if method != "GET" else None, headers={**self.headers, **(headers or {})}, timeout=self.timeout)
        try:
            j = r.json()
        except ValueError:
            j = {}
        if not r.ok:
            err = j.get("error") if isinstance(j, dict) else None
            err = err if isinstance(err, dict) else {}
            raise TimotheiaError(err.get("code") or "http_%d" % r.status_code, err.get("message") or "Timotheia API %d" % r.status_code, err.get("fix") or {}, r.status_code)
        return j

    def get(self, path: str) -> Any:
        return self.request("GET", path)

    def post(self, path: str, body: Optional[dict] = None, headers: Optional[Dict[str, str]] = None) -> Any:
        return self.request("POST", path, body or {}, headers)

    def _q(self, path: str, **params: Any) -> str:
        p = {"chain": self.chain, **{k: v for k, v in params.items() if v is not None}}
        return path + ("&" if "?" in path else "?") + urlencode(p)

    # ---- discovery ----
    def info(self) -> Dict[str, Any]:
        return self.get("")

    def blocks(self, id: Optional[str] = None, chain: Optional[str] = None) -> Dict[str, Any]:
        return self.get("/blocks" + ("?id=" + quote(id) if id else "?chain=" + quote(chain) if chain else ""))

    def templates(self) -> Dict[str, Any]:
        return self.get(self._q("/templates"))

    def settle_plan(self, buyer: str, seller: Optional[str] = None, **fields: Any) -> Dict[str, Any]:
        constraints = {"chain": self.chain, **(fields.pop("constraints", None) or {})}
        return self.post("/settle-plan", {"buyer": buyer, **({"seller": seller} if seller else {}), **fields, "constraints": constraints})

    # ---- agreements ----
    def create_agreement(self, payer: str, payee: str, amount: str, conditions: List[Dict[str, Any]], asset: str = "usdc", **fields: Any) -> AgreementQuote:
        return self.post("/agreements", {"payer": payer, "payee": payee, "amount": amount, "asset": asset, "conditions": conditions, "chain": self.chain, **fields})

    def from_template(self, template: str, payer: str, payee: str, amount: str, **fields: Any) -> AgreementQuote:
        return self.post("/agreements/from-template", {"template": template, "payer": payer, "payee": payee, "amount": amount, "chain": self.chain, **fields})

    def agreement(self, id: Any) -> Agreement:
        return self.get(self._q("/agreements/" + quote(str(id))))

    def agreement_next(self, id: Any, party: Optional[str] = None) -> Dict[str, Any]:
        """What may I do now? Open actions of one agreement (attest, object, vote, poke, release, refund, claim), who may take each and until when,
        what happens if nobody acts (onSilence), the phase and a needsHuman flag. Read-only, the same on every chain; pass party=<wallet> to get forYou. The sandbox does not serve this route."""
        return self.get(self._q("/agreements/" + quote(str(id)) + "/next", party=party))

    def inbox(self, wallet: str, after: Optional[str] = None, limit: Optional[int] = None) -> Dict[str, Any]:
        """The inbox of a wallet: what happened to its agreements (agreement.created, .action_needed, .ready, .released, .refunded), oldest first.
        Read with a cursor: call again with after=<cursor> until `more` is false. Read-only, the same on every chain. The sandbox does not serve this route."""
        return self.get(self._q("/inbox/" + quote(str(wallet)), after=after, limit=limit))

    def agreements(self, **filters: Any) -> Dict[str, Any]:
        return self.get(self._q("/agreements", **filters))

    # ---- streams ----
    def create_stream(self, payer: str, payee: str, amount: str, durationSeconds: int, asset: str = "usdc", **fields: Any) -> AgreementQuote:
        return self.post("/streams", {"payer": payer, "payee": payee, "amount": amount, "asset": asset, "durationSeconds": durationSeconds, "chain": self.chain, **fields})

    def stream(self, id: Any) -> Dict[str, Any]:
        return self.get(self._q("/streams/" + quote(str(id))))

    # ---- vesting (token locks) ----
    def create_lock(self, locker: str, token: str, amount: str, durationDays: float, beneficiary: Optional[str] = None, **fields: Any) -> AgreementQuote:
        """POST /vesting on this client's chain: the approve and createLock steps (fields: cliffDays, stepDays, startAt, ref ...)."""
        return self.post("/vesting", {"locker": locker, "token": token, "amount": amount, "durationDays": durationDays, **({"beneficiary": beneficiary} if beneficiary else {}), "chain": self.chain, **fields})

    def lock(self, id: Any) -> Dict[str, Any]:
        """GET /vesting/{id}: schedule, unlocked, claimed, claimable and the claim transaction."""
        return self.get(self._q("/vesting/" + quote(str(id))))
