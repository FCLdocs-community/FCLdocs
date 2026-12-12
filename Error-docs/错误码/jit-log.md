---
title: "日志是 JVM JIT 编译输出（version 2 / instanceKlass）"
fingerprint:
  - "version 2"
  - "JvmtiExport can_access_local_variables 0"
  - "instanceKlass com/electronwill/nightconfig/toml/Toml"
aliases:
  - "JIT 编译日志"
  - "PrintCompilation 日志"
  - "instanceKlass / ciMethodData"
category: "crash"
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
confidence: "medium"
status: "reviewed"
---

# 日志是 JVM JIT 编译输出（version 2 / instanceKlass）

## 问题表现

整份日志以 `version 2` 开头，后面全是：

```text
JvmtiExport can_access_local_variables 0
instanceKlass com/electronwill/nightconfig/toml/Toml
ciMethodData com/electronwill/nightconfig/toml/TomlWriter ...
```

几千上万行都是 `instanceKlass` / `ciInstanceKlass` / `ciMethodData`，却找不到 `Minecraft Crash Report`、`Description:` 或 `Caused by:`。

## 这类日志属于什么

- 这是 HotSpot 的编译 / JIT 日志格式（`-XX:+PrintCompilation`、`-XX:+LogCompilation` 或某些启动器的“记录编译日志”开关会输出）。
- `version 2` 是日志头，不是 Minecraft 版本；`instanceKlass com/...` 是 JVM 正在处理的类，不是模组列表。
- 这种日志能证明 JVM 在跑，但没有异常正文，无法直接指出崩因。

## 日志定位

1. 先确认开头是不是 `version 2` 和 `JvmtiExport`。
2. 搜索 `Minecraft Crash Report`、`Description:`、`Caused by:`、`Exception`。
3. 一条都没有，就说明拿到的是编译日志，不是普通游戏日志。

## 解决方法

1. 重新导出启动器里的普通 `latest.log`。
2. 关掉启动器 / JVM 参数里的 `PrintCompilation`、`LogCompilation` 之类开关，再复现一次。
3. 有 `crash-reports` 的话打开最新一份，那里才有真正原因。
4. 仍要使用当前日志的话，只把异常附近的几十行发出来，不要整份贴。

## 还解决不了怎么办


请提供：普通 latest.log、crash-reports 里最新一份、启动器与 Java 版本。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStv%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [日志不完整（启动早期就结束）](/error/错误码/log-truncated)
- [Java 运行时损坏（JVM 启动失败）](/error/错误码/java-runtime-broken)
