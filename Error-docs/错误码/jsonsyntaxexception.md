---
title: "资源包 / 配置 JSON 解析错误"
fingerprint:
  - ": Skipped language file: mythicmetals:lang<path> (com.google.gson.JsonSyntaxException: Expected tooltip.mythril_drill.refuel to be a string, was an array ())"
  - "com.google.gson.jsonsyntaxexception: unknown type 'alternative'"
  - "com.google.gson.jsonparseexception: 雪婆婆 is not valid resource location"
  - "com.google.gson.jsonparseexception: there is no corresponding data file"
  - "[render thread/warn]: ysm-geo compat: failed to parse tlm animation authors_and_credits:animation/float.js: com.google.gson.jsonsyntaxexception: com.google.gson.stream.malformedjsonexception: use jsonreader.setlenient(true) to accept malfor"
aliases:
  - ": : Caused by: com.google.gson.JsonSyntaxException: Expected a com.google.gson.JsonObject but was com.google.gson.JsonPr"
  - ": Skipped language file: minecells:lang<path> (com.google.gson.JsonSyntaxException: Expected chat.minecells.wipe_try to"
  - "com.google.gson.JsonSyntaxException: Expected slashblade:user to be a Float, was \"exists\""
  - "[main/info]: [java.lang.throwable:printstacktrace:682]: caused by: com.google.gson.jsonsyntaxexception: expected a com.google.gson.jsonobject but was com.google"
  - "[render thread/warn] [net.minecraft.client.resources.language.clientlanguage/]: skipped language file: isometric-renders:lang/zh_cn.json (com.google.gson.jsonsy"
  - "com.google.gson.jsonparseexception: for llibrary bug not putting particle into textures set is not valid resource location"
  - "com.google.gson.jsonparseexception: pack declares support for version newer than 64, but is missing mandatory fields min_format and max_format"
  - "[render thread/warn]: skipped language file: mythicmetals:lang/zh_cn.json (com.google.gson.jsonsyntaxexception: expected tooltip.mythril_drill.refuel to be a st"
  - "com.google.gson.jsonparseexception: 雪婆婆 is not valid resource location"
category: "json"
severity: "degraded"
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
count: 378
confidence: "high"
status: "reviewed"
---

# 资源包 / 配置 JSON 解析错误

## 问题表现

加载资源包/数据包或配置时 JSON 格式错误。

```text
[render thread/warn]: ysm-geo compat: failed to parse tlm animation authors_and_credits:animation/float.js: com.google.gson.jsonsyntaxexception: com.google.gson.stream.malformedjsonexception: use jsonreader.setlenient(true) to accept malformed json at line 1 column 6 path $
```


## 可能原因

- JSON 语法错误或版本不匹配。

## 排查方法

- 看报错文件路径与 `at path $...`。

## 解决方法

1. 先移出最近加入的资源包/数据包；按报错行号修正 JSON，修不好就重下匹配版本。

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

- [资源 / 数据内容不匹配（配方、物品、模型）（物品 ID）](/error/错误码/data-parse-item)
- [资源 / 数据内容不匹配（配方、物品、模型）（配方解析）](/error/错误码/data-parse-recipe)
- [资源 / 数据内容不匹配（配方、物品、模型）（通用）](/error/错误码/data-parse-general)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
