---
title: JsonParseException：Pack declares support for version newer
fingerprint: "com.google.gson.JsonParseException: Pack declares support for version newer than #, but is missing mandatory fields min_format and max_format"
aliases:
  - "com.google.gson.JsonParseException: there is no corresponding data file"
  - "com.google.gson.JsonParseException: for LLibrary bug not putting particle into textures set is not valid resource locati"
  - "com.google.gson.JsonParseException: Invalid rotation #.# found, only -#<path> allowed"
category: json
severity: degraded
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "26.3"
java_version: "17"
related_mods: []
count: 210
confidence: low
status: draft
---

# JsonParseException：Pack declares support for version newer 

## 现象

日志/崩溃报告出现该异常，对应阶段失败或崩溃（见下方典型日志）。

## 日志关键词

- `JsonParseException`

## 错误指纹

```text
com.google.gson.JsonParseException: Pack declares support for version newer than #, but is missing mandatory fields min_format and max_format
```

## 典型日志

```log
com.google.gson.JsonParseException: Invalid rotation -90.0 found, only -45/-22.5/0/22.5/45 allowed
```

## 根因

JSON 解析失败，常为版本不匹配或文件损坏。

## 解决步骤

1. 换与当前游戏版本匹配的资源包/数据包；先移出最近加入的包复测。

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

