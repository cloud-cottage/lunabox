/**
 * 条目解析（`resolveItem`）的已知参数与取值校验。
 *
 * v0.4 起 `ppp://` 只表达“源地址”，不再承载 `qn` / `token` / `lang` / `ep` /
 * `h.*` 参数；这些参数改为**调用方显式传入的选项**，校验规则（枚举 / BCP-47 /
 * 白名单）与旧 §3.2 参数表保持一致，避免调用方把非法值悄悄带进上游。
 */
/** `qn` 枚举；其他取值 → `BAD_PARAM`（不得静默忽略）。 */
export declare const RESOLVE_QN_VALUES: readonly ["360", "480", "720", "1080", "auto"];
/** `h.<name>` 白名单；`h.cookie` / `h.authorization` / `h.host` 等不开放。 */
export declare const RESOLVE_HEADER_WHITELIST: readonly ["referer", "origin", "user-agent"];
/**
 * 写入一个已校验的解析参数。
 *
 * @throws PppError `BAD_PARAM` —— qn 不在枚举 / lang 非 BCP-47 / h.* 非白名单。
 */
export declare function applyResolveParam(params: Record<string, string>, name: string, value: string): void;
//# sourceMappingURL=resolve-params.d.ts.map