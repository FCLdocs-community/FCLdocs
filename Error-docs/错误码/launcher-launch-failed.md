---
title: "启动器拉起游戏失败（unable to launch，exit code 1）"
fingerprint:
  - "Summarize: Application error, unable to launch, exit code = 1"
aliases:
  - "Application error, unable to launch"
category: "launcher"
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

# 启动器拉起游戏失败（unable to launch，exit code 1）

## 问题表现

日志只有启动器层的内容：

```text
FCL Version: **.**.**.**
Java Version: 8
Renderer: Holy-GL4ES
Summarize: Application error, unable to launch, exit code = 1
```

后面只有 `Jar Executor argument` 和 `OpenJDK exited with code : 1`，没有 Java 堆栈，也没有 `Caused by`。

## 这类日志属于什么

- 游戏进程没有正常起来，或者刚起来就退出，错误没有写进日志。
- 不是模组崩溃，也不是 OpenGL 报错；`glGetError() always return GL_NOERROR` 只是正常输出。
- **先看摘要后面还有没有内容**：如果同篇日志在 `unable to launch` 之后还有 `hs_err_pid*.log`、`# Problematic frame:`、`SIGSEGV` 或 `OpenJDK exited with code : 6`，说明游戏其实已经启动并在渲染/原生阶段崩溃，不要只按启动失败处理。此时按 [JVM / 本地库崩溃（hs_err）](/error/错误码/hs-err-access-violation) 或对应渲染器页面排查；若崩溃帧是 `libgl4es_114.so` / `libgl4es.so`，见 [Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）](/error/错误码/holy-gl4es-native-crash)。

## 解决方法

1. 先把 FCL 更新到最新版。`1.3.0.x` 这类旧版对新 Java 和新渲染器兼容较差。
2. 检查实例的 Java 版本是否符合当前 Minecraft 和加载器的要求。不同游戏版本所需的 Java 版本可能不同。
3. 若日志显示 Holy-GL4ES 初始化失败，可切换至支持当前游戏版本的 MobileGlues 等渲染器测试。
4. 仍然只有这一段日志的话，补完整的 `latest.log`（带异常和 `Caused by`）再分析。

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

- [移动端退出码 6（渲染器/原生库初始化失败）](/error/错误码/exit-code-6)
- [Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）](/error/错误码/holy-gl4es-native-crash)
- [Java 版本过低（UnsupportedClassVersionError）](/error/错误码/unsupported-class-version)
- [启动器找不到游戏（Cannot find launch target）](/error/错误码/launcher-game-not-found)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
