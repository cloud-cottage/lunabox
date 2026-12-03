import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type WheelEvent as ReactWheelEvent,
} from "react";
import Hls from "hls.js";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "../router";
import { fixtureStageItems } from "../fixtures/ppp-view";
import {
  DEMO_SOURCE,
  loadSources,
  saveSources,
  type SourceEntry,
} from "../state/sources";
import { IconChevronDown, IconChevronUp } from "../icons";

/** M1 本地代理信息（Tauri command：proxy_info） */
type ProxyInfo = { port: number; token: string };

function proxiedUrl(raw: string, info: ProxyInfo): string {
  return `http://127.0.0.1:${info.port}/p?u=${encodeURIComponent(raw)}&t=${info.token}`;
}

type HlsErr = { fatal?: boolean; type?: string; details?: string };

/**
 * 首页 = 沉浸式舞台：无页面大标题、无推荐卡片瀑布流（刻意取舍）。
 * 无源 → 大号空态（不弹 toast）；有源 → 全屏视频面 + 底部标题/进度 + 上下切换。
 */
export default function Home() {
  const { navigate } = useRouter();
  const [sources, setSources] = useState<SourceEntry[]>(() => loadSources());
  const [proxy, setProxy] = useState<ProxyInfo | null>(null);
  const [playError, setPlayError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastWheelRef = useRef(0);

  const items = fixtureStageItems;
  const item = items[Math.min(index, items.length - 1)];

  // 宿主本地代理（M1 的 proxy_info command）；浏览器预览下不可用 → 演示模式占位
  useEffect(() => {
    let alive = true;
    try {
      invoke<ProxyInfo>("proxy_info")
        .then((info) => {
          if (alive) setProxy(info);
        })
        .catch(() => {
          if (alive) setProxy(null);
        });
    } catch {
      if (alive) setProxy(null);
    }
    return () => {
      alive = false;
    };
  }, []);

  const step = useCallback(
    (delta: number) => {
      setIndex((prev) => (prev + delta + items.length) % items.length);
      setProgress(0);
      setPlayError(null);
    },
    [items.length],
  );

  // 上下键切换作品（输入框聚焦时不拦截）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          (el as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        step(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        step(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  // 进度条（演示态模拟推进；真实播放态由 M2 接媒体事件）
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setProgress((p) => (p >= 100 ? 0 : p + 0.4));
    }, 400);
    return () => window.clearInterval(timer);
  }, [playing]);

  const demo = !proxy || playError !== null;

  // 经 M1 本地代理播放 fixture 的 m3u8（宿主壳内路径）
  useEffect(() => {
    if (!proxy || !playing || playError) return;
    const video = videoRef.current;
    if (!video) return;
    if (!Hls.isSupported()) {
      setPlayError("当前环境不支持 hls.js（MediaSource 不可用），已切回演示占位");
      return;
    }
    const hls = new Hls();
    hls.on(Hls.Events.ERROR, (_e: unknown, data: unknown) => {
      const d = data as HlsErr;
      if (d.fatal) {
        setPlayError(`HLS 播放失败（${d.type ?? "?"}），已切回演示占位`);
      }
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(() => undefined);
    });
    hls.loadSource(proxiedUrl(item.streamUrl, proxy));
    hls.attachMedia(video);
    return () => {
      hls.destroy();
    };
  }, [proxy, playing, playError, item.streamUrl]);

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) < 8) return;
    const now = Date.now();
    if (now - lastWheelRef.current < 400) return;
    lastWheelRef.current = now;
    step(e.deltaY > 0 ? 1 : -1);
  };

  const importDemoSource = () => {
    const next = [...loadSources(), DEMO_SOURCE];
    saveSources(next);
    setSources(next);
    setIndex(0);
    setProgress(0);
    setPlaying(false);
  };

  // ---- 无可用源：大号空态（无 toast） ----
  if (sources.length === 0) {
    return (
      <div className="empty" data-testid="home-empty">
        <h2 className="empty-title">还没有导入任何源</h2>
        <p className="empty-sub">
          流播不内置任何内容源。导入源清单或本地文件后，这里会变成沉浸式播放舞台。
        </p>
        <div className="empty-actions">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="import-source"
            onClick={importDemoSource}
          >
            导入源
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="go-sources"
            onClick={() => navigate("/sources")}
          >
            去源管理
          </button>
        </div>
      </div>
    );
  }

  // ---- 有源：沉浸式舞台 ----
  return (
    <div className="stage" data-testid="stage" onWheel={onWheel}>
      {demo ? (
        <div className="stage-demo" data-testid="stage-demo" data-mode="demo">
          <span className="demo-badge">演示模式</span>
          <p className="demo-hint">
            {playError ??
              "未连接宿主本地代理（浏览器预览），此处为占位画面；桌面壳内将经 127.0.0.1 本地代理播放。"}
          </p>
        </div>
      ) : (
        <video
          ref={videoRef}
          className="stage-media"
          playsInline
          onDoubleClick={() => setPlaying((p) => !p)}
        />
      )}

      {!playing && (
        <div className="stage-start">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="start-play"
            onClick={() => setPlaying(true)}
          >
            开始播放
          </button>
        </div>
      )}

      <div className="stage-bottom">
        <div className="stage-meta">
          <span className="stage-index">
            {index + 1} / {items.length}
          </span>
          <h2 className="stage-title" data-testid="stage-title">
            {item.title}
          </h2>
        </div>
        <div
          className="progress"
          role="progressbar"
          aria-label="播放进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
        >
          <div className="progress-fill" style={{ width: `${progress}%` }} />
        </div>
        <div className="stage-tools">
          <button
            type="button"
            className="stage-step"
            aria-label="上一条"
            onClick={() => step(-1)}
          >
            <IconChevronUp />
          </button>
          <span>↑↓ / 滚轮切换作品</span>
          <button
            type="button"
            className="stage-step"
            aria-label="下一条"
            onClick={() => step(1)}
          >
            <IconChevronDown />
          </button>
        </div>
      </div>
    </div>
  );
}
