---
sidebar_position: 5
title: 其他 SoC 部分
description: 简单介绍 SoC 里除了 CPU 和 GPU 之外的其他部分：NPU、ISP、DSP、基带等。
---

:::tip 专有名词
本文涉及到的专有名词：[CPU](window:/term/CPU) 、 [GPU](window:/term/GPU) 、 [AI](window:/term/AI) 、 [SoC](window:/term/SoC)
:::

# 其他部分

[SoC](window:/term/SoC) 里除了 [CPU](window:/term/CPU) 和 [GPU](window:/term/GPU)，还住着一堆「专才」。它们大多只干一件事，但干得又快又省电。这一节简单认识一下。

## NPU

NPU 全称 Neural Processing Unit，中文叫神经网络处理器或者 AI 处理器。它专门跑 [AI](window:/term/AI) 模型，比如：

- 相机的 AI 美颜、场景识别
- 语音助手的语音识别
- 相册里的人脸识别和自动分类
- 输入法的联想预测
- 手机本地运行的端侧大模型

AI 模型主要在做[矩阵乘法](window:/term/矩阵乘法)。CPU 不擅长这个，GPU 能做但太费电，NPU 就是为这类计算专门设计的。

NPU 的性能经常用 TOPS 表示，也就是每秒万亿次操作。数字越大，AI 算力越强。现在旗舰 SoC 的 NPU 一般有 20 到 50 TOPS 左右。

:::note 名词解释
AI 模型可以理解成一个经过大量数据训练、能自己判断结果的程序。就像给它看几百万张猫狗照片，它慢慢学会分辨猫和狗。跑这种程序要算很多乘法，所以需要 NPU。
:::

## ISP

ISP 全称 Image Signal Processor，中文叫图像信号处理器。相机拍出来的原始数据，得先经过它处理，才能变成最后那张照片。

拍照大概是这么个流程：镜头 → [传感器](window:/term/传感器) → ISP → 照片。ISP 负责把原始数据转成彩色照片，再做降噪、白平衡、HDR、美颜和虚化这些事。

所以拍照好不好，不只看传感器。同样的镜头，不同厂商调出来的效果差很多，背后就有 ISP 和算法的差别。

## DSP

DSP 全称 Digital Signal Processor，中文叫数字信号处理器。它主要处理音频、通话这类连续信号，比如通话降噪、回声消除、杜比全景声，还有陀螺仪和加速度计的数据。

DSP 比 CPU 省电，又比 NPU 通用一些，属于哪里需要就到哪里的角色。

## 基带

[基带](window:/term/基带)也叫 Modem（调制解调器），是 SoC 里管手机信号的部分。4G/5G 联网、打电话、发短信，都要靠它和基站收发信号。

基带支持什么网络、信号稳不稳，会直接影响网速和通话质量。比如骁龙 8 Gen3 集成的基带支持 [5G 毫米波](window:/term/5G毫米波)和 [Sub-6GHz](window:/term/Sub-6GHz)。苹果以前外挂高通基带，后来自己研发，中间也经历过一些波折。

## 内存控制器

内存控制器是 SoC 和[运行内存](window:/term/内存)之间的搬运工，负责把数据在两者之间来回传。

它决定了手机能支持多快的内存，比如 LPDDR5X-8533，也会影响内存带宽。平时你感觉不到它的存在，但整个手机的流畅程度都离不开它。

## 安全模块

现在 SoC 里一般还有专门的安全区域，比如高通的 [SPU](window:/term/SPU)、ARM 的 [TrustZone](window:/term/TrustZone)。指纹、人脸、支付密钥全盘加密的密钥这些敏感数据，会放在和主系统隔开的地方，就算系统被黑了也不容易被拿走。

SoC 之所以叫「片上系统」，就是因为这些看起来不起眼的小部件，全都和 CPU、GPU 住在同一块芯片上，一起配合干活。
