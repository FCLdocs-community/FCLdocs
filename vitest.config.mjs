import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  // 本项目组件用 .js 承载 JSX（Docusaurus 默认支持），Vitest 需显式按 jsx 解析 src 下的 .js
  esbuild: {
    loader: 'jsx',
    include: /src\/.*\.(js|jsx)$/,
    exclude: /node_modules/,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.js'],
    include: ['src/**/*.test.{js,jsx}', 'tests/**/*.test.{js,jsx}'],
    css: false,
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      include: [
        'src/components/home/snapData.js',
        'src/components/TermSystem/termUtils.js',
        'src/plugins/remarkWindowPlugin.js',
      ],
    },
  },
  resolve: {
    alias: {
      '@site': rootDir,
      '@theme/Layout': path.resolve(rootDir, 'tests/mocks/Layout.js'),
      '@docusaurus/useBaseUrl': path.resolve(rootDir, 'tests/mocks/useBaseUrl.js'),
      '@docusaurus/useDocusaurusContext': path.resolve(
        rootDir,
        'tests/mocks/useDocusaurusContext.js'
      ),
    },
  },
});
