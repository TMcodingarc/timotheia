export interface TimotheiaToolOptions { url?: string; fetch?: typeof fetch; headers?: Record<string, string>; filter?: string[] | ((tool: { name: string }) => boolean); address?: string }
export interface TimotheiaToolSpec { name: string; description: string; inputSchema: Record<string, any>; call(args?: Record<string, any>): Promise<{ isError: boolean; body: any }> }
export class TimotheiaMcpError extends Error { code: string; fix: { action: string; next: string; retryable: boolean } }
export function mcpClient(o?: { url?: string; fetch?: typeof fetch; headers?: Record<string, string> }): { url: string; initialize(): Promise<any>; listTools(): Promise<any[]>; callTool(name: string, args?: Record<string, any>): Promise<{ isError: boolean; body: any }> };
export function timotheiaToolSpecs(o?: TimotheiaToolOptions): Promise<TimotheiaToolSpec[]>;
/** An ElizaOS plugin ({ name, description, actions, providers, evaluators, services }) with one action per Timotheia MCP tool. */
export function createTimotheiaPlugin(o?: TimotheiaToolOptions & { name?: string }): Promise<{ name: string; description: string; actions: any[]; providers: any[]; evaluators: any[]; services: any[] }>;
export default createTimotheiaPlugin;
