"""timotheia: Python client for Timotheia, the agent-to-agent settlement layer."""
from .client import DEFAULT_URL, TimotheiaClient, verify_webhook
from .mcp import McpClient
from .sandbox import SandboxClient
from .services import ServiceDirectory
from .tim_layers import TimLayers
from . import trading
from .types import Agreement, AgreementQuote, TimotheiaError, describe_error

try:  # signing needs eth_account (pip install "timotheia[signer]"); the REST client works without it
    from .signer import TimotheiaNeedsHuman, TimotheiaSignError, TimotheiaWallet, chain_of
except ImportError:  # pragma: no cover
    TimotheiaWallet = TimotheiaSignError = TimotheiaNeedsHuman = chain_of = None  # type: ignore

__all__ = ["TimotheiaClient", "SandboxClient", "ServiceDirectory", "McpClient", "TimotheiaError", "describe_error", "Agreement", "AgreementQuote", "DEFAULT_URL", "verify_webhook", "TimLayers", "TimotheiaWallet", "TimotheiaSignError", "TimotheiaNeedsHuman", "chain_of"]
__version__ = "0.1.0"
