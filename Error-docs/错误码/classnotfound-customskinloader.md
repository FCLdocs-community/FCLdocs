---
title: "CustomSkinLoader 版本不匹配（IFakeIResourceManager）"
fingerprint:
  - "caused by: java.lang.classnotfoundexception: customskinloader.fake.itf.ifakeiresourcemanager$v1"
  - "java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1"
aliases:
  - "java.lang.runtimeexception: java.lang.noclassdeffounderror: customskinloader/fake/itf/ifakeiresourcemanager$v1"
  - "java.lang.nosuchmethoderror: 'void customskinloader.fake.fakeskinmanager.loadprofiletextures(java.lang.object, java.lang.runnable)'"
  - "java.lang.NoSuchMethodError: 'void customskinloader.fake.FakeSkinManager.loadProfileTextures(...)'"
category: "mods"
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

# CustomSkinLoader 版本不匹配（IFakeIResourceManager）

## 问题表现

启动时崩溃，日志里出现：

```text
Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1
```

也可能表现为：

```text
java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1
java.lang.NoSuchMethodError: 'void customskinloader.fake.FakeSkinManager.loadProfileTextures(...)'
```

## 这类日志属于什么

- 属于 CustomSkinLoader（皮肤模组）与当前游戏/加载器版本不匹配。
- `IFakeIResourceManager$V1` 是 CustomSkinLoader 内部接口；不同版本之间接口会变化，旧版本找不到新接口，或新版本找不到旧接口。
- 与网络、皮肤服务器无关，先不要改皮肤站地址。

## 可能原因

1. CustomSkinLoader 版本与 Minecraft 版本不匹配。
2. 同时放了两个 CustomSkinLoader jar，加载器选中了错误版本。
3. 从旧整合包复制了 CustomSkinLoader，但游戏版本已升级。
4. 其他皮肤/披风模组修改了同一段资源加载流程。

## 日志定位

1. 搜索 `CustomSkinLoader`，看日志里加载的是哪个版本、哪个 jar。
2. 搜索 `customskinloader.fake.itf`，确认缺失的接口名。
3. 看 `mods` 文件夹里是否有多个 CustomSkinLoader 文件。
4. 看崩溃前是否有 `Mixin`、`FakeSkinManager` 相关错误。

## 排查步骤

1. 打开 mods 文件夹，只保留一个 CustomSkinLoader。
2. 确认它的文件名/版本对应当前 Minecraft 版本和加载器。
3. 删除旧版本，重新下载匹配版本。
4. 如果同时装了其他皮肤模组，先只保留 CustomSkinLoader 测试。
5. 更新后仍报错，检查整合包是否自带了另一个版本。

## 解决方法

### 情况 A：版本不匹配

换用与当前游戏版本匹配的 CustomSkinLoader。不要跨大版本直接复制 jar。

### 情况 B：重复 jar

删除重复文件，只保留一个。注意 `.jar.disabled` 也可能被某些启动器忽略。

### 情况 C：与其他皮肤模组冲突

暂时移除其他皮肤/披风模组，确认恢复后再逐个加回。

## 还解决不了怎么办


请提供：CustomSkinLoader 文件名与版本、游戏版本、加载器版本、完整日志、mods 列表。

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

- [找不到类（ClassNotFoundException）](/error/错误码/classnotfoundexception)
- [类链接 / 字节码错误（LinkageError、VerifyError 等）](/error/错误码/linkageerror)
