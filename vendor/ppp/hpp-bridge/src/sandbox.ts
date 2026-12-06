import { PppError } from '@ppp/core';
import { bytesToBase64, utf8Encode } from './bytes.js';
import { createHgHost, freezeHg, HgPluginError, type Hg, type HgEndpoint, type HgHostOptions } from './host.js';
import { loadPluginFromSource, type HppCapabilities, type HppContext, type HppMeta } from './loader.js';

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

const DEFAULT_ISOLATION: IsolationMode =
  typeof window !== 'undefined' && typeof (globalThis as { Worker?: unknown }).Worker === 'function' ? 'worker' : 'none';

export function defaultIsolation(): IsolationMode {
  return DEFAULT_ISOLATION;
}

// ───────────────────────────── local (same-realm) mode ─────────────────────────────

async function createLocalEngine(options: CreatePluginEngineOptions): Promise<PluginEngine> {
  const hostHg = createHgHost(options.host ?? {});
  const injected = freezeHg(hostHg);
  const module = await loadPluginFromSource(options.source, {
    url: options.url,
    warn: options.logger ? (message) => options.logger!(message) : undefined,
  });
  const capabilities = module.default(injected);
  return {
    meta: module.meta,
    capabilities,
    isolation: 'none',
    hg: injected,
    hostHg,
    setEndpoint(endpoint) {
      hostHg.endpoint.current = endpoint;
    },
    dispose() {
      /* nothing to tear down */
    },
  };
}

// ───────────────────────────── Worker (isolated realm) ─────────────────────────────

/**
 * The bootstrap runs inside the Worker. It has no reference to the host module graph:
 * the plugin is imported from a Blob/data URL, `hg` is a frozen RPC shim, and every
 * network byte still flows through the host's `createHgHost` (egress policy applies).
 */
const WORKER_BOOTSTRAP = String.raw`
'use strict';
var endpointState = { current: null };
var plugin = null;
var seq = 0;
var pending = new Map();
var CAP_METHODS = {
  endpoints: ['list'],
  home: ['getSections', 'listSection'],
  feed: ['list'],
  catalog: ['getCategories', 'list'],
  search: ['search'],
  media: ['getDetail', 'resolvePlayback'],
  comments: ['list'],
};

function getPort() {
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof self.addEventListener === 'function') {
    return {
      post: function (msg) { self.postMessage(msg); },
      on: function (fn) { self.addEventListener('message', function (event) { fn(event.data); }); },
    };
  }
  var wt = require('node:worker_threads');
  return {
    post: function (msg) { wt.parentPort.postMessage(msg); },
    on: function (fn) { wt.parentPort.on('message', fn); },
  };
}
var port = getPort();

function isNode() {
  return typeof process !== 'undefined' && !!(process.versions && process.versions.node);
}
function utf8Encode(value) {
  return new TextEncoder().encode(String(value));
}
function base64Encode(value) {
  var bytes = typeof value === 'string' ? utf8Encode(value) : value;
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  var binary = '';
  for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function rpc(op, args) {
  var id = 'hg-' + (++seq);
  return new Promise(function (resolve, reject) {
    pending.set(id, { resolve: resolve, reject: reject });
    port.post({ type: 'hg', id: id, op: op, args: args });
  });
}

function sanitizeRequest(request) {
  if (!request || typeof request !== 'object') return request;
  var out = {};
  for (var key in request) {
    if (!Object.prototype.hasOwnProperty.call(request, key)) continue;
    // AbortSignal 不可跨 realm 结构化克隆（浏览器抛 DataCloneError，Node 克隆后
    // 丢失方法）。宿主侧仍持有自己的 AbortController 与 timeoutMs，故直接剥离。
    if (key === 'signal') continue;
    if (typeof request[key] === 'function') continue;
    out[key] = request[key];
  }
  return out;
}

var hg = Object.freeze({
  http: Object.freeze({ fetch: function (request) { return rpc('http.fetch', [sanitizeRequest(request)]); } }),
  storage: Object.freeze({
    get: function (key) { return rpc('storage.get', [key]); },
    set: function (key, value, options) { return rpc('storage.set', [key, value, options]); },
    remove: function (key) { return rpc('storage.remove', [key]); },
  }),
  codec: Object.freeze({ utf8Encode: utf8Encode, base64Encode: base64Encode }),
  endpoint: Object.freeze({ get current() { return endpointState.current; } }),
  PluginError: (function () {
    function PluginError(code, message) {
      var error = Error.call(this, message);
      this.message = message;
      this.name = 'PluginError';
      this.code = code;
      if (error.stack) this.stack = error.stack;
    }
    PluginError.prototype = Object.create(Error.prototype);
    PluginError.prototype.constructor = PluginError;
    return PluginError;
  })(),
});

function ctxFor(deadline) {
  var controller = new AbortController();
  return { requestId: 'ppp-w' + (++seq), deadline: typeof deadline === 'number' ? deadline : null, signal: controller.signal };
}

function serializeError(error) {
  var candidate = error || {};
  return {
    name: typeof candidate.name === 'string' ? candidate.name : 'Error',
    message: typeof candidate.message === 'string' ? candidate.message : String(error),
    code: typeof candidate.code === 'string' ? candidate.code : undefined,
  };
}
function reviveError(payload) {
  var error = new Error(payload && payload.message ? payload.message : 'worker error');
  if (payload && payload.code) error.code = payload.code;
  if (payload && payload.name) error.name = payload.name;
  return error;
}

async function loadModule(source) {
  var url;
  var revoke = false;
  if (isNode()) {
    url = 'data:text/javascript;base64,' + base64Encode(utf8Encode(source));
  } else {
    url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    revoke = true;
  }
  try {
    return await import(url);
  } finally {
    if (revoke) URL.revokeObjectURL(url);
  }
}

async function handleInit(msg) {
  try {
    // A worker still has fetch/XHR on its global; remove them so the plugin's only
    // network path is the hg RPC shim (best effort — documented as capability narrowing).
    // Node workers have no self, so the same narrowing must target globalThis there.
    try {
      var scope = typeof self !== 'undefined' ? self : globalThis;
      delete scope.fetch;
      delete scope.XMLHttpRequest;
      delete scope.importScripts;
    } catch (ignored) {}
    var mod = await loadModule(msg.source);
    plugin = mod.default(hg);
    var available = {};
    Object.keys(CAP_METHODS).forEach(function (capability) {
      available[capability] = CAP_METHODS[capability].filter(function (method) {
        return plugin && plugin[capability] && typeof plugin[capability][method] === 'function';
      });
    });
    port.post({ type: 'ready', meta: mod.meta, capabilities: available });
  } catch (error) {
    port.post({ type: 'init-error', error: serializeError(error) });
  }
}

async function handleCall(msg) {
  try {
    var namespace = plugin && plugin[msg.capability];
    var fn = namespace && namespace[msg.method];
    if (typeof fn !== 'function') {
      var missing = new Error('plugin 缺少能力 ' + msg.capability + '.' + msg.method);
      missing.code = 'UNSUPPORTED';
      throw missing;
    }
    var value = await fn(msg.params, ctxFor(msg.deadline));
    port.post({ type: 'result', id: msg.id, value: value });
  } catch (error) {
    port.post({ type: 'error', id: msg.id, error: serializeError(error) });
  }
}

port.on(function (msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'init') { void handleInit(msg); return; }
  if (msg.type === 'call') { void handleCall(msg); return; }
  if (msg.type === 'endpoint') { endpointState.current = msg.current || null; return; }
  if (msg.type === 'dispose') { try { if (typeof self !== 'undefined' && self.close) self.close(); } catch (ignored) {} return; }
  if (msg.type === 'hg-result') {
    var entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(reviveError(msg.error));
    else entry.resolve(msg.value);
  }
});
`;

interface PortLike {
  post(message: unknown): void;
  onMessage(handler: (message: any) => void): void;
  onError(handler: (error: unknown) => void): void;
  terminate(): void;
}

async function createPort(): Promise<PortLike> {
  const g = globalThis as { Worker?: new (url: string | URL, options?: { type?: string }) => any; Blob?: typeof Blob; URL?: typeof URL };
  if (typeof g.Worker === 'function' && typeof g.Blob === 'function' && typeof g.URL === 'function') {
    const blobUrl = g.URL.createObjectURL(new g.Blob([WORKER_BOOTSTRAP], { type: 'text/javascript' }));
    let worker: any;
    try {
      worker = new g.Worker(blobUrl);
    } finally {
      g.URL.revokeObjectURL(blobUrl);
    }
    return {
      post: (message) => worker.postMessage(message),
      onMessage: (handler) => worker.addEventListener('message', (event: MessageEvent) => handler(event.data)),
      onError: (handler) => worker.addEventListener('error', (event: ErrorEvent) => handler(event.error ?? event.message)),
      terminate: () => worker.terminate(),
    };
  }
  // Node: worker_threads eval worker (same RPC protocol, separate realm/global).
  // The specifier is kept in a variable so browser bundlers don't try to resolve it.
  const nodeWorkerThreads = 'node:worker_threads';
  const { Worker } = (await import(/* @vite-ignore */ nodeWorkerThreads)) as typeof import('node:worker_threads');
  const worker = new Worker(WORKER_BOOTSTRAP, { eval: true });
  return {
    post: (message) => worker.postMessage(message),
    onMessage: (handler) => worker.on('message', handler),
    onError: (handler) => worker.on('error', handler),
    terminate: () => void worker.terminate(),
  };
}

export async function canIsolate(): Promise<boolean> {
  try {
    await createPort().then((port) => port.terminate());
    return true;
  } catch {
    return false;
  }
}

function buildCapabilities(
  descriptor: Record<string, string[]>,
  invoke: (capability: string, method: string, params: unknown, ctx: HppContext) => Promise<unknown>,
): HppCapabilities {
  const capabilities: Record<string, Record<string, unknown>> = {};
  for (const [capability, methods] of Object.entries(descriptor)) {
    const namespace: Record<string, unknown> = {};
    for (const method of methods) {
      namespace[method] = (params: unknown, ctx: HppContext) => invoke(capability, method, params, ctx);
    }
    if (Object.keys(namespace).length) capabilities[capability] = namespace;
  }
  return capabilities as HppCapabilities;
}

async function createWorkerEngine(options: CreatePluginEngineOptions): Promise<PluginEngine> {
  const logger = options.logger;
  const hostHg = createHgHost(options.host ?? {});
  const port = await createPort();
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void; timer: ReturnType<typeof setTimeout> | null }
  >();
  let seq = 0;
  let disposed = false;
  const terminate = () => {
    if (disposed) return;
    disposed = true;
    port.terminate();
  };

  const onMessage = (message: any) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'hg') {
      void handleHg(message);
      return;
    }
    const entry = message.id ? pending.get(message.id) : undefined;
    if (!entry) return;
    pending.delete(message.id);
    if (entry.timer) clearTimeout(entry.timer);
    if (message.type === 'error') entry.reject(reviveHostError(message.error));
    else entry.resolve(message.value);
  };

  const handleHg = async (message: { id: string; op: string; args: unknown[] }) => {
    try {
      const [first, second, third] = message.args ?? [];
      let value: unknown;
      if (message.op === 'http.fetch') value = await hostHg.http.fetch(first as never);
      else if (message.op === 'storage.get') value = await hostHg.storage.get(first as string);
      else if (message.op === 'storage.set') value = await hostHg.storage.set(first as string, second, third as never);
      else if (message.op === 'storage.remove') value = await hostHg.storage.remove(first as string);
      else if (message.op === 'log') {
        logger?.(String(first), second);
        value = null;
      } else {
        throw new PppError('UNSUPPORTED', `未知的 hg 调用：${message.op}`);
      }
      port.post({ type: 'hg-result', id: message.id, value });
    } catch (error) {
      port.post({ type: 'hg-result', id: message.id, error: serializeHostError(error) });
    }
  };

  port.onMessage(onMessage);
  port.onError((error) => {
    for (const [, entry] of pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new PppError('UPSTREAM_ERROR', `Worker 崩溃：${String((error as Error)?.message ?? error)}`));
    }
    pending.clear();
  });

  const ready = new Promise<{ meta: HppMeta; capabilities: Record<string, string[]> }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PppError('TIMEOUT', 'Worker 加载插件超时')), 10_000);
    const listener = (message: any) => {
      if (message?.type === 'ready') {
        clearTimeout(timer);
        resolve({ meta: message.meta as HppMeta, capabilities: message.capabilities ?? {} });
      } else if (message?.type === 'init-error') {
        clearTimeout(timer);
        reject(reviveHostError(message.error));
      }
    };
    port.onMessage(listener);
    port.post({ type: 'init', source: options.source, url: options.url });
  });

  let handshake: { meta: HppMeta; capabilities: Record<string, string[]> };
  try {
    handshake = await ready;
  } catch (error) {
    terminate();
    throw error instanceof PppError ? error : new PppError('UNSUPPORTED', `Worker 隔离初始化失败：${String(error)}`);
  }
  const shimEndpoint: { current: HgEndpoint | null } = { current: hostHg.endpoint.current };

  const invoke = (capability: string, method: string, params: unknown, ctx: HppContext): Promise<unknown> => {
    if (disposed) return Promise.reject(new PppError('CANCELLED', '插件已卸载'));
    const id = `c-${++seq}`;
    const payload = { type: 'call', id, capability, method, params, deadline: ctx.deadline };
    return new Promise((resolve, reject) => {
      const remaining = ctx.deadline === null ? 30_000 : Math.max(0, ctx.deadline - Date.now()) + 250;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new PppError('TIMEOUT', `Worker 调用超时（${capability}.${method}）`));
      }, remaining);
      pending.set(id, { resolve, reject, timer });
      port.post(payload);
    });
  };

  return {
    meta: handshake.meta,
    capabilities: buildCapabilities(handshake.capabilities, invoke),
    isolation: 'worker',
    hg: createWorkerHgShim(port, shimEndpoint),
    hostHg,
    setEndpoint(endpoint) {
      hostHg.endpoint.current = endpoint;
      shimEndpoint.current = endpoint;
      if (!disposed) port.post({ type: 'endpoint', current: endpoint });
    },
    dispose() {
      terminate();
    },
  };
}

/** The host-side view of the Worker shim (useful for inspection, never injected into the plugin). */
function createWorkerHgShim(port: PortLike, endpointState: { current: HgEndpoint | null }): Hg {
  const call = (op: string, args: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      const id = `direct-${Math.random().toString(36).slice(2)}`;
      const listener = (message: any) => {
        if (message?.type === 'hg-result' && message.id === id) {
          message.error ? reject(reviveHostError(message.error)) : resolve(message.value);
        }
      };
      port.onMessage(listener);
      port.post({ type: 'hg', id, op, args });
    });
  return freezeHg({
    http: { fetch: (request) => call('http.fetch', [request]) as Promise<never> },
    storage: {
      get: (key) => call('storage.get', [key]),
      set: (key, value, options) => call('storage.set', [key, value, options]) as Promise<void>,
      remove: (key) => call('storage.remove', [key]) as Promise<void>,
    },
    codec: {
      utf8Encode: (value: string) => utf8Encode(value),
      base64Encode: (value: string | Uint8Array) => bytesToBase64(typeof value === 'string' ? utf8Encode(value) : value),
    },
    endpoint: endpointState,
    PluginError: HgPluginError,
  } as Hg);
}

function serializeHostError(error: unknown): { name: string; message: string; code?: string } {
  const candidate = error as { name?: string; message?: string; code?: string } | null;
  return {
    name: candidate?.name ?? 'Error',
    message: candidate?.message ?? String(error),
    code: typeof candidate?.code === 'string' ? candidate.code : undefined,
  };
}

function reviveHostError(payload: { name?: string; message?: string; code?: string } | undefined): PppError {
  const code = payload?.code ?? 'UPSTREAM_ERROR';
  const error = new PppError(code, payload?.message ?? '插件调用失败');
  return error;
}

export async function createPluginEngine(options: CreatePluginEngineOptions): Promise<PluginEngine> {
  const mode = options.isolation ?? DEFAULT_ISOLATION;
  if (mode === 'none') return createLocalEngine(options);
  try {
    return await createWorkerEngine(options);
  } catch (error) {
    // Never fail open silently: a requested isolation that cannot start is an error.
    if (options.isolation === 'worker') throw error;
    options.logger?.('Worker 隔离不可用，已回退到同 realm 加载（不推荐）', error);
    return createLocalEngine(options);
  }
}
