---
title: "日志不完整（启动早期就结束）"
fingerprint:
  - "Trying GL version"
  - "Magic cookie"
  - "Mixing client.DebugMainMixin from veil.debug.mixins.json into net.minecraft.client.main.Main"
aliases:
  - "日志截断"
  - "日志不完整"
category: "crash"
severity: "warning"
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

# 日志不完整（启动早期就结束）

## 问题表现

日志在启动早期就停了，最后一行还是普通 INFO / DEBUG（例如 `Trying GL version`、`Magic cookie`、Mixin 加载信息），后面既没有异常也没有进入主界面。这通常是复制了一半日志，或启动器写到一半被关掉。

## 解决方法

1. 重新启动一次，等它彻底退出后再复制 latest.log，别复制一半。
2. 有 crash-reports 的话打开最新一份，那里才有真正原因。
3. 启动器如果直接闪退，先在启动器设置里打开“保留日志 / 输出到文件”。
4. 再不行就换 Java / 启动器版本复现一次，确认是不是启动器自身问题。
5. 补到完整日志后再看最后的异常栈。
