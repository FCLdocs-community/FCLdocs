---
sidebar_position: 1
title: 错误日志排查
---

# 错误日志排查

本栏目基于社区真实日志整理：先判断日志来源，再按报错特征定位原因。

> 手里有具体报错？直接查 [错误速查表](./错误速查.md)，或到 [错误速查（粘贴日志）](/error/search) 粘贴日志自动匹配。单个报错的完整页面见左侧「错误码详情（按报错）」。

## 第一步：确认日志来源

在开始排查前，先分清手里的是哪一种日志，否则很容易看错方向。

### 客户端日志（玩家自己的游戏）

绝大多数日志属于这一类。特征：

- 启动日志里有 `--launchTarget, forgeclient`（Forge / NeoForge 客户端）
- 目录里存在 `launcher_log`、`latest.log`、`debug.log`、`authlib-injector`、模组日志等
- 日志中出现 `Render thread`（渲染线程）

:::tip 区分「单人集成服务器」
客户端单人游戏时日志里也会出现 `Server thread`、`Preparing level`，这是**单机内置服务端**，不是真正的服务器日志，排查游戏崩溃时不能当成服务端日志排除。
:::

### 服务端日志（开服 / 专用服务器）

真正要单独排除的服务端日志，特征更明确：

- 启动参数里是 `--launchTarget, forgeserver` / `neoforgeserver`（Forge / NeoForge 服务端）
- 出现 `Starting minecraft server version ...`（注意不是 `Starting integrated minecraft server`）
- 目录中存在 `server.properties`、`eula.txt`、`world/` 等
- 出现 `DedicatedServer` 字样

### 重复日志

同一份日志被多次上传时内容几乎一致。本文档在统计时已按内容去重，你排查时也只需看其中一份，避免被重复信息淹没。

## 第二步：按症状找对应分类

| 症状 / 关键报错 | 去看 |
| --- | --- |
| `UnsupportedClassVersionError`、`class file version` | [Java 版本不匹配](./启动与Java/Java版本不匹配.md) |
| `OutOfMemoryError: Java heap space` | [内存不足崩溃](./启动与Java/内存不足.md) |
| `Unrecognized VM option`、`Invalid maximum heap size` | [启动参数错误](./启动与Java/启动参数错误.md) |
| `Missing or unsupported mandatory dependencies`、`which is missing` | [缺少前置模组](./模组相关/缺少前置模组.md) |
| `NoSuchMethodError`、`NoSuchFieldError`、`incompatible mod` | [模组不兼容](./模组相关/模组不兼容.md) |
| `Mixin apply failed`、`InvalidInjectionException` | [Mixin 注入失败](./模组相关/Mixin注入失败.md) |
| `VK_ERROR`、`vkCreate`、`freedreno` | [Vulkan 驱动问题](./渲染与图形/Vulkan驱动问题.md) |
| `GLFW error`、`GL_INVALID`、`OpenGL debug message` | [OpenGL 与 GLFW 错误](./渲染与图形/OpenGL与GLFW错误.md) |
| `ShaderCompileException`、`failed to compile shader` | [着色器编译失败](./渲染与图形/着色器编译失败.md) |
| `Invalid credentials`、`Failed to verify username` | [账号认证失败](./账号与网络/账号认证失败.md) |
| `ConnectException`、`timed out`、`Failed to download` | [网络与下载失败](./账号与网络/网络与下载失败.md) |
| `is corrupt`、`Failed to load world` | [存档损坏](./存档与资源/存档损坏.md) |
| `JsonSyntaxException`、`pack.mcmeta` | [资源包与 JSON 错误](./存档与资源/资源包与JSON错误.md) |
| `Mod loading has failed`、`Could not execute entrypoint stage` | [模组加载失败](./模组相关/模组加载失败.md) |
| `UnsatisfiedLinkError`、`dlopen failed` | [本地库加载失败](./启动与Java/本地库加载失败.md) |
| `ResolutionException`、`zip END header not found` | [启动文件与模块错误](./启动与Java/启动文件与模块错误.md) |
| `AccessDeniedException`、`Permission denied`、`No space left` | [权限与磁盘空间错误](./启动与Java/权限与磁盘空间.md) |
| `Failed to parse recipe`、`Unknown item ID`、`Unable to find model` | [资源与数据错误](./存档与资源/资源与数据错误.md) |
| 想看懂崩溃报告 | [崩溃报告怎么看](./崩溃与异常/崩溃报告怎么看.md) |
| `NullPointerException`、`ClassCastException`、`ExceptionInInitializerError` | [空指针与运行时异常](./崩溃与异常/空指针与运行时异常.md) |
| `Watchdog (Client shutdown...)`、长时间卡死 | [卡死与看门狗](./崩溃与异常/卡死与看门狗.md) |
| 想看所有具体错误对照 | [错误速查表](./错误速查.md) |

## 排查时请提供

反馈问题时，直接发对应日志或崩溃报告，比只发一张「游戏崩溃了」的截图有用得多：

- 游戏日志：游戏目录下 `logs/latest.log`
- 崩溃报告：`crash-reports/` 文件夹
- 启动器日志：启动器导出的 logshare / `launcher_log`
