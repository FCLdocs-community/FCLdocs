---
title: "资源 / 数据内容不匹配（配方、物品、模型）（物品 ID）"
fingerprint:
  - "[render thread/warn]: invalid icon item stack: unknown item id: bakeries:oven"
  - "caused by: java.lang.runtimeexception: unknown item id: yuushya:get_showblock_item"
  - "[render thread/warn]: invalid icon item stack: unknown item id: modulargolems:teleport"
  - "[render thread/warn]: invalid icon item stack: unknown item id: minecraft:parrot_bear_spawn_egg"
aliases:
  - "[render thread/warn]: invalid icon item stack: unknown item id: minecraft:parrot_bear_spawn_egg"
  - "[render thread/warn]: invalid icon item stack: unknown item id: apotheosis:potion_charm"
  - "[render thread/warn]: invalid icon item stack: unknown item id: modulargolems:teleport"
  - "[render thread/warn]: invalid icon item stack: unknown item id: bakeries:oven"
  - "[render thread/warn]: invalid icon item stack: unknown item id: appliedcooking:kitchen_station"
  - "caused by: java.lang.runtimeexception: unknown item id: yuushya:get_showblock_item"
category: "json"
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

# 资源 / 数据内容不匹配（配方、物品、模型）（物品 ID）

## 问题表现

加载内容时提示物品/模型/配方不存在或解析失败。

```text
[render thread/warn]: invalid icon item stack: unknown item id: minecraft:parrot_bear_spawn_egg
```


## 可能原因

- 数据包/资源包引用了不存在的 ID 或字段。
- 模组与游戏版本不匹配。

## 排查方法

- 看报错里的命名空间与 ID。

## 解决方法

1. 按报错里的 ID 找到对应模组/资源包，更新到匹配版本并修正引用；找不到就移出它。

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

- [资源包 / 配置 JSON 解析错误](/error/错误码/jsonsyntaxexception)
- [资源 / 数据内容不匹配（配方、物品、模型）（配方解析）](/error/错误码/data-parse-recipe)
- [资源 / 数据内容不匹配（配方、物品、模型）（通用）](/error/错误码/data-parse-general)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
