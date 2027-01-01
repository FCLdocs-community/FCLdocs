# 弱样本 HDD 深度 rg 扫描摘要（仅 train split）

- 目的：只从 train split 抽样弱类别日志，提取真实错误行模式增强 D3 难负样本；不读取测试集日志作为训练数据。
- 抽样：按 manifest train split 分层，每类最多 150 个 bundle（低容量类别全取），共 1,361 个 bundle。
- 检索方式：对这些已知 bundle 绝对路径运行 `rg -a -n --no-heading -m 5 -g '*.log' -g 'hs_err*' -g 'crash*' -g '*.txt'`，深度读取内容并保留行号。
- 结果：命中 1,129 个文件、970 个 bundle、4,615 行。
- 主要命中组：auth 1,487；json 865；glgeterror 505；access 125；opengl 106；modload 84；mixin 74；resolution 65；shader 34；libc 30；vulkan 10；startfile 2。
- 弱类别分布：资源/数据错误 569、账号认证 552、资源包/JSON 550、crash日志 501、OpenGL/GLFW 428、模组不兼容 249、启动/文件 157、Vulkan 142、权限/磁盘 119、着色器 63、存档损坏 40、模组加载 33。
- 消费方式：把高频真实模式泛化为 `hardneg-data-v3/v4.json` 的训练样例，补充 Vulkan 初始化/缺特性、OpenGL/GLFW 与 framebuffer、认证 401/Realms、权限、shader 编译、JSON 资源包边界、libc JNI 符号、模块解析、Mixin、ModLoading、启动文件错误等；未把任何用户路径、令牌或样本原文直接写入训练数据。
- 同时发现 `LABEL_TO_CATEGORY` 缺少/错配 4 个标签（`exceptionininitializererror`、`lwjgl-pixel-format`、`malformedjsonexception`、`realmsserviceexception`），已补齐修正，避免评估漏算。
