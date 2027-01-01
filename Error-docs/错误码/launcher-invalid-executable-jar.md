---
title: "启动目标不是有效可执行 jar（Invalid or corrupt jarfile）"
fingerprint:
  - "Invalid or corrupt jarfile"
  - "Error: Invalid or corrupt jarfile"
aliases:
  - "invalid or corrupt jarfile"
  - "could not find or load main class"
category: "launcher"
severity: "blocking"
log_type: [fcl, pcl, zl]
launcher: [FCL, PCL, ZL]
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 启动目标不是有效可执行 jar（Invalid or corrupt jarfile）

## 问题表现

启动器调用 Java 启动游戏时，JVM 报告：

```text
Error: Invalid or corrupt jarfile <启动目标>
```

这条消息表示 Java 无法把当前启动目标当作有效、可执行的 jar 使用，但**不能仅凭它判断文件一定不存在或一定损坏**。

## 这类日志属于什么

可能原因包括：

- 实例核心配置指向了错误的 jar、空文件或非 jar 文件。
- 游戏核心、加载器或整合包文件不完整。
- 启动参数中的 `-jar` 目标、主类或 classpath 配置不正确。
- jar 可以打开，但 `META-INF/MANIFEST.MF` 缺少或配置了错误的 `Main-Class`。
- 文件确实损坏，或启动器传入的路径与实际文件不一致。

应先核对实例核心、启动参数和 jar 结构，再判断是否需要重新下载。

## 排查步骤

1. 确认实例核心指向的 jar 路径存在，并且是对应 Minecraft、加载器或整合包预期的文件。
2. 检查完整启动命令，确认 `-jar` 的目标、主类和 classpath 没有被改成目录、占位路径或其它文件。
3. 用归档工具检查 jar 是否能打开，以及 `META-INF/MANIFEST.MF` 是否存在且包含正确的 `Main-Class`。
4. 核对游戏核心、加载器和整合包文件是否完整；必要时用启动器重新校验或重新安装。
5. 如果只有自定义启动脚本或包装器出现该错误，核对其传入的参数和实际工作目录。
6. 不要仅凭这条消息删除整个实例或断定所有游戏文件损坏。

## 还解决不了怎么办

请提供完整启动命令、实例核心路径、`MANIFEST.MF` 内容、文件大小与完整性校验结果，以及完整日志。

## 相关页面

- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
- [Java 路径不存在](/error/错误码/java-path-not-found)
- [游戏进程异常退出](/error/错误码/process-exit)
