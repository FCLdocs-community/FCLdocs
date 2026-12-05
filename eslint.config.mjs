import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    ignores: [
      'node_modules/**',
      'build/**',
      '.docusaurus/**',
      'coverage/**',
      'static/**',
      'playwright-report/**',
      'test-results/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { react, 'react-hooks': reactHooks },
    settings: { react: { version: 'detect' } },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': 'off',
      // eslint-plugin-react-hooks v7 的 React Compiler 规则会对既有合法写法大量误报，
      // 保留核心的 exhaustive-deps / rules-of-hooks，其余关闭避免噪音。
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/static-components': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/unsupported-syntax': 'off',
      'react-hooks/incompatible-library': 'off',
    },
  },
  {
    // CommonJS 插件文件（remark 插件、各配置文件）
    files: ['src/plugins/remarkWindowPlugin.js', 'docusaurus.config.js', 'sidebars.js', 'sidebarsFAQ.js', 'sidebarsSuper.js', 'sidebarsError.js', 'sidebarsStinger.js'],
    languageOptions: { sourceType: 'commonjs' },
  },
];
