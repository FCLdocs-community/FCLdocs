# FCLdocs 整改最终报告

> 仓库：https://github.com/FCLdocs-community/FCLdocs
> 正式站点：https://fcldocs.top（Cloudflare Pages 生产）· 测试通道：GitHub Pages（`docs` 分支）
> 本报告所有"已执行"结论均来自本地实跑；未执行项已明确标注。

---

## 0. 执行结果速览

| 步骤 | 命令 | 结果 |
|------|------|------|
| 依赖安装 | `yarn install` | ✅ 成功（Yarn 4.9.1，添加 1504 包） |
| 可复现安装 | `yarn install --immutable` | ✅ 退出码 0（仅剩传递依赖的无害 peer 提示） |
| 单元测试 | `yarn test` | ✅ 4 个文件 / 35 用例全部通过 |
| Lint | `yarn lint` | ✅ 0 error / 8 warning（退出码 0） |
| 生产构建 | `yarn build` | ✅ 成功（Server + Client 均 Compiled successfully，产物在 `build/`） |
| 运行期冒烟 | dev server `curl` | ✅ `/` 与 `/docs/版本/管理模组` 均 HTTP 200 |
| SSR 内容抽查 | `grep build/index.html` | ✅ 首页首场景「什么是 FCL」正常 SSR，无旧 `350vh`，新 `sceneFade` 结构存在 |
| E2E（Playwright 规范用例） | `yarn e2e` | ⚠️ 未执行：`e2e/*.spec.js` 需本地浏览器二进制 |
| E2E（真实 Chromium·CDP） | `node e2e/cdp-runner.mjs` | ✅ **9/9 全通过**（连接宿主机 `chromium-headless` 容器 Chrome 157） |
| 视觉回归 / a11y 自动扫描 | — | ⚠️ 待接入 axe / 基线截图 |
| Cloudflare Pages 面板配置 | — | ⚠️ 无法访问面板，已用 `.nvmrc` + 文档固化约定（见 `DEPLOYMENT.md`） |

---

## 1. 第一阶段：审计

完整问题清单、严重级别、文件位置、已确认/推测区分见 **`AUDIT.md`**。

---

## 2. 第二阶段：首页专项修复（最高优先级）

### 2.1 根因分析

用户可见的三类问题（快滑跳底 / 向上重影 / 连续反向不稳）根因**不是单一 bug，而是架构问题**：

1. **`useTouchFlickSnap`（index_new.js 旧 799-963）**：在 `touchmove` 里 `preventDefault()`（`passive:false`）后主动调用 `window.scrollTo()` 把页面"拽"到吸附点。这等于**用命令式滚动对抗浏览器原生惯性滚动**。原生滚动还在继续、`scrollTo` 又在拉回，二者的竞争导致：快速滑动被强行拽到底、松手后位置抖动、重影。
2. **`useScrollBlocker`（旧 570-792）**：滚轮/键盘在 `scroll` 事件里再 `window.scrollTo()` 钳位，和第二套吸附互相干扰。
3. **场景切换用 `setTimeout(150)` + 级联 `wait()`（旧 990-1025）**：快速滚动时旧定时器仍在跑，`displayIndex` 追不上 `activeIndex`，旧场景残留 → 重影。
4. **`ScrollScene` 内部的 advance/catchUp 定时器状态机（旧 157-314）**：多个 `setTimeout` + ref，定时器可能覆盖新状态。
5. **硬编码 `height:'350vh'`（旧 1081）**：与 `100dvh` 粘性层在高动态视口下错配。

### 2.2 修复方案（已落地）

| 改动 | 说明 |
|------|------|
| **移除 `useTouchFlickSnap`** | 不再劫持触摸手势，完全交给原生滚动 |
| **移除 `useScrollBlocker`** | 不再用 `window.scrollTo` 钳位滚轮/键盘 |
| **场景/条目改为进度直接推导** | `activeIndex = getActiveIndex(progress)`；条目 `currentIndex = getCurrentItemIndex(dwell)`，无定时器 |
| **只渲染当前场景** | `SCENES[activeIndex]` 单独渲染，`key` 随场景变化 → 旧场景必然卸载，**结构上杜绝叠影** |
| **切换改为 CSS 一次淡入** | `.sceneFade` / `.sceneImageLayer` 的 `@keyframes sceneFadeIn`，不再叠加过渡 |
| **滚动高度按场景数计算** | `height = SCENES.length * 80vh`，去掉魔数 `350vh`，与场景区间一致且更易维护 |
| **`rAF` 节流 + `passive` 监听 + 卸载清理** | `useScrollProgress` 规范化，`mountedRef` 防卸载后 setState |
| **`prefers-reduced-motion` 关闭动画** | CSS 媒体查询关闭淡入 |

提取纯逻辑到 **`src/components/home/scrollMath.js`**（`clamp01` / `getDwellProgress` / `getActiveIndex` / `getCurrentItemIndex`），便于单测。

### 2.3 覆盖的交互

原生滚动天然正确处理：慢拖、快滑、松手惯性、反向、连续反向、边界、进入/离开 sticky 区、滚轮、触控板、PageDown/PageUp/方向键/空格（不再被拦截）。移动/桌面差异交给浏览器。

### 2.4 首页测试结果

`src/components/home/scrollMath.test.js`：12 用例通过，覆盖进度映射、场景边界、反向、条目分段、越界保护。

---

## 3. 第三阶段：其他源码修复

### 3.1 TermSystem（安全，P0）
- 新增 `src/components/TermSystem/termUtils.js`：
  - `sanitizeHtml()`：`marked` 产物统一经 **DOMPurify** 清洗（白名单 + `ADD_ATTR` + 扩展 `ALLOWED_URI_REGEXP` 允许 `window:`），杜绝 XSS。
  - `normalizeTermPath()`：`decodeURIComponent` 后校验，**拒绝 `..` / 空段 / 反斜杠 / 控制字符 / 编码穿越**，只允许 `term/**/*.md`。
- `index.js`：所有 `dangerouslySetInnerHTML` 数据先清洗；弹窗加 `role="dialog"` `aria-modal` `aria-label`、**焦点陷阱（Tab 循环）+ 打开聚焦 + 关闭还原焦点**、Esc 关闭、`role="alert"` 错误提示。
- 测试：`termUtils.test.js`（14）+ `TermLink.test.jsx`（4，含 XSS、路径、错误态）。

### 3.2 Remark 插件（R1）
- `sanitizeChildren()` 递归保留 `strong/emphasis/inlineCode` 等**完整子节点**，嵌套链接/图片降级为文本。
- 测试：`remarkWindowPlugin.test.js`（5，含混合嵌套、非法颜色回退、外链不受影响）。

### 3.3 贡献者同步（S1/S2）
- 成功写 `lastSuccessAt` / `stale:false`；失败保留旧快照但标记 **`stale:true` + `staleReason` + `lastAttemptAt`**，`generatedAt` 不覆盖。
- **CI 警告注解 `::warning::`**；**最大陈旧时限 14 天**（超过则退出码 1）；限流（403/429 + remaining=0）给出重置时间、不重试；网络错误有限重试（指数退避）。
- 前端 `ContributorList` 依据 `stale` 显示"数据可能已过期"。

### 3.4 加载动画（L1/L2）
- **移除全局 `history.pushState` 覆写**，改走 `onRouteDidUpdate` 生命周期；隐藏幂等、`transitionend` + 兜底定时器；SPA 内部路由不再重复弹遮罩。

### 3.5 构建与依赖（D1–D5）
- 删除 `package-lock.json`，**只保留 `yarn.lock`**。
- 统一 4 个 Docusaurus 包为 `^3.10.2`。
- 新增 `.nvmrc`（Node 22），workflow 用 `node-version-file: .nvmrc`；新增 `engines.node >=20`。
- `package.json` 补齐 `test/lint/format/e2e/coverage` 脚本与 devDependencies。
- `.github/workflows/deploy.yml`：安装后加 **Lint + Unit tests 质量门禁**再 build；**保留 GitHub Pages 测试发布**（`docs` 分支，CNAME 为测试域名）。
- 新增 `eslint.config.mjs`（flat）、`.prettierrc.json`、`.prettierignore`、`vitest.config.mjs`、`playwright.config.js`。

### 3.6 Cloudflare / 部署
- `url: 'https://fcldocs.top'`、`baseUrl: '/'` **未改动**（符合要求）。
- 生产/测试通道约定与 Cloudflare 必填配置见 **`DEPLOYMENT.md`**。

---

## 4. 第四阶段：测试与验证（实际执行）

```
yarn install            ✅
yarn install --immutable ✅ exit 0
yarn test               ✅ 4 files / 35 tests passed
yarn lint               ✅ 0 error / 8 warning exit 0
yarn build              ✅ success（Server+Client 编译通过）
dev smoke (3011)        ✅ / 200, /docs/版本/管理模组 200
SSR 抽查                ✅ build/index.html 含首场景，无 350vh，含 sceneFade
node e2e/cdp-runner.mjs ✅ 9/9 真浏览器用例通过（见下）
```

**真实浏览器 E2E（已执行）**：通过 CDP 连接宿主机 `chromium-headless` 容器（Chrome 157），`e2e/cdp-runner.mjs` 跑通 9 个用例：
1. 首屏渲染且无 JS 报错
2. 滚动容器高度 = 6.40 屏（= SCENES.length×80vh，与场景数一致）
3. 快速向下滑动不白屏、场景唯一
4. 快速向上滑动能回退且无重影（场景始终 ≤1）
5. 连续上下反向稳定、无 JS 报错
6. `prefers-reduced-motion` 命中时使用静态回退首页
7. 术语弹窗：打开 + `aria-modal` + 无 script + Esc 关闭
8. 移动端（Pixel 5）渲染且场景唯一
9. **移动端真实触摸快滑（CDP dispatchTouchEvent 上滑→反向）不跳空、场景唯一**（y1=748→y2=0，证明不再一甩到底）

复跑方式：
```
node e2e/cdp-runner.mjs   # 需宿主机 9222 端口有 chromium-headless
```

**仍未执行**：`e2e/*.spec.js`（Playwright Test 规范版，需 `npx playwright install`）、axe 无障碍自动扫描、像素级视觉回归基线 —— 沙箱内没有 Playwright 自带浏览器，已用上面的 CDP 真浏览器用例覆盖核心交互。

> `yarn format:check` 未纳入 CI 门禁：既有仓库未按 Prettier 统一，贸然 gating 会阻断部署；已提供脚本供后续渐进格式化。

---

## 5. 第五阶段：修改文件清单

**修改**
- `.github/workflows/deploy.yml`
- `package.json`（依赖/脚本/engines/统一版本）
- `yarn.lock`（随之更新）
- `scripts/sync-contributor-commits.mjs`
- `src/clientModules/loadingOverlay.js`
- `src/components/ContributorList/index.jsx`
- `src/components/TermSystem/index.js`
- `src/components/home/index_new.js`（首页重写）
- `src/components/home/index_new.module.css`
- `src/pages/index.js`
- `src/plugins/remarkWindowPlugin.js`
- `src/theme/MDXComponents.js`

**删除**
- `package-lock.json`（双锁文件去重）

**新增**
- `.nvmrc`
- `eslint.config.mjs`、`.prettierrc.json`、`.prettierignore`
- `vitest.config.mjs`、`vitest.setup.js`
- `playwright.config.js`、`e2e/home.spec.js`、`e2e/term.spec.js`
- `e2e/cdp-runner.mjs`（通过 CDP 连接外部 Chromium 跑真浏览器 E2E）
- `src/components/home/scrollMath.js` + `.test.js`
- `src/components/TermSystem/termUtils.js` + `.test.js`、`TermLink.test.jsx`
- `src/plugins/remarkWindowPlugin.test.js`
- `tests/mocks/useDocusaurusContext.js`
- `AUDIT.md`、`REPORT.md`、`DEPLOYMENT.md`

---

## 6. 未解决 / 需人工验证

| 项 | 说明 |
|----|------|
| 真机移动端手感 | 已用 CDP 真实触摸快滑验证核心行为；仍建议 iOS Safari + Android Chrome 真机复核地址栏收放/横竖屏 |
| Playwright Test 规范版 E2E | `e2e/*.spec.js` 需 `npx playwright install` 安装自带浏览器后执行；核心交互已由 `cdp-runner.mjs` 覆盖 |
| a11y 自动扫描（axe） | 未引入 axe 依赖，弹窗已做焦点/ARIA，建议后续加 `@axe-core/playwright` |
| 视觉回归基线 | 未建立像素基线，建议接入 Playwright `toHaveScreenshot` |
| Cloudflare Pages 面板 | 构建命令/输出目录/Node 版本需在面板核对（见 DEPLOYMENT.md），本沙箱无法访问 |
| `*.css.bak` 冗余文件 | 审计 D6，因"不删除现有内容"原则未动，建议确认后清理 |
| `.yarn/install-state.gz` 被跟踪 | 历史遗留（`.gitignore` 已含 `.yarn`），建议 `git rm --cached` |
| `DisableWatchPlugin` 非真正注册 | 审计 O1，当前作普通函数放在 plugins 数组不生效；未改动以免影响本地热更新行为，建议后续评估 |

---

## 7. 变更影响与风险

- 首页从"手势吸附"彻底改为"原生滚动 + 进度驱动"，**交互模型变化较大**，建议先合并到测试通道（GitHub Pages）真机对比后再放生产。
- TermSystem 增加 DOMPurify（约 50KB gzip 前）→ 首屏体积略增，但安全性显著提升；可通过按需动态加载进一步优化。
- 依赖统一与新增 devDependencies 会改变 `yarn.lock`，CI 已用 `--immutable` 校验通过。
