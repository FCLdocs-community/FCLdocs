---
title: "非法状态（IllegalStateException）（通用）"
fingerprint:
  - "java.lang.IllegalStateException: Cannot get config value before config is loaded."
  - "java.lang.illegalstateexception"
  - "java.lang.illegalstateexception: null"
  - "java.lang.illegalstateexception:"
aliases:
  - "java.lang.illegalstateexception: failed to load registries due to errors"
  - "caused by: java.lang.illegalstateexception: failed to load registries due to above errors"
  - "java.lang.IllegalStateException: Failed to load registries due to above errors"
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
mc_version: "1.21.1"
java_version: "21"
related_mods: []
count: 198
confidence: "high"
status: "reviewed"
---

# 非法状态（IllegalStateException）（通用）

## 问题表现

崩溃报告的主异常是 `IllegalStateException`，消息可能是空的，也可能带具体状态描述。

```text
java.lang.IllegalStateException
java.lang.IllegalStateException: null
java.lang.IllegalStateException: Failed to load registries due to above errors
```

## 这篇文章负责什么

- 只负责**初步识别**和通用排查。
- `IllegalStateException` 是一个“大类”，同一个异常类下有大量完全不同的故障。日志里只要出现具体关键字，就应优先看对应专题：
  - `No SystemInfoProvider found` → [缺少 oshi 系统信息库](/error/错误码/oshi-system-info-missing)
  - `RenderSystem called from wrong thread`、`render pass`、`PreparedFrame` → [渲染线程违规](/error/错误码/illegal-state-render-thread)
  - `Failed to find or load pipeline`、`OIT pipelines`、`Quartz GL` → [渲染管线缺失](/error/错误码/render-pipeline-missing)
  - `Cannot get config value before config is loaded` → [配置未加载就读取](/error/错误码/illegal-state-config-not-loaded)
  - `Multiple servers running at once` → [重复启动服务器](/error/错误码/illegal-state-multiple-servers)
  - `Registry object not present`、`is not registered yet` → [注册表对象缺失](/error/错误码/npe-registry-object-missing)

## 为什么会出现非法状态

1. 对象还没准备好就被使用（配置、资源、注册表、渲染管线）。
2. 重复初始化/重复启动。
3. 线程不对：在非渲染线程调用渲染，或在服务器线程调用客户端逻辑。
4. 模组之间对同一状态的假设不一致。
5. 安装/版本问题导致某个组件缺失。

## 日志定位

1. 看冒号后的具体消息，先按关键字归到上面的专题。
2. 如果只有 `null`，看崩溃报告 `Description` 和第一个 `Caused by`。
3. 看堆栈里第一个非原版包名，确定触发模组。
4. 如果消息是 `Failed to load registries due to above errors`，真正原因在**上面**：往上找第一条 `Failed to register` / `Error loading`，按那里的模组名处理。

## 排查步骤

1. 先判断是否属于上面的具体专题；属于就直接按专题处理。
2. 如果只有空消息，记录阶段和触发模组。
3. 更新触发模组；最近更新过就回退。
4. 检查是否重复启动、重复安装、混装分支。
5. 仍无法定位时用折半法。

## 解决方法

### 情况 A：有明确关键字

按对应专题文章的步骤处理。

### 情况 B：只有空消息

更新触发模组，检查配置与安装完整性；保留完整日志再求助。

### 情况 C：注册表加载失败

不要只看 `Failed to load registries`，要往上找第一条 `Failed to register` / `Error loading`。

## 还解决不了怎么办


请提供：完整崩溃报告、`Description`、第一个 `Caused by`、mods 列表、复现步骤。只发 `IllegalStateException: null` 无法判断。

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

- [渲染线程违规（RenderSystem called from wrong thread / render pass）](/error/错误码/illegal-state-render-thread)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
- [缺少 oshi 系统信息库（No SystemInfoProvider found）](/error/错误码/oshi-system-info-missing)
- [配置未加载就读取（Cannot get config value before config is loaded）](/error/错误码/illegal-state-config-not-loaded)
