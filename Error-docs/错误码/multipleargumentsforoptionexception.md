---
title: "启动参数重复（MultipleArgumentsForOptionException）"
fingerprint: "Caused by: joptsimple.MultipleArgumentsForOptionException: Found multiple arguments for option gameDir, but you asked for only one"
aliases:
  - "Caused by: joptsimple.MultipleArgumentsForOptionException: Found multiple arguments for option launchTarget, but you ask"
  - "Caused by: joptsimple.MultipleArgumentsForOptionException: Found multiple arguments for option , but you asked for only "
  - "Caused by: joptsimple.MultipleArgumentsForOptionException: Found multiple arguments for option width, but you asked for "
category: "java"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "1.20.1"
java_version: "17"
related_mods:
count: 43
confidence: "high"
status: "reviewed"
---

# 启动参数重复（MultipleArgumentsForOptionException）

## 问题表现

启动失败：

```text
Caused by: joptsimple.MultipleArgumentsForOptionException: Found multiple arguments for option gameDir, but you asked for only one
```

## 这类日志属于什么

- 启动器给游戏传了两次 `--gameDir`（或 `--width` 等）参数。
- 不是模组问题，是启动器/实例/包装器参数重复。

## 可能原因

1. 启动器实例配置里重复添加了游戏参数。
2. ForgeWrapper/第三方包装器又加了一次。
3. 手动改了启动脚本。
4. 启动器版本 bug。

## 日志定位

1. 看重复的是哪个参数：`gameDir`、`width`、`launchTarget` 等。
2. 看日志开头的完整启动参数。
3. 确认是否用了 ForgeWrapper/自定义脚本。

## 排查步骤

1. 在启动器里重新创建实例，不要手动加参数。
2. 删除重复的 JVM/游戏参数。
3. 更新启动器。
4. 不要同时用两个包装器。

## 解决方法

### 情况 A：实例参数重复

恢复默认参数，只保留一份 `--gameDir`。

### 情况 B：包装器重复

只用一个启动器/包装器。

## 还解决不了怎么办


请提供：完整启动参数、启动器版本、是否用 ForgeWrapper、完整日志。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

