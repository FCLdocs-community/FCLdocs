---
title: IllegalAccessError：failed to access class net.minecraft.cli
fingerprint: "java.lang.IllegalAccessError: failed to access class net.minecraft.client.renderer.block.model.ItemModelGenerator$SpanFacing from class net.mehvahdjukaar.modelfix.ModelFix (net.minecraft.client.renderer.block.model.ItemModelGenerator$SpanFacing is in module minecraft@#.#.# of loader 'TRANSFORMER' @"
aliases:
  - "java.lang.IllegalAccessError: tried to access field com.pixelmonmod.pixelmon.enums.EnumBossMode.extraLevels from class p"
  - "Caused by: java.lang.IllegalAccessError: tried to access class net.minecraft.potion.PotionHelper$MixPredicate from class"
  - "java.lang.IllegalAccessError: failed to access class com.mojang.blaze#d.platform.GlStateManager$TextureState from class "
category: mods
severity: crash
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.18.2"
java_version: "17"
related_mods: []
count: 61
confidence: low
status: draft
---

# IllegalAccessError：failed to access class net.minecraft.cli

## 现象

日志/崩溃报告出现该异常，对应阶段失败或崩溃（见下方典型日志）。

## 日志关键词

- `IllegalAccessError`

## 错误指纹

```text
java.lang.IllegalAccessError: failed to access class net.minecraft.client.renderer.block.model.ItemModelGenerator$SpanFacing from class net.mehvahdjukaar.modelfix.ModelFix (net.minecraft.client.renderer.block.model.ItemModelGenerator$SpanFacing is in module minecraft@#.#.# of loader 'TRANSFORMER' @
```

## 典型日志

```log
java.lang.IllegalAccessError: tried to access field com.pixelmonmod.pixelmon.enums.EnumBossMode.extraLevels from class pixelradar.forge.EventHandler
```

## 根因

模组依赖缺失、版本冲突或模组加载失败。

## 解决步骤

1. 看异常里点名的模组/类，锁定嫌疑模组。
2. 更新到与游戏/加载器匹配的版本；缺前置补前置。
3. 按异常里的类名/包名锁定模组，更新或补前置；仍找不到就二分禁用模组定位。

## 易混淆

同一异常类可能由不同模组/场景触发，请以类名/包名和 `Caused by` 为准。

## 相关错误

- 同分类其它错误页与[错误速查表](/error/错误速查)。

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

