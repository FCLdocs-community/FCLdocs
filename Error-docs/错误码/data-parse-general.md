---
title: "资源 / 数据内容不匹配（配方、物品、模型）（通用）"
fingerprint:
  - "[render thread/error]: parsing error loading custom advancement lootr:100loot: missing criteria, expected to find a jsonobject"
  - "[render thread/error]: parsing error loading custom advancement legendary_monsters:defeat_ambusher: expected item to be an item, was unknown string 'legendary_m"
  - "[render thread/warn] [patchouli/]: invalid icon item stack: com.mojang.brigadier.exceptions.commandsyntaxexception"
  - "[Render thread/ERROR]: Parsing error loading custom advancement legendary_monsters:defeat_ambusher: Expected item to be an item, was unknown string 'legendary_monsters:ancient_dripstone_shard'"
aliases:
  - "[render thread/error]: parsing error loading custom advancement kaleidoscope_dim_wine:the_bumblezone_mead_essence: expected item to be an item, was unknown stri"
  - "[render thread/warn] [patchouli/]: invalid extra recipe mapping"
  - "[Render thread/WARN] [Patchouli/]: Invalid icon item stack: com.mojang.brigadier.exceptions.CommandSyntaxException: 未知的物品“botania:terrasteel_barrel”"
  - "[Render thread/WARN] [Patchouli/]: Invalid extra recipe mapping: ... CommandSyntaxException"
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 资源 / 数据内容不匹配（配方、物品、模型）（通用）

## 问题表现

加载数据包/资源包时提示物品、配方、模型或进度不存在：

```text
[Render thread/ERROR]: Parsing error loading custom advancement legendary_monsters:defeat_ambusher: Expected item to be an item, was unknown string 'legendary_monsters:ancient_dripstone_shard'
[Render thread/ERROR]: Parsing error loading custom advancement lootr:100loot: Missing criteria, expected to find a JsonObject
[Render thread/WARN] [Patchouli/]: Invalid icon item stack: com.mojang.brigadier.exceptions.CommandSyntaxException: 未知的物品“botania:terrasteel_barrel”
[Render thread/WARN] [Patchouli/]: Invalid extra recipe mapping: ... CommandSyntaxException
```

## 这类日志属于什么

- 属于数据包/资源包/模组数据引用了不存在的 ID，或字段格式不对。
- `Expected item to be an item, was unknown string 'xxx'`：进度/配方里的物品 ID 在当前环境不存在。
- `Missing criteria`：进度 JSON 缺少必填字段。
- `CommandSyntaxException: 未知的物品`：Patchouli 手册/任务书里的图标或配方引用了已删除/未安装的物品。
- 很多是 `WARN`/`ERROR`，不一定崩溃，但会导致手册图标空白、进度/配方失效。

## 可能原因

1. 数据包/资源包与游戏或模组版本不匹配。
2. 整合包删除了某个模组，但它的手册/进度/配方还在引用该模组的物品。
3. 模组更新后物品 ID 改名/删除。
4. JSON 写法错误（缺字段、类型不对）。
5. 多个数据包覆盖同一 ID，导致引用断裂。

## 日志定位

1. 记下报错里的命名空间与 ID，例如 `legendary_monsters:ancient_dripstone_shard`、`botania:terrasteel_barrel`。
2. 判断 ID 属于哪个模组；如果该模组没装，就是引用失效。
3. 看是 `Parsing error loading custom advancement`、`recipe` 还是 `Patchouli` 手册。
4. 如果是 `CommandSyntaxException`，看 `未知的物品` 后面的 ID。

## 排查步骤

1. 确认报错 ID 对应的模组是否存在，版本是否匹配。
2. 如果最近删除过模组，恢复模组或删除引用它的数据包/手册。
3. 更新报错涉及的数据包/模组。
4. 如果是 Patchouli 手册，更新该手册模组；通常只是图标/配方显示问题。
5. 仍无法定位时，二分禁用最近加入的数据包。

## 解决方法

### 情况 A：物品/配方 ID 不存在

补装对应模组，或移除引用它的数据包/进度。

### 情况 B：JSON 字段缺失

更新数据包；不要手动补不认识的字段。

### 情况 C：Patchouli 手册图标失效

更新手册模组；只是显示问题时可暂时忽略。

## 实战补充（数据包/世界加载）

数据包或世界加载失败时：

1. 先备份存档。
2. 检查 `datapacks` 是否与当前游戏版本匹配。
3. 移除最近添加的数据包，确认能否进入世界。
4. 用原版新建世界对照，判断是数据包还是存档问题。

## 还解决不了怎么办


请提供：完整日志、报错 ID、数据包/模组列表、最近是否删除过模组。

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

- [资源解析失败（模型 / 物品属性 / 贴图）](/error/错误码/modelblockdefinition-missingvariantexception)
- [JSON 解析错误](/error/错误码/jsonsyntaxexception)
- [数据包/配方解析失败](/error/错误码/data-parse-recipe)
