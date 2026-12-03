import { type ReactNode } from "react";
import { useRouter } from "../router";

/** 五页占位：同页边距、同标题层级，待 UI-2/UI-3 填内容。 */

const TODO = "本页待 UI-2/UI-3 实现";

function Page({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children?: ReactNode;
}) {
  return (
    <div className="page" data-testid={testId}>
      <h1 className="page-title">{title}</h1>
      <p className="page-note">{TODO}</p>
      {children}
    </div>
  );
}

export function CategoryPage() {
  return (
    <Page title="分类" testId="page-category" />
  );
}

export function SearchPage() {
  const { query } = useRouter();
  const q = query.get("q") ?? "";
  return (
    <Page title="搜索" testId="page-search">
      <p className="page-query">
        当前 query：<strong data-testid="search-query">{q || "（空）"}</strong>
      </p>
    </Page>
  );
}

export function LibraryPage() {
  return <Page title="我的片库" testId="page-library" />;
}

export function SourcesPage() {
  return <Page title="源管理" testId="page-sources" />;
}

export function SettingsPage() {
  return <Page title="设置" testId="page-settings" />;
}
