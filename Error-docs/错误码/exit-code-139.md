---
title: "段错误退出（exit with 139 / SIGSEGV）"
fingerprint:
  - "exit with 139"
  - "exit code 139"
  - "openjdk exited with code : 139"
aliases:
  - "139"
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

# 段错误退出（exit with 139 / SIGSEGV）

## 问题表现

```text
游戏进程退出码为 139
```

## 这类日志属于什么

- 139 = 128 + 11，表示进程收到 `SIGSEGV`（段错误）。
- 通常是原生库 Bug、渲染器/驱动问题，或内存访问越界。
- 与 exit 137 不同，139 更偏向原生代码崩溃，而不是系统杀进程。

## 排查步骤

1. 按 [移动端原生崩溃（SIGSEGV / SIGABRT）](/error/错误码/sigsegv-sigabrt) 的步骤换渲染器。
2. 更新 FCL 和渲染器插件；Android 的 GPU 驱动通常随系统更新，可检查系统更新。
3. 关闭光影，降低渲染距离。
4. 检查最近是否换了原生库、Java 或渲染器版本。
5. 如果 `Problematic frame` 指向某个模组的 so，移除该模组。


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
