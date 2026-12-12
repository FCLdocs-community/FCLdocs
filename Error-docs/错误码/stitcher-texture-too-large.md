---
title: "材质图集过大（StitcherException: Unable to fit）"
fingerprint:
  - "net.minecraft.client.renderer.texture.StitcherException: Unable to fit:"
aliases:
  - "Maybe try a lower resolution resourcepack?"
  - "atlasMax:"
category: "render"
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
related_mods:
confidence: "high"
status: "reviewed"
---

# 材质图集过大（StitcherException: Unable to fit）

## 问题表现

启动或加载资源时崩溃：

```text
net.minecraft.client.renderer.texture.StitcherException: Unable to fit: the_hospital_mod:blocks/radiology_holding, size: 734x734, atlas: 8192x7956, atlasMax: 8192x8192 - Maybe try a lower resolution resourcepack?
```

## 这类日志属于什么

- 属于材质图集放不下：单张贴图太大，或材质总尺寸超过图集上限（常见 8192×8192）。
- `Unable to fit:` 后面的 `命名空间:路径` 就是罪魁祸首。
- 不是 Java 内存不足，降低内存通常没用。

## 可能原因

1. 某个模组/资源包使用了超大贴图（如 3840×2160）。
2. 同时装了太多高分辨率材质。
3. 材质包分辨率超过设备/游戏支持。
4. 模组贴图路径冲突或重复。

## 日志定位

1. 复制 `Unable to fit:` 后面的资源 ID。
2. 看 `size:` 和 `atlasMax:`，判断是单张过大还是总量过大。
3. 按命名空间找对应模组/资源包。

## 排查步骤

1. 移除报错资源 ID 对应的模组/资源包。
2. 换低分辨率材质包。
3. 删除重复/冲突的材质包。
4. 如果必须使用该模组，联系作者提供低分辨率贴图。
5. 重启验证。

## 解决方法

### 情况 A：单张贴图过大

删除/替换该材质，或让作者压缩。

### 情况 B：材质总量过大

减少高分辨率材质包，只保留必要的。

### 情况 C：冲突

只保留一个同类型材质包。

## 还解决不了怎么办


请提供：`Unable to fit` 完整行、材质包/模组列表、游戏版本。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

