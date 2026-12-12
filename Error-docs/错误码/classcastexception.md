---
title: "类型转换失败（ClassCastException）"
fingerprint:
  - "Caused by: java.lang.ClassCastException: class jdk.internal.loader.ClassLoaders$AppClassLoader cannot be cast to class java.net.URLClassLoader (jdk.internal.loader.ClassLoaders$AppClassLoader and java.net.URLClassLoader are in module java.base of loader 'bootstrap')"
  - "java.lang.classcastexception"
  - "java.lang.classcastexception: null"
  - "java.lang.classcastexception: com.google.android.material.textview.materialtextview cannot be cast to com.tungsten.fcllibrary.component.view.fcltextview"
  - "java.lang.classcastexception: class net.caffeinemc.mods.sodium.client.world.levelslice cannot be cast to class net.fabricmc.fabric.api.blockgetter.v2.fabricblockgetter (net.caffeinemc.mods.sodium.client.world.levelslice is in module sodium@"
aliases:
  - "Caused by: java.lang.ClassCastException: class java.util.ArrayList cannot be cast to class org.objectweb.asm.tree.Annota"
  - "java.lang.ClassCastException: null"
  - "Exception in thread \"main\" java.lang.ClassCastException: class jdk.internal.loader.ClassLoaders$AppClassLoader cannot be"
  - "caused by: java.lang.classcastexception: class jdk.internal.loader.classloaders$appclassloader cannot be cast to class java.net.urlclassloader (jdk.internal.loa"
  - "java.lang.classcastexception: class net.minecraft.client.player.localplayer cannot be cast to class net.minecraft.server.level.serverplayer (net.minecraft.clien"
  - "caused by: java.lang.classcastexception: class java.util.arraylist cannot be cast to class org.objectweb.asm.tree.annotationnode (java.util.arraylist is in modu"
  - "java.lang.internalerror: cannot create instance of org.bouncycastle.jcajce.provider.digest.gost3411$mappings : java.lang.classcastexception: org.bouncycastle.jc"
  - "java.lang.classcastexception: class net.minecraft.world.entity.projectile.arrow cannot be cast to class net.minecraft.world.entity.livingentity (net.minecraft.w"
  - "java.lang.classcastexception: class net.minecraft.client.multiplayer.clientchunkcache cannot be cast to class net.minecraft.server.level.serverchunkcache (net.m"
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
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 587
confidence: "high"
status: "reviewed"
---

# 类型转换失败（ClassCastException）

## 问题表现

把一种类型当成另一种使用，崩溃。

```text
java.lang.classcastexception: class net.caffeinemc.mods.sodium.client.world.levelslice cannot be cast to class net.fabricmc.fabric.api.blockgetter.v2.fabricblockgetter (net.caffeinemc.mods.sodium.client.world.levelslice is in module sodium@0.9.2+mc26.1.2 of loader 'transformer' @49096b06; net.fabricmc.fabric.api.blockgetter.v2.fabricblockgetter is in module fabric_block_getter_api_v2@2.0.6+ec56b6014c of loader 'transformer' @49096b06)
```


## 可能原因

- 两个模组对同一对象类型约定不一致。

## 排查方法

- 看异常里的两个类名。

## 解决方法

1. 更新/对齐相关模组版本，或移除冲突方。

## 实战补充（Slashblade Core 与 SlashBlade 版本不匹配）

日志是：

```text
java.lang.ClassCastException: class mods.flammpfeil.slashblade.compat.playerAnim.VmdAnimation
  cannot be cast to class java.util.function.Supplier
	at net.mrqx.sbr_core.compat.playeranim.PlayerAnimCompatBridge.populateFromPlayerAnimOverrider(...)
```

`sbr_core 1.7.0` 按旧版 SlashBlade 的接口去取动画，当前 `SlashBladeResharped 2.2.2` 返回的类型已经变了。

处理：

1. 更新 `sbr_core`，让它与当前 SlashBlade 版本匹配。
2. 没有可用更新时移除 `sbr_core`，不要删 SlashBlade 本体。
3. 或者把 SlashBlade 换成 `sbr_core` 支持的版本。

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

- [JVM / 本地库崩溃（hs_err）](/error/错误码/hs-err-access-violation)
- [类初始化失败（ExceptionInInitializerError）](/error/错误码/exceptionininitializererror)
- [主线程卡死（Watchdog）](/error/错误码/watchdog-shutdown)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
