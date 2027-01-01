---
title: ClassFormatError：类中出现重复字段或方法定义
fingerprint:
  - "ClassFormatError: Duplicate method name"
  - "ClassFormatError: Duplicate field name"
aliases:
  - "java.lang.ClassFormatError: Duplicate method name"
  - "java.lang.ClassFormatError: Duplicate field name"
  - "Duplicate method name with signature in class file"
  - "Duplicate field name with signature in class file"
category: mods
severity: crash
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "unknown"
java_version: "unknown"
related_mods: []
count: 0
confidence: medium
status: draft
---

# ClassFormatError：类中出现重复字段或方法定义

## 现象

游戏在加载或转换目标类时崩溃，最终异常可能是 `ClassFormatError: Duplicate method name ... with signature ... in class file ...`，也可能是 `ClassFormatError: Duplicate field name ... with signature ... in class file ...`。这说明 JVM 无法接受最终生成的类字节码。

## 日志关键词

- `ClassFormatError`
- `Duplicate method name`
- `Duplicate field name`
- `in class file`

## 错误指纹

```text
ClassFormatError: Duplicate method name "..." with signature "..." in class file ...
ClassFormatError: Duplicate field name "..." with signature "..." in class file ...
```

## 典型日志

```log
java.lang.RuntimeException: java.lang.ClassFormatError: Duplicate method name "..." with signature "..." in class file ...
java.lang.RuntimeException: java.lang.ClassFormatError: Duplicate field name "..." with signature "..." in class file ...
```

## 根因

目标类经过一次或多次字节码转换后出现重复字段或重复方法。常见原因是模组、OptiFine 或兼容补丁修改了同一字段或方法，且组合后的构建不兼容；也可能是损坏或错配的 jar。仅凭异常类名不能确定具体模组，应结合最终崩溃栈中的转换服务、目标类和模组列表核对。

## 解决步骤

1. 备份版本目录，临时移出最近安装或更新的类转换、OptiFine 和兼容补丁组件，用最小组合重启。
2. 若最小组合复现，核对 Minecraft、Forge 与 OptiFine 的发布页支持组合，换用明确兼容的构建。
3. 若移出某个组件后消失，再逐个恢复其它模组，确认是哪一组转换发生冲突。
4. 保留完整崩溃报告、重复字段或方法名称及签名和目标类名，反馈给对应组件维护者。

## 易混淆

这不是 Java 版本过低，也不是存档损坏。不要在没有转换栈证据时直接重装 Java 或删除世界。

## 相关错误

- 同分类其它错误页与[错误速查表](/error/错误速查)。

## 还解决不了怎么办

> **还是解决不了？** 带上 Minecraft、加载器、Java、模组列表、完整 `latest.log` 与崩溃报告，以及重复字段或方法名称和签名，发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDQ0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 最终异常与完整调用栈
> 2. 重复字段或方法名称和签名
> 3. 最近更新过的 OptiFine、转换器或兼容补丁
> 4. 是否只在特定模组组合下复现
