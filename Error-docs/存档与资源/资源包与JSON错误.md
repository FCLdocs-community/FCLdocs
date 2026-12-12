---
sidebar_position: 2
title: 资源包与 JSON 错误
---

# 资源包与 JSON 解析错误

## 症状

加载资源包/配置时崩溃或提示无效，日志里出现：

```text
com.google.gson.JsonSyntaxException: Expected a com.google.gson.JsonObject but was com.google.gson.JsonPrimitive
```

或 `JsonParseException`、`MalformedJsonException`、`Invalid pack`、`pack.mcmeta` 相关错误。

## 原因

- 资源包/数据包里的 `pack.mcmeta` 或某个 `.json` 文件格式错误（少了逗号、括号、引号，或内容类型不对）。
- 资源包与游戏版本不匹配（pack_format 不对）。
- 模组的配置文件被写坏（异常退出、手动编辑出错）。
- 下载不完整导致文件截断。

## 解决办法

1. 先**移出最近加入的资源包/数据包**，确认是否恢复。
2. 检查该包的 `pack.mcmeta` 和报错指向的 `.json` 文件，对照 JSON 语法修正。
3. 资源包要选与游戏版本匹配的（pack_format 一致）。
4. 模组配置文件损坏时，删除对应 `config` 里的该文件让游戏重新生成。
5. 重新完整下载资源包，避免文件截断。

:::tip
JSON 报错一般会带**文件路径和位置**（如 `at path $.xxx`），顺着它就能找到坏掉的那个文件。
:::
