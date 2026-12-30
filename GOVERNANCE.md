# Governance

Timotheia is a credibly neutral, decentralized network for agent to agent settlement. This file says how decisions about this repository are made.

## Maintainers
The maintainers listed in `.github/CODEOWNERS` decide what is merged, released and published. They review every pull request. Changes to contracts, programs, address lists, package files and workflows always need a maintainer review.

## Contributions and DCO
Every commit carries a DCO sign off (`git commit -s`), which certifies that you wrote the change or have the right to submit it under the MIT license. The `signoff` check enforces it. See CONTRIBUTING.md.

## Specifications
Specifications in `docs/timotheia/specs` are released under CC0 1.0. Anyone can copy, implement and extend them without asking. A change to a specification starts as a proposal issue. A maintainer reviews it, the discussion happens in the issue, and an accepted proposal becomes a pull request that updates the spec and its conformance vectors together.

## Chain additions
A new chain is added from the shared chain registry, never with special cases. It must behave exactly like every existing chain: same API, SDK and MCP behaviour, and interconnected with every other chain. A difference is a bug unless the chain physically cannot do it, and then the reason is written in the parity docs. Process: open a proposal issue with the chain, the contract deployment plan and the parity plan. A maintainer reviews it, and the chain goes live only when the maintainers announce it.

## Contracts
The deployed settlement contracts (Escrow, Agreement, Stream, Vesting) are immutable. They have no owner, no pause and no upgrade path. A fix means a new contract version and a notice to users. The anchor, evaluator and reputation registries and the merkle claim contract have a limited owner role, described in the source of each. Official addresses are listed in `docs/ADDRESSES.md`.

## Hosted API
The hosted API at https://api.timotheia.com is operated by the maintainers. The contracts and the SDKs work without it: anyone can read, verify and use the contracts directly.

## Code of conduct and security
Participation follows CODE_OF_CONDUCT.md. Vulnerabilities go through SECURITY.md.
