---
title: "主线程卡死（Watchdog）"
fingerprint:
  - "java.lang.Error: Watchdog (Client shutdown from post-main / window close callback)"
  - "java.lang.error: watchdog"
  - "java.lang.error: watchdog (client shutdown from post-main)"
  - "java.lang.error: watchdog (client shutdown from window close callback)"
  - "java.lang.error: watchdog (client shutdown from post-main) detected that a single server tick took too long"
aliases:
  - "Watchdog"
  - "Client shutdown"
  - "java.lang.error: watchdog (client shutdown from window close callback)"
  - "java.lang.error: watchdog (client shutdown from post-main)"
  - "java.lang.error: watchdog (client shutdown from post-main) detected that a single server tick took too long"
  - "java.lang.error: watchdog"
category: "crash"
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
count: 613
confidence: "high"
status: "reviewed"
---

# 主线程卡死（Watchdog）

## 问题表现

游戏无响应后被看门狗强制关闭。

```text
java.lang.error: watchdog (client shutdown from post-main) detected that a single server tick took too long
```


## 可能原因

- 某个模组在主线程死循环/同步阻塞。
- 渲染或区块加载卡住。

## 实战补充（关闭游戏时才出现：Client shutdown from post-main）

如果崩溃报告是：

```text
Description: Client shutdown from post-main
java.lang.Error: Watchdog
	at com.mojang.blaze3d.platform.ClientShutdownWatchdog...
```

这不是游戏内卡死，而是关闭游戏时超过看门狗时限：世界已经保存，玩家也已经退出世界，只是关闭进程太慢。

处理：

1. 存档已经保存，可以直接强制关闭，不会回档。
2. 每次退出都卡的话，先关光影或换一个渲染器再试。
3. 还卡就更新或移除最近加入的渲染、UI 类模组。

## 排查方法

- 确认卡在启动、进世界还是特定操作。

## 解决方法

1. 看线程堆栈定位卡住的模组。
2. 降负载、按堆栈点名模组更新；仍失败就移除它。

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

- [JVM / 本地库崩溃（hs_err）](/error/错误码/hs-err-access-violation)
- [类初始化失败（ExceptionInInitializerError）](/error/错误码/exceptionininitializererror)
- [类型转换失败（ClassCastException）](/error/错误码/classcastexception)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
