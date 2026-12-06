// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

/**
 * 轻量自实现路由（History API + popstate）。
 * 选型说明：本单不引入 react-router-dom，零新增依赖；六个固定路由 + 未知路径重定向，
 * 自实现约 70 行即可覆盖，后续若需要嵌套路由/懒加载再评估迁移。
 */

type NavigateOpts = { replace?: boolean };

type RouterValue = {
  path: string;
  search: string;
  query: URLSearchParams;
  navigate: (to: string, opts?: NavigateOpts) => void;
};

const RouterContext = createContext<RouterValue | null>(null);

function readLocation(): { path: string; search: string } {
  return { path: window.location.pathname, search: window.location.search };
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState(readLocation);

  useEffect(() => {
    const onPop = () => setLoc(readLocation());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback((to: string, opts?: NavigateOpts) => {
    const url = new URL(to, window.location.href);
    const next = url.pathname + url.search;
    const current = window.location.pathname + window.location.search;
    if (next === current) return;
    if (opts?.replace) window.history.replaceState(null, "", next);
    else window.history.pushState(null, "", next);
    setLoc(readLocation());
  }, []);

  const value = useMemo<RouterValue>(
    () => ({
      path: loc.path,
      search: loc.search,
      query: new URLSearchParams(loc.search),
      navigate,
    }),
    [loc.path, loc.search, navigate],
  );

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error("useRouter 必须在 RouterProvider 内使用");
  return ctx;
}

type LinkProps = {
  to: string;
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
  "aria-current"?: "page" | undefined;
};

export function Link({ to, children, ...rest }: LinkProps) {
  const { navigate } = useRouter();
  return (
    <a
      {...rest}
      href={to}
      onClick={(e) => {
        if (
          e.defaultPrevented ||
          e.button !== 0 ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey
        ) {
          return;
        }
        e.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}
