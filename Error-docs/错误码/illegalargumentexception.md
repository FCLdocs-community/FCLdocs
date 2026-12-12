---
title: "非法参数（IllegalArgumentException）"
fingerprint:
  - "java.lang.IllegalArgumentException: No delegate exists for value null"
  - "java.lang.illegalargumentexception: null"
  - "caused by: java.lang.illegalargumentexception"
  - "java.lang.illegalargumentexception: invalid hand null"
  - "[main/info]: [java.lang.throwable:printstacktrace:643]: caused by: java.lang.illegalargumentexception: the requested compatibility level java_11 could not be set. level is not supported by the active jre or asm version (java 1.8, asm 9.6 (a"
aliases:
  - "caused by: java.lang.illegalargumentexception: : invalid module name: '' is not a java identifier"
  - "java.lang.illegalargumentexception: itemsocketingevent$modifyresult produced an empty output stack."
  - "caused by: java.lang.illegalargumentexception: the requested compatibility level java_25 could not be set. level is not supported by the active jre or asm versi"
  - "java.lang.illegalargumentexception: no window pointer found: 0"
  - "java.lang.illegalargumentexception: ingredients must not be empty."
  - "java.lang.illegalargumentexception: start element (#) is larger than end element (-#)"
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
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 128
confidence: "high"
status: "reviewed"
---

# 非法参数（IllegalArgumentException）

## 问题表现

模组收到非法参数（值/路径/引用不合法）导致崩溃。

```text
[main/info]: [java.lang.throwable:printstacktrace:643]: caused by: java.lang.illegalargumentexception: the requested compatibility level java_11 could not be set. level is not supported by the active jre or asm version (java 1.8, asm 9.6 (asm10_experimental))
```
可能涉及：dreamdisplays_lav.dll（以日志为准）。

## 可能原因

- 配置或数据引用错误。
- 模组与游戏/前置版本不匹配。

## 实战补充（No delegate exists for value null）

崩溃报告是：

```text
Description: Initializing game

java.lang.IllegalArgumentException: No delegate exists for value null
	at net.minecraftforge.registries.ForgeRegistry.getDelegateOrThrow(ForgeRegistry.java:1648)
	at ...BlockColors.handler$hcb000$theSift$northSouthFoliage(BlockColors.java:2020)
```

看崩溃报告的 `Suspected Mod`：

```text
Suspected Mod:
	Mielon's The Sift (the_sift), Version: 2.0.6
		Mixin class: mielon.thesift.client.mixin.WillowFoliageColorsMixin
		Target: net.minecraft.client.color.block.BlockColors
```

这是 `the_sift` 的 Mixin 在 `BlockColors` 初始化时取了一个不存在的注册项。把 `the_sift` 更新到与 1.20.1 / Forge 匹配的版本；没有更新就移除它。

## 排查方法

- 看异常消息里的具体值或路径。
- 看堆栈定位来源模组。

## 解决方法

1. 按报错路径修正配置/资源；涉及模组时更新到与当前游戏匹配的版本，别跨版本复制文件。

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
- [主线程卡死（Watchdog）](/error/错误码/watchdog-shutdown)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
