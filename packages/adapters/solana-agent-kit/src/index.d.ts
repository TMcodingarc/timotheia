export interface TimotheiaToolOptions { url?: string; fetch?: typeof fetch; headers?: Record<string, string>; filter?: string[] | ((tool: { name: string }) => boolean); address?: string }
export class TimotheiaMcpError extends Error { code: string; fix: { action: string; next: string; retryable: boolean } }
export function mcpClient(o?: { url?: string; fetch?: typeof fetch; headers?: Record<string, string> }): { url: string; initialize(): Promise<any>; listTools(): Promise<any[]>; callTool(name: string, args?: Record<string, any>): Promise<{ isError: boolean; body: any }> };
export function timotheiaToolSpecs(o?: TimotheiaToolOptions): Promise<any[]>;
export function previewSteps(body: any): string[];
export function jsonSchemaToZod(z: any, schema: any): any;
export interface TimotheiaPlugin { name: string; methods: Record<string, (agent: any, args?: Record<string, any>) => Promise<any>>; actions: { name: string; similes: string[]; description: string; examples: any[]; schema: any; handler: (agent: any, input: Record<string, any>) => Promise<any> }[]; initialize(agent?: any): void }
export function createTimotheiaPlugin(o?: TimotheiaToolOptions & { name?: string; z?: any }): Promise<TimotheiaPlugin>;
