// Read-only layer calls for NEAR agents: identity, reputation, evaluators, anchor proofs and spend policy check over REST. Default chain "near".
// NEAR agents do not sign anything for these reads: pass a NEAR account (or any wallet of the agent). Linking wallets needs EVM EIP-712 signatures, use timotheia-tim-layers.mjs for that.
import { timLayers } from "./timotheia-tim-layers.mjs";
export { TimotheiaTimLayersError, verifyAnchorProof, verifyScoreProof } from "./timotheia-tim-layers.mjs";
export function nearTimLayers(opts = {}) {
  const t = timLayers({ chain: "near", ...opts });
  const { agentIdentity, reputationInfo, reputationAnchor, evaluators, evaluator, anchorProof, anchorEpoch, verifyAnchorProofRemote, policyCheck } = t;
  return { chain: t.chain, agentIdentity, reputationInfo, reputationAnchor, evaluators, evaluator, anchorProof, anchorEpoch, verifyAnchorProofRemote, policyCheck };
}
export default nearTimLayers;
