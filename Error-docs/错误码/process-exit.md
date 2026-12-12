---
title: "游戏进程异常退出（日志里没有 Java 异常）"
fingerprint:
  - "Process exited with status: exit code: 0xcfffffff"
  - "OpenJDK exited with code : 1"
aliases:
  - "进程异常退出"
  - "没有异常栈就退出"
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
confidence: "medium"
status: "reviewed"
---

# 游戏进程异常退出（日志里没有 Java 异常）

## 问题表现

游戏进程直接结束，日志最后只有一行退出码，没有 Java 异常栈：

```text
# Process exited with status: exit code: 0xcfffffff
```

这种日志通常是被系统或 JVM 直接终止，异常还没来得及写。没有 crash-reports 时不能只按最后一行猜原因。

## 解决方法

1. 先看 crash-reports 里有没有同时生成的报告；有就按报告点名的模组处理。
2. 启动器设置里把内存调到 2～4G，并确认没开“快速启动 / 预加载”之类实验项。
3. 更新启动器和 Java，再启动一次；移动端顺带换一个渲染器试。
4. 仍无报告就把 latest.log 和退出码一起发出来，别只按最后一行猜。
5. 能稳定复现时再二分移出模组定位。
