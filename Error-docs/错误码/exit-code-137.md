---
title: "游戏进程被杀（exit with 137）"
fingerprint:
  - "exit with 137"
  - "exit code 137"
  - "process exited with code 137"
  - "openjdk exited with code : 137"
aliases:
  - "137"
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

# 游戏进程被杀（exit with 137）

## 问题表现

```text
游戏进程退出码为 137
OpenJDK exited with code : 137
```

## 这类日志属于什么

- 137 = 128 + 9，通常表示进程收到 `SIGKILL`。
- 最常见是系统内存不足触发 OOM Killer，或用户/系统手动结束进程。
- 不是 Java 异常，所以往往没有完整崩溃栈。

## 可能原因

1. 设备或电脑内存不足，系统杀死游戏。
2. `-Xmx` 设得太大，挤压系统内存。
3. 后台应用占用过多内存。
4. 玩家手动清理后台/结束进程。

## 排查步骤

1. 降低游戏最大内存，给系统留出空间。
2. 移动端关闭后台应用，清理缓存。
3. 降低渲染距离、模拟距离，减少大型整合包内存占用。
4. 确认设备剩余存储和可用 RAM 足够。
5. 如果反复出现且内存充足，检查是否被省电策略/安全软件杀进程。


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
