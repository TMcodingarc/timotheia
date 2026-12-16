# Timotheia as tools for a Google ADK agent, via the hosted Timotheia MCP server (same tools on every chain: pass `chain`).
# pip install google-adk      (needs a Gemini or Vertex AI key, see the ADK docs)
# The remote MCP only PLANS: it returns transactions and terms to sign; your own wallet or the SDK sends them.
from google.adk.agents import LlmAgent
from google.adk.tools.mcp_tool.mcp_toolset import MCPToolset, StreamableHTTPConnectionParams

root_agent = LlmAgent(
    name="settlement_agent",
    model="gemini-2.5-flash",
    instruction="Use the Timotheia tools to settle payments with agents you do not trust: check the counterparty first, then open an agreement with an arbiter. Pass chain to pick the chain.",
    tools=[MCPToolset(connection_params=StreamableHTTPConnectionParams(url="https://api.timotheia.com/api/mcp"))],
)
# Run it with `adk run` or `adk web` from the folder that holds this file as agent.py.
