# Releasing

Releases are cut by maintainers. Nothing is published from a laptop and no token is stored: npm publishes through trusted publishing with provenance, from the `release` workflow only.

## Steps
1. Make sure `main` is green (`check` and `signoff`) and the generated files are in sync: `node packages/sdk-npm/scripts/sync.mjs --check` and `node scripts/verify-pins.mjs`.
2. Update CHANGELOG.md: move the Unreleased entries under the new version and date.
3. Bump `version` in each `package.json` that changes (SDK, simulator, adapters) in a pull request, with a sign off.
4. Tag the merged commit and push the tag: `git tag -s vX.Y.Z -m "vX.Y.Z" && git push origin vX.Y.Z`.
5. The `release` workflow runs: leak scan and tests, `npm publish --provenance --access public` for every package whose version is not on npm yet, then a GitHub release with `SHA256SUMS` and a CycloneDX SBOM for `@timotheia/sdk`.
6. Check the release page and the provenance badge on npm.

## One time setup (maintainers)
- npm: for every package, add a trusted publisher in the package settings on npmjs.com (repository `timotheia-protocol/timotheia`, workflow `release.yml`). A new package must be published once by hand first so the package page exists, or the scope must allow it. No `NPM_TOKEN` secret is used.
- GitHub: the `v*` tags should be protected so only maintainers can create them (Settings, Rules).
- PyPI: `timotheia` and `timotheia-crewai` are published. To publish new versions from CI, set up a PyPI trusted publisher for each project (owner `timotheia-protocol`, repository `timotheia`, workflow `release.yml`) and enable the commented job in `release.yml`.

## Versions of generated files
The SDK file is pinned by content. After the SDK changes at the source it is pinned, synced into `packages/sdk-npm` and the package version is bumped. Never edit `packages/sdk-npm/timotheia.mjs` by hand.
