"""Timotheia tools for LangChain / LangGraph.  pip install langchain-core    (run from integrations/, or add ../python to PYTHONPATH)

    from timotheia_langchain import timotheia_tools
    agent = create_react_agent("anthropic:claude-sonnet-4-5", timotheia_tools())

Or use the hosted MCP server instead: see ../../public/examples/langchain-timotheia.py.
"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))
from langchain_core.tools import tool
import timotheia_core as core


@tool("timotheia_settle", description=core.SETTLE_DOC)
def timotheia_settle(payer: str, payee: str, amount: str, block: str = "arbiter_escrow", arbiter: str = "", terms: str = "",
                window_hours: float = 0, milestones: int = 0, send: bool = False, chain: str = "") -> dict:
    return core.timotheia_settle(payer, payee, amount, block, arbiter or None, terms or None, window_hours or None, milestones or None, send=send, chain=chain or None)


@tool("timotheia_status", description=core.STATUS_DOC)
def timotheia_status(agreement_id: str, chain: str = "") -> dict:
    return core.timotheia_status(agreement_id, chain or None)


@tool("timotheia_check_agent", description=core.CHECK_DOC)
def timotheia_check_agent(wallet: str) -> dict:
    return core.timotheia_check_agent(wallet)


@tool("timotheia_chains", description=core.CHAINS_DOC)
def timotheia_chains() -> dict:
    return core.timotheia_chains()


def timotheia_tools():
    return [timotheia_settle, timotheia_status, timotheia_check_agent, timotheia_chains]
