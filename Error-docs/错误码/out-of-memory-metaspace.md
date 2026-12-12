---
title: "Metaspace 内存不足（OutOfMemoryError: Metaspace）"
fingerprint:
  - "java.lang.outofmemoryerror: metaspace"
  - "outofmemoryerror: metaspace"
aliases:
  - "metaspace"
category: "memory"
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

# Metaspace 内存不足（OutOfMemoryError: Metaspace）

## 问题表现

```text
java.lang.OutOfMemoryError: Metaspace
```

## 这类日志属于什么

- Metaspace 存放类的元数据，不是普通堆内存。
- 常见于大量模组动态生成类、反复热重载、Java agent 较多。

## 可能原因

1. 模组数量过多，动态生成大量类。
2. `-XX:MaxMetaspaceSize` 设得太小。
3. 反复重载资源/热更新导致类泄漏。

## 排查步骤

1. 添加或调大 JVM 参数：`-XX:MaxMetaspaceSize=512m`。
2. 减少不必要的大型模组。
3. 分次重启排查，别在同一进程里反复热重载资源。
4. 仍不足可继续调到 `768m`，但要给系统留内存。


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
