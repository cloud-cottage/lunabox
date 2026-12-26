// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 移动端扫码导入（源管理页「① 源清单」的「扫码导入」按钮）。
 *
 * 职责边界（红线）：本模块**只**负责「拿回一段文本」——扫出来的文本交给调用方
 * （Sources.tsx）走与手工粘贴**完全相同**的导入管线（ppp:// → deeplink-bus 的
 * runDeepLink（= App.handleDeepLink），https → importManifest 的 URL 分支），
 * 这里不解析清单、不发请求、不碰存储。
 *
 * 插件：`@tauri-apps/plugin-barcode-scanner`（Tauri 官方，仅 Android / iOS）。
 * API 以包内 dist-js/index.d.ts 实际导出为准（scan / cancel / checkPermissions /
 * requestPermissions / Format 枚举），用动态 import 引入——桌面端装了包也没有
 * 插件本体，把「装没装/能不能用」的失败收进 runScan() 的 unsupported 分类。
 *
 * 扫描参数（以包内类型声明为准）：`scan({ windowed: false, formats: [Format.QRCode] })`
 * —— `windowed` 缺省即 false（全屏取景），这里显式写 false 以防将来默认值漂移；
 * `formats` 只给 QR_CODE。插件 README/类型均未要求必须 windowed 才能用，
 * windowed 只是「小窗取景（webview 透明）」的可选形态。
 */

/** 扫码结果：三值——成功带文本 / 用户取消 / 失败带原因分类 */
export type ScanResult =
  | { kind: "ok"; text: string }
  | { kind: "cancelled" }
  | { kind: "error"; reason: "denied" | "error" | "unsupported" };

/**
 * 按钮可见性门：移动端（Android / iOS 家族）才显示「扫码导入」。
 * 只认 UA 正则，不做特性探测——QA 用 CDP 改 UA 即可双向验证。
 */
export function isMobileLike(): boolean {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/**
 * 扫码文本分类（纯函数）：先去首尾空白。
 * - `ppp://`（大小写不敏感）⇒ "ppp"（走深链导入管线）；
 * - `https://` ⇒ "url"（当清单 URL 导入）；
 * - 其余（含 `http://`、纯文本、空串）⇒ "invalid"。
 */
export function classifyScanned(text: string): "ppp" | "url" | "invalid" {
  const t = text.trim();
  if (/^ppp:\/\//i.test(t)) return "ppp";
  if (/^https:\/\//i.test(t)) return "url";
  return "invalid";
}

/** 权限判定：插件的 PermissionState 只有 granted 才算有权限 */
function granted(state: string): boolean {
  return state === "granted";
}

/** scan 被取消的归类：插件 cancel() 以 reject("cancelled") 结束（Android 侧原话） */
function isCancelled(e: unknown): boolean {
  return String(e).toLowerCase().includes("cancel");
}

/**
 * 跑一次扫码：权限检查/请求 → 全屏只扫 QR → 归类结果。
 * 失败分级：denied（权限被拒）/ unsupported（插件不可用、动态 import 失败）/ error（其余）。
 * 用户取消 ⇒ { kind: "cancelled" }（调用方不弹任何提示）。
 */
export async function runScan(): Promise<ScanResult> {
  type ScanFn = (options: {
    windowed: boolean;
    formats: string[];
  }) => Promise<{ content: string }>;
  type PluginModule = {
    scan: ScanFn;
    checkPermissions: () => Promise<string>;
    requestPermissions: () => Promise<string>;
    Format: { QRCode: string };
  };

  let mod: PluginModule;
  try {
    mod = (await import("@tauri-apps/plugin-barcode-scanner")) as PluginModule;
  } catch {
    // 桌面端/未装插件本体：动态 import 就会失败（包在但 invoke 不存在也算不可用）
    return { kind: "error", reason: "unsupported" };
  }
  if (typeof mod?.scan !== "function" || typeof mod?.checkPermissions !== "function") {
    return { kind: "error", reason: "unsupported" };
  }

  try {
    // 权限：先查后请求；拒绝（含请求后仍非 granted）归 denied。
    // 权限 API 本身不可用（桌面假模块等）也算 unsupported。
    if (typeof mod.requestPermissions !== "function") {
      return { kind: "error", reason: "unsupported" };
    }
    let state: string | undefined;
    try {
      state = await mod.checkPermissions();
      if (!granted(state)) {
        state = await mod.requestPermissions();
      }
    } catch (e) {
      // 权限调用本身被拒/失败：文本里带 permission 字样按 denied，否则 unsupported
      if (String(e).toLowerCase().includes("permission")) {
        return { kind: "error", reason: "denied" };
      }
      return { kind: "error", reason: "unsupported" };
    }
    if (state === undefined || !granted(state)) {
      return { kind: "error", reason: "denied" };
    }

    const scanned = await mod.scan({
      windowed: false,
      formats: [mod.Format?.QRCode ?? "QR_CODE"],
    });
    return { kind: "ok", text: scanned.content };
  } catch (e) {
    if (isCancelled(e)) return { kind: "cancelled" };
    const msg = String(e).toLowerCase();
    if (msg.includes("permission")) return { kind: "error", reason: "denied" };
    return { kind: "error", reason: "error" };
  }
}
