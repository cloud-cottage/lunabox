import type { RefObject } from "react";
import type { PppSubtitle } from "../../data";
import { FIXTURES } from "../../flags";

/** 占位层角标文字：QA 档是「演示模式」（逐字不变）；生产档没有演示态 → 空串，
 * 角标整块不渲染，演示字样也不进产物。 */
const DEMO_BADGE = FIXTURES ? "演示模式" : "";

type Props = {
  videoRef: RefObject<HTMLVideoElement>;
  /** 无宿主代理（浏览器预览）或播放出错 → 演示占位 */
  demo: boolean;
  /** 演示占位文案（错误信息优先） */
  demoHint: string;
  playing: boolean;
  /** 单击画面的播放/暂停（双击同义，见 docs §2.4） */
  onTogglePlay: () => void;
  onStart: () => void;
  /**
   * 占位层的自定义动作按钮（P0-2：IPv6 直连的「仍然尝试」）。
   * 给了就**替代**「开始播放」——那一屏要的是「要不要继续试」，不是「开始播」。
   * 点下去先跑宿主的 `onClick`（把「已同意尝试」这类状态闸打开），再走 `onStart`
   * （真正把播放态推起来）；没给时一切照旧，`start-play` 逐字不变。
   */
  demoAction?: { label: string; onClick: () => void };
  /** 字幕轨来源（fixture 字幕变体才有；缺省 = 源未提供字幕 → CC disabled） */
  subtitles?: PppSubtitle[];
};

/**
 * 视频面：真实 <video> 常驻（控制栏/快捷键都绑它）。
 * 演示文案与「开始播放」在同一层纵向堆叠（说明在上、按钮在下，gap 16px），
 * 不再用绝对定位互相叠放——按钮不再遮住说明文字。
 */
export default function VideoSurface({
  videoRef,
  demo,
  demoHint,
  playing,
  onTogglePlay,
  onStart,
  demoAction,
  subtitles,
}: Props) {
  const overlay = demo || !playing;
  return (
    <>
      <video
        ref={videoRef}
        className="stage-media"
        data-testid="player-video"
        playsInline
        onDoubleClick={onTogglePlay}
      >
        {subtitles?.map((s) => (
          <track
            key={s.url}
            kind="subtitles"
            src={s.url}
            label={`${s.label}（${s.lang}）`}
          />
        ))}
      </video>
      {overlay && (
        <div
          className="stage-overlay"
          data-testid={demo ? "stage-demo" : "stage-start"}
          data-mode={demo ? "demo" : undefined}
        >
          {demo && DEMO_BADGE ? (
            <span className="demo-badge">{DEMO_BADGE}</span>
          ) : null}
          {demo && <p className="demo-hint">{demoHint}</p>}
          {!playing &&
            (demoAction ? (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="demo-action"
                onClick={() => {
                  demoAction.onClick();
                  onStart();
                }}
              >
                {demoAction.label}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="start-play"
                onClick={onStart}
              >
                开始播放
              </button>
            ))}
        </div>
      )}
    </>
  );
}
