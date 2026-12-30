# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Open source publication of the Timotheia protocol under the MIT license: contracts, Solana programs, SDKs (JavaScript, Python), the MCP client, framework adapters, conformance vectors and specifications (CC0).
- Contribution, governance, support, security and release documents, a DCO check and automated checks on every pull request.

### Notes
- Names used before the rename (for example older package, file and tool names) keep working as aliases for existing users. The list is in `docs/COMPATIBILITY.md`.
- Deployed contracts keep the names and EIP 712 domains they were deployed with. These cannot change on chain and are documented in `docs/COMPATIBILITY.md`.
- Generated files are produced from the Timotheia source and are not edited by hand (see `.github/GENERATED.txt`).
