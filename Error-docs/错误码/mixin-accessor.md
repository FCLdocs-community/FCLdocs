---
title: "Mixin 访问器 / 元数据错误"
fingerprint:
  - "caused by: org.spongepowered.asm.mixin.throwables.classmetadatanotfoundexception: com.tacz.guns.item.ammoboxitem"
  - "caused by: org.spongepowered.asm.mixin.throwables.classmetadatanotfoundexception: net.minecraft.client.minecraft"
  - "caused by: org.spongepowered.asm.mixin.throwables.classmetadatanotfoundexception: com.lazrproductions.lazrslib.common.config.configproperty"
  - "caused by: org.spongepowered.asm.mixin.gen.throwables.invalidaccessorexception: no candidates were found matching worldgeneratorbylevelwrapper:ljava/util/hashmap; in com/seibel/distanthorizons/coreapi/dependencyinjection/worldgeneratorinjec"
aliases:
  - "caused by: org.spongepowered.asm.mixin.throwables.classmetadatanotfoundexception: com.tacz.guns.item.ammoboxitem"
  - "caused by: org.spongepowered.asm.mixin.gen.throwables.invalidaccessorexception: no candidates were found matching worldgeneratorbylevelwrapper:ljava/util/hashma"
  - "caused by: org.spongepowered.asm.mixin.gen.throwables.invalidaccessorexception: no candidates were found matching deltatracker:lnet/minecraft/client/deltatracke"
  - "caused by: org.spongepowered.asm.mixin.throwables.classmetadatanotfoundexception: net.minecraft.client.minecraft"
  - "[level shutdown/info] [stderr/]: [java.lang.throwable:printstacktrace:673]: caused by: org.spongepowered.asm.mixin.gen.throwables.invalidaccessorexception: no c"
  - "[level shutdown/info]: [java.lang.throwable:printstacktrace:659]: caused by: org.spongepowered.asm.mixin.gen.throwables.invalidaccessorexception: no candidates"
  - "[level shutdown/info]: [java.lang.throwable:printstacktrace:659]: caused by: org.spongepowered.asm.mixin.gen.throwables.invalidaccessorexception: no candidates "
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

# Mixin 访问器 / 元数据错误

## 问题表现

Mixin 在访问器或类元数据阶段报错，导致加载失败。

```text
caused by: org.spongepowered.asm.mixin.gen.throwables.invalidaccessorexception: no candidates were found matching worldgeneratorbylevelwrapper:ljava/util/hashmap; in com/seibel/distanthorizons/coreapi/dependencyinjection/worldgeneratorinjector for seedrenderer.dh.mixins.json:worldgeneratorinjectorac
```


## 可能原因

- 目标字段/类不存在或不可访问。
- 模组与目标版本不匹配。

## 排查方法

- 看报错里的目标类与 mixin 名称。

## 解决方法

1. 更新对应模组到匹配版本；冲突则移除其一。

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

- [Mixin 注入失败导致崩溃](/error/错误码/mixin-apply-failed)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
