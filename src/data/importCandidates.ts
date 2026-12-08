// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 导入地址镜像（`m=`）候选调度 —— ppp 0.3.0 契约在 0.2.x 上的「可选字段」实现。
 *
 * 三条链（各自纯函数 / 依赖注入，单测可逐条钉）：
 *   ① `buildCandidates({src, uriMirrors, docMirrors})` —— 候选列表：
 *      `[src, ...URI 声明的 mirrors]`，文档内 mirrors 由调用方按需追加（见 `docMirrorsOf`）；
 *   ② `orderByHealth(candidates, health, now)` —— 退避中的 host **沉底但不删除**
 *      （退避只能调顺序，不得跳过任何候选）；
 *   ③ `pickVerified(candidates, deps)` —— 逐候选跑**固定顺序**的全链校验：
 *      `2xx → JSON 类 content-type → 长度（0 < n ≤ 1 MiB）→ sha256 比对 → 采用`。
 *
 * 处置口径（Kevin 口径，逐条实现）：
 *  - 单候选失败只废该候选，继续下一个；**全部失败**才报错，且 detail 里列出试过的域名
 *    （按尝试顺序去重）。只有 1 个候选时行为与旧单路径逐字一致（原错原样上抛）。
 *  - `hash-mismatch` **只用于主 src 不符**（内容真被换了 ⇒ 保留「预览可显式覆盖」语义，
 *    直接返回带两组哈希的结果、不再试镜像）；备选域名不符**只记「镜像失效」并继续**，
 *    不升格成 hash-mismatch、也不阻断导入。
 *  - **任何情况下不跳过 sha256**：`deps.sha256` 是必填项，本模块没有「不算哈希就采用」的分支。
 *  - 文档内 mirrors 的已知时机：只有在**已拿到可解析 JSON** 时才知道（清单自带），
 *    因此在这一刻把它们追加到候选队尾（`[src, ...uri-mirrors]` 全部试完之后才轮到它们）。
 *
 * 不解析 `m=` 本身：URI 侧 mirrors 由 `@ppp0/core` 的 `parsePppBatchUri()` 给出
 * （0.2.x 下 `m=` 落在 `ignoredParams` ⇒ 本模块候选恒为 1 个 ⇒ 行为等同现状）。
 */
import { assertFetchableUrl } from "@ppp0/core";

/** 单候选响应体上限（与 §3.8 规则 4 同一门：0 < n ≤ 1 MiB） */
export const MAX_HASH_BODY_BYTES = 1024 * 1024;

/** 摘要展示：前 12 位十六进制（日志里「声明 vs 实测」的可比对片段） */
export function head12(hex: string): string {
  return hex.slice(0, 12);
}

/**
 * `content-type` 是否 JSON 类：`application/json` · `application/manifest+json` ·
 * 任意 `…/+json`（如 `application/ld+json`）· `text/json`；**空 content-type 一律拒**。
 */
export function isJsonContentType(raw: string | null | undefined): boolean {
  const ct = (raw ?? "").split(";")[0].trim().toLowerCase();
  if (!ct) return false;
  if (ct === "application/json" || ct === "text/json") return true;
  return ct.endsWith("+json"); // 覆盖 application/manifest+json 与一切 */+json
}

/* ---------------- ① 候选列表 ---------------- */

/** 候选来源标记：主 src / 导入地址声明的镜像 / 文档内声明的镜像 */
export type CandidateSource = "primary" | "uri-mirror" | "doc-mirror";

export type Candidate = {
  url: string;
  source: CandidateSource;
  /** hostname（小写；解析失败回落原文）——健康度 key 的 host 段 */
  host: string;
};

/** 从地址里抽 host（小写）；解析不了回落原文（健康度 key 仍然稳定） */
export function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase() || url;
  } catch {
    return url;
  }
}

export type BuildCandidatesInput = {
  /** 主 src（深链解析后的绝对地址） */
  src: string;
  /** 导入地址（`m=`）声明的镜像，按声明顺序 */
  uriMirrors?: readonly string[];
  /** 文档内（清单自带）声明的镜像，按声明顺序 */
  docMirrors?: readonly string[];
};

/**
 * 候选顺序 = `[src, ...URI mirrors, ...文档 mirrors]`；**按地址去重、先出现者优先**
 * （src 永远占第一位；同一地址既是镜像又重复声明只保留第一次）。
 * 不做 URL 合法性过滤 —— 不可 fetch 的候选在 `pickVerified` 里按 `insecure` 废掉并列出，
 * 这样「试过哪些」永远完整可见，不会被静默跳过。
 */
export function buildCandidates(input: BuildCandidatesInput): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown, source: CandidateSource): void => {
    if (typeof raw !== "string") return;
    const url = raw.trim();
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, source, host: hostOfUrl(url) });
  };
  push(input.src, "primary");
  for (const m of input.uriMirrors ?? []) push(m, "uri-mirror");
  for (const m of input.docMirrors ?? []) push(m, "doc-mirror");
  return out;
}

/**
 * 文档内 mirrors（清单自带）：顶层 `mirrors: string[]`。
 * 只收非空字符串、保持声明顺序；没有该字段 / 形态不对 ⇒ `[]`（不抛）。
 */
export function docMirrorsOf(json: unknown): string[] {
  const raw = (json as { mirrors?: unknown } | null)?.mirrors;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const url = item.trim();
    if (url) out.push(url);
  }
  return out;
}

/* ---------------- ② 健康度排序 ---------------- */

/** 只用到 `backoffUntil`（结构化类型 ⇒ 本模块不依赖健康度存储实现） */
export type HealthLike = { backoffUntil?: number };

/**
 * 按健康度调**顺序**：`backoffUntil > now` 的 host 沉底，其余保持声明顺序
 * （两部分内部都是稳定顺序）。**任何情况下都不删候选** —— 退避只是「晚点再试」。
 */
export function orderByHealth(
  candidates: readonly Candidate[],
  health?: Record<string, HealthLike | undefined> | null,
  now = 0,
): Candidate[] {
  const sinking = (c: Candidate): boolean => {
    const h = health?.[c.host];
    return typeof h?.backoffUntil === "number" && h.backoffUntil > now;
  };
  return [...candidates.filter((c) => !sinking(c)), ...candidates.filter(sinking)];
}

/* ---------------- ③ 逐候选全链校验 ---------------- */

/** 单个候选的响应（`deps.fetch` 的返回形态；字节数 / 头都原样给，判定在本模块做） */
export type CandidateResponse = {
  status: number;
  /** 原始 `content-type` 头（没有 ⇒ null） */
  contentType: string | null;
  /** `content-length` 头（没有 / 非数字 ⇒ null） */
  contentLength?: number | null;
  /** 重定向后的最终地址（出口复检用；没有 ⇒ null） */
  finalUrl?: string | null;
  /** 响应体字节；`null` = 未读（content-length 已声明超限） */
  body: ArrayBuffer | null;
};

export type PickDeps = {
  /** 声明的内容哈希（小写 64 hex）。**必填** —— 本调度器没有「不算哈希」的分支 */
  sha256: string;
  fetch: (url: string) => Promise<CandidateResponse>;
  /** 原始字节 → 小写 hex SHA-256 */
  digest: (bytes: ArrayBuffer) => Promise<string>;
  /** 时钟（健康度时间戳用），缺省 `Date.now` */
  now?: () => number;
  /** 日志出口（缺省丢弃） */
  log?: (line: string) => void;
  /** 每个候选的最终处置（供健康度记账） */
  onAttempt?: (candidate: Candidate, ok: boolean, at: number) => void;
};

/** 一个「镜像失效」记录（继续下一候选，不阻断导入） */
export type MirrorFailure = { url: string; host: string; reason: string };

export type PickSuccess = {
  ok: true;
  text: string;
  used: Candidate;
  tried: Candidate[];
  mirrorFailures: MirrorFailure[];
};

/** 主 src 哈希不符（现有语义：默认阻断、预览可显式覆盖；**不再继续试镜像**） */
export type PickHashMismatch = {
  ok: false;
  code: "hash-mismatch";
  text: string;
  mismatch: { declared: string; actual: string };
  used: Candidate;
  tried: Candidate[];
  mirrorFailures: MirrorFailure[];
};

export type PickResult = PickSuccess | PickHashMismatch;

type AttemptFailure = {
  candidate: Candidate;
  code: string;
  message: string;
};

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err);
}

function errCode(err: unknown, fallback: string): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : fallback;
}

/** 带 `code` 的错（与 deeplink 的 `linkError` 同构；调用方 `codeOf()` 直接吃得下） */
function codedError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

/** 文本解码（失败关闭：非法 UTF-8 ⇒ `bad-payload`，与旧管线同一码 / 同一句） */
function decodeUtf8(buf: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw codedError("bad-payload", "不是合法 UTF-8");
  }
}

/** 候选能不能 fetch（与 src 同一出口口径：https、无 userinfo、非字面 IP / 回环 / 内网） */
function isFetchable(url: string): boolean {
  try {
    assertFetchableUrl(url, { allowIpLiterals: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * 逐个候选跑全链校验，采用**第一个通过全部校验**的候选。
 *
 * 校验顺序固定：`2xx → JSON 类 content-type → 0 < n ≤ 1 MiB → sha256 → 采用`。
 * 任一候选失败只废该候选；镜像 sha256 不符 ⇒ 记「镜像失效」并继续；
 * 主 src sha256 不符 ⇒ 直接返回 `{ok:false, code:"hash-mismatch", mismatch}`（现有语义）。
 * 全部失败 ⇒ 抛带 `code` 的错；候选数 > 1 时 detail 里列出试过的域名（按尝试顺序去重），
 * 只有 1 个候选时原错原样上抛（与旧单路径逐字一致）。
 */
export async function pickVerified(
  candidates: readonly Candidate[],
  deps: PickDeps,
): Promise<PickResult> {
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? (() => Date.now());
  const declared = deps.sha256;
  if (candidates.length === 0) throw codedError("malformed", "没有可用候选");

  const queue: Candidate[] = [...candidates];
  const seen = new Set(queue.map((c) => c.url));
  const tried: Candidate[] = [];
  const mirrorFailures: MirrorFailure[] = [];
  const failures: AttemptFailure[] = [];

  /** 文档内 mirrors 追加到**队尾**（`[src, ...uri-mirrors]` 全试完才轮到它们） */
  const appendDocMirrors = (text: string): void => {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return; // 拿不到可解析 JSON ⇒ 文档 mirrors 无从得知（不是错误）
    }
    for (const url of docMirrorsOf(json)) {
      if (seen.has(url)) continue;
      seen.add(url);
      queue.push({ url, source: "doc-mirror", host: hostOfUrl(url) });
      log(`文档声明镜像：${url}（追加到候选队尾）`);
    }
  };

  const fail = (candidate: Candidate, code: string, message: string): void => {
    failures.push({ candidate, code, message });
    deps.onAttempt?.(candidate, false, now());
  };

  for (let i = 0; i < queue.length; i += 1) {
    const candidate = queue[i];
    tried.push(candidate);

    // 出口口径先过：非 https / 带 userinfo / 字面 IP 一律不抓（按 insecure 废掉该候选）
    if (!isFetchable(candidate.url)) {
      fail(candidate, "insecure", `不可抓取的候选地址：${candidate.url}`);
      log(`${candidate.host} → insecure（不可抓取的候选地址），继续下一候选`);
      continue;
    }

    let resp: CandidateResponse;
    try {
      resp = await deps.fetch(candidate.url);
    } catch (err) {
      const code = errCode(err, "upstream-error");
      const message = messageOf(err);
      log(
        code === "upstream-error"
          ? `响应不可用（${message}）→ upstream-error，不参与哈希校验`
          : `${candidate.host} → ${code}（${message}）`,
      );
      fail(candidate, code, message);
      continue;
    }

    // —— 三门：2xx → JSON 类 content-type → 0 < 体 ≤ 1 MiB ——
    const ctRaw = (resp.contentType ?? "").trim();
    const ctName = ctRaw ? ctRaw.split(";")[0].trim().toLowerCase() : "";
    const declaredLen =
      typeof resp.contentLength === "number" ? resp.contentLength : Number.NaN;
    let body = resp.body;
    let bytes: number;
    let sizeLabel: string;
    if (Number.isFinite(declaredLen) && declaredLen > MAX_HASH_BODY_BYTES) {
      bytes = declaredLen; // 已声明超限 ⇒ 不必真读，直接按 1 MiB 门判失败
      sizeLabel = `${declaredLen}B`;
      body = null;
    } else {
      bytes = body ? body.byteLength : 0;
      sizeLabel = `${bytes}B`;
    }

    const detail = `HTTP ${resp.status} / ${ctName || "(空)"} / ${sizeLabel}`;
    const problems: string[] = [];
    if (resp.status < 200 || resp.status >= 300) problems.push(`HTTP ${resp.status}`);
    if (!isJsonContentType(ctRaw)) problems.push(ctName || "(空)");
    if (bytes <= 0 || bytes > MAX_HASH_BODY_BYTES) problems.push(sizeLabel);
    if (problems.length > 0 || !body) {
      log(`响应不可用（${detail}）→ upstream-error，不参与哈希校验`);
      fail(candidate, "upstream-error", detail);
      continue;
    }

    // 重定向后的最终地址按同一出口口径复检（https-only / 无 userinfo / 非 IP·内网）
    if (resp.finalUrl) {
      try {
        assertFetchableUrl(resp.finalUrl, { allowIpLiterals: false });
      } catch {
        log(`${candidate.host} → insecure（被重定向到 ${resp.finalUrl}），继续下一候选`);
        fail(candidate, "insecure", `被重定向到 ${resp.finalUrl}`);
        continue;
      }
    }

    // 三门都过 ⇒ 才对原始字节算哈希（任何情况下都不跳过这一步）
    let actual: string;
    try {
      actual = await deps.digest(body);
    } catch (err) {
      log(
        `哈希校验：无法计算 SHA-256（${messageOf(err)}）→ 拒绝导入（hash-mismatch）`,
      );
      fail(candidate, "hash-mismatch", "无法计算 SHA-256");
      continue;
    }

    if (actual !== declared) {
      if (candidate.source !== "primary") {
        // 备选域名不符 ⇒ 只记「该镜像失效」并继续（不升格成 hash-mismatch、不阻断导入）
        const reason = "sha256 不符（镜像失效）";
        log(
          `哈希校验：声明 ${head12(declared)}… vs 实测 ${head12(actual)}… → 镜像失效（${candidate.host}），继续下一候选`,
        );
        mirrorFailures.push({ url: candidate.url, host: candidate.host, reason });
        fail(candidate, "mirror-mismatch", reason);
        try {
          appendDocMirrors(decodeUtf8(body));
        } catch {
          /* 不是合法 UTF-8 ⇒ 也拿不到文档 mirrors，直接继续 */
        }
        continue;
      }
      // 主 src 不符：内容真被换了 ⇒ 现有语义（默认阻断 + 预览显式覆盖），不再试镜像
      log(
        `哈希校验：声明 ${head12(declared)}… vs 实测 ${head12(actual)}… → 不匹配，默认阻断（hash-mismatch），可在预览中显式覆盖`,
      );
      deps.onAttempt?.(candidate, false, now());
      return {
        ok: false,
        code: "hash-mismatch",
        text: decodeUtf8(body),
        mismatch: { declared, actual },
        used: candidate,
        tried,
        mirrorFailures,
      };
    }

    log(`哈希校验通过：声明 ${head12(declared)}… vs 实测 ${head12(actual)}… → 一致`);
    let text: string;
    try {
      text = decodeUtf8(body);
    } catch (err) {
      fail(candidate, "bad-payload", messageOf(err));
      continue;
    }
    deps.onAttempt?.(candidate, true, now());
    return { ok: true, text, used: candidate, tried, mirrorFailures };
  }

  // —— 全部失败 ——
  const last = failures[failures.length - 1];
  const codes = new Set(failures.map((f) => f.code));
  const single = candidates.length === 1;
  const hosts = Array.from(new Set(tried.map((c) => c.host)));
  const code = single
    ? last.code
    : codes.size === 1
      ? last.code
      : "upstream-error";
  const detail = single
    ? last.message
    : `全部候选均失败（已试：${hosts.join("、")}）`;
  if (!single) {
    log(
      `候选全部失败（已试：${hosts.join("、")}）→ ${code}；逐次原因：` +
        failures.map((f) => `${f.candidate.host}：${f.code}`).join("、"),
    );
  }
  throw codedError(code, detail);
}
