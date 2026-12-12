---
title: "Fabric Loader 未初始化（Fabric Loader is not initialized）"
fingerprint:
  - "java.lang.illegalstateexception: fabric loader is not initialized"
aliases:
  - "Fabric Loader is not initialized"
category: "mods"
severity: "blocking"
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

# Fabric Loader 未初始化（Fabric Loader is not initialized）

## 问题表现

```text
java.lang.IllegalStateException: Fabric Loader is not initialized
```

## 这类日志属于什么

- Fabric Loader 没有正确加载，通常是安装不完整或版本不匹配。
- 也可能是在非 Fabric 环境里运行了依赖 Fabric API 的模组。

## 排查步骤

1. 用官方 Fabric Installer 或启动器重新安装对应版本的 Fabric Loader。
2. 确认启动的是 Fabric 版本，而不是原版/Forge 版本。
3. 检查 `fabric-loader` 版本与 Minecraft 版本是否匹配。
4. 删除损坏的版本目录后重装，不要手动拼 libraries。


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
