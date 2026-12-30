"""Shared core for the Python connections (LangChain, LlamaIndex, CrewAI). Standard library only; web3 is optional (to send transactions).

Timotheia = agent-to-agent settlement. Use it when your agent must pay an agent it does not trust and the payment depends on conditions.


timotheia_settle() returns the UNSIGNED transactions (approve + createAgreement) for the payer wallet. If TIMOTHEIA_AGENT_KEY is set and web3 is
installed, send=True also sends them, after checking chain id, target contracts and approval size. Your key never goes to Timotheia.
"""
from __future__ import annotations
import json
import os
import urllib.parse
import urllib.request

API = "https://api.timotheia.com/api/v1"
DEFAULT_CHAIN = "robinhood"
# Pinned per-chain facts (the same values the SDK pins; tests/integrations.cjs fails when they drift from lib/chaincfg.ts). Live list: GET /api/v1 or timotheia_chains().
# gen:sdk-chains
# generated from lib/chaincfg.ts and lib/chainreg.ts by scripts/gen-sdk-chains.mjs: do not edit by hand.
CHAINS = {
    "robinhood": {"family": "evm", "id": 4663, "name": "Robinhood Chain", "asset": "usdg", "stable": "USDG", "gas": "ETH", "rpc": "https://rpc.mainnet.chain.robinhood.com",
        "token": "0x5fc5360d0400a0fd4f2af552add042d716f1d168", "agreement": "0x68ea365b103f98392b1e5be9f38d4ad47b5178ed"},
    "base": {"family": "evm", "id": 8453, "name": "Base", "asset": "usdc", "stable": "USDC", "gas": "ETH", "rpc": "https://mainnet.base.org",
        "token": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "agreement": "0x6d2497add067d06490b6d9ed2a1f80710b4ec404"},
    "hyperevm": {"family": "evm", "id": 999, "name": "HyperEVM", "asset": "usdc", "stable": "USDC", "gas": "HYPE", "rpc": "https://rpc.hyperliquid.xyz/evm",
        "token": "0xb88339cb7199b77e23db6e890353e22632ba630f", "agreement": "0xa5d13b9de1a8ca7afbc9de710c9202ad3663978a"},
    "arc": {"family": "evm", "id": 5042, "name": "Arc", "asset": "usdc", "stable": "USDC", "gas": "USDC", "rpc": "https://rpc.mainnet.arc.io",
        "token": "0x3600000000000000000000000000000000000000", "agreement": "0x502035b1d7951e7827add7e7fcbfcbbafa3f77ca"},
    "ink": {"family": "evm", "id": 57073, "name": "Ink", "asset": "usdc", "stable": "USDC", "gas": "ETH", "rpc": "https://rpc-gel.inkonchain.com",
        "token": "0x2d270e6886d130d724215a266106e6832161eaed", "agreement": "0x22b6bd2b101959c970130ccf6738981925419687"},
    "elysium": {"family": "evm", "id": 99901, "name": "Elysium", "asset": "usdc", "stable": "USDC", "gas": "HYPE", "rpc": "https://rpc.elysium.kinetiq.xyz",
        "token": "0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65", "agreement": "0xcf509c2eabbdf00870d731523cdc5469274d8c65"},
    "solana": {"family": "solana", "id": None, "name": "Solana", "asset": "usdc", "stable": "USDC", "gas": "SOL", "rpc": None,
        "token": None, "agreement": None},
}
# /gen:sdk-chains
CHAIN_KEYS = list(CHAINS)
# Blocks a chain cannot run (lib/chainreg.ts UNSUPPORTED_TEMPLATES). The server answers 422 template_not_supported; the tool says it before any call.
# gen:sdk-unsupported
# generated from lib/chainreg.ts by scripts/gen-sdk-chains.mjs: do not edit by hand.
UNSUPPORTED = {"robinhood": [], "base": [], "hyperevm": ["token_price_trigger"], "arc": ["token_price_trigger"], "ink": ["token_price_trigger"], "elysium": ["token_price_trigger"], "solana": ["after_deal", "price_trigger", "token_price_trigger"]}
# /gen:sdk-unsupported
BLOCKS = ["arbiter_escrow", "two_of_three", "panel", "optimistic", "confirmed_with_cooling", "milestones", "scheduled_payment",
          "recurring_payment", "split_payment", "after_deal", "balance_trigger", "price_trigger", "token_price_trigger", "performance_bond"]
# gen:sdk-aliases
# generated from lib/chainreg.ts by scripts/gen-sdk-chains.mjs: do not edit by hand.
_ALIASES = {"sol": "solana", "4663": "robinhood", "robinhood-chain": "robinhood", "8453": "base", "999": "hyperevm", "hyperliquid": "hyperevm", "hyper-evm": "hyperevm", "5042": "arc", "57073": "ink", "ink-chain": "ink", "inkonchain": "ink", "99901": "elysium"}
# /gen:sdk-aliases

SETTLE_DOC = ("Use when you must pay another agent you do not trust and the payment should depend on conditions. Locks the chain's stablecoin "
              "(USDG on robinhood, USDC on base, arc, elysium, solana) in a non-custodial Timotheia agreement. Same call on every chain: pass chain. "
              "block: arbiter_escrow (a third agent confirms), two_of_three, panel (k of n vote), optimistic "
              "(paid automatically unless the payer objects in time), confirmed_with_cooling (arbiter confirms, then a veto window), "
              "milestones, scheduled_payment, recurring_payment, split_payment, performance_bond. Returns the transactions to send "
              "(or sends them when send=True on an EVM chain). Not for tiny pay-per-call payments.")
STATUS_DOC = "Use to check a Timotheia agreement before you serve, pay or wait: status, each condition met true/false, next transactions. Pass the chain it lives on."
CHECK_DOC = "Use BEFORE you fund or serve an unknown agent: its record on Timotheia (deals completed, refunded, open, completion rate), recomputed from the chain. One record per agent across chains."
CHAINS_DOC = "Lists the chains Timotheia settles on right now, with status, stablecoin, gas coin and the blocks a chain cannot run."


def resolve_chain(v=None) -> str:
    s = str(v or "").strip().lower() or os.environ.get("TIMOTHEIA_CHAIN", os.environ.get("BULL_CHAIN", "")).strip().lower() or DEFAULT_CHAIN
    k = s if s in CHAINS else _ALIASES.get(s)
    if not k:
        raise ValueError(f"chain must be one of: {', '.join(CHAIN_KEYS)} (default {DEFAULT_CHAIN}). Got {v!r}.")
    return k


def _http(path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:  # Timotheia answers errors as JSON
        try:
            return json.loads(e.read().decode())
        except Exception:
            return {"error": f"HTTP {e.code}"}


def timotheia_check_agent(wallet: str) -> dict:
    return _http("/agents/" + urllib.parse.quote(wallet))


def timotheia_status(agreement_id: str, chain: str | None = None) -> dict:
    return _http("/agreements/" + urllib.parse.quote(str(agreement_id)) + "?chain=" + resolve_chain(chain))


def timotheia_chains() -> dict:
    j = _http("")
    keep = ("key", "name", "status", "isDefault", "asset", "gas", "unsupportedTemplates")
    return {"supportedChains": [{k: c.get(k) for k in keep} for c in j.get("supportedChains", [])], "error": j.get("error")}


def timotheia_settle(payer: str, payee: str, amount: str, block: str = "arbiter_escrow", arbiter: str | None = None, terms: str | None = None,
                window_hours: float | None = None, milestones: int | None = None, expiry_hours: int | None = None, send: bool = False, ref: str | None = None,
                chain: str | None = None) -> dict:
    try:
        ch = resolve_chain(chain)
    except ValueError as e:
        return {"error": str(e)}
    if block not in BLOCKS:
        return {"error": "block must be one of: " + ", ".join(BLOCKS)}
    if block in UNSUPPORTED[ch]:
        return {"error": f"{block} is not supported on {CHAINS[ch]['name']}."}
    c = CHAINS[ch]
    body = {"template": block, "chain": ch, "payer": payer, "payee": payee, "asset": c["asset"], "amount": str(amount)}
    for k, v in (("arbiter", arbiter), ("terms", terms), ("windowHours", window_hours), ("milestones", milestones), ("expiryHours", expiry_hours), ("ref", ref)):
        if v is not None:
            body[k] = v
    plan = _http("/templates", body)
    if not send or not plan.get("steps"):
        return plan
    if c["family"] != "evm":
        return {"error": "send=True signs with web3 and works on EVM chains only. On Solana sign the returned steps with your own signer (/sdk/timotheia-solana.mjs).", "plan": plan}
    return {"sent": _send(plan, int(round(float(amount) * 1_000_000)), ch), "plan": plan}


def _send(plan: dict, max_atomic: int, chain: str = DEFAULT_CHAIN) -> list:
    """Optional: sign and send with web3.py. Refuses anything that is not an approve of the chain stablecoin to the Timotheia Agreement, or a call to it, on that chain."""
    c = CHAINS[chain]
    from web3 import Web3  # pip install web3
    key = (os.environ.get("TIMOTHEIA_AGENT_KEY") or os.environ["BULL_AGENT_KEY"])
    w3 = Web3(Web3.HTTPProvider(os.environ.get("TIMOTHEIA_RPC_" + chain.upper()) or (os.environ.get("BASE_RPC") if chain == "base" else None) or c["rpc"]))
    acct = w3.eth.account.from_key(key)
    steps = plan.get("steps") or []
    hashes = []
    for s in steps:
        tx = s["transaction"]
        to, data = tx["to"].lower(), tx["data"]
        if int(tx.get("chainId", c["id"])) != c["id"]:
            raise ValueError("wrong chain")
        if data.startswith("0x095ea7b3"):
            ok = to == c["token"] and "0x" + data[34:74].lower() == c["agreement"] and int(data[74:138], 16) <= max_atomic * 12  # milestones/recurring may lock several parts
            if not ok:
                raise ValueError("unexpected approve")
        elif to != c["agreement"]:
            raise ValueError("unexpected target " + to)
        txn = {"to": Web3.to_checksum_address(tx["to"]), "data": data, "value": int(tx.get("value", "0")), "from": acct.address,
               "chainId": c["id"], "nonce": w3.eth.get_transaction_count(acct.address)}
        txn["gas"] = w3.eth.estimate_gas(txn)
        txn.update({"maxFeePerGas": w3.eth.gas_price * 2, "maxPriorityFeePerGas": w3.to_wei(0.01, "gwei")})
        h = w3.eth.send_raw_transaction(acct.sign_transaction(txn).raw_transaction)
        w3.eth.wait_for_transaction_receipt(h)
        hashes.append(h.hex())
    return hashes
