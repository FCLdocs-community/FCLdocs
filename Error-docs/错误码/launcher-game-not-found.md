---
title: "启动器找不到游戏（Cannot find launch target）"
fingerprint:
  - "caused by: java.lang.runtimeexception: cannot find launch target"
  - "caused by: java.lang.runtimeexception: minecraft game provider couldn't locate the game! the game may be absent from the class path, lacks some expected files"
  - "Caused by: java.lang.RuntimeException: Minecraft game provider couldn't locate the game! The game may be absent from the class path, lacks some expected files..."
aliases:
  - "caused by: java.lang.illegalargumentexception: cannot find launch target forge_client known: minecraft,testharness"
category: "file"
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

# 启动器找不到游戏（Cannot find launch target）

## 问题表现

启动器启动后立即失败，日志里出现：

```text
Caused by: java.lang.RuntimeException: Cannot find launch target
Caused by: java.lang.RuntimeException: Minecraft game provider couldn't locate the game! The game may be absent from the class path, lacks some expected files...
Caused by: java.lang.IllegalArgumentException: Cannot find launch target forge_client known: minecraft,testharness
```

## 这类日志属于什么

- 属于启动器/版本配置问题：它知道要启动哪个加载器，但找不到对应的游戏目标。
- 常见于版本未安装完整、实例指向了不存在的版本、启动器元数据损坏。
- 与模组内容基本无关，先不要删 mods。

## 实战补充（主类名变成奇怪的值）

如果日志是：

```text
Minecraft argument: 10
Error: Could not find or load main class 10
Caused by: java.lang.ClassNotFoundException: 10
```

这不是缺类，而是启动参数被拆坏了：`10` 被当成主类名。常见于旧版启动器处理系统版本号（如 `Android-10`）或带空格参数时出错。

处理：

1. 在 FCL 里重新安装或修复该版本，让版本 JSON 重新生成。
2. 检查版本设置/版本 JSON 里多出来的启动参数。
3. 把 FCL 更新到最新版。
4. 不要按“缺类”去删模组。

## 可能原因

1. 游戏版本没有真正安装，只有版本名。
2. 启动器实例选择的版本与已安装版本不一致。
3. 启动器下载元数据失败，缺少版本 JSON。
4. 手动改过 `versions` 目录或版本名。
5. 启动器与加载器类型不匹配（例如选了 Forge 目标，但只装了 Fabric）。

## 日志定位

1. 看 `Cannot find launch target` 后面的目标名，例如 `forge_client`。
2. 搜索日志开头的 `--version`，确认实例指向的版本。
3. 检查 `versions` 目录下是否存在该版本文件夹与 JSON。
4. 看启动器是否报告下载失败/校验失败。

## 排查步骤

1. 在启动器里重新安装该游戏版本和加载器。
2. 重新选择实例，确认版本、加载器类型一致。
3. 如果刚迁移过游戏目录，重新创建实例。
4. 检查磁盘空间和网络，排除下载中断。
5. 仍失败时换一个启动器测试，判断是实例还是启动器问题。

## 解决方法

### 情况 A：版本未安装

重新安装版本与加载器，等待启动器完成全部下载。

### 情况 B：实例指向错误

删除错误实例配置，重新创建；不要把 Forge 实例指向 Fabric 版本。

### 情况 C：元数据损坏

让启动器重新校验/修复版本文件。

## 还解决不了怎么办


请提供：启动器名称与版本、完整日志、实例设置截图、`versions` 目录列表。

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
- [Forge/NeoForge 安装损坏或库冲突](/error/错误码/forge-install-corrupted)
- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
