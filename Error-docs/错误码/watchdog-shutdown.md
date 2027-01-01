---
title: "关闭流程超时（Watchdog）"
fingerprint:
  - "Description: Client shutdown from post-main"
  - "java.lang.Error: Watchdog (Client shutdown from post-main)"
  - "java.lang.Error: Watchdog (Client shutdown from post-main / window close callback)"
  - "Client shutdown watchdog"
  - "-- Client watchdog shutdown details --"
aliases:
  - "Watchdog"
  - "Client shutdown from post-main"
  - "Client shutdown watchdog #1"
  - "java.lang.error: watchdog (client shutdown from post-main)"
  - "java.lang.error: watchdog (client shutdown from window close callback)"
  - "java.lang.error: watchdog (client shutdown from post-main) detected that a single server tick took too long"
  - "java.lang.error: watchdog"
category: "crash"
severity: "crash"
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "unknown"
java_version: "unknown"
related_mods: []
count: 0
confidence: "high"
status: "reviewed"
---

# 关闭流程超时（Watchdog）

## 问题表现

退出游戏、关闭窗口或从主界面结束后出现：

```text
Description: Client shutdown from post-main
java.lang.Error: Watchdog (Client shutdown from post-main)
  at net.minecraft.server.dedicated.ServerWatchdog.createWatchdogCrashReport(ServerWatchdog.java:83)
  at com.mojang.blaze3d.platform.ClientShutdownWatchdog.lambda$startShutdownWatchdog$0(ClientShutdownWatchdog.java:44)
```

## 这类日志属于什么

这是 **游戏关闭流程超过看门狗时限**，不能仅凭 `Watchdog` 称为“主线程卡死”。

- `Client shutdown from post-main` 表示问题发生在游戏主流程结束后的关闭阶段。
- `Client shutdown watchdog` 负责监控关闭过程；超时后会生成这份报告。
- `Client shutdown from post-main` 描述的是关闭阶段；除非线程堆栈明确证明主线程卡死，否则不要把它写成主线程卡死。
- 关闭流程可能包括资源释放、渲染器清理、模组退出回调和进程结束，具体卡在哪一步要看线程堆栈。

## 排查步骤

1. 先确认触发时间：是正常退出、关闭窗口，还是游戏已经无响应。
2. 查看报告中的 `Client shutdown watchdog details` 和线程堆栈，定位正在执行的退出回调或清理代码。
3. 更新或暂时移除最近加入的渲染、UI、声音及退出逻辑较多的模组做对照。
4. 更新游戏、Java 和渲染器到相互支持的版本。
5. 若只在特定渲染器出现，可在备份实例中换一个设备支持的渲染器测试。
6. 不要反复强制退出；若存档尚未确认保存完成，先正常退出或等待保存提示。

## 相关页面

- [游戏进程异常退出](/error/错误码/process-exit)
- [JVM / 本地库崩溃](/error/错误码/hs-err-access-violation)
- [错误速查](/error/错误速查)
