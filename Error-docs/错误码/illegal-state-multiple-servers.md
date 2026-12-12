---
title: "重复启动服务器（Multiple servers running at once）"
fingerprint:
  - "java.lang.illegalstateexception: multiple servers running at once is not supported!"
aliases: []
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 重复启动服务器（Multiple servers running at once）

## 问题表现

启动或进入世界时崩溃，日志里出现：

```text
java.lang.IllegalStateException: Multiple servers running at once is not supported!
```

## 这类日志属于什么

- 表示同一时间尝试启动了两个服务器实例（常见于单人游戏的集成服务器）。
- 通常是模组/启动脚本重复触发，或上一个实例没有正常关闭。
- 不是网络端口占用那种“服务器已启动”。

## 可能原因

1. 同时开了多个游戏实例。
2. 模组重复初始化集成服务器。
3. 启动脚本/启动器重复执行。
4. 上一个服务器进程没有退出，残留锁。

## 日志定位

1. 看崩溃发生在启动、进入世界还是切换存档。
2. 看日志里是否出现两次 `Starting integrated minecraft server`。
3. 检查任务管理器是否有残留 Java 进程。
4. 记录最近添加的模组/启动脚本。

## 排查步骤

1. 关闭所有游戏实例和残留 Java 进程。
2. 只启动一个实例测试。
3. 移除最近添加的服务器/多人相关模组。
4. 检查启动脚本是否重复启动。
5. 仍复现则用折半法定位。

## 解决方法

### 情况 A：重复实例

结束残留进程，只保留一个实例。

### 情况 B：模组重复启动

按堆栈点名的模组更新；仍冲突就移除它，并确认只启动一个游戏实例。

### 情况 C：脚本问题

修正启动脚本，避免重复执行。

## 还解决不了怎么办


请提供：完整日志、启动方式、最近添加的模组、是否有多个实例。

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

- [非法状态（IllegalStateException）（通用）](/error/错误码/illegalstateexception)
- [主线程卡死（Watchdog）](/error/错误码/watchdog-shutdown)
