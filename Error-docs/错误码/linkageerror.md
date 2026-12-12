---
title: "类链接 / 字节码错误（LinkageError、VerifyError 等）"
fingerprint:
  - "java.lang.LinkageError: loader constraint violation: loader 'MC-BOOTSTRAP' @#c# wants to load interface org.apache.logging.log#j.util.MessageSupplier. (org.apache.logging.log#j.util.MessageSupplier is in module org.apache.logging.log#j@#.#.# of loader 'MC-BOOTSTRAP' @#c#, parent loader 'bootstrap')"
  - "java.lang.verifyerror: bad local variable type"
  - "java.lang.verifyerror: bad type on operand stack"
  - "java.lang.linkageerror: loader constraint violation"
aliases:
  - "java.lang.LinkageError: loader constraint violation: loader 'MC-BOOTSTRAP' @#f# wants to load interface org.apache.loggi"
  - "java.lang.LinkageError: loader constraint violation: loader 'MC-BOOTSTRAP' @# wants to load interface org.apache.logging"
  - "java.lang.LinkageError: loader constraint violation: loader 'MC-BOOTSTRAP' @#cf#d#be wants to load interface org.apache."
  - "java.lang.illegalaccesserror: failed to access class"
  - "java.lang.bootstrapmethoderror: java.lang.runtimeexception: mixin transformation of"
  - "java.lang.LinkageError: loader constraint violation"
  - "java.lang.IllegalAccessError: Failed to access class ..."
  - "java.lang.BootstrapMethodError: java.lang.RuntimeException: Mixin transformation of ... failed"
category: "mods"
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
count: 70
confidence: "high"
status: "reviewed"
---

# 类链接 / 字节码错误（LinkageError、VerifyError 等）

## 问题表现

启动或加载模组时出现：

```text
java.lang.VerifyError: Bad local variable type
java.lang.VerifyError: Bad type on operand stack
java.lang.LinkageError: loader constraint violation
java.lang.IllegalAccessError: Failed to access class ...
java.lang.BootstrapMethodError: java.lang.RuntimeException: Mixin transformation of ... failed
```

## 这类日志属于什么

- 属于类加载/字节码层面的冲突，不是普通配置错误。
- `VerifyError`：字节码校验失败，常见于模组被错误重打包、Java 版本不匹配、字节码被其他工具改动。
- `LinkageError: loader constraint violation`：同一个类被不同类加载器加载，版本不一致。
- `IllegalAccessError`：模组访问了另一个模组/原版的非公开成员，通常是版本不匹配。
- `BootstrapMethodError`：常与 mixin/字节码转换失败一起出现。

## 可能原因

1. 同一个库/模组被加载了多个版本。
2. 模组与游戏/Java 版本不匹配。
3. 模组 jar 被优化工具、重打包工具改坏。
4. 多个 mixin/核心模组修改同一段字节码。
5. Java 版本与模组要求不一致。

## 日志定位

1. 看报错里的两个类名/加载器名，确认是哪两个版本冲突。
2. 搜索 `loader constraint violation`，它通常会列出两个加载位置。
3. 看 `Caused by` 里的 mixin 配置名，判断是否 mixin 冲突。
4. 记录 Java 版本和游戏版本。

## 排查步骤

1. 删除重复的库/模组，只保留一个版本。
2. 重新下载报错涉及的模组，排除 jar 损坏。
3. 确保 Java 版本符合模组要求。
4. 移除最近添加的核心/优化/mixin 模组测试。
5. 仍复现时用折半法定位。

## 解决方法

### 情况 A：重复库

统一版本，删除多余 jar。不要手动替换 libraries 里的库。

### 情况 B：字节码损坏

重新下载模组，不要使用被修改过的 jar。

### 情况 C：mixin 冲突

二选一，或换兼容版本。

## 还解决不了怎么办


请提供：完整日志、两个冲突类的名字/加载位置、Java 版本、mods 列表。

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

- [Mixin 注入失败](/error/错误码/mixin-apply-failed)
- [找不到类（ClassNotFoundException）（通用）](/error/错误码/classnotfoundexception)
- [Java 版本过低（UnsupportedClassVersionError）](/error/错误码/unsupported-class-version)
