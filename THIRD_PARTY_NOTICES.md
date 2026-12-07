# 第三方组件声明（Third-Party Notices）

本仓库自身代码以 **AGPL-3.0-only** 许可（见 `LICENSE`）。以下列出以其他许可引入的第三方内容。

## Material Symbols

- **来源**：Google Material Symbols（Outlined，weight 400），官方 path 数据取自
  [`@material-symbols/svg-400`](https://www.npmjs.com/package/@material-symbols/svg-400) /
  [Google Fonts Icons](https://fonts.google.com/icons)。
- **版权**：Copyright Google LLC
- **许可证**：Apache License, Version 2.0 — <https://www.apache.org/licenses/LICENSE-2.0>
- **使用方式**：以**内联 SVG path 数据**形式使用于 `src/icons.tsx`（32 个图标函数）。
  本项目**未引入任何字体文件**（无 woff/woff2/ttf，无 `@font-face`，无 CDN / 外链字体请求），
  仅将官方图标的 path `d` 数据内联进源码，由浏览器按 `viewBox="0 0 24 24"` 渲染；
  图标的尺寸与颜色由本项目自身的 CSS 控制（`svg` 的 `width`/`height`/`color`）。
- **不修改 path 数据**：内联的 path `d` 数据逐字保留官方原始数据，未做任何改写、
  裁剪或重新设计。官方 path 基于 960 网格（`viewBox="0 -960 960 960"`），
  `src/icons.tsx` 通过统一的 SVG 坐标变换（`translate(0 24) scale(0.025)`）
  将其映射到 `viewBox="0 0 24 24"` 视图 —— 该变换只作用于坐标系，不改变 path 数据本身。

Apache License 2.0 要求保留版权、许可与声明文件；上述内容即为相应声明。
