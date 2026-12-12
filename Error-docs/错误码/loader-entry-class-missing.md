---
title: 加载器启动入口类缺失（BootstrapLauncher / KnotClient）
category: launcher
severity: crash
aliases:
  - cpw.mods.bootstraplauncher.BootstrapLauncher
  - net.fabricmc.loader.impl.launch.knot.KnotClient
  - org.quiltmc.loader.impl.launch.knot.KnotClient
  - Forge 启动入口类缺失
  - Fabric Loader 启动入口类缺失
---

## 含义

启动器已经开始启动游戏，但 JVM 找不到 Forge、Fabric 或 Quilt 自己的启动入口类。这类类名属于加载器运行文件，不是普通模组提供的前置依赖。

## 解决方法

1. 在启动器中校验或重新安装当前实例的 Minecraft 与加载器版本，让启动器重新生成对应的 libraries 文件。
2. 检查实例没有混用其他游戏版本或其他加载器实例的文件。
3. 如果重新安装后仍缺类，检查下载是否中断、文件是否被清理软件删除，并保留启动器完整日志。
4. 不要把 Forge / Fabric Loader 的启动 jar 放进 `mods` 目录。

## 日志指纹

- `ClassNotFoundException: cpw.mods.bootstraplauncher.BootstrapLauncher`
- `ClassNotFoundException: net.fabricmc.loader.impl.launch.knot.KnotClient`
- `ClassNotFoundException: org.quiltmc.loader.impl.launch.knot.KnotClient`
