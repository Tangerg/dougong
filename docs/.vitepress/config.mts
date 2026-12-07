import { readdirSync } from "node:fs";
import { defineConfig, type DefaultTheme, type HeadConfig } from "vitepress";

const repository = "https://github.com/Tangerg/dougong";
const site = "https://tangerg.github.io/dougong/";

const summary = {
  zh: "纯 JavaScript/TypeScript 的能力组合与结构化生命周期内核。",
  en: "A capability composition and structured lifetime kernel for JavaScript/TypeScript.",
};

function social(locale: string, description: string, url: string): HeadConfig[] {
  return [
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:site_name", content: "Dougong" }],
    ["meta", { property: "og:title", content: "Dougong" }],
    ["meta", { property: "og:description", content: description }],
    ["meta", { property: "og:locale", content: locale }],
    ["meta", { property: "og:url", content: url }],
    ["meta", { name: "twitter:card", content: "summary" }],
    ["meta", { name: "twitter:title", content: "Dougong" }],
    ["meta", { name: "twitter:description", content: description }],
  ];
}

type Locale = "zh" | "en";
type Title = Readonly<Record<Locale, string>>;
type Page = readonly [route: string, title: Title];

function versions(directory: string, page: RegExp): string[] {
  return readdirSync(new URL(`../${directory}/`, import.meta.url))
    .flatMap((file) => page.exec(file)?.[1] ?? [])
    .sort((left, right) => right.localeCompare(left, "en", { numeric: true }));
}

const migrations = versions("guide", /^migrating-to-([\d.]+)\.md$/);
const releases = versions("reference", /^release-([\d.]+)\.md$/);

// Both locales share one route inventory and order; only their titles are translated.
const sections: ReadonlyArray<{ readonly title: Title; readonly pages: ReadonlyArray<Page> }> = [
  {
    title: { zh: "指南", en: "Guide" },
    pages: [
      ["guide/getting-started", { zh: "快速开始", en: "Getting started" }],
      ["guide/upgrading", { zh: "升级指南", en: "Upgrading" }],
      ...migrations.map((version): Page => [
        `guide/migrating-to-${version}`,
        { zh: `迁移到 ${version}.0`, en: `Migrating to ${version}.0` },
      ]),
      ["guide/concepts", { zh: "核心概念", en: "Core concepts" }],
      ["guide/writing-plugins", { zh: "编写插件", en: "Writing plugins" }],
      ["guide/application-code", { zh: "应用代码消费", en: "Application code" }],
      ["guide/lifetime", { zh: "生命周期与资源", en: "Lifetime and resources" }],
      ["guide/transactions", { zh: "事务与变更", en: "Transactions and change" }],
      ["guide/reactive", { zh: "响应式与观察", en: "Reactive and observation" }],
      ["guide/platform", { zh: "外部插件分发", en: "External plugin delivery" }],
    ],
  },
  {
    title: { zh: "参考", en: "Reference" },
    pages: [
      ["reference/core-api", { zh: "Core API 参考", en: "Core API reference" }],
      ["reference/architecture", { zh: "架构与设计理由", en: "Architecture and rationale" }],
      ["reference/platform", { zh: "Platform 规范", en: "Platform specification" }],
      ["reference/errors", { zh: "错误码", en: "Error codes" }],
      ["reference/guards", { zh: "仓库检查与发布", en: "Repository checks and releases" }],
      ...releases.map((version): Page => [
        `reference/release-${version}`,
        { zh: `${version} 发布说明`, en: `${version} release notes` },
      ]),
    ],
  },
  {
    title: { zh: "示例", en: "Examples" },
    pages: [
      ["examples", { zh: "可执行示例", en: "Runnable examples" }],
      ["examples#stage-1", { zh: "第一段 · 原子", en: "Stage 1 · Atoms" }],
      ["examples#stage-2", { zh: "第二段 · 组合", en: "Stage 2 · Composition" }],
      ["examples#stage-3", { zh: "第三段 · 完整应用", en: "Stage 3 · Applications" }],
    ],
  },
];

// The inventory above is the only navigation source, so every page must appear in it exactly once.
const listed = sections.flatMap(({ pages }) =>
  pages.flatMap(([route]) => (route.includes("#") ? [] : [route])),
);
for (const prefix of ["", "en/"]) {
  const root = new URL(`../${prefix}`, import.meta.url);
  const pages = ["", "guide/", "reference/"].flatMap((directory) =>
    readdirSync(new URL(directory, root))
      .filter((file) => file.endsWith(".md") && directory + file !== "index.md")
      .map((file) => directory + file.slice(0, -".md".length)),
  );
  const unlisted = pages.filter((page) => !listed.includes(page));
  const missing = listed.filter((page) => !pages.includes(page));
  if (unlisted.length || missing.length || new Set(listed).size !== listed.length)
    throw new Error(
      `docs/${prefix} navigation must list each page once; unlisted: ${unlisted.join(", ") || "none"}; missing: ${missing.join(", ") || "none"}`,
    );
}

function sidebar(locale: Locale): DefaultTheme.SidebarItem[] {
  const prefix = locale === "zh" ? "/" : "/en/";
  return sections.map(({ title, pages }) => ({
    text: title[locale],
    collapsed: false,
    items: pages.map(([route, page]) => ({ text: page[locale], link: prefix + route })),
  }));
}

export default defineConfig({
  title: "Dougong",
  base: "/dougong/",
  cleanUrls: true,
  lastUpdated: true,
  sitemap: { hostname: site },
  head: [["meta", { name: "theme-color", content: "#9f3f2f" }]],

  locales: {
    root: {
      label: "简体中文",
      lang: "zh-CN",
      description: summary.zh,
      head: social("zh_CN", summary.zh, site),
      themeConfig: {
        nav: [
          { text: "指南", link: "/guide/getting-started", activeMatch: "/guide/" },
          { text: "参考", link: "/reference/core-api", activeMatch: "/reference/" },
          { text: "示例", link: "/examples", activeMatch: "/examples" },
        ],
        sidebar: sidebar("zh"),
        outline: { label: "本页内容", level: [2, 3] },
        docFooter: { prev: "上一页", next: "下一页" },
        editLink: {
          pattern: `${repository}/edit/main/docs/:path`,
          text: "在 GitHub 上编辑此页",
        },
        lastUpdated: { text: "最后更新于" },
        darkModeSwitchLabel: "外观",
        lightModeSwitchTitle: "切换到浅色模式",
        darkModeSwitchTitle: "切换到深色模式",
        sidebarMenuLabel: "菜单",
        returnToTopLabel: "返回顶部",
        langMenuLabel: "切换语言",
        skipToContentLabel: "跳转到内容",
        notFound: {
          title: "页面不存在",
          quote: "这个地址下没有文档。可能是链接过期了，或者这一页还没有写。",
          linkLabel: "回到首页",
          linkText: "回到首页",
        },
        footer: {
          message: "基于 MIT 许可证发布。",
          copyright: "Copyright © 2026-present Dougong contributors",
        },
      },
    },

    en: {
      label: "English",
      lang: "en-US",
      link: "/en/",
      description: summary.en,
      head: social("en_US", summary.en, `${site}en/`),
      themeConfig: {
        nav: [
          { text: "Guide", link: "/en/guide/getting-started", activeMatch: "/en/guide/" },
          { text: "Reference", link: "/en/reference/core-api", activeMatch: "/en/reference/" },
          { text: "Examples", link: "/en/examples", activeMatch: "/en/examples" },
        ],
        sidebar: sidebar("en"),
        outline: { label: "On this page", level: [2, 3] },
        editLink: {
          pattern: `${repository}/edit/main/docs/:path`,
          text: "Edit this page on GitHub",
        },
        notFound: {
          title: "Page not found",
          quote: "There is no document at this address — the link may be stale, or unwritten.",
          linkLabel: "Back to home",
          linkText: "Back to home",
        },
        footer: {
          message: "Released under the MIT License.",
          copyright: "Copyright © 2026-present Dougong contributors",
        },
      },
    },
  },

  themeConfig: {
    socialLinks: [{ icon: "github", link: repository }],
    search: {
      provider: "local",
      options: {
        detailedView: true,
        locales: {
          root: {
            translations: {
              button: { buttonText: "搜索", buttonAriaLabel: "搜索文档" },
              modal: {
                displayDetails: "显示详细列表",
                resetButtonTitle: "清除查询",
                backButtonTitle: "关闭搜索",
                noResultsText: "没有找到结果",
                footer: {
                  selectText: "选择",
                  selectKeyAriaLabel: "回车",
                  navigateText: "导航",
                  navigateUpKeyAriaLabel: "上箭头",
                  navigateDownKeyAriaLabel: "下箭头",
                  closeText: "关闭",
                  closeKeyAriaLabel: "Esc",
                },
              },
            },
          },
        },
      },
    },
  },
});
