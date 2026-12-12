---
title: "Quilt Loader 启动失败（错误界面通信超时）"
fingerprint:
  - "org.quiltmc.loader.api.gui.LoaderGuiException: Forked communication failure; check the log for details!"
  - "Quilt Loader Version: 0.30.2"
  - "Failed to open the error gui - please see the original crash report"
aliases:
  - "Forked communication failure"
  - "Quilt Loader"
category: "mods"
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

# Quilt Loader 启动失败（错误界面通信超时）

## 问题表现

Quilt Loader 在启动早期崩溃，原本应该弹出的错误界面没弹出来，在等待时超时。日志里会出现：

```text
Caused by: java.lang.Error: Failed to open the error gui - please see the original crash report ...
Caused by: org.quiltmc.loader.api.gui.LoaderGuiException: Forked communication failure; check the log for details!
Caused by: java.util.concurrent.TimeoutException
```

错误界面超时只是表象，真正原因通常写在被点名的崩溃报告里，或在前面的模组报错中。

## 解决方法

1. 先打开日志里 `original crash report` 指向的文件，看 `-- Crash --` 里第一个模组相关的 `Caused by`。
2. 把 Quilt Loader 更新到最新版，再启动一次。
3. 仍失败就临时移出一半模组，二分定位；Quilt 与部分 Forge 模组混装也容易触发。
4. 不需要 Quilt 独占功能的话，换 Fabric 或 Forge 对应版本更稳。
5. 定位到具体模组后更新到匹配版本，仍失败就移除它。
