---
title: "Fabric Class Tweaker 格式/命名空间不匹配"
fingerprint:
  - "Caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.ClassTweakerFormatException: line #: Namespace (intermediary) does not match current runtime namespace (official)"
  - "caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.classtweakerformatexception: namespace (intermediary) does not match current runtime namespace (offi"
  - "caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.classtweakerformatexception: line 1: namespace (intermediary) does not match current runtime namespa"
  - "caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.classtweakerformatexception: line 1: unsupported class tweaker format: v2"
  - "Caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.ClassTweakerFormatException: Namespace (intermediary) does not match current runtime namespace (official)"
  - "Caused by: ... ClassTweakerFormatException: line 1: Unsupported class tweaker format: v2"
aliases:
  - "Caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.ClassTweakerFormatException: Namespace (intermediary) does n"
  - "Caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.ClassTweakerFormatException: line #: Namespace (named) does"
  - "Caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.ClassTweakerFormatException: line #: Unsupported class tweak"
  - "caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.classtweakerformatexception: namespace (named) does not match current runtime namespace (intermediar"
  - "caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.classtweakerformatexception: line 1: unsupported class tweaker format: v2"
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
mc_version: "1.21.11"
java_version: "unknown"
related_mods: []
count: 103
confidence: "high"
status: "reviewed"
---

# Fabric Class Tweaker 格式/命名空间不匹配

## 问题表现

Fabric 启动失败，日志里出现：

```text
Caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.ClassTweakerFormatException: Namespace (intermediary) does not match current runtime namespace (official)
Caused by: ... ClassTweakerFormatException: line 1: Unsupported class tweaker format: v2
```

## 这类日志属于什么

- 属于模组使用了与当前 Fabric Loader 不兼容的 class tweaker 格式/命名空间。
- `intermediary`、`named`、`official` 是 Minecraft 的三种映射命名空间；模组编译时用的命名空间必须与运行时一致。
- `Unsupported class tweaker format: v2` 表示模组用了新版格式，但当前加载器太旧。

## 可能原因

1. Fabric Loader 版本过旧，不支持模组使用的 class tweaker 格式。
2. 模组是为另一个加载器/映射版本构建的（常见于自己构建或非官方移植）。
3. 整合包混用了不同来源的模组。
4. 模组 jar 被错误重打包。

## 日志定位

1. 记下报错里的命名空间：`intermediary`、`named`、`official`。
2. 看日志前面加载的模组列表，找最近添加的模组。
3. 搜索 `ClassTweaker` 上方的堆栈，确认是哪个模组触发的。
4. 记录 Fabric Loader 版本。

## 排查步骤

1. 先更新 Fabric Loader 到整合包要求的版本。
2. 如果更新后仍报错，检查最近添加的模组是否支持当前加载器版本。
3. 删除该模组测试，确认是否恢复。
4. 不要混用不同整合包/不同作者打包的同一模组。
5. 如果是自己构建的模组，确认映射命名空间与运行时一致。

## 解决方法

### 情况 A：Loader 太旧

更新 Fabric Loader。更新前备份整合包。

### 情况 B：模组构建不匹配

换用官方发布版本，或向作者索取与当前加载器匹配的构建。

### 情况 C：混装来源

只保留整合包指定的模组版本，删除手动加入的同名模组。

## 还解决不了怎么办


请提供：Fabric Loader 版本、完整日志、最近添加的模组、游戏版本。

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

- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [Fabric 入口点错误](/error/错误码/fabric-entrypoint)
- [找不到类（ClassNotFoundException）](/error/错误码/classnotfoundexception)
