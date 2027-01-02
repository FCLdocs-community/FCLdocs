const remarkWindowPlugin = require('./src/plugins/remarkWindowPlugin');

const tutorialNavItems = [
  {
    type: 'docSidebar',
    sidebarId: 'docsSidebar',
    label: 'FCL 新手教程',
  },
  {
    type: 'docSidebar',
    sidebarId: 'superDocsSidebar',
    docsPluginId: 'super',
    label: 'FCL 进阶教程',
  },
  {
    type: 'docSidebar',
    sidebarId: 'faqSidebar',
    docsPluginId: 'faq',
    label: 'FAQ 常见问题',
  },
  {
    type: 'docSidebar',
    sidebarId: 'errorSidebar',
    docsPluginId: 'error',
    label: '错误日志排查',
  },
];

const externalNavItems = [
  {
    to: 'https://fcl.miawa.cn/',
    label: 'FCL 官方文档',
    className: 'navbar-external-link',
  },
  {
    to: 'https://github.com/FCL-Team/FoldCraftLauncher',
    label: 'FCL 代码仓库',
    className: 'navbar-external-link',
  },
  {
    to: 'https://foldcraftlauncher.cn',
    label: 'FCL 下载站(非官方)',
    className: 'navbar-external-link',
  },
];

module.exports = {
  title: 'FCL 社区文档',
  tagline: 'Documentation',
  url: 'https://fcldocs.top',
  baseUrl: '/',
  onBrokenLinks: 'throw',
  markdown: {
    hooks: {
      onBrokenMarkdownLinks: 'warn',
    },
  },
  favicon: 'img/favicon.ico',
  organizationName: 'Fcl-community',
  projectName: 'FCLdocs',

  i18n: {
    defaultLocale: 'zh-Hans',
    locales: ['zh-Hans'],
  },

  presets: [
    [
      '@docusaurus/preset-classic',
      {
        docs: {
          path: 'docs',
          routeBasePath: 'docs',
          sidebarPath: require.resolve('./sidebars.js'),
          editUrl: 'https://github.com/FCLdocs-community/FCLdocs/edit/main/',
          remarkPlugins: [remarkWindowPlugin],
        },

        blog: {
          showReadingTime: true,
        },

        theme: {
          customCss: require.resolve('./src/css/custom.css'),
        },
      },
    ],
  ],

  themes: [
    [
      require.resolve('@easyops-cn/docusaurus-search-local'),
      {
        indexDocs: true,
        indexBlog: false,
        indexPages: false,

        docsRouteBasePath: ['/docs', '/FAQ', '/SuperDocs', '/error'],
        blogRouteBasePath: '/blog',

        language: ['zh', 'en'],
        hashed: true,

        highlightSearchTermsOnTargetPage: false,
        searchResultLimits: 10,
        searchResultContextMaxLength: 50,

        searchBarShortcut: true,
        searchBarShortcutHint: true,

        // /docs、/FAQ、/SuperDocs 各自独立索引
        searchContextByPaths: [
          {
            path: '/docs',
            label: '新手教程文档',
          },
          {
            path: '/FAQ',
            label: '常见问题',
          },
          {
            path: '/SuperDocs',
            label: '进阶教程文档',
          },
          {
            path: '/error',
            label: '错误日志排查',
          },
        ],

        // 不匹配任何 path 的页面（如首页 /）可以搜索所有上下文
        useAllContextsWithNoSearchContext: true,
      },
    ],
  ],

  themeConfig: {
    colorMode: {
      defaultMode: 'dark',
      respectPrefersColorScheme: false,
    },

    navbar: {
      title: 'FCL 社区教程',
      logo: {
        alt: 'FCL 教程',
        src: 'img/fcl-icon.png',
        width: 32,
        height: 32,
        href: '/',
      },

      items: [
        {
          type: 'dropdown',
          label: 'FCL 教程',
          position: 'left',
          className: 'fcl-desktop-dropdown',
          items: tutorialNavItems,
        },

        {
          type: 'dropdown',
          label: '相关外部链接',
          position: 'left',
          className: 'fcl-desktop-dropdown',
          items: externalNavItems,
        },

        // 手机端保持原来的平铺导航，仅在桌面端隐藏
        ...tutorialNavItems.map((item) => ({
          ...item,
          position: 'left',
          className: 'fcl-mobile-only',
        })),

        ...externalNavItems.map((item) => ({
          ...item,
          position: 'left',
          className: `${item.className} fcl-mobile-only`,
        })),

        {
          to: '/about',
          label: '关于本站',
          position: 'left',
        },

        {
          to: '/blog',
          label: '更新内容',
          position: 'left',
        },
      ],
    },
  },

  headTags: [
    {
      tagName: 'style',
      attributes: {},
      innerHTML: `
        #fcl-site-bg {
          position: fixed; inset: 0; z-index: -1;
          background:
            linear-gradient(rgba(255,255,255,0.15), rgba(255,255,255,0.15)),
            url('/img/bj/樱花-浅.png') center / cover no-repeat;
        }

        html[data-theme='dark'] #fcl-site-bg {
          background:
            linear-gradient(rgba(13,15,20,0.25), rgba(13,15,20,0.25)),
            url('/img/bj/樱花-暗.png') center / cover no-repeat;
        }

        #fcl-loading-overlay {
          position: fixed; inset: 0; z-index: 99999;
          display: flex; flex-direction: column;
          align-items: center; justify-content: center;
          background: #0d0f14; color: #e8e8e8;
          transition: opacity 0.35s ease;
          will-change: opacity;
        }

        #fcl-loading-overlay[data-theme='light'] {
          background: #ffffff; color: #1c1e21;
        }

        #fcl-loading-overlay.fcl-loading-hidden {
          opacity: 0; pointer-events: none;
        }

        #fcl-loading-overlay .fcl-loading-spinner {
          width: 42px; height: 42px; border-radius: 50%;
          border: 3px solid rgba(128,128,128,0.3);
          border-top-color: #25c2a0;
          animation: fcl-loading-spin 0.8s linear infinite;
        }

        #fcl-loading-overlay .fcl-loading-text {
          margin-top: 14px; font-size: 15px;
          font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
          letter-spacing: 2px; opacity: 0.8;
        }

        @keyframes fcl-loading-spin {
          to { transform: rotate(360deg); }
        }
      `,
    },

    {
      tagName: 'script',
      attributes: {},
      innerHTML: `
        (function () {
          var theme = 'dark';

          try {
            theme = localStorage.getItem('theme') || 'dark';
          } catch (e) {}

          document.documentElement.setAttribute('data-theme', theme);

          var bg = document.createElement('div');
          bg.id = 'fcl-site-bg';
          document.documentElement.appendChild(bg);

          if (location.pathname === '/') {
            var overlay = document.createElement('div');
            overlay.id = 'fcl-loading-overlay';
            overlay.setAttribute(
              'data-theme',
              theme === 'light' ? 'light' : 'dark'
            );

            overlay.innerHTML =
              '<div class="fcl-loading-spinner"></div>' +
              '<div class="fcl-loading-text">FCL 社区文档</div>';

            (document.body || document.documentElement).appendChild(overlay);
          }
        })();
      `,
    },
  ],

  clientModules: [
    require.resolve('./src/clientModules/loadingOverlay.js'),
    require.resolve('./src/clientModules/preloadDiagnostics.js'),
  ],

  plugins: [
    // FAQ 独立 docs plugin
    [
      '@docusaurus/plugin-content-docs',
      {
        id: 'faq',
        path: 'FAQ',
        routeBasePath: 'FAQ',
        sidebarPath: require.resolve('./sidebarsFAQ.js'),
        editUrl: 'https://github.com/FCLdocs-community/FCLdocs/edit/main/',
        remarkPlugins: [remarkWindowPlugin],
      },
    ],

    // SuperDocs 独立 docs plugin
    [
      '@docusaurus/plugin-content-docs',
      {
        id: 'super',
        path: 'SuperDocs',
        routeBasePath: 'SuperDocs',
        sidebarPath: require.resolve('./sidebarsSuper.js'),
        editUrl: 'https://github.com/FCLdocs-community/FCLdocs/edit/main/',
        remarkPlugins: [remarkWindowPlugin],
      },
    ],

    // error（错误日志排查）独立 docs plugin
    [
      '@docusaurus/plugin-content-docs',
      {
        id: 'error',
        path: 'Error-docs',
        routeBasePath: 'error',
        sidebarPath: require.resolve('./sidebarsError.js'),
        editUrl: 'https://github.com/FCLdocs-community/FCLdocs/edit/main/',
        remarkPlugins: [remarkWindowPlugin],
      },
    ],

    // stinger（花絮）独立 docs plugin（暂不加入导航，等确认后再挂）
    [
      '@docusaurus/plugin-content-docs',
      {
        id: 'stinger',
        path: 'stinger',
        routeBasePath: 'stinger',
        sidebarPath: require.resolve('./sidebarsStinger.js'),
        editUrl: 'https://github.com/FCLdocs-community/FCLdocs/edit/main/',
        remarkPlugins: [remarkWindowPlugin],
      },
    ],

    // 保留原有 Watch 配置
    function DisableWatchPlugin(context, options) {
      return {
        name: 'disable-watch-plugin',
        configureWebpack(config, isServer, utils) {
          return {
            watchOptions: {
              poll: 1000,
              ignored: [
                '**/node_modules/**',
                '/data/**',
                '/data/data/**',
              ],
            },
          };
        },
      };
    },
  ],
};
