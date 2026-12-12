---
title: "网络连接失败 / 超时（连接超时）"
fingerprint:
  - ": Error while downloading: java.net.SocketTimeoutException: Read timed out"
  - "severe: connection timed out: connect"
  - "timed out trying to setup the game window."
  - "java.net.connectexception: operation timed out"
  - "[thread-4/warn]: failed to fetch contributors data from url https://raw.githubusercontent.com/mehvahdjukaar/supplementaries/master/credits.json, java.net.connectexception: connection timed out: connect"
aliases:
  - "Caused by: java.net.SocketTimeoutException: Read timed out"
  - "Caused by: java.net.SocketTimeoutException: Connect timed out"
  - "java.net.SocketTimeoutException: Connect timed out"
  - "[client thread/info]: [goblinbob.mobends.core.connection.connectionmanager:setup:56]: java.net.connectexception: connection timed out: connect"
  - "[warning]: error while downloading: java.net.sockettimeoutexception: read timed out"
  - "[render thread/warn]: io exception while checking patreon: read timed out"
  - "[spark-java-sampler-0-3/warn]: timed out waiting for world statistics"
  - "[modloading-sync-worker/warn]: io exception while checking versions: read timed out"
  - "[spark-monitoring-2-thread-4/warn]: timed out waiting for world statistics"
category: "network"
severity: "degraded"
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
count: 167
confidence: "high"
status: "reviewed"
---

# 网络连接失败 / 超时（连接超时）

## 问题表现

联机或下载时连接被拒、超时或解析失败。

```text
[thread-4/warn]: failed to fetch contributors data from url https://raw.githubusercontent.com/mehvahdjukaar/supplementaries/master/credits.json, java.net.connectexception: connection timed out: connect
```


## 可能原因

- 网络不通、被拦截或 DNS 失败。
- 目标服务器不可用。

## 排查方法

- 看 `Connection refused` / `timed out` / `UnknownHost` 的类型。

## 解决方法

1. 换网络/DNS，确认地址端口与对方在线。
2. 关闭代理/加速器再试。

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

## 相关问题

- [网络连接失败 / 超时（连接被拒）](/error/错误码/connection-refused)
- [网络连接失败 / 超时（通用）](/error/错误码/network-general)
- [网络连接失败 / 超时（域名解析）](/error/错误码/network-dns)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
