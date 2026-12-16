export type Json = Record<string, any>;
export interface SimOptions { seed?: string | number; startTime?: number; agents?: boolean; keeper?: boolean; state?: Json }
export interface Tx { from: string; to: string; value: string; data: string; chainId?: number; fn?: string }
export interface Step { name: string; transaction: Tx }
export type Behavior = "accept" | "dispute" | "timeout";
export interface AgentHandle { name: string; behavior: Behavior; evm: string; solana: string; wallet(chain?: string): string; set(b: Behavior): unknown }
export interface ChainInfo { key: string; name: string; family: "evm" | "solana"; id: number | null; isDefault: boolean; status: string; asset: string; stable: string; stableDecimals: number; gas: string; gasDecimals: number; nativePayable: boolean; unsupportedTemplates: string[] }
export class SimError extends Error { code: string; status: number; fix: Json | null; toJSON(): Json }
export class SandboxError extends Error { status: number; code?: string; fix?: Json; error?: Json }
export class SandboxTimotheia {
  constructor(o: { baseUrl?: string; fetch?: typeof fetch; address: string; chain?: string });
  address: string;
  faucet(o?: { amount?: string; gas?: string; asset?: string }): Promise<Json>;
  balances(wallet?: string): Promise<Json>;
  advance(seconds: number): Promise<Json>;
  send(tx: Tx | Step): Promise<{ transactionHash: string; status: string; events: { name: string; args: Json }[] }>;
  info(): Promise<Json>; blocks(o?: { id?: string; chain?: string }): Promise<Json>; templates(): Promise<Json>; plan(o: Json): Promise<Json>;
  agree(o: { payee: string; asset?: string; amount: string; terms?: string; expiryHours?: number; conditions: Json[]; ref?: string }): Promise<string>;
  agreement(id: string | number): Promise<Json>;
  attest(id: string | number, o?: { object?: boolean }): Promise<string[]>;
  object(id: string | number): Promise<string[]>;
  release(id: string | number): Promise<string>;
  refund(id: string | number): Promise<string>;
  feed(o?: Record<string, string>): Promise<Json>;
  deal(template: string, params: Json): Promise<string | string[]>;
  stream: { create(p: Json): Promise<string>; status(id: string | number): Promise<Json>; withdraw(id: string | number): Promise<string>; cancel(id: string | number): Promise<string>; pause(id: string | number): Promise<string>; resume(id: string | number): Promise<string> };
  open(o: { seller: string; sellToken: string; sellAmount: string; payAsset?: string; payAmount: string; deadlineHours?: number }): Promise<string>;
  status(dealId: string | number): Promise<Json>;
  fund(dealId: string | number): Promise<string>;
  rfq: { create(p: Json): Promise<Json>; list(o?: { chain?: string }): Promise<Json>; quotes(id: string | number): Promise<Json>; quote(id: string | number, p: { tokens: string; price: string }): Promise<Json>; accept(quoteId: string | number): Promise<Json>; reject(quoteId: string | number): Promise<Json> };
}
export class Sim {
  constructor(o?: SimOptions);
  s: Json; readonly now: number;
  snapshot(): Json;
  chain(key?: string): ChainInfo;
  wallet(name: string, chain?: string): string;
  faucet(o: { wallet: string; chain?: string; amount?: string; gas?: string; asset?: string }): Json;
  balance(wallet: string, chain?: string, asset?: string): string;
  balances(wallet: string, chain?: string): Json;
  setPrice(asset: string, usd: number): this;
  setBullHoldings(wallet: string, usd: number): this;
  advance(seconds: number): number;
  setTime(t: number): number;
  send(tx: Tx | Step): { transactionHash: string; status: string; events: { name: string; args: Json }[] };
  agent(name: string, o?: { behavior?: Behavior; delay?: number; quotePrice?: string | number }): AgentHandle;
  setBehavior(name: string, b: Behavior): this;
  runAgents(): number;
  keeper(): number;
  createAgreement(b: Json): Json; agreementView(chain: string, id: string | number): Json; listAgreements(q?: Json): Json; fromTemplate(b: Json): Json;
  createStream(b: Json): Json; streamView(chain: string, id: string | number): Json;
  createDeal(b: Json): Json; dealView(chain: string, id: string | number): Json;
  createRfq(b: Json, buyer: string): Json; createQuote(rfqId: string | number, b: Json, seller: string): Json; acceptQuote(quoteId: string | number, buyer?: string): Json;
  settlePlan(b: Json): Json;
  handler: (request: Request) => Promise<Response>;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  baseUrl: string;
  clock: { now(): number; advance(s: number): number; set(t: number): number };
  client(wallet: string, o?: { chain?: string }): SandboxTimotheia;
  restore(state: Json): this;
}
export function createSim(o?: SimOptions): Sim;
export function createHandler(sim: Sim, opts?: { beforeRoute?: (sim: Sim) => unknown; afterRoute?: (sim: Sim) => unknown }): (request: Request) => Promise<Response>;
export function chains(): ChainInfo[];
export function chainByKey(key: string): ChainInfo | null;
export function toolList(): { name: string; description: string; inputSchema: Json }[];
export function handleMcp(sim: Sim, message: Json, origin?: string): Promise<Json | null>;
export const START_TIME: number;
export const SANDBOX_PRICES: Record<string, number>;
export const SANDBOX_NOTE: string;
export function isEvm(a: string): boolean; export function isSol(a: string): boolean; export function familyOfAddress(a: string): "evm" | "solana" | null;
export function strictUnits(s: string, dec: number): bigint | null; export function formatUnits(raw: bigint | string, dec: number): string;
export const fees: { TIMOTHEIA_STEP_USD: number; TIMOTHEIA_STEP_BPS: number; feeBpsFor(usd: number): number; feePct(bps: number): string; discountedBps(baseBps: number, bullUsd: number): number; lockFeeUsd(valueUsd: number): number };
export function toAgreement(t: string, p: Json): Json; export function milestoneParts(total: number, n: number): string[] | null; export function multiBodies(name: string, b: Json): { label: string; bodies: Json[] } | null;
