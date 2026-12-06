import { type Hg, type HgEndpoint, type HgHostOptions } from './host.js';
import { type HppCapabilities, type HppMeta } from './loader.js';
export type IsolationMode = 'none' | 'worker';
export interface PluginEngine {
    readonly meta: HppMeta;
    readonly capabilities: HppCapabilities;
    readonly isolation: IsolationMode;
    /** the object handed to the plugin (frozen host facade, or the Worker RPC shim) */
    readonly hg: Hg;
    /** main-thread host: covers and endpoint switching always go through this */
    readonly hostHg: Hg;
    setEndpoint(endpoint: HgEndpoint | null): void;
    dispose(): void;
}
export interface CreatePluginEngineOptions {
    source: string;
    url?: string;
    isolation?: IsolationMode;
    host?: HgHostOptions;
    logger?: (message: string, detail?: unknown) => void;
}
export declare function defaultIsolation(): IsolationMode;
export declare function canIsolate(): Promise<boolean>;
export declare function createPluginEngine(options: CreatePluginEngineOptions): Promise<PluginEngine>;
//# sourceMappingURL=sandbox.d.ts.map