// Types for timotheia-tim-layers.mjs (identity, anchors, reputation, evaluators, spend policy). Same calls on every chain.
export type Json = Record<string, any>;
export type Keccak = (hex: string) => string;
export type ChainOpt = { chain?: string };
export class TimotheiaTimLayersError extends Error { code: string; fix: Json; status: number; retryable: boolean; toJSON(): { code: string; message: string; fix: Json; status: number; retryable: boolean } }
export const leafHash: (digest: string, keccak: Keccak) => string;
export const nodeHash: (a: string, b: string, keccak: Keccak) => string;
export function verifyAnchorProof(a: { digest: string; proof: string[]; root: string }, o?: { keccak?: Keccak }): Promise<boolean>;
export function verifyScoreProof(a: { root: string; agentId: string; factsHash: string; proof: string[] }, o?: { keccak?: Keccak }): Promise<boolean>;
export function linkDigest(reg: { chainId: number; registry: string }, walletA: string, walletB: string, nonce: string | number | bigint, deadline: number, keccak: Keccak): string;
export function attachPolicy(planBody: Json, spendPolicy: Json, spendContext?: Json): Json;
export interface TimTx { name: string; transaction: { to: string; data: string; value: "0" } }
export type EvaluatorType = "hash" | "deadline" | "signedMetric";
export interface TimLayersOptions { baseUrl?: string; chain?: string; fetch?: typeof fetch; headers?: Record<string, string>; timeoutMs?: number }
export interface TimLayers {
  chain: string | undefined;
  agentIdentity(wallet: string, o?: ChainOpt): Promise<Json>;
  linkTypedData(body: Json): Promise<Json>;
  submitLink(body: Json): Promise<Json>;
  unlink(body: Json): Promise<Json>;
  enrollReceipt(a: { id: string | number; chain?: string; contract?: string }): Promise<Json>;
  anchorProof(id: string | number, o?: ChainOpt & { contract?: string }): Promise<Json>;
  anchorEpoch(epoch: number | string): Promise<Json>;
  verifyAnchorProofRemote(a: { digest: string; proof: string[]; root: string }): Promise<{ valid: boolean; digest: string; root: string }>;
  reputationInfo(): Promise<Json>;
  reputationAnchor(agent: string, o?: ChainOpt & { maxAgeSeconds?: number }): Promise<Json>;
  evaluators(): Promise<Json>;
  evaluator(address: string): Promise<Json>;
  evaluatorDecide(body: Json): Promise<Json>;
  evaluatorRegisterTx(a: { registry: string; bondAmount: string | number | bigint; types: number | EvaluatorType[]; maxDealUsd: string | number; profileHash?: string; bondToken?: string }): { steps: TimTx[] };
  evaluatorBondTx(a: { registry: string; action?: "add" | "request_withdraw" | "cancel_withdraw" | "execute_withdraw"; amount?: string | number | bigint; bondToken?: string }): { steps: TimTx[] };
  policyCheck(body: { policy: Json; request: Json; ledger?: Json; reputation?: Json; prices?: Json }): Promise<Json>;
  settlePlanWithPolicy(body: Json, o?: ChainOpt & { spendPolicy?: Json; spendContext?: Json }): Promise<Json>;
}
export function timLayers(o?: TimLayersOptions): TimLayers;
export default timLayers;
