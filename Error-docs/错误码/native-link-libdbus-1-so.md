---
title: "本地库缺失或不兼容（UnsatisfiedLinkError）（libdbus-1.so）"
fingerprint:
  - "caused by: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libdbus-1.so.3(error = dlopen failed: library \"libdbus-1.so.3\" not found)"
  - "caused by: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libdbus-1.so.3(error = undefined symbol: java_org_lwjgl_system_linux_dynamiclinkl"
  - "caused by: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libdbus-1.so.3(error = undefined symbol: java_org_lwjgl_system_linux_dynamiclinkloader_ndlerror)"
aliases:
  - "caused by: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libdbus-1.so.3(error = dlopen failed: library \"libdbus-1.so.3\" not found)"
  - "caused by: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libdbus-1.so.3(error = undefined symbol: java_org_lwjgl_system_linux_dynamiclinkl"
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

# 本地库缺失或不兼容（UnsatisfiedLinkError）（libdbus-1.so）

## 问题表现

程序需要的本地库（.so/.dll）找不到或不兼容，启动/渲染失败。

```text
caused by: java.lang.unsatisfiedlinkerror: failed to dynamically load library: libdbus-1.so.3(error = undefined symbol: java_org_lwjgl_system_linux_dynamiclinkloader_ndlerror)
```
可能涉及：libdbus-1.so.3、libdbus-1.so（以日志为准）。

## 可能原因

- 库文件缺失，或位数/架构不符。
- 依赖的系统库缺失。

## 排查方法

- 看缺失的库名（如 libSDL3.so、vulkan-1.dll）。

## 解决方法

1. 补齐对应运行库或组件。
2. 统一 64/ARM64 架构，重装渲染器；手机端不能单独换驱动，更新系统版本。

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
