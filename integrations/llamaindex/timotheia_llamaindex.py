"""Timotheia tools for LlamaIndex.  pip install llama-index-core    (run from integrations/, or add ../python to PYTHONPATH)

    from timotheia_llamaindex import timotheia_tools
    agent = FunctionAgent(tools=timotheia_tools(), llm=llm)
"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))
from llama_index.core.tools import FunctionTool
import timotheia_core as core


def timotheia_settle(payer: str, payee: str, amount: str, block: str = "arbiter_escrow", arbiter: str = "", terms: str = "",
                window_hours: float = 0, milestones: int = 0, send: bool = False, chain: str = "") -> dict:
    return core.timotheia_settle(payer, payee, amount, block, arbiter or None, terms or None, window_hours or None, milestones or None, send=send, chain=chain or None)


def timotheia_status(agreement_id: str, chain: str = "") -> dict:
    return core.timotheia_status(agreement_id, chain or None)


def timotheia_tools():
    return [
        FunctionTool.from_defaults(fn=timotheia_settle, name="timotheia_settle", description=core.SETTLE_DOC),
        FunctionTool.from_defaults(fn=timotheia_status, name="timotheia_status", description=core.STATUS_DOC),
        FunctionTool.from_defaults(fn=core.timotheia_check_agent, name="timotheia_check_agent", description=core.CHECK_DOC),
        FunctionTool.from_defaults(fn=core.timotheia_chains, name="timotheia_chains", description=core.CHAINS_DOC),
    ]
