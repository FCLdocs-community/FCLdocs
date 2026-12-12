---
title: "Java 运行时损坏（VM 初始化失败）"
fingerprint:
  - "Error occurred during initialization of VM"
  - "java/lang/NoClassDefFoundError: java/lang/Object"
aliases:
  - "NoClassDefFoundError: java/lang/Object"
category: "java"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "zl"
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

# Java 运行时损坏（VM 初始化失败）

## 问题表现

日志很短，只有：

```text
Error occurred during initialization of VM
java/lang/NoClassDefFoundError: java/lang/Object
# Process exited with status: exit code: 1
```

## 这类日志属于什么

- JVM 还没开始加载游戏，就连 `java.lang.Object` 都找不到。
- 说明当前选择的 Java 运行时文件不完整、被删过，或者根本不适配这个实例。
- 和模组、内存、渲染器都无关。

## 解决方法

1. 在 FCL 版本设置 → Java 版本里换一个 Java 再启动。
2. 例如 1.12.2 通常使用 Java 8。其他版本请按 Minecraft 和加载器的要求选择 Java。
3. 列表里没有合适的 Java，就先下载/导入一个。
4. 先换一个完整 Java 再复测；删模组、改内存、换渲染器都不影响这个错误。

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

## 相关问题

- [Java 版本过低（UnsupportedClassVersionError）](/error/错误码/unsupported-class-version)
- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
