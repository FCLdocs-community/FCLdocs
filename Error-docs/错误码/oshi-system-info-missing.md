---
title: "缺少 oshi 系统信息库（No SystemInfoProvider found）"
fingerprint:
  - "software: ~~error~~ illegalstateexception: no systeminfoprovider found. add oshi-core or oshi-core-ffm as a dependency, or use oshi-common alone if on linux or"
  - "java.lang.IllegalStateException: No SystemInfoProvider found. Add oshi-core or oshi-core-ffm as a dependency, or use oshi-common alone if on Linux or NetBSD (native-free provider)."
  - "software: ~~error~~ illegalstateexception: no systeminfoprovider found. add oshi-core or oshi-core-ffm as a dependency, or use oshi-common alone if on linux or "
aliases:
  - "java.lang.illegalstateexception: no systeminfoprovider found. add oshi-core or oshi-core-ffm as a dependency"
category: "java"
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
confidence: "high"
status: "reviewed"
---

# 缺少 oshi 系统信息库（No SystemInfoProvider found）

## 问题表现

日志里出现：

```text
java.lang.IllegalStateException: No SystemInfoProvider found. Add oshi-core or oshi-core-ffm as a dependency, or use oshi-common alone if on Linux or NetBSD (native-free provider).
```

它通常出现在启动时的 `Failed retrieving info for group hardware` 或 `software` 附近。

## 这类日志属于什么

- 这通常是一条警告，不一定导致崩溃。很多整合包会在启动时打印它，然后继续进入游戏。
- 它表示游戏想读取 CPU、内存、系统信息，但当前环境里没有可用的 oshi 实现。
- 如果游戏确实能进，只是日志里有这一行，可以暂时忽略；如果随后崩溃，真正原因通常在别处。

## 可能原因

1. 模组或启动器没有把 `oshi-core` / `oshi-core-ffm` 一起打包。
2. 使用了精简版启动器或手动删除了 libraries 中的 oshi。
3. oshi 版本与 Java 版本不匹配（例如 Java 版本过新，旧 oshi 不兼容）。
4. 整合包作者误删了依赖，或不同模组带了互相冲突的 oshi 版本。

## 日志定位

1. 搜索 `No SystemInfoProvider`，看它前面是 `hardware` 还是 `software`。
2. 看这行之后游戏是否继续输出 `Created:`、`Loaded`、`Sound engine started` 等正常日志。
3. 如果后面紧跟崩溃，找崩溃报告里的第一个 `Caused by`，不要把这条警告当根因。
4. 检查 `libraries/com/github/oshi` 是否存在。

## 排查步骤

1. 先确认游戏是否能正常进入。如果能进，不必为这条警告重装游戏。
2. 如果确实崩溃，先处理崩溃报告里的第一条真实错误。
3. 更新整合包/模组到最新修复版本，很多作者已经内置 oshi。
4. 不要手动往 mods 里塞 oshi jar；它通常是库，不是模组。
5. 如果使用自定义启动器，换回官方/整合包指定启动器测试。

## 解决方法

### 情况 A：只是警告

忽略即可。重点看日志里有没有更早的 `ERROR` 或 `FATAL`。

### 情况 B：模组缺少依赖

更新该模组或整合包。若你是整合包作者，确保 `oshi-core` 作为库被正确打包。

### 情况 C：Java 版本不匹配

切换到整合包要求的 Java 版本。旧版 oshi 在新 Java 上可能无法提供系统信息。

## 还解决不了怎么办


请提供：完整日志、Java 版本、启动器名称、整合包版本。并说明这条警告之后游戏是继续运行还是崩溃。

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

- [非法状态（IllegalStateException）](/error/错误码/illegalstateexception)
- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
