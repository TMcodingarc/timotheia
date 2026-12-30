export type Keccak = (hex: string) => string;
export function leafHash(digest: string, keccak: Keccak): string;
export function nodeHash(a: string, b: string, keccak: Keccak): string;
export function verifyAnchorProof(args: { digest: string; proof: string[]; root: string }, opts?: { keccak?: Keccak }): Promise<boolean>;
export function linkDigest(reg: { chainId: number; registry: string }, walletA: string, walletB: string, nonce: string | number | bigint, deadline: number, keccak: Keccak): string;
export function timLayers(opts?: { baseUrl?: string; fetch?: typeof fetch }): {
  agentIdentity(wallet: string, o?: { chain?: string }): Promise<any>;
  linkTypedData(body: Record<string, unknown>): Promise<any>;
  submitLink(body: Record<string, unknown>): Promise<any>;
  unlink(body: Record<string, unknown>): Promise<any>;
  enrollReceipt(a: { chain: string; id: string; contract?: string }): Promise<any>;
  anchorProof(chain: string, id: string, o?: { contract?: string }): Promise<any>;
  epoch(n: number | string): Promise<any>;
  verifyAnchorProofRemote(body: { digest: string; proof: string[]; root: string }): Promise<any>;
};
