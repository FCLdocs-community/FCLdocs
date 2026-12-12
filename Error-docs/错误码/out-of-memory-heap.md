---
title: "内存不足（OutOfMemoryError）"
fingerprint:
  - "java.lang.OutOfMemoryError: Java heap space"
  - "java.lang.outofmemoryerror: null"
  - "caused by: java.lang.outofmemoryerror"
  - "com.google.common.util.concurrent.executionerror: java.lang.outofmemoryerror: gc overhead limit exceeded"
aliases:
  - "Java heap space"
  - "OutOfMemoryError: Java heap space"
  - "java.lang.outofmemoryerror: java heap space"
  - "java.lang.outofmemoryerror: failed to resize buffer from # bytes to -# bytes"
  - "java.util.concurrent.completionexception: java.lang.outofmemoryerror: java heap space"
  - "caused by: java.lang.outofmemoryerror: java heap space"
  - "java.lang.outofmemoryerror: failed to resize buffer from # bytes to # bytes"
  - "caused by: java.lang.outofmemoryerror"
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
java_version: "unknown"
related_mods: []
count: 853
confidence: "high"
status: "reviewed"
---

# 内存不足（OutOfMemoryError）

## 问题表现

加载或运行时内存耗尽，游戏崩溃或卡死。

```text
com.google.common.util.concurrent.executionerror: java.lang.outofmemoryerror: gc overhead limit exceeded
```


## 可能原因

- 分配的最大内存不足。
- 光影/大整合包/超远视距占用过高。

## 排查方法

- 看是否为 `Java heap space`。

## 解决方法

1. 适当调大最大内存，但给系统留足空间。
2. 关闭光影、降低视距与渲染距离。
3. 先把 -Xmx 调大并给系统留 1～2G；仍涨内存就用二分法移出大型或泄漏模组。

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

- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
- [Java 版本过低（UnsupportedClassVersionError）](/error/错误码/unsupported-class-version)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
