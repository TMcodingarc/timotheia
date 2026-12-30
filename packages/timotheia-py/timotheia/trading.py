"""Trading toolkit maths, identical to lib/trading.ts and public/sdk/timotheia-trading.mjs (shared vectors in tests/vectors.json).

Pure Python, standard library only, integer maths only (no floats), 6-decimal scaling. Usable from Hummingbot, Freqtrade, LangGraph or any Python bot.
It proves arithmetic on the inputs it is given and that a commitment came before a reveal; it does not prove an input is honest.
Dicts keep the JSON field names of the JS SDK (navStart, returnBps, ...), so a statement or profile is the same object in both languages.
Times: ISO strings with Z or an offset (a date-time without offset is read as UTC) or unix time in ms.
"""
import hashlib
import json
import math
import re
import time
from decimal import Decimal
from typing import Any, Callable, Dict, List, Optional

MAX_LEAVES = 4096
MICRO = 1_000_000
LOSS_KINDS = ["bond_slashed", "fee_paid_undelivered", "swap_loss", "loss"]
GAIN_KINDS = ["gain", "swap_gain", "fee_received"]

_HEX64 = re.compile(r"[0-9a-f]{64}")
_DEC = re.compile(r"[0-9]+(\.[0-9]{1,6})?")
_DEC_SIGNED = re.compile(r"-?[0-9]+(\.[0-9]{1,6})?")
_AMOUNT = re.compile(r"[0-9]+(\.[0-9]+)?")
_NAME = re.compile(r"[\w.:-]{1,64}", re.ASCII)
_ISO = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]+))?(Z|[+-][0-9]{2}:[0-9]{2})")
_JS_WS = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_MAX_SAFE = 2 ** 53 - 1


class TradingError(Exception):
    """code is the same machine-readable code as the JS SDK. needs_human is True for drawdown_stop."""

    def __init__(self, code: str, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.needs_human = code == "drawdown_stop"
        self.fix: Dict[str, Any] = extra.pop("fix", None) or {}
        for k, v in extra.items():
            setattr(self, k, v)


def _bad(code: str, message: str):
    raise TradingError(code, message)


def _tdiv(a: int, b: int) -> int:
    """Integer division truncating toward zero (BigInt semantics), not flooring."""
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b >= 0) else -q


def _is_num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _is_int(x: Any) -> bool:
    """Number.isInteger: a whole number (5.0 counts, True/"5"/None do not)."""
    return (isinstance(x, int) and not isinstance(x, bool)) or (isinstance(x, float) and math.isfinite(x) and x.is_integer())


def _truthy(x: Any) -> bool:
    """JavaScript truthiness for JSON values ({} and [] are truthy)."""
    if x is None or x is False:
        return False
    if _is_num(x):
        return x != 0 and x == x
    if isinstance(x, str):
        return x != ""
    return True


def _u16len(s: str) -> int:
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


def _g(o: Any, k: str) -> Any:
    """o?.k: missing key and non-object both read as undefined (None)."""
    return o.get(k) if isinstance(o, dict) else None


# ---- JS number formatting ----
def _js_number(x: Any) -> str:
    """String(x) for a number, like JavaScript (1e21 -> "1e+21", 1e-7 -> "1e-7", 100.0 -> "100")."""
    if isinstance(x, int) and abs(x) <= _MAX_SAFE:
        return str(x)
    try:
        x = float(x)
    except OverflowError:
        return "Infinity" if x > 0 else "-Infinity"
    if x != x:
        return "NaN"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    if x == 0:
        return "0"
    sign = "-" if x < 0 else ""
    t = Decimal(repr(abs(x))).as_tuple()
    digits, exp = list(t.digits), t.exponent
    while len(digits) > 1 and digits[-1] == 0:
        digits.pop()
        exp += 1
    d = "".join(map(str, digits))
    k, n = len(d), len(d) + exp
    if k <= n <= 21:
        r = d + "0" * (n - k)
    elif 0 < n <= 21:
        r = d[:n] + "." + d[n:]
    elif -6 < n <= 0:
        r = "0." + "0" * (-n) + d
    else:
        e = n - 1
        es = ("+" if e >= 0 else "-") + str(abs(e))
        r = d + "e" + es if k == 1 else d[0] + "." + d[1:] + "e" + es
    return sign + r


def _js_str(v: Any) -> str:
    """String(v ?? "") for the scalar values a JSON document can hold."""
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if _is_num(v):
        return _js_number(v)
    return str(v)


# ---- canonical JSON ----
_LONE = re.compile("[\ud800-\udfff]")


def _js_string(v: str) -> str:
    v = v.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")  # a valid pair is one character, like JS
    return _LONE.sub(lambda m: "\\u%04x" % ord(m.group()), json.dumps(v, ensure_ascii=False))  # lone surrogates are escaped (well-formed JSON.stringify)


def canonical_json(v: Any, _depth: int = 0) -> str:
    """Keys sorted (by UTF-16 code units, like JS), no whitespace, non-ASCII kept as is. Same bytes as canonicalJson in JS.
    Only None, bool, finite numbers, str, list/tuple and dict with str keys can be committed; anything else (sets, bytes, dates, objects, NaN) is refused with bad_json. Nesting is limited to 64 levels."""
    if _depth > 64:
        _bad("bad_json", "Nesting is limited to 64 levels.")
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        if isinstance(v, float) and not math.isfinite(v):
            _bad("bad_json", "Numbers must be finite.")
        return _js_number(v)
    if isinstance(v, str):
        return _js_string(v)
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(canonical_json(x, _depth + 1) for x in v) + "]"
    if isinstance(v, dict):
        if not all(isinstance(k, str) for k in v):
            _bad("bad_json", "Object keys must be strings.")
        keys = sorted(v.keys(), key=lambda k: k.encode("utf-16-be", "surrogatepass"))
        return "{" + ",".join(_js_string(k) + ":" + canonical_json(v[k], _depth + 1) for k in keys) + "}"
    _bad("bad_json", "Only strings, numbers, booleans, null, arrays and plain objects can be committed.")


def sha256_hex(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def hash_of(obj: Any) -> str:
    """sha256 of the canonical JSON of any object: the `hash` you append to a journal."""
    return sha256_hex(canonical_json(obj))


# ---- Merkle commitments (sorted pairs, so a proof needs no left/right flags) ----
def leaf_hash(signal: Any) -> str:
    return sha256_hex(canonical_json(signal))


def _pair(a: str, b: str) -> str:
    return sha256_hex(a + b) if a < b else sha256_hex(b + a)


def _level(nodes: List[str]) -> List[str]:
    return [(_pair(nodes[i], nodes[i + 1]) if i + 1 < len(nodes) else nodes[i]) for i in range(0, len(nodes), 2)]


def _check_leaves(leaves: Any) -> None:
    if not isinstance(leaves, (list, tuple)) or len(leaves) < 1 or len(leaves) > MAX_LEAVES:
        _bad("bad_leaves", f"Give 1 to {MAX_LEAVES} leaves.")
    for x in leaves:
        if not isinstance(x, str) or not _HEX64.fullmatch(x):
            _bad("bad_leaves", "Every leaf is a lowercase 64-character hex sha256.")


def merkle_root(leaves: List[str]) -> str:
    _check_leaves(leaves)
    n = list(leaves)
    while len(n) > 1:
        n = _level(n)
    return n[0]


def merkle_proof(leaves: List[str], index: int) -> List[str]:
    _check_leaves(leaves)
    if not _is_int(index) or index < 0 or index >= len(leaves):
        _bad("bad_index", "index is outside the leaves.")
    proof: List[str] = []
    n, i = list(leaves), int(index)
    while len(n) > 1:
        sib = i + 1 if i % 2 == 0 else i - 1
        if sib < len(n):
            proof.append(n[sib])
        i //= 2
        n = _level(n)
    return proof


def merkle_proofs(leaves: List[str]) -> List[List[str]]:
    """All proofs at once, O(N): the levels are built one time."""
    _check_leaves(leaves)
    levels = [list(leaves)]
    while len(levels[-1]) > 1:
        levels.append(_level(levels[-1]))
    out: List[List[str]] = []
    for idx in range(len(leaves)):
        proof: List[str] = []
        i = idx
        for d in range(len(levels) - 1):
            n = levels[d]
            sib = i + 1 if i % 2 == 0 else i - 1
            if sib < len(n):
                proof.append(n[sib])
            i //= 2
        out.append(proof)
    return out


def verify_merkle_proof(root: str, leaf: str, proof: List[str]) -> bool:
    def ok(x: Any) -> bool:
        return isinstance(x, str) and bool(_HEX64.fullmatch(x))
    if not ok(root) or not ok(leaf) or not isinstance(proof, (list, tuple)) or len(proof) > 13 or not all(ok(p) for p in proof):
        return False
    h = leaf
    for p in proof:
        h = _pair(h, p)
    return h == root


def commit_signals(signals: List[Any], require_nonce: bool = True) -> Dict[str, Any]:
    """{ root, count, leaves, proofs, termsText }. Put termsText into the agreement terms BEFORE the outcome window; reveal later with a proof.
    Every signal needs a random string "nonce" of at least 16 characters, otherwise revealed neighbours can be guessed back to the signals still hidden (uuid.uuid4().hex works). require_nonce=False skips the check."""
    if not isinstance(signals, (list, tuple)) or len(signals) < 1 or len(signals) > MAX_LEAVES:
        _bad("bad_leaves", f"signals: a list of 1 to {MAX_LEAVES} objects.")
    if require_nonce:
        for x in signals:
            n = _g(x, "nonce")
            if not isinstance(n, str) or _u16len(n) < 16:
                _bad("nonce_required", "Every signal needs a random string nonce of at least 16 characters, otherwise revealed neighbours can be guessed back to the signals still hidden (uuid.uuid4().hex works). Pass require_nonce=False to skip.")
    leaves = [leaf_hash(s) for s in signals]
    root, proofs = merkle_root(leaves), merkle_proofs(leaves)
    return {"root": root, "count": len(leaves), "leaves": leaves, "proofs": proofs, "termsText": f"Signal commitment sha256-merkle root {root} count {len(leaves)}"}


# ---- decimals as scaled integers (6 places) ----
def dec(v: Any, what: str, signed: bool = False) -> int:
    """A string or a number (bool, list, dict, None are refused), at most 40 characters, at most 6 decimal places."""
    if not isinstance(v, str) and not _is_num(v):
        _bad("bad_number", f'{what} must be a decimal string like "12.5".')
    s = _js_str(v).strip(_JS_WS)
    if _u16len(s) > 40 or not (_DEC_SIGNED if signed else _DEC).fullmatch(s):
        _bad("bad_number", f"{what} must be a decimal with at most 6 places{'' if signed else ', not negative'}.")
    neg = s.startswith("-")
    w, _, f = s.replace("-", "").partition(".")
    m = int(w) * MICRO + int((f + "000000")[:6])
    return -m if neg else m


def str6(m: int) -> str:
    neg, a = m < 0, abs(m)
    return ("-" if neg else "") + str(a // MICRO) + "." + str(a % MICRO).rjust(6, "0")


def _days(y: int, m: int, d: int) -> int:
    """Days since 1970-01-01 (proleptic Gregorian); d may run past the month end and rolls over, like Date.parse."""
    y -= 1 if m <= 2 else 0
    era = y // 400
    yoe = y - era * 400
    doy = (153 * (m + (-3 if m > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def _parse_iso(s: str) -> Optional[int]:
    m = _ISO.fullmatch(s)
    if not m:
        return None
    y, mo, d, hh, mi, ss = (int(m.group(i)) for i in range(1, 7))
    frac, tz = m.group(7), m.group(8)
    if not (1 <= mo <= 12 and 1 <= d <= 31 and hh <= 24 and mi <= 59 and ss <= 59):
        return None
    ms = int(((frac or "") + "000")[:3])
    if hh == 24 and (mi or ss or ms or (frac and int(frac))):
        return None
    out = ((_days(y, mo, d) * 24 + hh) * 60 + mi) * 60_000 + ss * 1000 + ms
    if tz != "Z":
        oh, om = int(tz[1:3]), int(tz[4:6])
        if oh > 23 or om > 59:
            return None
        out -= (-1 if tz[0] == "-" else 1) * (oh * 60 + om) * 60_000
    return out


def _ms(t: Any, what: str) -> int:
    """Strict, same as JS: a whole unix time in ms (a safe integer) or ISO YYYY-MM-DDTHH:MM:SS(.fff)?(Z|+HH:MM). No naive times, no other formats."""
    n: Optional[int] = None
    if _is_num(t):
        if _is_int(t) and abs(t) <= _MAX_SAFE:
            n = int(t)
    elif isinstance(t, str):
        n = _parse_iso(t)
    if n is None or abs(n) > _MAX_SAFE:
        _bad("bad_time", f"{what} must be an integer unix time in ms or an ISO time with Z or an offset, like 2026-12-01T00:00:00Z.")
    return n


# ---- return recomputed from a statement (Modified Dietz) ----
def recompute_return(st: Dict[str, Any]) -> Dict[str, Any]:
    """Return in basis points (truncated toward zero) = (NAVend - NAVstart - net flows) / (NAVstart + time-weighted flows). Deposits positive, withdrawals negative."""
    a, b = dec(_g(st, "navStart"), "navStart"), dec(_g(st, "navEnd"), "navEnd")
    t0, t1 = _ms(_g(st, "periodStart"), "periodStart"), _ms(_g(st, "periodEnd"), "periodEnd")
    if not t1 > t0:
        _bad("bad_period", "periodEnd must be after periodStart.")
    flows = _g(st, "flows")
    flows = [] if flows is None else flows
    if not isinstance(flows, (list, tuple)) or len(flows) > 1000:
        _bad("bad_flows", "flows must be a list of at most 1000.")
    net = wnum = 0
    T = t1 - t0
    for f in flows:
        t, amt = _ms(_g(f, "t"), "flow time"), dec(_g(f, "amount"), "flow amount", signed=True)
        if t < t0 or t > t1:
            _bad("flow_outside_period", "Every flow must lie inside the period.")
        net += amt
        wnum += amt * (t1 - t)
    wsum = _tdiv(wnum, T)
    denom, gain = a + wsum, b - a - net
    if denom <= 0:
        _bad("bad_denominator", "navStart plus the weighted flows must be above 0.")
    if b < 0:
        _bad("bad_number", "navEnd must not be negative.")
    return {"returnBps": _tdiv(gain * 10000, denom), "method": "modified_dietz", "netFlows": str6(net), "denominator": str6(denom), "gain": str6(gain)}


# ---- performance-fee ladder ----
def fee_ladder(p: Dict[str, Any], return_bps: Optional[int] = None) -> Dict[str, Any]:
    mx = dec(_g(p, "maxFeeUsd"), "maxFeeUsd")
    th = _g(p, "thresholdsBps")
    if return_bps is not None and (isinstance(return_bps, bool) or not isinstance(return_bps, int)):
        _bad("bad_number", "returnBps must be a whole number (basis points).")
    if not isinstance(th, (list, tuple)) or len(th) < 2 or len(th) > 12 or not all(_is_int(x) for x in th) or any(i > 0 and th[i] <= th[i - 1] for i in range(len(th))):
        _bad("bad_thresholds", "thresholdsBps: 2 to 12 whole numbers, strictly rising.")
    each, used, tiers = mx // len(th), 0, []
    for i, x in enumerate(th):
        amt = mx - used if i == len(th) - 1 else each
        used += amt
        tier: Dict[str, Any] = {"tier": i + 1, "thresholdBps": int(x), "amountUsd": str6(amt)}
        if return_bps is not None:
            tier["reached"] = return_bps >= x
        tiers.append(tier)
    return {"tiers": tiers, "totalUsd": str6(mx), "note": "One agreement per tier (arbiter_escrow). The evaluator attests tier i only if the recomputed return reaches its threshold; unattested tiers refund after expiry. Tiers are discrete."}


# ---- fill check ----
def check_fill(fill: Dict[str, Any], limit: Dict[str, Any]) -> Dict[str, Any]:
    """Did an executed fill respect the committed limit? A key that is missing is "not set"; a value of None is a value and is refused."""
    fill, limit = (fill if isinstance(fill, dict) else {}), (limit if isinstance(limit, dict) else {})
    r: List[str] = []
    side = limit.get("side")
    if side not in ("buy", "sell") or fill.get("side") not in ("buy", "sell"):
        _bad("bad_side", "side must be exactly buy or sell on both the fill and the limit.")
    if not any(k in limit for k in ("maxPx", "minPx", "maxQty", "validFrom", "validUntil")):
        _bad("bad_limit", "The limit has no constraint to check.")
    if (side == "buy" and "minPx" in limit) or (side == "sell" and "maxPx" in limit):
        _bad("bad_limit", "A buy limit uses maxPx, not minPx." if side == "buy" else "A sell limit uses minPx, not maxPx.")
    if fill.get("side") != side:
        r.append("side differs from the limit")
    px, qty, ts = dec(fill.get("px"), "px"), dec(fill.get("qty"), "qty"), _ms(fill.get("ts"), "ts")
    if qty == 0:
        _bad("bad_number", "qty must be above 0.")
    if side == "buy" and "maxPx" in limit and px > dec(limit["maxPx"], "maxPx"):
        r.append("buy price above maxPx")
    if side == "sell" and "minPx" in limit and px < dec(limit["minPx"], "minPx"):
        r.append("sell price below minPx")
    if "maxQty" in limit and qty > dec(limit["maxQty"], "maxQty"):
        r.append("quantity above maxQty")
    if "validFrom" in limit and ts < _ms(limit["validFrom"], "validFrom"):
        r.append("fill before validFrom")
    if "validUntil" in limit and ts > _ms(limit["validUntil"], "validUntil"):
        r.append("fill after validUntil")
    return {"ok": len(r) == 0, "reasons": r}


# ---- trading profile -> spend policy ----
def profile_to_policy(p: Dict[str, Any]) -> Dict[str, Any]:
    """Trading profile -> the spend policy fields a mandate and settle-plan enforce; venue and drawdown limits stay with the bot (DrawdownGuard)."""
    p = p if isinstance(p, dict) else {}
    policy: Dict[str, Any] = {"version": 1}
    not_enforced: List[str] = []

    def lst(k: str) -> Optional[List[str]]:
        if k not in p:
            return None
        v = p[k]
        if not isinstance(v, list) or len(v) < 1 or len(v) > 50 or any(not isinstance(x, str) or not _NAME.fullmatch(x.strip(_JS_WS)) for x in v):
            _bad("bad_list", f"{k} must be a list of 1 to 50 short names (an empty list is refused: leave it out for no restriction).")
        return [x.strip(_JS_WS) for x in v]

    for k in ("perDealMaxUsd", "perDayMaxUsd"):
        if k in p:
            dec(p[k], k)
            policy[k] = _js_str(p[k]).strip(_JS_WS)
    if "maxDealsPerDay" in p:
        v = p["maxDealsPerDay"]
        if not _is_int(v) or v < 1:
            _bad("bad_number", "maxDealsPerDay must be a whole number of at least 1.")
        policy["maxDealsPerDay"] = int(v)
    ch, as_, ve = lst("allowedChains"), lst("allowedAssets"), lst("allowedVenues")
    if ch:
        policy["allowedChains"] = ch
    if as_:
        policy["allowedAssets"] = as_
    if "minCounterpartyReputation" in p:
        m, ok = p["minCounterpartyReputation"], ["minSettledDeals", "minDistinctCounterparties", "minCompletionRatePct"]
        if not isinstance(m, dict) or any(k not in ok or not _is_num(m[k]) or not math.isfinite(m[k]) or m[k] < 0 for k in m):
            _bad("bad_reputation", f"minCounterpartyReputation: numbers for {', '.join(ok)} only.")
        policy["minCounterpartyReputation"] = m
    if ve:
        not_enforced.append("allowedVenues")
    if "maxDrawdownBps" in p:
        v = p["maxDrawdownBps"]
        if not _is_int(v) or v < 1 or v > 10000:
            _bad("bad_number", "maxDrawdownBps must be a whole number from 1 to 10000.")
        not_enforced.append("maxDrawdownBps")
    out: Dict[str, Any] = {"policy": policy, "notEnforcedByServer": not_enforced}
    if not_enforced:
        out["note"] = f"{', '.join(not_enforced)} is enforced by the bot itself (createDrawdownGuard in /sdk/timotheia-trading.mjs), not by the server."
    return out


# ---- drawdown guard ----
def to_micro(v: Any) -> int:
    """"12.5" -> 12500000 (6 decimals, rounded UP so a cap is never exceeded by rounding). Negative numbers are refused."""
    s = _js_str(v).strip(_JS_WS)
    if not _AMOUNT.fullmatch(s):
        _bad("bad_amount", f"Not a USD amount: {s}")
    w, _, f = s.partition(".")
    rest = f[6:]
    return int(w) * MICRO + int((f + "000000")[:6]) + (1 if re.search(r"[1-9]", rest) else 0)


def from_micro(m: int) -> str:
    return str6(m)


class _MemoryStore:
    def __init__(self) -> None:
        self._m: Dict[str, str] = {}

    def get(self, k: str) -> Optional[str]:
        return self._m.get(k)

    def set(self, k: str, v: str) -> None:
        self._m[k] = v


def _js_round(x: float) -> int:
    return math.floor(x + 0.5)


def _js_to_number(v: Any) -> float:
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if _is_num(v):
        return float(v)
    if isinstance(v, str):
        s = v.strip(_JS_WS)
        if s == "":
            return 0.0
        if re.fullmatch(r"[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?", s):
            return float(s)
        if s in ("Infinity", "+Infinity"):
            return math.inf
        if s == "-Infinity":
            return -math.inf
    return math.nan


class DrawdownGuard:
    """Synchronous loss cap for a trading bot (same ledger semantics as createDrawdownGuard in the JS SDK).

    max_loss_usd      stop when realised loss in the window reaches this (net of gains in the same window)
    max_drawdown_pct  stop when realised loss reaches this share of start_equity_usd
    window            "since_start" (default) | "utc_day" | "rolling_24h"
    store             object with get(key) -> str|None and set(key, str); default is memory. An unreadable store trips the guard (fails closed).
    key               store key; the default includes the limits and the window, so two guards with different limits never share a ledger
    on_trip           called once when the stop trips: on_trip({"reason", "realisedLossUsd", "ledger"})
    revoke            optional callable, called on trip BEFORE the store write; a failing revoke or store never skips the stop
    cap_request_to_remaining  preflight({"usd": x}) refuses (exposure_above_limit) a request larger than the loss budget left
    authorize_reset   optional callable(authorization) -> bool; reset() needs it to return True (code reset_not_authorized), so only the operator, not the bot, can reset
    now               callable returning ms, for tests
    Call preflight() before every deal (raises TradingError code "drawdown_stop", needs_human True), record() after every outcome.
    The guard limits NET realised loss (gains offset losses); it is not a peak-to-trough drawdown. It gates THIS bot's own signing; it cannot stop a client that signs elsewhere.
    """

    def __init__(self, max_loss_usd: Any = None, max_drawdown_pct: Any = None, start_equity_usd: Any = None, window: str = "since_start",
                 store: Any = None, on_trip: Optional[Callable] = None, revoke: Optional[Callable] = None, now: Optional[Callable[[], int]] = None,
                 key: Optional[str] = None, cap_request_to_remaining: bool = False, authorize_reset: Optional[Callable] = None) -> None:
        self._max_loss = to_micro(max_loss_usd) if max_loss_usd is not None else None
        self._pct = _js_to_number(max_drawdown_pct) if max_drawdown_pct is not None else None
        self._start = to_micro(start_equity_usd) if start_equity_usd is not None else None
        if self._max_loss is None and self._pct is None:
            _bad("bad_config", "Set max_loss_usd or max_drawdown_pct.")
        if self._pct is not None and (not (0 < self._pct <= 100) or self._start is None):
            _bad("bad_config", "max_drawdown_pct needs a value in (0, 100] and start_equity_usd.")
        if window not in ("since_start", "utc_day", "rolling_24h"):
            _bad("bad_config", "window must be since_start, utc_day or rolling_24h.")
        self.window = window
        self._now = now or (lambda: int(time.time() * 1000))
        self._key = key or f"timotheia:trading-guard:v1:{'-' if max_loss_usd is None else _js_str(max_loss_usd)}:{'-' if max_drawdown_pct is None else _js_str(max_drawdown_pct)}:{window}"
        self._store = store if store is not None else _MemoryStore()
        self._on_trip, self._revoke = on_trip, revoke
        self._cap_request, self._authorize_reset = bool(cap_request_to_remaining), authorize_reset
        self._ledger: List[Dict[str, Any]] = []
        self._tripped, self._loaded, self._reason, self._base = False, False, None, 0

    @property
    def tripped(self) -> bool:
        return self._tripped

    @property
    def reason(self) -> Optional[str]:
        return self._reason

    def _load(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        try:
            raw = self._store.get(self._key)
            if raw:
                j = json.loads(raw)
                self._ledger = [{**e, "micro": int(e["micro"])} for e in (j.get("ledger") or [])]
                self._tripped = bool(j.get("tripped"))
                self._reason = j.get("reason") or None
                b = j.get("base")
                self._base = b if isinstance(b, int) and not isinstance(b, bool) and 0 <= b <= len(self._ledger) else 0  # (the JS SDK does not restore base; see the report)
        except Exception:
            self._tripped, self._reason = True, "store_unreadable"

    def _save(self) -> None:
        self._store.set(self._key, json.dumps({"tripped": self._tripped, "reason": self._reason, "base": self._base, "ledger": [{**e, "micro": str(e["micro"])} for e in self._ledger]}))

    def _in_window(self, e: Dict[str, Any]) -> bool:
        t = self._now()
        if self.window == "rolling_24h":
            return t - e["at"] < 86_400_000
        if self.window == "utc_day":
            return e["at"] // 86_400_000 == t // 86_400_000
        return True

    def _realised_loss(self) -> int:
        return sum(e["micro"] for e in self._ledger[self._base:] if self._in_window(e))  # loss positive, gain negative

    def _check(self) -> Optional[str]:
        loss = self._realised_loss()
        if self._max_loss is not None and loss >= self._max_loss:
            return f"realised loss {from_micro(loss)} USD reached the limit {from_micro(self._max_loss)} USD"
        if self._pct is not None and loss > 0 and loss * 10000 >= self._start * _js_round(self._pct * 100):
            return f"realised loss {from_micro(loss)} USD reached {_js_number(self._pct)}% of {from_micro(self._start)} USD"
        return None

    def _trip(self, why: str) -> None:
        if self._tripped:
            return
        self._tripped, self._reason = True, why
        revoke_error = None
        if self._revoke:
            try:
                self._revoke()
            except Exception as e:
                revoke_error = str(e)[:200]
        try:
            self._save()
        except Exception:
            pass  # the in-memory stop still holds; the caller still gets drawdown_stop
        if revoke_error:
            self._reason = why + f" (the mandate revoke failed: {revoke_error})"
        if self._on_trip:
            try:
                self._on_trip({"reason": why, "realisedLossUsd": from_micro(self._realised_loss()), "ledger": [{"at": e["at"], "kind": e["kind"], "ref": e.get("ref"), "usd": from_micro(e["micro"])} for e in self._ledger]})
            except Exception:
                pass

    def preflight(self, req: Optional[Dict[str, Any]] = None) -> None:
        """Raises TradingError("drawdown_stop") (needs_human True) once the stop has tripped. With cap_request_to_remaining, preflight({"usd": x}) raises exposure_above_limit for a request above the loss budget left. Nothing is signed or sent by this call."""
        self._load()
        req = req if req is not None else {}
        if self._cap_request and isinstance(req, dict) and "usd" in req and self._max_loss is not None and not self._tripped:
            left = self._max_loss - self._realised_loss()
            if to_micro(req["usd"]) > left:
                raise TradingError("exposure_above_limit", f"This request ({_js_str(req['usd'])} USD) is larger than the loss budget left ({from_micro(left if left > 0 else 0)} USD). Nothing was signed or sent.", needs_human=True)
        if not self._tripped:
            w = self._check()
            if w:
                self._trip(w)
        if self._tripped:
            raise TradingError("drawdown_stop", f"Trading is paused: {self._reason}. Nothing was signed or sent. An operator has to review and call reset().",
                               fix={"next": "Ask the operator to review the ledger and call guard.reset(ack=True)."}, request=req)

    def record(self, kind: str, usd: Any, ref: Optional[str] = None) -> None:
        """Record one realised outcome. kind in LOSS_KINDS or GAIN_KINDS; refunds and expiries are not recorded."""
        self._load()
        is_loss, is_gain = kind in LOSS_KINDS, kind in GAIN_KINDS
        if not is_loss and not is_gain:
            _bad("bad_kind", f"kind must be one of {', '.join(LOSS_KINDS + GAIN_KINDS)}.")
        m = to_micro(usd)
        self._ledger.append({"at": self._now(), "kind": kind, "micro": m if is_loss else -m, "ref": ref})
        w = self._check()
        if w:
            self._trip(w)  # the stop comes before the write: a failing store cannot skip it
        self._save()

    def reset(self, ack: bool = False, authorization: Any = None) -> None:
        """Operator review: clears the stop. The ledger is kept (a reset entry is added) and counting restarts after it. Needs ack=True, and authorize_reset(authorization) must return True when it is set."""
        if ack is not True:
            _bad("ack_required", "reset needs ack=True from the operator.")
        if self._authorize_reset and not self._authorize_reset(authorization):
            raise TradingError("reset_not_authorized", "authorize_reset refused this reset.", needs_human=True)
        self._load()
        self._tripped, self._reason = False, None
        self._base = len(self._ledger)
        self._ledger.append({"at": self._now(), "kind": "reset", "micro": 0, "ref": None})
        self._base = len(self._ledger)
        self._save()

    def status(self) -> Dict[str, Any]:
        self._load()
        return {"tripped": self._tripped, "reason": self._reason, "window": self.window, "realisedLossUsd": from_micro(self._realised_loss()), "entries": len(self._ledger)}


# ---- Trading journal: offline check of consecutive entries ----
def verify_journal(entries: List[Dict[str, Any]], start_prev: Optional[str] = None) -> Dict[str, Any]:
    """Offline check of consecutive journal entries (do not trust the server's own verdict): hashes recompute, links match, no seq gap, time never goes back.
    start_prev = the entryHash before the first entry ("0"*64 from seq 1)."""
    prev, seq, t = start_prev, None, 0
    for e in entries:
        if not isinstance(e, dict):
            return {"ok": False, "brokenAt": None, "reason": "entry is not an object"}
        if seq is not None and e.get("seq") != seq + 1:
            return {"ok": False, "brokenAt": e.get("seq"), "reason": "gap in seq"}
        if prev is not None and e.get("prevEntryHash") != prev:
            return {"ok": False, "brokenAt": e.get("seq"), "reason": "link does not match the previous entry"}
        body = {k: e[k] for k in ("seq", "kind", "hash", "witnessedAt") if k in e}
        for k in ("clientTs", "chain", "venue", "agreementId"):
            body[k] = e.get(k)  # ?? null
        pe = e.get("prevEntryHash")
        calc = sha256_hex(("undefined" if "prevEntryHash" not in e else "null" if pe is None else _js_str(pe)) + canonical_json(body))
        if calc != e.get("entryHash"):
            return {"ok": False, "brokenAt": e.get("seq"), "reason": "entry hash does not match its content"}
        w = e.get("witnessedAt")
        if _is_num(w) and _is_num(t) and w < t:
            return {"ok": False, "brokenAt": e.get("seq"), "reason": "time went backwards"}
        prev, seq, t = e.get("entryHash"), e.get("seq"), w
    return {"ok": True}


# ---- Pure server operations (lib/trading2.ts): statement chain, high-water-mark fee, evaluator, role starter ----
def statement_hash(st: Any) -> str:
    return sha256_hex(canonical_json(st))


def flow_ratio(st: Dict[str, Any]) -> Dict[str, Any]:
    """How much of the return rests on deposits and withdrawals: sum of |flows| as basis points of navStart. Above 5000 the modified Dietz figure is easy to distort (round-trip flows), so it is flagged."""
    a = dec(_g(st, "navStart"), "navStart")
    flows = _g(st, "flows")
    flows = [] if flows is None else flows
    if not isinstance(flows, (list, tuple)):
        _bad("bad_flows", "flows must be a list of at most 1000.")
    total = 0
    for f in flows:
        total += abs(dec(_g(f, "amount"), "flow amount", signed=True))
    r = 10_000_000 if a == 0 else (total * 10000) // a
    return {"flowRatioBps": min(r, 10_000_000), "reliable": r <= 5000}


def verify_statement_chain(statements: List[Dict[str, Any]]) -> Dict[str, Any]:
    """A chain of periodic statements: each names the hash of the one before (prevStatementHash), periods follow without overlap, navStart equals the previous navEnd."""
    if not isinstance(statements, (list, tuple)) or len(statements) < 1 or len(statements) > 120:
        _bad("bad_statements", "statements: a list of 1 to 120.")
    out: List[Dict[str, Any]] = []
    prev_hash: Optional[str] = None
    prev_nav: Optional[int] = None
    problems: List[str] = []
    t_end: float = -math.inf
    for i, st in enumerate(statements):
        r, h = recompute_return(st), statement_hash(st)
        nav0, nav1 = dec(st["navStart"], "navStart"), dec(st["navEnd"], "navEnd")
        if i > 0 and st.get("prevStatementHash") != prev_hash:
            problems.append(f"statement {i + 1}: prevStatementHash does not match the hash of statement {i}")
        if i == 0 and "prevStatementHash" in st:
            problems.append("statement 1: it names a previous statement that is not in the list")
        t0 = _ms(st["periodStart"], "periodStart")
        if i > 0 and t0 < t_end:
            problems.append(f"statement {i + 1}: its period starts before the previous one ends")
        if i > 0 and t0 > t_end:
            problems.append(f"statement {i + 1}: there is a gap between the previous period and this one (a period is missing)")
        t_end = _ms(st["periodEnd"], "periodEnd")
        if prev_nav is not None and nav0 != prev_nav:
            problems.append(f"statement {i + 1}: navStart {str6(nav0)} is not the previous navEnd {str6(prev_nav)}")
        prev_hash, prev_nav = h, nav1
        out.append({"n": i + 1, "statementHash": h, "returnBps": r["returnBps"], **flow_ratio(st)})
    return {"chainOk": len(problems) == 0, "problems": problems, "statements": out, "headHash": prev_hash, "level": "L0: links and arithmetic of the statements given; whether a NAV is true is a separate check"}


def hwm_fee(p: Dict[str, Any]) -> Dict[str, Any]:
    """High-water-mark performance fee over a statement chain: the fee is charged only on gains above the highest cumulative level reached before. feeRateBps of the excess, on that period's navStart.
    p = { feeRateBps, statements, maxFeeUsd? } (maxFeeUsd caps the total)."""
    rate = _g(p, "feeRateBps")
    if not _is_int(rate) or rate < 1 or rate > 10000:
        _bad("bad_number", "feeRateBps must be a whole number from 1 to 10000.")
    rate = int(rate)
    statements = _g(p, "statements")
    chain = verify_statement_chain(statements)
    ONE = 1_000_000_000
    idx = hwm = ONE
    total = 0
    periods: List[Dict[str, Any]] = []
    for i, st in enumerate(statements):
        r, prev = chain["statements"][i]["returnBps"], idx
        if prev <= 0:
            _bad("bad_statements", "hwm-fee needs a chain whose level stays above 0: a total loss ends the high-water-mark series.")
        idx = _tdiv(idx * (10000 + r), 10000)
        frm = hwm if hwm > prev else prev
        excess = idx - frm if idx > frm else 0
        fee = _tdiv(dec(st["navStart"], "navStart") * excess * rate, prev * 10000)
        if idx > hwm:
            hwm = idx
        total += fee
        periods.append({"n": i + 1, "returnBps": r, "feeUsd": str6(fee), "highWaterMark": "%.6f" % (float(hwm) / 1e9)})
    if "maxFeeUsd" in p:
        cap = dec(p["maxFeeUsd"], "maxFeeUsd")
        if total > cap:
            total = cap
    return {"periods": periods, "totalFeeUsd": str6(total), "chainOk": chain["chainOk"], "problems": chain["problems"], "note": "Fee only above the previous high-water mark; a loss period must be recovered first."}


def evaluate(b: Dict[str, Any]) -> Dict[str, Any]:
    """The evaluator rule pack: one deterministic verdict from the checks an arbiter would run. attest is true for a tier only if EVERY check passed and the return reaches the tier.
    Nothing is skipped silently: a check you leave out is listed in checksSkipped, and a malformed field is refused."""
    KEYS = ["statement", "statements", "ladder", "commitment", "fills", "basis", "minNavStartUsd", "skip"]
    if not isinstance(b, dict):
        b = {}  # JS: any non-object ends in bad_input (unknown field or ladder missing)
    for k in b:
        if k not in KEYS:
            _bad("bad_input", f'Unknown field "{k}". Allowed: {", ".join(KEYS)}.')
    checks: List[Dict[str, Any]] = []

    def add(name: str, ok: bool, detail: str) -> None:
        checks.append({"name": name, "ok": ok, "detail": detail})
    ladder = b.get("ladder")
    if not _truthy(ladder):
        _bad("bad_input", "ladder { maxFeeUsd, thresholdsBps } is required.")
    skip = [] if "skip" not in b else b["skip"]
    if not isinstance(skip, list) or any(x not in ("commitment", "fills") for x in skip):
        _bad("bad_input", 'skip may list "commitment" and/or "fills".')
    lst = b.get("statements")
    if lst is None:
        lst = [b["statement"]] if _truthy(b.get("statement")) else []
    if not isinstance(lst, list) or not lst:
        _bad("bad_input", "statement or statements is required.")
    if "commitment" in b and not isinstance(b["commitment"], dict):
        _bad("bad_input", "commitment must be { root, reveals, minReveals? }.")
    if "fills" in b and not isinstance(b["fills"], list):
        _bad("bad_input", "fills must be a list of { fill, limit }.")
    basis = "cumulative" if "basis" not in b else b["basis"]
    if basis != "cumulative" and basis != "last":
        _bad("bad_input", 'basis must be "cumulative" (default) or "last".')
    nav_min = b.get("minNavStartUsd")
    min_nav = dec("1" if nav_min is None else nav_min, "minNavStartUsd")
    chain = verify_statement_chain(lst)
    add("statement_chain", chain["chainOk"], "links, periods and levels are consistent" if chain["chainOk"] else "; ".join(chain["problems"]))
    unreliable = [(i, fr) for i, fr in ((i, flow_ratio(st)) for i, st in enumerate(lst)) if not fr["reliable"]]
    add("flows_reliable", len(unreliable) == 0, f"statement {unreliable[0][0] + 1}: flows are {unreliable[0][1]['flowRatioBps']} bps of navStart (limit 5000)" if unreliable else "flows are small relative to capital in every statement")
    add("minimum_capital", dec(lst[0]["navStart"], "navStart") >= min_nav, f"first navStart {_js_str(lst[0]['navStart'])} (minimum {str6(min_nav)})")
    if basis == "last":
        ret = chain["statements"][len(lst) - 1]["returnBps"]
    else:
        idx = 1_000_000_000
        for x in chain["statements"]:
            idx = _tdiv(idx * (10000 + x["returnBps"]), 10000)
        ret = _tdiv((idx - 1_000_000_000) * 10000, 1_000_000_000)
    safe = abs(ret) <= _MAX_SAFE
    if not safe or abs(ret) > 1_000_000:
        add("return_in_range", False, "the recomputed return is outside +-10000%: check the statements")
    else:
        add("return_in_range", True, f"{ret} bps ({basis})")
    skipped: List[str] = []
    if "commitment" not in b or "commitment" in skip:
        skipped.append("commitment")
    else:
        c = b["commitment"]
        rev = c.get("reveals") if isinstance(c.get("reveals"), list) else []
        if len(rev) > 4096:
            _bad("bad_input", "At most 4096 reveals.")
        mr = c.get("minReveals")
        mn = int(mr) if _is_int(mr) and mr >= 1 else 1
        seen = set()
        wrong = 0
        root = c.get("root")
        root_s = _js_str(root) if _truthy(root) else ""
        for x in rev:
            if not isinstance(x, dict) or "signal" not in x:
                _bad("bad_json", "Only strings, numbers, booleans, null, arrays and plain objects can be committed.")  # undefined signal, as in JS
            lf = leaf_hash(x["signal"])
            pr = x.get("proof")
            if verify_merkle_proof(root_s, lf, [] if pr is None else pr):
                seen.add(lf)
            else:
                wrong += 1
        add("reveals_match_root", len(rev) > 0 and wrong == 0, f"{len(seen)} distinct revealed signals belong to the committed root, {wrong} do not")
        add("enough_reveals", len(seen) >= mn, f"{len(seen)} distinct verified, {mn} required (the same signal counts once)")
    if "fills" not in b or "fills" in skip:
        skipped.append("fills")
    else:
        fills = b["fills"]
        ok_n, why = 0, []
        for i, f in enumerate(fills):
            try:
                r = check_fill(_g(f, "fill"), _g(f, "limit"))
                if r["ok"]:
                    ok_n += 1
                else:
                    why.append(f"fill {i + 1}: {', '.join(r['reasons'])}")
            except Exception as e:
                why.append(f"fill {i + 1}: {getattr(e, 'message', None) or str(e) or 'invalid'}")
        add("fills_within_limits", len(fills) > 0 and ok_n == len(fills), "; ".join(why) if why else f"{ok_n} of {len(fills)} fills inside their limit")
    all_ok = all(c["ok"] for c in checks)
    lad = fee_ladder(ladder, ret if safe else None)
    return {"eligible": all_ok, "returnBps": ret, "basis": basis, "checks": checks, "checksSkipped": skipped,
            "tiers": [{"tier": t["tier"], "thresholdBps": t["thresholdBps"], "amountUsd": t["amountUsd"], "attest": all_ok and t.get("reached") is True} for t in lad["tiers"]],
            "note": "Attest only the tiers marked attest:true; leave the rest unattested and they refund after expiry. checksSkipped lists what was not checked. Deterministic: the same input gives the same verdict. It does not prove an input (NAV, fill) is true."}


# ---- Agent Duel and contest (same rules as lib/trading2.ts). dealId of a duel side = the deal where THAT side is the payer (its stake); the arbiter confirms the LOSER's deal. ----
def _side_run(sd: Dict[str, Any], T: Dict[str, Any], w0: int, w1: int) -> Dict[str, Any]:
    checks: List[Dict[str, Any]] = []
    return_bps: Optional[int] = None
    head_hash: Optional[str] = None
    sts = sd.get("statements") if isinstance(sd, dict) else None
    if not isinstance(sts, list) or not sts:
        checks.append({"name": "statements_present", "ok": False, "detail": "no statements given"})
        return {"checks": checks, "returnBps": None, "headHash": None, "valid": False}
    try:
        ev = evaluate({"statements": sts, "ladder": {"maxFeeUsd": "1", "thresholdsBps": [1, 2]}, **({"basis": T["basis"]} if "basis" in T else {}), **({"minNavStartUsd": T["minNavStartUsd"]} if "minNavStartUsd" in T else {}), "skip": ["commitment", "fills"]})
        checks.extend(ev["checks"])
        return_bps = ev["returnBps"]
        head_hash = verify_statement_chain(sts).get("headHash")
        s0, e1 = _ms(sts[0]["periodStart"], "periodStart"), _ms(sts[-1]["periodEnd"], "periodEnd")
        okw = s0 == w0 and e1 == w1
        checks.append({"name": "window_covered", "ok": okw, "detail": "the statements cover the window exactly" if okw else "the statements must start at windowStart and end at windowEnd"})
    except TradingError as e:
        checks.append({"name": "statements_valid", "ok": False, "detail": e.message})
    return {"checks": checks, "returnBps": return_bps, "headHash": head_hash, "valid": len(checks) > 0 and all(c["ok"] for c in checks)}


_LEVEL = "L0: recomputed from the statements given; whether a statement is true is a separate check"


def duel(b: Dict[str, Any]) -> Dict[str, Any]:
    """Agent Duel verdict: which of the two stake deals the arbiter confirms (the loser's stake pays the winner). Nothing here proves a statement is true."""
    if not isinstance(b, dict):
        b = {}
    for k in b:
        if k not in ("terms", "a", "b"):
            _bad("bad_input", f'Unknown field "{k}". Allowed: terms, a, b.')
    T = b.get("terms")
    if not isinstance(T, dict):
        _bad("bad_input", "terms { windowStart, windowEnd, tieBps?, basis?, minNavStartUsd?, forfeit? } is required.")
    for k in T:
        if k not in ("windowStart", "windowEnd", "tieBps", "basis", "minNavStartUsd", "forfeit"):
            _bad("bad_input", f'Unknown terms field "{k}".')
    w0, w1 = _terms_time(T.get("windowStart")), _terms_time(T.get("windowEnd"))
    if w1 <= w0:
        _bad("bad_input", "terms.windowStart and windowEnd must be times (integer ms or ISO with Z/offset) with the end after the start.")
    tie_bps = 10 if "tieBps" not in T else T["tieBps"]
    if not _is_int(tie_bps) or tie_bps < 0 or tie_bps > 10000:
        _bad("bad_input", "terms.tieBps must be an integer 0 to 10000 (default 10).")
    forfeit = True if "forfeit" not in T else T["forfeit"]
    if not isinstance(forfeit, bool):
        _bad("bad_input", "terms.forfeit must be true or false (default true).")

    def side(x: Any, n: str) -> Dict[str, Any]:
        if not isinstance(x, dict):
            _bad("bad_input", f"{n} {{ dealId, funded, statements }} is required.")
        for k in x:
            if k not in ("wallet", "dealId", "funded", "statements"):
                _bad("bad_input", f'Unknown field "{k}" in {n}.')
        d = x.get("dealId")
        if not isinstance(d, str) or not d or len(d) > 80:
            _bad("bad_input", f"{n}.dealId (the deal where this side is the payer) is required.")
        if not isinstance(x.get("funded"), bool):
            _bad("bad_input", f"{n}.funded must be true or false (read it from GET /api/v1/settle/{{dealId}}).")
        return x
    A, B = side(b.get("a"), "a"), side(b.get("b"), "b")
    ra, rb = _side_run(A, T, w0, w1), _side_run(B, T, w0, w1)
    warnings: List[str] = []
    verdict, target, reason = "void", None, ""
    if not A["funded"] or not B["funded"]:
        who = "neither side" if (not A["funded"] and not B["funded"]) else ("side a" if not A["funded"] else "side b")
        reason = f"void: {who} has not funded its deal; confirm nothing, the funded stake refunds after expiry"
    elif ra["headHash"] and ra["headHash"] == rb["headHash"]:
        reason = "void: both sides gave the identical statement chain"
        warnings.append("sameStrategy: identical chains")
    elif not ra["valid"] and not rb["valid"]:
        reason = "void: neither side passes the checks"
    elif not ra["valid"] or not rb["valid"]:
        if not forfeit:
            reason = "void: one side fails the checks and terms.forfeit is false"
        else:
            loser = A if not ra["valid"] else B
            verdict = "forfeitA" if not ra["valid"] else "forfeitB"
            target = loser
            reason = f"{verdict}: the other side passes all checks, so the loser's stake (deal {loser['dealId']}) pays it"
    else:
        m = abs(ra["returnBps"] - rb["returnBps"])
        if m <= tie_bps:
            verdict = "tie"
            reason = f"tie: the margin {m} bps is within {tie_bps} bps, confirm nothing, both stakes refund after expiry"
        else:
            a_wins = ra["returnBps"] > rb["returnBps"]
            verdict = "winnerA" if a_wins else "winnerB"
            target = B if a_wins else A
            reason = f"{verdict}: the loser's stake (deal {target['dealId']}) pays the winner"
    margin = abs(ra["returnBps"] - rb["returnBps"]) if ra["returnBps"] is not None and rb["returnBps"] is not None else None
    card = {"duel": 1, "window": {"start": w0, "end": w1}, "tieBps": tie_bps, "headHashA": ra["headHash"], "headHashB": rb["headHash"], "dealA": A["dealId"], "dealB": B["dealId"], "verdict": verdict, "returnBpsA": ra["returnBps"], "returnBpsB": rb["returnBps"]}
    return {
        "verdict": verdict, "returnBpsA": ra["returnBps"], "returnBpsB": rb["returnBps"], "marginBps": margin, "checksA": ra["checks"], "checksB": rb["checks"], "warnings": warnings,
        "attestTarget": {"dealId": target["dealId"], "by": "arbiter", "reason": reason} if target else None, "reason": reason,
        "card": {**card, "cardHash": sha256_hex(canonical_json(card)), "level": _LEVEL},
        "note": "The arbiter attests only attestTarget, and only after both sides had time to fund. Anyone can rerun this with the same two chains and compare cardHash.",
    }


def _terms_time(v: Any) -> int:
    try:
        return _ms(v, "time")
    except TradingError:
        _bad("bad_input", "terms.windowStart and windowEnd must be times (integer ms or ISO with Z/offset) with the end after the start.")
        return 0


def contest(b: Dict[str, Any]) -> Dict[str, Any]:
    """Contest verdict for 2 to 50 entries over one window: ranking and the placements to confirm. What a placement pays is up to the builder."""
    if not isinstance(b, dict):
        b = {}
    for k in b:
        if k not in ("terms", "entries"):
            _bad("bad_input", f'Unknown field "{k}". Allowed: terms, entries.')
    T = b.get("terms")
    if not isinstance(T, dict):
        _bad("bad_input", "terms { windowStart, windowEnd, winners?, tieBps?, basis?, minNavStartUsd?, requireFunded? } is required.")
    for k in T:
        if k not in ("windowStart", "windowEnd", "winners", "tieBps", "basis", "minNavStartUsd", "requireFunded"):
            _bad("bad_input", f'Unknown terms field "{k}".')
    w0, w1 = _terms_time(T.get("windowStart")), _terms_time(T.get("windowEnd"))
    if w1 <= w0:
        _bad("bad_input", "terms.windowStart and windowEnd must be times (integer ms or ISO with Z/offset) with the end after the start.")
    winners = 1 if "winners" not in T else T["winners"]
    if not _is_int(winners) or winners < 1 or winners > 20:
        _bad("bad_input", "terms.winners must be an integer 1 to 20 (default 1).")
    tie_bps = 0 if "tieBps" not in T else T["tieBps"]
    if not _is_int(tie_bps) or tie_bps < 0 or tie_bps > 10000:
        _bad("bad_input", "terms.tieBps must be an integer 0 to 10000 (default 0: only equal returns tie).")
    req_f = True if "requireFunded" not in T else T["requireFunded"]
    if not isinstance(req_f, bool):
        _bad("bad_input", "terms.requireFunded must be true or false (default true).")
    lst = b.get("entries")
    if not isinstance(lst, list) or len(lst) < 2 or len(lst) > 50:
        _bad("bad_input", "entries: a list of 2 to 50 entries { id, funded?, dealId?, wallet?, statements }.")
    ids = set()
    rows: List[Dict[str, Any]] = []
    for i, e in enumerate(lst):
        if not isinstance(e, dict):
            _bad("bad_input", f"entries[{i}] must be an object.")
        for k in e:
            if k not in ("id", "funded", "dealId", "wallet", "statements"):
                _bad("bad_input", f'Unknown field "{k}" in entries[{i}].')
        eid = e.get("id")
        if not isinstance(eid, str) or not eid or len(eid) > 80 or eid in ids:
            _bad("bad_input", f"entries[{i}].id must be a unique non empty string.")
        ids.add(eid)
        if "funded" in e and not isinstance(e["funded"], bool):
            _bad("bad_input", f"entries[{i}].funded must be true or false.")
        if req_f and e.get("funded") is not True:
            rows.append({"id": eid, "dealId": e.get("dealId"), "wallet": e.get("wallet"), "returnBps": None, "headHash": None, "valid": False, "why": "not funded"})
            continue
        r = _side_run(e, T, w0, w1)
        why = "" if r["valid"] else next((c["detail"] for c in r["checks"] if not c["ok"]), "failed checks")
        rows.append({"id": eid, "dealId": e.get("dealId"), "wallet": e.get("wallet"), "returnBps": r["returnBps"], "headHash": r["headHash"], "valid": r["valid"], "why": why})
    seen: Dict[str, str] = {}
    dup: List[str] = []
    for r in rows:
        if r["valid"] and r["headHash"]:
            if r["headHash"] in seen:
                r["valid"] = False
                r["why"] = f"identical statement chain to entry {seen[r['headHash']]}"
                dup.append(r["id"])
            else:
                seen[r["headHash"]] = r["id"]
    ranked = sorted([r for r in rows if r["valid"]], key=lambda r: -r["returnBps"])
    place = 0
    placements: List[Dict[str, Any]] = []
    for i, r in enumerate(ranked):
        if i == 0 or ranked[i - 1]["returnBps"] - r["returnBps"] > tie_bps:
            place = i + 1
        placements.append({"place": place, "id": r["id"], "dealId": r["dealId"], "wallet": r["wallet"], "returnBps": r["returnBps"]})
    confirm = [p for p in placements if p["place"] <= winners]
    card = {"contest": 1, "window": {"start": w0, "end": w1}, "winners": winners, "tieBps": tie_bps, "entries": [{"id": r["id"], "head": r["headHash"], "valid": r["valid"]} for r in rows], "placements": [[p["place"], p["id"], p["returnBps"]] for p in placements]}
    return {
        "placements": placements, "confirm": confirm, "excluded": [{"id": r["id"], "why": r["why"]} for r in rows if not r["valid"]], "warnings": ["sameStrategy: " + ", ".join(dup)] if dup else [],
        "note": "Ties at the cut line put more than the requested number of entries in confirm: decide in your terms how to split." if len(confirm) > winners else "Confirm only the entries listed in confirm. What a placement pays is your terms: a split payment, a pool, a bounty.",
        "card": {**card, "cardHash": sha256_hex(canonical_json(card)), "level": _LEVEL},
    }


_ROLES: Dict[str, Dict[str, Any]] = {
    "signal_provider": {"recipe": "signal-seller-bond", "also": ["signal-reveal-bond", "challenge-a-caller", "delivery-sla", "copy-slippage-warranty"], "blurb": "You sell signals and post a bond that pays out if you under-deliver.", "profile": {"perDealMaxUsd": "100", "perDayMaxUsd": "300", "maxDealsPerDay": 10}, "loss": "20"},
    "signal_buyer": {"recipe": "signal-subscription", "also": ["pay-per-correct-call", "alpha-decay-ladder", "delivery-sla"], "blurb": "You pay a signal provider per period, released on delivery.", "profile": {"perDealMaxUsd": "50", "perDayMaxUsd": "150", "maxDealsPerDay": 10}, "loss": "50"},
    "strategy_manager": {"recipe": "performance-fee-ladder", "also": ["agent-duel", "mandate-bound-fund"], "blurb": "You run capital and earn a fee in tiers that release only when the recomputed return reaches them.", "profile": {"perDealMaxUsd": "500", "perDayMaxUsd": "1500", "maxDealsPerDay": 20}, "loss": "100"},
    "allocator": {"recipe": "strategy-fee-on-result", "also": ["mandate-bound-fund", "agent-duel"], "blurb": "You allocate to a strategy agent and pay the fee on the result.", "profile": {"perDealMaxUsd": "500", "perDayMaxUsd": "1500", "maxDealsPerDay": 10}, "loss": "100"},
    "market_maker": {"recipe": "market-maker-retainer", "also": ["sealed-quote-auction", "otc-whale-deal"], "blurb": "You quote liquidity for a retainer that is released per period.", "profile": {"perDealMaxUsd": "500", "perDayMaxUsd": "2000", "maxDealsPerDay": 50}, "loss": "200"},
    "copy_trader": {"recipe": "copy-trade-fee-split", "also": ["copy-slippage-warranty", "agent-duel"], "blurb": "You follow a lead trader and the fee splits automatically.", "profile": {"perDealMaxUsd": "100", "perDayMaxUsd": "300", "maxDealsPerDay": 20}, "loss": "50"},
}
ROLE_IDS = list(_ROLES.keys())
_KNOWN_CHAINS = ["base", "robinhood", "arc", "elysium", "solana", "hyperevm", "near"]


def _only(o: Any, keys: List[str], what: str) -> None:
    if isinstance(o, dict):
        for k in o:
            if k not in keys:
                _bad("bad_input", f'Unknown {what} field "{k}". Allowed: {", ".join(keys)}.')


def _obj(x: Any, what: str) -> Dict[str, Any]:
    if not isinstance(x, dict):
        _bad("bad_input", f"{what} is required.")
    return x


def slippage(b: Dict[str, Any]) -> Dict[str, Any]:
    """Copy slippage warranty (same maths as lib/trading3.ts): the fill compared with the committed reference price."""
    _only(b, ["terms", "signal", "fill"], "")
    b = b if isinstance(b, dict) else {}
    T = _obj(b.get("terms"), "terms { maxSlippageBps, payoutCapUsd?, maxDelayMs? }")
    _only(T, ["maxSlippageBps", "payoutCapUsd", "maxDelayMs"], "terms")
    mx = T.get("maxSlippageBps")
    if not _is_int(mx) or mx < 0 or mx > 10000:
        _bad("bad_input", "terms.maxSlippageBps must be an integer 0 to 10000.")
    cap = dec(T["payoutCapUsd"], "terms.payoutCapUsd") if "payoutCapUsd" in T else None
    max_delay = T["maxDelayMs"] if "maxDelayMs" in T else None
    if max_delay is not None and (not _is_int(max_delay) or max_delay < 0):
        _bad("bad_input", "terms.maxDelayMs must be an integer of 0 or more.")
    sg = _obj(b.get("signal"), "signal { side, refPx, ts? }")
    _only(sg, ["side", "refPx", "ts"], "signal")
    f = _obj(b.get("fill"), "fill { side, qty, px, ts? }")
    _only(f, ["side", "qty", "px", "ts"], "fill")
    if sg.get("side") not in ("buy", "sell") or f.get("side") != sg.get("side"):
        _bad("bad_side", "signal.side and fill.side must be the same: buy or sell.")
    ref, px, qty = dec(sg.get("refPx"), "signal.refPx"), dec(f.get("px"), "fill.px"), dec(f.get("qty"), "fill.qty")
    if ref == 0:
        _bad("bad_number", "signal.refPx must be above 0.")
    if qty == 0:
        _bad("bad_number", "fill.qty must be above 0.")
    worse = px - ref if sg["side"] == "buy" else ref - px
    slip = _tdiv(worse * 10000, ref) if worse > 0 else (-_tdiv((-worse) * 10000, ref) if worse < 0 else 0)
    if slip > 10 ** 12 or slip < -(10 ** 12):
        _bad("bad_input", "The slippage is out of range: check the prices.")
    shortfall = _tdiv(worse * qty, MICRO) if worse > 0 else 0
    reasons: List[str] = []
    if slip > mx:
        reasons.append(f"slippage {slip} bps is above the allowed {mx} bps")
    delay = None
    if max_delay is not None:
        if "ts" not in sg or "ts" not in f:
            _bad("bad_input", "terms.maxDelayMs needs signal.ts and fill.ts.")
        delay = _ms(f["ts"], "fill.ts") - _ms(sg["ts"], "signal.ts")
        if delay < 0:
            _bad("bad_input", "fill.ts is before signal.ts.")
        if delay > max_delay:
            reasons.append(f"fill came {delay} ms after the signal, above the allowed {max_delay} ms")
    breach = len(reasons) > 0
    payout = (cap if (cap is not None and shortfall > cap) else shortfall) if breach else 0
    card = {"slippage": 1, "side": sg["side"], "refPx": str6(ref), "fillPx": str6(px), "qty": str6(qty), "maxSlippageBps": mx, "slippageBps": slip, "delayMs": delay, "breach": breach}
    return {
        "verdict": "breach" if breach else "within", "slippageBps": slip, "shortfallUsd": str6(shortfall), "payoutUsd": str6(payout), "delayMs": delay, "reasons": reasons,
        "attestTarget": {"by": "arbiter", "reason": "breach: " + "; ".join(reasons)} if breach else None,
        "card": {**card, "cardHash": sha256_hex(canonical_json(card)), "level": "L0: recomputed from the reference and fill given; whether they are true is a separate check"},
        "note": "payoutUsd is the extra cost of the fill against the reference, capped by terms.payoutCapUsd, and only when a limit is breached. The arbiter confirms the bond only after a breach.  shortfall = price difference x qty.",
    }


def auction(b: Dict[str, Any]) -> Dict[str, Any]:
    """Sealed quote auction (same maths as lib/trading3.ts): best valid revealed quote wins; the rest forfeit with reasons."""
    import functools
    _only(b, ["terms", "quotes"], "")
    b = b if isinstance(b, dict) else {}
    T = _obj(b.get("terms"), "terms { side, commitDeadline, revealDeadline, minQty? }")
    _only(T, ["side", "commitDeadline", "revealDeadline", "minQty"], "terms")
    if T.get("side") not in ("buy", "sell"):
        _bad("bad_side", "terms.side is the requester's side: buy or sell.")
    c1, r1 = _ms(T.get("commitDeadline"), "terms.commitDeadline"), _ms(T.get("revealDeadline"), "terms.revealDeadline")
    if r1 <= c1:
        _bad("bad_input", "terms.revealDeadline must be after terms.commitDeadline.")
    min_qty = dec(T["minQty"], "terms.minQty") if "minQty" in T else 0
    qs = b.get("quotes")
    if not isinstance(qs, list) or len(qs) < 1 or len(qs) > 50:
        _bad("bad_input", "quotes: a list of 1 to 50 entries { id, commitHash, committedAt, reveal?, revealedAt? }.")
    seen = set()
    rows: List[Dict[str, Any]] = []
    for q in qs:
        _obj(q, "each quote")
        _only(q, ["id", "commitHash", "committedAt", "reveal", "revealedAt"], "quote")
        qid = "" if q.get("id") is None else _js_str(q.get("id"))
        if not qid or _u16len(qid) > 80 or qid in seen:
            _bad("bad_input", "Each quote needs a unique id of up to 80 characters.")
        seen.add(qid)
        ch = q.get("commitHash")
        if not isinstance(ch, str) or not re.fullmatch(r"[0-9a-f]{64}", ch):
            _bad("bad_input", f"Quote {qid}: commitHash must be 64 lowercase hex characters.")
        at = _ms(q.get("committedAt"), f"quote {qid} committedAt")
        why: List[str] = []
        if at > c1:
            why.append("committed after the commit deadline")
        px = qty = None
        if "reveal" not in q:
            why.append("not revealed")
        else:
            if leaf_hash(q["reveal"]) != ch:
                why.append("reveal does not match the commitment")
            else:
                rv = _obj(q["reveal"], f"quote {qid} reveal")
                px, qty = dec(rv.get("px"), f"quote {qid} reveal.px"), dec(rv.get("qty"), f"quote {qid} reveal.qty")
                if px == 0:
                    why.append("price is 0")
                if qty < min_qty or qty == 0:
                    why.append("quantity below terms.minQty")
            if "revealedAt" not in q:
                why.append("revealedAt missing")
            else:
                rt = _ms(q["revealedAt"], f"quote {qid} revealedAt")
                if rt <= c1:
                    why.append("revealed before the commit deadline")
                if rt > r1:
                    why.append("revealed after the reveal deadline")
        rows.append({"id": qid, "at": at, "px": px, "qty": qty, "why": why})
    buy = T["side"] == "buy"

    def cmp(a: Dict[str, Any], z: Dict[str, Any]) -> int:
        if a["px"] == z["px"]:
            if a["at"] != z["at"]:
                return a["at"] - z["at"]
            return -1 if a["id"] < z["id"] else 1
        if buy:
            return -1 if a["px"] < z["px"] else 1
        return -1 if a["px"] > z["px"] else 1

    valid = sorted([r for r in rows if not r["why"]], key=functools.cmp_to_key(cmp))
    winner = valid[0] if valid else None
    forfeits = [{"id": r["id"], "reasons": r["why"]} for r in rows if r["why"]]
    ranking = [{"place": i + 1, "id": r["id"], "px": str6(r["px"]), "qty": str6(r["qty"])} for i, r in enumerate(valid)]
    card = {"auction": 1, "side": T["side"], "commitDeadline": c1, "revealDeadline": r1, "winner": winner["id"] if winner else None, "ranking": ranking, "forfeits": forfeits}
    return {
        "verdict": "winner" if winner else "void",
        "winner": {"id": winner["id"], "px": str6(winner["px"]), "qty": str6(winner["qty"])} if winner else None,
        "ranking": ranking, "forfeits": forfeits,
        "reason": f"winner {winner['id']} at {str6(winner['px'])}: {'lowest' if buy else 'highest'} valid revealed price" if winner else "void: no valid revealed quote; nobody wins and nothing is swapped",
        "card": {**card, "cardHash": sha256_hex(canonical_json(card)), "level": "L0: hashes and prices recomputed from the quotes given; independence of the quoters is not checked"},
        "note": "The reveal hash is sha256 of the canonical JSON of the reveal object (the same leaf hash as the signal commitment). The requester then swaps with the winner (recipe sealed-quote-auction); forfeits name the quotes whose reveal bond the arbiter may confirm to the requester.",
    }


def _bps(v: Any, what: str) -> int:
    if not _is_int(v) or v < 0 or v > 10000:
        _bad("bad_input", f"{what} must be an integer 0 to 10000 (probability in basis points).")
    return int(v)


def _outc(v: Any, what: str) -> int:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v not in (0, 1):
        _bad("bad_input", f"{what} must be 0 or 1.")
    return int(v)


def _sq(p: int, o: int) -> int:
    d = p - o * 10000
    return d * d


def forecast_score(b: Dict[str, Any]) -> Dict[str, Any]:
    """Brier score of probability forecasts (same maths as lib/prediction.ts), x1e8, integers only."""
    b = b if isinstance(b, dict) else {}
    _only(b, ["forecasts", "terms"], "")
    fs = b.get("forecasts")
    if not isinstance(fs, list) or len(fs) < 1 or len(fs) > 500:
        _bad("bad_input", "forecasts: a list of 1 to 500 entries { id, pBps, outcome, baselineBps? }.")
    T = {} if b.get("terms") is None else _obj(b.get("terms"), "terms")
    _only(T, ["maxMeanBrierE8", "requireBaseline"], "terms")
    mx = T.get("maxMeanBrierE8")
    if mx is not None and (not _is_int(mx) or mx < 0 or mx > 100000000):
        _bad("bad_input", "terms.maxMeanBrierE8 must be an integer 0 to 100000000.")
    rb = T.get("requireBaseline")
    if rb is not None and not isinstance(rb, bool):
        _bad("bad_input", "terms.requireBaseline must be true or false.")
    seen = set()
    total = btotal = nb = 0
    items = []
    for f in fs:
        _obj(f, "each forecast")
        _only(f, ["id", "pBps", "outcome", "baselineBps"], "forecast")
        fid = _js_str(f.get("id"))
        if not fid or len(fid) > 80 or fid in seen:
            _bad("bad_input", "Each forecast needs a unique id of up to 80 characters.")
        seen.add(fid)
        p = _bps(f.get("pBps"), f"forecast {fid} pBps")
        o = _outc(f.get("outcome"), f"forecast {fid} outcome")
        sc = _sq(p, o)
        total += sc
        bs = None
        if "baselineBps" in f:
            bs = _sq(_bps(f["baselineBps"], f"forecast {fid} baselineBps"), o)
            btotal += bs
            nb += 1
        items.append({"id": fid, "pBps": p, "outcome": o, "brierE8": sc, "baselineBrierE8": bs})
    n = len(fs)
    mean = total // n
    if nb != 0 and nb != n:
        _bad("bad_input", "Give baselineBps on every forecast or on none.")
    if rb is True and nb == 0:
        _bad("bad_input", "terms.requireBaseline needs baselineBps on every forecast.")
    bmean = btotal // n if nb == n else None
    skill = _tdiv((bmean - mean) * 10000, bmean) if bmean is not None and bmean > 0 else None
    reasons = []
    if mx is not None and mean > mx:
        reasons.append(f"mean Brier {mean} is above the allowed {int(mx)}")
    card = {"forecastScore": 1, "n": n, "meanBrierE8": mean, "baselineMeanBrierE8": bmean, "skillBps": skill, "items": [[i["id"], i["pBps"], i["outcome"]] for i in items]}
    return {
        "count": n, "meanBrierE8": mean, "baselineMeanBrierE8": bmean, "skillBps": skill, "beatsBaseline": None if bmean is None else mean < bmean,
        "passes": len(reasons) == 0, "reasons": reasons, "items": items,
        "card": {**card, "cardHash": sha256_hex(canonical_json(card)), "level": "L0: recomputed from the forecasts and outcomes given; whether an outcome is true is a separate check"},
        "note": "Brier x 1e8: 0 is perfect, 25000000 is what always saying 50 percent scores, 100000000 is the worst. skillBps is the share of the baseline score that was removed (negative when worse). Few questions make any score noisy: show the count.",
    }


def forecast_contest(b: Dict[str, Any]) -> Dict[str, Any]:
    """Forecast contest (same maths as lib/prediction.ts): lowest mean Brier wins, ties share a place."""
    b = b if isinstance(b, dict) else {}
    _only(b, ["terms", "questions", "entries"], "")
    T = {} if b.get("terms") is None else _obj(b.get("terms"), "terms")
    _only(T, ["winners", "tieE8", "requireAll", "minQuestions"], "terms")
    winners = 1 if T.get("winners") is None else T["winners"]
    if not _is_int(winners) or winners < 1 or winners > 20:
        _bad("bad_input", "terms.winners must be an integer 1 to 20 (default 1).")
    tie = 0 if T.get("tieE8") is None else T["tieE8"]
    if not _is_int(tie) or tie < 0 or tie > 100000000:
        _bad("bad_input", "terms.tieE8 must be an integer 0 to 100000000 (default 0).")
    req_all = True if T.get("requireAll") is None else T["requireAll"]
    if not isinstance(req_all, bool):
        _bad("bad_input", "terms.requireAll must be true or false (default true).")
    qs = b.get("questions")
    if not isinstance(qs, list) or len(qs) < 1 or len(qs) > 200:
        _bad("bad_input", "questions: a list of 1 to 200 entries { id, outcome }.")
    min_q = 1 if T.get("minQuestions") is None else T["minQuestions"]
    if not _is_int(min_q) or min_q < 1 or min_q > len(qs):
        _bad("bad_input", "terms.minQuestions must be an integer from 1 to the number of questions.")
    qo: Dict[str, int] = {}
    for q in qs:
        _obj(q, "each question")
        _only(q, ["id", "outcome"], "question")
        qid = _js_str(q.get("id"))
        if not qid or len(qid) > 80 or qid in qo:
            _bad("bad_input", "Each question needs a unique id of up to 80 characters.")
        qo[qid] = _outc(q.get("outcome"), f"question {qid} outcome")
    es = b.get("entries")
    if not isinstance(es, list) or len(es) < 2 or len(es) > 50:
        _bad("bad_input", "entries: a list of 2 to 50 entries { id, dealId?, wallet?, forecasts }.")
    ids = set()
    rows = []
    for e in es:
        _obj(e, "each entry")
        _only(e, ["id", "dealId", "wallet", "forecasts"], "entry")
        eid = _js_str(e.get("id"))
        if not eid or len(eid) > 80 or eid in ids:
            _bad("bad_input", "Each entry needs a unique id of up to 80 characters.")
        ids.add(eid)
        fl = e.get("forecasts")
        if not isinstance(fl, list) or len(fl) > 200:
            _bad("bad_input", f"Entry {eid}: forecasts must be a list of {{ question, pBps }}.")
        got: Dict[str, int] = {}
        for f in fl:
            _obj(f, f"entry {eid} forecast")
            _only(f, ["question", "pBps"], "forecast")
            qn = _js_str(f.get("question"))
            if qn not in qo:
                _bad("bad_input", f'Entry {eid}: question "{qn}" is not in questions.')
            if qn in got:
                _bad("bad_input", f'Entry {eid}: question "{qn}" is forecast twice.')
            got[qn] = _bps(f.get("pBps"), f"entry {eid} pBps")
        total = sum(_sq(p, qo[q]) for q, p in got.items())
        answered = len(got)
        why = ""
        if req_all and answered < len(qo):
            why = f"answered {answered} of {len(qo)} questions"
        elif not req_all and answered < min_q:
            why = f"answered {answered}, needs at least {int(min_q)}"
        sig = canonical_json([[k, got[k]] for k in sorted(got)])
        rows.append({"id": eid, "dealId": e.get("dealId"), "wallet": e.get("wallet"), "answered": answered, "mean": total // answered if answered else None, "valid": why == "", "why": why, "sig": sig})
    seen_sig: Dict[str, str] = {}
    dup = []
    for r in rows:
        if r["valid"]:
            if r["sig"] in seen_sig:
                r["valid"] = False
                r["why"] = f"identical forecasts to entry {seen_sig[r['sig']]}"
                dup.append(r["id"])
            else:
                seen_sig[r["sig"]] = r["id"]
    ranked = sorted([r for r in rows if r["valid"]], key=lambda r: (r["mean"], r["id"]))
    place = 0
    group_mean = 0
    placements = []
    for i, r in enumerate(ranked):
        if i == 0 or r["mean"] - group_mean > tie:
            place = i + 1
            group_mean = r["mean"]
        placements.append({"place": place, "id": r["id"], "dealId": r["dealId"], "wallet": r["wallet"], "meanBrierE8": r["mean"], "answered": r["answered"]})
    confirm = [p for p in placements if p["place"] <= winners]
    card = {"forecastContest": 1, "questions": [[k, qo[k]] for k in sorted(qo)], "winners": int(winners), "tieE8": int(tie), "requireAll": req_all, "placements": [[p["place"], p["id"], p["meanBrierE8"], p["answered"]] for p in placements]}
    return {
        "placements": placements, "confirm": confirm, "excluded": [{"id": r["id"], "why": r["why"]} for r in rows if not r["valid"]],
        "warnings": ["sameStrategy: " + ", ".join(dup)] if dup else [],
        "note": "Ties at the cut line put more than the requested number of entries in confirm: decide in your terms how to split." if len(confirm) > winners else "Confirm only the entries listed in confirm. What a place pays is your terms: a split payment, a pool, a bounty. A small question set rewards luck: say how many questions count.",
        "card": {**card, "cardHash": sha256_hex(canonical_json(card)), "level": "L0: recomputed from the forecasts and outcomes given; whether an outcome is true is a separate check"},
    }


_MK_LEVEL = "L0: recomputed from the samples given; whether a sample is true is the attester's word"


def _mk_big(v: Any, what: str) -> int:
    if isinstance(v, bool):
        _bad("bad_input", f"{what} must be a non negative integer (a number or a digit string, up to 1e18).")
    if isinstance(v, (int, float)) and _is_int(v) and 0 <= v <= 9007199254740991:
        r = int(v)
    elif isinstance(v, str) and re.fullmatch(r"0|[1-9][0-9]{0,17}", v):
        r = int(v)
    else:
        _bad("bad_input", f"{what} must be a non negative integer (a number or a digit string, up to 1e18).")
    if r >= 10 ** 18:
        _bad("bad_input", f"{what} is too large.")
    return r


def _mk_bps(v: Any, what: str, mx: int = 10000) -> int:
    if not _is_int(v) or v < 0 or v > mx:
        _bad("bad_input", f"{what} must be an integer 0 to {mx}.")
    return int(v)


def _mk_list(v: Any, what: str, lo: int, hi: int) -> list:
    if not isinstance(v, list) or len(v) < lo or len(v) > hi:
        _bad("bad_input", f"{what}: a list of {lo} to {hi} entries.")
    return v


def _mk_done(name: str, body: Dict[str, Any], card: Dict[str, Any]) -> Dict[str, Any]:
    c = {**card, name: 1}
    return {**body, "card": {**c, "cardHash": sha256_hex(canonical_json(c)), "level": _MK_LEVEL}}


def _mk_b(b: Any) -> Dict[str, Any]:
    return b if isinstance(b, dict) else {}


def drawdown(b: Dict[str, Any]) -> Dict[str, Any]:
    """Max peak to trough drop of a gapless equity series in bps (same maths as lib/markets.ts)."""
    b = _mk_b(b)
    _only(b, ["series", "terms"], "")
    s = _mk_list(b.get("series"), "series", 2, 1000)
    T = {} if b.get("terms") is None else _obj(b.get("terms"), "terms")
    _only(T, ["maxDrawdownBps"], "terms")
    lim = None if "maxDrawdownBps" not in T else _mk_bps(T["maxDrawdownBps"], "terms.maxDrawdownBps")
    peak, peak_seq, max_dd, dd_peak, dd_trough, prev = -1, -1, 0, -1, -1, None
    eq = []
    for p in s:
        _obj(p, "each point")
        _only(p, ["seq", "equity"], "point")
        seq = p.get("seq")
        if not _is_int(seq) or seq < 0:
            _bad("bad_input", "Each point needs an integer seq of 0 or more.")
        seq = int(seq)
        if prev is not None and seq != prev + 1:
            _bad("bad_input", f"Gap in the series: seq {seq} follows {prev}. The series must be gapless.")
        prev = seq
        e = _mk_big(p.get("equity"), f"point {seq} equity")
        eq.append(str(e))
        if e > peak:
            peak, peak_seq = e, seq
        if peak > 0:
            dd = (peak - e) * 10000 // peak
            if dd > max_dd:
                max_dd, dd_peak, dd_trough = dd, peak_seq, seq
    return _mk_done("drawdown", {"count": len(s), "maxDrawdownBps": max_dd, "peakSeq": dd_peak if max_dd else None, "troughSeq": dd_trough if max_dd else None, "breach": None if lim is None else max_dd > lim, "note": "Max drop from a running peak, floor of basis points. Only as complete as the series: a gapless chain from the first epoch is required, and who supplies the equity numbers is a trust question."},
                    {"count": len(s), "firstSeq": int(s[0]["seq"]), "maxDrawdownBps": max_dd, "equity": eq})


def nav_share_price(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["equity", "shares", "entryPriceE8"], "")
    eq, sh = _mk_big(b.get("equity"), "equity"), _mk_big(b.get("shares"), "shares")
    if sh == 0:
        _bad("bad_input", "shares must be above 0.")
    price = eq * 100000000 // sh
    chg = None
    if "entryPriceE8" in b:
        e = _mk_big(b["entryPriceE8"], "entryPriceE8")
        if e == 0:
            _bad("bad_input", "entryPriceE8 must be above 0.")
        chg = _tdiv((price - e) * 10000, e)
        if chg > 10 ** 12 or chg < -(10 ** 12):
            _bad("bad_input", "entryPriceE8 is too small next to the price: the change is out of range.")
    return _mk_done("navSharePrice", {"priceE8": str(price), "changeBps": chg, "note": "Share price x 1e8 from the equity and share count given; the attester signs the equity (venue export), a depositor can recompute."}, {"equity": str(eq), "shares": str(sh), "priceE8": str(price)})


def leverage_cap(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["samples", "terms"], "")
    s = _mk_list(b.get("samples"), "samples", 1, 1000)
    T = _obj(b.get("terms"), "terms")
    _only(T, ["capX100", "minPassBps"], "terms")
    cap = _mk_bps(T.get("capX100"), "terms.capX100", 100000)
    min_p = 10000 if T.get("minPassBps") is None else _mk_bps(T["minPassBps"], "terms.minPassBps")
    passed, max_lev, items = 0, 0, []
    for i, x in enumerate(s):
        _obj(x, "each sample")
        _only(x, ["notional", "equity"], "sample")
        n, e = _mk_big(x.get("notional"), f"sample {i} notional"), _mk_big(x.get("equity"), f"sample {i} equity")
        if e == 0:
            ok, lev = n == 0, None
        else:
            lev = n * 100 // e
            ok = lev <= cap
            max_lev = max(max_lev, lev)
        passed += 1 if ok else 0
        items.append([i, None if lev is None else str(lev), ok])
    share = passed * 10000 // len(s)
    return _mk_done("leverageCap", {"samples": len(s), "passed": passed, "passShareBps": share, "maxLeverageX100": str(max_lev), "compliant": share >= min_p, "note": "Zero equity with an open notional counts as a breach. Samples come from the attester; pick sample times after the epoch with a seed fixed after it ends."}, {"capX100": cap, "minPassBps": min_p, "items": items})


def delta_band(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["samples", "terms"], "")
    s = _mk_list(b.get("samples"), "samples", 1, 1000)
    T = _obj(b.get("terms"), "terms")
    _only(T, ["bandBps", "minPassBps"], "terms")
    band = _mk_bps(T.get("bandBps"), "terms.bandBps")
    min_p = 10000 if T.get("minPassBps") is None else _mk_bps(T["minPassBps"], "terms.minPassBps")
    passed, items = 0, []
    for i, x in enumerate(s):
        _obj(x, "each sample")
        _only(x, ["spotNotional", "perpNotional"], "sample")
        sp = _mk_big(x.get("spotNotional"), f"sample {i} spotNotional")
        pv = x.get("perpNotional")
        perp = -_mk_big(pv[1:], f"sample {i} perpNotional") if isinstance(pv, str) and pv.startswith("-") else _mk_big(pv, f"sample {i} perpNotional")
        an = abs(sp + perp)
        if sp == 0:
            ok, d = an == 0, None
        else:
            d = an * 10000 // sp
            ok = d <= band
        passed += 1 if ok else 0
        items.append([i, None if d is None else str(d), ok])
    share = passed * 10000 // len(s)
    return _mk_done("deltaBand", {"samples": len(s), "passed": passed, "passShareBps": share, "compliant": share >= min_p, "note": "perpNotional is signed (a short is a negative number, give it as a string like \"-5000\"). Net delta is |spot + perp| as bps of the spot leg."}, {"bandBps": band, "minPassBps": min_p, "items": items})


def spread_depth(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["samples", "terms"], "")
    s = _mk_list(b.get("samples"), "samples", 1, 2000)
    T = _obj(b.get("terms"), "terms")
    _only(T, ["maxSpreadBps", "minDepth"], "terms")
    mx, md = _mk_bps(T.get("maxSpreadBps"), "terms.maxSpreadBps"), _mk_big(T.get("minDepth"), "terms.minDepth")
    passed, items = 0, []
    for i, x in enumerate(s):
        _obj(x, "each sample")
        _only(x, ["bid", "ask", "depthBid", "depthAsk"], "sample")
        bid, ask = _mk_big(x.get("bid"), f"sample {i} bid"), _mk_big(x.get("ask"), f"sample {i} ask")
        db, da = _mk_big(x.get("depthBid"), f"sample {i} depthBid"), _mk_big(x.get("depthAsk"), f"sample {i} depthAsk")
        ok, sp = False, None
        if bid > 0 and ask > bid:
            sp = (ask - bid) * 20000 // (ask + bid)
            ok = sp <= mx and db >= md and da >= md
        passed += 1 if ok else 0
        items.append([i, None if sp is None else str(sp), ok])
    share = passed * 10000 // len(s)
    return _mk_done("spreadDepth", {"samples": len(s), "passed": passed, "passShareBps": share, "payoutShareBps": share, "note": "Crossed or empty books fail. Pay only the passShare of the epoch amount, with a cap. No volume figure is used, so volume does not raise the score."}, {"maxSpreadBps": mx, "minDepth": str(md), "items": items})


def concentration(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["balances", "supply", "topN", "maxShareBps"], "")
    bal = [_mk_big(v, f"balances[{i}]") for i, v in enumerate(_mk_list(b.get("balances"), "balances", 1, 5000))]
    sup = _mk_big(b.get("supply"), "supply")
    if sup == 0:
        _bad("bad_input", "supply must be above 0.")
    top_n = b.get("topN")
    if not _is_int(top_n) or top_n < 1 or top_n > 100:
        _bad("bad_input", "topN must be an integer 1 to 100.")
    top_n = int(top_n)
    mx = _mk_bps(b.get("maxShareBps"), "maxShareBps")
    total = sum(bal)
    if total > sup:
        _bad("bad_input", "The balances add up to more than the supply.")
    top = sum(sorted(bal, reverse=True)[:top_n])
    share = top * 10000 // sup
    return _mk_done("concentration", {"topNShareBps": share, "listedShareBps": total * 10000 // sup, "pass": share <= mx, "note": "Meets the stated threshold on the balances given. Wallets that belong together must be grouped by the attester before this check; unlisted supply (for example a pool) is not counted as held."}, {"topN": top_n, "maxShareBps": mx, "supply": str(sup), "topShareBps": share, "count": len(bal)})


# ---- more niches (same maths as lib/markets2.ts) ----
_M2_LEVEL = "L0: recomputed from the numbers given; whether they are true is the word of the party that attests them"


def _m2_big(v: Any, what: str) -> int:
    if isinstance(v, bool):
        _bad("bad_input", f"{what} must be a non negative integer (a number or a digit string, up to 1e25).")
    if isinstance(v, (int, float)) and _is_int(v) and 0 <= v <= 9007199254740991:
        r = int(v)
    elif isinstance(v, str) and re.fullmatch(r"0|[1-9][0-9]{0,24}", v):
        r = int(v)
    else:
        _bad("bad_input", f"{what} must be a non negative integer (a number or a digit string, up to 1e25).")
    if r >= 10 ** 25:
        _bad("bad_input", f"{what} is too large.")
    return r


def _m2_id(v: Any, what: str) -> str:
    sv = _js_str(v)
    if not sv or len(sv) > 80:
        _bad("bad_input", f"{what} needs an id of up to 80 characters.")
    return sv


def _m2_done(name: str, body: Dict[str, Any], card: Dict[str, Any]) -> Dict[str, Any]:
    c = {**card, name: 1}
    return {**body, "card": {**c, "cardHash": sha256_hex(canonical_json(c)), "level": _M2_LEVEL}}


def hashlock(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["preimageHex", "hash", "deadlineA", "deadlineB", "minStaggerSec"], "")
    ph, h = b.get("preimageHex"), b.get("hash")
    if not isinstance(ph, str) or not re.fullmatch(r"([0-9a-f]{2}){1,1024}", ph):
        _bad("bad_input", "preimageHex must be 1 to 1024 bytes as lowercase hex.")
    if not isinstance(h, str) or not re.fullmatch(r"[0-9a-f]{64}", h):
        _bad("bad_input", "hash must be 64 lowercase hex characters (sha256).")
    got = hashlib.sha256(bytes.fromhex(ph)).hexdigest()
    stagger = stagger_ok = None
    if any(k in b and b[k] is not None for k in ("deadlineA", "deadlineB", "minStaggerSec")):
        a = _mk_bps(b.get("deadlineA"), "deadlineA (unix seconds)", 4102444800)
        d = _mk_bps(b.get("deadlineB"), "deadlineB (unix seconds)", 4102444800)
        m = _mk_bps(b.get("minStaggerSec"), "minStaggerSec", 31536000)
        stagger = a - d
        stagger_ok = stagger >= m and m > 0
        if m == 0:
            _bad("bad_input", "minStaggerSec must be above 0.")
    return _m2_done("hashlock", {"match": got == h, "sha256": got, "staggerSec": stagger, "staggerOk": stagger_ok, "note": "sha256 of the bytes given. The side that opens first must have the later deadline (deadlineA), so the second side can still claim after the reveal. This is a hash lock pattern, not atomic: the arbiter or attester confirms the reveal on the other chain, the contracts do not read it."}, {"hash": h, "match": got == h, "staggerSec": stagger})


def uptime_share(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["samples", "terms"], "")
    s = _mk_list(b.get("samples"), "samples", 1, 5000)
    T = _obj(b.get("terms"), "terms")
    _only(T, ["minSamples", "targetBps"], "terms")
    mn, tg = _mk_bps(T.get("minSamples"), "terms.minSamples", 5000), _mk_bps(T.get("targetBps"), "terms.targetBps")
    up = 0
    for i, x in enumerate(s):
        if isinstance(x, bool) or not isinstance(x, (int, float)) or x not in (0, 1):
            _bad("bad_input", f"samples[{i}] must be 0 or 1.")
        up += int(x)
    share = up * 10000 // len(s)
    enough = len(s) >= mn
    return _m2_done("uptimeShare", {"samples": len(s), "up": up, "uptimeBps": share, "enoughSamples": enough, "meetsTarget": enough and share >= tg, "shortfallBps": max(0, tg - share), "note": "Samples are the attester's word: the contract does not see the machine. Fix sample times at deal creation or from a seed fixed after the period."}, {"targetBps": tg, "minSamples": mn, "up": up, "n": len(s)})


def band_hit_share(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["samples", "terms"], "")
    s = _mk_list(b.get("samples"), "samples", 1, 5000)
    T = _obj(b.get("terms"), "terms")
    _only(T, ["bandBps", "minSamples", "minShareBps"], "terms")
    band, mn = _mk_bps(T.get("bandBps"), "terms.bandBps"), _mk_bps(T.get("minSamples"), "terms.minSamples", 5000)
    min_s = 10000 if T.get("minShareBps") is None else _mk_bps(T["minShareBps"], "terms.minShareBps")
    hit = 0
    for i, x in enumerate(s):
        _obj(x, "each sample")
        _only(x, ["price", "ref"], "sample")
        p, r = _m2_big(x.get("price"), f"sample {i} price"), _m2_big(x.get("ref"), f"sample {i} ref")
        if r == 0:
            _bad("bad_input", f"sample {i} ref must be above 0.")
        if abs(p - r) * 10000 <= band * r:
            hit += 1
    share = hit * 10000 // len(s)
    enough = len(s) >= mn
    return _m2_done("bandHitShare", {"samples": len(s), "hits": hit, "hitShareBps": share, "enoughSamples": enough, "compliant": enough and share >= min_s, "note": "A sample hits when |price minus ref| is at most bandBps of ref. Sample times fixed at deal creation, a minimum sample count, and no volume figure."}, {"bandBps": band, "minSamples": mn, "minShareBps": min_s, "hit": hit, "n": len(s)})


def meter_prorata(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["prepaidUnits", "usedUnits", "pricePerUnit"], "")
    p, u, pr = _m2_big(b.get("prepaidUnits"), "prepaidUnits"), _m2_big(b.get("usedUnits"), "usedUnits"), _m2_big(b.get("pricePerUnit"), "pricePerUnit")
    paid = min(u, p)
    return _m2_done("meterProrata", {"payout": str(paid * pr), "refund": str((p - paid) * pr), "paidUnits": str(paid), "refundUnits": str(p - paid), "overUsageUnits": str(max(0, u - p)), "note": "Usage above the prepaid units is not charged here (overUsageUnits is for a new deal). The meter reading is the seller's attested word: commit it in a statement chain and let the arbiter check it against the meter."}, {"prepaid": str(p), "used": str(u), "price": str(pr)})


def _m2_dim(y: int, m: int) -> int:
    return [31, 29 if (y % 4 == 0 and y % 100 != 0) or y % 400 == 0 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]


def _m2_ymd(s: Any, what: str):
    m = re.fullmatch(r"([0-9]{4})-([0-9]{2})-([0-9]{2})", s) if isinstance(s, str) else None
    if not m:
        _bad("bad_input", f"{what} must be a date YYYY-MM-DD.")
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if y < 1970 or y > 2200 or mo < 1 or mo > 12 or d < 1 or d > _m2_dim(y, mo):
        _bad("bad_input", f"{what} is not a valid date.")
    return y, mo, d


def accrual(b: Dict[str, Any]) -> Dict[str, Any]:
    import datetime
    b = _mk_b(b)
    _only(b, ["principal", "rateBps", "basis", "start", "end", "mode"], "")
    P, r = _m2_big(b.get("principal"), "principal"), _mk_bps(b.get("rateBps"), "rateBps", 100000)
    basis = b.get("basis")
    if basis not in ("act360", "act365", "30e360"):
        _bad("bad_input", "basis must be act360, act365 or 30e360.")
    mode = "coupon" if b.get("mode") is None else b["mode"]
    if mode not in ("coupon", "discount"):
        _bad("bad_input", "mode must be coupon or discount.")
    y1, m1, d1 = _m2_ymd(b.get("start"), "start")
    y2, m2, d2 = _m2_ymd(b.get("end"), "end")
    if basis == "30e360":
        days, denom = 360 * (y2 - y1) + 30 * (m2 - m1) + (min(d2, 30) - min(d1, 30)), 360
    else:
        days = (datetime.date(y2, m2, d2) - datetime.date(y1, m1, d1)).days
        denom = 360 if basis == "act360" else 365
    if days < 0:
        _bad("bad_input", "end must not be before start.")
    amt = P * r * days // (10000 * denom)
    body = {"days": days, "basis": basis, "mode": mode, ("interest" if mode == "coupon" else "discount"): str(amt)}
    if mode == "discount":
        if amt > P:
            _bad("bad_input", "The discount is larger than the principal.")
        body["advance"] = str(P - amt)
    return _m2_done("accrual", {**body, "note": "Floor rounding. 30e360 counts every month as 30 days. The rate, the basis and the dates come from the deal terms; this is arithmetic, not a statement about what is owed under any law."}, {"principal": str(P), "rateBps": r, "basis": basis, "start": b["start"], "end": b["end"], "mode": mode, "amount": str(amt), "days": days})


def waterfall(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["cash", "tiers"], "")
    cash = _m2_big(b.get("cash"), "cash")
    T = _mk_list(b.get("tiers"), "tiers", 1, 50)
    seen = set()
    rows = []
    for t in T:
        _obj(t, "each tier")
        _only(t, ["id", "claim", "rank"], "tier")
        i = _m2_id(t.get("id"), "Each tier")
        if i in seen:
            _bad("bad_input", f'Tier id "{i}" is used twice.')
        seen.add(i)
        rk = t.get("rank")
        if not _is_int(rk) or rk < 1 or rk > 50:
            _bad("bad_input", f"tier {i} rank must be an integer 1 to 50.")
        rows.append({"id": i, "claim": _m2_big(t.get("claim"), f"tier {i} claim"), "rank": int(rk), "paid": 0})
    left = cash
    for rk in sorted({r["rank"] for r in rows}):
        g = [r for r in rows if r["rank"] == rk]
        claim = sum(r["claim"] for r in g)
        if claim == 0:
            continue
        pay = min(left, claim)
        given = 0
        for r in g:
            r["paid"] = pay * r["claim"] // claim
            given += r["paid"]
        rem = pay - given
        for r in g:
            if rem == 0:
                break
            if r["paid"] < r["claim"]:
                r["paid"] += 1
                rem -= 1
        left -= pay
    return _m2_done("waterfall", {"allocations": [{"id": r["id"], "rank": r["rank"], "claim": str(r["claim"]), "paid": str(r["paid"]), "shortfall": str(r["claim"] - r["paid"])} for r in rows], "totalPaid": str(cash - left), "unallocated": str(left), "note": "Rounding: each tier member gets the floor of its pro rata share; the leftover units go one each to members in list order who are still below their claim. The cash figure is the attester's word."}, {"cash": str(cash), "paid": [[r["id"], r["rank"], str(r["claim"]), str(r["paid"])] for r in rows]})


def bracket_split(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["pool", "shares", "entries"], "")
    pool = _m2_big(b.get("pool"), "pool")
    sh = [_mk_bps(v, f"shares[{i}]") for i, v in enumerate(_mk_list(b.get("shares"), "shares", 1, 50))]
    if sum(sh) != 10000:
        _bad("bad_input", "shares must add up to exactly 10000 bps.")
    es = _mk_list(b.get("entries"), "entries", 1, 200)
    seen = set()
    rows = []
    for e in es:
        _obj(e, "each entry")
        _only(e, ["id", "place"], "entry")
        i = _m2_id(e.get("id"), "Each entry")
        if i in seen:
            _bad("bad_input", f'Entry id "{i}" is used twice.')
        seen.add(i)
        pl = e.get("place")
        if not _is_int(pl) or pl < 1 or pl > 200:
            _bad("bad_input", f"entry {i} place must be an integer 1 to 200.")
        rows.append({"id": i, "place": int(pl), "paid": 0})
    places = sorted({r["place"] for r in rows})
    nxt = 1
    for p in places:
        if p != nxt:
            _bad("bad_input", f"Places must be consecutive after ties: expected {nxt}, got {p}.")
        nxt += len([r for r in rows if r["place"] == p])
    used = 0
    for p in places:
        g = [r for r in rows if r["place"] == p]
        bp = sum(sh[p - 1 + k] if p - 1 + k < len(sh) else 0 for k in range(len(g)))
        used += bp
        each = pool * bp // (10000 * len(g))
        for r in g:
            r["paid"] = each
    total = sum(r["paid"] for r in rows)
    target = pool * used // 10000
    first = next(r for r in rows if r["place"] == 1)
    first["paid"] += target - total
    total = target
    return _m2_done("bracketSplit", {"allocations": [{"id": r["id"], "place": r["place"], "paid": str(r["paid"])} for r in rows], "totalPaid": str(total), "unpaidShareBps": 10000 - used, "unallocated": str(pool - total), "note": "Shares for places nobody filled stay unallocated (refund them). The rounding remainder of the paid shares goes to the first listed entry of place 1. The placements come from the attester or panel."}, {"pool": str(pool), "shares": sh, "paid": [[r["id"], r["place"], str(r["paid"])] for r in rows]})


def yield_floor(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["startNav", "endNav", "flowsIn", "flowsOut", "floorBps"], "")
    s, e = _m2_big(b.get("startNav"), "startNav"), _m2_big(b.get("endNav"), "endNav")
    fi = _m2_big(0 if b.get("flowsIn") is None else b["flowsIn"], "flowsIn")
    fo = _m2_big(0 if b.get("flowsOut") is None else b["flowsOut"], "flowsOut")
    floor = _mk_bps(b.get("floorBps"), "floorBps", 1000000)
    base = s + fi
    if base == 0:
        _bad("bad_input", "startNav plus flowsIn must be above 0.")
    gain = e + fo - s - fi
    ret = _tdiv(gain * 10000, base)
    if ret > 10 ** 12 or ret < -(10 ** 12):
        _bad("bad_input", "The return is out of range: check the NAV and flow numbers.")
    return _m2_done("yieldFloor", {"gain": str(gain), "returnBps": ret, "meetsFloor": ret >= floor, "shortfallBps": max(0, floor - ret), "note": "Simple return on the capital base start plus inflows, truncated toward zero; deposits and withdrawals are taken out by formula. It is not time weighted: use short periods when flows are large. NAV numbers are the attester's word."}, {"startNav": str(s), "endNav": str(e), "flowsIn": str(fi), "flowsOut": str(fo), "returnBps": ret, "floorBps": floor})


def xchain_amount(b: Dict[str, Any]) -> Dict[str, Any]:
    b = _mk_b(b)
    _only(b, ["sourceAmount", "sourceDecimals", "destDecimals", "feeBps", "fixedFee", "minOut"], "")
    a = _m2_big(b.get("sourceAmount"), "sourceAmount")
    sd, dd = _mk_bps(b.get("sourceDecimals"), "sourceDecimals", 30), _mk_bps(b.get("destDecimals"), "destDecimals", 30)
    fb = _mk_bps(b.get("feeBps"), "feeBps")
    ff = _m2_big(0 if b.get("fixedFee") is None else b["fixedFee"], "fixedFee")
    mo = _m2_big(b.get("minOut"), "minOut")
    pct = a * fb // 10000
    if pct + ff > a:
        _bad("bad_input", "The fees are larger than the amount.")
    after = a - pct - ff
    dest = after * 10 ** (dd - sd) if dd >= sd else after // 10 ** (sd - dd)
    return _m2_done("xchainAmount", {"afterFees": str(after), "expectedDest": str(dest), "feePct": str(pct), "meetsMinOut": dest >= mo, "shortfall": str(0 if dest >= mo else mo - dest), "note": "Floor rounding. Fees and decimals come from the deal terms or the bridge quote; contracts cannot read the other chain, so delivery on the destination chain is attested."}, {"sourceAmount": str(a), "sourceDecimals": sd, "destDecimals": dd, "feeBps": fb, "fixedFee": str(ff), "expectedDest": str(dest)})


def start_kit(role: str, chain: Optional[str] = None) -> Dict[str, Any]:
    """Zero-friction starter for a trading role: conservative spend policy, the recipe to read, the guard snippet, the first calls. Defaults are small; the owner raises them."""
    if not isinstance(role, str) or role not in _ROLES:  # dict membership, never getattr: "constructor" or "__class__" is not a role
        _bad("bad_role", f"role must be one of {', '.join(ROLE_IDS)}.")
    r = _ROLES[role]
    if chain is not None and (not isinstance(chain, str) or chain.lower() not in _KNOWN_CHAINS):
        _bad("bad_chain", f"chain must be one of {', '.join(_KNOWN_CHAINS)} (default base).")
    ch = (chain or "base").lower()
    pol = profile_to_policy({**r["profile"], "allowedChains": [ch]})
    guard = ('// curl -O https://api.timotheia.com/sdk/timotheia-trading.mjs   (once, next to your script)\n'
             'import { createDrawdownGuard } from "./timotheia-trading.mjs";\n'
             '// store: any { get(key), set(key, value) } that survives a restart (file, KV, database); the default is memory only.\n'
             'const guard = createDrawdownGuard({ maxLossUsd: "' + r["loss"] + '", window: "utc_day", store, capRequestToRemaining: true, authorizeReset: async (token) => token === process.env.OPERATOR_RESET_TOKEN });\n'
             'await guard.preflight({ usd: dealUsd }); // before every deal, open or swap\n'
             'await guard.record({ kind: "loss", usd: lossUsd }); // after every realised loss; kinds: see LOSS_KINDS and GAIN_KINDS')
    return {
        "role": role, "summary": r["blurb"], "recipe": r["recipe"], "alsoUseful": r["also"], "chain": ch,
        "mandate": {"method": "POST", "path": "/api/v1/mandates", "signedBy": "the owner wallet", "body": {"policy": pol["policy"], "expiresInHours": 720}, "note": "Small defaults. The owner raises them; revoking the mandate stops all plans for the wallet."},
        "guard": guard,
        "firstCalls": [f"GET https://api.timotheia.com/api/v1/recipes?id={r['recipe']}   (the steps, the template and the example body for this role)", "POST https://api.timotheia.com/api/v1/mandates   (signed by the owner wallet, body = mandate.body above)", "POST https://api.timotheia.com/api/v1/settle-plan   (body from the recipe; your mandate is checked on every plan)"],
        "note": "Starting values, not advice: size them to your own risk.",
    }
