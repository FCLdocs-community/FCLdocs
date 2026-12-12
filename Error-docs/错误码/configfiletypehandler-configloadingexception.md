---
title: "重复模组与配置加载失败"
fingerprint:
  - "net.minecraftforge.fml.config.ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file curios-server.toml of type SERVER for modid curios"
  - "net.minecraftforge.fml.loading.earlyloadingexception: duplicate mods found"
aliases:
  - "net.minecraftforge.fml.config.ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file castle_in_the_sky"
  - "net.minecraftforge.fml.config.ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file eidolon<path> of"
  - "net.minecraftforge.fml.config.ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file fastleafdecay-ser"
  - "net.minecraftforge.fml.config.configfiletypehandler$configloadingexception: failed loading config file eidolon/dark_prayer.toml of type server for modid eidolon"
  - "net.minecraftforge.fml.config.configfiletypehandler$configloadingexception: failed loading config file modernfix-common.toml of type common for modid modernfix"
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
count: 108
confidence: "high"
status: "reviewed"
---

# 重复模组与配置加载失败

## 问题表现

启动时出现两类错误之一：

```text
net.minecraftforge.fml.loading.EarlyLoadingException: Duplicate mods found
net.minecraftforge.fml.config.ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file curios-server.toml of type server for modid curios
```

## 这类日志属于什么

- `Duplicate mods found`：同一个 modid 被加载了多次，通常是两个版本 jar 同时在 mods 里。
- `ConfigLoadingException`：某个模组的配置文件读不出来，可能是格式损坏、权限问题或被异常退出写坏。
- 两者都发生在启动早期，游戏通常还没到主界面。

## 可能原因

1. 同一个模组装了多个版本，或同一 jar 被复制了两份。
2. 整合包更新后旧 jar 没删。
3. 配置文件包含非法字符、被截断，或手动改错。
4. 配置文件被另一个程序占用/无写入权限。
5. 模组版本与配置格式不匹配。

## 日志定位

1. `Duplicate mods found` 后面通常会列出重复的 modid 和路径，记下它们。
2. `ConfigLoadingException` 会给出具体配置文件名和 modid。
3. 看错误是 `early loading`（重复模组）还是 `config`（配置）。
4. 检查 mods 文件夹里是否有 `xxx (1).jar`、`.jar.bak`、`.disabled`。

## 排查步骤

1. 按 modid 搜索 mods 文件夹，删除重复版本，只保留一个。
2. 如果是配置错误，先备份配置文件。
3. 删除报错的那一个配置文件，让模组重新生成。
4. 重启验证；仍失败则更新该模组。
5. 不要一次删除整个 config 文件夹，以免丢失其他设置。

## 解决方法

### 情况 A：重复模组

只保留一个版本。注意客户端/服务端是否需要不同版本。

### 情况 B：配置损坏

删除对应配置文件重建。若重建后仍报错，说明模组版本与配置格式不匹配，更新/回退模组。

### 情况 C：权限/占用

关闭占用配置文件的程序，确认游戏目录可写。

## 还解决不了怎么办


请提供：完整日志、重复 modid/配置文件路径、mods 列表、最近是否更新过整合包。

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

- [Forge / NeoForge 模组加载失败](/error/错误码/mod-loading-failed)
- [缺少前置模组](/error/错误码/mod-dependency-missing)
- [JSON 解析错误](/error/错误码/jsonsyntaxexception)
