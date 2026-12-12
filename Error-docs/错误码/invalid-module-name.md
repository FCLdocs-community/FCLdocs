---
title: "模组 jar 文件名不合法（Invalid module name）"
fingerprint:
  - "java.lang.IllegalArgumentException: : Invalid module name: '' is not a Java identifier"
aliases:
  - "Invalid module name"
  - "ModDirTransformerDiscoverer"
category: "mods"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "zl"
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

# 模组 jar 文件名不合法（Invalid module name）

## 问题表现

启动时在扫描 mods 目录阶段退出：

```text
java.lang.IllegalArgumentException: : Invalid module name: '' is not a Java identifier
	at java.base/java.lang.module.ModuleDescriptor.newAutomaticModule(Unknown Source)
	at cpw.mods.securejarhandler/cpw.mods.jarhandling.impl.Jar.computeDescriptor(Jar.java:51)
	at net.minecraftforge.fml.loading.ModDirTransformerDiscoverer.visitFile(...)
```

## 这类日志属于什么

- Java 模块系统要为每个 jar 生成一个自动模块名。
- 当加载器根据 JAR 文件名生成自动模块名时，生成的名称可能为空或包含非法标识符，导致扫描失败。
- 若模块名来自 JAR 内的模块声明，修改文件名通常无法修复。

## 解决方法

1. 根据堆栈中的 JAR 路径确认出错文件，检查是否为正确的模组版本。
2. 若错误来自自动模块名，可备份后将文件重命名为以英文字母开头的简单名称，再重试。
3. 若仍报错，重新下载对应版本，或向模组作者反馈完整异常栈。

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
- [本地库缺失或不兼容（UnsatisfiedLinkError）](/error/错误码/unsatisfied-link-error)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
