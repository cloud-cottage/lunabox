/** 本机源列表（UI-1 用 fixture 演示数据；真实源表在 UI-2 接 PPP Runtime）。 */

export type SourceEntry = {
  peerId: string;
  name: string;
  demo: boolean;
};

const KEY = "flow.sources";

export const DEMO_SOURCE: SourceEntry = {
  peerId: "demo-peer-local",
  name: "演示源（本机静态）",
  demo: true,
};

export function loadSources(): SourceEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (s): s is SourceEntry =>
        typeof s === "object" &&
        s !== null &&
        typeof (s as SourceEntry).peerId === "string" &&
        typeof (s as SourceEntry).name === "string",
    );
  } catch {
    return [];
  }
}

export function saveSources(list: SourceEntry[]): void {
  localStorage.setItem(KEY, JSON.stringify(list));
}
