---
title: "Java 版本过低（UnsupportedClassVersionError）"
fingerprint:
  - "java.lang.UnsupportedClassVersionError: <class> has been compiled by a more recent version of the Java Runtime (class file version XX.0), this version ... recognizes ... up to YY.0"
  - "java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file version 65.0),"
  - "java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file version 69.0),"
  - "java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file version 61.0),"
  - "[main/info]: [java.lang.throwable:printstacktrace:682]: caused by: java.lang.unsupportedclassversionerror: net/minecraft/util has been compiled by a more recent version of the java runtime (class file version 65.0), this version of the java"
aliases:
  - "Unsupported class file major version"
  - "has been compiled by a more recent version"
  - "caused by: java.lang.unsupportedclassversionerror: net/devtech/arrp/arrp has been compiled by a more recent version of the java runtime (class file version 69.0"
  - "caused by: java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file ver"
  - "caused by: java.lang.unsupportedclassversionerror: com/ishland/c2me/opts/accel/opencl/wrapper/modwrapper has been compiled by a more recent version of the java"
  - "[main/info]: [java.lang.throwable:printstacktrace:682]: caused by: java.lang.unsupportedclassversionerror: net/minecraft/util has been compiled by a more recent"
  - "java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file version 65.0),"
  - "java.lang.unsupportedclassversionerror: net/minecraftforge/bootstrap/forgebootstrap has been compiled by a more recent version of the java runtime (class file v"
  - "caused by: java.lang.unsupportedclassversionerror: com/ishland/c2me/opts/accel/opencl/wrapper/modwrapper has been compiled by a more recent version of the java "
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
java_version: "过低"
related_mods: []
count: 407
confidence: "high"
status: "reviewed"
---

# Java 版本过低（UnsupportedClassVersionError）

## 问题表现

模组/游戏要求更高的 Java，启动直接失败。

```text
[main/info]: [java.lang.throwable:printstacktrace:682]: caused by: java.lang.unsupportedclassversionerror: net/minecraft/util has been compiled by a more recent version of the java runtime (class file version 65.0), this version of the java runtime only recognizes class file versions up t
```


## 可能原因

- 当前 Java 低于模组/游戏要求。

## 排查方法

- 看 `class file version X` 与 `up to Y` 的差值。

## 解决方法

1. 按游戏版本切换到匹配 Java（1.16.5 及以下 Java 8、1.18–1.20.4 Java 17、1.20.5+ Java 21、26.x Java 25）。

## 实战补充（Java 版本选择）

`UnsupportedClassVersionError` 表示 Java 版本低于模组/游戏要求。

1. 按 Minecraft 和加载器的要求选择 Java。常见版本中，1.16.5 通常使用 Java 8，1.17 使用 Java 16，1.18–1.20.4 使用 Java 17，1.20.5–1.21.x 使用 Java 21。
2. 启动器里切换对应 Java，不要只改环境变量。
3. 模组要求更高 Java 时，升级 Java 或换模组版本。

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

- [内存不足（OutOfMemoryError）](/error/错误码/out-of-memory-heap)
- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
