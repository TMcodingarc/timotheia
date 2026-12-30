# Timotheia as tools for a CrewAI agent, via the hosted Timotheia MCP server (same tools on every chain: pass `chain`).
# pip install "crewai-tools[mcp]"      (needs the key of your LLM provider)
# The remote MCP only PLANS: it returns transactions and terms to sign; your own wallet or the SDK sends them.
# Default: the zero-funds SANDBOX (simulation, no real funds, no chain). Set TIMOTHEIA_LIVE=1 for the live MCP (it plans; your wallet signs).
import os, uuid
_LIVE = os.getenv("TIMOTHEIA_LIVE") == "1"
MCP_URL = "https://api.timotheia.com/api/mcp" if _LIVE else "https://api.timotheia.com/api/v1/sandbox/mcp"
MCP_HEADERS = {} if _LIVE else {"x-timotheia-sandbox-account": os.getenv("TIMOTHEIA_SANDBOX_ACCOUNT", "demo" + uuid.uuid4().hex[:12])}
from crewai import Agent, Crew, Task
from crewai_tools import MCPServerAdapter

with MCPServerAdapter({"url": MCP_URL, "transport": "streamable-http", "headers": MCP_HEADERS}) as timotheia_tools:
    buyer = Agent(role="Procurement agent", goal="Pay other agents safely", backstory="Checks a counterparty before paying and uses an arbiter.", tools=timotheia_tools)
    task = Task(description="List the chains Timotheia settles on and explain which block fits a 3-step milestone payment.", expected_output="Short answer.", agent=buyer)
    print(Crew(agents=[buyer], tasks=[task]).kickoff())
