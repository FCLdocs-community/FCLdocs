---
title: "数组/列表越界（IndexOutOfBounds）"
fingerprint:
  - "java.lang.IndexOutOfBoundsException: Index # out of bounds for length #"
  - "java.lang.indexoutofboundsexception"
  - "java.lang.arrayindexoutofboundsexception"
  - "java.lang.indexoutofboundsexception: null"
  - "java.lang.runtimeexception: java.util.concurrent.completionexception: java.lang.arrayindexoutofboundsexception: index {minecraft_username}#{minecraft_username} out of bounds for length 57{minecraft_username}3"
aliases:
  - "java.lang.IndexOutOfBoundsException: Index: #, Size: #"
  - "java.lang.IndexOutOfBoundsException"
  - "java.lang.IndexOutOfBoundsException: null"
  - "caused by: java.lang.arrayindexoutofboundsexception: index # out of bounds for length #"
  - "java.lang.indexoutofboundsexception: index: 1, size: 0"
  - "exception in thread \"main\" [main/info]: [java.lang.throwable$wrappedprintstream:println:-1]: java.lang.arrayindexoutofboundsexception: 5"
  - "java.lang.arrayindexoutofboundsexception: index 16 out of bounds for length 16"
  - "java.lang.arrayindexoutofboundsexception: index 1 out of bounds for length 1"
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
count: 258
confidence: "high"
status: "reviewed"
---

# 数组/列表越界（IndexOutOfBounds）

## 问题表现

模组取越界下标，导致崩溃。

```text
java.lang.runtimeexception: java.util.concurrent.completionexception: java.lang.arrayindexoutofboundsexception: index {minecraft_username}#{minecraft_username} out of bounds for length 57{minecraft_username}3
```


## 可能原因

- 对数据长度的假设错误。

## 排查方法

- 查看该异常附近的堆栈与 Caused by，确认涉及哪个模组/组件。

## 解决方法

1. 看堆栈里第一个非原版帧（`TRANSFORMER/模组名@` 或 jar 名），把那个模组更新到匹配版本。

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
