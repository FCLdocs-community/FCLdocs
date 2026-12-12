---
title: "并发修改异常（ConcurrentModificationException）"
fingerprint:
  - "java.util.ConcurrentModificationException: null"
  - "java.util.concurrentmodificationexception"
  - "exception in thread \"thread-0\" java.util.concurrentmodificationexception"
  - "java.util.concurrentmodificationexception: threadlocalrandom accessed from a different thread (owner: render thread, current: server thread)"
aliases:
  - "java.util.ConcurrentModificationException"
  - "Exception in thread \"Thread-#\" java.util.ConcurrentModificationException"
  - "java.util.ConcurrentModificationException: ThreadLocalRandom accessed from a different thread (owner: Render thread, cur"
  - "java.util.concurrentmodificationexception: null"
  - "exception in thread \"thread-0\" java.util.concurrentmodificationexception"
  - "java.util.concurrent.completionexception: java.util.concurrentmodificationexception"
  - "java.util.concurrentmodificationexception: threadlocalrandom accessed from a different thread (owner: render thread, current: server thread)"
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
count: 640
confidence: "high"
status: "reviewed"
---

# 并发修改异常（ConcurrentModificationException）

## 问题表现

遍历集合时被并发修改，游戏崩溃。

```text
java.util.concurrentmodificationexception: threadlocalrandom accessed from a different thread (owner: render thread, current: server thread)
```


## 可能原因

- 模组在线程/事件中改动同一集合。

## 排查方法

- 查看该异常附近的堆栈与 Caused by，确认涉及哪个模组/组件。

## 解决方法

1. 按堆栈点名的模组更新到同一游戏版本；仍报就把完整堆栈反馈给作者。

## 实战补充（线程安全）

`ConcurrentModificationException` 常见于模组在错误的线程修改列表/注册表。

1. 更新报错堆栈里的模组。
2. 检查是否同时装了两个修改同一内容的模组。
3. 渲染线程/主线程违规的，参考 [渲染线程违规](/error/错误码/illegal-state-render-thread)。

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
