---
title: "账号认证失败（401 / Realms）（证书问题）"
fingerprint:
  - "caused by: sun.security.provider.certpath.suncertpathbuilderexception: unable to find valid certification path to requested target"
  - "javax.net.ssl.sslhandshakeexception: pkix path building failed: sun.security.provider.certpath.suncertpathbuilderexception: unable to find valid certification p"
  - "javax.net.ssl.sslhandshakeexception: (certificate_unknown) pkix path building failed: sun.security.provider.certpath.suncertpathbuilderexception: unable to find"
  - "javax.net.ssl.sslhandshakeexception: (certificate_unknown) pkix path building failed: sun.security.provider.certpath.suncertpathbuilderexception: unable to find valid certification path to requested target"
aliases:
  - "javax.net.ssl.sslhandshakeexception: pkix path building failed: sun.security.provider.certpath.suncertpathbuilderexception: unable to find valid certification p"
  - "caused by: sun.security.provider.certpath.suncertpathbuilderexception: unable to find valid certification path to requested target"
  - "javax.net.ssl.sslhandshakeexception: (certificate_unknown) pkix path building failed: sun.security.provider.certpath.suncertpathbuilderexception: unable to find"
category: "auth"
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

# 账号认证失败（401 / Realms）（证书问题）

## 问题表现

登录或进入服务器时认证失败。

```text
javax.net.ssl.sslhandshakeexception: (certificate_unknown) pkix path building failed: sun.security.provider.certpath.suncertpathbuilderexception: unable to find valid certification path to requested target
```


## 可能原因

- 登录凭据过期或无效。
- 认证服务器不可用/被拒。

## 排查方法

- 看是否为 401 / InvalidCredentials / Realms 认证错误。

## 解决方法

1. 先校准设备和系统时间，打开自动同步网络时间。
2. 退出启动器账号后重新登录，刷新令牌；多设备登录时先踢掉旧会话。
3. 外置登录检查皮肤站证书是否过期（浏览器打开看证书），必要时换启动器内置账号。
4. 不要关闭证书校验来“修复”，那样只是绕过问题。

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

- [账号认证失败（401 / Realms）（Realms 认证）](/error/错误码/realmsserviceexception)
- [账号认证失败（401 / Realms）（401 未授权）](/error/错误码/http-401)
- [账号认证失败（401 / Realms）（通用）](/error/错误码/auth-general)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
