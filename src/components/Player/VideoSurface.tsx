import type { RefObject } from "react";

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
};

/**
 * 视频面：真实 <video> 常驻（控制栏/快捷键都绑它），
 * 演示态在其上覆盖明确文案的占位层——不伪造播放成功。
 */
export default function VideoSurface({
  videoRef,
  demo,
  demoHint,
  playing,
  onTogglePlay,
  onStart,
}: Props) {
  return (
    <>
      <video
        ref={videoRef}
        className="stage-media"
        data-testid="player-video"
        playsInline
        onDoubleClick={onTogglePlay}
      />
      {demo && (
        <div className="stage-demo" data-testid="stage-demo" data-mode="demo">
          <span className="demo-badge">演示模式</span>
          <p className="demo-hint">{demoHint}</p>
        </div>
      )}
      {!playing && (
        <div className="stage-start">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="start-play"
            onClick={onStart}
          >
            开始播放
          </button>
        </div>
      )}
    </>
  );
}
