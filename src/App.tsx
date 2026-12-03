import { useEffect } from "react";
import { RouterProvider, useRouter } from "./router";
import Shell from "./components/Shell";
import Home from "./pages/Home";
import CategoryPage from "./pages/Category";
import SearchPage from "./pages/Search";
import { LibraryPage, SettingsPage, SourcesPage } from "./pages/Placeholders";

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
