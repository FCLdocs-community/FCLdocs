---
title: "区块 NBT 损坏（Chunk NBT read error）"
fingerprint:
  - "java.io.ioexception: chunk nbt read error"
  - "chunk nbt read error"
  - "corrupted nbt"
aliases:
  - "Corrupted NBT"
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

# 区块 NBT 损坏（Chunk NBT read error）

## 问题表现

```text
java.io.IOException: Chunk NBT read error
Corrupted NBT
```

## 这类日志属于什么

- 存档里的区块数据损坏，读取 NBT 时失败。
- 常见于异常退出、磁盘写满、跨版本升级、模组反复改方块实体。

## 排查步骤

1. **先备份整个存档目录**，不要直接在原档上修。
2. 在电脑上用 MCA Selector 打开 `region` 目录，定位报错坐标附近的区块。
3. 在电脑上删除或重置损坏区块；或用 NBTExplorer 检查异常 NBT。
4. 有备份时优先从备份恢复。
5. 如果同一区域反复损坏，检查磁盘空间/坏道，并减少会大量写区块的模组。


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
