---
title: FileNotFoundException：minecraft：textures＜path＞
fingerprint: "java.io.FileNotFoundException: minecraft:textures<path>"
aliases:
  - ": Unable to load model: 'minecraft:guduo' referenced from: chineseweapons:custom<path>: java.io.FileNotFoundException: m"
  - ": : java.io.FileNotFoundException: <path> Invade # Days\\cloth_local\\Vanilla Cape.dae (ϵͳ�Ҳ���ָ����·����)"
  - ": Unable to load model: 'flammpfeil.slashblade:lc#<path> referenced from: flammpfeil_slashblade:slashblade#inventory: ja"
category: json
severity: degraded
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 533
confidence: low
status: draft
---

# FileNotFoundException：minecraft:textures＜path＞

## 现象

日志/崩溃报告出现该异常，对应阶段失败或崩溃（见下方典型日志）。

## 日志关键词

- `FileNotFoundException`

## 错误指纹

```text
java.io.FileNotFoundException: minecraft:textures＜path＞
```

## 典型日志

```log
[23:29:26] [Worker-Main-3/WARN]: Unable to load model: 'kaleidoscope_cookery:raw_dough_in_millstone#inventory' referenced from: kaleidoscope_cookery:raw_dough_in_millstone#inventory: java.io.FileNotFoundException: kaleidoscope_cookery:models/item/raw_dough_in_millstone.json
```

## 根因

需要的文件/资源不存在（贴图、模型、配置、jar）。

## 解决步骤

1. 按路径看缺的是什么，补回资源或重新下载对应包。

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

