---
title: "JVM 启动失败（参数 / 内存设置）"
fingerprint:
  - "Unrecognized VM option '...' / Invalid maximum heap size: -Xmx..."
  - "invalid maximum heap size: -xmx4300m"
  - "improperly specified vm option '...'"
  - "error: could not create the java virtual machine."
  - "did you mean '(+/-)useg1gc'? error: could not create the java virtual machine."
  - "did you mean '(+/-)unlockexperimentalvmoptions'? error: could not create the java virtual machine."
aliases:
  - "Could not create the Java Virtual Machine"
  - "Invalid maximum heap size"
  - "Improperly specified VM option"
  - "error: could not create the java virtual machine."
  - "invalid maximum heap size: -xmx4300m"
  - "did you mean '(+/-)useg1gc'? error: could not create the java virtual machine."
  - "did you mean '(+/-)unlockexperimentalvmoptions'? error: could not create the java virtual machine."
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
count: 548
confidence: "high"
status: "reviewed"
---

# JVM 启动失败（参数 / 内存设置）

## 问题表现

游戏尚未加载就退出，提示无法创建 JVM 或参数无效。

```text
did you mean '(+/-)unlockexperimentalvmoptions'? error: could not create the java virtual machine.
```


## 可能原因

- JVM 参数不被当前 Java 支持。
- 最大内存超过设备/位数上限。

## 排查方法

- 看 `Unrecognized VM option` 或 `Invalid maximum heap size` 的具体值。

## 解决方法

1. 清空/恢复默认 JVM 参数，确认可启动。
2. 报 `Improperly specified VM option` 或 `Unrecognized VM option` 时，把该参数删掉或换成当前 Java 版本支持的写法；参数名要对应这个 JDK 才认得。
3. 报 `Invalid maximum heap size` 时调整 -Xmx，不要一次分配超过物理内存的堆。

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

- [内存不足（OutOfMemoryError）](/error/错误码/out-of-memory-heap)
- [Java 版本过低（UnsupportedClassVersionError）](/error/错误码/unsupported-class-version)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
