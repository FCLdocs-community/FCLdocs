# 部署说明（Cloudflare Pages 生产 / GitHub Pages 测试）

## 结论先行

- **正式生产**：Cloudflare Pages，域名 **https://fcldocs.top**。
- **测试通道**：GitHub Pages（部署到 `docs` 分支），仅用于验证构建产物，**不是生产站点**。
- 两者必须使用**同一份源码、同一把 `yarn.lock`、同一个 Node 版本、同一条构建命令**。

## 统一约定

| 项目 | 约定 | 落地位置 |
|------|------|----------|
| 包管理器 | **只用 Yarn**（Yarn 4.9.1，Corepack） | `packageManager` 字段 |
| 锁文件 | **仅 `yarn.lock`**（已删除 `package-lock.json`） | 仓库根 |
| Node 版本 | **22** | `.nvmrc`（Cloudflare 与 actions/setup-node 均读取） |
| 安装命令 | `yarn install --immutable` | workflow |
| 构建命令 | `yarn build` | workflow / Cloudflare |
| 输出目录 | `build` | workflow / Cloudflare |

## Cloudflare Pages 面板设置（需人工在面板核对）

1. Framework preset：**Docusaurus**（或 None）
2. Build command：`yarn build`
3. Build output directory：`build`
4. 环境变量：
   - `NODE_VERSION=22`（若面板未读取 `.nvmrc` 时兜底）
   - 可选 `YARN_ENABLE_IMMUTABLE_INSTALLS=true`
5. 构建前 `corepack enable` 需可用（Cloudflare 默认 Node 镜像通常已带 Corepack；如无则在 Build command 前置 `corepack enable && yarn build`）。
6. 不要在面板里改成 `npm install` / `npm run build`——会重新引入第二套锁文件语义。

## 域名与 baseUrl

`docusaurus.config.js` 中：

```js
url: 'https://fcldocs.top',
baseUrl: '/',
```

二者为**正确配置，不得擅自修改**。任何部署平台差异都不应改动它们。

## GitHub Pages 测试通道

`.github/workflows/deploy.yml` 会在 push 到 `main/master` 时：
1. `yarn install --immutable`
2. `yarn lint` + `yarn test`（质量门禁）
3. `yarn sync:contributors`
4. `yarn build`
5. 用 `peaceiris/actions-gh-pages` 推到 `docs` 分支（`cname: fcl-docs.350430.xyz`）

该 CNAME 只代表测试通道地址，**与生产域名无关**，不要据此修改 `docusaurus.config.js`。

## 常见问题

- **首次安装报 lockfile 不同步**：本地执行 `yarn install` 生成/更新 `yarn.lock` 后提交。
- **Node 版本不一致导致构建差异**：确认 `.nvmrc` 为 `22`，Cloudflare 环境变量 `NODE_VERSION=22`。
- **不要删除 GitHub Pages 测试工作流**：它是构建产物验证通道。
