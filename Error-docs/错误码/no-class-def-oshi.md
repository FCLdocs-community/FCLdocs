---
title: "类初始化失败（NoClassDefFoundError）（系统信息库(oshi)）"
fingerprint:
  - "software: ~~error~~ noclassdeffounderror: could not initialize class oshi.software.os.linux.linuxoperatingsystemffm"
aliases:
  - "software: ~~error~~ noclassdeffounderror: could not initialize class oshi.software.os.linux.linuxoperatingsystemffm"
category: "mods"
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

# 类初始化失败（NoClassDefFoundError）（系统信息库(oshi)）

## 问题表现

类在初始化或加载时失败，常见于本地库或依赖未就绪。

```text
software: ~~error~~ noclassdeffounderror: could not initialize class oshi.software.os.linux.linuxoperatingsystemffm
```


## 可能原因

- 依赖/本地库缺失或不兼容。
- 某个类静态初始化抛错（看 Caused by）。

## 排查方法

- 看缺失/初始化失败的类名，判断所属组件（如 lwjgl/sdl、oshi）。

## 解决方法

1. 补齐对应组件/本地库，统一架构与版本。
2. 展开 Caused by 处理根因。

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

- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [类初始化失败（NoClassDefFoundError）（SDL / LWJGL）](/error/错误码/no-class-def-sdl-lwjgl)
- [找不到类（ClassNotFoundException）](/error/错误码/classnotfoundexception)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
