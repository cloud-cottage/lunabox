import { useEffect, useRef } from "react";
import { RouterProvider, useRouter } from "./router";
import Shell from "./components/Shell";
import Home from "./pages/Home";
import CategoryPage from "./pages/Category";
import SearchPage from "./pages/Search";
import LibraryPage from "./pages/Library";
import SourcesPage from "./pages/Sources";
import SettingsPage from "./pages/Settings";
import { applyStoredTheme, loadSettings } from "./state/settings";

const KNOWN_ROUTES = [
  "/",
  "/category",
  "/search",
  "/library",
  "/sources",
  "/settings",
];

function Routes() {
  const { path, navigate } = useRouter();

  // 未知路径 → 重定向首页（replace，不留历史垃圾）
  useEffect(() => {
    if (!KNOWN_ROUTES.includes(path)) {
      navigate("/", { replace: true });
    }
  }, [path, navigate]);

  // 启动后打开（flow.settings.startup）：只在落到首页且设置非首页时接管一次，
  // 深链（直接打开 /settings 等）不改写 —— 用 ref 保证每次会话只判一次。
  const bootRef = useRef(false);
  useEffect(() => {
    if (bootRef.current) return;
    bootRef.current = true;
    applyStoredTheme();
    const startup = loadSettings().startup;
    if (path === "/" && startup !== "/") {
      navigate(startup, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  switch (path) {
    case "/":
      return <Home />;
    case "/category":
      return <CategoryPage />;
    case "/search":
      return <SearchPage />;
    case "/library":
      return <LibraryPage />;
    case "/sources":
      return <SourcesPage />;
    case "/settings":
      return <SettingsPage />;
    default:
      return null;
  }
}

export default function App() {
  return (
    <RouterProvider>
      <Shell>
        <Routes />
      </Shell>
    </RouterProvider>
  );
}
