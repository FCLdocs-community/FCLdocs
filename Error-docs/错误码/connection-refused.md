---
title: "网络连接失败 / 超时（连接被拒）"
fingerprint:
  - "java.net.ConnectException: Connection refused (Connection refused) / Connection timed out"
  - "java.net.socketexception: connection reset"
  - "caused by: java.net.socketexception: connection reset"
  - "java.net.connectexception: connection refused: connect"
  - "[render thread/warn]: client disconnected with reason: internal exception: java.net.socketexception: connection reset"
aliases:
  - "SocketException: Connection reset"
  - "UnknownHostException"
  - "SSLHandshakeException"
  - "caused by: java.net.socketexception: connection reset"
  - "java.net.socketexception: connection reset"
  - "[warning]: error while downloading: java.net.socketexception: connection reset"
  - "java.net.connectexception: connection refused: connect"
  - "[render thread/warn]: client disconnected with reason: internal exception: java.net.socketexception: connection reset"
  - "caused by: java.net.connectexception: connection refused: getsockopt"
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
count: 1200
confidence: "high"
status: "reviewed"
---

# 网络连接失败 / 超时（连接被拒）

## 问题表现

联机或下载时连接被拒、超时或解析失败。

```text
[render thread/warn]: client disconnected with reason: internal exception: java.net.socketexception: connection reset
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

- [网络连接失败 / 超时（连接超时）](/error/错误码/sockettimeoutexception)
- [网络连接失败 / 超时（通用）](/error/错误码/network-general)
- [网络连接失败 / 超时（域名解析）](/error/错误码/network-dns)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
