"""Service directory client (docs/SERVICE-DIRECTORY.md). Same calls on every chain. find_service and services are public reads; list_service and delete_service need the agent's own wallet signature.

    from timotheia import TimotheiaClient
    from timotheia.services import ServiceDirectory
    sd = ServiceDirectory(TimotheiaClient())
    hits = sd.find_service(capability="data", maxPrice=1, unit="per_call", buyerChains="base,solana")   # each hit has hit["settle"]: block, shared chains, first request

signer: any object with .address, .sign_message(text) -> signature string, and for NEAR .public_key.
EVM: personal_sign hex. Solana / NEAR: ed25519 signature (0x hex or base58). Any wallet linked to the agent may write its listing set.
"""
from __future__ import annotations

import secrets
import time
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlencode

from .types import TimotheiaError


class ServiceDirectory:
    def __init__(self, client: Any):
        self.client = client

    def find_service(self, **query: Any) -> Dict[str, Any]:
        """Search by capability, chain, buyerChains, maxPrice, unit (usd | per_call | per_hour | per_task), minTier, block, q, includeUnranked, limit, cursor. Ranked by counted reputation."""
        q = {k: v for k, v in query.items() if v is not None and v != ""}
        return self.client.get("/services" + ("?" + urlencode(q) if q else ""))

    def services(self, wallet: str) -> Dict[str, Any]:
        """The listing set of the agent that owns this wallet (any linked wallet works)."""
        return self.client.get("/services/" + quote(wallet, safe=""))

    def _signed(self, signer: Any, action: str, listings: Optional[List[dict]] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"action": action, "wallet": signer.address, "nonce": secrets.token_hex(16), "issuedAt": int(time.time() * 1000)}
        if action == "put":
            body["listings"] = listings
        pub = getattr(signer, "public_key", None)
        if pub:
            body["publicKey"] = pub
        message = self.client.post("/services/message", body)["message"]
        w = body["wallet"].lower() if body["wallet"].startswith("0x") else body["wallet"]
        # never sign text the server chose blindly: it must name this action, wallet and nonce
        if not message.startswith("Bull service listing v1\n") or ("action: %s\n" % action) not in message or (": %s\n" % w) not in message or ("nonce: %s\n" % body["nonce"]) not in message:
            raise TimotheiaError("bad_sign_text", "The server returned an unexpected text to sign. Nothing was signed.", {}, 0)
        return self.client.post("/services", {**body, "signature": signer.sign_message(message)})

    def list_service(self, signer: Any, listings: List[dict]) -> Dict[str, Any]:
        """Replaces the agent's whole listing set. listing: id, capabilities, description, chains, price {amount, unit, token}, endpoint, tags?, card?, block?"""
        return self._signed(signer, "put", listings)

    def delete_service(self, signer: Any) -> Dict[str, Any]:
        """Removes the agent's listings."""
        return self._signed(signer, "delete")
