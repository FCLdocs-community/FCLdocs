// 测试用：模拟 Docusaurus 的 useDocusaurusContext
export default function useDocusaurusContext() {
  return {
    siteConfig: {
      baseUrl: '/',
      title: 'FCLdocs',
    },
    i18n: { currentLocale: 'zh-Hans' },
  };
}
