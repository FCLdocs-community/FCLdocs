---
title: "JVM Instrument 断言失败（!errorOutstanding）"
fingerprint:
  - "*** java.lang.instrument assertion failed ***: \"!erroroutstanding\""
  - "*** java.lang.instrument ASSERTION FAILED ***: \"!errorOutstanding\" with message ..."
aliases:
  - "*** java.lang.instrument assertion failed ***: \"!erroroutstanding\" with message can't create name string"
  - "*** java.lang.instrument assertion failed ***: \"!erroroutstanding\" with message find class on instrumentationimpl failed"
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# JVM Instrument 断言失败（!errorOutstanding）

## 问题表现

启动时 JVM 直接报：

```text
*** java.lang.instrument ASSERTION FAILED ***: "!errorOutstanding" with message ...
```

进程可能直接退出，游戏没有进入主界面。

## 这类日志属于什么

- 属于 Java agent / instrumentation 层面的冲突。
- 常见于优化模组、调试工具、注入类工具、启动器自带的 agent。
- 不是普通模组异常，普通模组日志往往还没开始输出。

## 可能原因

1. 启动参数里有冲突的 `-javaagent`。
2. 多个优化/注入模组同时修改类。
3. Java 版本与 agent 不兼容。
4. 启动器自带的 agent 与模组冲突。
5. agent jar 损坏。

## 日志定位

1. 看日志开头的 `jvm_args`，找 `-javaagent`。
2. 看 assertion 后面的 message，能提示是哪个阶段失败。
3. 确认启动器是否自动加了 agent。
4. 记录 Java 版本。

## 排查步骤

1. 移除手动添加的 `-javaagent` 参数。
2. 禁用优化/注入类模组测试。
3. 换用整合包要求的 Java 版本。
4. 换官方启动器测试，排除启动器 agent。
5. 逐个加回模组定位。

## 解决方法

### 情况 A：javaagent 冲突

删掉冲突的 `-javaagent`，恢复默认启动参数。

### 情况 B：优化模组冲突

只保留一套优化模组，删除重复的注入工具。

### 情况 C：Java 版本不匹配

切换到匹配的 Java 版本。

## 还解决不了怎么办


请提供：完整日志开头、`jvm_args`、Java 版本、启动器、优化模组列表。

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

- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
- [JVM / 本地库崩溃（hs_err）](/error/错误码/hs-err-access-violation)
