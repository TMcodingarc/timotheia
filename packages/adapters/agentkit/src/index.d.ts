export interface TimotheiaToolOptions { url?: string; fetch?: typeof fetch; headers?: Record<string, string>; filter?: string[] | ((tool: { name: string }) => boolean); address?: string }
export interface TimotheiaToolSpec { name: string; description: string; inputSchema: Record<string, any>; call(args?: Record<string, any>): Promise<{ isError: boolean; body: any }> }
export class TimotheiaMcpError extends Error { code: string; fix: { action: string; next: string; retryable: boolean } }
export function mcpClient(o?: { url?: string; fetch?: typeof fetch; headers?: Record<string, string> }): { url: string; initialize(): Promise<any>; listTools(): Promise<any[]>; callTool(name: string, args?: Record<string, any>): Promise<{ isError: boolean; body: any }> };
export function timotheiaToolSpecs(o?: TimotheiaToolOptions): Promise<TimotheiaToolSpec[]>;
export function jsonSchemaToZod(z: any, schema: any): any;
export function timotheiaActions(o?: TimotheiaToolOptions & { z?: any }): Promise<{ name: string; description: string; schema: any; invoke(walletProvider: any, args: Record<string, any>): Promise<string> }[]>;
/** An AgentKit action provider with every Timotheia tool. */
export function createTimotheiaActionProvider(o?: TimotheiaToolOptions & { z?: any; customActionProvider?: (actions: any[]) => any }): Promise<any>;
