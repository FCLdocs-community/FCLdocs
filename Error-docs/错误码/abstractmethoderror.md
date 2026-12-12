---
title: AbstractMethodError：Receiver class rbasamoyai.createbigcanno
fingerprint: "java.lang.AbstractMethodError: Receiver class rbasamoyai.createbigcannons.compat.sable.ShellSubLevelImpactCallback does not define or inherit an implementation of the resolved method 'abstract dev.ryanhcode.sable.api.physics.callback.BlockSubLevelCollisionCallback$CollisionResult sable$onCollision(net.minecraft.core.BlockPos, net.minecraft.core.BlockPos, org.joml.Vector#d, double)' of interface dev.ryanhcode.sable.api.physics.callback.BlockSubLevelCollisionCallback."
aliases:
  - "java.lang.AbstractMethodError: Receiver class io.wispforest.accessories.client.MPOATVConstructingVertexConsumer does not"
  - "Caused by: java.lang.AbstractMethodError: Receiver class io.github.memorytoame.immersiveeating.fabric.plugin.Plugins doe"
  - "java.lang.AbstractMethodError: Receiver class meteordevelopment.meteorclient.utils.render.MeshVertexConsumerProvider$Mes"
category: mods
severity: crash
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.21.1"
java_version: "17"
related_mods: []
count: 105
confidence: low
status: draft
---

# AbstractMethodError：Receiver class rbasamoyai.createbigcanno

## 现象

日志/崩溃报告出现该异常，对应阶段失败或崩溃（见下方典型日志）。

## 日志关键词

- `AbstractMethodError`

## 错误指纹

```text
java.lang.AbstractMethodError: Receiver class rbasamoyai.createbigcannons.compat.sable.ShellSubLevelImpactCallback does not define or inherit an implementation of the resolved method 'abstract dev.ryanhcode.sable.api.physics.callback.BlockSubLevelCollisionCallback$CollisionResult sable$onCollision(net.minecraft.core.BlockPos, net.minecraft.core.BlockPos, org.joml.Vector#d, double)' of interface dev.ryanhcode.sable.api.physics.callback.BlockSubLevelCollisionCallback.
```

## 典型日志

```log
java.lang.AbstractMethodError: Receiver class meteordevelopment.meteorclient.utils.render.MeshVertexConsumerProvider$MeshVertexConsumer does not define or inherit an implementation of the resolved method 'abstract void sodium$push(org.lwjgl.system.MemoryStack, long, int, net.minecraft.client.render.VertexFormat)' of interface net.caffeinemc.mods.sodium.api.vertex.buffer.VertexBufferWriter.
```

## 根因

调用了未实现的抽象方法，模组/库版本不匹配。

## 解决步骤

1. 更新相关模组与前置到匹配版本。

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

