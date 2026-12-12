---
title: "模块解析冲突（ResolutionException）"
fingerprint:
  - "Caused by: java.lang.module.ResolutionException: Module sodium_service reads another module named sodium_service"
  - "java.lang.module.findexception: module java.instrument not found"
  - "caused by: java.lang.module.findexception: module kotlin.stdlib not found, required by kotlin.stdlib.jdk7"
  - "caused by: java.lang.module.findexception: module jdk.dynalink not found, required by org.openjdk.nashorn"
  - "caused by: java.lang.module.resolutionexception: modules jsr305 and java.annotation export package javax.annotation to module sherpa.onnx._native.lib.win.x64.v1._13._3"
aliases:
  - "Caused by: java.lang.module.ResolutionException: Modules jsr# and java.annotation export package javax.annotation to mod"
  - "caused by: java.lang.module.resolutionexception: modules jsr305 and java.annotation export package javax.annotation to module forge"
  - "caused by: java.lang.module.findexception: module kotlin.stdlib not found, required by kotlin.stdlib.jdk7"
  - "java.lang.module.findexception: module java.instrument not found"
  - "caused by: java.lang.module.findexception: module jdk.dynalink not found, required by org.openjdk.nashorn"
  - "caused by: java.lang.module.findexception: module jopt.simple not found, required by cpw.mods.modlauncher"
  - "caused by: java.lang.module.resolutionexception: modules jsr305 and java.annotation export package javax.annotation to module com.google.auth.oauth2"
category: "file"
severity: "blocking"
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
count: 760
confidence: "high"
status: "reviewed"
---

# 模块解析冲突（ResolutionException）

## 问题表现

Java 模块系统发现包/模块重复或冲突，启动失败。

```text
caused by: java.lang.module.resolutionexception: modules jsr305 and java.annotation export package javax.annotation to module sherpa.onnx._native.lib.win.x64.v1._13._3
```


## 可能原因

- 不同 jar 导出同一个包，或重复安装同一模块。
- 库被拆成多个版本。

## 排查方法

- 看报错点名的两个模块/包。

## 解决方法

1. 移出重复或冲突的文件，核对版本要求。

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

- [jar / 压缩包损坏（ZipException）](/error/错误码/zip-end-header)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
