---
title: "启动器设置的 Java 路径不存在（CreateProcess error=2）"
fingerprint:
  - "Cannot run program \"D:\\JAVA\\jdk-25"
  - "CreateProcess error=2"
aliases:
  - "Cannot run program \"...javaw.exe\": CreateProcess error=2"
  - "error=2, 系统找不到指定的文件"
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

# 启动器设置的 Java 路径不存在（CreateProcess error=2）

## 问题表现

```text
java.io.IOException: Cannot run program "D:\JAVA\jdk-25\bin\javaw.exe" (in directory "D:\profiles\xxx"): CreateProcess error=2, 系统找不到指定的文件
	at java.lang.ProcessBuilder.start(ProcessBuilder.java:1048)
	at com.cleanroommc.relauncher.Relauncher.<init>(Relauncher.java:48)
Caused by: java.io.IOException: CreateProcess error=2, 系统找不到指定的文件
```

## 这类日志属于什么

- 启动器（或 Cleanroom Relauncher 的第二段进程）按版本设置去启动配置好的 Java，但那个 `javaw.exe` 路径不存在。
- `error=2` 是 Windows 的“找不到文件”，不是权限不足（那是 `error=13`）。
- 常见于换盘符、删了 JDK 目录、导入的运行时被清理，或 Java 列表里留下失效条目。
- 游戏还没开始加载，和模组、内存、渲染器都无关。

## 解决方法

1. 进启动器的 Java 设置，重新选一个当前设备上真实存在的 Java，失效条目先删掉。
2. 确认配置路径的盘符和目录没有改名、移动或被卸载；Windows 下必须指向完整的 `bin\javaw.exe`。
3. 没有可用 Java 就重新下载/导入一个 64 位运行时，再启动。
4. Relauncher 会按版本设置再启动一次，第一段 Java 8 能跑不代表配置的 Java 25 存在。
5. 不要删模组，这时 JVM 还没启动。

## 还解决不了怎么办

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 启动器 Java 设置里当前选中的路径
> 3. 完整 latest.log
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [Java 运行时损坏（VM 初始化失败）](/error/错误码/java-runtime-broken)
- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
- [Java 版本过低（UnsupportedClassVersionError）](/error/错误码/unsupported-class-version)
