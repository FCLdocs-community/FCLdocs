---
title: "Forge 补丁/转换失败（Failed to apply patch）"
fingerprint:
  - "failed to apply patch"
  - "cannot apply transform"
aliases:
  - "Failed to apply patch / Cannot apply transform"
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

# Forge 补丁/转换失败（Failed to apply patch）

## 问题表现

```text
Failed to apply patch
Cannot apply transform
```

## 这类日志属于什么

- Forge 的 patch/transform 系统与模组的 Mixin 或 coremod 冲突。
- 常见于 Forge 大版本刚更新、模组还没跟进。

## 排查步骤

1. 把 Forge 更新到该 Minecraft 版本的最新推荐版。
2. 更新日志里提到的冲突模组。
3. 移除旧版 coremod 或重复的 Mixin 模组。
4. 确认没有混用不同 Minecraft 版本的模组。
5. 仍失败时换一个 Forge 构建，或改用 NeoForge。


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
