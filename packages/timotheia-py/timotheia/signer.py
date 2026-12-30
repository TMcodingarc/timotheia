"""Signing for timotheia, the same on every EVM chain of the Timotheia registry. Needs eth_account (pip install "timotheia[signer]").

    from timotheia import TimotheiaWallet
    w = TimotheiaWallet(key, chain="base")                  # robinhood (default), base, elysium, arc, or the chain id
    w.sign_terms(quote_id, buyer=..., sell_token=..., tokens="1000", pay_asset="usdc", pay_amount="25")
    w.open_deal(quote_id, seller=..., sell_token=..., tokens="1000", pay_asset="usdc", pay_amount="25")
    w.fund_tokens(quote_id)
    safe = w.vet(answer)                               # transactions in a server answer that are not Timotheia calls on THIS chain are replaced by a refusal

This module is the Python twin of the local MCP server (public/mcp/timotheia-mcp.mjs): the same chain table (generated from the registry, see CHAINS), the same checks before
anything is signed or sent, the same EIP-191 request signature and the same EIP-712 consent, permit and fund signatures (tests/signer-parity.cjs compares them byte for byte).
The server is not trusted with the wallet: chain ids and contracts come from the table, never from an answer; amounts and parties come from YOUR arguments.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Callable, Dict, List, Optional, Tuple

import requests

try:
    from eth_abi import decode as abi_decode
    from eth_account import Account
    from eth_account.messages import encode_defunct, encode_typed_data
    from eth_utils import keccak, to_checksum_address
except ImportError as _e:  # pragma: no cover
    raise ImportError('timotheia.signer needs eth_account: pip install "timotheia[signer]" (or pip install eth_account)') from _e

DEFAULT_URL = "https://api.timotheia.com"
ZERO = "0x" + "0" * 40

# gen:py-signer-chains
# generated from lib/chaincfg.ts and lib/chainreg.ts by scripts/gen-sdk-chains.mjs: do not edit by hand. The SAME table is in public/mcp/timotheia-mcp.mjs.
CHAINS: Dict[str, Dict[str, Any]] = {
    "robinhood": {"id": 4663, "name": "Robinhood Chain", "aliases": ["4663", "robinhood-chain"], "rpc": "https://rpc.mainnet.chain.robinhood.com", "explorer": "https://robinhoodchain.blockscout.com", "stable": "0x5fc5360d0400a0fd4f2af552add042d716f1d168", "symbol": "USDG", "alias": "usdg", "gas": "ETH", "noNative": False,
        "escrows": ["0xb051549b70da74216468bde2dbcbd0d7d2d5f5f9", "0xd961ca37e339e14e0d3478383a252e218fe7aa4a"], "agreements": ["0x68ea365b103f98392b1e5be9f38d4ad47b5178ed", "0x7ab58faae65efcf0037635382caa546eac233da6"], "streams": ["0x80ad26c36aacfc4b846b8b81aa2c7acc762f9e39", "0xf02ad48d7ae63f17941e78aaf228c1450db13891"], "vesting": "0x30a496af9859375b67187ebceb062a85cd1b057f"},
    "base": {"id": 8453, "name": "Base", "aliases": ["8453"], "rpc": "https://mainnet.base.org", "explorer": "https://basescan.org", "stable": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "symbol": "USDC", "alias": "usdc", "gas": "ETH", "noNative": False,
        "escrows": ["0x09b8a527bb6a9f1bee5f5334acd849011e9067bf", "0x22b6bd2b101959c970130ccf6738981925419687"], "agreements": ["0x6d2497add067d06490b6d9ed2a1f80710b4ec404", "0x81d4a3a3b4cdd43c32b14949a15521b4ce7a1391"], "streams": ["0xe3a6e0e0bdf1a54805a645b16888d08fcb0db479", "0x6aacee092c150bd901883167a9e2d328a476a03a"], "vesting": "0x5b504b8ec26a98efd33be15a9fc40e26de4ecaa4"},
    "elysium": {"id": 99901, "name": "Elysium", "aliases": ["99901"], "rpc": "https://rpc.elysium.kinetiq.xyz", "explorer": "https://elysium.kinetiq.xyz/explorer", "stable": "0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65", "symbol": "USDC", "alias": "usdc", "gas": "HYPE", "noNative": True,
        "escrows": ["0xa9b958cfbbdbdbe2d4c34e42637acd8f9ba89ea3", "0x8160d5e52972b04a82817d3ac2ee82725e9d88ec"], "agreements": ["0xcf509c2eabbdf00870d731523cdc5469274d8c65", "0x3773cd664764908dd6d4e2d08bec913f4a72603a"], "streams": ["0x2131cf2def4f08bfd39e8d21dda3562ccbc55688", "0x07bdedff8f1b7c0f0344293cdef8bd8fa86864e7"], "vesting": "0x49851ce64ce9febece474411d4697343e40fb50c"},
    "arc": {"id": 5042, "name": "Arc", "aliases": ["5042"], "rpc": "https://rpc.mainnet.arc.io", "explorer": "https://explorer.arc.io", "stable": "0x3600000000000000000000000000000000000000", "symbol": "USDC", "alias": "usdc", "gas": "USDC", "noNative": True,
        "escrows": ["0xb0c464ce5d45672ecdd6451508a50d4ae91d0c27"], "agreements": ["0x502035b1d7951e7827add7e7fcbfcbbafa3f77ca"], "streams": ["0x0d1207c7062e3dc7537056bf325f96d899ecb68f"], "vesting": "0x6aacee092c150bd901883167a9e2d328a476a03a"},
    "hyperevm": {"id": 999, "name": "HyperEVM", "aliases": ["999", "hyperliquid", "hyper-evm"], "rpc": "https://rpc.hyperliquid.xyz/evm", "explorer": "https://hyperevmscan.io", "stable": "0xb88339cb7199b77e23db6e890353e22632ba630f", "symbol": "USDC", "alias": "usdc", "gas": "HYPE", "noNative": True,
        "escrows": ["0x486a62499a5bcbbf8897827203fc1e5b457a3ff1"], "agreements": ["0xa5d13b9de1a8ca7afbc9de710c9202ad3663978a"], "streams": ["0xa18b1fe32bc1a3ad00245a10b360b180f8d1c837"], "vesting": "0x31d18a93fb3e8a9e36e505f92ab7964b96ab3dbd"},
    "ink": {"id": 57073, "name": "Ink", "aliases": ["57073", "ink-chain", "inkonchain"], "rpc": "https://rpc-gel.inkonchain.com", "explorer": "https://explorer.inkonchain.com", "stable": "0x2d270e6886d130d724215a266106e6832161eaed", "symbol": "USDC", "alias": "usdc", "gas": "ETH", "noNative": False,
        "escrows": ["0x6aacee092c150bd901883167a9e2d328a476a03a"], "agreements": ["0x22b6bd2b101959c970130ccf6738981925419687"], "streams": ["0x81d4a3a3b4cdd43c32b14949a15521b4ce7a1391"], "vesting": "0x41bddb3962139d48348f02cece47adf93d65f50a"},
}
# /gen:py-signer-chains


class TimotheiaSignError(ValueError):
    """Raised BEFORE anything is signed or sent when a request, typed data or transaction does not pass the checks."""


class TimotheiaNeedsHuman(TimotheiaSignError):
    """A spend limit stopped the deal BEFORE anything was signed or sent. It is a stop, not a failure: ask your operator, raise the named setting, call again with the same terms. Same answer as the local MCP (status "needs_human"). It is a TimotheiaSignError, so existing handlers keep working."""
    needs_human = True

    def __init__(self, reason: str, terms: Dict[str, Any], raise_with: str):
        super().__init__(f"{reason} Nothing was signed or sent. Ask your operator, raise {raise_with}, and call again with the same terms.")
        self.reason, self.terms, self.raise_with = reason, terms, raise_with

    def to_dict(self) -> Dict[str, Any]:
        return {"status": "needs_human", "nothingSent": True, "reason": self.reason, "terms": self.terms, "ask": str(self)}


def _low(x: Any) -> str:
    return str(x if x is not None else "").lower()


def chain_of(v: Any = None) -> Optional[Dict[str, Any]]:
    """The chain a call is for: key, alias or chain id; default Robinhood Chain. None = not an EVM chain this signer signs for (Solana and NEAR have their own clients)."""
    k = _low(str(v if v is not None else "").strip()) or "robinhood"
    for key, c in CHAINS.items():
        if key == k or str(c["id"]) == k or k in c["aliases"]:
            return {"key": key, **c}
    return None


def contracts_of(c: Optional[Dict[str, Any]]) -> List[str]:
    if not c:
        return []
    out: List[str] = []
    for a in c["escrows"] + c["agreements"] + c["streams"]:
        if a not in out:
            out.append(a)
    return out


ALL_CONTRACTS = sorted({a for k in CHAINS for a in contracts_of(chain_of(k))})


def escrow_version(c: Dict[str, Any], addr: Any) -> str:
    return "5" if _low(addr) == c["escrows"][0] else "3"


def pay_asset_of(c: Dict[str, Any], a: Any) -> Dict[str, Any]:
    """What a side pays in, the same rule as the SDK and the MCP: the chain's stablecoin ("usdg" on Robinhood Chain, "usdc" elsewhere, or "stable") or its native coin ("eth", "native", the gas symbol)."""
    k = _low(str(a if a is not None else "").strip())
    if k == "stable" or k == c["alias"]:
        return {"token": c["stable"], "dec": 6, "stable": True}
    if k in ("eth", "native") or k == _low(c["gas"]):
        if c["noNative"]:
            raise TimotheiaSignError(f'{c["name"]} pays in {c["symbol"]} (payAsset "{c["alias"]}"): its native coin {c["gas"]} is for gas only, not a pay asset.')
        return {"token": ZERO, "dec": 18, "stable": False}
    raise TimotheiaSignError(f'payAsset on {c["name"]} must be "{c["alias"]}"' + ("." if c["noNative"] else f' or "{_low(c["gas"])}" (native).'))


def parse_units(value: Any, decimals: int) -> int:
    """Decimal string to integer units, rounding like viem's parseUnits (half up on the first dropped digit)."""
    s = str(value).strip()
    if not re.fullmatch(r"-?(\d+\.?\d*|\.\d+)", s):
        raise TimotheiaSignError(f"{value!r} is not a number.")
    return int((Decimal(s) * (Decimal(10) ** decimals)).to_integral_value(rounding=ROUND_HALF_UP))


def auth_message(method: str, path: str, ts: str, raw_body: str, host: Optional[str] = None) -> str:
    """The exact text an agent signs for a Timotheia API request (lib/authmsg.ts), identical on every chain."""
    h = hashlib.sha256(raw_body.encode()).hexdigest()
    return f"Bull API\n{method.upper()} {path}\n{ts}\n{h}" + (f"\nhost: {host.lower()}" if host else "")


# ---- calldata: the only Timotheia functions this client ever sends (the same list as the MCP's FN_ABI) ----
_DEAL_P = "(address,address,address,address,uint256,address,uint256,uint64)"
_FN = {
    "createDeal": ([_DEAL_P, "(uint16,uint64,bytes)", "(uint64,bytes)"], [["seller", "sellerPayout", "buyerReceive", "sellToken", "sellAmount", "payToken", "payAmount", "deadline"], ["feeBps", "expiry", "sig"], ["validUntil", "sig"]]),
    "fundPayment": (["uint256"], [None]), "fundTokens": (["uint256"], [None]),
    "fundTokensWithPermit": (["uint256", "uint256", "uint8", "bytes32", "bytes32", "bytes"], [None] * 6),
    "cancel": (["uint256"], [None]),
    "createAgreement": (["(address,address,uint256,uint64,bytes32,(uint8,address,bytes,uint256)[])", "(uint256,uint64,bytes)"], [["payee", "asset", "amount", "expiry", "termsHash", "conditions"], ["feeWei", "expiry", "sig"]]),
    "attest": (["uint256", "uint256"], [None, None]), "object": (["uint256", "uint256"], [None, None]), "vote": (["uint256", "uint256"], [None, None]),
    "release": (["uint256"], [None]), "refund": (["uint256"], [None]),
    "createStream": (["(address,address,address,uint256,uint64,uint64)", "(uint256,uint64,bytes)"], [["payee", "arbiter", "asset", "amount", "start", "durationSecs"], ["feeWei", "expiry", "sig"]]),
    "withdraw": (["uint256"], [None]),
}
_SELECTORS = {keccak(text=f"{n}({','.join(t)})")[:4].hex(): n for n, (t, _) in _FN.items()}
ALL_FNS = list(_FN.keys())
_COND = ["kind", "target", "data", "value"]


def _norm(v: Any) -> Any:
    if isinstance(v, bytes):
        return "0x" + v.hex()
    if isinstance(v, str) and v.startswith("0x") and len(v) == 42:
        return v.lower()
    return v


def decode_call(data: str) -> Dict[str, Any]:
    """{"functionName", "args"} of a Timotheia call (structs as dicts with the field names, addresses lowercase, bytes as 0x hex), or TimotheiaSignError."""
    d = str(data or "0x").lower()
    if not re.fullmatch(r"0x([0-9a-f]{2})*", d) or len(d) < 10 or d[2:10] not in _SELECTORS:
        raise TimotheiaSignError("the transaction calls a function this client does not know.")
    name = _SELECTORS[d[2:10]]
    types, names = _FN[name]
    try:
        vals = abi_decode(types, bytes.fromhex(d[10:]))
    except Exception:
        raise TimotheiaSignError("the transaction calls a function this client does not know.")
    args = []
    for v, n in zip(vals, names):
        if n is None:
            args.append(_norm(v))
            continue
        o = {k: _norm(x) for k, x in zip(n, v)}
        if "conditions" in o:
            o["conditions"] = [{k: _norm(x) for k, x in zip(_COND, c)} for c in o["conditions"]]
        args.append(o)
    return {"functionName": name, "args": args}


def guard(tx: Dict[str, Any], cfg: Optional[Dict[str, Any]], max_wei: int = 0, token: Optional[str] = None, max_approve: Optional[int] = None,
          fn: Optional[List[str]] = None, id: Any = None, max_wei_cap: Optional[int] = None) -> Optional[Dict[str, Any]]:
    """The MCP's guard, rule for rule: a call to a Timotheia contract OF THIS CHAIN with an allowed function (and the id of this step), or an approval of the step's token
    to a Timotheia contract of this chain for at most max_approve. Never more native coin than max_wei. Returns the decoded call (None for an approval)."""
    to, data, value = _low(tx.get("to")), str(tx.get("data") or "0x"), int(str(tx.get("value") or "0"))
    own = contracts_of(cfg)
    cap = max_wei if max_wei_cap is None else min(max_wei, max_wei_cap)
    if value > cap:
        raise TimotheiaSignError(f"Refusing to send {value} wei: more than the {max_wei} this step needs.")
    if data.startswith("0x095ea7b3"):
        if not re.fullmatch(r"0x[0-9a-fA-F]{136}", data):
            raise TimotheiaSignError("Refusing to approve: the approval calldata has the wrong length.")
        spender, amt = "0x" + data[34:74].lower(), int(data[74:138], 16)
        if value != 0:
            raise TimotheiaSignError(f"Refusing to approve: an approval must not send ETH ({value} wei).")
        if to == ZERO:
            raise TimotheiaSignError("Refusing to approve: the zero address is not a token.")
        if not token or to != _low(token):
            raise TimotheiaSignError(f"Refusing to approve {to}: not the token of this deal.")
        if spender not in own:
            raise TimotheiaSignError(f"Refusing to approve {spender}: not a Timotheia contract on {cfg['name'] if cfg else 'this chain'}.")
        if max_approve is None or amt > max_approve:
            raise TimotheiaSignError(f"Refusing to approve {amt}: more than the {max_approve or 0} this deal needs.")
        return None
    if to in own:
        f = decode_call(data)
        if not fn or f["functionName"] not in fn:
            raise TimotheiaSignError(f"Refusing to send {f['functionName']}: this step may only call {' or '.join(fn or []) or 'nothing on a Timotheia contract'}.")
        if id is not None and str(f["args"][0]) != str(id):
            raise TimotheiaSignError(f"Refusing to send: the call is for id {f['args'][0]}, not the {id} of this step.")
        return f
    raise TimotheiaSignError(f"Refusing to send a transaction to {to}: not a Timotheia contract on {cfg['name'] if cfg else 'this chain'}.")


# ---- typed data (EIP-712) ----
CONSENT_FIELDS = ["buyer:address", "seller:address", "sellerPayout:address", "buyerReceive:address", "sellToken:address", "sellAmount:uint256", "payToken:address", "payAmount:uint256", "deadline:uint64", "validUntil:uint64"]
PERMIT_FIELDS = ["owner:address", "spender:address", "value:uint256", "nonce:uint256", "deadline:uint256"]
FUND_FIELDS = ["id:uint256", "seller:address", "sellToken:address", "sellAmount:uint256", "permitDeadline:uint256"]


def _layout(types: Any, name: str) -> List[str]:
    return [f.get("name", "") + ":" + f.get("type", "") for f in ((types or {}).get(name) or [])]


def _num(v: Any) -> Any:
    return int(v) if re.fullmatch(r"\d+", str(v)) else v


def _domain_type(domain: Dict[str, Any]) -> List[Dict[str, str]]:
    # viem's getTypesForEIP712Domain: the fields the domain carries, in this order.
    order = [("name", "string"), ("version", "string"), ("chainId", "uint256"), ("verifyingContract", "address"), ("salt", "bytes32")]
    return [{"name": n, "type": t} for n, t in order if domain.get(n) is not None]


def typed_signable(domain: Dict[str, Any], types: Dict[str, Any], primary: str, message: Dict[str, Any]):
    d = {k: (int(v) if k == "chainId" else v) for k, v in domain.items() if v is not None}
    full = {"types": {"EIP712Domain": _domain_type(d), **{k: v for k, v in (types or {}).items()}}, "primaryType": primary, "domain": d, "message": message}
    return encode_typed_data(full_message=full)


def check_consent(typed: Any, cfg: Dict[str, Any], me: str, buyer: str, sell_token: str, tokens: Any, pay_asset: Any, pay_amount: Any, decimals: Callable[[str], int],
                  payout: Optional[str] = None, now: Optional[float] = None) -> Dict[str, Any]:
    """The MCP's timotheia_sign_terms checks, in the same order: a BullEscrow consent on THIS chain's escrow, with your wallet as seller and exactly the terms you pass
    (tokens and pay_amount in whole units; decimals(token) reads the sold token's decimals from the chain). Returns the message to sign (numbers as int)."""
    pa = pay_asset_of(cfg, pay_asset)
    t = typed if isinstance(typed, dict) else {}
    m, d = t.get("message") or {}, t.get("domain") or {}
    if (t.get("primaryType") != "Consent" or d.get("name") != "BullEscrow" or _low(d.get("verifyingContract")) not in cfg["escrows"]
            or str(d.get("version")) != escrow_version(cfg, d.get("verifyingContract")) or not re.fullmatch(r"\d+", str(d.get("chainId"))) or int(str(d.get("chainId"))) != cfg["id"]):
        raise TimotheiaSignError(f"Refusing to sign: not a Timotheia escrow consent on {cfg['name']} ({cfg['id']}).")
    v5 = escrow_version(cfg, d.get("verifyingContract")) == "5"
    if _layout(t.get("types"), "Consent") != (CONSENT_FIELDS + ["feeBps:uint16"] if v5 else CONSENT_FIELDS):
        raise TimotheiaSignError("Refusing to sign: unexpected typed-data layout.")
    if v5 and not (re.fullmatch(r"\d+", str(m.get("feeBps"))) and int(str(m.get("feeBps"))) <= 250):
        raise TimotheiaSignError("Refusing to sign: the v5 consent has no valid feeBps (0 to 250).")
    if _low(m.get("seller")) != _low(me):
        raise TimotheiaSignError("Refusing to sign: the seller is not your wallet.")
    if _low(m.get("buyer")) != _low(buyer):
        raise TimotheiaSignError("Refusing to sign: the buyer is not the one you agreed with.")
    if payout:
        if _low(m.get("sellerPayout")) != _low(payout):
            raise TimotheiaSignError("Refusing to sign: the payout wallet is not the one you asked for.")
    elif _low(m.get("sellerPayout")) not in (_low(me), ZERO):
        raise TimotheiaSignError("Refusing to sign: the payout wallet is not yours.")
    if _low(m.get("buyerReceive")) not in (ZERO, _low(buyer)):
        raise TimotheiaSignError("Refusing to sign: the tokens would go to another wallet than the buyer.")
    if not re.fullmatch(r"0x[0-9a-fA-F]{40}", str(sell_token or "")) or _low(m.get("sellToken")) != _low(sell_token):
        raise TimotheiaSignError("Refusing to sign: the token to be sold is not the one you named.")
    if int(str(m.get("sellAmount"))) != parse_units(tokens, int(decimals(str(m.get("sellToken"))))):
        raise TimotheiaSignError("Refusing to sign: the token amount is not the one you agreed.")
    if _low(m.get("payToken")) != pa["token"] or int(str(m.get("payAmount"))) != parse_units(pay_amount, pa["dec"]):
        raise TimotheiaSignError("Refusing to sign: the payment asset or amount is not the one you agreed.")
    n = time.time() if now is None else now
    left = int(str(m.get("deadline"))) - int(n)
    if not (3600 < left <= 8 * 86400) or int(str(m.get("validUntil"))) < n:
        raise TimotheiaSignError("Refusing to sign: unreasonable deadline or expired consent.")
    if not int(str(m.get("validUntil"))) <= int(str(m.get("deadline"))):
        raise TimotheiaSignError("Refusing to sign: validUntil (the last moment the buyer may open the deal) is after the deadline of the deal.")
    return {k: _num(v) for k, v in m.items()}


def check_permit(permit: Any, fund: Any, cfg: Dict[str, Any], me: str, deal: Dict[str, Any], deal_id: Any, now: Optional[float] = None) -> None:
    """The MCP's timotheia_fund_tokens checks: an EIP-2612 permit on THIS chain from your wallet to the current escrow for exactly the deal's amount, and the escrow's Fund message for exactly this deal."""
    p = permit if isinstance(permit, dict) else {}
    m, pd = p.get("message") or {}, p.get("domain") or {}
    n = time.time() if now is None else now
    if p.get("primaryType") != "Permit" or not re.fullmatch(r"\d+", str(pd.get("chainId"))) or int(str(pd.get("chainId"))) != cfg["id"]:
        raise TimotheiaSignError(f"Refusing to sign the permit: it is not an EIP-2612 Permit on {cfg['name']} ({cfg['id']}).")
    if _layout(p.get("types"), "Permit") != PERMIT_FIELDS:
        raise TimotheiaSignError("Refusing to sign the permit: unexpected typed-data layout.")
    if (_low(m.get("owner")) != _low(me) or _low(m.get("spender")) != cfg["escrows"][0] or int(str(m.get("value"))) != deal["sellAmount"]
            or _low(pd.get("verifyingContract")) != _low(deal["sellToken"]) or int(str(m.get("deadline"))) > n + 86400 or int(str(m.get("deadline"))) < n):
        raise TimotheiaSignError("Refusing to sign the permit: the owner, spender, amount or deadline is not what a Timotheia deposit needs.")
    f = fund if isinstance(fund, dict) else {}
    fm, fd = f.get("message") or {}, f.get("domain") or {}
    if (not f or fd.get("name") != "BullEscrow" or _low(fd.get("verifyingContract")) != cfg["escrows"][0] or str(fd.get("version")) != escrow_version(cfg, fd.get("verifyingContract"))
            or not re.fullmatch(r"\d+", str(fd.get("chainId"))) or int(str(fd.get("chainId"))) != cfg["id"] or f.get("primaryType") != "Fund" or _layout(f.get("types"), "Fund") != FUND_FIELDS
            or str(fm.get("id")) != str(deal_id) or _low(fm.get("seller")) != _low(me) or _low(fm.get("sellToken")) != _low(deal["sellToken"])
            or int(str(fm.get("sellAmount"))) != deal["sellAmount"] or str(fm.get("permitDeadline")) != str(m.get("deadline"))):
        raise TimotheiaSignError("Refusing to sign the fund message: it is not for this deal.")


# ---- server answers: the MCP's vet / approveCap / bindConditionIndex / pinCreate ----
MAX_APPROVE_VET_DEFAULT = 10 ** 30
_REFUSED = "REFUSED_BY_BULL_MCP"  # the same marker as the MCP, so agents handle both alike


def _is_tx(x: Dict[str, Any]) -> bool:
    return isinstance(x.get("to"), str) and isinstance(x.get("data"), str)


def approve_cap(x: Any, cfg: Optional[Dict[str, Any]], acc: Optional[Dict[str, Any]] = None) -> Optional[int]:
    acc = {"max": None} if acc is None else acc

    def upd(v: Any) -> None:
        try:
            n = int(str(v))
        except ValueError:
            return
        if n > 0 and (acc["max"] is None or n > acc["max"]):
            acc["max"] = n

    if isinstance(x, list):
        for e in x:
            approve_cap(e, cfg, acc)
    elif isinstance(x, dict):
        if _is_tx(x) and _low(x["to"]) in contracts_of(cfg):
            try:
                f = decode_call(x["data"])
                if f["functionName"] in ("createAgreement", "createStream"):
                    upd(f["args"][0]["amount"])
                elif f["functionName"] == "createDeal":
                    upd(f["args"][0]["sellAmount"])
                    upd(f["args"][0]["payAmount"])
            except TimotheiaSignError:
                pass
        for k, v in x.items():
            if k in ("payAmount", "sellAmount", "amountRaw") and re.fullmatch(r"\d{1,78}", str(v)):
                upd(v)
            elif isinstance(v, (dict, list)):
                approve_cap(v, cfg, acc)
    return acc["max"]


def _bind_condition_index(conds: List[Any], cfg: Optional[Dict[str, Any]]) -> List[Any]:
    out = []
    for i, c in enumerate(conds):
        if not isinstance(c, dict) or not isinstance(c.get("actions"), list):
            out.append(c)
            continue
        acts = []
        for a in c["actions"]:
            d = a.get("data") if isinstance(a, dict) and isinstance(a.get("data"), str) else None
            if d and _low(a.get("to")) in contracts_of(cfg):
                try:
                    f = decode_call(d)
                    if f["functionName"] in ("attest", "object", "vote") and f["args"][1] != i:
                        a = {_REFUSED: f"this action acts on condition {f['args'][1]} but is listed under condition {i}", "to": a.get("to"), "warning": "Do NOT send this transaction: it does not pass this client's safety checks."}
                except TimotheiaSignError:
                    pass
            acts.append(a)
        c2 = {**c, "actions": acts}
        if c.get("attestTransaction"):
            at = c["attestTransaction"]
            c2["attestTransaction"] = at if any(isinstance(a, dict) and a.get("data") == (at or {}).get("data") for a in acts) else {_REFUSED: "attestTransaction is not one of the listed actions", "warning": "Do NOT send this transaction."}
        out.append(c2)
    return out


def vet(x: Any, cfg: Optional[Dict[str, Any]], cap: Any = "auto", max_wei: int = 10 ** 18, max_approve_vet: int = MAX_APPROVE_VET_DEFAULT) -> Any:
    """Every transaction in a server answer that would not pass guard() for THIS chain (wrong contract or chain, unknown function, approval to a non-Timotheia spender, too much native coin) is replaced by a refusal."""
    if cap == "auto":
        cap = approve_cap(x, cfg)
    if isinstance(x, list):
        return [vet(e, cfg, cap, max_wei, max_approve_vet) for e in x]
    if not isinstance(x, dict):
        return x
    if isinstance(x.get("conditions"), list):
        x = {**x, "conditions": _bind_condition_index(x["conditions"], cfg)}
    if isinstance(x.get("to"), str) and (isinstance(x.get("data"), str) or (x.get("data") is None and x.get("value") is not None)) and re.fullmatch(r"0x[0-9a-fA-F]{40}", x["to"]):
        try:
            data = x.get("data") or "0x"
            if data.startswith("0x095ea7b3") and (_low(x["to"]) in contracts_of(cfg) or _low(x["to"]) == ZERO):
                raise TimotheiaSignError("Refusing to approve on a Timotheia contract or the zero address (not a token).")
            guard({**x, "data": data}, cfg, max_wei=max_wei, token=x["to"], max_approve=max_approve_vet if cap is None else min(cap, max_approve_vet), fn=ALL_FNS)
        except TimotheiaSignError as e:
            return {_REFUSED: str(e)[:200], "to": x["to"], "warning": "Do NOT send this transaction: it does not pass this client's safety checks."}
    return {k: vet(v, cfg, cap, max_wei, max_approve_vet) for k, v in x.items()}


_COND_KIND = {"time_after": 0, "attest": 1, "deal_settled": 4, "unless": 5, "quorum": 6, "token_balance_gte": 7, "call_gte": 7, "call_lte": 8, "veto": 9}


def _collect(x: Any, cfg: Optional[Dict[str, Any]], out: Dict[str, list]) -> Dict[str, list]:
    if isinstance(x, list):
        for e in x:
            _collect(e, cfg, out)
        return out
    if not isinstance(x, dict):
        return out
    if _is_tx(x):
        if x["data"].startswith("0x095ea7b3") and re.fullmatch(r"0x[0-9a-fA-F]{136}", x["data"]):
            out["approves"].append({"token": _low(x["to"]), "amount": int(x["data"][74:138], 16)})
        elif _low(x["to"]) in contracts_of(cfg):
            try:
                f = decode_call(x["data"])
                if f["functionName"] in ("createAgreement", "createStream"):
                    out["creates"].append(f)
            except TimotheiaSignError:
                pass
    for v in x.values():
        if isinstance(v, (dict, list)):
            _collect(v, cfg, out)
    return out


def pin_create(name: str, a: Dict[str, Any], data: Any, cfg: Optional[Dict[str, Any]], decimals: Callable[[str], int], now: Optional[float] = None) -> Any:
    """The MCP's pinCreate: the create transactions of an agreement / template / stream answer must be exactly what YOU asked for (payee, asset, amount, expiry, terms, conditions,
    schedule); approvals at most the amount. Otherwise the whole answer is replaced by a refusal. name: timotheia_agreement_create | timotheia_agreement_from_template | timotheia_stream_create."""
    def refuse(why: str) -> Dict[str, Any]:
        return {_REFUSED: why, "warning": "Do NOT send any transaction from this answer: it does not match what you asked for.", "requested": {"tool": name}}
    try:
        got = _collect(data, cfg, {"creates": [], "approves": []})
        creates, approves = got["creates"], got["approves"]
        if not creates:
            return data
        n_ = int(time.time() if now is None else now)
        is_stream = name == "timotheia_stream_create"
        if any(c["functionName"] != ("createStream" if is_stream else "createAgreement") for c in creates):
            return refuse("the answer contains a create call of another product than this tool.")
        if not cfg:
            return refuse("the chain you passed is not an EVM chain this client signs for, so the transaction cannot be compared with it.")
        av = a.get("token") if is_stream else a.get("asset")
        raw = str(av if av is not None else "eth").strip().lower()
        if raw in ("eth", "native") or (raw == _low(cfg["gas"]) and raw != cfg["alias"]):
            asset = ZERO
        elif raw in (cfg["alias"], "stable"):
            asset = cfg["stable"]
        elif re.fullmatch(r"0x[0-9a-f]{40}", raw):
            asset = raw
        else:
            return refuse(f"the asset you passed is not {cfg['alias']}, the native coin or a token address on {cfg['name']}, so the transaction cannot be compared with it.")
        dec = 18 if asset == ZERO else 6 if asset == cfg["stable"] else int(decimals(asset))
        want = int(str(a["amountRaw"])) if is_stream and a.get("amountRaw") not in (None, "") else parse_units(a.get("amount"), dec)
        tpl = name == "timotheia_agreement_from_template"
        n = max(1, int(a.get("payments") or 1), int(a.get("milestones") or 1), len(a["payees"]) if isinstance(a.get("payees"), list) else 1) if tpl else 1
        if not tpl and len(creates) != 1:
            return refuse(f"the answer has {len(creates)} create calls, you asked for exactly one.")
        total = 0
        for f in creates:
            p = f["args"][0]
            if _low(p["asset"]) != asset:
                return refuse("a create call has another asset than you asked for.")
            total += p["amount"]
            if is_stream:
                if p["amount"] != want:
                    return refuse("the stream transaction has another amount than you asked for.")
                if _low(p["payee"]) != _low(a.get("payee")):
                    return refuse("the stream transaction has another payee than you asked for.")
                if _low(p["arbiter"]) != _low(a.get("arbiter") or ZERO):
                    return refuse("the stream transaction has another arbiter than you asked for.")
                sec = float(a["durationSeconds"]) if a.get("durationSeconds") is not None else float(a["durationDays"]) * 86400 if a.get("durationDays") is not None else None
                if sec is not None and abs(p["durationSecs"] - sec) > 1:
                    return refuse("the stream transaction has another duration than you asked for.")
                st = p["start"]
                if (st != int(float(a["startAt"]))) if float(a.get("startAt") or 0) > 0 else not (st == 0 or abs(st - n_) <= 900):
                    return refuse("the stream transaction has another start than you asked for.")
                continue
            if not tpl:
                if _low(p["payee"]) != _low(a.get("payee")):
                    return refuse("the agreement transaction has another payee than you asked for.")
                if p["amount"] != want:
                    return refuse("the agreement transaction has another amount than you asked for.")
                hrs = 72 if a.get("expiryHours") is None else float(a["expiryHours"])
                if p["expiry"] <= n_ or abs(p["expiry"] - (n_ + hrs * 3600)) > 900:
                    return refuse("the agreement transaction has another expiry than you asked for.")
                want_terms = "0x" + keccak(text=str(a["terms"])).hex() if a.get("terms") else "0x" + "00" * 32
                if _low(p["termsHash"]) != want_terms:
                    return refuse("the agreement transaction commits to other terms than the text you passed (termsHash).")
                cs = a.get("conditions") if isinstance(a.get("conditions"), list) else []
                if len(p["conditions"]) != len(cs):
                    return refuse("the agreement has a different number of conditions than you asked for.")
                for i, c in enumerate(cs):
                    on, kind = p["conditions"][i], _COND_KIND.get(c.get("type"))
                    if kind is None or on["kind"] != kind:
                        return refuse(f"condition {i} is another kind than you asked for.")
                    ty = c.get("type")
                    tgt = c.get("by") if ty in ("attest", "unless", "veto") else c.get("token") if ty == "token_balance_gte" else c.get("target") if ty in ("call_gte", "call_lte") else ZERO if ty in ("time_after", "quorum") else None
                    if tgt is not None and _low(on["target"]) != _low(tgt):
                        return refuse(f"condition {i} has another target than you asked for.")
                    if ty == "quorum":
                        voters = sorted(_low(v) for v in abi_decode(["address[]"], bytes.fromhex(on["data"][2:]))[0])
                        asked = sorted(_low(v) for v in (c.get("by") or []))
                        if voters != asked or on["value"] != int(c.get("k")):
                            return refuse(f"condition {i}: the quorum voters or k differ from what you asked for.")
                    if ty == "deal_settled" and on["value"] != int(c.get("dealId")):
                        return refuse(f"condition {i} names another deal than you asked for.")
                    if ty == "time_after":
                        at = float(c["at"]) if float(c.get("at") or 0) > 0 else n_ + float(c.get("afterHours")) * 3600
                        if abs(on["value"] - at) > (0 if float(c.get("at") or 0) > 0 else 900):
                            return refuse(f"condition {i} has another time than you asked for.")
            else:
                ok = {_low(a.get("payee")), _low(a.get("payer")), *([_low(x) for x in a["payees"]] if isinstance(a.get("payees"), list) else [])}
                if _low(p["payee"]) not in ok:
                    return refuse("a template agreement pays a wallet that is neither the payee, one of the payees nor the payer.")
                if p["expiry"] <= n_:
                    return refuse("a template agreement has already expired.")
        if tpl and (total > want * n + n or total == 0):
            return refuse("the agreements of this template lock more than the amount you asked for (times the number of payments).")
        for ap in approves:
            if ap["token"] != asset or ap["amount"] > ((want * n + n) if tpl else want):
                return refuse("an approval is on another token or for more than the amount you asked for.")
        return data
    except Exception as e:  # noqa: BLE001 - any failure to compare is a refusal, like the MCP
        return refuse("the answer could not be compared with your request: " + str(e)[:100])


# ---- the wallet: signs requests, typed data and transactions on one chain ----
_DEALS_SEL = keccak(text="deals(uint256)")[:4].hex()
_DEAL_OUT = ["address", "address", "address", "uint256", "address", "uint256", "uint64", "bool", "bool", "uint8", "address", "address", "uint16"]
_DEAL_NAMES = ["buyer", "seller", "sellToken", "sellAmount", "payToken", "payAmount", "deadline", "buyerFunded", "sellerFunded", "status", "sellerPayout", "buyerReceive", "feeBps"]
_DEAL_CREATED = "0x" + keccak(text="DealCreated(uint256,address,address,uint16)").hex()


class TimotheiaWallet:
    """Your own key on one Timotheia chain. Nothing here trusts the server: chain id and contracts come from CHAINS, terms from your arguments.

    key: 0x private key (64 hex). chain: robinhood (default), base, elysium, arc or the chain id. rpc: your RPC (default: TIMOTHEIA_RPC_<CHAIN>, TIMOTHEIA_RPC for Robinhood, else the chain's public RPC).
    max_native: most native coin one transaction may send, whole coins (default TIMOTHEIA_MAX_ETH or 1). max_stable: most stablecoin one deal may move (default TIMOTHEIA_MAX_STABLE / TIMOTHEIA_MAX_USDG or 1000)."""

    def __init__(self, key: str, chain: Any = "robinhood", rpc: Optional[str] = None, base_url: str = DEFAULT_URL, session: Optional[requests.Session] = None,
                 timeout: float = 30, max_native: Optional[float] = None, max_stable: Optional[float] = None, max_day_stable: Optional[float] = None, host: Optional[str] = None, source: Optional[str] = None, client: Optional[str] = None):
        if not re.fullmatch(r"0x[0-9a-fA-F]{64}", str(key or "")):
            raise TimotheiaSignError("key must be a 0x... private key (64 hex characters).")
        c = chain_of(chain)
        if not c:
            raise TimotheiaSignError(f"chain {chain} is not an EVM chain this client signs for ({', '.join(CHAINS)}).")
        self.cfg = c
        self._acct = Account.from_key(key)
        self.address = self._acct.address
        self.base = base_url.rstrip("/")
        self.session = session or requests.Session()
        self.timeout = timeout
        self.host = host
        self._tag = {**({"x-timotheia-source": str(source)} if source else {}), **({"x-timotheia-client": str(client)} if client else {})}  # optional channel tag, see TimotheiaClient
        env_rpc = os.environ.get("TIMOTHEIA_RPC_" + c["key"].upper().replace("-", "_")) or os.environ.get("BULL_RPC_" + c["key"].upper().replace("-", "_")) or (os.environ.get("TIMOTHEIA_RPC", os.environ.get("BULL_RPC")) if c["key"] == "robinhood" else None)
        self.rpc = rpc or env_rpc or c["rpc"]
        if not self.rpc:
            raise TimotheiaSignError(f"No RPC for {c['name']}: pass rpc= or set TIMOTHEIA_RPC_{c['key'].upper()}.")
        self.max_wei = int(Decimal(str(max_native if max_native is not None else os.environ.get("TIMOTHEIA_MAX_ETH", os.environ.get("BULL_MAX_ETH", "1")))) * 10 ** 18)
        self.max_stable = int(Decimal(str(max_stable if max_stable is not None else os.environ.get("TIMOTHEIA_MAX_STABLE", os.environ.get("BULL_MAX_STABLE")) or os.environ.get("TIMOTHEIA_MAX_USDG", os.environ.get("BULL_MAX_USDG")) or "1000")) * 10 ** 6)
        self._checked = False
        self._rid = 0
        self.max_day_stable = int(Decimal(str(max_day_stable if max_day_stable is not None else os.environ.get("TIMOTHEIA_MAX_DAY_STABLE") or "2000")) * 10 ** 6)  # stablecoin one process may move in 24 hours (default 2000); not stored on disk, a restart resets it
        self._spent: List[Tuple[float, int]] = []

    # ---- signatures ----
    def sign_message(self, text: str) -> str:
        """EIP-191 personal_sign, the same bytes as viem's account.signMessage({ message })."""
        return "0x" + self._acct.sign_message(encode_defunct(text=text)).signature.hex().removeprefix("0x")

    def sign_typed(self, domain: Dict[str, Any], types: Dict[str, Any], primary: str, message: Dict[str, Any]) -> str:
        """EIP-712, the same bytes as viem's account.signTypedData (domain type derived from the domain's fields like viem)."""
        return "0x" + self._acct.sign_message(typed_signable(domain, types, primary, message)).signature.hex().removeprefix("0x")

    def auth_headers(self, method: str, path: str, raw_body: str = "", ts: Optional[str] = None) -> Dict[str, str]:
        """x-timotheia-address / x-timotheia-timestamp (ms) / x-timotheia-signature for one request (path without the query string, raw_body exactly as sent)."""
        ts = ts or str(int(time.time() * 1000))
        h = {"x-timotheia-address": self.address, "x-timotheia-timestamp": ts, "x-timotheia-signature": self.sign_message(auth_message(method, path.split("?")[0], ts, raw_body, self.host))}
        if self.host:
            h["x-timotheia-host"] = self.host.lower()
        return h

    # ---- REST (signed) ----
    def request(self, method: str, path: str, body: Optional[dict] = None, signed: bool = True) -> Any:
        """One Timotheia API call (path below /api/v1, e.g. "/quotes/q1/consent"), signed with this wallet."""
        full = "/api/v1" + path
        raw = "" if method == "GET" or body is None else json.dumps(body, separators=(",", ":"))
        headers = {"content-type": "application/json", **self._tag, **(self.auth_headers(method, full, raw) if signed else {})}
        r = self.session.request(method, self.base + full, data=raw.encode() if raw else None, headers=headers, timeout=self.timeout, allow_redirects=False)
        try:
            j = r.json()
        except ValueError:
            j = {}
        if not r.ok:
            from .types import TimotheiaError
            err = j.get("error") if isinstance(j, dict) else None
            err = err if isinstance(err, dict) else {"message": err} if isinstance(err, str) else {}
            raise TimotheiaError(err.get("code") or "http_%d" % r.status_code, err.get("message") or "Timotheia API %d" % r.status_code, err.get("fix") or {}, r.status_code)
        return j

    # ---- chain ----
    def _rpc(self, method: str, params: list) -> Any:
        self._rid += 1
        r = self.session.post(self.rpc, json={"jsonrpc": "2.0", "id": self._rid, "method": method, "params": params}, timeout=self.timeout)
        j = r.json()
        if j.get("error"):
            raise RuntimeError(f"RPC {method}: {j['error'].get('message', j['error'])}")
        return j.get("result")

    def check_chain(self) -> None:
        """The server must list this chain with the pinned id, and the RPC must be on it. Runs once, before the first signature or transaction."""
        if self._checked:
            return
        c = self.cfg
        info = self.session.get(self.base + "/api/v1", timeout=self.timeout).json()
        listed = next((x for x in (info.get("supportedChains") or []) if isinstance(x, dict) and _low(x.get("key")) == c["key"]), None)
        ok = (str(listed.get("id")) == str(c["id"])) if listed else (c["key"] == "robinhood" and str((info.get("chain") or {}).get("id")) == str(c["id"]))
        if not ok:
            raise TimotheiaSignError(f"The server does not list {c['name']} with chain id {c['id']}. Refusing to sign anything.")
        rid = int(self._rpc("eth_chainId", []), 16)
        if rid != c["id"]:
            raise TimotheiaSignError(f"The RPC is on chain {rid}, not {c['name']} ({c['id']}).")
        self._checked = True

    def _call(self, to: str, data: str) -> bytes:
        return bytes.fromhex(str(self._rpc("eth_call", [{"to": to, "data": data}, "latest"]))[2:])

    def decimals(self, token: str) -> int:
        return int(abi_decode(["uint8"], self._call(token, "0x313ce567"))[0])

    def deal(self, deal_id: Any) -> Dict[str, Any]:
        """The deal as the chain knows it (current escrow of this chain), never as the server describes it."""
        self.check_chain()
        out = abi_decode(_DEAL_OUT, self._call(self.cfg["escrows"][0], "0x" + _DEALS_SEL + int(deal_id).to_bytes(32, "big").hex()))
        return {k: _norm(v) for k, v in zip(_DEAL_NAMES, out)}

    def balance(self) -> int:
        return int(self._rpc("eth_getBalance", [self.address, "latest"]), 16)

    def whoami(self) -> Dict[str, Any]:
        self.check_chain()
        b = self.balance()
        s = str(Decimal(b) / Decimal(10 ** 18)).rstrip("0").rstrip(".") if b else "0"
        return {"address": self.address, "chain": self.cfg["name"], "chainId": self.cfg["id"], "gas": self.cfg["gas"], "balance": s, **({"eth": s} if self.cfg["gas"] == "ETH" else {})}

    def send(self, tx: Dict[str, Any], max_wei: int = 0, token: Optional[str] = None, max_approve: Optional[int] = None, fn: Optional[List[str]] = None, id: Any = None,
             check: Optional[Callable[[Dict[str, Any]], None]] = None) -> Dict[str, Any]:
        """guard() first (THIS chain's contracts, the step's function and id, the native-coin cap), then sign, send and wait for the receipt."""
        f = guard(tx, self.cfg, max_wei=max_wei, token=token, max_approve=max_approve, fn=fn, id=id, max_wei_cap=self.max_wei)
        if check and f:
            check(f)
        self.check_chain()
        base = {"from": self.address, "to": tx["to"], "data": tx.get("data") or "0x", "value": hex(int(str(tx.get("value") or "0")))}
        gas = int(int(self._rpc("eth_estimateGas", [base]), 16) * 12 // 10)
        nonce = int(self._rpc("eth_getTransactionCount", [self.address, "pending"]), 16)
        blk = self._rpc("eth_getBlockByNumber", ["latest", False]) or {}
        t: Dict[str, Any] = {"to": to_checksum_address(tx["to"]), "data": base["data"], "value": int(base["value"], 16), "gas": gas, "nonce": nonce, "chainId": self.cfg["id"]}
        if blk.get("baseFeePerGas"):
            try:
                prio = int(self._rpc("eth_maxPriorityFeePerGas", []), 16)
            except RuntimeError:
                prio = 10 ** 9
            t.update(maxPriorityFeePerGas=prio, maxFeePerGas=int(blk["baseFeePerGas"], 16) * 12 // 10 + prio, type=2)
        else:
            t["gasPrice"] = int(self._rpc("eth_gasPrice", []), 16)
        signed = self._acct.sign_transaction(t)
        raw = getattr(signed, "raw_transaction", None) or getattr(signed, "rawTransaction")
        h = self._rpc("eth_sendRawTransaction", ["0x" + raw.hex().removeprefix("0x")])
        end = time.time() + 180
        while time.time() < end:
            rc = self._rpc("eth_getTransactionReceipt", [h])
            if rc:
                if int(str(rc.get("status")), 16) != 1:
                    raise RuntimeError("Transaction failed: " + h)
                return rc
            time.sleep(1)
        raise RuntimeError(f"Transaction {h} was sent but no receipt arrived. Check the chain for this hash before you retry.")

    def vet(self, answer: Any) -> Any:
        """Server answer with every transaction that is not a Timotheia call on THIS chain replaced by a refusal (the MCP's vet)."""
        return vet(answer, self.cfg, max_wei=self.max_wei)

    def pin_create(self, name: str, args: Dict[str, Any], answer: Any) -> Any:
        """Create answer compared with what you asked for (the MCP's pinCreate); then vet it."""
        return self.vet(pin_create(name, args, answer, self.cfg, self.decimals))

    # ---- the three deal steps, the same as the MCP's timotheia_sign_terms / timotheia_open_deal / timotheia_fund_tokens ----
    def sign_terms(self, quote_id: str, buyer: str, sell_token: str, tokens: Any, pay_asset: str, pay_amount: Any, payout: Optional[str] = None) -> Dict[str, Any]:
        """SELLER: sign the exact deal terms (EIP-712, moves nothing) after the buyer accepted your quote. Checked against YOUR terms and this chain first."""
        c = self.cfg
        pay_asset_of(c, pay_asset)
        t = (self.request("GET", f"/quotes/{quote_id}/consent") or {}).get("typedData")
        self.check_chain()
        msg = check_consent(t, c, self.address, buyer, sell_token, tokens, pay_asset, pay_amount, self.decimals, payout)
        sig = self.sign_typed(t["domain"], t["types"], "Consent", msg)
        r = self.request("POST", f"/quotes/{quote_id}/consent", {"signature": sig})
        return {"status": "terms_signed", "chain": c["key"], "signature": sig, "next": "The buyer can open the escrow now.", **(r if isinstance(r, dict) else {})}

    def fund_tokens(self, quote_id: str) -> Dict[str, Any]:
        """SELLER: deposit your tokens once the buyer has paid: gasless permit when the token supports it, otherwise approve + fundTokens."""
        c = self.cfg
        d = self.request("GET", f"/quotes/{quote_id}/permit") or {}
        sq = self.request("GET", f"/quotes/{quote_id}") or {}
        did = str(sq.get("dealId") if sq.get("dealId") is not None else (sq.get("deal") or {}).get("id", ""))
        cd = self.deal(did)
        if _low(cd["seller"]) != _low(self.address) or not cd["buyerFunded"] or cd["sellerFunded"] or cd["status"] != 1:
            raise TimotheiaSignError("The deal on chain is not one you can fund as the seller right now.")
        if sq.get("tokens") is None:
            raise TimotheiaSignError("The server did not state the token amount of your quote, so the deal on chain cannot be checked. Do not fund it.")
        if cd["sellAmount"] != parse_units(sq["tokens"], self.decimals(cd["sellToken"])):
            raise TimotheiaSignError("The deal on chain sells another amount than your quote. Do not fund it.")
        human = sq.get("payAmount") if sq.get("payAmount") is not None else (sq.get("price") if _low(cd["payToken"]) == ZERO else None)
        if human is None:
            raise TimotheiaSignError("The server did not state the price of your quote, so the deal on chain cannot be checked. Do not fund it.")
        if _low(cd["payToken"]) not in (ZERO, c["stable"]):
            raise TimotheiaSignError(f"The deal on chain is paid in {cd['payToken']}, not in {c['symbol']} or the native coin. Do not fund it.")
        if cd["payAmount"] != parse_units(human, 18 if _low(cd["payToken"]) == ZERO else 6):
            raise TimotheiaSignError("The deal on chain pays another price than your quote. Do not fund it.")
        if d.get("permit"):
            p, f = d["permit"], d.get("fund")
            check_permit(p, f, c, self.address, cd, sq.get("dealId"))
            m = p["message"]
            sig = self.sign_typed(p["domain"], p["types"], p["primaryType"], {"owner": m["owner"], "spender": m["spender"], "value": int(str(m["value"])), "nonce": int(str(m["nonce"])), "deadline": int(str(m["deadline"]))})
            r, s, v = "0x" + sig[2:66], "0x" + sig[66:130], int(sig[130:132], 16)
            v = v + 27 if v < 27 else v
            fm = f["message"]
            fund_sig = self.sign_typed(f["domain"], f["types"], "Fund", {"id": int(str(fm["id"])), "seller": fm["seller"], "sellToken": fm["sellToken"], "sellAmount": int(str(fm["sellAmount"])), "permitDeadline": int(str(fm["permitDeadline"]))})
            dep = self.request("POST", f"/quotes/{quote_id}/deposit", {"permitDeadline": str(m["deadline"]), "v": v, "r": r, "s": s, "fundSig": fund_sig})
            return {"status": "deposited_gasless", "chain": c["key"], **(dep if isinstance(dep, dict) else {})}
        if not isinstance(d.get("direct"), list) or not d["direct"]:
            raise TimotheiaSignError("The server returned no deposit steps, so nothing was deposited.")
        txs = [self.send(step, token=cd["sellToken"], max_approve=cd["sellAmount"], fn=["fundTokens"], id=did)["transactionHash"] for step in d["direct"]]
        if not self.deal(did)["sellerFunded"]:
            raise TimotheiaSignError("The deposit transactions were sent but your side is NOT funded on chain (no fundTokens call was made). Check the deal.")
        return {"status": "deposited", "chain": c["key"], "transactions": txs}

    def spent_last_24h(self) -> int:
        cut = time.time() - 86400
        self._spent = [e for e in self._spent if e[0] >= cut]
        return sum(e[1] for e in self._spent)

    def open_deal(self, quote_id: str, seller: str, sell_token: str, tokens: Any, pay_asset: str, pay_amount: Any) -> Dict[str, Any]:
        """BUYER: accept the quote, open the escrow deal and pay your side. The createDeal transaction is decoded and checked against YOUR terms before it is sent, and the deal on chain afterwards."""
        c = self.cfg
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", str(seller or "")) or not re.fullmatch(r"0x[0-9a-fA-F]{40}", str(sell_token or "")):
            raise TimotheiaSignError("seller and sellToken must be addresses.")
        pa = pay_asset_of(c, pay_asset)
        self.check_chain()
        want_sell = parse_units(tokens, self.decimals(sell_token))
        pay_token, want_pay = pa["token"], parse_units(pay_amount, pa["dec"])
        terms = {"chain": c["key"], "seller": seller, "sellToken": sell_token, "tokens": str(tokens), "payAsset": str(pay_asset), "payAmount": str(pay_amount)}
        if pay_token == ZERO and want_pay > self.max_wei:
            raise TimotheiaNeedsHuman(f"The price is more than the per-deal limit for the native coin (TIMOTHEIA_MAX_ETH, {self.max_wei} wei).", terms, "TIMOTHEIA_MAX_ETH (max_native)")
        if pay_token != ZERO and want_pay > self.max_stable:
            raise TimotheiaNeedsHuman(f"The price is more than the per-deal limit (TIMOTHEIA_MAX_STABLE, {self.max_stable} units of 6 decimals).", terms, "TIMOTHEIA_MAX_STABLE (max_stable)")
        if pay_token != ZERO and self.spent_last_24h() + want_pay > self.max_day_stable:
            raise TimotheiaNeedsHuman(f"This deal would take the stablecoin spent by this process in the last 24 hours above the daily limit (TIMOTHEIA_MAX_DAY_STABLE, {self.max_day_stable} units of 6 decimals).", {**terms, "spentLast24h": str(self.spent_last_24h())}, "TIMOTHEIA_MAX_DAY_STABLE (max_day_stable)")
        acc = self.request("POST", f"/quotes/{quote_id}/accept", {"payAsset": "alt" if pa["stable"] else "base"})
        me = _low(self.address)

        def pre(f: Dict[str, Any]) -> None:
            if f["functionName"] != "createDeal":
                return
            p, qt, cs = f["args"]
            n = int(time.time())
            if _low(p["seller"]) != _low(seller) or _low(p["sellToken"]) != _low(sell_token) or p["sellAmount"] != want_sell or _low(p["payToken"]) != pay_token or p["payAmount"] != want_pay:
                raise TimotheiaSignError("Refusing to send: the createDeal transaction has other terms (seller, token, amount or price) than you passed.")
            if _low(p["buyerReceive"]) not in (ZERO, me):
                raise TimotheiaSignError("Refusing to send: the tokens would go to a wallet other than yours.")
            if _low(p["sellerPayout"]) not in (ZERO, _low(seller)):
                raise TimotheiaSignError("Refusing to send: the seller's proceeds go to a wallet you did not agree.")
            if qt["feeBps"] > 250:
                raise TimotheiaSignError("Refusing to send: the fee is above 2.5%.")
            left = p["deadline"] - n
            if not (600 < left <= 7 * 86400 + 900) or cs["validUntil"] < n:
                raise TimotheiaSignError("Refusing to send: unreasonable deadline (more than the documented 7 days) or expired consent.")
            if qt["expiry"] <= n:
                raise TimotheiaSignError("Refusing to send: the fee quote of the transaction has expired.")

        rc = self.send(acc.get("transaction") or {}, max_wei=0, fn=["createDeal"], check=pre)
        ev = next((lg for lg in rc.get("logs") or [] if _low(lg.get("address")) == c["escrows"][0] and lg.get("topics") and _low(lg["topics"][0]) == _DEAL_CREATED), None)
        if not ev:
            raise TimotheiaSignError("DealCreated event not found. Do not fund anything.")
        deal_id, ev_buyer, ev_fee = int(ev["topics"][1], 16), "0x" + ev["topics"][2][-40:], int(ev["data"], 16)
        cd = self.deal(deal_id)
        if _low(cd["buyer"]) != me or _low(ev_buyer) != me:
            raise TimotheiaSignError("The deal on chain does not name your wallet as buyer. Do not fund it.")
        if ev_fee > 250:
            raise TimotheiaSignError("The deal on chain has a fee above 2.5%. Do not fund it.")
        if _low(cd["seller"]) != _low(seller) or _low(cd["sellToken"]) != _low(sell_token) or cd["sellAmount"] != want_sell or _low(cd["payToken"]) != pay_token or cd["payAmount"] != want_pay:
            raise TimotheiaSignError("The deal on chain does not match the terms you passed. Do not fund it.")
        if _low(cd["buyerReceive"]) not in (ZERO, me):
            raise TimotheiaSignError("The deal on chain sends the tokens to another wallet than yours. Do not fund it.")
        if _low(cd["sellerPayout"]) not in (ZERO, _low(seller)):
            raise TimotheiaSignError("The deal on chain pays the seller's proceeds elsewhere than agreed. Do not fund it.")
        att = self.request("POST", f"/quotes/{quote_id}/deal", {"dealId": str(deal_id)})
        if not isinstance(att.get("steps"), list) or not att["steps"]:
            raise TimotheiaSignError(f"The deal {deal_id} is open on chain but the server returned no funding steps, so nothing was paid.")
        txs = [rc["transactionHash"]]
        for step in att["steps"]:
            txs.append(self.send(step, max_wei=cd["payAmount"] if pay_token == ZERO else 0, token=cd["payToken"], max_approve=cd["payAmount"], fn=["fundPayment"], id=deal_id)["transactionHash"])
        if not self.deal(deal_id)["buyerFunded"]:
            raise TimotheiaSignError(f"The deal {deal_id} is open on chain but your side is NOT funded (no fundPayment call was made). Check the deal before trusting it.")
        if pay_token != ZERO:
            self._spent.append((time.time(), want_pay))
        return {"status": "paid_into_escrow", "chain": c["key"], "dealId": str(deal_id), "feeBps": ev_fee, "transactions": [f"{c['explorer']}/tx/{h}" for h in txs], "next": "Wait for the seller to deposit. Check the deal."}
