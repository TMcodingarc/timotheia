"""Timotheia client additions for the five Timotheia native layers: identity and wallet links, receipt anchors, reputation, evaluators, spend policy.

Same methods as the JS SDK (timotheia-tim-layers.mjs) in snake_case, same chain handling: pass chain="..." per call or once on the client; the same calls work on every chain of the registry.
REST plus pure offline helpers: nothing here signs or sends. Wallet transactions (evaluator register and bond) are returned as calldata for YOUR wallet.
Server routes answer the framework 404 until the layers are live on the server you call.
"""
from __future__ import annotations

import json as _json
import re
from typing import Any, Dict, List, Optional, Sequence
from urllib.parse import quote, urlencode

try:  # inside the timotheia package
    from .types import TimotheiaError
except ImportError:  # staged standalone copy
    class TimotheiaError(Exception):  # type: ignore[no-redef]
        def __init__(self, code: str, message: str, fix: Optional[dict] = None, status: int = 0):
            Exception.__init__(self, message)
            self.code, self.message, self.fix, self.status = code, message, fix or {}, status

        @property
        def retryable(self) -> bool:
            return bool(self.fix.get("retryable"))

DEFAULT_URL = "https://api.timotheia.com"
_KEY = re.compile(r"^[a-z0-9-]{1,32}$")
_ADDR = re.compile(r"^0x[0-9a-fA-F]{40}$")
_H32 = re.compile(r"^0x[0-9a-fA-F]{64}$")
_ID = re.compile(r"^[A-Za-z0-9:_-]{1,90}$")
_WALLET = re.compile(r"^0x[0-9a-fA-F]{40}$|^[1-9A-HJ-NP-Za-km-z]{32,44}$|^[a-z0-9._-]{2,64}$")


def _bad(m: str) -> TimotheiaError:
    return TimotheiaError("bad_request", m, {"action": "fix_request", "next": m, "retryable": False}, 0)


# ---- keccak256 (pure Python; hashlib has only the NIST sha3) ----
_RC = [0x1, 0x8082, 0x800000000000808A, 0x8000000080008000, 0x808B, 0x80000001, 0x8000000080008081, 0x8000000000008009, 0x8A, 0x88, 0x80008009, 0x8000000A,
       0x8000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003, 0x8000000000008002, 0x8000000000000080, 0x800A, 0x800000008000000A,
       0x8000000080008081, 0x8000000000008080, 0x80000001, 0x8000000080008008]
_ROT = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44]
_PI = [10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1]
_M = (1 << 64) - 1


def _rotl(x: int, n: int) -> int:
    return ((x << n) | (x >> (64 - n))) & _M


def _f(st: List[int]) -> None:
    for rc in _RC:
        c = [st[x] ^ st[x + 5] ^ st[x + 10] ^ st[x + 15] ^ st[x + 20] for x in range(5)]
        for x in range(5):
            d = c[(x + 4) % 5] ^ _rotl(c[(x + 1) % 5], 1)
            for y in range(0, 25, 5):
                st[y + x] ^= d
        t = st[1]
        for i in range(24):
            j = _PI[i]
            st[j], t = _rotl(t, _ROT[i]), st[j]
        for y in range(0, 25, 5):
            row = st[y:y + 5]
            for x in range(5):
                st[y + x] = row[x] ^ ((~row[(x + 1) % 5]) & row[(x + 2) % 5])
        st[0] ^= rc


def keccak256(data: bytes) -> bytes:
    rate = 136
    p = bytearray(data) + b"\x01"
    p += b"\x00" * ((-len(p)) % rate)
    p[-1] |= 0x80
    st = [0] * 25
    for o in range(0, len(p), rate):
        for i in range(rate // 8):
            st[i] ^= int.from_bytes(p[o + i * 8:o + i * 8 + 8], "little")
        _f(st)
    return b"".join(st[i].to_bytes(8, "little") for i in range(4))


def _hx(h: str) -> bytes:
    return bytes.fromhex(h[2:] if h.startswith("0x") else h)


def _kh(b: bytes) -> str:
    return "0x" + keccak256(b).hex()


# ---- offline helpers ----
def leaf_hash(digest: str) -> str:
    """keccak256(0x00 || digest): the leaf of a receipt in an anchored batch."""
    return _kh(b"\x00" + _hx(digest))


def node_hash(a: str, b: str) -> str:
    """keccak256(0x01 || min || max): an inner node (sorted pair)."""
    x, y = _hx(a), _hx(b)
    lo, hi = (x, y) if x <= y else (y, x)
    return _kh(b"\x01" + lo + hi)


def _proof_ok(proof: Any) -> bool:
    return isinstance(proof, (list, tuple)) and len(proof) <= 32 and all(isinstance(p, str) and _H32.match(p) for p in proof)


def _climb(h: str, proof: Sequence[str]) -> str:
    for p in proof:
        h = node_hash(h, p)
    return h


def verify_anchor_proof(digest: str, proof: Sequence[str], root: str) -> bool:
    """Does `digest` belong to the batch with this `root`? Pure and offline; trusts nothing from the server."""
    if not (isinstance(digest, str) and _H32.match(digest) and isinstance(root, str) and _H32.match(root) and _proof_ok(proof)):
        return False
    return _climb(leaf_hash(digest), proof).lower() == root.lower()


def verify_score_proof(root: str, agent_id: str, facts_hash: str, proof: Sequence[str]) -> bool:
    """Does this agent's facts hash belong to the anchored score root? leaf = keccak256(0x00 || agentId || factsHash). Offline."""
    if not all(isinstance(v, str) and _H32.match(v) for v in (root, agent_id, facts_hash)) or not _proof_ok(proof):
        return False
    return _climb(_kh(b"\x00" + _hx(agent_id) + _hx(facts_hash)), proof).lower() == root.lower()


def link_digest(chain_id: int, registry: str, wallet_a: str, wallet_b: str, nonce: Any, deadline: int) -> str:
    """EIP-712 digest of a WalletLink message for the registry at (chain_id, registry)."""
    a, b = (wallet_a, wallet_b) if int(wallet_a, 16) < int(wallet_b, 16) else (wallet_b, wallet_a)
    word = lambda n: int(n).to_bytes(32, "big")  # noqa: E731
    addr = lambda x: bytes(12) + _hx(x.lower())  # noqa: E731
    k = lambda s: keccak256(s.encode())  # noqa: E731
    dom = keccak256(k("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)") + k("Timotheia Agent Registry") + k("1") + word(chain_id) + addr(registry))
    st = keccak256(k("WalletLink(address walletA,address walletB,uint256 nonce,uint64 deadline)") + addr(a) + addr(b) + word(nonce) + word(deadline))
    return _kh(b"\x19\x01" + dom + st)


def attach_policy(plan_body: Dict[str, Any], spend_policy: Dict[str, Any], spend_context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Adds spendPolicy (and spendContext) to a settle-plan body. Returns a new dict."""
    if not isinstance(plan_body, dict):
        raise _bad("planBody must be an object.")
    if not isinstance(spend_policy, dict):
        raise _bad("spendPolicy must be an object.")
    out = {**plan_body, "spendPolicy": spend_policy}
    if spend_context is not None:
        out["spendContext"] = spend_context
    return out


# ---- wallet transactions (calldata only) ----
_SEL = {"register": "0x279e59ef", "addBond": "0x4b8d24b0", "requestWithdraw": "0x745400c9", "cancelWithdraw": "0x84b76824", "executeWithdraw": "0xf8fd9795", "approve": "0x095ea7b3"}
_TYPE_BITS = {"hash": 1, "deadline": 2, "signedMetric": 4}


def _w(n: int) -> str:
    return format(n, "064x")


def _uint(v: Any, name: str, mx: int) -> int:
    if isinstance(v, bool):
        raise _bad(name + " must be a non-negative integer.")
    if isinstance(v, int):
        n = v
    elif isinstance(v, str) and re.match(r"^\d{1,78}$", v.strip()):
        n = int(v.strip())
    else:
        raise _bad(name + " must be a non-negative integer.")
    if n < 0 or n > mx:
        raise _bad(name + " is out of range.")
    return n


def _usd_micro(v: Any) -> int:
    s = str(v if v is not None else "").strip()
    if not re.match(r"^\d{1,12}(\.\d{1,6})?$", s):
        raise _bad("maxDealUsd must be a decimal USD amount with at most 6 decimals.")
    i, _, f = s.partition(".")
    return int(i) * 1_000_000 + int(f.ljust(6, "0") or "0")


def _types_mask(t: Any) -> int:
    if isinstance(t, int) and not isinstance(t, bool):
        return _uint(t, "types", 0xFFFFFFFF)
    if not isinstance(t, (list, tuple)) or not t:
        raise _bad("types must be a mask number or a non-empty list of hash, deadline, signedMetric.")
    m = 0
    for x in t:
        if x not in _TYPE_BITS:
            raise _bad("unknown evaluator rule type: %s" % x)
        m |= _TYPE_BITS[x]
    return m


def _reg(r: Any) -> str:
    if not isinstance(r, str) or not _ADDR.match(r):
        raise _bad("registry must be the TimEvaluatorRegistry address (0x...).")
    return r.lower()


def _step(name: str, to: str, data: str) -> Dict[str, Any]:
    return {"name": name, "transaction": {"to": to, "data": data, "value": "0"}}


def _approve(token: Any, registry: str, amount: int) -> Dict[str, Any]:
    if not isinstance(token, str) or not _ADDR.match(token):
        raise _bad("bondToken must be an EVM address.")
    return _step("approve_bond_token", token.lower(), _SEL["approve"] + _w(int(registry, 16)) + _w(amount))


class TimLayers:
    """Client of the layer routes. `chain` is the default chain key; a per-call chain= wins."""

    def __init__(self, base_url: str = DEFAULT_URL, chain: Optional[str] = None, session: Any = None, timeout: float = 30, headers: Optional[Dict[str, str]] = None):
        b = base_url.rstrip("/")
        self.root = b[:-7] if b.endswith("/api/v1") else b
        self.timeout = timeout
        self.headers = dict(headers or {})
        if session is None:
            import requests
            session = requests.Session()
        self.session = session
        self.chain = self._key(chain) if chain else None

    # ---- transport ----
    def _key(self, c: Optional[str], required: bool = False) -> str:
        v = str(c if c is not None else (self.chain or "")).strip().lower()
        if not v:
            if required:
                raise _bad("chain is required: pass chain= or set it on the client.")
            return ""
        if not _KEY.match(v):
            raise _bad("chain must be a chain registry key (letters, digits, dashes).")
        return v

    def _call(self, method: str, path: str, body: Optional[dict] = None) -> Any:
        try:
            r = self.session.request(method, self.root + path, json=body if method != "GET" else None, headers=self.headers, timeout=self.timeout)
        except Exception as e:  # network failure
            raise TimotheiaError("network_error", str(e), {"action": "retry", "next": "The request did not complete. Retry.", "retryable": True}, 0)
        try:
            j = r.json()
        except ValueError:
            j = None
        if not r.ok:
            e = j.get("error") if isinstance(j, dict) else None
            e = e if isinstance(e, dict) else {}
            raise TimotheiaError(e.get("code") or "http_%d" % r.status_code, e.get("message") or "Timotheia API %d" % r.status_code, e.get("fix") if isinstance(e.get("fix"), dict) else {}, r.status_code)
        return j

    @staticmethod
    def _q(**p: Any) -> str:
        s = urlencode({k: v for k, v in p.items() if v is not None and v != ""})
        return "?" + s if s else ""

    @staticmethod
    def _obj(v: Any, n: str) -> dict:
        if not isinstance(v, dict):
            raise _bad(n + " must be an object.")
        return v

    @staticmethod
    def _wallet(v: Any) -> str:
        s = str(v if v is not None else "").strip()
        if not _WALLET.match(s):
            raise _bad("wallet is missing or invalid.")
        return s

    # ---- identity ----
    def agent_identity(self, wallet: str, chain: Optional[str] = None) -> Any:
        return self._call("GET", "/api/v1/identity/links/" + quote(self._wallet(wallet), safe="") + self._q(chain=self._key(chain)))

    def link_typed_data(self, body: dict) -> Any:
        return self._call("POST", "/api/v1/identity/links/typed", self._obj(body, "body"))

    def submit_link(self, body: dict) -> Any:
        return self._call("POST", "/api/v1/identity/links", self._obj(body, "body"))

    def unlink(self, body: dict) -> Any:
        return self._call("POST", "/api/v1/identity/links", {**self._obj(body, "body"), "action": "unlink"})

    # ---- anchors ----
    def enroll_receipt(self, id: Any, chain: Optional[str] = None, contract: Optional[str] = None) -> Any:
        if not _ID.match(str(id if id is not None else "")):
            raise _bad("id (the agreement id) is required.")
        if contract is not None and not _ADDR.match(str(contract)):
            raise _bad("contract must be an EVM address.")
        return self._call("POST", "/api/v1/anchors/receipts", {"chain": self._key(chain, True), "id": str(id), **({"contract": contract} if contract else {})})

    def anchor_proof(self, id: Any, chain: Optional[str] = None, contract: Optional[str] = None) -> Any:
        if not _ID.match(str(id if id is not None else "")):
            raise _bad("id (the agreement id) is required.")
        if contract is not None and not _ADDR.match(str(contract)):
            raise _bad("contract must be an EVM address.")
        return self._call("GET", "/api/v1/anchors/receipts/" + self._key(chain, True) + "/" + quote(str(id), safe="") + self._q(contract=contract))

    def anchor_epoch(self, epoch: Any) -> Any:
        try:
            e = int(epoch)
        except (TypeError, ValueError):
            raise _bad("epoch must be a positive integer.")
        if isinstance(epoch, (bool, float)) or e < 1 or e > 10 ** 9:
            raise _bad("epoch must be a positive integer.")
        return self._call("GET", "/api/v1/anchors/epochs/%d" % e)

    def verify_anchor_proof_remote(self, digest: str, proof: Sequence[str], root: str) -> Any:
        if not (isinstance(digest, str) and _H32.match(digest) and isinstance(root, str) and _H32.match(root) and _proof_ok(proof)):
            raise _bad("digest, root and every proof element must be 32-byte hex values.")
        return self._call("POST", "/api/v1/anchors/verify", {"digest": digest, "proof": list(proof), "root": root})

    # ---- reputation ----
    def reputation_info(self) -> Any:
        return self._call("GET", "/api/v1/tim-layers/reputation")

    def reputation_anchor(self, agent: str, chain: Optional[str] = None, max_age_seconds: Optional[int] = None) -> Any:
        a = str(agent if agent is not None else "").strip()
        if not a or len(a) > 128:
            raise _bad("agent (any wallet of the agent or its 32 byte id) is required.")
        if max_age_seconds is not None and (isinstance(max_age_seconds, bool) or not isinstance(max_age_seconds, int) or max_age_seconds < 1):
            raise _bad("maxAgeSeconds must be a positive integer.")
        return self._call("GET", "/api/v1/tim-layers/reputation/" + quote(a, safe="") + self._q(chain=self._key(chain), maxAgeSeconds=max_age_seconds))

    # ---- evaluators ----
    def evaluators(self) -> Any:
        return self._call("GET", "/api/v1/tim-layers/evaluators")

    def evaluator(self, address: str) -> Any:
        if not isinstance(address, str) or not _ADDR.match(address):
            raise _bad("address must be an EVM address.")
        return self._call("GET", "/api/v1/tim-layers/evaluators/" + address)

    def evaluator_decide(self, body: dict) -> Any:
        b = self._obj(body, "body")
        return self._call("POST", "/api/v1/tim-layers/evaluators/decide", {**b, "chain": self._key(b.get("chain"), True)})

    def evaluator_register_tx(self, registry: str, bond_amount: Any, types: Any, max_deal_usd: Any, profile_hash: Optional[str] = None, bond_token: Optional[str] = None) -> Dict[str, Any]:
        r = _reg(registry)
        amt = _uint(bond_amount, "bondAmount", (1 << 128) - 1)
        if amt == 0:
            raise _bad("bondAmount must be above 0.")
        ph = "0x" + "00" * 32 if profile_hash is None else profile_hash
        if not isinstance(ph, str) or not _H32.match(ph):
            raise _bad("profileHash must be a 32-byte hex value.")
        data = _SEL["register"] + _w(amt) + _w(_types_mask(types)) + _w(_uint(_usd_micro(max_deal_usd), "maxDealUsd", (1 << 64) - 1)) + ph[2:].lower()
        return {"steps": ([_approve(bond_token, r, amt)] if bond_token else []) + [_step("register_evaluator", r, data)]}

    def evaluator_bond_tx(self, registry: str, action: str = "add", amount: Any = None, bond_token: Optional[str] = None) -> Dict[str, Any]:
        r = _reg(registry)
        if action == "cancel_withdraw":
            return {"steps": [_step("cancel_withdraw", r, _SEL["cancelWithdraw"])]}
        if action == "execute_withdraw":
            return {"steps": [_step("execute_withdraw", r, _SEL["executeWithdraw"])]}
        if action not in ("add", "request_withdraw"):
            raise _bad("action must be add, request_withdraw, cancel_withdraw or execute_withdraw.")
        amt = _uint(amount, "amount", (1 << 256) - 1)
        if amt == 0:
            raise _bad("amount must be above 0.")
        if action == "request_withdraw":
            return {"steps": [_step("request_withdraw", r, _SEL["requestWithdraw"] + _w(amt))]}
        return {"steps": ([_approve(bond_token, r, amt)] if bond_token else []) + [_step("add_bond", r, _SEL["addBond"] + _w(amt))]}

    # ---- spend policy ----
    def policy_check(self, body: dict) -> Any:
        b = self._obj(body, "body")
        self._obj(b.get("policy"), "policy")
        rq = self._obj(b.get("request"), "request")
        c = self._key(rq.get("chain"))
        return self._call("POST", "/api/v1/policy/check", {**b, "request": {**rq, "chain": c} if c and rq.get("chain") is None else rq})

    def settle_plan_with_policy(self, body: dict, spend_policy: Optional[dict] = None, spend_context: Optional[dict] = None, chain: Optional[str] = None) -> Any:
        b0 = self._obj(body, "body")
        b = attach_policy(b0, spend_policy if spend_policy is not None else b0.get("spendPolicy"), spend_context if spend_context is not None else b0.get("spendContext"))
        ck = self._key(chain)
        if ck and not (isinstance(b.get("constraints"), dict) and b["constraints"].get("chain")):
            b = {**b, "constraints": {**(b.get("constraints") or {}), "chain": ck}}
        return self._call("POST", "/api/v1/settle-plan", b)
