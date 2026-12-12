---
title: "手册/数据引用未知物品（CommandSyntaxException）"
fingerprint: ": Invalid icon item stack: com.mojang.brigadier.exceptions.CommandSyntaxException: 未知的物品“botania:terrasteel_barrel” at position #: <--"
aliases:
  - ": Invalid icon item stack: com.mojang.brigadier.exceptions.CommandSyntaxException: 缺少“#” at position #: ...t_building<--"
  - "Caused by: com.mojang.brigadier.exceptions.CommandSyntaxException: 未知的物品“yuushya:get_showblock_item” at position #: <--"
  - ": Invalid icon item stack: com.mojang.brigadier.exceptions.CommandSyntaxException: 未知的物品“industrialforegoing:range_addon"
category: "json"
severity: "degraded"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "1.21.1"
java_version: "21"
related_mods:
count: 64
confidence: "high"
status: "reviewed"
---

# 手册/数据引用未知物品（CommandSyntaxException）

## 问题表现

日志里出现（多为 WARN）：

```text
[Patchouli/]: Invalid icon item stack: com.mojang.brigadier.exceptions.CommandSyntaxException: 未知的物品“botania:terrasteel_barrel”
[Patchouli/]: Invalid extra recipe mapping: ... CommandSyntaxException
```

## 这类日志属于什么

- 手册/任务书/数据包引用了当前环境不存在的物品 ID。
- 多数只是图标/配方显示问题，不一定崩溃。
- 常见于删除了某个模组，但它的 Patchouli 手册还在。

## 可能原因

1. 手册模组引用了已删除模组的物品。
2. 数据包/任务书 ID 写错。
3. 模组版本不匹配。

## 日志定位

1. 看 `未知的物品` 后面的 ID。
2. 判断该 ID 属于哪个模组，是否已安装。
3. 看是 `Invalid icon item stack` 还是 `Invalid extra recipe mapping`。

## 排查步骤

1. 补装对应模组，或删除引用它的手册/数据包。
2. 更新手册模组。
3. 只是显示问题时可暂时忽略。

## 解决方法

### 情况 A：物品模组被删

装回模组，或删除手册中对应条目。

### 情况 B：ID 写错

把数据包/手册更新到与当前游戏版本匹配的版本；仍报就删掉对应条目。

## 还解决不了怎么办


请提供：完整 WARN 行、物品 ID、模组/数据包列表。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

