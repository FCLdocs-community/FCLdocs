---
title: "网络连接失败 / 超时（通用）"
fingerprint:
  - "java.net.connectexception: null"
  - "java.net.socketexception: 你的主机中的软件中止了一个已建立的连接。"
  - "java.net.connectexception: permission denied: getsockopt"
  - "[render thread/info] [net.minecraft.server.loggedprintstream/]: [stderr]: java.net.socketexception: 你的主机中的软件中止了一个已建立的连接。"
aliases:
  - "java.net.socketexception: 你的主机中的软件中止了一个已建立的连接。"
  - "java.net.socketexception: 由于连接方在一段时间后没有正确答复或连接的主机没有反应，连接尝试失败。"
  - "java.net.connectexception: null"
  - "javax.net.ssl.sslhandshakeexception: remote host terminated the handshake"
  - "[render thread/info] [net.minecraft.server.loggedprintstream/]: [stderr]: java.net.socketexception: 你的主机中的软件中止了一个已建立的连接。"
  - "java.net.connectexception: permission denied: getsockopt"
category: "network"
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

# 网络连接失败 / 超时（通用）

## 问题表现

联机或下载时连接被拒、超时或解析失败。

```text
[render thread/info] [net.minecraft.server.loggedprintstream/]: [stderr]: java.net.socketexception: 你的主机中的软件中止了一个已建立的连接。
```


## 可能原因

- 网络不通、被拦截或 DNS 失败。
- 目标服务器不可用。

## 排查方法

- 看 `Connection refused` / `timed out` / `UnknownHost` 的类型。

## 解决方法

1. 换网络/DNS，确认地址端口与对方在线。
2. 关闭代理/加速器再试。

## 实战补充（ConnectException / Timeout）

1. `Connection refused`：服务端没开、端口错、防火墙拦截。
2. `Timeout`：网络不稳定、DNS 解析失败、服务端卡死。
3. 先确认服务端在线，再用其它客户端测试同一地址。
4. 移动端切换网络（WiFi/流量）验证是否为本地网络问题。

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
- [网络连接失败 / 超时（连接被拒）](/error/错误码/connection-refused)
- [网络连接失败 / 超时（域名解析）](/error/错误码/network-dns)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
