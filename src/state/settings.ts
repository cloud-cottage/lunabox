/**
 * 每行卡片数设置（`flow.gridCols`：auto|4|5|6|7|8，默认 auto）。
 * 设置页的 UI 在 UI-3b 接线；本文件只负责读写与校验，分类/搜索两页的网格与横滑预览共用。
 * 手动值优先于断点（页面侧直接写 data-cols，CSS 里手动档位的选择器覆盖 auto 档）。
 */

export type GridCols = "auto" | "4" | "5" | "6" | "7" | "8";

export const GRID_COLS_KEY = "flow.gridCols";

const VALID: readonly string[] = ["auto", "4", "5", "6", "7", "8"];

export function loadGridCols(): GridCols {
  try {
    const raw = localStorage.getItem(GRID_COLS_KEY);
    if (raw !== null && VALID.includes(raw)) return raw as GridCols;
  } catch {
    /* 存储不可用（隐私模式等）：回落默认值 */
  }
  return "auto";
}

export function saveGridCols(value: GridCols): void {
  try {
    localStorage.setItem(GRID_COLS_KEY, VALID.includes(value) ? value : "auto");
  } catch {
    /* 同上：静默降级 */
  }
}
