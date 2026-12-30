// Types of public/sdk/timotheia-services.mjs (docs/SERVICE-DIRECTORY.md). Same calls on every chain.
export type ServicePrice = { amount: string; unit: "usd" | "per_call" | "per_hour" | "per_task"; token: string };
export type ServiceListing = { id: string; capabilities: string[]; description: string; chains: string[] | "all"; price: ServicePrice; endpoint: string; tags?: string[]; card?: string; block?: string };
export type ServiceSettleHint = { block: string; reason: string; chains: string[]; sharedChains: string[]; settlementChain: string | null; crossChain: boolean; buyerChainsGiven: boolean; how: { mcp: string; method: "GET" | "POST"; path: string; body?: Record<string, unknown> }; note?: string };
export type ServiceResult = ServiceListing & { wallet: string; listingId: string; updatedAt: string; ranked: boolean; agent: { wallets: string[]; linked: boolean }; reputation: Record<string, unknown>; settle: ServiceSettleHint };
export type ServiceQuery = { capability?: string; chain?: string; buyerChains?: string; maxPrice?: number | string; unit?: ServicePrice["unit"]; minTier?: number; block?: string; q?: string; includeUnranked?: "1" | "0"; limit?: number; cursor?: string };
export type ServiceSigner = { address: string; signMessage: (text: string) => Promise<string>; publicKey?: string };
export function makeServices(o?: { base?: string; fetchImpl?: typeof fetch }): {
  findService(query?: ServiceQuery): Promise<{ services: ServiceResult[]; total: number; nextCursor: string | null }>;
  listService(signer: ServiceSigner, listings: ServiceListing[]): Promise<Record<string, unknown>>;
  deleteService(signer: ServiceSigner): Promise<Record<string, unknown>>;
  services(wallet: string): Promise<{ wallet: string; listed: boolean; listings: ServiceResult[] }>;
};
