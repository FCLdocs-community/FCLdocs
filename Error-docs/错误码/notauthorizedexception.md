---
title: NotAuthorizedException：Could not authorize you against Realms s
fingerprint: ": Could not authorize you against Realms server: javax.ws.rs.NotAuthorizedException: HTTP # Unauthorized"
aliases:
  - "gce: Realms authentication error with message 'javax.ws.rs.NotAuthorizedException: HTTP # Unauthorized'"
  - "net.minecraft.class_#: Realms authentication error with message 'javax.ws.rs.NotAuthorizedException: HTTP # Unauthorized"
category: auth
severity: warning
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 42
confidence: low
status: draft
---

# NotAuthorizedException：Could not authorize you against Realms s

## 现象

日志/崩溃报告出现该异常，对应阶段失败或崩溃（见下方典型日志）。

## 日志关键词

- `NotAuthorizedException`

## 错误指纹

```text
: Could not authorize you against Realms server: javax.ws.rs.NotAuthorizedException: HTTP # Unauthorized
```

## 典型日志

```log
net.minecraft.class_4355: Realms authentication error with message 'javax.ws.rs.NotAuthorizedException: HTTP 401 Unauthorized'
```

> 如果游戏已经正常进入世界，这条 401 通常只是 Realms/正版服务不可用（尤其外置登录/离线账户），可忽略。

## 根因

登录凭据无效或认证服务器拒绝。

## 解决步骤

1. 重新登录刷新 token。
2. 确认认证服务器地址/账号有效。

## 易混淆

同一异常类可能由不同模组/场景触发，请以类名/包名和 `Caused by` 为准。

## 相关错误

- 同分类其它错误页与[错误速查表](/error/错误速查)。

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

