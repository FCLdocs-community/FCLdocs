---
title: "Mixin 目标/定义不匹配（The specified mixin / InvalidMixinException）"
fingerprint:
  - "caused by: java.lang.classnotfoundexception: the specified mixin 'fi.dy.masa.litematica.mixin.block.imixinabstractblock' was not found"
  - "caused by: java.lang.classnotfoundexception: the specified mixin 'me.jellysquid.mods.sodium.mixin.core.windowmixin' was not found"
  - "caused by: org.spongepowered.asm.mixin.transformer.throwables.invalidmixinexception: @shadow field tooltipstack was not located in the target class"
  - "caused by: org.spongepowered.asm.mixin.transformer.throwables.invalidmixinexception: @mixin target type mismatch"
aliases:
  - "caused by: java.lang.classnotfoundexception: the specified mixin 'fi.dy.masa.malilib.mixin.mixiningamehud' was not found"
  - "org.spongepowered.asm.mixin.transformer.throwables.invalidmixinexception: @shadow method checktexture(z)v"
  - "caused by: org.spongepowered.asm.mixin.transformer.throwables.invalidmixinexception: private @overwrite method"
  - "caused by: org.spongepowered.asm.mixin.transformer.throwables.invalidmixinexception: the mixin 'com.vnap.mixin.client.villagerrendersta"
  - "Caused by: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: @Shadow field tooltipStack was not located in the target class"
  - "Caused by: ... InvalidMixinException: @Mixin target type mismatch"
  - "Caused by: ... InvalidMixinException: private @Overwrite method ..."
  - "Caused by: ... InvalidMixinException: @Shadow method checkTexture(Z)V ..."
  - "caused by: org.spongepowered.asm.mixin.transformer.throwables.invalidmixinexception: @mixin target type mismatch"
category: "mixin"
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

# Mixin 目标/定义不匹配（The specified mixin / InvalidMixinException）

## 问题表现

启动时出现两类 Mixin 错误：

**A. 声明的混合类不存在：**

```text
Caused by: java.lang.ClassNotFoundException: The specified mixin 'fi.dy.masa.litematica.mixin.block.IMixinAbstractBlock' was not found
Caused by: java.lang.ClassNotFoundException: The specified mixin 'me.jellysquid.mods.sodium.mixin.core.WindowMixin' was not found
```

**B. 混合类与目标类对不上：**

```text
Caused by: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: @Shadow field tooltipStack was not located in the target class
Caused by: ... InvalidMixinException: @Mixin target type mismatch
Caused by: ... InvalidMixinException: private @Overwrite method ...
Caused by: ... InvalidMixinException: @Shadow method checkTexture(Z)V ...
```

## 这类日志属于什么

- 都属于 Mixin 配置与目标类不一致：mixin 配置文件声明了要改什么，但实际目标类/字段/方法不存在或类型变了。
- 最常见原因：模组与游戏/目标模组版本不匹配，或同一模组存在多个版本。
- `Error loading class` 的 mixin 警告很多是可选目标不存在，不一定崩溃；只有后面紧跟 `InvalidMixinException` / `Mixin apply failed` 才是致命。

## 如何读具体错误

### 1. `The specified mixin ... was not found`

mixin 配置里写了一个类，但 jar 里没有。通常是：

- 模组 jar 下载不完整/被重打包。
- 同一个模组有旧版本残留，加载器读到了旧配置。
- 模组版本与游戏版本不匹配。

### 2. `@Shadow field ... was not located in the target class`

mixin 想访问目标类的字段，但字段被改名/删除。通常是目标模组更新了，附属还没跟上。

### 3. `@Mixin target type mismatch`

mixin 声明要改的类/接口类型与目标不一致。常见于目标模组换了类结构或换了分支。

### 4. `@Overwrite` / `@Shadow method`

`@Overwrite` 不允许覆盖 private/final 方法；`@Shadow method` 找不到对应签名。都是目标版本变了。

### 5. `Interface mixin method must be prefixed`

模组自身构建错误，普通玩家无法通过配置解决，只能更新/移除。

## 日志定位

1. 记下单引号里的完整 mixin 类名，或 `@Shadow` 后面的字段/方法签名。
2. 看 `target class` 是哪个类，判断属于哪个目标模组。
3. 看异常下方第一个 `at TRANSFORMER/...` 的模组，这是 mixin 的拥有者。
4. 判断是“mixin 拥有者”还是“目标模组”版本不对。

## 排查步骤

1. 打开 mods 文件夹，删除同一模组的旧版本，只保留一个。
2. 更新 mixin 拥有者模组。
3. 如果错误是 `@Shadow`/`@Mixin target`，同时检查目标模组版本，按发布页配对。
4. 重新下载报错模组，排除 jar 损坏。
5. 如果只是 `Error loading class` 警告且游戏能进，更新模组即可，不必重装游戏。

## 解决方法

### 情况 A：指定 mixin 不存在

重新下载/更新模组；删除旧版本；仍失败则向作者反馈缺失的 mixin 类。

### 情况 B：@Shadow 字段/方法不存在

更新 mixin 拥有者；没有更新就回退目标模组，或移除该模组。

### 情况 C：@Mixin target type mismatch

确认双方版本/分支一致；不要混装两个 Sodium/Iris 分支。

### 情况 D：@Overwrite 私有方法

模组构建问题，更新/移除，玩家侧无法修复。

## 还解决不了怎么办


请提供：完整日志、mixin 类名/`@Shadow` 签名、目标类名、mixin 拥有者模组版本、目标模组版本、游戏与加载器版本。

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

- [Mixin 注入失败（Critical injection failure）](/error/错误码/mixin-apply-failed)
- [Mixin Accessor 错误](/error/错误码/mixin-accessor)
- [找不到类（ClassNotFoundException）（通用）](/error/错误码/classnotfoundexception)
