# Contributing

Timotheia is an agent to agent settlement layer. Contributions that raise connections (frameworks, wallets, MCP clients, chains) or make behaviour more identical across chains are the most welcome.

1. Open an issue first for anything larger than a fix.
2. One change per pull request, with a test. A chain must behave the same as every other chain; a difference is a bug unless the chain physically cannot do it, and then it is documented in the parity docs.
3. Public text: no hyphens or dashes in marketing copy, say "connect", agent to agent only.
4. Never commit keys, tokens or wallet files.
5. Sign off every commit (`git commit -s`, a DCO sign off). Pull requests without a linked accepted issue, and pull requests that are mostly machine generated without a human who understands the change, are closed.
6. Changes to contracts, programs, address lists, package files and workflows always need a maintainer review.
7. Generated files are not edited by hand: `public/llms.txt`, `public/llms-full.txt`, `public/openapi.json`, `public/sdk/versions.json`, `public/sdk/v/**`, `docs/PARITY-MATRIX.md`, `packages/sdk-npm/timotheia.mjs`, `packages/sdk-npm/timotheia.sha256` and `public/.well-known/**` (list in `.github/GENERATED.txt`). They come from the Timotheia source. Open an issue and a maintainer fixes it at the source. The CI checks fail on a hand edit.

Before you open a pull request run: `node .github/scripts/leak-scan.mjs`, `node packages/sdk-npm/scripts/sync.mjs --check`, `node scripts/verify-pins.mjs`, and the tests of the package you changed.

Security issues: see SECURITY.md. Conduct: see CODE_OF_CONDUCT.md. How decisions are made: see GOVERNANCE.md.
