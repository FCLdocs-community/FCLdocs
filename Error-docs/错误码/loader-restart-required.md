---
title: "加载器请求重启游戏（主动重启生命周期）"
fingerprint:
  - "ForkedNeedsRestartUI.exit"
aliases:
  - "ForkedNeedsRestartUI"
  - "FMLSecurityManager$ExitTrappedException 主动重启"
category: "launcher"
severity: "warning"
log_type:
  - "fcl"
  - "pcl"
  - "zl"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "unknown"
java_version: "unknown"
related_mods:
  - "essential"
confidence: "high"
status: "reviewed"
---

# 加载器请求重启游戏（主动重启生命周期）

## 问题表现

日志先显示加载器下载或更新内容，随后出现 `ForkedNeedsRestartUI.exit`，并由 `FMLSecurityManager$ExitTrappedException` 包装退出。

```text
Caused by: java.lang.reflect.InvocationTargetException
    at gg.essential.loader.stage2.restart.ForkedNeedsRestartUI.exit(ForkedNeedsRestartUI.java:86)
Caused by: net.minecraftforge.fml.relauncher.FMLSecurityManager$ExitTrappedException
```

## 这类日志属于什么

- 这是加载器主动请求重启，不是模组加载失败，也不是 Java 崩溃。
- `FMLSecurityManager$ExitTrappedException` 在这里是退出包装；不能仅凭异常类型把进程判为崩溃。
- 如果同一位置之后还有独立的崩溃报告、`hs_err`、未捕获异常或失败退出码，应按最终故障另行分析。

## 解决方法

1. 让启动器完成重启流程，再重新打开游戏。
2. 若启动器没有自动拉起游戏，手动重新打开实例。
3. 若重启后反复回到同一页面，或之后出现新的异常，保留更新后的完整日志再分析。
