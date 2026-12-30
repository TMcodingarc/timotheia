import type { TimLayers, TimLayersOptions } from "./timotheia-tim-layers.js";
export { TimotheiaTimLayersError, verifyAnchorProof, verifyScoreProof } from "./timotheia-tim-layers.js";
export type ReadOnlyTimLayers = Pick<TimLayers, "chain" | "agentIdentity" | "reputationInfo" | "reputationAnchor" | "evaluators" | "evaluator" | "anchorProof" | "anchorEpoch" | "verifyAnchorProofRemote" | "policyCheck">;
export function solanaTimLayers(o?: TimLayersOptions): ReadOnlyTimLayers;
export default solanaTimLayers;
