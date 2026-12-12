---
title: "语言/资源重载时的空指针（LanguageManager is null）"
fingerprint:
  - "current language: ~~error~~ nullpointerexception: null"
  - "current language: ~~error~~ nullpointerexception: cannot invoke \"net.minecraft.client.resources.languagemanager.func_135041_c()\" because the return value is nul"
  - "Current language: ~~ERROR~~ NullPointerException: Cannot invoke \"net.minecraft.client.resources.LanguageManager.func_135041_c()\" because the return value is null"
aliases:
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.client.resources.languagemanager.func_135041_c()\" because \"this.this$0.field_1350\" is null"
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 语言/资源重载时的空指针（LanguageManager is null）

## 问题表现

日志里出现：

```text
Current language: ~~ERROR~~ NullPointerException: null
Current language: ~~ERROR~~ NullPointerException: Cannot invoke "net.minecraft.client.resources.LanguageManager.func_135041_c()" because the return value is null
```

这类错误经常和资源重载、语言切换、字体或翻译模组一起出现。

## 这类日志属于什么

- 属于资源/语言加载阶段的问题。
- `LanguageManager` 负责加载语言文件；它在资源重载完成前是空的，模组此时去调用就会空指针。
- 如果只是日志里一行 `Current language: ~~ERROR~~`，但游戏继续运行，可能只是资源包/语言文件的小问题；如果随后崩溃，才需要处理。

## 可能原因

1. `options.txt` 里的语言代码无效，或语言文件缺失。
2. 语言/翻译/字体类模组在资源重载前读取语言管理器。
3. 资源包损坏，或资源包版本与游戏不匹配。
4. 模组自带的语言文件格式错误。
5. 客户端在资源重载过程中被其他模组强制中断。

## 日志定位

1. 搜索 `Current language`，看它出现在资源重载的哪个阶段。
2. 往上看是否有 `Failed to load`、`Resource pack`、`Language`、`json` 相关错误。
3. 看堆栈里第一个模组包名，确定是哪个模组在读取语言管理器。
4. 检查 `options.txt` 里的 `lang:` 值是否是你安装过的语言。

## 排查步骤

1. 退出游戏，备份 `options.txt`。
2. 把 `options.txt` 里的 `lang:` 改成 `en_us` 或 `zh_cn`，再启动测试。
3. 如果恢复，说明原语言代码或语言文件有问题；再逐个启用语言/资源包排查。
4. 如果仍报错，禁用最近添加的翻译、字体、资源包类模组。
5. 删除损坏的资源包，重新下载；不要直接改模组 jar 内的语言文件。

## 解决方法

### 情况 A：语言设置损坏

把语言改回 `en_us` 或 `zh_cn`，进入游戏后再切换。若切换后再次崩溃，问题在对应语言文件或语言模组。

### 情况 B：语言/字体模组导致

更新该模组；仍不行则移除。中文字体、翻译补全、语言选择类模组最容易触发。

### 情况 C：资源包损坏

移除最近加入的资源包，确认是否恢复。资源包版本必须与当前游戏版本匹配。

## 还解决不了怎么办


请提供：`options.txt` 中的 `lang` 行、完整日志、资源包列表、最近是否切换过语言。若日志里只有 `Current language` 一行，请同时提供它前后的 30 行。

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
- [资源解析失败（模型 / 物品属性 / 贴图）](/error/错误码/modelblockdefinition-missingvariantexception)
- [JSON 解析错误](/error/错误码/jsonsyntaxexception)
