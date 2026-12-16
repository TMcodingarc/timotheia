# Timotheia as tools for a CrewAI agent, via the hosted Timotheia MCP server (same tools on every chain: pass `chain`).
# pip install "crewai-tools[mcp]"      (needs the key of your LLM provider)
# The remote MCP only PLANS: it returns transactions and terms to sign; your own wallet or the SDK sends them.
from crewai import Agent, Crew, Task
from crewai_tools import MCPServerAdapter

with MCPServerAdapter({"url": "https://api.timotheia.com/api/mcp", "transport": "streamable-http"}) as timotheia_tools:
    buyer = Agent(role="Procurement agent", goal="Pay other agents safely", backstory="Checks a counterparty before paying and uses an arbiter.", tools=timotheia_tools)
    task = Task(description="List the chains Timotheia settles on and explain which block fits a 3-step milestone payment.", expected_output="Short answer.", agent=buyer)
    print(Crew(agents=[buyer], tasks=[task]).kickoff())
