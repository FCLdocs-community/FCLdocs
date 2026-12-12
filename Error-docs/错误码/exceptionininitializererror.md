---
title: "类初始化失败（ExceptionInInitializerError）"
fingerprint:
  - "java.lang.ExceptionInInitializerError: null"
  - "java.lang.exceptionininitializererror"
  - "[main/error]: java.lang.exceptionininitializererror"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.runtimeexception: io.github.toolfactory.jvm.util.objectprovider$buildingexception: exception occurred while retrieving the implementation of class io.github.toolfactory.j"
aliases:
  - "Caused by: java.lang.ExceptionInInitializerError: Exception java.lang.RuntimeException: java.lang.UnsatisfiedLinkError:"
  - "java.lang.ExceptionInInitializerError"
  - "Caused by: java.lang.ExceptionInInitializerError: Exception java.lang.RuntimeException: io.github.toolfactory.jvm.util.O"
  - "java.lang.exceptionininitializererror: null"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.runtimeexception: io.github.toolfactory.jvm.util.objectprovider$buildingexception: excepti"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.bootstrapmethoderror: java.lang.runtimeexception: mixin transformation of com.mojang.authl"
  - "net.minecraftforge.fml.common.loaderexception: java.lang.exceptionininitializererror"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.exceptionininitializererror [in thread \"main\"]"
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
count: 1078
confidence: "high"
status: "reviewed"
---

# 类初始化失败（ExceptionInInitializerError）

## 问题表现

某个类静态初始化抛错，导致加载失败。

```text
caused by: java.lang.exceptionininitializererror: exception java.lang.runtimeexception: io.github.toolfactory.jvm.util.objectprovider$buildingexception: exception occurred while retrieving the implementation of class io.github.toolfactory.jvm.function.catalog.getdeclaredfieldsfunction (jvm architect
```


## 可能原因

- 初始化时依赖缺失或版本不匹配。

## 排查方法

- 展开 `Caused by` 看真正异常。

## 解决方法

1. 展开 Caused by 找根因，补缺失前置或对齐模组版本；仍报就移除该模组。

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
- [主线程卡死（Watchdog）](/error/错误码/watchdog-shutdown)
- [类型转换失败（ClassCastException）](/error/错误码/classcastexception)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
