# FCLdocs 源码审计报告（第一阶段）

> 审计范围：`/home/xiaowei/FCLdocs`（GitHub: FCLdocs-community/FCLdocs）
> 审计时间：2025-12（本地环境 Node v24.23.0 / Yarn 4.9.1）
> 说明：本报告区分【已确认】（读代码/运行可证实）与【推测】（需真机/浏览器进一步验证）。
> 严重程度：P0 阻断/安全 · P1 严重体验/正确性 · P2 一般 · P3 规范/可维护性。

---

## 一、部署与依赖

| # | 级别 | 问题 | 位置 | 状态 |
|---|------|------|------|------|
| D1 | P1 | 同时存在 `yarn.lock` 与 `package-lock.json`，双包管理器锁文件会漂移 | 仓库根 | 已确认 |
| D2 | P2 | Docusaurus 依赖版本范围不一致：`core`/`preset-classic` 为 `^3.7.0`，`plugin-content-docs`/`theme-common` 为 `^3.10.2` | `package.json` | 已确认（实际解析均 3.10.2） |
| D3 | P2 | 无 `.nvmrc`/`.node-version`，本地 Node 24、CI 用 Node 22，Cloudflare Pages 版本未固定 | 仓库根 / workflow | 已确认 |
| D4 | P2 | 未声明 `engines`，`yarn install --immutable` 的可复现性依赖锁与 Node 一致 | `package.json` | 已确认 |
| D5 | P2 | 无 ESLint/Prettier/测试/类型检查，无任何 `*.test.*`，CI 只 build 不校验 | 全仓库 | 已确认 |
| D6 | P3 | 存在 `*.css.bak` 等备份文件（BrandSteps / SlideButton / TermSystem） | `src/components/**` | 已确认 |
| D7 | P3 | GitHub Pages 测试工作流 CNAME 为 `fcl-docs.350430.xyz`，与正式域名不同——测试通道可接受，但需明确不代表生产 | `.github/workflows/deploy.yml` | 已确认 |
| D8 | P2 | `sync:contributors` 脚本**已存在**于 `package.json`（任务描述中"缺失"已过时） | `package.json` | 已确认 |

## 二、首页滚动与渲染（最高优先级）

| # | 级别 | 问题 | 位置 | 状态 |
|---|------|------|------|------|
| H1 | P0 | `useTouchFlickSnap` 在 `touchmove` 中 `preventDefault()`（`passive:false`）后调用 `window.scrollTo()` 强制吸附，直接劫持原生滚动。这是"快滑跳底/重影/连续反向不稳"的根因 | `index_new.js` 799-963 | 已确认 |
| H2 | P0 | `useScrollBlocker`（滚轮/键盘）在 `scroll` 事件里 `window.scrollTo()` 钳位，与原生惯性滚动互相打架，易把页面甩到底部 | `index_new.js` 570-792 | 已确认 |
| H3 | P1 | 场景切换用 `setTimeout(150)` + 级联 `wait()`，快速滚动时旧定时器/旧场景滞后，`displayIndex` 追不上 `activeIndex` → 旧场景残影 | `index_new.js` 990-1025 | 已确认 |
| H4 | P1 | `ScrollScene` 内部用 `setTimeout`（advance/runCatchUp/runMiddleCatchUp）+ 多个 ref 做"逐项追赶"，状态机复杂且定时器可能覆盖新状态 | `index_new.js` 157-314 | 已确认 |
| H5 | P1 | 滚动容器高度硬编码内联 `height: '350vh'`，与 `100dvh` 粘性层在高动态视口（地址栏收放）下不一致 | `index_new.js` 1081 | 已确认 |
| H6 | P1 | 快速滑动一次性跨越多场景后可能出现场景跳变（与 H1/H2/H3 耦合） | 首页整体 | 已确认（代码层面成因） |
| H7 | P2 | `StackedImageCycler` 仅按 `images.length/interval/pause` 作依赖，`images` 内容变化不会重置（当前数据静态，风险低） | `shared.js` 17-71 | 已确认（低风险） |
| H8 | P2 | 首页与回退页共用 `SCENES`，静态回退页（`index_old`）内容与新版一致 —— 已满足"静态回退"要求 | `index_old.js` / `scenes.js` | 已满足 |
| H9 | P2 | `will-change/translateZ` 使用克制（仅 loading overlay），未盲目 GPU 化 —— 现状可接受 | `custom.css` / overlay | 已确认 |

**首页根因结论**：问题是"用命令式 `window.scrollTo` 对抗浏览器原生滚动"的补丁式架构导致。按用户要求，改为**纯原生滚动 + 由滚动进度直接推导场景/条目**，移除两个劫持型 Hook 与全部切换定时器。

## 三、TermSystem 安全与功能

| # | 级别 | 问题 | 位置 | 状态 |
|---|------|------|------|------|
| T1 | P0 | `marked.parse()` 结果直接 `dangerouslySetInnerHTML`，无 HTML 清洗 → 存储型 XSS 风险 | `TermSystem/index.js` 16/40/44/48/151 | 已确认 |
| T2 | P0 | `normalizeTermPath` 仅 `startsWith('term/')`，未拒绝 `..`、未解码 `%2e%2e`，可路径穿越读取任意同源资源 | `TermSystem/index.js` 70-78 | 已确认 |
| T3 | P1 | `:::` admonition、`[brief]/[detail]` 用正则处理，嵌套/跨行易解析错 | `TermSystem/index.js` 9-68 | 已确认 |
| T4 | P1 | 弹窗无焦点陷阱/`role`/`aria-modal`，键盘 Tab 可逃逸到背景 | `TermSystem/index.js` 99-157 | 已确认 |
| T5 | P2 | 异步请求竞态：已用 `requestKeyRef` 丢弃过期响应（部分处理），但同一 TermLink 重复点击 `history.length>0` 直接 return，可接受 | `TermSystem/index.js` 166-199 | 已确认 |

## 四、Remark 插件

| # | 级别 | 问题 | 位置 | 状态 |
|---|------|------|------|------|
| R1 | P1 | `node.children.map(c => c.value || '')` 丢失 `strong/em/code` 等嵌套节点，链接里加粗/斜体被抹平 | `remarkWindowPlugin.js` 33-35 | 已确认 |

## 五、贡献者同步

| # | 级别 | 问题 | 位置 | 状态 |
|---|------|------|------|------|
| S1 | P1 | 同步失败时若有旧快照即 `exitCode=0` 静默成功，旧数据被当新数据，无陈旧标记/时间/告警 | `sync-contributor-commits.mjs` 82-91 | 已确认 |
| S2 | P2 | 未处理 GitHub 限流退避、无最大陈旧时间约束 | 同上 | 已确认 |
| S3 | P2 | 前端 `ContributorList` 仅显示 `generatedAt`，不区分"陈旧" | `ContributorList/index.jsx` 27/131 | 已确认 |

## 六、加载动画

| # | 级别 | 问题 | 位置 | 状态 |
|---|------|------|------|------|
| L1 | P1 | 全局覆写 `history.pushState`，与 Docusaurus 路由生命周期耦合脆弱；SPA 切换可能重复创建/无法关闭 overlay | `loadingOverlay.js` 69-87 | 已确认 |
| L2 | P2 | 已有 `onRouteDidUpdate` 兜底，但 pushState 覆写冗余且可能与路由冲突；`setTimeout(12000)` 未见清理 | `loadingOverlay.js` 53-87/60 | 已确认 |

## 七、其他

| # | 级别 | 问题 | 位置 |
|---|------|------|------|
| O1 | P3 | `docusaurus.config.js` 自定义 `DisableWatchPlugin` 只返回 `watchOptions`，未注册为真实 plugin（作为普通函数放在 plugins 数组里不会被 Docusaurus 调用） | `docusaurus.config.js` 310-328 |
| O2 | P3 | `custom.css` 用 `!important` 设置 html 透明（1 处），可接受但可收敛 | `custom.css` 17-19 |

---

## 推测/待真机验证项（不能在本沙箱下定论）

- 移动端地址栏收放导致的进度抖动（与 H5 相关，改动后用真机验证）。
- 横竖屏切换时的进度连续性。
- 不同浏览器原生惯性滚动手感（iOS Safari / Android Chrome）。
- Playwright E2E 与视觉回归需真实浏览器环境，本沙箱无法执行，标记为**待验证**。
