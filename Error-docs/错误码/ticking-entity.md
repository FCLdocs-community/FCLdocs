---
title: "实体/方块 tick 崩溃（Ticking entity / block entity）"
fingerprint:
  - "description: ticking entity"
  - "description: ticking block entity"
  - "exception in server tick loop"
aliases:
  - "Ticking entity"
  - "Ticking block entity"
category: "world"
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

# 实体/方块 tick 崩溃（Ticking entity / block entity）

## 问题表现

```text
Description: Ticking entity
Description: Ticking block entity
Exception in server tick loop
... while ticking ... at BlockPos{x=..,y=..,z=..}
```

## 这类日志属于什么

- 世界里的某个实体或方块实体每 tick 执行逻辑时抛异常/死循环。
- 存档已经“带病”，重开游戏通常还会在同样位置崩。

## 可能原因

1. 移除了会生成该实体的模组，但旧实体还在存档里。
2. 模组更新后 NBT 结构变化，反序列化失败。
3. 掉落物/刷怪塔数量爆炸拖垮 tick。
4. 区块数据损坏。

## 排查步骤

1. 从报错里的 `Pos[x,y,z]` 和 `Dimension` 找到坐标。
2. 能进游戏就先传送走，或清掉该区域实体。
3. 在电脑上用 NBTExplorer / MCEdit 删除该坐标的实体（手机端先备份存档）。
4. 如果是移除模组导致的：先装回该模组，进游戏清理实体，再移除。
5. 反复损坏时先备份，再用原版新建世界对照，确认是否区块级损坏。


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
