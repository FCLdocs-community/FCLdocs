---
title: "注册 ID 冲突（ID already registered）"
fingerprint:
  - "illegalargumentexception: id already registered"
  - "id already registered"
aliases:
  - "ID 冲突"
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

# 注册 ID 冲突（ID already registered）

## 问题表现

```text
java.lang.IllegalArgumentException: ID already registered: xxx
```

## 这类日志属于什么

- 两个模组注册了相同的物品/方块/附魔/配方 ID。
- 常见于同一模组装了多个版本，或两个功能重复的模组。

## 排查步骤

1. 在 `mods` 目录搜索同名模组，删除重复版本。
2. 根据报错里的 ID 找到对应的两个模组，二选一移除。
3. 检查整合包里是否同时带了官方版和 fork 版。
4. 更新模组到修复了注册冲突的版本。
5. 仍无法判断时，二分法禁用一半模组定位。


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
