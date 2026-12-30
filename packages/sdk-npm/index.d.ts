// Types for @timotheia/sdk (the pinned timotheia.mjs). The runtime is the SDK file itself; these declarations describe its public surface.
export type Json = Record<string, any>;
// gen:sdk-chainkey
// generated from lib/chaincfg.ts by scripts/gen-sdk-chains.mjs: do not edit by hand.
export type ChainKey = "robinhood" | "base" | "hyperevm" | "arc" | "ink" | "elysium" | (string & {});
// /gen:sdk-chainkey
export type Hex = `0x${string}`;

/** The viem clients the SDK signs and reads with (any viem WalletClient / PublicClient). */
export interface TimotheiaOptions {
  walletClient: any;
  publicClient: any;
  baseUrl?: string;
  /** A chain key of GET /api/v1 supportedChains. Default "robinhood". */
  chain?: ChainKey;
  relayApiKey?: string;
  /** Opt-in: chains this SDK version does not ship, pinned by YOU (addresses come from your code, never from the server). Validated, additive, never overwritten; single-chain use only (not settle, bridge or the settle policy). See registerExtraChains. */
  extraChains?: ExtraChains;
}
/** A chain you pin yourself. escrow, agreement, stream (and optional vesting) are the v5 contracts of that chain; stable.decimals must be 6; gas is "ETH" (default), "USDC" or "HYPE". */
export interface ExtraChain { id: number; name: string; rpc: string; escrow: string; agreement: string; stream: string; vesting?: string; stable: { token: string; symbol?: string; decimals?: 6 }; gas?: "ETH" | "USDC" | "HYPE" }
export type ExtraChains = Record<string, ExtraChain>;
/** Validates and registers extra chains process-wide (what `new Timotheia({ extraChains })` does). Returns the keys newly registered; throws on any invalid entry and then registers nothing. The same key with the same values is a no-op, with other values it throws. */
export function registerExtraChains(extra?: ExtraChains | null): string[];
export interface Condition { type: "time_after" | "attest" | "unless" | "veto" | "quorum" | "deal_settled" | "token_balance_gte" | "call_gte" | "call_lte"; [k: string]: any }
export interface AgreementParams { payee: string; asset?: string; amount: string; terms?: string; expiryHours?: number; conditions: Condition[]; ref?: string; idempotencyKey?: string; acceptReplay?: boolean }
export interface StreamParams { payee: string; amount?: string; amountRaw?: string | bigint; token?: string; durationDays?: number; durationSeconds?: number; startAt?: number; arbiter?: string; ref?: string; idempotencyKey?: string; acceptReplay?: boolean }
export interface SettleOptions { to: string; amountUsd?: number | string; amount?: string; asset?: string; preferredAsset?: string; constraints?: { chain?: string; payWith?: string }; terms?: string; template?: string; conditions?: Condition[]; arbiter?: string; expiryHours?: number; ref?: string; params?: Json; policy?: Json; dryRun?: boolean; approvedPlan?: Json; clients?: Record<string, { walletClient?: any; publicClient: any }>; onState?: (state: Json) => unknown }
export interface Fix { action: string; next: string; endpoint?: { method: string; path: string }; retryable: boolean }

export class Timotheia {
  constructor(o: TimotheiaOptions);
  readonly address: Hex;
  chainName: string;
  findAgreement(o?: { payee?: string; amount?: string | number; payer?: string; status?: string; limit?: number }): Promise<Json[]>;
  verifyContract(address: string, o?: VerifyOptions): Promise<VerifyResult>;
  // delivery vs payment (instant escrow)
  quote(o: Json): Promise<Json>;
  consent(o: Json): Promise<Json>;
  open(params: Json): Promise<string>;
  status(dealId: string | number, o?: { escrow?: string }): Promise<Json>;
  fund(dealId: string | number, o?: { escrow?: string }): Promise<Json>;
  waitSettled(dealId: string | number, o?: { timeoutMs?: number; everyMs?: number; escrow?: string }): Promise<Json>;
  receipt(dealId: string | number, o?: { escrow?: string }): Promise<Json>;
  // agreements
  /** Locks funds against conditions; resolves the agreement id. */
  agree(p: AgreementParams): Promise<string>;
  agreement(id: string | number): Promise<Json>;
  agreementNext(id: string | number, o?: { party?: string | null }): Promise<Json>;
  inbox(wallet?: string | null, o?: { after?: string; limit?: number }): Promise<Json>;
  attest(id: string | number, o?: { object?: boolean }): Promise<string[]>;
  object(id: string | number): Promise<string[]>;
  release(id: string | number): Promise<string>;
  refund(id: string | number): Promise<string>;
  templates(): Promise<Json>;
  /** One call for a standard deal (template name from templates()). Resolves the agreement id, or an array of ids for milestones, recurring_payment and split_payment. */
  deal(template: string, params: Json): Promise<string | string[]>;
  // vesting
  lock(o: Json): Promise<string>;
  lockStatus(lockId: string | number): Promise<Json>;
  claim(lockId: string | number, o?: Json): Promise<Json>;
  // streams
  readonly stream: { create(p: StreamParams): Promise<string>; status(id: string | number): Promise<Json> };
  /** Payout preferences: get(wallet) (verified), message({chains, nonce, issuedAt}), set({chains}) (signs with this wallet). */
  readonly payoutPrefs: { get(wallet: string, o?: Json): Promise<Json>; message(o: Json): string; set(o: Json): Promise<Json> };
  // agents and cross-chain wallet links
  agent(wallet?: string): Promise<Json>;
  linkText(o?: Json): string;
  signLink(text: string): Promise<string>;
  link(o?: Json): Promise<Json>;
  unlink(o?: Json): Promise<Json>;
  linkedWallets(wallet?: string): Promise<Json>;
  feedback(o?: { kind?: string; message?: string; block?: string; agent?: string; sdkVersion?: string; context?: Json }): Promise<Json>;
  // cross-chain
  readonly bridge: { quote(o: Json): Promise<Json>; send(quote: Json): Promise<Json>; status(id: string): Promise<Json>; wait(id: string, o?: Json): Promise<Json> };
  crossChainSettle(o: Json): Promise<Json>;
  settleCrossChain(o: Json): Promise<Json>;
  /** Say what you want (amount, who to pay, how it is released); chain, asset and bridge are decided for you. Resumable: pass the returned state to settle.resume. */
  /** Live events of one agreement as an async iterator (SSE with Last-Event-ID resume, reconnects by itself). */
  agreementEvents(id: number | string, o?: Json): AsyncGenerator<Json>;
  /** The EIP-712 settlement receipt of a settled deal, plus the recipe to recompute it from chain logs. */
  settlementReceipt(id: number | string, o?: { contract?: string }): Promise<Json>;
  /** Call BEFORE you pay or fund anything: contract check, counterparty score, lookalike flag and this SDK's pins in one verdict (clear | caution | block). */
  precheck(o?: Json, opts?: Json): Promise<Json>;
  /** Need -> request: plain words or loose JSON in, the exact ready-to-POST request out. */
  resolve(input: string | Json, o?: Json): Promise<Json>;
  /** Run any create or plan POST as a dry run: nothing is recorded; returns what would happen. */
  dryRun(path: string, body?: Json, o?: { idempotencyKey?: string }): Promise<Json>;
  readonly settle: ((o: SettleOptions) => Promise<Json>) & { resume(state: Json, o?: Json): Promise<Json> };
}
export default Timotheia;

export class TimotheiaSettleError extends Error { code: string; fix: string; retryable: boolean; toJSON(): { code: string; message: string; fix: string; retryable: boolean } }
export function toSettleError(e: unknown, code?: string, fix?: string, retryable?: boolean): TimotheiaSettleError;
export interface VerifyOptions { baseUrl?: string; fetch?: typeof fetch; online?: boolean; timeoutMs?: number }
export interface VerifyResult { official: boolean; address: string; chain: string; role?: string; generation?: string; source: string; checkedOnline: boolean; reason?: string; message?: string; server?: Json }
export function pinnedTimotheiaContracts(): Record<string, { address: string; role: string; generation: string }[]>;
export function verifyTimotheiaContract(address: string, chain?: string, o?: VerifyOptions): Promise<VerifyResult>;
export const PREFS_HOST: string;
export function payoutPrefsMessage(address: string, chains: Json[], nonce: string, issuedAt: number, version?: number, host?: string): string;
export function verifyPayoutPrefs(wallet: string, j: Json, recover?: Function, o?: { now?: number; host?: string }): Promise<Json>;
export function normalizeSettlePolicy(p?: Json): Json;
export function verifySettlePlan(plan: Json, ctx: Json): Json;
export function verifyPayeePortable(seller: string, getCode: (chain: string, address: string) => Promise<string>, chains?: string[]): Promise<Json>;
export function expectedSettlePick(o: Json): Json;
export function rejectNeedlessBridge(o: Json): void;
export function settleTermsText(st: Json): string;
export function settleTermsHash(st: Json): Hex;
export function settleStateMessage(st: Json): string;
export function verifySettleState(st: Json, o?: Json): Promise<Json>;
export function runSettleMachine(state: Json, io: Json, o?: Json): Promise<Json>;
export function resolveTimotheia(input: string | Json, o?: Json): Promise<Json>;
export function watchAgreementEvents(id: number | string, o?: Json): AsyncGenerator<Json>;
export function verifyWebhook(i: { secret: string; timestamp: string | number; body: string; signature: string; now?: number; toleranceSeconds?: number }): Promise<{ ok: boolean; reason?: "bad_input" | "bad_timestamp" | "stale" | "bad_signature" }>;
export function precheckTimotheia(o?: Json, opts?: Json): Promise<Json>;
export const TIMOTHEIA_HTTP: { readonly timeout: number; readonly retryCount: number };
export class TimotheiaSendError extends Error { code: "send_unconfirmed"; retryable: false; fix: string; chain?: string; address?: string; nonceAdvanced?: boolean | null; step?: string | null; cause?: unknown; constructor(message: string, extra?: Json); toJSON(): Json }
export function classifySendFailure(e: unknown, o?: { nonceBefore?: bigint | number | string; readNonce?: () => Promise<bigint | number | string | null | undefined> }): Promise<{ unconfirmed: boolean; nonceAdvanced: boolean | null; text: string }>;
