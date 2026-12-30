"""Timotheia tools for CrewAI.  pip install crewai    (run from integrations/, or add ../python to PYTHONPATH)

    from timotheia_crewai import TimotheiaSettleTool, TimotheiaStatusTool, TimotheiaCheckAgentTool, TimotheiaChainsTool
    agent = Agent(role="Procurement agent", goal="Pay suppliers safely", tools=[TimotheiaCheckAgentTool(), TimotheiaSettleTool(), TimotheiaStatusTool()])
"""
import sys, os
from typing import Optional, Type
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))
from crewai.tools import BaseTool
from pydantic import BaseModel
import timotheia_core as core


class SettleArgs(BaseModel):
    payer: str
    payee: str
    amount: str
    block: str = "arbiter_escrow"
    arbiter: Optional[str] = None
    terms: Optional[str] = None
    window_hours: Optional[float] = None
    milestones: Optional[int] = None
    send: bool = False
    chain: Optional[str] = None


class StatusArgs(BaseModel):
    agreement_id: str
    chain: Optional[str] = None


class CheckArgs(BaseModel):
    wallet: str


class TimotheiaSettleTool(BaseTool):
    name: str = "timotheia_settle"
    description: str = core.SETTLE_DOC
    args_schema: Type[BaseModel] = SettleArgs

    def _run(self, **kw) -> str:
        import json
        return json.dumps(core.timotheia_settle(kw["payer"], kw["payee"], kw["amount"], kw.get("block", "arbiter_escrow"), kw.get("arbiter"), kw.get("terms"),
                                           kw.get("window_hours"), kw.get("milestones"), send=kw.get("send", False), chain=kw.get("chain")))


class TimotheiaStatusTool(BaseTool):
    name: str = "timotheia_status"
    description: str = core.STATUS_DOC
    args_schema: Type[BaseModel] = StatusArgs

    def _run(self, agreement_id: str, chain: Optional[str] = None) -> str:
        import json
        return json.dumps(core.timotheia_status(agreement_id, chain))


class TimotheiaCheckAgentTool(BaseTool):
    name: str = "timotheia_check_agent"
    description: str = core.CHECK_DOC
    args_schema: Type[BaseModel] = CheckArgs

    def _run(self, wallet: str) -> str:
        import json
        return json.dumps(core.timotheia_check_agent(wallet))


class TimotheiaChainsTool(BaseTool):
    name: str = "timotheia_chains"
    description: str = core.CHAINS_DOC

    def _run(self) -> str:
        import json
        return json.dumps(core.timotheia_chains())
