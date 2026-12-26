// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 图标：Google Material Symbols（Outlined，weight 400）官方 path 数据。
 *
 * path 数据来自 Google Material Symbols（Apache-2.0，Copyright Google LLC），
 * 以内联 SVG 形式使用，不引入字体文件、不引用任何外链 —— 许可与使用说明见
 * 仓根 THIRD_PARTY_NOTICES.md。官方 path 位于 960 网格（viewBox "0 -960 960 960"），
 * 由 glyph() 统一做坐标系映射到 24 视图（x' = x/40、y' = y/40 + 24），
 * path 的 d 数据保持官方原样、不作修改。
 * 尺寸/颜色继续由 CSS 控制（svg 的 width/height/color），此处不写 width/height。
 */

type IconProps = { className?: string };

const base = {
  viewBox: "0 0 24 24",
  fill: "currentColor",
  "aria-hidden": true as const,
};

/** 960 官方网格 → 24 视图的统一坐标映射（只变换坐标系，不改 path 数据） */
const FIT = "translate(0 24) scale(0.025)";

function glyph(paths: string | string[], className?: string) {
  const ds = Array.isArray(paths) ? paths : [paths];
  return (
    <svg {...base} className={className}>
      {ds.map((d, i) => (
        <path key={i} d={d} transform={FIT} />
      ))}
    </svg>
  );
}

/** 首页（Material Symbols: `home`） */
export function IconHome({ className }: IconProps) {
  return glyph("M220-180h150v-250h220v250h150v-390L480-765 220-570v390Zm-60 60v-480l320-240 320 240v480H530v-250H430v250H160Zm320-353Z", className);
}

/** 网格（分类角标 / 选集）（Material Symbols: `grid_view`） */
export function IconGrid({ className }: IconProps) {
  return glyph("M120-510v-330h330v330H120Zm0 390v-330h330v330H120Zm390-390v-330h330v330H510Zm0 390v-330h330v330H510ZM180-570h210v-210H180v210Zm390 0h210v-210H570v210Zm0 390h210v-210H570v210Zm-390 0h210v-210H180v210Zm390-390Zm0 180Zm-180 0Zm0-180Z", className);
}

/** 媒体源管理（Material Symbols: `storage`） */
export function IconSource({ className }: IconProps) {
  return glyph("M120-160v-148h720v148H120Zm60-38h72v-72h-72v72Zm-60-454v-148h720v148H120Zm60-38h72v-72h-72v72Zm-60 284v-148h720v148H120Zm60-38h72v-72h-72v72Z", className);
}

/** 设置（Material Symbols: `settings`） */
export function IconGear({ className }: IconProps) {
  return glyph("m388-80-20-126q-19-7-40-19t-37-25l-118 54-93-164 108-79q-2-9-2.5-20.5T185-480q0-9 .5-20.5T188-521L80-600l93-164 118 54q16-13 37-25t40-18l20-127h184l20 126q19 7 40.5 18.5T669-710l118-54 93 164-108 77q2 10 2.5 21.5t.5 21.5q0 10-.5 21t-2.5 21l108 78-93 164-118-54q-16 13-36.5 25.5T592-206L572-80H388Zm48-60h88l14-112q33-8 62.5-25t53.5-41l106 46 40-72-94-69q4-17 6.5-33.5T715-480q0-17-2-33.5t-7-33.5l94-69-40-72-106 46q-23-26-52-43.5T538-708l-14-112h-88l-14 112q-34 7-63.5 24T306-642l-106-46-40 72 94 69q-4 17-6.5 33.5T245-480q0 17 2.5 33.5T254-413l-94 69 40 72 106-46q24 24 53.5 41t62.5 25l14 112Zm44-210q54 0 92-38t38-92q0-54-38-92t-92-38q-54 0-92 38t-38 92q0 54 38 92t92 38Zm0-130Z", className);
}

/** 收藏 / 我的片库（Material Symbols: `bookmark`） */
export function IconBookmark({ className }: IconProps) {
  return glyph("M200-120v-665q0-24 18-42t42-18h440q24 0 42 18t18 42v665L480-240 200-120Zm60-91 220-93 220 93v-574H260v574Zm0-574h440-440Z", className);
}

/** 搜索（Material Symbols: `search`） */
export function IconSearch({ className }: IconProps) {
  return glyph("M796-121 533-384q-30 26-70 40.5T378-329q-108 0-183-75t-75-181q0-106 75-181t182-75q106 0 180.5 75T632-585q0 43-14 83t-42 75l264 262-44 44ZM377-389q81 0 138-57.5T572-585q0-81-57-138.5T377-781q-82 0-139.5 57.5T180-585q0 81 57.5 138.5T377-389Z", className);
}

/** 左向 chevron（Material 无 chevron_up/down，见报告）（Material Symbols: `chevron_left`） */
export function IconChevronLeft({ className }: IconProps) {
  return glyph("M561-240 320-481l241-241 43 43-198 198 198 198-43 43Z", className);
}

/** 右向 chevron（Material Symbols: `chevron_right`） */
export function IconChevronRight({ className }: IconProps) {
  return glyph("M530-481 332-679l43-43 241 241-241 241-43-43 198-198Z", className);
}

/** 上一步 / 上一条（Material Symbols: `keyboard_arrow_up`） */
export function IconChevronUp({ className }: IconProps) {
  return glyph("M480-554 283-357l-43-43 240-240 240 240-43 43-197-197Z", className);
}

/** 下一步 / 下一条（源管理下拉）（Material Symbols: `keyboard_arrow_down`） */
export function IconChevronDown({ className }: IconProps) {
  return glyph("M480-344 240-584l43-43 197 197 197-197 43 43-240 240Z", className);
}

/** 播放（Material Symbols: `play_arrow`） */
export function IconPlay({ className }: IconProps) {
  return glyph("M320-203v-560l440 280-440 280Zm60-280Zm0 171 269-171-269-171v342Z", className);
}

/** 暂停（Material Symbols: `pause`） */
export function IconPause({ className }: IconProps) {
  return glyph("M525-200v-560h235v560H525Zm-325 0v-560h235v560H200Zm385-60h115v-440H585v440Zm-325 0h115v-440H260v440Zm0-440v440-440Zm325 0v440-440Z", className);
}

/**
 * 播放 · 实心（Material Symbols: `play_arrow` fill1）
 *
 * 专供播放器**中央控件**：中央三态（play / pause / replay）统一用「实心」一族，
 * 避免「三角空心、两根柱子实心、圆弧细线」三种质感混在一起（Kevin 2026-12-09）。
 * 控制栏仍用空心 `IconPlay`，不跟着变。
 */
export function IconPlayFill({ className }: IconProps) {
  return glyph("M320-200v-560l440 280-440 280Z", className);
}

/** 暂停 · 实心（Material Symbols: `pause` fill1）——只给中央控件用 */
export function IconPauseFill({ className }: IconProps) {
  return glyph("M560-200v-560h160v560H560Zm-320 0v-560h160v560H240Z", className);
}

/** 音量开（Material Symbols: `volume_up`） */
export function IconVolume({ className }: IconProps) {
  return glyph("M560-131v-62q97-28 158.5-107.5T780-481q0-101-61-181T560-769v-62q124 28 202 125.5T840-481q0 127-78 224.5T560-131ZM120-360v-240h160l200-200v640L280-360H120Zm420 48v-337q55 17 87.5 64T660-480q0 57-33 104t-87 64ZM420-648 307-540H180v120h127l113 109v-337Zm-94 168Z", className);
}

/** 静音（Material Symbols: `volume_off`） */
export function IconMute({ className }: IconProps) {
  return glyph("M813-56 681-188q-28 20-60.5 34.5T553-131v-62q23-7 44.5-15.5T638-231L473-397v237L273-360H113v-240h156L49-820l43-43 764 763-43 44Zm-36-232-43-43q20-34 29.5-71.92Q773-440.85 773-481q0-103.32-60-184.66T553-769v-62q124 28 202 125.5T833-481q0 51-14 100t-42 93ZM643-422l-90-90v-130q47 22 73.5 66t26.5 96q0 15-2.5 29.5T643-422ZM473-592 369-696l104-104v208Zm-60 286v-150l-84-84H173v120h126l114 114Zm-42-192Z", className);
}

/** 全屏（Material Symbols: `fullscreen`） */
export function IconFullscreen({ className }: IconProps) {
  return glyph("M120-120v-193h60v133h133v60H120Zm527 0v-60h133v-133h60v193H647ZM120-647v-193h193v60H180v133h-60Zm660 0v-133H647v-60h193v193h-60Z", className);
}

/** 锁定（Material Symbols: `lock`） */
export function IconLock({ className }: IconProps) {
  return glyph("M220-80q-24.75 0-42.37-17.63Q160-115.25 160-140v-434q0-24.75 17.63-42.38Q195.25-634 220-634h70v-96q0-78.85 55.61-134.42Q401.21-920 480.11-920q78.89 0 134.39 55.58Q670-808.85 670-730v96h70q24.75 0 42.38 17.62Q800-598.75 800-574v434q0 24.75-17.62 42.37Q764.75-80 740-80H220Zm0-60h520v-434H220v434Zm314.5-162.03Q557-324.06 557-355q0-30-22.67-54.5t-54.5-24.5q-31.83 0-54.33 24.5t-22.5 55q0 30.5 22.67 52.5t54.5 22q31.83 0 54.33-22.03ZM350-634h260v-96q0-54.17-37.88-92.08-37.88-37.92-92-37.92T388-822.08q-38 37.91-38 92.08v96ZM220-140v-434 434Z", className);
}

/** 解锁（Material Symbols: `lock_open`） */
export function IconUnlock({ className }: IconProps) {
  return glyph("M220-634h390v-96q0-54.17-37.88-92.08-37.88-37.92-92-37.92T388-822.08q-38 37.91-38 92.08h-60q0-79 55.61-134.5 55.6-55.5 134.5-55.5 78.89 0 134.39 55.58Q670-808.85 670-730v96h70q24.75 0 42.38 17.62Q800-598.75 800-574v434q0 24.75-17.62 42.37Q764.75-80 740-80H220q-24.75 0-42.37-17.63Q160-115.25 160-140v-434q0-24.75 17.63-42.38Q195.25-634 220-634Zm0 494h520v-434H220v434Zm314.5-162.03Q557-324.06 557-355q0-30-22.67-54.5t-54.5-24.5q-31.83 0-54.33 24.5t-22.5 55q0 30.5 22.67 52.5t54.5 22q31.83 0 54.33-22.03ZM220-140v-434 434Z", className);
}

/** 关闭（Material Symbols: `close`） */
export function IconClose({ className }: IconProps) {
  return glyph("m249-207-42-42 231-231-231-231 42-42 231 231 231-231 42 42-231 231 231 231-42 42-231-231-231 231Z", className);
}

/** 字幕/CC（UI-2 控制栏）（Material Symbols: `subtitles`） */
export function IconCaptions({ className }: IconProps) {
  return glyph("M240-350h360v-60H240v60Zm420 0h60v-60h-60v60ZM240-470h60v-60h-60v60Zm120 0h360v-60H360v60ZM140-160q-24 0-42-18t-18-42v-520q0-24 18-42t42-18h680q24 0 42 18t18 42v520q0 24-18 42t-42 18H140Zm0-60h680v-520H140v520Zm0 0v-520 520Z", className);
}

/** 详情抽屉入口「更多信息」（UI-2b）（Material Symbols: `info`） */
export function IconInfo({ className }: IconProps) {
  return glyph("M453-280h60v-240h-60v240Zm50.5-323.2q9.5-9.2 9.5-22.8 0-14.45-9.48-24.22-9.48-9.78-23.5-9.78t-23.52 9.78Q447-640.45 447-626q0 13.6 9.48 22.8 9.48 9.2 23.5 9.2t23.52-9.2ZM480.27-80q-82.74 0-155.5-31.5Q252-143 197.5-197.5t-86-127.34Q80-397.68 80-480.5t31.5-155.66Q143-709 197.5-763t127.34-85.5Q397.68-880 480.5-880t155.66 31.5Q709-817 763-763t85.5 127Q880-563 880-480.27q0 82.74-31.5 155.5Q817-252 763-197.68q-54 54.31-127 86Q563-80 480.27-80Zm.23-60Q622-140 721-239.5t99-241Q820-622 721.19-721T480-820q-141 0-240.5 98.81T140-480q0 141 99.5 240.5t241 99.5Zm-.5-340Z", className);
}

/** 右上角「详情 / 更多信息」的弱化入口（Kevin 2026-12-09：只留一枚感叹号，不做文字与边框）（Material Symbols: `priority_high`） */
export function IconPriorityHigh({ className }: IconProps) {
  return glyph("M479.91-120q-28.91 0-49.41-20.59-20.5-20.59-20.5-49.5t20.59-49.41q20.59-20.5 49.5-20.5t49.41 20.59q20.5 20.59 20.5 49.5t-20.59 49.41q-20.59 20.5-49.5 20.5ZM410-360v-480h140v480H410Z", className);
}

/** 隐身模式的中央提示图标：**打开的锁头**（Kevin 2026-12-09：锁头＝锁上，隐身要「开锁」语义）（Material Symbols: `lock_open`） */
export function IconLockOpen({ className }: IconProps) {
  return glyph("M220-634h390v-96q0-54.17-37.88-92.08-37.88-37.92-92-37.92T388-822.08q-38 37.91-38 92.08h-60q0-79 55.61-134.5 55.6-55.5 134.5-55.5 78.89 0 134.39 55.58Q670-808.85 670-730v96h70q24.75 0 42.38 17.62Q800-598.75 800-574v434q0 24.75-17.62 42.37Q764.75-80 740-80H220q-24.75 0-42.37-17.63Q160-115.25 160-140v-434q0-24.75 17.63-42.38Q195.25-634 220-634Zm0 494h520v-434H220v434Zm314.5-162.03Q557-324.06 557-355q0-30-22.67-54.5t-54.5-24.5q-31.83 0-54.33 24.5t-22.5 55q0 30.5 22.67 52.5t54.5 22q31.83 0 54.33-22.03ZM220-140v-434 434Z", className);
}

/** 画中画（UI-2 控制栏）（Material Symbols: `picture_in_picture_alt`） */
export function IconPip({ className }: IconProps) {
  return glyph("M140-160q-24 0-42-18t-18-42v-520q0-24 18-42t42-18h680q24 0 42 18t18 42v520q0 24-18 42t-42 18H140Zm0-60h680v-520H140v520Zm0 0v-520 520Zm306-45h335v-257H446v257Zm60-60v-137h215v137H506Z", className);
}

/** 分类页：剧集（Material Symbols: `tv`） */
export function IconTv({ className }: IconProps) {
  return glyph("M330-120v-80H140q-24 0-42-18t-18-42v-520q0-24 18-42t42-18h680q24 0 42 18t18 42v520q0 24-18 42t-42 18H630v80H330ZM140-260h680v-520H140v520Zm0 0v-520 520Z", className);
}

/** 分类页：电影（Material Symbols: `movie`） */
export function IconFilm({ className }: IconProps) {
  return glyph("m140-800 74 152h130l-74-152h89l74 152h130l-74-152h89l74 152h130l-74-152h112q24 0 42 18t18 42v520q0 24-18 42t-42 18H140q-24 0-42-18t-18-42v-520q0-24 18-42t42-18Zm0 212v368h680v-368H140Zm0 0v368-368Z", className);
}

/** 分类页：短片（Material Symbols: `video_library`） */
export function IconShort({ className }: IconProps) {
  return glyph("m424-373 260-167-260-167v334ZM260-200q-24 0-42-18t-18-42v-560q0-24 18-42t42-18h560q24 0 42 18t18 42v560q0 24-18 42t-42 18H260Zm0-60h560v-560H260v560ZM140-80q-24 0-42-18t-18-42v-620h60v620h620v60H140Zm120-740v560-560Z", className);
}

/** 分类页：纪录片（Material Symbols: `description`） */
export function IconDoc({ className }: IconProps) {
  return glyph("M319-250h322v-60H319v60Zm0-170h322v-60H319v60ZM220-80q-24 0-42-18t-18-42v-680q0-24 18-42t42-18h361l219 219v521q0 24-18 42t-42 18H220Zm331-554v-186H220v680h520v-494H551ZM220-820v186-186 680-680Z", className);
}

/** 重试（分类块 / 分栏独立重试）（Material Symbols: `refresh`） */
export function IconRefresh({ className }: IconProps) {
  return glyph("M480-160q-133 0-226.5-93.5T160-480q0-133 93.5-226.5T480-800q85 0 149 34.5T740-671v-129h60v254H546v-60h168q-38-60-97-97t-137-37q-109 0-184.5 75.5T220-480q0 109 75.5 184.5T480-220q83 0 152-47.5T728-393h62q-29 105-115 169t-195 64Z", className);
}

/** 播放完毕后的「重新播放」（Material Symbols: `replay`，官方 960 网格 path 原样） */
export function IconReplay({ className }: IconProps) {
  return glyph("M480-80q-75 0-140.5-28.5t-114-77q-48.5-48.5-77-114T120-440h80q0 117 81.5 198.5T480-160q117 0 198.5-81.5T760-440q0-117-81.5-198.5T480-720h-6l62 62-56 58-160-160 160-160 56 58-62 62h6q75 0 140.5 28.5t114 77q48.5 48.5 77 114T840-440q0 75-28.5 140.5t-77 114q-48.5 48.5-114 77T480-80Z", className);
}

/** 搜索页：范围（Material Symbols: `tune`） */
export function IconFilter({ className }: IconProps) {
  return glyph("M427-120v-225h60v83h353v60H487v82h-60Zm-307-82v-60h247v60H120Zm187-166v-82H120v-60h187v-84h60v226h-60Zm120-82v-60h413v60H427Zm166-165v-225h60v82h187v60H653v83h-60Zm-473-83v-60h413v60H120Z", className);
}

/** 搜索页：历史（Material Symbols: `schedule`） */
export function IconClock({ className }: IconProps) {
  return glyph("m627-287 45-45-159-160v-201h-60v225l174 181ZM480-80q-82 0-155-31.5t-127.5-86Q143-252 111.5-325T80-480q0-82 31.5-155t86-127.5Q252-817 325-848.5T480-880q82 0 155 31.5t127.5 86Q817-708 848.5-635T880-480q0 82-31.5 155t-86 127.5Q708-143 635-111.5T480-80Zm0-400Zm0 340q140 0 240-100t100-240q0-140-100-240T480-820q-140 0-240 100T140-480q0 140 100 240t240 100Z", className);
}

/** 源管理 / 片库：删除（清历史、删源）（Material Symbols: `delete`） */
export function IconTrash({ className }: IconProps) {
  return glyph("M261-120q-24.75 0-42.37-17.63Q201-155.25 201-180v-570h-41v-60h188v-30h264v30h188v60h-41v570q0 24-18 42t-42 18H261Zm438-630H261v570h438v-570ZM367-266h60v-399h-60v399Zm166 0h60v-399h-60v399ZM261-750v570-570Z", className);
}

/** 源管理：导出清单（Material Symbols: `download`） */
export function IconDownload({ className }: IconProps) {
  return glyph("M480-313 287-506l43-43 120 120v-371h60v371l120-120 43 43-193 193ZM220-160q-24 0-42-18t-18-42v-143h60v143h520v-143h60v143q0 24-18 42t-42 18H220Z", className);
}

/** 源管理：导入（本地文件）（Material Symbols: `upload`） */
export function IconUpload({ className }: IconProps) {
  return glyph("M450-313v-371L330-564l-43-43 193-193 193 193-43 43-120-120v371h-60ZM220-160q-24 0-42-18t-18-42v-143h60v143h520v-143h60v143q0 24-18 42t-42 18H220Z", className);
}

/** 无痕模式视觉入口（Material Symbols: `visibility_off`） */
export function IconMask({ className }: IconProps) {
  return glyph("m629-419-44-44q26-71-27-118t-115-24l-44-44q17-11 38-16t43-5q71 0 120.5 49.5T650-500q0 22-5.5 43.5T629-419Zm129 129-40-40q49-36 85.5-80.5T857-500q-50-111-150-175.5T490-740q-42 0-86 8t-69 19l-46-47q35-16 89.5-28T485-800q143 0 261.5 81.5T920-500q-26 64-67 117t-95 93Zm58 226L648-229q-35 14-79 21.5t-89 7.5q-146 0-265-81.5T40-500q20-52 55.5-101.5T182-696L56-822l42-43 757 757-39 44ZM223-654q-37 27-71.5 71T102-500q51 111 153.5 175.5T488-260q33 0 65-4t48-12l-64-64q-11 5-27 7.5t-30 2.5q-70 0-120-49t-50-121q0-15 2.5-30t7.5-27l-97-97Zm305 142Zm-116 58Z", className);
}

/** 退出无痕（Material Symbols: `visibility`）—— 与 IconMask 同族，两态互为反相 */
export function IconEye({ className }: IconProps) {
  return glyph("M600.5-379.5Q650-429 650-500t-49.5-120.5Q551-670 480-670t-120.5 49.5Q310-571 310-500t49.5 120.5Q409-330 480-330t120.5-49.5Zm-200-41Q368-453 368-500t32.5-79.5Q433-612 480-612t79.5 32.5Q592-547 592-500t-32.5 79.5Q527-388 480-388t-79.5-32.5ZM216-283Q98-366 40-500q58-134 176-217t264-83q146 0 264 83t176 217q-58 134-176 217t-264 83q-146 0-264-83Zm264-217Zm222.5 174.5Q804-391 857-500q-53-109-154.5-174.5T480-740q-121 0-222.5 65.5T102-500q54 109 155.5 174.5T480-260q121 0 222.5-65.5Z", className);
}

/* ---------------- 播放清单 / 视图 / 循环（Kevin 2026-12-09 播放窗口左侧导轨） ---------------- */

/** 返回上一个播放（Material Symbols: `arrow_back`） */
export function IconArrowBack({ className }: IconProps) {
  return glyph("m313-440 224 224-57 56-320-320 320-320 57 56-224 224h487v80H313Z", className);
}

/** 自然播放列表（Material Symbols: `auto_awesome`） */
export function IconListNature({ className }: IconProps) {
  return glyph("m760-600-50-110-110-50 110-50 50-110 50 110 110 50-110 50-50 110Zm0 560-50-110-110-50 110-50 50-110 50 110 110 50-110 50-50 110ZM360-160 260-380 40-480l220-100 100-220 100 220 220 100-220 100-100 220Zm0-194 40-86 86-40-86-40-40-86-40 86-86 40 86 40 40 86Zm0-126Z", className);
}

/** 自选播放列表（Material Symbols: `bookmark_added`） */
export function IconListCustom({ className }: IconProps) {
  return glyph("M713-600 600-713l56-57 57 57 141-142 57 57-198 198ZM200-120v-640q0-33 23.5-56.5T280-840h240v80H280v518l200-86 200 86v-278h80v400L480-240 200-120Zm80-640h240-240Z", className);
}

/** 类视图（Material Symbols: `category`） */
export function IconViewGenre({ className }: IconProps) {
  return glyph("m260-520 220-360 220 360H260ZM700-80q-75 0-127.5-52.5T520-260q0-75 52.5-127.5T700-440q75 0 127.5 52.5T880-260q0 75-52.5 127.5T700-80Zm-580-20v-320h320v320H120Zm580-60q42 0 71-29t29-71q0-42-29-71t-71-29q-42 0-71 29t-29 71q0 42 29 71t71 29Zm-500-20h160v-160H200v160Zm202-420h156l-78-126-78 126Zm78 0ZM360-340Zm340 80Z", className);
}

/** 集视图（Material Symbols: `subscriptions`） */
export function IconViewSeries({ className }: IconProps) {
  return glyph("M160-80q-33 0-56.5-23.5T80-160v-400q0-33 23.5-56.5T160-640h640q33 0 56.5 23.5T880-560v400q0 33-23.5 56.5T800-80H160Zm0-80h640v-400H160v400Zm240-40 240-160-240-160v320ZM160-680v-80h640v80H160Zm120-120v-80h400v80H280ZM160-160v-400 400Z", className);
}

/** 单视频循环（Material Symbols: `repeat_one`） */
export function IconLoopOne({ className }: IconProps) {
  return glyph("M460-360v-180h-60v-60h120v240h-60ZM280-80 120-240l160-160 56 58-62 62h406v-160h80v240H274l62 62-56 58Zm-80-440v-240h486l-62-62 56-58 160 160-160 160-56-58 62-62H280v160h-80Z", className);
}

/** 列表循环（Material Symbols: `repeat`） */
export function IconLoopList({ className }: IconProps) {
  return glyph("M280-80 120-240l160-160 56 58-62 62h406v-160h80v240H274l62 62-56 58Zm-80-440v-240h486l-62-62 56-58 160 160-160 160-56-58 62-62H280v160h-80Z", className);
}

/** 加入自选播放列表（Material Symbols: `add`） */
export function IconPlus({ className }: IconProps) {
  return glyph("M440-440H200v-80h240v-240h80v240h240v80H520v240h-80v-240Z", className);
}

/** 上一个（Material Symbols: `arrow_upward`）—— 导轨 btn_last 用 */
export function IconArrowUp({ className }: IconProps) {
  return glyph("M440-160v-487L216-423l-56-57 320-320 320 320-56 57-224-224v487h-80Z", className);
}

/** 下一个（Material Symbols: `arrow_downward`）—— 导轨 btn_next 用 */
export function IconArrowDown({ className }: IconProps) {
  return glyph("M440-800v487L216-537l-56 57 320 320 320-320-56-57-224 224v-487h-80Z", className);
}

/** 无痕模式（Material Symbols: `footprint`）—— Kevin 2026-12-09：导轨上的无痕钮用脚印 */
export function IconFootprint({ className }: IconProps) {
  return glyph("M315-240q-77 0-117-57t-38-128l-18-27q-11-17-36.5-77T80-680q0-103 51-171.5T260-920q85 0 132.5 75.5T440-680q0 58-16 107t-28 79l8 13q8 14 22 44.5t14 63.5q0 57-35.5 95T315-240ZM210-496l110-22q13-32 26.5-73t13.5-89q0-60-27.5-110T260-840q-45 0-72.5 50T160-680q0 63 17.5 111.5T210-496Zm105 176q19 0 32-14t13-39q0-17-8-35t-16-32l-96 20q0 40 17.5 70t57.5 30ZM645-40q-54 0-89.5-38T520-173q0-33 14-63.5t22-44.5l8-13q-12-30-28-79t-16-107q0-89 47.5-164.5T700-720q78 0 129 68.5T880-480q0 91-25.5 150.5T818-253l-18 28q1 71-38.5 128T645-40Zm105-256q15-24 32.5-72T800-480q0-60-27.5-110T700-640q-45 0-72.5 50T600-480q0 48 13.5 88.5T640-318l110 22ZM645-120q40 0 57.5-30t17.5-70l-96-20q-8 14-16 32t-8 35q0 20 12.5 36.5T645-120Z", className);
}

/**
/** 无痕**已开启**态的图标：官方 `footprint` + 一条斜杠。
 * 斜杠是几何带（不是另一个字形）—— Material Symbols 没有 `footprint_off`，
 * 这里跟 `visibility` / `visibility_off` 那套「有 / 有+斜杠」的惯例对齐。
 */
export function IconFootprintOff({ className }: IconProps) {
  return glyph(["M315-240q-77 0-117-57t-38-128l-18-27q-11-17-36.5-77T80-680q0-103 51-171.5T260-920q85 0 132.5 75.5T440-680q0 58-16 107t-28 79l8 13q8 14 22 44.5t14 63.5q0 57-35.5 95T315-240ZM210-496l110-22q13-32 26.5-73t13.5-89q0-60-27.5-110T260-840q-45 0-72.5 50T160-680q0 63 17.5 111.5T210-496Zm105 176q19 0 32-14t13-39q0-17-8-35t-16-32l-96 20q0 40 17.5 70t57.5 30ZM645-40q-54 0-89.5-38T520-173q0-33 14-63.5t22-44.5l8-13q-12-30-28-79t-16-107q0-89 47.5-164.5T700-720q78 0 129 68.5T880-480q0 91-25.5 150.5T818-253l-18 28q1 71-38.5 128T645-40Zm105-256q15-24 32.5-72T800-480q0-60-27.5-110T700-640q-45 0-72.5 50T600-480q0 48 13.5 88.5T640-318l110 22ZM645-120q40 0 57.5-30t17.5-70l-96-20q-8 14-16 32t-8 35q0 20 12.5 36.5T645-120Z", "M180-120 120-180 780-840 840-780Z"], className);
}

/** 扫码导入（Material Symbols: `qr_code_scanner`）—— 源管理页「① 源清单」的扫码按钮 */
export function IconQrCodeScanner({ className }: IconProps) {
  return glyph("M80-707v-173h173v60H140v113H80Zm0 627v-173h60v113h113v60H80Zm627 0v-60h113v-113h60v173H707Zm113-627v-113H707v-60h173v173h-60ZM708-251h63v63h-63v-63Zm0-126h63v63h-63v-63Zm-63 63h63v63h-63v-63Zm-63 63h63v63h-63v-63Zm-63-63h63v63h-63v-63Zm126-126h63v63h-63v-63Zm-63 63h63v63h-63v-63Zm-63-63h63v63h-63v-63Zm252-332v252H519v-252h252ZM440-440v252H188v-252h252Zm0-332v252H188v-252h252Zm-50 534v-152H238v152h152Zm0-332v-152H238v152h152Zm331 0v-152H569v152h152Z", className);
}
