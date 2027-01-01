# 真实日志基准评估（d3-hardneg4）

- 生成时间：2027-01-02T02:12:22.715Z
- 模型：architecture=evidence-chain-v1 dim=16384 labels=154 sha256=4ec8aa26f61c6a76…
- 模型目录：scripts/model-experiments/d3/model-hardneg4，meta sha256=a1c4b1d8137b4c0e…
- 数据：split=test 冻结样本 data/eval_test_frozen.json，分类 265/284，跳过 19
- 参考标签：21 类粗类别（弱参考，非人工金标）；其他/未知 不计入一致率

## 一致率（粗类别对齐）

| 视图 | n | Top-1 | Top-3 | Macro-P | Macro-R | Macro-F1 | Weighted-F1 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| model-only | 248 | 33.1% | 56.9% | 31.1% | 30.0% | 27.9% | 30.4% |
| pipeline | 248 | 35.9% | - | 36.0% | 33.2% | 32.1% | 34.6% |

## 置信度分组（model-only）

| 分数区间 | n | 正确 | 一致率 |
| --- | --- | --- | --- |
| 0.00-0.50 | 3 | 1 | 33.3% |
| 0.50-0.70 | 5 | 0 | 0.0% |
| 0.70-0.85 | 21 | 3 | 14.3% |
| 0.85-0.95 | 28 | 8 | 28.6% |
| 0.95-1.00 | 191 | 70 | 36.6% |

## 高置信错误（model score ≥ 0.85 且粗类不一致）：141 条

- TmneMq 参考=资源/数据错误 预测=mod-dependency-missing score=1.000 top3=mod-dependency-missing/npe-render/exceptionininitializererror
- kPQh88 参考=资源/数据错误 预测=out-of-memory-native score=1.000 top3=out-of-memory-native/mixin-apply-failed/connection-refused
- LWzGBk 参考=资源/数据错误 预测=indexoutofboundsexception score=0.997 top3=indexoutofboundsexception/concurrentmodificationexception/null-pointer-exception
- TMEwji 参考=资源/数据错误 预测=illegalstateexception score=0.914 top3=illegalstateexception/unsupported-class-version/shader-compile-failed
- WUtDZV 参考=资源/数据错误 预测=mod-dependency-missing score=0.977 top3=mod-dependency-missing/npe-render/exceptionininitializererror
- hovB79 参考=资源/数据错误 预测=connection-refused score=0.981 top3=connection-refused/data-parse-general/sockettimeoutexception
- tIjFUW 参考=资源/数据错误 预测=glgeterror score=0.999 top3=glgeterror/http-401/realmsserviceexception
- kRhj26 参考=资源/数据错误 预测=classnotfoundexception score=1.000 top3=classnotfoundexception/hs-err-access-violation/kotlin-adapter-missing
- Ixz8VO 参考=资源/数据错误 预测=vulkan-backend-init-warning score=0.878 top3=vulkan-backend-init-warning/sockettimeoutexception/unsupportedoperationexception
- k2MGSO 参考=资源/数据错误 预测=hs-err-access-violation score=1.000 top3=hs-err-access-violation/jsonsyntaxexception/sockettimeoutexception
- pqI7dN 参考=OpenGL/GLFW 预测=hs-err-access-violation score=1.000 top3=hs-err-access-violation/npe-render/sigsegv-sigabrt
- BiU4L9 参考=OpenGL/GLFW 预测=jsonsyntaxexception score=0.858 top3=jsonsyntaxexception/modelblockdefinition-missingvariantexception/illegalstateexception
- bes2pn 参考=OpenGL/GLFW 预测=hs-err-access-violation score=0.986 top3=hs-err-access-violation/sigsegv-sigabrt/npe-render
- OdNVbP 参考=OpenGL/GLFW 预测=hs-err-access-violation score=0.986 top3=hs-err-access-violation/sigsegv-sigabrt/exit-code-6
- b4IZUv 参考=OpenGL/GLFW 预测=render-pipeline-missing score=1.000 top3=render-pipeline-missing/exceptionininitializererror/vulkan-missing-feature

## 错误归因：pipeline 粗类错误 159/248；model-only 粗类错误 166/248；无原文支持模组归属 0


## 未知检出：未知样本 14，pipeline 弃权 11，pipeline 断言页面 3


## 忠实度：root 可回溯 246/265；证据不支持 0；模组归属无原文支持 0

## pipeline 混淆（Top-15）

- 模组依赖 -> 模组依赖: 13
- 启动/文件 -> 模组不兼容: 12
- mixin -> mixin: 11
- 模组加载(FML/Forge) -> 模组依赖: 11
- Java虚拟机 -> Java虚拟机: 10
- OpenGL/GLFW -> crash日志: 9
- 运行时异常 -> 运行时异常: 9
- 本地库(native) -> 本地库(native): 9
- 空指针(NPE) -> 空指针(NPE): 8
- 账号认证 -> 账号认证: 8
- Vulkan -> 运行时异常: 8
- 模组不兼容 -> (none): 6
- crash日志 -> 本地库(native): 5
- 资源包/JSON -> crash日志: 5
- Vulkan -> OpenGL/GLFW: 5

## model-only 混淆（Top-15）

- 模组依赖 -> 模组依赖: 15
- mixin -> mixin: 13
- 启动/文件 -> 模组不兼容: 11
- 模组加载(FML/Forge) -> 模组依赖: 11
- 模组不兼容 -> 启动/文件: 10
- OpenGL/GLFW -> crash日志: 9
- Java虚拟机 -> Java虚拟机: 9
- 运行时异常 -> 运行时异常: 8
- 空指针(NPE) -> 空指针(NPE): 8
- 账号认证 -> 账号认证: 7
- Vulkan -> 运行时异常: 7
- 本地库(native) -> 本地库(native): 5
- 资源/数据错误 -> Java虚拟机: 4
- 网络连接 -> crash日志: 4
- 账号认证 -> OpenGL/GLFW: 4
