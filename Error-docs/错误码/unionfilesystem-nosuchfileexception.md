---
title: "Forge 联合文件系统找不到文件（UnionFileSystem$NoSuchFileException）"
fingerprint:
  - "Caused by: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: <path>"
  - "caused by: cpw.mods.niofs.union.unionfilesystem$nosuchfileexception: ＜path＞"
  - "caused by: cpw.mods.niofs.union.unionfilesystem$nosuchfileexception: assets/goety/textures"
  - "caused by: cpw.mods.niofs.union.unionfilesystem$nosuchfileexception: shaders"
  - "Caused by: java.io.UncheckedIOException: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: /META-INF/versions"
  - "Caused by: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: assets/desiderio/textures/intro_zh_cn"
aliases:
  - "Caused by: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: assets<path>"
  - "Caused by: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: shaders"
  - "Caused by: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: net<path>"
  - "java.lang.runtimeexception: java.util.concurrent.completionexception: java.io.uncheckedioexception: cpw.mods.niofs.union.unionfilesystem$nosuchfileexception: as"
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
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 96
confidence: "high"
status: "reviewed"
---

# Forge 联合文件系统找不到文件（UnionFileSystem$NoSuchFileException）

## 问题表现

启动或加载资源时崩溃，日志里出现：

```text
Caused by: java.io.UncheckedIOException: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: /META-INF/versions
Caused by: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: assets/desiderio/textures/intro_zh_cn
Caused by: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: shaders
```

## 这类日志属于什么

- 属于 Forge 的联合文件系统在某个模组 jar 里找不到它期望的目录/文件。
- 冒号后面是缺失路径：`/META-INF/versions` 多为 jar 结构/多版本 jar 问题；`assets/...`、`shaders` 多为模组引用了不存在的资源目录。
- 它可能发生在启动阶段，也可能在进入世界加载资源时。

## 可能原因

1. 模组 jar 下载不完整、被杀毒软件改动，或被重新打包过。
2. 模组版本与游戏/加载器不匹配，引用了不存在的资源目录。
3. 模组 jar 本身缺少 `META-INF/versions` 结构（构建问题）。
4. 多个模组共享资源路径，其中一个覆盖/删除了目录。
5. Forge 安装不完整，securejarhandler 读取异常。

## 日志定位

1. 记录缺失路径：是 `META-INF/versions`、`assets/...` 还是 `shaders`。
2. 看 `Caused by` 上面一层堆栈里的模组名，通常就是持有该 jar 的模组。
3. 如果是 `assets/模组名/...`，直接按命名空间找模组。
4. 如果是 `META-INF/versions`，先怀疑损坏 jar 或整合包安装问题。

## 排查步骤

1. 重新下载报错涉及的模组，排除下载损坏。
2. 删除重复/旧版本 jar，只保留一个。
3. 如果最近更新过 Forge/NeoForge，重新安装对应版本。
4. 如果路径指向某个资源包/光影目录，移除最近加入的资源包测试。
5. 用折半法禁用模组，确认是哪一个 jar 触发。

## 解决方法

### 情况 A：jar 损坏

重新下载该模组。不要手动改 jar 内的文件结构。

### 情况 B：模组版本不匹配

换用与当前游戏版本匹配的模组；仍不行则向作者反馈缺失资源。

### 情况 C：Forge 安装问题

用启动器重新安装 Forge/NeoForge，补齐 libraries，不要手动复制旧库。

## 还解决不了怎么办


请提供：完整日志、缺失路径、mods 列表、Forge/NeoForge 版本。若能定位到具体 jar 更好。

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

- [Forge/NeoForge 安装损坏或库冲突](/error/错误码/forge-install-corrupted)
- [启动器找不到游戏核心 jar（Invalid paths argument）](/error/错误码/ioexception)
- [资源解析失败（模型 / 物品属性 / 贴图）](/error/错误码/modelblockdefinition-missingvariantexception)
