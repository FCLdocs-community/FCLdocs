---
sidebar_position: 4
title: GPU 介绍
description: 用大白话讲清楚手机 GPU 是什么、它和 CPU 的区别、以及 GPU 频率意味着什么。
---

:::tip 专有名词
本文涉及到的专有名词：[CPU](window:/term/CPU) 、 [独立显卡](window:/term/独立显卡) 、 [GPU](window:/term/GPU) 、 [SoC](window:/term/SoC) 、 [Adreno](window:/term/Adreno) 、 [Mali](window:/term/Mali)
:::

# GPU 介绍

## GPU 专门负责画图

**[GPU](window:/term/GPU)** 全称 Graphics Processing Unit，中文叫图形处理器。它是 [SoC](window:/term/SoC) 里专门画图的部分，游戏画面、动画、视频解码，还有系统界面的滑动，基本都和它有关。

[CPU](window:/term/CPU) 的核心少，但每个核心能干很复杂的活，擅长一步步做判断；GPU 正好相反，它有很多小核心，每个核心只会做简单计算，但能同时干很多份。画面里每个像素的计算都差不多，正适合让 GPU 这种「人手多」的芯片来做。

| | CPU | GPU |
|---|---|---|
| 核心数 | 少，一般 4 到 8 个 | 多，几百到几千个 |
| 每个核心的能力 | 强，能处理复杂逻辑 | 弱，擅长重复的简单计算 |
| 擅长的事 | 逻辑判断、串行任务 | 并行计算、图形渲染 |

## 手机上的 GPU 是谁家的

手机的 GPU 基本都集成在 SoC 里，不像电脑那样插一张[独立显卡](window:/term/独立显卡)。常见的有：

- **[Adreno](window:/term/Adreno)**：高通骁龙自带，比如 Adreno 750、740。
- **[Mali](window:/term/Mali)**：ARM 设计，联发科天玑和华为麒麟常用，比如 Mali-G715、G720。
- **PowerVR**：Imagination 设计，早年的 iPhone 和小部分中低端芯片用过。
- **Apple GPU**：苹果自研，A 系列芯片自带，比如 A17 Pro 的 6 核 GPU。

## GPU 频率怎么看

和 CPU 一样，GPU 也有频率，单位通常是 MHz 或 GHz。比如「Adreno 750 @ 770 MHz」就是它跑在 770 MHz。

频率越高，单位时间里能处理的像素越多，画面理论上越流畅。但频率高也意味着发热和耗电更大，而且不同架构的 GPU 不能只拿频率直接比。Mali-G720 在 800 MHz 不代表一定比 Adreno 750 在 770 MHz 强。

现在旗舰手机 GPU 的频率一般在 700 MHz 到 1000 MHz 左右。

## 怎么看 GPU 性能

比较直观的是看图形跑分：

- **3DMark**：通用图形测试，手机上有 Wildlife 场景。
- **GFXBench**：专门测游戏画面的[帧率](window:/term/帧率)。
- **安兔兔 GPU 子分**：国内常见，方便和别的手机对比。

也可以直接查[手机 GPU 天梯图](https://www.socpk.com/gpu/)，大致排名一看就明白。

## 为什么打游戏会卡

玩游戏卡不一定是 GPU 不行，通常要看几件事：

1. GPU 决定画面能开多高，CPU 决定游戏逻辑能不能跟上。GPU 很强但 CPU 太弱，照样会卡。
2. 散热决定能坚持多久。GPU 满载发热大，散热差的手机玩十几分钟就可能降频，帧率从 60 掉到 30。
3. [分辨率](window:/term/分辨率)越高，GPU 要画的像素越多。2K 屏比 1080P 屏给 GPU 的压力大不少，所以同一颗芯片在 2K 屏手机上打游戏更吃力。

玩 FCL 也一样。渲染器负责把 Java 版的画面指令交给手机 GPU，GPU 越强、散热越好，能稳定的帧率就越高；但内存和 CPU 太拉胯，也一样会卡。
