---
title: "Forge/NeoForge 安装损坏或库冲突"
fingerprint:
  - "caused by: java.lang.illegalstateexception: failed to find system mod: minecraft"
  - "caused by: java.lang.illegalstateexception: could not find .forge_patched_minecraft in classloader securemoduleclassloader[secure-bootstrap]@#"
  - "caused by: java.lang.illegalstateexception: module named org.objectweb.asm was already on the jvms module path"
  - "Caused by: java.lang.IllegalStateException: Could not find .forge_patched_minecraft in classloader SecureModuleClassLoader[SECURE-BOOTSTRAP]"
  - "Failed to find required file"
  - "Your NeoForge installation is corrupted"
aliases:
  - "Your NeoForge installation is corrupted"
  - "Failed to find required file"
  - "exception in thread \"main\" java.lang.illegalstateexception: failed to find system mod: minecraft"
  - "caused by: java.lang.illegalstateexception: module named org.objectweb.asm.commons was already on the jvms module path"
  - "Caused by: java.lang.IllegalStateException: Module named org.objectweb.asm was already on the JVM's module path loaded from ... but class-path contains it at ..."
  - "ForgeProdLaunchHandler$Client.getMinecraftPaths"
category: "mods"
severity: "blocking"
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

# Forge/NeoForge 安装损坏或库冲突

## 问题表现

Forge/NeoForge 启动早期失败，日志里出现：

```text
Caused by: java.lang.IllegalStateException: Failed to find system mod: minecraft
Caused by: java.lang.IllegalStateException: Could not find .forge_patched_minecraft in classloader SecureModuleClassLoader[SECURE-BOOTSTRAP]
Caused by: java.lang.IllegalStateException: Module named org.objectweb.asm was already on the JVM's module path loaded from ... but class-path contains it at ...
```

## Forge 26.2 / FCL 手机端（SecureModuleClassLoader）

如果日志是：

```text
Caused by: java.lang.IllegalStateException: Could not find .forge_patched_minecraft in classloader SecureModuleClassLoader[SECURE-BOOTSTRAP]
at ...ForgeProdLaunchHandler$Client.getMinecraftPaths
at ...MinecraftLocator.scanMods
```

说明 Forge 26.2 的 SecureModule 启动流程没有找到补丁后的游戏 jar。常见原因：

- 启动器安装 Forge 时补丁步骤失败，或版本 jar 是手动放进去的；
- 旧的 Forge 安装器 / MioLibPatcher 与新 Forge securemodules 不兼容；
- 手动替换过游戏 jar 或 `libraries`。

处理顺序：

1. 删除该版本后，用启动器重新安装 Forge 26.2，不要手动补 jar。
2. 更新 FCL 到最新版；仍失败就换一个 Forge 版本，或改用 NeoForge / Fabric。
3. 不要手动修改 `versions/26.2/26.2.jar`。

同一份日志里的 `ClassNotFoundException: sun/java2d/SurfaceManagerFactory` 是 Cacio 在 Java 25 下的警告，不是本次崩溃原因。

## 这类日志属于什么

- 属于 Forge/NeoForge 安装、库路径或 Java 模块路径冲突。
- `Failed to find system mod: minecraft` 表示加载器找不到“Minecraft 系统模组”，通常是版本/库不完整或启动参数错误。
- `.forge_patched_minecraft` 缺失表示 Forge 没有正确生成/找到补丁后的游戏 jar。
- ASM 重复表示同一个库同时出现在模块路径和 classpath，常见于重复库或 Java agent。

## 可能原因

1. Forge/NeoForge 安装不完整，`libraries` 缺文件。
2. 手动替换/复制过 `libraries` 或版本 jar。
3. 启动参数里重复带了 ASM、javaagent 或旧版库。
4. 多个启动器共用同一个 `.minecraft`，库版本互相覆盖。
5. Java 版本与 Forge 版本不匹配。

## 日志定位

1. 看是三条中的哪一条，分别指向不同问题。
2. 搜索 `libraries` 路径，确认报错里的 jar 是否存在、是否重复。
3. 看启动参数（日志开头的 `jvm_args`）是否包含 `-javaagent` 或手动添加的 `-cp`。
4. 记录 Forge/NeoForge 版本与 Java 版本。

## 排查步骤

1. 用启动器重新安装对应 Forge/NeoForge 版本。
2. 删除损坏版本的 `libraries` 后重新安装，不要手动补单个 jar。
3. 清理启动参数里手动添加的 ASM/javaagent。
4. 确认只用一个启动器管理该 `.minecraft`。
5. 切换到整合包要求的 Java 版本。

## 解决方法

### 情况 A：安装不完整

重新安装 Forge/NeoForge，让启动器补齐库和补丁 jar。

### 情况 B：ASM/模块路径冲突

移除重复的 ASM jar、旧 javaagent 或手动 `-cp` 参数。不要同时放多个版本的 ASM。

### 情况 C：多启动器互相覆盖

给每个整合包独立游戏目录，避免共用 `libraries`。

## 还解决不了怎么办


请提供：完整日志、Forge/NeoForge 版本、Java 版本、启动参数、最近是否手动改过 libraries。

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

- [启动器找不到游戏核心 jar（Invalid paths argument）](/error/错误码/ioexception)
- [Forge 启动器类缺失（BootstrapLauncher ClassNotFound）](/error/错误码/classnotfound-bootstraplauncher)
- [Forge / NeoForge 模组加载失败](/error/错误码/mod-loading-failed)
