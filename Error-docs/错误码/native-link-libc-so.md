---
title: "本地库缺失或不兼容（UnsatisfiedLinkError）（libc.so）"
fingerprint:
  - "java.lang.unsatisfiedlinkerror: <path> dlopen failed: library \"libc.so.6\" not found"
  - "java.lang.unsatisfiedlinkerror: <path> dlopen failed: library \"libc.so.6\" not found: needed by <path> in namespace clns-9"
  - "java.lang.unsatisfiedlinkerror: <path> dlopen failed: library \"libc.so.6\" not found: needed by <path> in namespace clns-4"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.runtimeexception: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libc.so.6(error = undefined symbol: java_org_lwjgl_system_linux_dynamiclinkloader_nd"
aliases:
  - "java.lang.unsatisfiedlinkerror: <path> dlopen failed: library \"libc.so.6\" not found: needed by <path> in namespace classloader-namespace"
  - "java.lang.unsatisfiedlinkerror: <path> dlopen failed: library \"libc.so.6\" not found: needed by <path> in namespace clns-9"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.runtimeexception: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libc"
  - "java.lang.unsatisfiedlinkerror: <path> dlopen failed: library \"libc.so.6\" not found: needed by <path> in namespace clns-10"
  - "java.lang.unsatisfiedlinkerror: <path> dlopen failed: library \"libc.so.6\" not found: needed by <path> in namespace clns-4"
  - "java.lang.unsatisfiedlinkerror: <path> dlopen failed: library \"libc.so.6\" not found"
category: "native"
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

# 本地库缺失或不兼容（UnsatisfiedLinkError）（libc.so）

## 问题表现

程序需要的本地库（.so/.dll）找不到或不兼容，启动/渲染失败。

```text
caused by: java.lang.exceptionininitializererror: exception java.lang.runtimeexception: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libc.so.6(error = undefined symbol: java_org_lwjgl_system_linux_dynamiclinkloader_ndlerror) [in thread "render thread"]
```
可能涉及：libc.so.6、libc.so（以日志为准）。

## 可能原因

- 库文件缺失，或位数/架构不符。
- 依赖的系统库缺失。

## 排查方法

- 看缺失的库名（如 libSDL3.so、vulkan-1.dll）。

## 解决方法

1. 补齐对应运行库或组件。
2. 统一 64/ARM64 架构，重装渲染器；手机端不能单独换驱动，更新系统版本。

## 移动端：Krypton + JNA 加载 libc.so.6 失败

如果日志同时有：

```text
Renderer: Krypton Wrapper
Description: Loading JNA
java.lang.UnsatisfiedLinkError: .../jnaXXXX.tmp: dlopen failed: library "libc.so.6" not found
```

说明当前用的是 **Krypton Wrapper（KW）**，JNA 在加载临时库时找不到 `libc.so.6`。
同一份日志里的 `No SystemInfoProvider found`、`NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform` 通常是次要错误。

处理顺序：

1. **换渲染器：KW → MG（MobileGlues）**。FCL 长按“启动”选择 MobileGlues，然后重启。
2. 把 FCL 更新到最新版（旧版本对 JNA/新 Forge 的兼容更差）。
3. 清理 `cache/fclauncher/jna` 下的临时文件后重试。
4. 仍失败再换 Java 版本或整合包版本。

KW 是默认渲染器，但移动端遇到 JNA/libc 类问题时，优先换 MG 通常比继续修 KW 更快。

## 还解决不了怎么办

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [本地库缺失或不兼容（UnsatisfiedLinkError）（libsdl3.so）](/error/错误码/native-link-libsdl3-so)
- [本地库缺失或不兼容（UnsatisfiedLinkError）（vulkan-1.dll）](/error/错误码/native-link-vulkan-1-dll)
- [本地库缺失或不兼容（UnsatisfiedLinkError）](/error/错误码/unsatisfied-link-error)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
