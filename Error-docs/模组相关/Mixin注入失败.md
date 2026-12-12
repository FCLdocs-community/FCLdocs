---
sidebar_position: 3
title: Mixin 注入失败
---

# Mixin 注入失败

## 症状

启动加载模组时崩溃，日志里出现（尤其是 Forge/NeoForge 大型整合包）：

```text
Mixin apply failed xxx.mixins.json:SomeMixin -> com.example.SomeClass:
org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException
```

或：

```text
Critical injection failure: @Inject annotation on ... could not find any targets matching 'xxx'
```

也可能出现 `MixinTransformerError`、`InvalidAccessorException`、`MixinApplyError`。

## 原因

Mixin 是模组用来「改写」游戏/其他模组代码的机制。注入失败通常因为：

- 目标类/方法在**当前游戏或其他模组版本里不存在**了（版本不匹配）。
- 两个模组同时改同一处，注入点冲突。
- 模组要求的游戏版本、Forge 版本与当前不一致。

## 解决办法

1. 看日志里 `Mixin apply failed` 后的 `xxx.mixins.json` 和 `-> 目标类`，据此锁定是哪个模组。
2. 把该模组更新到与游戏版本、Forge/NeoForge 版本匹配的版本。
3. 若某模组提示 `could not find any targets matching 'xxx'`，多为该模组不支持当前版本的游戏或依赖，换版本或移除。
4. 同时装了两个改同一内容的模组时，移除其一。

:::tip
`InvalidAccessorException`（`InvalidAccessor`/`InvalidInjection`）本质也是 Mixin 注入问题，处理思路相同：**先定位冲突模组，再对齐版本**。
:::
