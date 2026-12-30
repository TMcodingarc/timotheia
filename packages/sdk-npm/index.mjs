// @timotheia/sdk: the Timotheia SDK as an ES module. Everything is the pinned timotheia.mjs of https://api.timotheia.com/sdk (see timotheia.sha256); this file only re-exports it.
//   import { Timotheia } from "@timotheia/sdk";
//   const timotheia = new Timotheia({ walletClient, publicClient, chain: "base" });   // viem clients; chain: any key of GET https://api.timotheia.com/api/v1 supportedChains
export * from "./timotheia.mjs";
export { Timotheia as default } from "./timotheia.mjs";
