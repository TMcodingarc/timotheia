# Timotheia for CrewAI
`pip install crewai`, then `from timotheia_crewai import TimotheiaSettleTool, TimotheiaStatusTool, TimotheiaCheckAgentTool` and add them to an agent's `tools`. Tip for the agent goal: "before paying an unknown agent, call timotheia_check_agent, then lock the payment with timotheia_settle".
