---
title: "Mixin 注入失败（Critical injection failure）"
fingerprint:
  - "Mixin apply failed ...: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Critical injection failure ..."
  - "org.spongepowered.asm.mixin.transformer.throwables.mixintransformererror: an unexpected critical error was encountered"
  - "org.spongepowered.asm.mixin.injection.throwables.injectionerror: critical injection failure"
  - "org.spongepowered.asm.mixin.injection.throwables.invalidinjectionexception: invalid descriptor"
  - "Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method ..."
aliases:
  - "InvalidInjectionException"
  - "MixinTransformerError"
  - "InvalidAccessorException"
  - "Critical injection failure"
  - "caused by: org.spongepowered.asm.mixin.injection.throwables.injectionerror: critical injection failure: callback method"
  - "caused by: org.spongepowered.asm.mixin.injection.throwables.invalidinjectionexception: invalid descriptor"
  - "Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor on ..."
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
count: 1921
confidence: "high"
status: "reviewed"
---

# Mixin 注入失败（Critical injection failure）

## 问题表现

启动或进入世界时崩溃，日志里出现：

```text
org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered
Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method ...
Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor on ...
```

## 这类日志属于什么

- 属于 Mixin 注入失败：模组想在目标类里插入/重定向代码，但没有找到匹配的注入点。
- 最常见原因是模组与目标模组/游戏版本不匹配。
- `MixinTransformerError: An unexpected critical error` 是外层结果，真正的注入失败在下面的 `Caused by`。
- 如果错误是 `The specified mixin ... was not found`，请看 [Mixin 目标类不存在](/error/错误码/mixin-class-target-missing)。
- 如果错误是 `JAVA_11 compatibility level could not be set`，请看 [Mixin 兼容级别不支持](/error/错误码/mixin-compatibility-level)。
- 如果错误发生在 `RegisterShadersEvent` 且报 `not cancellable`，请看[模组着色器注册失败](/error/错误码/mod-shader-registration-failed)。

## 可能原因

1. 模组版本与游戏/目标模组版本不匹配。
2. 两个模组修改同一个目标方法，注入点被另一个模组改掉。
3. 模组使用了错误的注入描述符（`Invalid descriptor`）。
4. 混装了多个版本/分支的核心模组。
5. 模组 jar 构建不完整。

## 日志定位

1. 搜索 `Critical injection failure`，看它后面的 `Callback method`、`Redirector` 或 `target`。
2. 看 `Caused by` 里第一个模组包名/mixin 配置名。
3. 看 `Invalid descriptor` 后面的方法签名，判断是不是版本不匹配。
4. 记录崩溃阶段：启动、进入世界、打开界面。

## 排查步骤

1. 更新报错涉及的模组到与当前游戏/目标模组匹配的版本。
2. 如果最近更新过目标模组（如 Sodium、Iris），回退或同步更新依赖它的模组。
3. 删除重复版本/分支，只保留一套。
4. 如果两个模组都修改同一目标，二选一。
5. 仍复现时用折半法定位。

## 解决方法

### 情况 A：版本不匹配

按模组发布页要求配对版本，不要只更新其中一个。

### 情况 B：注入点冲突

检查 createcraftedbeginning 和 Sable Aeronautics Scaling 是否有兼容版本。必要时在备份实例中暂时停用其中一方测试，保留 Create 本体。

### 情况 C：描述符错误

更新模组；若作者已修复，旧版本无法自行解决。

## 实战补充（OptiFine 冲突）

如果装了 OptiFine，且堆栈里出现 OptiFine 类或渲染类 Mixin 失败：

1. Fabric：卸载 OptiFine，改用 Sodium + Iris + Lithium。
2. Forge：确认 OptiFine 后缀支持当前 Forge 小版本，否则换 Embeddium/Oculus。
3. 堆栈里出现 OptiFine 类名时，先移除它验证。

## 实战补充（接口 Mixin 的 @WrapOperation 冲突）

日志是：

```text
Mixin apply for mod createcraftedbeginning failed
createcraftedbeginning.mixins.json:compat.sable.BlockGetterMixin ...
InvalidInterfaceMixinException: ... @WrapOperation::ccb$clip ... is not supported in interface mixin
...
cannot inject into net/minecraft/world/level/BlockGetter::clip ...
merged by net.sable.aeronautics.scaling.mixin.FallbackClipMixin with priority 2200
```

说明 `createcraftedbeginning` 的兼容 Mixin 和 Sable Aeronautics Scaling 的 `FallbackClipMixin` 同时修改了 `BlockGetter.clip`，后者优先级更高，前者注入失败。

处理：

1. 优先二选一移除冲突模组：先移除 `createcraftedbeginning`（它只是兼容补丁），或移除 Sable Aeronautics Scaling。
2. 若需要同时使用两者，查看发布说明或 GitHub Issues，确认是否存在兼容版本。
3. 日志显示两个 Mixin 都修改了 BlockGetter.clip。若仍然冲突，请向相关模组的 GitHub Issues 提供完整异常栈。

## 实战补充（目标方法找不到：ticex + SlashBlade）

日志是：

```text
Mixin apply failed ticex.slashblade.mixins.json:SummonedSwordMixin
  -> mods.flammpfeil.slashblade.entity.EntityAbstractSummonedSword
Critical injection failure: @Inject annotation on onHitEntity
  could not find any targets matching 'onHitEntity'
```

说明 `ticex` 的兼容 Mixin 按旧版 SlashBlade 的方法名去找 `onHitEntity`，当前 `SlashBladeResharped 1.8.60` 里没有这个方法。

处理：

1. 更新 `ticex` 到支持当前 SlashBlade 的版本。
2. 如果没有兼容更新，可暂时移出 ticex（兼容补丁）测试；保留 SlashBlade 本体，并核对其他模组是否依赖该补丁。
3. 或者把 SlashBlade 换成 `ticex` 支持的版本。

## 还解决不了怎么办


请提供：完整日志里的 `Critical injection failure` 段、mixin 配置名、目标类/方法、mods 列表、游戏与加载器版本。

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

- [Mixin 目标类/方法不存在（The specified mixin ... was not found）](/error/错误码/mixin-class-target-missing)
- [Mixin Accessor 错误](/error/错误码/mixin-accessor)
- [Voxy 进入世界时强制崩溃（Voxy LoadException）](/error/错误码/loadexception)
