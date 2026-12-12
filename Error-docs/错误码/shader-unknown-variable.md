---
title: "光影变量不被识别（Unknown variable）"
fingerprint:
  - "java.lang.runtimeexception: unknown variable: endflashintensity"
  - "java.lang.runtimeexception: unknown variable: biome_ice_caves"
  - "java.lang.runtimeexception: unknown variable: biome_pale_garden"
aliases:
  - "java.lang.runtimeexception: unknown variable: biome_swamp_hills"
  - "java.lang.runtimeexception: unknown variable: ppt_snow"
  - "java.lang.RuntimeException: Unknown variable: biome_pale_garden"
category: "shader"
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

# 光影变量不被识别（Unknown variable）

## 问题表现

使用光影时崩溃或黑屏，日志里出现：

```text
java.lang.RuntimeException: Unknown variable: endFlashIntensity
java.lang.RuntimeException: Unknown variable: biome_ice_caves
java.lang.RuntimeException: Unknown variable: biome_pale_garden
```

前面通常还有 Iris/Oculus 的 `Failed to resolve uniform ...`。

## 这类日志属于什么

- 属于光影包与光影加载器/游戏版本不匹配。
- 光影包在表达式里使用了一个变量，但当前 Iris/Oculus 没有提供它。变量名可能是 `endFlashIntensity`，也可能是生物群系 ID。
- 这类错误经常发生在切换维度、进入特定生物群系或加载特定光影设置时。

## 可能原因

1. 光影包是为另一个 Iris/Oculus 版本写的。
2. 光影包使用了较新的生物群系变量，但游戏/模组没有提供该群系。
3. Iris/Oculus 版本过旧，不支持光影包里的变量。
4. 多个光影/渲染模组混装，变量提供者不一致。
5. 光影包文件损坏或配置残留。

## 日志定位

1. 记下 `Unknown variable:` 后面的变量名。
2. 往上看 Iris/Oculus 的 `Failed to resolve uniform`，那里会指出是哪个 uniform/设置。
3. 看日志里的 Iris/Oculus 版本与光影包名称。
4. 判断是否只在特定维度/群系发生。

## 排查步骤

1. 关闭光影进入游戏，确认是否恢复正常。
2. 换一个与当前 Iris/Oculus 版本匹配的光影包测试。
3. 更新 Iris/Oculus 到整合包指定版本，或更新光影包到支持该版本。
4. 删除光影包的旧配置，让它重新生成。
5. 如果只在某个群系发生，记录群系名并检查是否有模组新增/删除了该群系。

## 解决方法

### 情况 A：光影包版本不匹配

换光影包或更新 Iris/Oculus。不要同时使用为不同版本设计的光影配置。

### 情况 B：生物群系变量缺失

更新光影包或相关群系模组；若该群系已被删除，光影仍引用它，只能换光影或恢复群系模组。

### 情况 C：配置残留

删除该光影包的配置文件后重新加载。

## 还解决不了怎么办


请提供：光影包名称与版本、Iris/Oculus 版本、完整日志、复现场景（哪个维度/群系）、是否只有开光影时发生。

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

- [着色器加载 / 编译失败（光影）（通用）](/error/错误码/shader-compile-failed)
- [着色器加载 / 编译失败（光影）（着色器加载失败）](/error/错误码/runtimeexception)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
