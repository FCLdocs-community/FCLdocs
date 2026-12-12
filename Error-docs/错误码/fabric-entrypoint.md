---
title: "模组初始化失败（Fabric entrypoint 报错）"
fingerprint:
  - "java.lang.runtimeexception: could not execute entrypoint stage 'client' due to errors, provided by 'aurora' at 'dev.aurora.aurora'!"
  - "java.lang.runtimeexception: could not execute entrypoint stage 'main' due to errors, provided by 'pehkui' at 'virtuoel.pehkui.pehkui'!"
  - "java.lang.runtimeexception: could not execute entrypoint stage 'main' due to errors, provided by 'create' at 'com.simibubi.create.create'!"
  - "java.lang.runtimeexception: could not execute entrypoint stage 'client' due to errors, provided by 'smartblockplacement' at 'com.enderium.smartblockplacement.client.smartblockplacementclientfabric'!"
aliases:
  - "java.lang.runtimeexception: could not execute entrypoint stage 'client' due to errors, provided by 'jade' at 'snownee.jade.util.clientproxy'!"
  - "java.lang.runtimeexception: could not execute entrypoint stage 'main' due to errors, provided by 'veinminer' at 'de.mir{minecraft_username}ulixx.veinminer.veinm"
  - "java.lang.runtimeexception: could not execute entrypoint stage 'main' due to errors, provided by 'architectury' at 'dev.architectury.utils.fabric.gameinstanceim"
  - "java.lang.runtimeexception: could not execute entrypoint stage 'client' due to errors, provided by 'imblocker' at 'com.ddwhm.jesen.imblocker.imblocker'!"
  - "java.lang.runtimeexception: could not execute entrypoint stage 'main' due to errors, provided by 'jade' at 'snownee.jade.util.commonproxy'!"
  - "java.lang.runtimeexception: could not execute entrypoint stage 'main' due to errors, provided by 'create_questing' at 'elocindev.create_questing.fabric.createqu"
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

# 模组初始化失败（Fabric entrypoint 报错）

## 问题表现

Fabric 在初始化某个模组入口时抛出异常，导致启动失败。

```text
java.lang.runtimeexception: could not execute entrypoint stage 'client' due to errors, provided by 'smartblockplacement' at 'com.enderium.smartblockplacement.client.smartblockplacementclientfabric'!
```
可能涉及：jade、veinminer、architectury、imblocker、create_questing、litematica-printer（以日志为准）。

## 可能原因

- 该模组初始化时依赖的类/配置/前置缺失。
- 模组版本与游戏或前置不匹配。

## 排查方法

- 看 `entrypoint stage` 后 `provided by` 指向的模组名。
- 展开该异常下方的 `Caused by` 看真正的根因。

## 解决方法

1. 把提示的模组更新到匹配版本；缺前置就补前置。
2. 若仍失败，先移除该模组确认能启动，再联系模组作者。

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

## 相关问题

- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [类初始化失败（NoClassDefFoundError）（系统信息库(oshi)）](/error/错误码/no-class-def-oshi)
- [类初始化失败（NoClassDefFoundError）（SDL / LWJGL）](/error/错误码/no-class-def-sdl-lwjgl)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
