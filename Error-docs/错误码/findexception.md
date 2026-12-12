---
title: FindException：Caused by： java.lang.module.FindExceptio
fingerprint: "Caused by: java.lang.module.FindException: Module kotlin.stdlib not found, required by kotlin.stdlib.jdk#"
aliases:
  - "java.lang.module.FindException: Module java.instrument not found"
  - "Caused by: java.lang.module.FindException: Module jdk.dynalink not found, required by org.openjdk.nashorn"
  - "Caused by: java.lang.module.FindException: Module org.apache.logging.log#j.core not found, required by cpw.mods.modlaunc"
category: file
severity: blocking
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 84
confidence: low
status: draft
---

# FindException：Caused by: java.lang.module.FindExceptio

## 现象

日志/崩溃报告出现该异常，对应阶段失败或崩溃（见下方典型日志）。

## 日志关键词

- `FindException`

## 错误指纹

```text
Caused by: java.lang.module.FindException: Module kotlin.stdlib not found, required by kotlin.stdlib.jdk#
```

## 典型日志

```log
Caused by: java.lang.module.FindException: Module kotlin.stdlib not found, required by kotlin.stdlib.jdk7
```

## 根因

模块查找失败（缺模块或重复模块）。

## 解决步骤

1. 按 FindException 的模块名补对应库；移出重复的模块；让启动器重装该版本，统一 libraries 版本。

## 易混淆

同一异常类可能由不同模组/场景触发，请以类名/包名和 `Caused by` 为准。

## 相关错误

- 同分类其它错误页与[错误速查表](/error/错误速查)。

## 还解决不了怎么办

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

