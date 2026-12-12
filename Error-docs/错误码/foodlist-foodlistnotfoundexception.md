---
title: "生活调味料 FoodList 缺失（Player must have food capability attached）"
fingerprint:
  - "com.cazsius.solcarrot.tracking.FoodList$FoodListNotFoundException: Player must have food capability attached, but none was found."
aliases:
  - "caused by: com.cazsius.solcarrot.tracking.foodlist$foodlistnotfoundexception: player must have food capability attached, but none was found."
category: "crash"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 49
confidence: "high"
status: "reviewed"
---

# 生活调味料 FoodList 缺失（Player must have food capability attached）

## 问题表现

进入世界或玩家 tick 时崩溃，日志里出现：

```text
com.cazsius.solcarrot.tracking.FoodList$FoodListNotFoundException: Player must have food capability attached, but none was found.
```

## 这类日志属于什么

- 属于 SolCarrot（生活调味料：胡萝卜版）的玩家食物能力没有挂载。
- `capability` 是 Forge/NeoForge 给玩家附加数据的机制；SolCarrot 需要它来记录已吃食物。
- 常见于中途增删模组、旧存档、客户端/服务端模组不一致。

## 可能原因

1. 在已有世界中添加/删除 SolCarrot，旧玩家数据没有对应能力。
2. 其他模组替换了玩家 capability，导致 SolCarrot 拿不到。
3. 客户端和服务端 SolCarrot 版本不一致。
4. 模组版本与当前游戏/加载器不匹配。
5. 玩家数据损坏。

## 日志定位

1. 看 `Caused by` 下是否是 `solcarrot` 的 `FoodList.get`。
2. 看崩溃报告 `Description`：`Ticking player` 表示玩家 tick 阶段。
3. 确认是单人、局域网还是服务器；服务端日志同样要看。
4. 记录 SolCarrot 版本与游戏版本。

## 排查步骤

1. 先备份世界。
2. 确认客户端和服务端 SolCarrot 版本一致，且与游戏版本匹配。
3. 如果是刚添加/删除 SolCarrot，考虑恢复原模组组合，或新建世界测试。
4. 更新 SolCarrot 到最新修复版本。
5. 如果只在某个玩家身上发生，可能是该玩家数据损坏；备份后谨慎处理玩家数据。

## 解决方法

### 情况 A：中途增删模组

把 SolCarrot 恢复回去，或新建世界。旧存档缺少 capability 时，直接删模组可能持续报错。

### 情况 B：版本不一致

统一客户端与服务端的 SolCarrot 版本。

### 情况 C：玩家数据损坏

备份世界后，尝试重置该玩家的 capability 数据（需要工具/模组支持）。不确定时不要直接删玩家数据。

## 还解决不了怎么办


请提供：完整日志、SolCarrot 版本、游戏版本、是单人还是服务器、最近是否增删过模组。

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

- [注册表对象缺失（Registry object not present / not registered yet）](/error/错误码/npe-registry-object-missing)
- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
