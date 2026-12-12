---
title: "本地库缺失或不兼容（UnsatisfiedLinkError）"
fingerprint:
  - "java.lang.UnsatisfiedLinkError: ... dlopen failed: library \"...\" not found / Failed to locate library: ..."
  - "java.lang.unsatisfiedlinkerror: can't load library: <path>"
  - "java.lang.unsatisfiedlinkerror: no zip in java.library.path"
  - "java.lang.unsatisfiedlinkerror: org.libsdl.sdl.sdl_init_timer()i"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.unsatisfiedlinkerror: ＜path＞ dlopen failed: \"/data/data/com.tungsten.fcl/cache/fclauncher/lwjgl_u0_a289/3.3.3-snapshot+snapshot/arm64/l"
aliases:
  - "dlopen failed"
  - "Failed to locate library"
  - "no ... in java.library.path"
  - "java.lang.unsatisfiedlinkerror: no zip in java.library.path"
  - "java.lang.unsatisfiedlinkerror: no sherpa-onnx-jni in java.library.path: <path>"
  - "java.lang.unsatisfiedlinkerror: can't load library: <path>"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.unsatisfiedlinkerror: <path> dlopen failed: \"/data/data/com.tungsten.fcl/cache/fclauncher/"
  - "java.lang.unsatisfiedlinkerror: org.libsdl.sdl.sdl_init_timer()i"
  - "java.lang.runtimeexception: java.lang.unsatisfiedlinkerror: can't load library: <path>"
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
count: 1356
confidence: "high"
status: "reviewed"
---

# 本地库缺失或不兼容（UnsatisfiedLinkError）

## 问题表现

程序需要的本地库（.so/.dll）找不到或不兼容，启动/渲染失败。

```text
caused by: java.lang.exceptionininitializererror: exception java.lang.unsatisfiedlinkerror: ＜path＞ dlopen failed: "/data/data/com.tungsten.fcl/cache/fclauncher/lwjgl_u0_a289/3.3.3-snapshot+snapshot/arm64/l
```


## 可能原因

- 库文件缺失，或位数/架构不符。
- 依赖的系统库缺失。

## 排查方法

- 看缺失的库名（如 libSDL3.so、vulkan-1.dll）。

## 解决方法

1. 补齐对应运行库或组件。
2. 统一 64/ARM64 架构，重装渲染器；手机端不能单独换驱动，更新系统版本。

## 实战补充（移动端 LWJGL 原生库）

移动端出现：

```text
java.lang.UnsatisfiedLinkError: liblwjglxx.so / libopenal.so
```

优先处理：

1. 先把 FCL 更新到最新版，多数原生库问题会在新版修复。
2. 确认启动器自带的 LWJGL 版本与游戏版本匹配。
3. 不要手动往 `mods` 或游戏目录塞 so 文件。
4. 仍失败时换渲染器或换启动器版本测试。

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

- [本地库缺失或不兼容（UnsatisfiedLinkError）（libc.so）](/error/错误码/native-link-libc-so)
- [本地库缺失或不兼容（UnsatisfiedLinkError）（libsdl3.so）](/error/错误码/native-link-libsdl3-so)
- [本地库缺失或不兼容（UnsatisfiedLinkError）（vulkan-1.dll）](/error/错误码/native-link-vulkan-1-dll)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
