---
title: "Forge / NeoForge 模组加载失败"
fingerprint:
  - "net.neoforged...ModLoadingCrashException: Mod loading has failed / net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible ..."
  - "java.lang.exception: mod loading has failed"
  - "net.neoforged.neoforge.logging.crashreportextender$modloadingcrashexception: mod loading has failed"
  - "net.neoforged.fml.modloadingexception: loading errors encountered:"
aliases:
  - "Mod Loading has failed"
  - "ModLoadingException"
  - "Skipping early mod setup due to previous error"
  - "[main/error]: failed to start fml: net.neoforged.fml.modloadingexception: loading errors encountered:"
  - "net.minecraftforge.fml.modloadingexception: create (create) encountered an error during the common_setup event phase"
  - "net.neoforged.fml.ModLoadingException: Loading errors encountered:"
  - "net.minecraftforge.fml.ModLoadingException: 模组名 (modid) encountered an error during the common_setup event phase"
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
count: 9017
confidence: "high"
status: "reviewed"
---

# Forge / NeoForge 模组加载失败

## 问题表现

Forge/NeoForge 在加载模组阶段失败，游戏没有进入主界面。日志里常见：

```text
java.lang.Exception: Mod loading has failed
net.neoforged.neoforge.logging.CrashReportExtender$ModLoadingCrashException: Mod loading has failed
net.neoforged.fml.ModLoadingException: Loading errors encountered:
net.minecraftforge.fml.ModLoadingException: 模组名 (modid) encountered an error during the common_setup event phase
```

## 这类日志属于什么

- `Mod loading has failed` 是**结果**，不是根因。真正的错误通常在同一份崩溃报告的上面几段，或以 `Caused by` 出现。
- `Loading errors encountered:` 后面通常会列出具体模组和阶段。
- `common_setup` 表示模组在公共初始化阶段抛错；`done` 表示初始化完成阶段抛错。
- 只看到 `Mod loading has failed` 这一行时，无法判断是哪个模组，必须往上看。

## 可能原因

1. 某个模组在 `common_setup` / `done` 阶段初始化失败。
2. 缺少前置模组，或前置版本不满足。
3. 模组之间依赖冲突、注册冲突。
4. 模组与游戏/加载器版本不匹配。
5. 配置文件损坏，模组读取配置失败。
6. Forge/NeoForge 安装不完整（这种通常会更早失败，见“安装损坏”文章）。

## 日志定位

1. 打开完整崩溃报告，不要只看最后一行。
2. 搜索 `Mod loading has failed`，从它往上找第一条 `Caused by` 或 `ERROR`。
3. 如果有 `Loading errors encountered:`，看它下面列出的模组名与阶段。
4. 如果看到 `encountered an error during the common_setup event phase`，记下括号里的 modid。
5. 再往下看该模组的 `Caused by`，那才是具体原因（缺依赖、注册冲突、配置错误等）。

## 排查步骤

1. 记录报错模组名、阶段、第一条 `Caused by`。
2. 更新该模组；如果最近才出现，回退最近更新的模组。
3. 检查该模组的前置是否齐全、版本是否满足。
4. 如果错误是注册冲突，检查是否有两个模组注册同一对象。
5. 如果错误是配置读取失败，备份后删除该模组配置让它重建。
6. 仍无法定位时用折半法：先禁用一半模组，确认是否还失败，再缩小范围。

## 解决方法

### 情况 A：单个模组 common_setup 失败

更新该模组；仍失败则移除，并向作者提供完整崩溃报告。

### 情况 B：缺少前置/版本不满足

按崩溃报告列出的依赖补装或对齐版本。

### 情况 C：注册冲突

找出注册同一对象的两个模组，二选一或换兼容版本。

### 情况 D：配置损坏

只删除该模组的配置文件，不要删整个模组。

## 还解决不了怎么办


请提供：完整崩溃报告（不是只截最后一行）、mods 列表、Forge/NeoForge 版本、最近增删的模组。重点是 `Mod loading has failed` 上方的第一条 `Caused by`。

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

- [Forge/NeoForge 安装损坏或库冲突](/error/错误码/forge-install-corrupted)
- [重复模组与配置加载失败](/error/错误码/configfiletypehandler-configloadingexception)
- [缺少前置模组](/error/错误码/mod-dependency-missing)
- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
