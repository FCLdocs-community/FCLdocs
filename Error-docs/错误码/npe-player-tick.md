---
title: "玩家尚未进入世界时的空指针（LocalPlayer / player is null）"
fingerprint:
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.client.player.localplayer.m_6117_()\" because \"this.f_91074_\" is null"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.client.multiplayer.clientpacketlistener.m_104910_()\" because the return value of \"net.minecraft.cli"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.client.player.localplayer.getinventory()\" because \"this.minecraft.player\" is null"
aliases:
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.client.player.localplayer.getinventory()\" because \"this.player\" is null"
  - "java.lang.classcastexception: class net.minecraft.client.player.localplayer cannot be cast to class net.minecraft.server.level.serverplayer"
  - "java.lang.NullPointerException: Cannot invoke \"net.minecraft.client.multiplayer.ClientPacketListener.m_104910_()\" because the return value is null"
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

# 玩家尚未进入世界时的空指针（LocalPlayer / player is null）

## 问题表现

崩溃报告里出现类似：

```text
java.lang.NullPointerException: Cannot invoke "net.minecraft.client.player.LocalPlayer.m_6117_()" because "this.f_91074_" is null
java.lang.NullPointerException: Cannot invoke "net.minecraft.client.player.LocalPlayer.getInventory()" because "this.minecraft.player" is null
java.lang.NullPointerException: Cannot invoke "net.minecraft.client.multiplayer.ClientPacketListener.m_104910_()" because the return value is null
```

`f_91074_` 是 Minecraft 混淆后的字段名，对应客户端玩家对象。简单说：模组在“玩家还没进入世界”或“已经退出世界”的时候，去用了玩家对象。

## 这类日志属于什么

- 属于客户端模组的生命周期问题，不是 Java 或内存问题。
- 常见于 HUD、按键、小地图、自动登录、客户端功能类模组。
- 如果每次都在主菜单/连接服务器时出现，通常是同一个模组在 tick 里没有判空。

## 可能原因

1. 模组在主菜单、加载界面或断开连接后仍然读取玩家对象。
2. 模组在服务器切换/重连时没有清理旧状态。
3. 客户端功能模组与当前游戏版本不匹配。
4. 多个模组同时修改玩家 tick 或连接流程，触发时序问题。

## 日志定位

1. 看 `Caused by` 下面第一段属于模组的包名，例如 `com.xxx.xxx`，那就是触发模组。
2. 看崩溃报告顶部的 `Description`：`Rendering screen`、`Ticking player`、`Connecting to server` 等阶段信息很重要。
3. 搜索报错前的 `Connecting to`、`Disconnected`、`Stopping`，确认是否发生在连接/断开时。
4. 如果堆栈里同时出现两个模组，优先怀疑修改连接流程的那个。

## 排查步骤

1. 确认是否只在连接某个服务器、切换维度或退出世界时发生。
2. 更新堆栈里出现的客户端模组。
3. 如果更新无效，先禁用最近添加的 HUD/小地图/自动登录类模组测试。
4. 用折半法定位：禁用一半模组，复现后再缩小范围。
5. 如果只在特定服务器发生，换单人世界测试，判断是服务端数据还是客户端模组问题。

## 解决方法

### 情况 A：模组自身未判空

更新该模组。若开发者已修复，这是最安全的做法。

### 情况 B：最近添加的客户端功能模组

暂时移除最近添加的 HUD、按键、小地图、聊天或自动连接类模组，确认是否恢复。

### 情况 C：只在重连/切换服务器时出现

避免在连接过程中快速切换服务器；同时更新所有修改连接流程的模组。若仍复现，向模组作者提供完整日志。

## 还解决不了怎么办


请提供：完整 `latest.log` 和崩溃报告、复现步骤（主菜单/进世界/切服务器/退出）、模组列表。只发最后一行异常通常无法定位是哪个模组。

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
- [空指针崩溃（NullPointerException）（渲染时）](/error/错误码/npe-render)
- [空指针崩溃（NullPointerException）（世界/区块）](/error/错误码/npe-world)
