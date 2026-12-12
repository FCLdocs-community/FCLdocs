---
title: "世界 tick 崩溃（Exception ticking world / 战利品表未就绪）"
fingerprint:
  - "ReportedException: Exception ticking world"
  - "Can not retrieve LootModifierManager until resources have loaded once"
aliases:
  - "Exception ticking world"
  - "LootModifierManager"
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
confidence: "medium"
status: "reviewed"
---

# 世界 tick 崩溃（Exception ticking world / 战利品表未就绪）

## 问题表现

```text
Encountered an unexpected exception
net.minecraft.ReportedException: Exception ticking world
Caused by: java.lang.IllegalStateException:
  Can not retrieve LootModifierManager until resources have loaded once.
```

有时栈顶是流水 tick 冲掉方块：

```text
WaterFluid.beforeDestroyingBlock
Block.dropResources -> LootTable.getRandomItems -> ForgeHooks.modifyLoot
```

## 这类日志属于什么

- 世界每 tick 更新时抛异常，整个服务器线程随之退出。
- 本次根因不是某个实体，而是资源还没完成一次加载时，Forge 的战利品修改表（LootModifierManager）就被访问。
- 流水冲掉方块会去取掉落物/战利品表，最容易在刚进世界、资源重载尚未结束时触发。

## 解决方法

1. 重启游戏，进世界后等资源重载完全结束，先别连续挖方块或放水。
2. 重装或更新与当前游戏版本匹配的 Forge，确认只保留一套，不要混装不同加载器版本。
3. 移出修改战利品表的数据包或模组，确认能正常刷掉落后再逐个加回。
4. 仍复现就备份存档，把完整崩溃报告和 latest.log 一起保存；不要先删世界。

## 不要这样做

- 不要把问题当成实体 tick 崩溃去清实体，位置附近的实体通常没坏。
- 不要先删存档，这是加载顺序问题，存档内容一般完好。
- 资源晚一点加载只是时机，根因在加载器/模组提前访问战利品表。

## 相关错误

- [实体/方块 tick 崩溃](/error/错误码/ticking-entity)
