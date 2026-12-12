---
title: "客户端与服务端模组列表不一致（Mismatched mod list）"
fingerprint:
  - "java.io.ioexception: mismatched mod list"
  - "mismatched mod list"
aliases:
  - "客户端与服务端模组不一致"
category: "network"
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

# 客户端与服务端模组列表不一致（Mismatched mod list）

## 问题表现

```text
java.io.IOException: Mismatched mod list
```

## 这类日志属于什么

- 客户端和服务端加载的模组 ID/版本不一致。
- 常见于联机时客户端多装/少装、或两端模组版本不同。

## 排查步骤

1. 对比两端 `mods` 列表，确保模组 ID 和版本完全一致。
2. 客户端可以多装纯客户端模组（小地图、光影），但不能缺少服务端模组。
3. 核对服务端要求客户端安装的模组及其版本。仅服务端使用的模组通常无需在客户端安装。
4. 更新整合包后两端一起更新，不要只更新一端。
5. 仍不一致时，导出两端模组列表逐个比对。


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
