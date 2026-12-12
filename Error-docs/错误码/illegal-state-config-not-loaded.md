---
title: "配置未加载就读取（Cannot get config value before config is loaded）"
fingerprint:
  - "java.lang.illegalstateexception: cannot get config value before config is loaded."
aliases: []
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 配置未加载就读取（Cannot get config value before config is loaded）

## 问题表现

启动时崩溃，日志里出现：

```text
java.lang.IllegalStateException: Cannot get config value before config is loaded.
```

## 这类日志属于什么

- 属于模组初始化顺序问题：配置还没加载，就有代码读取配置项。
- 常见于模组在构造函数、静态初始化、注册阶段过早访问配置。
- 与其他模组的加载顺序、配置文件是否存在也有关。

## 可能原因

1. 模组自身初始化顺序错误（代码 bug）。
2. 配置文件缺失/损坏，配置加载被跳过。
3. 模组版本与游戏/加载器不匹配。
4. 另一个模组提前触发了该模组的代码。

## 日志定位

1. 看 `Caused by` 下面第一段模组包名，确定触发模组。
2. 看崩溃报告 `Description`，通常是 `Initializing game` 或模组加载阶段。
3. 检查该模组的配置文件是否存在。
4. 记录最近是否更新/添加过模组。

## 排查步骤

1. 更新触发模组到最新版本。
2. 备份后删除该模组配置，让它重新生成。
3. 如果最近才出现，回退最近更新的模组。
4. 仍失败则移除该模组。

## 解决方法

### 情况 A：模组 bug

更新模组；仍不行则移除并向作者反馈。

### 情况 B：配置缺失

删除旧配置让其重建；不要手动创建空配置。

### 情况 C：加载顺序冲突

更新相关模组；必要时调整模组组合。

## 还解决不了怎么办


请提供：完整日志、触发模组、配置文件列表、最近更新记录。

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

- [非法状态（IllegalStateException）（通用）](/error/错误码/illegalstateexception)
- [重复模组与配置加载失败](/error/错误码/configfiletypehandler-configloadingexception)
