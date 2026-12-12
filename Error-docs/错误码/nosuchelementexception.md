---
title: "Optional 取值为空（NoSuchElementException: No value present）"
fingerprint:
  - "Caused by: java.util.NoSuchElementException: No value present"
  - "java.util.nosuchelementexception: no value present"
aliases:
  - "java.util.NoSuchElementException: No value present"
  - "java.util.NoSuchElementException: null"
  - "java.util.NoSuchElementException"
  - "java.util.nosuchelementexception: can't find part cyndaquil_hisui_bias"
  - "java.util.nosuchelementexception: can't find part head_parts"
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
mc_version: "1.21.1"
java_version: "21"
related_mods: []
count: 201
confidence: "high"
status: "reviewed"
---

# Optional 取值为空（NoSuchElementException: No value present）

## 问题表现

崩溃报告里出现：

```text
java.util.NoSuchElementException: No value present
Caused by: java.util.NoSuchElementException: No value present
```

也可能带具体描述：

```text
java.util.NoSuchElementException: Can't find part cyndaquil_hisui_bias
java.util.NoSuchElementException: Can't find part head_parts
```

## 这类日志属于什么

- 属于“模组以为一定能找到某个对象，但实际没有找到”。
- `No value present` 通常来自 `Optional.get()` / `orElseThrow()`：查询结果为空。
- 具体原因取决于堆栈里的模组：可能是配置项、盔甲纹饰、实体模型部件、注册表对象或群系。

## 可能原因

1. 模组配置缺少必填项，或配置文件被写坏。
2. 模组查询的注册表对象不存在（依赖缺失/版本不匹配）。
3. 实体模型/资源包缺少某个部件（例如 `Can't find part ...`）。
4. 旧存档引用了已删除的模组数据。
5. 模组自身没有处理“查询为空”的情况。

## 日志定位

1. 看 `NoSuchElementException` 下面第一段模组包名，那是触发点。
2. 如果是 `Can't find part ...`，记录部件名，检查实体模型/资源包。
3. 如果是 `Optional.orElseThrow`，往上看它查询的是什么（注册表、配置、纹饰）。
4. 看崩溃报告 `Description`：`Rendering screen`、`Ticking player`、`mouseClicked event handler` 能判断场景。

## 排查步骤

1. 记录触发模组与场景，先更新该模组。
2. 如果最近改过配置，备份后删除对应配置文件让它重建。
3. 如果最近增删模组/资源包，恢复后测试。
4. 如果是旧存档，先备份，再新建世界测试是否仍报错。
5. 仍复现时用折半法禁用模组定位。

## 解决方法

### 情况 A：配置缺失

删除/重建该模组的配置文件。只删配置，不删模组。

### 情况 B：注册对象/模型部件缺失

补装依赖或恢复对应资源包；版本不匹配时换匹配版本。

### 情况 C：旧存档引用失效

备份世界后把相关模组装回去；确定不用时可能需要新建世界。

## 还解决不了怎么办


请提供：完整崩溃报告、触发模组名、复现场景、最近是否改过配置/模组/资源包。只发 `No value present` 无法定位。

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

- [空指针崩溃（NullPointerException）（通用）](/error/错误码/null-pointer-exception)
- [注册表对象缺失（Registry object not present / not registered yet）](/error/错误码/npe-registry-object-missing)
- [资源解析失败（模型 / 物品属性 / 贴图）](/error/错误码/modelblockdefinition-missingvariantexception)
