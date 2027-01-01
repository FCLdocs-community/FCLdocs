# 动态实体提取核查

- 样本：74

| 字段 | 两边一致 | 一方缺失 | 两方都缺 | 不一致 |
| --- | --- | --- | --- | --- |
| mc | 61 | 8 | 5 | 0 |
| java | 31 | 16 | 27 | 0 |
| loader | 56 | 7 | 1 | 10 |

## 版本不一致样本（需人工复核）

- kRhj26: scene(mc=1.20.1,java=17.0.2,loader=Forge) vs version_map(mc=1.20.1,java=17,loader=NeoForge)
- 73ENlt: scene(mc=1.20.1,java=17.0.21.1,loader=Forge) vs version_map(mc=1.20.1,java=17,loader=NeoForge)
- aK02wa: scene(mc=1.20.1,java=17.0.3.1,loader=Forge) vs version_map(mc=1.20.1,java=17,loader=NeoForge)
- jWd4St: scene(mc=null,java=null,loader=Forge) vs version_map(mc=null,java=null,loader=NeoForge)
- JZb4HJ: scene(mc=1.20.1,java=17.0.21.1,loader=Forge) vs version_map(mc=1.20.1,java=17,loader=NeoForge)
- A2n9NA: scene(mc=null,java=null,loader=Fabric) vs version_map(mc=null,java=null,loader=Forge)
- ImKEmV: scene(mc=1.20.1,java=17.0.15,loader=Forge) vs version_map(mc=1.20.1,java=17,loader=Fabric)
- M5Kkeq: scene(mc=1.20.1,java=17.0.21.1-internal,loader=Forge) vs version_map(mc=1.20.1,java=17,loader=NeoForge)
- AmsUvr: scene(mc=1.20.1,java=17.0.8,loader=Forge) vs version_map(mc=1.20.1,java=17,loader=NeoForge)
- FbiHzL: scene(mc=1.20.1,java=17.0.10,loader=Forge) vs version_map(mc=1.20.1,java=17,loader=NeoForge)
