---
title: "Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）"
fingerprint:
  - "# Problematic frame: # C [libgl4es"
  - "# Problematic frame: # C [libgl4es_114.so"
  - "Problematic frame: C [libgl4es"
aliases:
  - "libgl4es.so+0x"
  - "libgl4es_114.so+0x"
  - "Problematic frame: C [libgl4es_114.so"
keywords:
  - "libgl4es"
  - "holy-gl4es"
  - "gl4es"
  - "sigsegv"
  - "sodium"
  - "iris"
category: "crash"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "unknown"
java_version: "unknown"
related_mods:
  - "sodium"
  - "iris"
confidence: "high"
status: "reviewed"
---

# Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）

## 问题表现

日志开头声明使用 Holy-GL4ES，进入游戏或加载世界后出现 JVM `hs_err`，崩溃帧指向 `libgl4es` 原生库，退出码常为 6：

```text
Renderer: Holy-GL4ES
# A fatal error has been detected by the Java Runtime Environment:
#  SIGSEGV (0xb) at pc=..., pid=..., tid=...
# Problematic frame:
# C  [libgl4es_114.so+0x...]
OpenJDK exited with code : 6
```

有时同一份日志前面还会出现 `Summarize: Application error, unable to launch, exit code = 6`、`Failed to fetch user properties ... Status: 401` 或 Realms `SignedJWT` 警告。它们只是启动器摘要或联网信息，不是这次原生崩溃的原因。

## 这类日志属于什么

- Holy-GL4ES 属于 gl4es 家族，把桌面 OpenGL 调用翻译成 OpenGL ES；它只覆盖 OpenGL 2.1 级能力，对高版本游戏的渲染管线和光影支持有限。
- 当 `Problematic frame` 是 `libgl4es_114.so` / `libgl4es.so` 时，崩溃发生在渲染器原生库里，不是普通的模组 Java 异常，也不是存档损坏。
- FCL 在检测到 GL4ES + Sodium/Embeddium 时本身就会提示：GL4ES 渲染器可能无法运行这些模组，继续启动可能导致游戏崩溃，建议改用 MobileGlues。
- FCL 将 Holy-GL4ES 的 Minecraft 版本上限设为 1.21.4。更高版本请切换至支持该版本的渲染器。

## 可能原因

- Holy-GL4ES 与 Sodium / Iris（或 Embeddium / Oculus）等渲染优化、光影模组不兼容，渲染阶段触发原生段错误。
- 游戏版本高于 Holy-GL4ES 的支持范围，或渲染器插件与当前 FCL / 游戏版本不匹配。
- 开启了光影，或渲染器 so 文件混装了多个版本。
- 设备 GPU 或 GLES 驱动与 gl4es 的兼容性可能影响运行。可检查系统更新或切换渲染器。

## 日志定位

1. 看 `Renderer:`：确认当前是不是 `Holy-GL4ES`。
2. 看 `Problematic frame:`：`libgl4es_114.so` / `libgl4es.so` 指向渲染器原生库。
3. 看模组列表：是否同时加载了 Sodium、Iris、Embeddium、Oculus 等渲染类模组。
4. 看加载阶段：是在启动时崩溃，还是进入世界后渲染阶段崩溃；有 `hs_err_pid*.log` 时以该文件里的崩溃帧为准。

## 解决方法

1. 在 FCL 的版本设置里把 OpenGL 实现方式从 Holy-GL4ES 换成支持当前游戏版本的 MobileGlues（MG），重启后再试。
2. 若仍然崩溃，可尝试设备支持的 Zink 或 Krypton Wrapper 进行对照。
3. 如果换渲染器后还是崩，先关闭光影并把 `.minecraft/shaderpacks` 里启用的光影移出，再暂时移除 Sodium / Iris，确认能否正常进游戏。
4. 确认 Sodium / Iris 的发布说明支持当前游戏版本和渲染器后，再逐个启用。
5. 更新 FCL 和渲染器插件；如有渲染器缓存，可清理缓存后重试。Android 的 GPU 驱动通常随系统更新。

## 不要做的事

- 不要先删存档：原生崩溃发生在渲染器层，与存档损坏无关。
- 不要因为日志里的 `401`、Realms 认证警告或 `unable to launch` 去修账号、删模组或重装游戏。
- 不要长期使用 Holy-GL4ES / VGPU / VirGL 跑高版本游戏或光影。
- Android 设备的 GPU 驱动通常随系统更新。请使用设备厂商提供的更新渠道。

## 还解决不了怎么办

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java、Renderer）
> 2. 完整 mods 列表（重点标出 Sodium / Iris）
> 3. `hs_err` 里的 `Problematic frame` 与信号类型
> 4. 崩溃发生在启动时还是进入世界后
> 5. 完整 latest.log 与 hs_err 日志
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [移动端原生崩溃（SIGSEGV / SIGABRT）](/error/错误码/sigsegv-sigabrt)
- [移动端退出码 6（渲染器/原生库初始化失败）](/error/错误码/exit-code-6)
- [JVM / 本地库崩溃（hs_err）](/error/错误码/hs-err-access-violation)
- [帧缓冲不支持（GL_FRAMEBUFFER_UNSUPPORTED）](/error/错误码/gl-framebuffer-unsupported)
