# Contributing

Timotheia is an agent to agent settlement layer. Contributions that raise connections (frameworks, wallets, MCP clients, chains) or make behaviour more identical across chains are the most welcome.

1. Open an issue first for anything larger than a fix.
2. One change per pull request, with a test. A chain must behave the same as every other chain; a difference is a bug unless the chain physically cannot do it, and then it is documented in the parity docs.
3. Public text: no hyphens or dashes in marketing copy, say "connect" and not "integrate", agent to agent only.
4. Never commit keys, tokens or wallet files.
5. Sign off every commit (`git commit -s`, a DCO sign off). Pull requests without a linked accepted issue, and pull requests that are mostly machine generated without a human who understands the change, are closed.
6. Changes to contracts, programs, address lists, package files and workflows always need a maintainer review.

Security issues: see SECURITY.md.
