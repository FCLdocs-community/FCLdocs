---
title: "原生内存不足（OutOfMemoryError: Native memory allocation failed）"
fingerprint:
  - "java.lang.outofmemoryerror: native memory allocation failed"
  - "native memory allocation (mmap) failed"
aliases:
  - "native memory allocation failed"
category: "memory"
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
confidence: "high"
status: "reviewed"
---

# 原生内存不足（OutOfMemoryError: Native memory allocation failed）

## 问题表现

```text
java.lang.OutOfMemoryError: Native memory allocation failed
```

## 这类日志属于什么

- 不是 Java 堆不够，而是进程向系统申请原生内存失败。
- 常见于设备 RAM 不足、32 位 Java、或原生库占用过多。

## 排查步骤

1. 降低 `-Xmx`，给系统和原生库留空间。
2. 减少模组数量，降低渲染距离和视距。
3. 关闭后台应用，释放设备内存。
4. 关掉其它占内存的程序，给系统和原生库留出余量。
5. 如果日志同时出现系统杀进程，参考 [exit with 137](/error/错误码/exit-code-137)。


## 还解决不了怎么办


请提供：完整堆栈（`Math.floorDiv` 下面的模组行）、复现场景、配置改动。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。
