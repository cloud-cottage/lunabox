import { PppError } from '@ppp/core';
/**
 * 条目解析（`resolveItem`）的已知参数与取值校验。
 *
 * v0.4 起 `ppp://` 只表达“源地址”，不再承载 `qn` / `token` / `lang` / `ep` /
 * `h.*` 参数；这些参数改为**调用方显式传入的选项**，校验规则（枚举 / BCP-47 /
 * 白名单）与旧 §3.2 参数表保持一致，避免调用方把非法值悄悄带进上游。
 */
/** `qn` 枚举；其他取值 → `BAD_PARAM`（不得静默忽略）。 */
export const RESOLVE_QN_VALUES = ['360', '480', '720', '1080', 'auto'];
/** `h.<name>` 白名单；`h.cookie` / `h.authorization` / `h.host` 等不开放。 */
export const RESOLVE_HEADER_WHITELIST = ['referer', 'origin', 'user-agent'];
/** BCP-47 粗校验：`zh-CN` / `en` / `zh-Hans-CN` 通过，`zh_CN` 拒绝。 */
const BCP47_RE = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/;
function truncate(value, max = 48) {
    return value.length > max ? `${value.slice(0, max)}…` : value;
}
function badParam(detail) {
    return new PppError('BAD_PARAM', `参数非法：${detail}`, { detail });
}
/**
 * 写入一个已校验的解析参数。
 *
 * @throws PppError `BAD_PARAM` —— qn 不在枚举 / lang 非 BCP-47 / h.* 非白名单。
 */
export function applyResolveParam(params, name, value) {
    switch (name) {
        case 'qn':
            if (!RESOLVE_QN_VALUES.includes(value)) {
                throw badParam(`qn 取值非法：${truncate(value)}（仅 360/480/720/1080/auto）`);
            }
            params.qn = value;
            return;
        case 'lang':
            if (!BCP47_RE.test(value)) {
                throw badParam(`lang 不是合法的 BCP-47 语言标签：${truncate(value)}`);
            }
            params.lang = value;
            return;
        case 'token':
            // 值只进内存；禁止写日志、诊断、指标、错误 detail 与缓存键（§3.2 / §3.6.3）。
            params.token = value;
            return;
        default: {
            if (!name.startsWith('h.'))
                throw badParam(`未知参数：${truncate(name, 32)}`);
            const header = name.slice(2);
            if (!RESOLVE_HEADER_WHITELIST.includes(header)) {
                throw badParam(`h.${truncate(header, 32)} 不在白名单（仅 referer/origin/user-agent）`);
            }
            params[name] = value;
        }
    }
}
//# sourceMappingURL=resolve-params.js.map