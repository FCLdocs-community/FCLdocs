---
title: "实体数据包空指针（客户端找不到实体）"
fingerprint:
  - "net.minecraft.network.play.server.SPacketEntity.getEntity"
  - "net.minecraft.network.play.server.SPacketEntityHeadLook.getEntity"
  - "net.minecraft.client.network.NetHandlerPlayClient.handleEntityMovement"
aliases:
  - "Caused by: java.lang.NullPointerException: null at net.minecraft.network.play.server.SPacketEntity.getEntity"
  - "Caused by: java.lang.NullPointerException: null at net.minecraft.network.play.server.SPacketEntityHeadLook.getEntity"
  - "Description: Error executing task"
keywords:
  - "spacketentity.getentity"
  - "spacketentityheadlook.getentity"
  - "nethandlerplayclient.handleentitymovement"
  - "handleentityproperties"
  - "handleentityheadlook"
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
mc_version: "1.12.2"
java_version: "1.8"
related_mods: []
confidence: "medium"
status: "reviewed"
---

# 实体数据包空指针（客户端找不到实体）

## 问题表现

游戏运行到一半突然崩到桌面，日志里 `Description: Error executing task`，真正的空指针落在原版的实体数据包处理器里：

```text
Caused by: java.lang.NullPointerException
	at net.minecraft.network.play.server.SPacketEntity.getEntity(SourceFile:161)
	at net.minecraft.client.network.NetHandlerPlayClient.handleEntityMovement(NetHandlerPlayClient.java:620)
	at net.minecraft.network.play.server.SPacketEntity$S15PacketEntityRelMove.processPacket(SourceFile:67)
```

有时落在 `SPacketEntityHeadLook.getEntity` + `handleEntityHeadLook`，或 `handleEntityProperties`。崩溃报告的 `Suspected Mods` 一般是 `Unknown`。

## 可能原因

- 服务端发来某个实体的位置/属性/头部朝向数据包，但客户端里这个实体已经不存在（被区块卸载或优化模组剔除），取实体时拿到 null。
- 实体渲染剔除类模组（entityculling 等）或区块优化模组，让客户端与服务端的实体状态不同步。
- 原版 + OptiFine 在实体追踪/剔除上的老问题。

## 排查方法

- 在日志里搜 `SPacketEntity.getEntity`、`handleEntityMovement`，确认是不是这一组。
- 往前翻有没有实体被剔除、区块卸载的日志。
- 对比单人世界和联机，判断是不是服务器端卸载与客户端不同步。

## 解决方法

1. 先去掉实体优化/剔除类模组（如 entityculling 之类的实体渲染剔除、区块优化），重启进游戏复现。
2. 如果只在联机/服务器里出现，先在单人世界测试，判断是不是服务端实体卸载与客户端不同步。
3. 把 OptiFine 换成不冲突的优化组合，或暂时移除 OptiFine 排查。
4. 仍然崩溃就带上完整 `latest.log` 和 `crash-reports` 报告求助。

## 还解决不了怎么办

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 崩溃报告里 `SPacketEntity.getEntity` 那一整段
> 2. 日志开头的 Minecraft、Forge、Java 版本
> 3. 完整 mods 列表
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [空指针崩溃（NullPointerException）（实体处理时）](/error/错误码/npe-entity)
- [实体 tick 崩溃](/error/错误码/ticking-entity)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
