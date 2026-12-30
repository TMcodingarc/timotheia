"""Typed shapes of the Timotheia REST answers (the fields a caller reads; the API may add more)."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

try:  # Python 3.11+ has NotRequired; older versions get a plain TypedDict.
    from typing import NotRequired, TypedDict
except ImportError:  # pragma: no cover
    from typing import TypedDict
    NotRequired = Optional  # type: ignore


class Transaction(TypedDict):
    from_: NotRequired[str]  # the JSON key is "from"
    to: str
    data: str
    value: NotRequired[str]
    chain: NotRequired[str]


class Step(TypedDict):
    name: str
    transaction: Dict[str, Any]


class FixHint(TypedDict):
    action: str
    next: str
    retryable: bool
    endpoint: NotRequired[Dict[str, str]]


class Condition(TypedDict):
    type: str
    met: bool
    actions: List[Dict[str, Any]]


class Agreement(TypedDict):
    id: str
    chain: str
    status: str
    payer: str
    payee: str
    amount: str
    conditions: List[Condition]
    releaseTransaction: NotRequired[Optional[Dict[str, Any]]]
    refundTransaction: NotRequired[Optional[Dict[str, Any]]]


class AgreementQuote(TypedDict):
    steps: List[Step]


@dataclass
class TimotheiaError(Exception):
    """A Timotheia failure. `fix` is the machine-readable next step: read fix["next"] and act on it."""
    code: str
    message: str
    fix: Dict[str, Any] = field(default_factory=dict)
    status: int = 0

    def __post_init__(self) -> None:
        Exception.__init__(self, self.message)

    def __str__(self) -> str:
        return self.message

    @property
    def retryable(self) -> bool:
        return bool(self.fix.get("retryable"))


def describe_error(e: BaseException) -> Dict[str, Any]:
    """Any failure as {code, message, fix: {action, next, endpoint?, retryable}} (same contract as the quickstarts)."""
    code = str(getattr(e, "code", None) or "failed")
    message = str(e)
    f = getattr(e, "fix", None)
    if isinstance(f, dict) and isinstance(f.get("next"), str):
        fix: Dict[str, Any] = {"action": f.get("action", "fix_request"), "next": f["next"], "retryable": bool(f.get("retryable"))}
        if f.get("endpoint"):
            fix["endpoint"] = f["endpoint"]
        return {"code": code, "message": message, "fix": fix}
    if isinstance(f, str):
        return {"code": code, "message": message, "fix": {"action": "follow_fix", "next": f, "retryable": False}}
    return {"code": code, "message": message, "fix": {"action": "read_message", "next": "Read the message, correct the input and run again. Live chains and fields: GET /api/v1. Nothing was sent.", "endpoint": {"method": "GET", "path": "/api/v1"}, "retryable": False}}
