// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 页面右上角的圆形关闭钮（Kevin 2026-12-09）。
 *
 * 「源管理 / 搜索 / 片库 / 设置」这些页面与分类覆层共用同一套版式：**左侧固定让出 52px 窄条**。
 * 关闭钮按这套版式**嵌在页面内部**（视口右上角、页面内容区的右上角），样式与导轨按钮同一族
 * （圆形、无底色、常态弱化），点它回播放窗口。
 *
 * 用 `position: fixed` 而不是绝对定位：这些页面自己滚动，关闭钮要始终在右上角够得着。
 */
import { useRouter } from "../router";
import { IconClose } from "../icons";
import { backToPlayerTarget, getLastPlay } from "../state/lastPlay";
import { closePageLayer, getPageLayer } from "../state/pageLayer";
import { isSourceVisible } from "../state/sources";

type Props = {
  /** 关闭动作（缺省 = 回播放窗口 `/`） */
  onClose?: () => void;
  /** 无障碍名（缺省「关闭」） */
  label?: string;
  testId?: string;
  /**
   * `true` ⇒ 不再 `fixed` 到视口右上角，而是作为顶栏里的一枚普通钮（`PageTopBar` 用）。
   * 第三层页面的版式与 home 统一：关闭钮都在顶栏最右，跟着内容走。
   */
  inline?: boolean;
};

export default function PageClose({
  onClose,
  label = "关闭",
  testId = "page-close",
  inline = false,
}: Props) {
  const { navigate } = useRouter();
  return (
    <button
      type="button"
      className={`page-close${inline ? " is-inline" : ""}`}
      data-testid={testId}
      aria-label={label}
      title={label}
      onClick={() => {
        if (onClose) {
          onClose();
          return;
        }
        /** 第三层是「层」不是路由：关它 = 收回层，播放实例不动 */
        if (getPageLayer()) {
          closePageLayer();
          return;
        }
        /**
         * 关闭 = 回**播放窗口**那一条（不是回分类页）。裸 `/` 会被路由重定向到主页面，
         * 所以必须带 `?urn=`：有记录就去刚才那条，无记录/源已不可见就去播放窗口默认条目。
         */
        navigate(backToPlayerTarget(getLastPlay(), isSourceVisible));
      }}
    >
      <IconClose />
    </button>
  );
}
