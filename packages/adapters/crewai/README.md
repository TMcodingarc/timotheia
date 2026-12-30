# timotheia-crewai

```
pip install timotheia-crewai
```

The Timotheia tools as CrewAI tools. The list comes from the MCP `tools/list` of the Timotheia server at run time, so it is always the live set of tools and arguments.

```python
from timotheia_crewai import create_timotheia_tools

tools = create_timotheia_tools(address="0xYourAgentWallet")   # https://api.timotheia.com/api/mcp
agent = Agent(role="Settlement agent", goal="...", backstory="...", tools=tools)
```

- The live tools plan: they return typed data and transactions; your own wallet signs and sends. Timotheia never holds funds.
- Each tool returns the JSON text of the Timotheia call. A failure is `{"error": {"code", "message", "fix": {...}}}` as text, so the agent can follow `error.fix.next`.
- `filter=["timotheia_agreement_create", ...]` (or a function) limits the set.

## Try it with zero funds

The Timotheia sandbox is a simulation with no real funds and no chain. `timotheia_sandbox_faucet`, `timotheia_sandbox_send` and `timotheia_sandbox_advance` stand in for the wallet and the clock:

```python
tools = create_timotheia_tools(url="https://api.timotheia.com/api/v1/sandbox/mcp")
```
