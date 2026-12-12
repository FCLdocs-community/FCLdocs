---
title: "移动端原生崩溃（SIGSEGV / SIGABRT）"
fingerprint:
  - "signal 11 (sigsegv)"
  - "sigsegv / sigabrt (native crash)"
  - "fatal signal 11 (sigsegv)"
aliases:
  - "libgl4es.so"
  - "libEGL.so"
  - "libOSMesa"
  - "Problematic frame"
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
related_mods: []
confidence: "high"
status: "reviewed"
---

# 移动端原生崩溃（SIGSEGV / SIGABRT）

## 问题表现

```text
SIGSEGV / SIGABRT (native crash)
Fatal signal 11 (SIGSEGV), code 1
Problematic frame: libgl4es.so / libEGL.so / libOSMesa
```

这类日志通常没有正常的 Java 异常栈，进程直接被杀。

## 这类日志属于什么

- 原生层崩溃，不是普通的 Java 异常。
- 常见于渲染器、显卡驱动、原生库加载失败或内存不足。
- `Problematic frame` 指向启动器自带的 GL 库时，不要先删模组。

## 可能原因

1. 渲染器与设备 GPU/驱动不兼容。
2. 原生库版本不匹配（LWJGL、OpenAL、渲染器 so）。
3. JVM/设备内存不足，被系统强杀。
4. 光影或高负载资源压垮渲染后端。

## 日志定位

1. 找 `Problematic frame`，确认是启动器库还是模组库。
2. 看当前渲染器：Krypton、MobileGlues、Zink、LTW、VirGL。
3. 看是否加载了光影（Iris/OptiFine/Oculus、shaderpacks）。
4. 看退出码：139 通常是 SIGSEGV，137 通常是系统杀进程。

## 排查步骤

1. 换渲染器：Krypton Wrapper → MobileGlues → Zink → LTW，逐个试。
2. 关闭光影，降低渲染距离到 8 区块以下，关闭粒子和动态光源。
3. 适当降低 `-Xmx`，给系统留内存；移动端不要超过设备可用 RAM 的 60%。
4. 更新启动器和渲染器插件；不要混用多个版本的 so。
5. 仍崩溃时再逐个移除最近安装的模组。


## 实战补充（Holy-GL4ES / libgl4es 原生崩溃）

如果日志开头是 `Renderer: Holy-GL4ES`，进入游戏或加载世界后出现：

```text
#  SIGSEGV (0xb) at pc=...
# Problematic frame:
# C  [libgl4es_114.so+0x...]
OpenJDK exited with code : 6
```

说明：

- 崩溃发生在渲染器自带的 gl4es 原生库，不是普通模组 Java 异常，也不是存档损坏。
- Holy-GL4ES 与 Sodium / Iris（以及 Embeddium / Oculus）等渲染、光影模组不兼容；FCL 检测到 GL4ES + Sodium/Embeddium 时也会提示改用 MobileGlues。
- FCL 将 Holy-GL4ES 的 Minecraft 版本上限设为 1.21.4。更高版本请切换至支持该版本的渲染器。
- 日志前面的 `401`、Realms 认证警告和 `unable to launch` 摘要不是这次原生崩溃的原因。

处理：

1. 在 FCL 版本设置里把渲染器从 Holy-GL4ES 换成 MobileGlues（MG）后重启。
2. 换 MG 后仍崩，再换 Zink 或 Krypton 渲染器做对照；先关闭光影并把 `.minecraft/shaderpacks` 里启用的光影移出。
3. 若仍然崩溃，可暂时移出 Sodium / Iris 测试。重新启用前，请核对它们与当前游戏版本和渲染器的兼容性。
4. 更新 FCL 和渲染器插件；如有渲染器缓存，可清理缓存后重试。Android 的 GPU 驱动通常随系统更新。

详见 [Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）](/error/错误码/holy-gl4es-native-crash)。

## 实战补充（退出游戏时 vulkan.adreno.so 崩溃 / exit 6）

如果日志是**正常玩过、退出世界或关闭游戏时**才崩：

```text
Stopping!
# A fatal error has been detected by the Java Runtime Environment:
#  SIGSEGV (0xb) at pc=..., pid=..., tid=...
# Problematic frame:
# C  [vulkan.adreno.so+0x159e8c]
OpenJDK exited with code : 6
```

说明：

- 这是 Adreno 的 Vulkan 驱动在销毁纹理/缓冲区时自己崩了，不是 Java 异常，也不是模组冲突。
- 崩溃发生在退出阶段，世界通常已经保存；先重新进一次存档确认是否正常，不要急着删存档。
- 日志里的 `voicechat` opus/rnnoise/speex/lame 加载失败（`library "libm.so.6" not found`）、`Deleting stream buffers: Invalid operation` 都是次要信息。

处理：

1. 在 FCL 版本设置 → 渲染 → 图形后端选 `opengl`，重启后再试。
2. 先在关闭光影（Iris）的情况下退出测试；仍崩换 Zink 等 OpenGL 渲染器。
3. 如果只在退出时崩、存档正常，可以先这样用，等游戏或渲染器更新；若退出后存档异常，先备份再排查。
4. 不要靠删模组解决，这类帧名在 `vulkan.adreno.so` 的崩溃与模组无关。

## 还解决不了怎么办


请提供：完整堆栈（`Math.floorDiv` 下面的模组行）、复现场景、配置改动。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。
