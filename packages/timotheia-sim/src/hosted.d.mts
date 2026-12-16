export interface HostedKv { get(key: string): Promise<string | null>; set(key: string, value: string, ttlSeconds: number): Promise<void>; claim(key: string, value: string, ttlSeconds: number): Promise<boolean>; del(key: string): Promise<void> }
export interface HostedOptions { kv: HostedKv; limited?: (req: Request) => Promise<boolean> | boolean; ttlSeconds?: number; maxBytes?: number; now?: () => number }
export function createHostedSandbox(o: HostedOptions): (req: Request) => Promise<Response>;
