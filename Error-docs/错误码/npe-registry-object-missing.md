---
title: "注册表对象缺失（Registry object not present / not registered yet）"
fingerprint:
  - "java.lang.nullpointerexception: registry object not present: xiaoxiang_cultivation:spell_book_void_transfer"
  - "java.lang.nullpointerexception: registry object not present: mob_effects_vfx:lowering_particles"
  - "java.lang.illegalstateexception: resourcekey[minecraft:item / unbound:fluid_capsule] is not registered yet"
  - "java.lang.illegalstateexception: missing registry: resourcekey[minecraft:root / minecraft:trade_set]"
aliases:
  - "java.lang.nullpointerexception: registry object not present: satisfying_buttons:button_hover"
  - "java.lang.nullpointerexception: registry object not present: yyzsbackpack:iron_backpack"
  - "java.lang.illegalstateexception: resourcekey[minecraft:item / unbound:fluid_capsule] is not registered yet"
  - "java.lang.IllegalStateException: Missing registry: ResourceKey[minecraft:root / minecraft:trade_set]"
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
related_mods: []
confidence: "high"
status: "reviewed"
---

# 注册表对象缺失（Registry object not present / not registered yet）

## 问题表现

日志里出现下面两类消息之一：

```text
java.lang.NullPointerException: Registry object not present: xiaoxiang_cultivation:spell_book_void_transfer
java.lang.IllegalStateException: ResourceKey[minecraft:item / unbound:fluid_capsule] is not registered yet
java.lang.IllegalStateException: Missing registry: ResourceKey[minecraft:root / minecraft:trade_set]
```

冒号后面的 `命名空间:对象名` 就是缺失的注册对象。它可能是一个物品、方块、粒子、交易表或维度。

## 这类日志属于什么

- 属于模组/数据包注册失败，不是空指针本身有 bug。
- 真正的原因通常在这条错误之前：某个模组注册对象时抛错，后面的模组再去取这个对象，就得到空值或“未注册”。
- 如果对象来自数据包（例如交易表、维度），要同时检查世界存档里的 `datapacks`。

## 可能原因

1. 提供该对象的模组没有安装、版本不匹配，或加载失败。
2. 模组注册顺序冲突：另一个模组在注册完成前就读取了对象。
3. 数据包版本与游戏/模组不匹配，引用了不存在的对象。
4. 在已有世界里删除或替换了提供对象的模组，旧存档还在引用它。
5. 客户端和服务端注册表不一致。

## 日志定位

1. 先搜索 `registry object not present` 或 `is not registered yet`，记下完整的 `命名空间:对象名`。
2. 往上翻，找第一条 `Failed to register`、`Exception during registration`、`Error loading` 或 `Caused by`。
3. 用命名空间作为线索，结合异常栈、模组列表和数据包确认注册项来源。
4. 如果是 `minecraft:` 命名空间的对象，检查游戏版本与数据包版本是否匹配。

## 排查步骤

1. 不要先删存档。先备份世界。
2. 确认提供该对象的模组或数据包已加载，并支持当前游戏版本。
3. 如果最近添加了数据包，先移除最近添加的数据包再试。
4. 如果最近删除了模组，考虑把模组装回去，或新建世界测试是否仍报错。
5. 如果同一对象在客户端正常、服务端报错，对比两端模组和数据包列表。

## 解决方法

### 情况 A：模组缺失或版本不符

安装/更新提供该对象的模组。更新后仍报错，说明该版本没有这个对象，换回能提供它的版本。

### 情况 B：数据包引用错误

删除最近加入的数据包，或把它更新到与当前游戏版本匹配的版本。数据包里的交易表、维度、物品标签最容易出现这种问题。

### 情况 C：旧存档引用已删除的模组

先备份世界，再把提供对象的模组装回去。若确定不再需要该模组，通常需要新建世界；直接删模组进旧世界可能持续报错。

### 情况 D：注册顺序冲突

根据异常栈确认提供该注册项的模组和调用方，核对两者的兼容版本。

## 还解决不了怎么办


请提供：完整日志、`mods` 列表、最近增删的模组或数据包，以及是新建世界还是旧存档。特别要保留错误上方第一条注册失败日志。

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

- [空指针崩溃（NullPointerException）（通用）](/error/错误码/null-pointer-exception)
- [非法状态（IllegalStateException）](/error/错误码/illegalstateexception)
- [资源解析失败（模型 / 物品属性 / 贴图）](/error/错误码/modelblockdefinition-missingvariantexception)
