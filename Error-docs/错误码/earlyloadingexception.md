---
title: EarlyLoadingException：Duplicate mods found
fingerprint: "net.minecraftforge.fml.loading.EarlyLoadingException: Duplicate mods found"
aliases:
  - "net.minecraftforge.fml.loading.EarlyLoadingException: Could not execute entrypoint stage 'client' due to errors, provide"
  - "net.minecraftforge.fml.loading.EarlyLoadingException: Could not execute entrypoint stage 'main' due to errors, provided "
  - "net.minecraftforge.fml.loading.EarlyLoadingException: Duplicate mod{MINECRAFT_USERNAME} found"
category: mods
severity: crash
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 252
confidence: low
status: draft
---

# EarlyLoadingException：Duplicate mods found

## 现象

日志/崩溃报告出现该异常，对应阶段失败或崩溃（见下方典型日志）。

## 日志关键词

- `EarlyLoadingException`

## 错误指纹

```text
net.minecraftforge.fml.loading.EarlyLoadingException: Duplicate mods found
```

## 典型日志

```log
net.minecraftforge.fml.loading.EarlyLoadingException: Duplicate mods found
```

## 根因

模组早期加载失败，如 Duplicate mods found（装了重复模组）。

## 解决步骤

1. 移出重复的模组/版本，只留一份。

## 易混淆

同一异常类可能由不同模组/场景触发，请以类名/包名和 `Caused by` 为准。

## 相关错误

- 同分类其它错误页与[错误速查表](/error/错误速查)。

## 实战补充（重复模组）

如果日志是：

```text
EarlyLoadingException: Duplicate mods found
```

说明 `mods` 目录里有同一个模组的多个版本（常见于更新后旧 jar 没删）。

处理：

1. 按日志里的 mod id 搜索 `mods` 目录，删除旧版本。
2. 不要同时放官方版和 fork 版。
3. 删除后重启，确认只剩一个 jar。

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

