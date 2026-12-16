import type { Sim } from "./index.mjs";
export function serve(o?: { port?: number; host?: string; sim?: Sim }): Promise<{ server: import("node:http").Server; sim: Sim; port: number; url: string; close(): Promise<void> }>;
