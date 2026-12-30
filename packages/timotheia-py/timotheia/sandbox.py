"""SandboxClient: the Timotheia sandbox, a simulation with no real funds and no chain (the hosted one at /api/v1/sandbox, or `npx timotheia-sim` on localhost).

Nothing is signed: the "wallet" is an address, the API's transactions are sent with send(tx) as their `from` wallet, faucet() mints sandbox funds
and advance(seconds) moves the sandbox clock. The calls are the same as on the live API.
"""
from __future__ import annotations

import secrets
from typing import Any, Dict, Optional

from .client import DEFAULT_URL, TimotheiaClient
from .types import Agreement


class SandboxClient(TimotheiaClient):
    def __init__(self, base_url: str = DEFAULT_URL + "/api/v1/sandbox", chain: str = "base", account: Optional[str] = None, **kw: Any):
        super().__init__(base_url, chain, **kw)
        self.account = account or "sbx_" + secrets.token_hex(6)
        self.headers.setdefault("x-timotheia-sandbox-account", self.account)

    def wallet(self) -> str:
        """A fresh wallet address (not a key: the sandbox needs none)."""
        return "0x" + secrets.token_hex(20)

    def faucet(self, wallet: str, **fields: Any) -> Dict[str, Any]:
        return self.post("/sandbox/faucet", {"wallet": wallet, "chain": self.chain, **fields})

    def balances(self, wallet: str) -> Dict[str, Any]:
        return self.get(self._q("/sandbox/balances", wallet=wallet))

    def advance(self, seconds: int) -> Dict[str, Any]:
        return self.post("/sandbox/advance", {"seconds": seconds})

    def agents(self) -> Dict[str, Any]:
        return self.get("/sandbox/agents")

    def send(self, tx: Dict[str, Any]) -> Dict[str, Any]:
        """Sends a transaction (a step's `transaction`, an action, a release or refund transaction) as its `from` wallet."""
        return self.post("/sandbox/send", {"transaction": tx.get("transaction", tx)})

    def send_steps(self, quote: Dict[str, Any]) -> list:
        return [self.send(s["transaction"]) for s in quote["steps"]]

    def agree(self, payer: str, payee: str, amount: str, conditions: list, **fields: Any) -> str:
        """Creates an agreement and sends every step; returns its id."""
        events = [e for r in self.send_steps(self.create_agreement(payer, payee, amount, conditions, **fields)) for e in r.get("events", [])]
        for e in events:
            if e.get("name") == "AgreementCreated":
                return str(e["args"]["id"])
        raise RuntimeError("AgreementCreated event not found.")

    def release(self, id: Any) -> Dict[str, Any]:
        a: Agreement = self.agreement(id)
        if not a.get("releaseTransaction"):
            raise RuntimeError("Not releasable yet: " + ", ".join(c["type"] for c in a["conditions"] if not c["met"]))
        return self.send(a["releaseTransaction"])  # type: ignore[arg-type]

    def refund(self, id: Any) -> Dict[str, Any]:
        a: Agreement = self.agreement(id)
        if not a.get("refundTransaction"):
            raise RuntimeError("Not refundable yet.")
        return self.send(a["refundTransaction"])  # type: ignore[arg-type]

    def attest(self, id: Any, wallet: str, object: bool = False) -> list:
        a = self.agreement(id)
        mine = [x for c in a["conditions"] for x in c["actions"] if str(x.get("from", "")).lower() == wallet.lower() and ((x.get("name") == "object") == object)]
        if not mine:
            raise RuntimeError("Nothing to %s from this wallet." % ("object to" if object else "confirm"))
        return [self.send(x) for x in mine]
