---
sidebar_position: 1
title: Java 版本不匹配
---

# Java 版本不匹配

## 症状

启动直接失败，日志里出现：

```text
Caused by: java.lang.UnsupportedClassVersionError: <模组或类名> has been compiled by a more recent
version of the Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes
class file version 55.0
```

关键判断：**模组/游戏要求的 `class file version` 高于当前 Java 支持的版本。**

## 版本对照

Java 版本和 class file 版本是一一对应的：

| Java 版本 | class file 版本 |
| --- | --- |
| Java 8 | 52 |
| Java 11 | 55 |
| Java 16 | 60 |
| Java 17 | 61 |
| Java 21 | 65 |
| Java 25 | 69 |

游戏版本对应的 Java（按官方要求整理）：

| 游戏版本 | 需要 Java | class file 版本 |
| --- | --- | --- |
| 1.16 及更早 | Java 8 | 52 |
| 1.17 | Java 16+ | 60+ |
| 1.18 – 1.20.4 | Java 17 | 61 |
| 1.20.5 – 1.21.x | Java 21 | 65 |
| 26.x（当前最新） | Java 25 | 69 |

:::note
较新版本可能要求 64 位 Java。请同时核对游戏版本、启动器支持的平台和 Java 运行时架构；系统位数与所选 Java 的位数需要分别检查。
:::

日志里「compiled by … class file version 65.0」而「only recognizes up to 55.0」，就说明这个模组是用 Java 21 编译的，但你当前用的是 Java 11。

## 常见原因

- 启动器里给这个版本选的 Java 太旧（或自动选错了）。
- 装的模组比游戏版本要求的 Java 更高（比如 1.20.1 + 用 Java 21 编译的模组）。
- 系统里只有旧 Java，启动器回退到了旧版本。

## 解决办法

1. 在启动器里把该实例的 Java 版本调到与游戏版本匹配（见上表），优先 Java 17 / 21。
2. 如果提示某个模组要求 69（Java 25），要么升级 Java，要么换用适配当前 Java 的模组版本。
3. 只装与游戏版本一致的模组；跨版本模组容易触发 class 版本冲突。

:::tip
`UnsupportedClassVersionError` 报的是**加载的第一个不匹配类**。修好一个后如果还报同类错误，说明还有别的高版本模组，继续按同样方法排查。
:::
