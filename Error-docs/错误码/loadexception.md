---
title: "Voxy 进入世界时强制崩溃（Voxy LoadException）"
fingerprint:
  - "me.cortex.voxy.client.LoadException: Force crashing due to exception during on game join"
  - "Caused by: java.lang.RuntimeException: Mixin transformation of net.caffeinemc.mods.sodium.client.render.chunk.DefaultChunkRenderer failed"
aliases:
  - "caused by: java.lang.runtimeexception: mixin transformation of net.caffeinemc.mods.sodium.client.render.chunk.defaultchunkrenderer failed"
  - "Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method voxy$injectRender..."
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
mc_version: "26.3"
java_version: "unknown"
related_mods: []
count: 85
confidence: "high"
status: "reviewed"
---

# Voxy 进入世界时强制崩溃（Voxy LoadException）

## 问题表现

进入世界/服务器时崩溃，日志里出现：

```text
me.cortex.voxy.client.LoadException: Force crashing due to exception during on game join
```

往下看通常还有：

```text
Caused by: java.lang.RuntimeException: Mixin transformation of net.caffeinemc.mods.sodium.client.render.chunk.DefaultChunkRenderer failed
Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method voxy$injectRender...
```

## 这类日志属于什么

- 属于 Voxy 与 Sodium（或其它区块渲染模组）版本不匹配。
- Voxy 通过 mixin 修改 Sodium 的区块渲染类；Sodium 版本变化后，注入点不存在，Voxy 就把异常转成强制崩溃。
- 不是显卡显存不足，也不是世界存档损坏。

## 可能原因

1. Voxy 版本与 Sodium 版本不配套。
2. 同时安装了多个 Sodium 分支/附属。
3. 游戏或加载器升级后，Voxy 还是旧版本。
4. 其他模组也修改了同一个 Sodium 渲染类。

## 日志定位

1. 搜索 `Voxy LoadException`，看下面的 `Caused by`。
2. 如果出现 `Mixin transformation of ... DefaultChunkRenderer failed`，基本可确定是 Voxy 与 Sodium 的注入冲突。
3. 记录 Voxy、Sodium、Iris 的版本。
4. 看日志前面 Voxy 是否已成功创建 render system。

## 排查步骤

1. 先删除 Voxy，确认能正常进入世界。
2. 查 Voxy 发布页要求的 Sodium 版本，按对应版本配对。
3. 只保留一套 Sodium 及其附属。
4. 更新 Voxy 到支持当前游戏/Sodium 的版本。
5. 如果仍冲突，暂时不用 Voxy。

## 解决方法

### 情况 A：版本不配套

按 Voxy 要求安装对应 Sodium 版本；不要只看“都是最新”。

### 情况 B：Sodium 分支混装

删除重复的 Sodium 分支和附属，只保留一套。

### 情况 C：暂时不用 Voxy

移除 Voxy 即可恢复；等作者更新后再装。

## 还解决不了怎么办


请提供：Voxy、Sodium、Iris、游戏版本，完整崩溃报告。重点是 `Caused by` 里的 mixin 注入信息。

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
- [渲染线程违规（RenderSystem called from wrong thread / render pass）](/error/错误码/illegal-state-render-thread)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
