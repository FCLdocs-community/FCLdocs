---
title: "Forge 安全管理器拦截退出（FMLSecurityManager$ExitTrappedException）"
fingerprint:
  - "cpw.mods.fml.relauncher.FMLSecurityManager$ExitTrappedException"
aliases:
  - "net.minecraftforge.fml.relauncher.FMLSecurityManager$ExitTrappedException"
  - "checkExit"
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
mc_version: "unknown"
java_version: "unknown"
related_mods:
confidence: "high"
status: "reviewed"
---

# Forge 安全管理器拦截退出（FMLSecurityManager$ExitTrappedException）

## 问题表现

启动时出现：

```text
Exception in thread "main" net.minecraftforge.fml.relauncher.FMLSecurityManager$ExitTrappedException
Caused by: cpw.mods.fml.relauncher.FMLSecurityManager$ExitTrappedException
```

## 这类日志属于什么

- Forge 的安全管理器拦截了 `System.exit` 调用。
- 通常不是“安全错误”，而是某个模组/安装器在启动时主动退出，Forge 把退出捕获成异常。
- 常见于旧版 Forge（1.12.2 及更早）和安装器/启动器混用。

## 可能原因

1. 某个模组在初始化时调用 `System.exit`。
2. Forge 安装不完整或版本不匹配。
3. 启动器传入的参数/环境异常。
4. Java 版本与旧版 Forge 不兼容。

## 日志定位

1. 看 `ExitTrappedException` 上面第一条 `Caused by` 或 `ERROR`。
2. 看哪个模组最后初始化。
3. 确认 Forge 与游戏版本、Java 版本匹配。

## 排查步骤

1. 更新/重装对应 Forge 版本。
2. 用折半法禁用模组，定位调用退出的模组。
3. 检查启动参数是否被启动器重复添加。
4. 换用整合包要求的 Java 版本。
5. 仍失败时移除可疑模组。

## 解决方法

### 情况 A：模组主动退出

按堆栈找到调用 System.exit 的模组，更新或移除它；只删配置或换 Java 没用。

### 情况 B：Forge 安装问题

重新安装 Forge，不要手动复制库。

### 情况 C：Java 不兼容

切换到旧版 Forge 支持的 Java。

## 还解决不了怎么办


请提供：Forge 版本、游戏版本、Java 版本、完整日志、最后加载的模组。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

