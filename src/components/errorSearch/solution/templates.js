/**
 * 解决方案模板渲染器。
 * 输入是结构化实体 + 最终页面，输出短文案与可执行步骤。
 */

import { summarizeEvidence } from "../evidence.js";
import {
  modIdFromClass,
  rangeText,
  cleanVersion,
  formatRange,
  versionNums,
  cmpVersion,
  rangePosition,
  isHolyCrash,
} from "./shared.js";

const A = (s) => s.filter(Boolean);

// 模板里点到配置文件文件时，只点名日志里真正出现过的那个；都没出现就用通用说法
function metaFilesLabel(e) {
  const parts = A([
    e.logHasModsToml ? "mods.toml" : "",
    e.logHasFabricModJson ? "fabric.mod.json" : "",
  ]);
  return parts.length ? parts.join(" / ") : "配置文件";
}

// 模板里点到“加载器”时，只点名日志里真正出现过的加载器；都没出现就用通用说法
function loadersLabel(e) {
  const parts = A([
    e.logHasNeoForge ? "NeoForge" : "",
    e.logHasForgeWord && !e.logHasNeoForge ? "Forge" : "",
    e.logHasFabricLoader ? "Fabric" : "",
  ]);
  return parts.length ? parts.join(" / ") : "当前加载器";
}

// 方法描述符太长（带完整类型签名），文案里只保留 方法名(...)
function shortSig(sig) {
  const s = String(sig || "");
  const i = s.indexOf("(");
  return i > 0 ? `${s.slice(0, i)}(…)` : s;
}


function buildSolutionRaw(fault, entities) {
  const e = entities || {};
  const id = fault.id;

  // Forge/NeoForge 崩溃报告里的 Failure message 块：可能同时有缺失和版本不满足
  if (e.fmRows && e.fmRows.length) {
    const missing = e.fmRows.filter((r) => r.missing);
    const wrong = e.fmRows.filter((r) => !r.missing);
    const maskedVer = (r) => /\{MINECRAFT_(?:USERNAME|UUID)\}|\*/.test(String(r.range || "") + " " + String(r.actual || ""));
    const fmt = (r) => `${r.dep}${r.range ? ` ${formatRange(r.range)}` : "（任意版本）"}${maskedVer(r) ? "（日志里版本号被脱敏成占位符）" : ""}`;
    if (wrong.length) {
      const depIds = Array.from(new Set(wrong.map((r) => r.dep)));
      const mcW = wrong.find((r) => /^minecraft$/i.test(r.dep));
      const mcPos = mcW ? rangePosition(mcW.range, mcW.actual) : "";
      const fixStep = mcW
        ? mcPos === "high"
          ? `Minecraft 当前是 ${mcW.actual}，比这个模组支持的上限还新；降级到满足${formatRange(mcW.range)} 的版本，或换成支持 ${mcW.actual} 的模组构建`
          : mcPos === "low"
            ? `Minecraft 当前是 ${mcW.actual}，低于模组要求；升级到满足${formatRange(mcW.range)} 的版本，或换成支持 ${mcW.actual} 的模组构建`
            : `模组要求 ${formatRange(mcW.range)}，当前是 ${mcW.actual}；换成匹配这个区间的游戏或模组构建`
        : wrong.length === 1
          ? (() => {
              const r = wrong[0];
              const p = rangePosition(r.range, r.actual);
              if (p === "high") return `当前 ${r.dep} 是 ${r.actual}，比 ${r.mod} 支持的上限还新：换成满足 ${formatRange(r.range)} 的旧版本（是降级，不是升级）`;
              if (p === "low") return `当前 ${r.dep} 是 ${r.actual}，低于 ${r.mod} 要求的 ${formatRange(r.range)}：把 ${r.dep} 换成满足 ${formatRange(r.range)} 的版本`;
              return maskedVer(r)
                ? `当前 ${r.dep} 是 ${r.actual}，与 ${r.mod} 要求的 ${formatRange(r.range)} 不一致（日志里的版本号被脱敏成占位符）：在 ${r.dep} 发布页选与当前 Minecraft、加载器对应且能和 ${r.mod} 配套的版本，或换用与当前 ${r.dep} 匹配的 ${r.mod} 版本`
                : `把 ${r.dep} 换成满足 ${formatRange(r.range)} 的版本`;
            })()
          : `把 ${depIds.join("、")} 换成同时满足以上版本要求的版本，或者移除不兼容的模组`;
      const missDepIds = Array.from(new Set(missing.map((r) => r.dep)));
      return {
        fault: A([
          depIds.length === 1 ? `依赖 ${depIds[0]} 的版本不符合要求` : "多个依赖的版本不符合要求",
          missDepIds.length ? `，且缺少 ${missDepIds.join("、")}` : "",
        ]).join(""),
        evidence: A([
          ...wrong.map((r) => `${r.mod} 需要 ${fmt(r)}，当前是 ${r.actual}`),
          ...missing.map((r) => `${r.mod} 需要 ${fmt(r)}，当前没有安装`),
        ]).join("；"),
        steps: A([
          fixStep,
          mcW ? "不想改整个实例的版本，就移除这些模组，或找支持当前 Minecraft 的替代品" : "",
          ...missing.map((r) => `安装 ${r.dep}${r.range ? `，版本要${formatRange(r.range)}` : ""}`),
        ]),
        notes: [e.logHasModsToml ? "仅修改 mods.toml 或配置文件中的版本号无法解决问题。模组代码仍按旧版本编译，加载后仍会崩溃" : "仅修改配置文件里的版本号无法解决问题。模组代码仍按旧版本编译，加载后仍会崩溃"],
      };
    }
    const uniqMissing = missing.filter((r, i, arr) => (
      arr.findIndex((x) => x.mod === r.mod && x.dep === r.dep && x.range === r.range) === i
    ));
    const needers = Array.from(new Set(uniqMissing.map((r) => r.mod)));
    const depIds = Array.from(new Set(uniqMissing.map((r) => r.dep)));
    return {
      fault: depIds.length === 1 ? "缺少前置模组" : "缺少多个前置模组",
      evidence: uniqMissing
        .map((r) => `${r.mod} 需要 ${fmt(r)}，但当前没有安装`)
        .join("；"),
      steps: A([
        ...uniqMissing.map((r) => {
          if (!r.range) return `安装 ${r.dep}（它跟 ${r.mod} 一起用，选 ${r.mod} 发布页上标着配套的那个版本）`;
          if (/\*/.test(String(r.range))) {
            return `安装 ${r.dep}（日志里版本号被脱敏成 **.**.**.**，选支持当前 Minecraft ${e.mcVersion || e.gameVersion || ""} 和模组加载器的版本即可）`.replace(/ +和模组加载器/, " 和模组加载器");
          }
          return `安装 ${fmt(r)}`;
        }),
        ...(needers.length > 1 && depIds.length > 1
          ? [`如果同一个前置有多个版本要求，要选同时满足这些要求的版本`]
          : []),
        needers.length === 1 ? `不需要 ${needers[0]} 的话，可以把它移除` : "不需要其中相关模组的话，可以把它移除",
        "安装完成后重新启动游戏，不要仅修改配置文件中的版本号",
      ]),
      notes: e.fmRaw ? [`日志原文：${e.fmRaw}`] : [],
    };
  }

  if (e.type === "jvm_instrument") {
    return {
      fault: "JVM 运行时注入失败（ByteBuddy attach 连不上目标 JVM）",
      evidence: A([
        e.jvmAttachError ? `IllegalStateException: ${e.jvmAttachError}` : "IllegalStateException: Error during attachment",
        e.jvmTargetError ? `；${e.jvmTargetError}` : "",
        e.jvmAttachCaller ? `；调用方 ${e.jvmAttachCaller} 在静态初始化里加载注入工具` : "",
      ]).join(""),
      steps: A([
        "先移除最近安装或更新的预加载 / 优化 / 注入类模组，它们会在启动时用 ByteBuddy attach 到当前 JVM",
        e.jvmAttachCaller ? `重点看日志里的调用方 ${e.jvmAttachCaller} 属于哪个模组，更新到支持当前 Java 与加载器的版本` : "核对日志里的调用方属于哪个模组，更新或暂时移除它",
        "确认启动参数里没有重复或不兼容的 javaagent，只保留启动器默认参数",
        "换用启动器自带的完整 Java 运行时再试，仍然失败就附完整日志反馈",
      ]),
      notes: ["这是 JVM 运行时注入（attach）没连上目标 JVM，不是模组缺前置或内存不足"],
    };
  }

  if (e.type === "multi_server") {
    const mod = e.multiServerMod || "";
    return {
      fault: `重复启动服务器（Multiple servers running at once）${mod ? `：${mod}` : ""}`,
      evidence: A([
        `IllegalStateException: ${e.multiServerRaw || "Multiple servers running at once is not supported!"}`,
        e.multiServerDetail ? `；${e.multiServerDetail}` : "",
        e.multiServerJar ? `（${e.multiServerJar}）` : "",
      ]).join(""),
      steps: A([
        "先完全退出当前存档/服务器，确认没有另一个世界或服务器还在运行，再重新启动游戏",
        "不要在同一个游戏进程里连续开关两个世界/服务器；出现卡住时直接强制关闭进程再开",
        mod ? `更新或暂时移除 ${mod}，它会在服务器启动时登记配置，重复调用就会报 Multiple servers running at once` : "更新或移除日志里点名的服务端配置模组，再重新启动",
        "备份存档后再测试是否只在快速切换世界或服务器时出现",
      ]),
      notes: ["这是同一进程里重复启动服务器导致的保护性报错，不是缺前置或内存问题"],
    };
  }

  if (e.type === "nosuch_element") {
    return {
      fault: e.noSuchTrimFrame ? `物品纹饰渲染取值为空（${e.noSuchTrimFrame.split("(")[0]}）` : "Optional 取值为空（NoSuchElementException）",
      evidence: A([
        e.noSuchRaw || "java.util.NoSuchElementException: No value present",
        e.noSuchOptFrame ? `；${e.noSuchOptFrame} 在 Optional 里取值为空时抛出` : "",
        e.noSuchTrimFrame ? `，调用链经过 ${e.noSuchTrimFrame}` : "",
        e.noSuchModFrame ? `，渲染调用方 ${e.noSuchModFrame}` : "",
      ]).join(""),
      steps: A([
        e.noSuchMod ? `先更新或暂时移除调用渲染的模组 ${e.noSuchMod}，再进游戏查看是否还触发` : "先更新或暂时移除负责渲染这个物品提示的模组，再进游戏测试",
        "若刚更新过 Minecraft 或物品/盔甲纹饰相关模组，换回支持当前版本的构建",
        "检查材料/纹饰数据包是否完整，先移出最近加入的数据包或资源包再试",
        "问题出在渲染时查表为空，不是实体损坏或内存不足",
      ]),
      notes: ["这是 Optional 查不到数据时抛出的 NoSuchElementException，不是缺前置或内存问题"],
    };
  }

  if (e.type === "recipe_parse") {
    const mod = e.recipeMod || "相关模组";
    return {
      fault: `配方 JSON 解析失败（${mod}）`,
      evidence: A([
        e.recipeId ? `解析配方 ${e.recipeId} 时失败` : "日志出现配方 JSON 解析失败",
        e.recipeFile ? `（${e.recipeFile}）` : "",
        e.recipeError ? `：${e.recipeError}` : "",
        "；JSON 语法或引用的注册项不完整，配方加载被跳过",
      ]).join(""),
      steps: A([
        e.recipeFile ? `先备份并检查 ${e.recipeFile} 对应的配方文件，修正 JSON 语法或更新提供它的模组` : `检查 ${mod} 的配方 JSON 文件，修正语法错误`,
        `把 ${mod} 更新到与当前 Minecraft 版本匹配的构建，或暂时移出它对比启动`,
        "如果同时有多个模组报配方解析错误，先逐个移出最近更新的模组定位来源",
        "确认数据包和模组版本一致，别混用不同游戏版本的文件",
      ]),
      notes: ["这类报错只是部分配方被跳过；如果游戏还能启动，先按报错里的模组更新即可"],
    };
  }

  if (e.type === "render_blur") {
    return {
      fault: "屏幕渲染重复模糊（Can only blur once per frame）",
      evidence: A([
        "IllegalStateException: Can only blur once per frame",
        e.shaderpackName ? `；此前日志报 Failed to load the shaderpack "${e.shaderpackName}"` : "",
        e.shaderpackName ? `，光影包 ${e.shaderpackName} 加载失败后 Iris 退回普通渲染` : "",
        e.renderBlurCaller ? `；崩溃界面在 ${e.renderBlurCaller}` : "",
      ]).join(""),
      steps: A([
        e.shaderpackName ? `先到启动器的 shaderpacks 文件夹把 ${e.shaderpackName} 移出或改名（这个光影包加载失败后才触发了模糊界面）` : "先把 shaderpacks 里正在用的光影包移出，或先关闭光影再启动",
        "更新 Iris / Oculus 到支持当前 Minecraft 版本的构建，再重新选择光影",
        "如果只是切换光影时出问题，重启游戏后进入视频设置重新选一个光影包",
        "确认没有同时装多个光影/渲染模组，并把客户端渲染类模组更新到同一游戏版本",
      ]),
      notes: ["这是光影包加载失败后界面重复调用全屏模糊触发的渲染异常，不是存档或实体问题"],
    };
  }

  if (e.type === "imgui_assert") {
    return {
      fault: "ImGui 字体图集构建断言失败",
      evidence: A([
        `Dear ImGui Assertion Failed${e.imguiAssertion ? `: ${e.imguiAssertion}` : ""}`,
        e.imguiCaller ? `；调用栈定位到 ${e.imguiCaller}.${e.imguiMethod || "<unknown>"}` : "；日志没有识别到具体调用方",
        e.imguiSource ? `；断言位置 ${e.imguiSource}` : "",
      ]).join(""),
      steps: A([
        e.imguiCaller ? `更新或回退调用 ${e.imguiCaller} 的模组，再用副本实例验证` : "更新或回退最近新增的界面 / 字体模组，再用副本实例验证",
        "暂时关闭自定义字体、字体资源包或相关界面扩展，确认是否由字体图集构建触发",
        e.logHasLatestLog
          ? "若仍复现，提交完整断言位置、调用栈、模组版本和 latest.log 给对应模组作者"
          : "若仍复现，提交完整断言位置、调用栈、模组版本和完整启动日志给对应模组作者",
      ]),
      notes: ["Mixin WARN 中的可选目标 ClassNotFoundException 不等于缺少 Sodium 或 Embeddium 前置"],
    };
  }

  if (e.type === "config_parse") {
    const file = e.configFile ? e.configFile.split(/[\\/]/).pop() : "";
    const who = e.configMod ? `（${e.configMod}）` : "";
    const isJson = /\.json$/i.test(file);
    const isJsonError = /JsonSyntaxException|JsonParseException|MalformedJsonException|Expected BEGIN_/i.test(e.configError || "");
    const jsonFailure = isJson || (!file && isJsonError);
    if (e.configKind === "resourcepack") {
      return {
        fault: `资源包读取失败（${file}）`,
        evidence: `${file} 的资源包元数据无法读取：${e.configError || "MalformedJsonException"}`,
        steps: [
          `检查 ${file} 对应的资源包或模组；若可单独停用，暂时停用后重试`,
          "核对资源包及其来源是否支持当前 Minecraft 版本，优先选择兼容版本",
          "需要检查文件时，备份后查看资源包 JSON 元数据的格式和版本字段",
          "资源包报错可能只影响该包；若游戏仍崩溃，请查看同一时间的崩溃报告",
        ],
        notes: ["资源包元数据报错不一定导致游戏崩溃"],
      };
    }
    if (e.configFile === "版本 JSON" || /^版本 JSON/.test(e.configFile || "")) {
      const field = /pack_version/i.test(e.configPath || "") ? "pack_version" : /pack_format/i.test(e.configPath || "") ? "pack_format" : "pack_version / pack_format";
      return {
        fault: `版本 JSON 字段类型不对（${field}）`,
        evidence: A([
          `Fabric Loader 启动时读版本 JSON 失败：${e.configError || "JsonSyntaxException"}`,
          e.configPath ? `（path ${e.configPath}）` : "",
          `：${field} 应该是数字，现在被写成了对象/字符串；日志停在 MinecraftGameProvider.locateGame，游戏还没加载`,
        ]).join(""),
        steps: [
          "先备份实例和存档，再通过启动器另建或重新安装对应版本，检查版本 JSON（version.json）",
          `如果自己改过 version.json，参照同版本的正常文件核对 ${field} 的类型和取值`,
          "整合包/第三方启动器导入的版本，重新用官方 FCL 安装一次该版本",
          "确认没有别的启动器往同一个 .minecraft/versions 里写过同名版本目录",
        ],
        notes: [
          "这是启动器/版本元数据里的 JSON 字段类型写错了，和模组、Java 参数无关；移除模组无效",
          "字段含义和类型以对应版本的元数据格式为准",
        ],
      };
    }
    return {
      fault: file ? `配置文件解析失败（${file}）` : "配置文件解析失败",
      evidence: A([
        file ? `${file} 无法解析${e.configError ? `：${e.configError}` : ""}${who}` : "",
        !file && e.configMod ? `模组 ${e.configMod} 的配置解析失败${e.configError ? `：${e.configError}` : ""}` : "",
        !file && !e.configMod && e.configError ? `配置解析错误：${e.configError}` : "",
      ]).join("；") || "日志出现配置解析异常",
      steps: A([
        file ? `先备份 ${file}，再核对文件来源及报错位置；若属于可重新生成的配置，可移出后重启验证` : jsonFailure ? "根据异常栈和报错前后的日志定位实际读取的 JSON 来源，再备份对应文件" : "查看完整异常栈，确认正在解析的文件，再备份对应配置",
        e.configMod && e.configMod !== "Forge"
          ? `重点检查 ${e.configMod} 的配置文件`
          : jsonFailure
            ? `重点检查 ${file || "报错的 JSON"} 最近是否被编辑或合并过`
            : file
              ? `重点检查 ${file} 与最近改过的配置文件`
              : "重点检查最近改过的配置文件",
        jsonFailure ? "按报错行列和字段路径核对 JSON 结构，不要默认去改 TOML" : "按报错位置修改配置文件里的键名、引号或不可见字符，保存为 UTF-8 后再启动",
        "整合包用户重新校验/解压配置",
      ]),
      notes: [jsonFailure ? "JSON 的引号/括号/逗号要成对，保存为 UTF-8" : "TOML 的键名/括号要符合语法，键名不能含不可见字符，保存为 UTF-8"],
    };
  }

  if (e.type === "session_lock") {
    if (e.sessionLockInvalid) {
      return {
        fault: "存档会话已关闭（Lock is no longer valid）",
        evidence: A([
          "IllegalStateException: Lock is no longer valid",
          e.sessionLockCall ? `；栈里 ${e.sessionLockCall}` : "",
          e.sessionLockBackup ? "，说明这个存档会话已经被关闭，界面还在拿它做备份" : e.sessionLockServer ? "，说明这个存档会话已经被关闭，游戏又拿它开集成服务器" : "，说明这个存档会话已经被关闭，游戏还在继续使用它",
        ]).join(""),
        steps: [
          "完全退出游戏（清掉后台进程）后重新启动，再进这个存档",
          "确认没有同时开两个游戏实例 / 两台设备共用同一个存档目录",
          "反复出现就先备份存档，再删除存档目录里的锁文件",
          "不要把存档放在会自动同步的网盘目录里，锁文件容易被抢",
        ],
        notes: ["这是存档会话锁失效，不是模组冲突，移除模组通常无效"],
      };
    }
    const lockName = e.sessionLock || "锁文件";
    return {
      fault: e.logHasSessionLock ? `存档被 ${lockName} 占用（另一个游戏进程未退出）` : "存档被另一个游戏进程占用（会话锁校验失败）",
      evidence: `日志出现 Failed to check session lock, aborting；存档目录被另一个进程占用，或没有写权限${e.sessionLock ? `（涉及 ${e.sessionLock}）` : ""}`,
      steps: e.logHasSessionLock
        ? [
            "先关闭所有正在运行的游戏 / 启动器实例，包括后台进程",
            `确认没有游戏在跑后，删除存档目录里的${e.sessionLock ? ` ${e.sessionLock}` : "锁文件"}，再启动`,
            `如果${e.sessionLock ? ` ${e.sessionLock}` : "锁文件"}反复出现，检查存储权限 / 空间，或把存档复制到新目录`,
            `不要删除整个存档，仅删除${e.sessionLock ? ` ${e.sessionLock}` : "这个锁文件"}`,
          ]
        : [
            "先关闭所有正在运行的游戏 / 启动器实例，包括后台进程",
            `确认没有游戏在跑后，删除存档目录里的${e.sessionLock ? ` ${e.sessionLock}` : "锁文件（session lock 文件）"}再启动`,
            "如果反复出现，检查存储权限 / 空间，或把存档复制到新目录",
            `不要删除整个存档，仅删除${e.sessionLock ? ` ${e.sessionLock}` : "锁文件"}`,
          ],
    };
  }

  if (e.type === "auth_cert") {
    const expiry = e.certExpiry ? `（证书 NotAfter: ${e.certExpiry}）` : "";
    return {
      fault: "账号认证证书过期 / 校验失败",
      evidence: `PKIX path validation failed / CertificateExpiredException${expiry}`,
      steps: [
        "先校准设备和系统时间（打开自动同步网络时间）",
        "更新系统根证书 / 启动器；外置登录检查皮肤站证书",
        "换用启动器内置账号登录，或重新登录刷新令牌",
        "不要关闭证书校验来“修复”，那样只是绕过问题",
      ],
    };
  }

  if (e.type === "oshi_ffm") {
    if (e.oshiPatcher) {
      return {
        fault: "启动器 MioLibPatcher 的 OSHI 补丁类缺失，系统信息读取失败",
        evidence: `MioLibPatcher 修补 OSHI 时找不到 ${e.oshiStub || "OshiLibcFunctionsStub"}（ClassNotFoundException）`,
        steps: [
          "把启动器（Zalith / MioLibPatcher）更新到最新版",
          "重新安装启动器内置的 MioLibPatcher.jar，或换用不带该补丁的启动器版本",
          "换一个完整的、大版本不低于日志要求的 Java 运行时作为兜底",
          "OSHI 只影响系统信息，若游戏本身能启动可暂时忽略",
        ],
      };
    }
    return {
      fault: `OSHI 系统信息库缺少 libc 符号（${e.oshiSymbol || "setutxent"}）`,
      evidence: A([
        e.oshiSymbol ? `NoSuchElementException: Symbol not found: ${e.oshiSymbol}` : "",
        "OSHI 的 FFM 实现在当前 Android libc 里找不到该符号",
        "随后 oshi.software.os.linux.LinuxOperatingSystemFFM 初始化失败",
      ]).join("；"),
      steps: [
        "换一个完整的、大版本不低于日志要求的 Java 运行时（重新安装或换发行版）",
        "更新 FCL / 启动器；旧版系统信息库对新 Android 内核可能不兼容",
        "如果只是系统信息页报错、游戏能启动，可以暂时忽略",
        e.logHasLibcSo ? "不要按 JNA / libc.so.6 处理，这个错误在 OSHI 的 FFM 实现" : "不要按 JNA / 系统 libc 处理，这个错误在 OSHI 的 FFM 实现",
      ],
    };
  }

  if (e.type === "fabric_adapter_missing") {
    const who = e.modName || e.modId || "这个模组";
    const adapter = e.adapterName || "kotlin";
    const isKotlin = /^kotlin$/i.test(adapter);
    const provider = isKotlin
      ? (e.logHasFabricLanguageKotlin ? "Fabric Language Kotlin（fabric-language-kotlin）" : "Fabric Kotlin 语言适配器（Fabric Language Kotlin）")
      : `Fabric 的 ${adapter} 语言适配器`;
    return {
      fault: A([
        `${who} 需要的 ${adapter} 语言适配器没装，模组无法初始化`,
        e.modId && e.modId.toLowerCase() !== String(who).toLowerCase() ? `（${e.modId}）` : "",
      ]).join(""),
      evidence: A([
        `Could not find adapter '${adapter}' (mod ${e.modId || who}!)`,
        e.modJar ? `；对应文件 ${e.modJar}` : "",
        "；加载器在 setupMods 阶段解析入口点时因为找不到这个 adapter 而中止",
      ]).join(""),
      steps: A([
        `安装与当前 Minecraft / Fabric Loader 版本匹配的 ${provider}`,
        isKotlin
          ? "Fabric 实例装 Fabric 的 Kotlin 语言适配器，别装 Forge 版的 Kotlin for Forge（名字像但加载器不认）"
          : `Fabric 实例装 ${adapter} 对应的语言适配器，别装只支持 Forge 的版本`,
        `安装后重新启动；${who} 的入口点用 ${adapter} 写成，缺适配器时会直接报这个错`,
        `不需要 ${who} 的话，把它移出 mods 也能启动`,
      ]),
      notes: A([
        `这是缺少 ${adapter} 语言适配器，不是缺前置模组，也不是 Java 版本问题`,
      ]),
    };
  }

  if (e.type === "kotlin_provider") {
    const files = (e.kotlinFiles || []).map((f) => f.file).filter(Boolean);
    const providerRaw = e.provider || "kotlinforforge";
    const isKotlin = /^klf$|kotlin/i.test(providerRaw);
    const providerLabel = isKotlin ? `Kotlin for Forge（${providerRaw}）` : providerRaw;
    return {
      fault: `缺少语言提供器 ${providerLabel}，模组无法加载`,
      evidence: A([
        files.length
          ? `${files.slice(0, 2).join("、")}${files.length > 2 ? ` 等 ${files.length} 个文件` : ""} 需要 ${providerLabel}${e.providerVersion ? ` ${e.providerVersion} 或更高` : " 提供器"}`
          : `日志提示需要 ${providerLabel} 提供器`,
        "日志里的 language provider 没有加载成功，加载器在识别 jar 阶段就中止了",
      ]).join("；"),
      steps: [
        `安装与当前加载器 / 游戏版本匹配的 ${e.provider || "Kotlin for Forge"}`,
        "Forge 用 Kotlin for Forge，Fabric 用 Fabric Language Kotlin，请选择与当前加载器匹配的版本",
        e.logHasModsToml ? "安装完成后重新启动游戏；不要只改 mods.toml 里的依赖声明" : "安装完成后重新启动游戏；不要只改配置文件里的依赖声明",
      ],
    };
  }

  if (e.type === "bad_mod_file") {
    const loader = e.loaderName || "";
    const jars = e.badJars || [];
    const invalid = jars.filter((j) => j.kind === "invalid");
    const wrong = jars.filter((j) => j.kind === "wrongLoader");
    const deps = e.deps && e.deps.length ? e.deps : [];
    return {
      fault: A([
        "mods 文件夹里有加载不了的模组文件",
        jars.length ? `（${jars.map((j) => j.jar).join("、")}）` : "",
      ]).join(""),
      evidence: A([
        jars.slice(0, 3).map((j) =>
          j.kind === "wrongLoader"
            ? `File ${j.jar} is a ${j.actualLoader || "其他加载器"} mod and cannot be loaded（${loader || "当前实例"} 实例只认 ${loader || "自己加载器"} 的 jar）`
            : `${j.jar} 不是合法模组文件：${/Missing ModLoader/i.test(j.reason) ? "Missing ModLoader in file" : "is not a valid mod file"}`).join("；"),
        deps.length
          ? `；所以 ${deps.slice(0, 3).map((d) => `${d.id} 显示成 [MISSING]（${d.modId} 需要它）`).join("、")}`
          : "",
      ]).join(""),
      steps: A([
        ...invalid.slice(0, 3).map((j) => `把 ${j.jar} 从 mods 文件夹里删掉，再从模组发布页重新下载同一个模组的正式版 jar（这个文件多半下载不全或是网页存下来的假 jar）`),
        ...wrong.slice(0, 3).map((j) => `把 ${j.jar} 从 mods 文件夹里删掉，换成 ${loader || "当前加载器"} 版本的同一个模组（这是 ${j.actualLoader || "另一个加载器"} 的 jar，不能混装）`),
        invalid.length + wrong.length > 6 ? `日志里一共有 ${invalid.length + wrong.length} 个加载不了的 jar，先用上面的方法处理这 ${Math.min(3, invalid.length) + Math.min(3, wrong.length)} 个，剩下的在日志里搜“cannot be loaded”或“not a valid mod file”逐个找` : "",
        deps.length
          ? `确认上面这些模组换好后，再看日志里的 ${deps.map((d) => d.id).join("、")} 是否还需要单独安装；坏 jar 修好后通常就不用另装了`
          : "修好后重新启动游戏，看日志里是否还有别的前置缺失",
        e.logHasModsToml ? "别手动改 jar 里的 mods.toml 或只改版本号，文件不完整只能重新下载" : "别手动改 jar 里的元数据文件或只改版本号，文件不完整只能重新下载",
      ]),
      notes: [
        "日志里的“缺少前置模组”只是连带结果：前置本身在 mods 里，但那个 jar 加载不了，所以被当成没装",
      ],
    };
  }

  if (e.type === "missing_dep") {
    if (e.brokenMod) {
      const bm = e.brokenMod;
      const depTxt = e.deps && e.deps.length
        ? e.deps.slice(0, 3).map((d) => `${d.id}（${d.modId} 需要）`).join("、")
        : (e.depId || "前置");
      return {
        fault: `${bm.modName} 安装不完整（找不到自己的类），同时还缺前置 ${depTxt}`,
        evidence: A([
          `${bm.errorType || "NoClassDefFoundError"}: ${bm.modClass}（${bm.modName} 自己的类缺失，启动早期就崩了）`,
          `；另外日志还提示缺前置：${depTxt}`,
        ]).join(""),
        steps: A([
          `删掉 mods 里所有 ${bm.modName} 的 jar，重新下载与当前 Minecraft 版本对应的正式版（缺类多半是版本下错、下载不全或同时放了多个 jar）`,
          `再把缺的前置装上：${depTxt}`,
          "两个问题都会阻止启动，都处理完再启动游戏",
          e.logHasModsToml ? "不要只改 jar 里的版本号或 mods.toml，类不存在改配置也没用" : "不要只改 jar 里的版本号或元数据文件，类不存在改配置也没用",
        ]),
        notes: [`${bm.modName} 缺类会让游戏在读资源阶段直接崩，它比“缺前置”更靠前；日志末尾若有退出码 1，就是这个类缺失引起的`],
      };
    }
    // 同一份 Fabric 报错里除了缺前置，还可能给出“把某个已装模组换成另一版本”的依赖版本修正
    const depWrongRows = Array.isArray(e.depWrong) ? e.depWrong : [];
    const depWrongText = depWrongRows.length
      ? `另外日志提示 ${depWrongRows.slice(0, 2).map((r) => `${r.name}（${r.depId}）需要 ${r.depName} 的 ${r.range}，但当前是 ${r.actual}，版本不对`).join("；")}`
      : "";
    const depWrongSteps = [];
    for (const r of depWrongRows.slice(0, 2)) {
      if (depWrongSteps.some((x) => x.includes(`（${r.depId}）`))) continue;
      const rep = (Array.isArray(e.fixReplace) ? e.fixReplace : []).find((x) => x.id === r.depId);
      const from = (rep && rep.from) || r.actual;
      const want = (rep && rep.want) || r.range;
      depWrongSteps.push(`把 ${r.depName}（${r.depId}）从 ${from} 换成 ${want}（日志已给出可用版本，换完再启动）`);
    }
    const who = e.modName || e.modId;
    const lm = e.depLoaderMissing;
    if (lm) {
      const ids = lm.ids.map((x) => (x === "fabricloader" || x === "fabric_loader" ? "fabric-loader" : x)).join("、");
      const mods = lm.mods.join("、");
      const conn = e.connectorVersion ? `Sinytra Connector ${e.connectorVersion}` : "Sinytra Connector";
      if (e.depGameJarMissing) {
        const gm = e.depGameJarMissing;
        return {
          fault: `Minecraft 游戏本体没有加载：${gm.count} 处 ${ids} 依赖全被报成“未安装”`,
          evidence: A([
            `日志报告 ${gm.total} 处前置缺失，其中 ${gm.count} 处缺的是 ${ids}（游戏本体本身）`,
            `；随后日志里找不到游戏本体类 ${gm.className}`,
            "，说明客户端 jar 根本没被加载，不是缺前置，也不是 Fabric / NeoForge 模组混装",
          ]).join(""),
          steps: A([
            "这不是缺前置：在启动器里校验当前 Minecraft 版本，重新下载游戏本体（versions 下对应版本的 jar 和 json 要完整）",
            "检查实例的版本隔离和游戏目录有没有指错，别把别的实例的 versions / libraries 混着用",
            "用第三方启动器或自定义游戏目录时，确认启动的版本号和实际版本文件夹一致，修好后再启动游戏",
            "重新下载本体后仍报缺前置，再去补模组或检查加载器；不要为了这个报错去逐个安装模组前置",
          ]),
          notes: [
            `${ids} 是游戏本体：客户端 jar 没被加载时，所有模组对它的依赖都会显示 [MISSING]`,
            `日志里同时出现的 ${gm.className} 找不到，也是游戏本体没被加载的直接证据`,
          ],
        };
      }
      if (e.depLoaderIsFabric) {
        return {
          fault: `Fabric 版模组装进了 NeoForge 实例：${ids} 的依赖在 ${conn} 下全部变成“未安装”`,
          evidence: A([
            `日志报告 ${lm.total} 处前置缺失，其中 ${lm.count} 处缺的是 ${ids}（游戏本体和模组加载器本身，实例里明明装着）`,
            `，要求方包括 ${mods} 等`,
            "，实例通过 Connector 在 NeoForge 上跑 Fabric 模组，Connector 拿不到这些依赖的正确版本，于是逐个报 [MISSING]",
          ]).join(""),
          steps: A([
            `${conn} 没能把 ${ids} 的版本对上，这不是真的缺前置`,
            `先确认 NeoForge 的版本号是否落在这些模组要求的范围内（日志里 Expected range 一列写的就是要求），对不上就换成模组支持的 NeoForge 构建`,
            `仍不行时，把 Connector 更新到最新测试版，或换成日志里模组原生的 NeoForge 构建`,
            "拿不准是哪个模组时，先移出日志里列出的 Fabric 构建（在 mods 里找带 fabric 的 jar）对照测试",
            "不要为这个报错去“重装 minecraft 或 neoforge”，也不要逐个装前置，它们都在",
          ]),
          notes: [
            "这些 [MISSING] 是 Connector 的依赖解析结果，不是真实缺失",
          ],
        };
      }
      return {
        fault: `实例的 ${ids} 版本和模组要求对不上，日志把 ${ids} 报成“未安装”`,
        evidence: A([
          `日志报告 ${lm.total} 处前置缺失，其中 ${lm.count} 处缺的是 ${ids}（本体/加载器，实例里装着）`,
          `，要求方包括 ${mods} 等，说明是版本区间对不上而不是缺模组`,
        ]).join(""),
        steps: A([
          `不是真的缺前置：先核对日志里 ${ids} 的 Expected range 和实例实际版本`,
          "把 NeoForge / Forge 换成落在要求区间内的版本，或换用支持当前版本的模组构建",
          "不要为了这个报错重装游戏本体或逐个安装前置",
        ]),
        notes: [],
      };
    }
    if (e.deps && (e.deps.length > 1 || e.quiltWrongLoader)) {
      // Quilt Loader 的缺失前置报告格式与 Fabric 不同，且常伴随 resource loader 求解失败；
      // 单独给一套说明，避免步骤只说“装前置”而漏掉加载器本身的依赖
      if (e.quiltLoaderVersion) {
        const grouped = new Map();
        for (const d of e.deps) {
          const key = `${d.id}@@${String(d.range || "").trim()}`;
          if (!grouped.has(key)) grouped.set(key, { id: d.id, range: d.range, reqs: [], wrong: [] });
          const g = grouped.get(key);
          const req = d.name || d.modId || "未知模组";
          if (!g.reqs.includes(req)) g.reqs.push(req);
          for (const w of (d.wrong || [])) {
            if (w && (w.version || w.provider) && !g.wrong.some((x) => x.version === w.version && x.provider === w.provider)) {
              g.wrong.push(w);
            }
          }
        }
        const groups = Array.from(grouped.values());
        // 同一个依赖被多组请求时，合并成一条，避免证据里重复出现
        const merged = [];
        for (const g of groups) {
          const prev = merged.find((x) => x.id === g.id);
          const pushWrong = (dst, src) => {
            for (const w of src || []) {
              if (!dst.wrong.some((x) => x.version === w.version && x.provider === w.provider)) dst.wrong.push(w);
            }
          };
          if (prev) {
            if (!prev.ranges.includes(rangeText(g.range))) prev.ranges.push(rangeText(g.range));
            for (const r of g.reqs) if (!prev.reqs.includes(r)) prev.reqs.push(r);
            pushWrong(prev, g.wrong);
          } else merged.push({ id: g.id, ranges: [rangeText(g.range)], reqs: [...g.reqs], wrong: [...g.wrong] });
        }
        const wrongText = (g) => (g.wrong || [])
          .filter((w) => w.version || w.provider)
          .map((w) => `${w.version || "未知版本"}${w.provider ? `（${w.provider} 提供）` : ""}`)
          .join("、");
        const shown2 = merged.slice(0, 8).map((g) => {
          const wt = wrongText(g);
          return `${g.id}（${g.ranges.join(" / ")}，${g.reqs.join("、")} 需要${wt ? `；实际只有 ${wt}` : ""}）`;
        });
        const ids = Array.from(new Set(merged.map((g) => g.id)));
        const loaderIds = ids.filter((x) => /^(?:fabric|fabricloader|fabric_loader|quilt_loader|quilt_resource_loader|fabric-resource-loader-v0)$/i.test(x));
        const modIds = ids.filter((x) => !loaderIds.includes(x));
        const wrongGroups = merged.filter((g) => wrongText(g));
        const ql = e.quiltWrongLoader;
        const presentTxt = ql && ql.present && ql.present.length ? ql.present.slice(0, 6).join("、") : "";
        const modIdText = modIds.map((id) => {
          const g = merged.find((x) => x.id === id);
          return g && g.ranges.length ? `${id}（${g.ranges.join(" / ")}）` : id;
        }).join("、");
        const wrongSteps = wrongGroups.map((g) => {
          const providers = Array.from(new Set((g.wrong || []).map((w) => w.provider).filter(Boolean)));
          const prov = providers.length ? providers.join("、") : "当前加载器";
          const reqRange = g.ranges.join(" / ");
          const forFabricLoader = /^(?:fabricloader|fabric_loader)$/i.test(g.id);
          return forFabricLoader
            ? `日志里 ${g.id} 要求 ${reqRange}，但实际只有 ${wrongText(g)}：fabricloader 由加载器提供，不是 mods 里的普通 jar；把 ${prov} 换成满足 ${reqRange} 的版本（或直接用 Fabric Loader 启动这个 Fabric 整合包），必要时同时更新 Quilt/Fabric 版本`
            : `日志里 ${g.id} 要求 ${reqRange}，但实际只有 ${wrongText(g)}：把提供 ${g.id} 的 ${prov} 更新到满足 ${reqRange} 的版本，或换成兼容的构建`;
        });
        const faultTxt = ql
          ? `Quilt Loader 用错了加载器：${ql.loader} 整合包被 Quilt ${e.quiltLoaderVersion} 启动，前置全被判缺失`
          : wrongGroups.length
            ? `Quilt Loader 启动失败：缺少前置且有依赖版本不满足（${ids.slice(0, 4).join("、")}${ids.length > 4 ? " 等" : ""}）`
            : `Quilt Loader 启动失败：缺少多个前置（${ids.slice(0, 4).join("、")}${ids.length > 4 ? " 等" : ""}）`;
        return {
          fault: faultTxt,
          evidence: A([
            `Quilt Loader ${e.quiltLoaderVersion} 报告 ${e.deps.length} 处前置缺失：${shown2.join("；")}`,
            e.quiltMissingModule ? `；同段里还报 ${e.quiltMissingModule} 没有任何可用版本` : "",
            ql
              ? `；日志顶部 Mods 表里有 ${ql.neoCount} 个 NEO_FORGED、${ql.forgeCount} 个 FORGE 模组，却只有 ${ql.quiltCount} 个 QUILT/FABRIC 模组，Quilt Loader 只识别 QUILT/FABRIC 模组`
              : "",
            ql && presentTxt ? `；被报缺的 ${presentTxt} 等其实已经在 Mods 表里（NeoForge/Forge 格式），换回 ${ql.loader} 就能识别` : "",
          ]).join(""),
          steps: A([
            ql
              ? `这是 ${ql.loader} 整合包，却被 Quilt Loader ${e.quiltLoaderVersion} 启动；先在启动器里把实例加载器改回 ${ql.loader}（版本按整合包要求的范围选）`
              : "",
            ql
              ? `如果坚持用 Quilt，就要把 mods 里的 ${ql.neoCount + ql.forgeCount} 个 NeoForge/Forge 模组全部换成 Quilt/Fabric 版本（日志当前只认出 ${ql.quiltCount} 个 Quilt 模组）`
              : "",
            ql && presentTxt
              ? `日志说缺的 ${presentTxt} 等其实已经装在 mods 里，先别重复下载；换回 ${ql.loader} 后通常就不会再报缺`
              : "",
            !ql && modIdText ? `先把缺的模组前置装齐：${modIdText}` : "",
            ...wrongSteps,
            loaderIds.length && !wrongGroups.length
              ? `${loaderIds.join("、")} 是加载器 / Quilt 自带模块，不是普通模组：装模组前置没用，要换用支持 Quilt 的构建或把加载器切到满足要求的版本`
              : "",
            ql
              ? `改完后重新启动；仍报 Quilt Loader 失败，再打开完整 quilt_loader 崩溃报告看哪一条 Error 还在`
              : "所有模组和前置都要对应当前 Minecraft 版本，并选 Quilt / Fabric 可用的文件（其他加载器的文件装不进 Quilt 实例）；装完重新启动，仍然报 Quilt Loader 失败就打开完整 quilt_loader 崩溃报告看哪一条 Error 还在",
          ]),
          notes: A([
            ql ? `日志前面 Mods 表显示这是 ${ql.loader} 整合包；Quilt Loader 启动时把 NeoForge/Forge 模组当成没装，才会一连串报前置缺失` : "",
            wrongGroups.length ? "fabricloader 这类加载器依赖由 Fabric/Quilt 加载器本身提供，不在 mods 文件夹里另装" : "",
            "这是前置依赖缺失导致 Quilt Loader 在 SOLVE 阶段就失败，不是 Java 或内存问题",
          ]),
        };
      }
      // 按（依赖 + 区间）分组，同一组里列出所有请求方，避免重复与错配归属
      const groups = new Map();
      for (const d of e.deps) {
        const key = `${d.id}@@${String(d.range || "").trim()}`;
        if (!groups.has(key)) groups.set(key, { id: d.id, range: d.range, reqs: [] });
        const g = groups.get(key);
        const req = d.name || d.modId || "未知模组";
        if (!g.reqs.includes(req)) g.reqs.push(req);
      }
      const grouped = Array.from(groups.values());
      const shown = grouped.slice(0, 6).map((g) => {
        const reqs = g.reqs.length > 4 ? `${g.reqs.slice(0, 4).join("、")} 等 ${g.reqs.length} 个模组` : g.reqs.join("、");
        return `${g.id}（${rangeText(g.range)}，${reqs} 需要）`;
      });
      const more = grouped.length > shown.length ? ` 等 ${grouped.length} 组` : "";
      const ids = Array.from(new Set(grouped.map((g) => g.id)));
      // 同一份日志里 Fix 段会给出确切要装的版本（如“安装 sodium，0.9.3+mc26.3 版本”），有就用它
      const fixMap = new Map();
      for (const f of (Array.isArray(e.fixAdd) ? e.fixAdd : [])) {
        const fm = String(f).match(/^([\w.-]+)\s+(.+)$/);
        if (fm) fixMap.set(fm[1], f);
      }
      for (const id of ids) if (!fixMap.has(id)) fixMap.set(id, id);
      const hasFixAdd = fixMap.size > 0 && (Array.isArray(e.fixAdd) && e.fixAdd.length > 0);
      const fixTxt = Array.from(fixMap.values()).join("、");
      const maskedFix = /\*\*|\{MINECRAFT/.test(fixTxt);
      const maskedFixNote = maskedFix ? "（日志里版本号被脱敏成占位符，按当前 Minecraft 和加载器选满足要求的最新版）" : "";
      const mcMis = Array.isArray(e.mcMismatch) && e.mcMismatch.length
        ? `另外日志提示 ${e.mcMismatch.slice(0, 2).map((r) => `${r.name} 需要 Minecraft ${r.range}，当前 ${r.actual}`).join("；")}`
        : "";
      const jr = (e.javaReqs || []).filter((r) => r.range);
      const javaTxt = jr.length
        ? `${jr[0].name || jr[0].id} 需要 Java ${String(jr[0].range).replace(/^\[|[,)]$/g, "").split(",")[0].replace(/^>=\s*/, "")} 及以上`
        : "";
      const rm = e.replaceMod;
      const rmWant = rm && rm.want ? rm.want.replace(/^任意\s*/, "") : "";
      const rmText = rm
        ? `另外 ${rm.name || rm.id} ${rm.version || ""} 与 ${rm.peer}${rm.peerRange ? ` ${rm.peerRange}` : ""} 不兼容${rm.installedPeer ? `（已装 ${rm.installedPeer}）` : ""}，需要换成${rmWant ? ` ${rmWant}` : "兼容版本"}`
        : "";
      return {
        fault: depWrongRows.length ? "缺少多个前置模组，且有依赖版本不对" : "缺少多个前置模组",
        evidence: A([
          `日志列出 ${e.deps.length} 处前置缺失：${shown.join("；")}${more}`,
          javaTxt ? `；另外 ${javaTxt}` : "",
          mcMis,
          rmText,
          depWrongText,
        ]).join("；"),
        steps: A([
          `一次装齐：${fixTxt}${maskedFixNote}`,
          hasFixAdd
            ? `在 ${ids.join("、")} 的发布页按日志“Fix/确定了一种可能的解决方法”给出的版本（${fixTxt}）选文件${maskedFix ? "（日志里版本号被脱敏成占位符，选满足要求的最新版）" : ""}，注意加载器要和当前实例一致，再重新启动游戏`
            : `在 ${ids.join("、")} 的发布页选与当前 Minecraft、加载器匹配的版本，装完重新启动游戏`,
          rm ? `把 ${rm.name || rm.id} 换成与 ${rm.peer} 兼容的${rmWant ? ` ${rmWant}` : "版本"}（日志已给出替换建议）` : "",
          ...depWrongSteps,
          javaTxt ? `先把 Java 换成 ${javaTxt.replace(/^.*?需要 Java\s*/, "")}；这一条不解决，只装前置也起不来` : "",
          mcMis ? `另外把游戏版本或需要更高版本的模组换成互相匹配的构建（${e.mcMismatch.slice(0, 2).map((r) => `${r.name} 要 ${r.range}`).join("、")}）` : "",
        ]),
      };
    }
    if (e.apiDepOwner && e.type === "missing_dep") {
      const who2 = e.apiDepOwner;
      const host = e.apiDepHost ? `${e.apiDepHost}.${e.apiDepMethod}` : "游戏启动流程";
      const mc = e.gameVersion || e.mcVersion || "";
      const jarName = typeof e.depPresent === "string" ? e.depPresent : "";
      const shader = who2 === "iris" || who2 === "oculus";
      return {
        fault: e.depPresent
          ? `${shader ? "光影模组" : who2} 需要的 ${e.depId} 版本 / 加载器不对（找不到类 ${e.missingClass.split(".").pop()}）`
          : `${shader ? "光影模组" : who2} 缺少 ${e.depId}，启动即崩`,
        evidence: A([
          `${who2}${e.apiDepMixin && e.apiDepMixin !== who2 ? ` 的 ${e.apiDepMixin}` : ""} 在 ${host} 里引用了 ${e.depId} 的 API 类 ${e.missingClass}`,
          e.depPresent
            ? `，日志里${jarName ? `有 ${jarName}` : `加载了 ${e.depId}`}，但这个构建没提供该类（版本太旧或加载器不对），NoClassDefFoundError 终止启动`
            : `，实例里没有装 ${e.depId}，所以 NoClassDefFoundError 直接终止启动`,
        ]).join(""),
        steps: e.depPresent
          ? A([
              mc ? `把 ${e.depId}${jarName ? `（现在是 ${jarName}）` : ""}换成 ${mc} 对应加载器的最新构建` : `把 ${e.depId}${jarName ? `（现在是 ${jarName}）` : ""}换成与当前游戏版本、加载器匹配的最新构建`,
              jarName && /fabric/i.test(jarName) ? "Fabric 版不能直接塞进 Forge / NeoForge 实例，要用该加载器的官方构建" : `版本要跟上 ${who2}，不能只升 ${who2} 不升 ${e.depId}`,
              `换完仍报同一个类，就把 ${who2} 也换成与 ${e.depId} 匹配的版本`,
            ])
          : A([
              mc ? `安装 ${mc} 对应的 ${e.depId} 构建，加载器和版本都要对上` : `安装与当前游戏版本、加载器都匹配的 ${e.depId} 构建`,
              `${e.depId} 只支持别的加载器时，换用等效的渲染模组（如 Embeddium + Oculus），别两个一起装`,
              `不需要 ${who2} 的话，移除 ${who2} 也能启动`,
            ]),
        notes: ["这是缺依赖导致的类找不到，不是 Java 或内存问题"],
      };
    }
    // 上传脱敏把版本盖成 **.**.**.**：只保留“要装这个前置”，不把“遮挡”当成版本号念出来
    const masked = /\*|\{MINECRAFT_USERNAME\}/.test(String(e.depRange || "")) || /\*|\{MINECRAFT_USERNAME\}/.test(String(e.depActual || ""));
    const fixSelf = (Array.isArray(e.fixAdd) ? e.fixAdd : []).find((f) => String(f).startsWith(`${e.depId} `));
    const depTitle = e.depId === "fabric-api"
      ? (e.logHasFabricApi ? "fabric-api" : "Fabric API")
      : e.depId;
    const range = !masked && e.depRange && !/^(?:\*|任意(?:版本)?|any(?: version)?)$/i.test(e.depRange.trim())
      ? formatRange(e.depRange) : "";
    const ver = range ? ` ${range}` : "";
    const needWord = masked && e.depRange
      ? "（日志里要求的版本号被脱敏，原文是大于等于该版本；按当前 Minecraft 和加载器选对应版本即可）"
      : "";    // 同一份 Fix 里还要求更高 Java / 换 Minecraft 版本时，必须一起说出来，否则用户只装前置仍起不来
    const jr = (e.javaReqs || []).filter((r) => r.range);
    const javaTxt = jr.length
      ? `${jr.length > 3 ? `${jr.slice(0, 3).map((r) => r.name).join("、")} 等 ${jr.length} 个模组` : jr.map((r) => r.name).join("、")} 需要 Java ${String(jr[0].range).replace(/^\[|[,)]$/g, "").split(",")[0].replace(/^>=\s*/, "至少 ")} 及以上，当前是 Java ${cleanVersion(jr[0].actual)}`
      : "";
    // 同一个模组在日志里会重复出现（Fix 段 + 更多信息段），按 id+range 去重
    const mcUniq = Array.isArray(e.mcMismatch)
      ? Array.from(new Map(e.mcMismatch.map((r) => [`${r.id}@@${r.range}`, r])).values())
      : [];
    const mcMis = mcUniq.length
      ? `${mcUniq.slice(0, 2).map((r) => `${r.name} 需要 Minecraft ${r.range}，当前 ${r.actual}`).join("；")}`
      : "";
    const extra = A([javaTxt, mcMis]).join("；");
    return {
      fault: A([
        "缺少前置模组",
        depWrongRows.length ? "，且有依赖版本不对" : "",
        extra
          ? `（另有 ${A([
              jr.length ? `Java 要 ${String(jr[0].range).replace(/^\[|[,)]$/g, "").split(",")[0].replace(/^>=\s*/, "")} 及以上` : "",
              mcUniq.length ? `${Array.from(new Set(mcUniq.map((r) => r.name))).join("、")} 与当前 Minecraft 版本不匹配` : "",
            ]).filter(Boolean).join("，")}）`
          : "",
      ]).join(""),
      evidence: A([
        e.fmRaw ? `日志原文：${e.fmRaw}` : "",
        who
          ? e.depActual
            ? `模组 ${who} 需要 ${e.depId}${ver}，当前是 ${e.depActual}，版本不对`
            : `模组 ${who} 需要 ${e.depId === "fabric-api" ? (e.sawFabricApi ? "Fabric API(fabric-api)" : "Fabric API(fabric api)") : e.depId}${ver}${needWord}，但当前没有安装${e.missingClass ? `（缺少类 ${e.missingClass}）` : ""}`
          : A([
              `缺少前置模组 ${e.depId}${ver}`,
              e.modClass ? `，${e.modClass} 在启动时抛出 "not present, not yet loaded or too old"` : "",
              e.modJar ? `（${e.modJar}）` : "",
              e.modClass ? "，Forge 直接 Unable to launch" : "",
            ]).join(""),
        extra ? `；另外日志还要求：${extra}` : "",
        depWrongText ? `；${depWrongText}` : "",
      ]).join(""),
      steps: A([
        jr.length ? `先把 Java 换成 ${jr[0].range.replace(/^\[|[,)]$/g, "").split(",")[0].replace(/^>=\s*/, "")} 及以上版本；这一条不解决，只装前置也起不来` : "",
        masked
          ? `安装 ${depTitle}，版本要跟上 ${who || "请求它的模组"}（日志里被遮挡，直接看 ${depTitle} 发布页上与当前 Minecraft、加载器对应的那一版）`
          : !masked && fixSelf
            ? `按日志 Fix 建议安装 ${fixSelf}（${depTitle} 放在 mods 里，版本需匹配当前 Minecraft 和加载器）`
            : ver ? `在 ${depTitle} 的发布页选择 ${range.replace(/\s*版本$/, "")}、且支持当前 Minecraft 和模组加载器的版本` : `在 ${depTitle} 的发布页选择支持当前 Minecraft 和模组加载器的版本`,
        mcUniq.length
          ? `${mcUniq.map((r) => `把 ${r.name} 换成支持 Minecraft ${r.actual} 的构建（日志里它需要 ${r.range}）`).join("；")}，或把游戏降到对应范围内再用`
          : "",
        who || mcUniq.length
          ? `不需要这些模组的话，可以一起移除：${Array.from(new Set([who, ...mcUniq.map((r) => r.name)].filter(Boolean))).join("、")}`
          : "",
        ...depWrongSteps,
        extra || depWrongRows.length ? "以上几条要一起改完再启动，Fabric 会一次性拒绝" : "",
      ]),
    };
  }

  if (e.type === "keymapping_npe") {
    const mod = e.keyModName || e.keyModId || "这个模组";
    return {
      fault: `${mod} 的按键处理器在未连接服务器时发送网络包，触发空指针崩溃`,
      evidence: A([
        "崩溃报告里是 NullPointerException：Cannot invoke \"net.minecraft.client.multiplayer.ClientPacketListener.m_104910_()\"",
        " because the return value of \"net.minecraft.client.Minecraft.m_91403_()\" is null",
        "；也就是 Minecraft.getInstance().getConnection() 为 null，游戏还没连上世界",
        e.keyModClass ? `；调用它的模组类是 ${e.keyModClass}.${e.keyModMethod || ""}` : "",
        "，由 net.minecraft.client.KeyMapping 的按键回调触发",
      ]).join(""),
      steps: A([
        `先把 ${mod} 的 jar 从 mods 移出去启动，确认不进世界时按这个键不会再崩`,
        "如果是在主菜单 / 加载界面按了某个按键：进世界之后再按同一个键，看是否只在这个模组检查连接的地方崩",
        `把 ${mod} 更新到与当前 Minecraft / 加载器版本匹配的构建；更新后仍然崩就暂时不用它的快捷键`,
        "不要靠改 JVM 参数或 Java 版本解决，这不是内存或 Java 问题",
      ]),
      notes: [
        "崩溃发生在游戏连接为空时（例如主菜单），不是进世界后网络断开导致的",
      ],
    };
  }

  if (e.type === "suspected_mod") {
    // 崩溃报告里有时列了多个 Suspected Mod（被调用方 + 调用方）：
    // 栈中最外层的那个模组才是真正发起这次调用的调用方，
    // 例如 chapter-of-yuusha-3-core 的 MaidHaloGeckoLayer 调用 touhoulittlemaid 的 RenderUtils
    const frameOverride =
      e.frameMod &&
      e.frameMod !== e.modId &&
      (/^(?:architectury|forge|neoforge|eventbus|minecraft)$/i.test(e.modId) ||
        e.multiSuspected)
        ? e.frameMod
        : "";
    const mod = frameOverride || e.modId;
    const callee = frameOverride && e.frameModCallee && e.frameModCallee !== mod ? e.frameModCallee : "";
    // 事件分发库 / 加载器不可能是“被调用方”，它只是把事件派发给了真正的模组
    const calleeIsBus = !!callee && /^(?:architectury|forge|neoforge|eventbus|minecraft)$/i.test(callee);
    const callerCls = e.frameModClass ? e.frameModClass.split(".").slice(-2).join(".") : "";
    const calleeCls = e.frameModCalleeClass ? e.frameModCalleeClass.split(".").slice(-2).join(".") : "";
    const excMsg = e.exceptionMsg && e.exceptionMsg !== "null" ? e.exceptionMsg : "";
    const suspectList = (e.suspectMods || [])
      .map((x) => (x.name ? `${String(x.name).replace(/'/g, "’")}（${x.id}）` : x.id))
      .join("、");
    const excPart = e.exceptionType
      ? excMsg
        ? `；异常是 ${e.exceptionType}：${excMsg}`
        : `；异常是 ${e.exceptionType}，${e.exceptionType === "IndexOutOfBoundsException" ? "message 为空，通常是访问了空列表的下标" : "message 为空"}`
      : e.exceptionMsg && e.exceptionMsg !== "null"
        ? `；异常：${e.exceptionMsg}`
        : "";
    const rootPart =
      e.rootCause && e.rootCauseType && e.rootCauseType !== e.exceptionType ? `；Caused by: ${e.rootCause}` : "";
    return {
      fault: callee
        ? calleeIsBus
          ? `${mod} 在 ${callee} 事件派发中抛出 ${e.exceptionType || "异常"}，游戏崩溃`
          : `${mod} 调用 ${callee} 时抛出 ${e.exceptionType || "异常"}，游戏崩溃`
        : e.exceptionType
          ? `模组 ${mod} 崩溃：${e.exceptionType}${e.rootCauseMsg ? `（根本原因：${e.rootCauseMsg}）` : ""}`
          : `模组 ${mod} 崩溃`,
      evidence: A([
        frameOverride
          ? callee
            ? calleeIsBus
              ? `崩溃报告同时把 ${e.modName}（${e.modId}）和 ${mod} 列为 Suspected Mod；${callee} 只是事件分发，真正抛异常的是 ${mod} 的 ${callerCls ? `${callerCls} 方法` : "代码"}`
              : `崩溃报告同时把 ${e.modName}（${e.modId}）和 ${mod} 列为 Suspected Mod；崩溃栈里 ${mod}${callerCls ? ` 的 ${callerCls} 方法` : " 的代码"}调用了 ${callee}${calleeCls ? ` 的 ${calleeCls} 方法` : ""}，抛出异常`
            : e.multiSuspected
              ? `崩溃报告把 ${suspectList || e.modId} 列为 Suspected Mod；崩溃栈显示问题出在 ${mod}${callerCls ? ` 的 ${callerCls} 方法` : ""}`
              : `崩溃堆栈在 ${mod}；崩溃报告标为 Suspected Mod 的 ${e.modName} 只是事件分发`
          : `崩溃报告把它标为 Suspected Mod：${e.modName}（${e.modId} ${cleanVersion(e.modVersion)}）`,
        excPart,
        rootPart,
        e.mixinClass ? `，出问题的 Mixin 是 ${e.mixinClass}` : "",
        e.targetClass ? `，目标 ${e.targetClass}` : "",
      ]).join(""),
      steps: callee
        ? calleeIsBus
          ? [
              `先把 ${mod} 从 mods 移出去启动，确认游戏能正常进入`,
              `如果移除 ${mod} 后正常，说明是 ${mod} 自己初始化时抛了异常：到 ${mod} 的发布页核对 Minecraft / 加载器版本，换一个匹配的构建`,
              `同时把 ${callee} 更新到与当前 Minecraft / 加载器匹配的版本`,
              "不要只改 jar 名或版本号，崩溃发生在运行时",
            ]
          : [
              `先把 ${mod} 从 mods 移出去启动，确认游戏能正常进入`,
              `如果移除 ${mod} 后正常，说明是它和 ${callee} 的版本对不上：把两边都更新到与当前 Minecraft / 加载器匹配的最新构建`,
              `更新后仍然崩，就暂时不用 ${mod} 与 ${callee} 联动的功能`,
              "不要只改 jar 名或版本号，崩溃发生在运行时",
            ]
        : [
            `先把 ${mod} 从 mods 移出去启动，确认游戏能正常进入`,
            `如果移除 ${mod} 后正常，就到 ${mod} 的发布页选与当前 Minecraft / 加载器匹配的最新版本，并同时更新它的前置依赖`,
            `没有兼容的新版本就先不用 ${mod}，不要把旧 jar 改名后继续用`,
          ],
    };
  }

  if (e.type === "shutdown_watchdog") {
    const watchdogFacts = A([
      e.watchdogDesc ? `崩溃报告描述：${e.watchdogDesc}` : "",
      e.watchdogError ? `异常：${e.watchdogError}` : "",
      e.lastDimension ? `最后保存的维度：${e.lastDimension}` : "",
      e.watchdogThread ? `日志线程：${e.watchdogThread}` : "",
    ]);
    return {
      fault: "关闭游戏超时（Client shutdown watchdog）",
      evidence: A([
        watchdogFacts.length ? watchdogFacts.join("；") : "关闭游戏时触发了 Client shutdown watchdog",
        "；Client shutdown watchdog 线程在等待游戏关闭时超时并生成了崩溃报告",
      ]).join(""),
      steps: [
        "存档已经保存，直接强制关闭游戏不会回档",
        "每次退出都卡的话，先关闭光影或换一个渲染器再试",
        "如果仍然卡住，请更新或移除最近加入的渲染、UI 类模组",
      ],
    };
  }

  if (e.type === "jvm_broken") {
    const inst = e.instance ? `（${e.instance}）` : "";
    if (e.javaNativeMismatch) {
      const lib = e.javaNativeLib ? `（${e.javaNativeLib}）` : "";
      const what = /^lib\w+\.(?:so|dll|dylib)$/i.test(e.javaNativeClass || "")
        ? `JVM 运行时符号 ${e.javaNativeMethod || ""}`
        : `${e.javaNativeClass || "Java 内部类"}.${e.javaNativeMethod || "native 方法"}`;
      return {
        fault: `Java 运行时文件与本地实现不匹配${e.logHasUnsatisfiedLinkError ? "（UnsatisfiedLinkError）" : ""}`,
        evidence: A([
          `JVM 初始化时找不到 ${what} 对应的本地实现${lib}`,
          e.javaNativeSymbol ? `；${e.javaNativeSymbol}` : "",
          "；这发生在游戏加载前，通常表示 Java 类文件与运行时本地库不是同一套构建",
        ]).join(""),
        steps: [
          "在启动器设置中重新选择或安装一套完整、匹配当前系统和 CPU 架构的 Java 运行时",
          "确认启动器没有把一个 Java 安装目录中的类库与另一目录的 native 库混用",
          "移除手动复制的 Java DLL / SO 或第三方运行时注入后再启动",
          "用新选择的运行时启动一个干净实例；若仍报错，保留 Java 路径、架构和完整启动日志",
        ],
        notes: ["这是 Java 启动环境本身的 native 链接失败；当前日志没有指向相关模组"],
      };
    }
    if (e.javaSeMissing) {
      const rt = A([e.javaRuntime ? `Java Runtime: ${e.javaRuntime}` : "", e.mcVersion ? `Minecraft ${e.mcVersion}` : ""]).join(" / ");
      return {
        fault: "Java 运行时文件缺失（找不到 Java SE Runtime Environment）",
        evidence: A([
          `启动器启动 Java 时直接报 Error: could not find libjava.so / Could not find Java SE Runtime Environment`,
          rt ? `（${rt}）` : "",
          "；连 JVM 都没有起来，说明启动器指向的 Java 安装目录不完整或已被删除",
        ]).join(""),
        steps: [
          "在启动器设置里重新选择或安装一套完整、匹配当前系统和 CPU 架构的 Java 运行时",
          "如果 Java 列表里有无效/空目录的条目，删掉后再重新导入一份完整的 Java",
          "确认该 Java 目录下同时有 bin/java 和 lib/server/libjvm.so 等文件，而不是只有几个文件",
          "不要先移除模组或换渲染器，这个错误发生在 JVM 启动之前",
        ],
        notes: ["这是 Java 安装本身缺文件；当前日志没有指向相关模组"],
      };
    }
    if (e.vmReason) {
      const rt = A([e.javaRuntime ? `Java Runtime: ${e.javaRuntime}` : "", e.mcVersion ? `Minecraft ${e.mcVersion}` : ""]).join(" / ");
      const mem = Array.isArray(e.jvmMemArgs) && e.jvmMemArgs.length ? `（日志里当前是 ${e.jvmMemArgs.join(" / ")}）` : "";
      return {
        fault: "Java 虚拟机无法创建（Could not create the Java Virtual Machine）",
        evidence: `启动器调用 JVM 时直接报 Could not create the Java Virtual Machine${rt ? `（${rt}）` : ""}${mem}，连启动参数都没有解析成功`,
        steps: [
          "先换一个完整的 64 位 Java 运行时（版本按该 Minecraft / 加载器的要求选），再启动",
          `把内存上限调低${mem}：先减半再试，排除设备内存不足`,
          "移除重复的 javaagent / 启动参数，尤其是旧版 Cacio、MioLibPatcher",
          "不要先移除模组，这个错误发生在 JVM 启动之前",
        ],
      };
    }
    if (e.bootClassPathFailed) {
      return {
        fault: "Java 运行时启动失败（Failed setting boot class path）",
        evidence: `JVM 初始化失败：日志先报 Error occurred during initialization of VM，紧接着报 Failed setting boot class path.${inst}`,
        steps: [
          "在 FCL 版本设置 → Java 版本里换一个完整、匹配当前系统和 CPU 架构的 Java 运行时再启动",
          "确认启动器没有把旧的 bootclasspath、javaagent 或损坏的 JVM 参数一起传进去；先把额外 JVM 参数恢复默认",
          "如果列表里有无效或手动导入的 Java，删掉后重新下载/导入一份完整运行时",
          "不要先移除模组或改内存，这个错误发生在 JVM 初始化阶段",
        ],
      };
    }
    if (e.javaModule) {
      return {
        fault: "Java 运行时缺少模块（VM 初始化失败）",
        evidence: `JVM 找不到 ${e.javaModule} / agent library instrument${inst}，当前 Java 运行时镜像不完整`,
        steps: [
          "在 FCL 版本设置 → Java 版本里换一个完整 Java 再启动",
          "列表里没有合适的 Java，就先重新下载/导入一个，别用被裁剪过的运行时",
          "不要移除模组或改 JVM 参数，这个错误在 Java 本身",
        ],
      };
    }
    return {
      fault: "Java 运行时损坏（VM 初始化失败）",
      evidence: `JVM 初始化时就找不到 java.lang.Object${inst}，说明当前 Java 运行时文件不完整或和实例不匹配`,
      steps: [
        "在 FCL 版本设置 → Java 版本里换一个 Java 再启动",
        "具体用哪个 Java 以日志里加载器声明的要求为准；日志里没写就按该 Minecraft 版本对应的大版本选",
        "列表里没有合适的 Java，就先下载/导入一个",
        "不要先移除模组、改内存或换渲染器，这个错误在 Java 本身",
      ],
    };
  }

  if (e.type === "old_lwjgl_sdl") {
    const fcl = e.fclVersionCode ? `FCL Version Code ${e.fclVersionCode}，` : "";
    if (e.sdlUnsatisfied) {
      return {
        fault: `SDL 本地库加载失败（找不到 ${e.missingLib || "SDL 本地库"}）`,
        evidence: A([
          `${fcl}UnsatisfiedLinkError: Failed to locate library: ${e.missingLib || "SDL 本地库"}`,
          "；启动器的 LWJGL natives 里没有这个库，新版 Minecraft 的 SDL 后端需要它，常见于启动器版本旧或 natives 没下全",
        ]).join(""),
        steps: [
          "把 FCL 更新到最新版：新版 natives 自带 SDL 本地库",
          "已经是新版就在 FCL 删除该版本重新安装，让启动器重新下载 LWJGL 和 natives",
          "如果仍然失败，请在启动器里重新下载对应版本的运行库，别手动拷库",
        ],
        notes: ["不要手动复制 libraries 里的 LWJGL，也不要混用不同启动器的运行库"],
      };
    }
    const classes = e.sdlMissingClasses || [];
    const quoted = classes.length
      ? classes.map((c) => `NoClassDefFoundError: org/lwjgl/sdl/${c}`).join("；")
      : "NoClassDefFoundError: org/lwjgl/sdl/SDL";
    return {
      fault: "启动器的 LWJGL 太旧，缺少 SDL 后端类",
      evidence: A([
        fcl,
        quoted,
        "：日志里没有“找不到本地库”的报错，是 LWJGL 版本太旧、根本没有 SDL 相关的类，新版 Minecraft 的窗口后端需要它",
      ]).join(""),
      steps: [
        "把 FCL 更新到最新版，新版自带较新的 LWJGL",
        "已经是新版就在 FCL 删除该版本重新安装，让启动器重新下载 LWJGL 和 natives",
        "如果仍然失败，检查实例的 Minecraft 版本是否和启动器/运行库版本配套，必要时换回支持旧运行库的游戏版本",
      ],
      notes: ["不要手动复制 libraries 里的 LWJGL，也不要混用不同启动器的运行库"],
    };
  }

  if (e.type === "duplicate_asm") {
    const list = (e.asmJars && e.asmJars.length ? e.asmJars : ["asm-9.x", "asm-all-5.0.4"]).join(" 和 ");
    return {
      fault: "classpath 里有重复的 ASM",
      evidence: `Fabric Loader 发现两套 ASM：${list}，都包含 org.objectweb.asm.ClassReader，拒绝启动`,
      steps: [
        "删除旧版 asm-all-5.0.4.jar（libraries/org/ow2/asm/asm-all/5.0.4）",
        "或在 FCL 里重新安装该版本，让 libraries 重新生成",
        "更新 FCL，新版会自动替换旧 asm-all",
        "不要移除模组，问题在运行库重复",
      ],
    };
  }

  if (e.type === "module_missing") {
    return {
      fault: `Java 模块缺失（${e.moduleName}）`,
      evidence: A([
        `java.lang.module.FindException: Module ${e.moduleName} not found`,
        e.moduleRequiredBy ? `，${e.moduleRequiredBy} 声明需要它` : "",
        "；JVM 在模块解析阶段就退出，还没进游戏",
      ]).join(""),
      steps: [
        "把启动器 / Forge / NeoForge 更新到与当前游戏版本匹配的版本",
        `确认 ${e.moduleName} 对应的库 jar 完整，别把 mods 里的依赖库当成多余文件删掉`,
        "重新安装整个整合包或启动器组件，修复缺失的库",
        "不要先怀疑 Java 版本过低，FindException 是模块/库没找到",
      ],
      notes: ["这是 classpath / 模块解析问题，不是 Java 版本过低"],
    };
  }

  if (e.type === "module_split_package") {
    const sodium = /sodium/i.test(`${e.splitModA} ${e.splitModB}`);
    return {
      fault: `模块重复导出包（${e.splitModA} / ${e.splitModB} → ${e.splitTarget}）`,
      evidence: e.splitMode === "contains"
        ? `Error while resolving modules. java.lang.module.ResolutionException: Module ${e.splitModA} contains package ${e.splitPackage}, module ${e.splitModB} exports package ${e.splitPackage} to ${e.splitTarget}`
        : `Error while resolving modules. java.lang.module.ResolutionException: Modules ${e.splitModA} and ${e.splitModB} export package ${e.splitPackage} to module ${e.splitTarget}`,
      steps: A([
        e.splitMode === "contains"
          ? `${e.splitTarget} 自己已经带着 ${e.splitPackage}，又收到 ${e.splitModB} 导出的同一个包，是两边版本不配套`
          : `${e.splitTarget} 同时收到 ${e.splitModA} 和 ${e.splitModB} 导出的 ${e.splitPackage}，是这两边版本不配套`,
        `先把 ${e.splitTarget} 更新到支持当前 ${e.splitMode === "contains" ? e.splitModB : e.splitModA} 版本的构建`,
        sodium ? "没有对应更新就把 Sodium 从 0.8 beta 退回 0.6.x 稳定版，或移除需要该包的模组" : `没有对应更新就移除 ${e.splitTarget}，或把 ${e.splitModA} / ${e.splitModB} 统一到同一版本`,
        sodium ? "不要只删 sodium_service，它和 sodium 是同一个模组拆出的两个模块" : "不要只删其中一个模块 jar，先确认两边是不是同一模组的拆分模块",
      ]),
      notes: [
        "这是 Java 模块层的包冲突（Split package），不是缺前置，也不是 Java 版本太低",
        `真正要动的是 ${Array.from(new Set(e.splitMode === "contains" ? [e.splitTarget, ...(e.splitModB && e.splitModB !== e.splitTarget ? [e.splitModB] : [])] : [e.splitModA, e.splitModB])).join(" 或 ")} 的版本，不是改 JVM 参数`,
      ],
    };
  }

  if (e.type === "unsupported_look_feel") {
    return {
      fault: "启动器崩溃窗口打不开（GTK 主题不支持）",
      evidence: `${e.lafName ? `javax.swing.UnsupportedLookAndFeelException: [${e.lafName}] not supported on this platform` : "UnsupportedLookAndFeelException: GTK look and feel not supported on this platform"}，启动器随后输出 Error thrown while opening sentinel! Exiting${e.sentinelFrame ? `（弹窗入口 ${e.sentinelFrame}）` : ""}`,
      steps: [
        "给启动器加 JVM 参数 -Dswing.systemlaf=javax.swing.plaf.metal.MetalLookAndFeel，把系统界面主题从 GTK 换成 Metal，再启动一次",
        "参数不生效就再补一个 -Dswing.defaultlaf=javax.swing.plaf.metal.MetalLookAndFeel",
        "如果仍然失败，请移除 amyshield（它内嵌了 owo-sentinel 崩溃窗口组件），确认能进游戏后再找替代模组",
        "把 FCL 更新到最新版；手机端没有 GTK 运行库，只有新版才会默认绕开",
      ],
      notes: [
        "注入参数的位置是启动器的“Java 参数 / JVM 参数”，不是游戏内设置",
        "这是 Java Swing 界面主题失败，不是模组报错、存档损坏或显卡问题；sentinel 只是崩溃窗口，不是崩因",
      ],
    };
  }

  if (e.type === "launcher_ui_npe") {
    return {
      fault: "启动器切换光标模式时界面控件为空（NullPointerException）",
      evidence: A([
        "java.lang.NullPointerException: Attempt to invoke virtual method 'boolean android.view.View.requestFocus()' on a null object reference",
        e.uiFrame ? `崩溃在 ${e.uiFrame}` : "",
        e.device ? `设备 ${e.device}` : "",
        e.buildVersion ? `启动器版本 ${e.buildVersion}` : "",
      ]).join("；"),
      steps: [
        "先切回触屏操作再进游戏画面，进入后再点一次鼠标模式开关",
        "完全退出启动器重开，避免在加载界面上反复切光标模式",
        "把启动器更新到最新版，旧版 GameMenu 在视图还没挂上时就调 requestFocus",
        "如果问题仍可复现，请清掉启动器缓存或重新安装，仍是同一帧就带上设备型号反馈",
      ],
      notes: [
        "这是启动器 Android 视图的空指针，不是游戏崩溃，存档和模组都没动",
        "鼠标模式开关挂在加载/菜单界面时最容易触发",
      ],
    };
  }

  if (e.type === "launcher_ui_token") {
    return {
      fault: "启动器界面弹窗失效（BadTokenException）",
      evidence: A([
        "android.view.WindowManager$BadTokenException: Unable to add window -- token ... is not valid",
        e.uiFrame ? `弹窗发起于 ${e.uiFrame}` : "",
        e.device ? `设备 ${e.device}` : "",
      ]).join("；"),
      steps: [
        "完全退出启动器再重开，重新执行一次下载/安装操作",
        "安装整合包时不要返回桌面或下拉通知栏，等它自己弹结果",
        "把 FCL 启动器更新到最新版；旧版的下载弹窗容易在 Activity 失效后崩溃",
        "如果问题仍然存在，请清掉启动器下载缓存，换个目录重试",
      ],
      notes: ["这是启动器 Android 窗口问题，和游戏、模组、存档都无关"],
    };
  }

  if (e.type === "launcher_theme_appcompat") {
    // 宿主 Activity 不在 FCL 本体里 → 多半是第三方 App 内嵌 FCL 库弹的 FCLAlertDialog
    const act = e.hostActivity || "";
    const third = !!act && !/^com\.tungsten\.fcl(?:library)?\./.test(act);
    const hostPkg = e.hostPackage || (third ? act.split(".").slice(0, 3).join(".") : "");
    return {
      fault: "宿主 Activity 没有 AppCompat 主题，FCL 弹窗初始化失败（IllegalStateException）",
      evidence: A([
        "java.lang.IllegalStateException: You need to use a Theme.AppCompat theme (or descendant) with this activity.",
        act ? `报错 Activity：${act}` : "",
        third && hostPkg ? `所在应用 ${hostPkg}` : "",
        e.fclDialog ? `FCL 弹窗 ${e.fclDialog.split(".").pop()} 在 setContentView 时初始化失败` : "",
        e.device ? `设备 ${e.device}` : "",
        e.osVersion ? `${e.osVersion}` : "",
        e.buildVersion ? `Build version ${e.buildVersion}` : "",
      ]).join("；"),
      steps: third
        ? [
          `这个日志来自 ${hostPkg || "第三方 App"} 内嵌的 FCL 库，不是 FCL 本体；先在原 App 内关闭弹窗再重试`,
          `把 ${hostPkg || "该 App"} 更新到最新版，或联系作者让它给 Activity 声明 Theme.AppCompat 系主题（如 Theme.MaterialComponents.DayNight.NoActionBar）`,
          "能用官方 FCL 独立安装这个版本时，直接换 FCL 启动，避免在内嵌库环境里再触发",
          "换一个 Android 版本更高的设备或升级系统版本再试；老系统上宿主 App 的主题兼容问题更常见",
        ]
        : [
          "把 FCL 更新到最新版，新版已给各 Activity 统一声明 Theme.FoldCraftLauncher（AppCompat 系主题）",
          "如果问题仍可复现，请在 FCL 里清缓存后重新安装，避免残留旧版 Activity 配置",
          "若在第三方 App 内嵌 FCL 库，需要那个 App 给 Activity 声明 Theme.AppCompat 系主题，或改用官方 FCL 启动",
          "换一台系统版本更高的设备或升级系统版本再试",
        ],
      notes: [
        "这是 Android 主题配置问题，FCLAlertDialog/FCLDialog 继承 AppCompatDialog，必须挂 AppCompat 主题；移除模组、换 Java 都无法解决此问题",
        "日志里的 Build version 与官方 FCL 当前版本号不一致时，说明是第三方集成了 FCL 库的 App，不是 FCL 本体",
      ],
    };
  }

  if (e.type === "vulkan_device_init") {
    return {
      fault: `Vulkan 设备枚举失败（${e.vkMessage || "Failed to get number of physical devices"}）`,
      evidence: A([
        e.vkBackendRaw
          ? `日志原文：${e.vkBackendRaw}`
          : e.vkMessage ? `BackendCreationException: ${e.vkMessage}` : "BackendCreationException: VK_ERROR_INITIALIZATION_FAILED",
        e.vkFrame ? `失败在 ${e.vkFrame}` : "",
        e.pipelineId ? `随后连带 Failed to find or load pipeline ${e.pipelineId}` : "",
        e.vkSpvMissing ? `初始化着色器时连带 A required function is missing: ${e.vkSpvMissing}` : "",
      ]).join("；"),
      steps: [
        "在启动器里把渲染后端切回 OpenGL / Krypton Wrapper，先别用 Vulkan",
        e.mobile
          ? "检查系统更新和渲染器兼容性，可换用设备支持的渲染器测试"
          : "更新显卡驱动和启动器版本",
        "装过 purplevk / Turnip 等自定义 Vulkan 驱动的，先移除或更新",
        "不要只删光影，这个错误发生在设备枚举阶段",
      ],
      notes: [
        e.pipelineId
          ? `后面的 pipeline 缺失是 Vulkan 初始化失败的连带结果，先处理设备枚举`
          : "后面的 spvSoftwareVersionString 之类的报错是 Vulkan 后端没起来导致的连带失败，先处理设备枚举",
      ],
    };
  }

  if (e.type === "renderpearl_pass") {
    const who = e.dhClass ? "Distant Horizons" : e.iris ? "Iris" : "渲染模组";
    return {
      fault: `${who} 在未关闭的 render pass 里写纹理（renderpearl 冲突）`,
      evidence: A([
        "IllegalStateException: Close the existing render pass before performing additional commands",
        e.passWriter ? `${e.passWriter} 试图在 render pass 未关闭时写纹理` : "",
        e.passCaller ? `调用方 ${e.passCaller}` : "",
      ]).join("；"),
      steps: [
        e.dhClass
          ? "先在 Distant Horizons 配置里关闭 LOD / 延迟渲染，或暂时移除 DH 再进游戏"
          : "先更新 Iris 到支持当前 26.x 的版本，再关闭光影（或移出 shaderpacks 里的包）",
        "更新 Iris、Sodium、Distant Horizons 到支持当前 26.x 渲染层的版本",
        "只保留一套渲染优化模组，避免 DH / Iris / Sodium 互相抢 render pass",
        "不要先删普通模组，问题在渲染层的 pass 顺序",
      ],
      notes: ["这是渲染层 pass 未关闭，不是资源包或存档问题"],
    };
  }

  if (e.type === "renderpearl_npe") {
    if (e.renderpearlVulkan) {
      const r = e.renderer || "";
      const vcc = e.vulkanCompatVer || "VulkanCompat";
      return {
        fault: `renderpearl 的 Vulkan 渲染在 beginRenderPass 时空指针${e.vulkanCompat ? "（VulkanCompat 兼容层冲突）" : ""}`,
        evidence: A([
          "NullPointerException: Initializing game",
          e.vkFrame ? `；崩溃位置 ${e.vkFrame}` : "；崩溃位置在 VulkanCommandEncoder.beginRenderPass",
          e.graphicsBackend ? `；日志显示正在使用 ${e.graphicsBackend} 图形后端` : "",
          e.vulkanCompat ? "；同时加载了 VulkanCompat，并启用了 Legacy render pass fallback" : "",
          r ? `；渲染器：${r}` : "",
        ]).join(""),
        steps: A([
          e.vulkanCompat ? `先把 ${vcc} 更新到适配当前游戏版本的构建，或暂时移除它再启动` : "先更新或暂时移除 VulkanCompat 一类 Vulkan 兼容模组",
          "把渲染器换回 OpenGL 渲染器（如 Krypton Wrapper），或在启动器里切回 OpenGL 图形后端",
          "更新当前游戏版本对应的 Sodium 和渲染相关模组，让它们与当前渲染后端同步",
          "如果只在 Vulkan 后端崩溃，改用 OpenGL 后端即可正常进入游戏",
        ]),
        notes: ["这是 renderpearl 的 Vulkan beginRenderPass 空指针，与存档和普通模组配置无关"],
      };
    }
    return {
      fault: "renderpearl 绘制参数 bufferView 为空（后处理链空指针）",
      evidence: A([
        'NullPointerException: Cannot invoke "com.mojang.renderpearl.api.buffers.GpuBufferSlice.buffer()" because "bufferView" is null',
        "崩溃在 GlCommandEncoder.setupDraw",
        e.postChainCaller ? `由 ${e.postChainCaller} 调用后处理链` : "",
      ]).join("；"),
      steps: [
        "关闭 Polytone 的自定义后处理 / 光影链，或更新 Polytone 到匹配当前 26.3 的版本",
        "更新游戏、加载器与光影相关模组，让 renderpearl 的调用方同步",
        "先关闭光影再进游戏，确认是否只在开后处理时触发",
        "不要先删普通模组，问题在渲染后处理链给 renderpearl 传了空参数",
      ],
    };
  }

  if (e.type === "renderpearl_map") {
    const r = String(e.renderer || "").toLowerCase();
    const isMG = /mobileglues|opengles3_mobileglues|\bmg\b/.test(r);
    const isKW = /krypton|\bkw\b/.test(r);
    const fault = isMG && e.mapResized
      ? "游戏给区块渲染数据扩容缓冲时失败，画面渲染直接崩溃（Failed to map buffer）"
      : "游戏渲染区块时创建显存缓冲失败，画面渲染直接崩溃（Failed to map buffer）";
    return {
      fault,
      evidence: A([
        `日志原文：${e.mapError || "java.lang.IllegalStateException: Failed to map buffer"}`,
        e.mapDesc ? `；崩溃阶段是 Description: ${e.mapDesc}` : "",
        "；崩溃位置在新渲染器的 OpenGL 后端（GlBuffer$Direct.map）",
        e.mapResized ? "，是在给区块渲染数据扩容缓冲时发生的" : "",
        e.mapResized ? "；崩溃前日志记录了动态缓冲扩容（Resizing ... UBO，capacity limit 已满）" : "",
        e.renderer ? `；渲染器：${e.renderer}` : "",
      ]).join(""),
      steps: A([
        isMG
          ? "当前是 MobileGlues：FCL 里长按实例的“启动”，把渲染器换成 Krypton Wrapper（KW）再试；仍不行再换 Zink"
          : isKW
            ? "当前是 Krypton Wrapper：先换成启动器里的其它渲染器试，再不行换 Zink"
            : e.renderer
              ? `当前渲染器是 ${e.renderer}：在启动器里换一个渲染器再试，确认是否只在当前渲染器下崩`
              : "日志里没有记录当前渲染器：在启动器的渲染器设置里换一个渲染器或图形后端再启动",
        "在启动器的渲染器设置里关掉它的扩展 / 自定义后端，让游戏走默认的 GL 路径",
        "视频设置里把渲染距离先调到 8 区块、模拟距离 5 区块，关闭光影，减少一次要分配的区块渲染缓冲",
        "如果关了光影还崩，先在视频设置里关掉区块渲染优化类模组（如 Sodium / Embeddium 系）再试",
        e.mapCallerMod ? `日志里这条崩溃栈的调用方是 ${e.mapCallerMod}，更新它到支持当前 Minecraft 版本的构建` : "",
        "改完还崩的话更新 FCL 与渲染器插件，并把这份日志发给渲染器作者",
      ]),
      notes: [
        "报错发生在进世界后渲染区块时，不是模组配置错误，先别删 mods、也别删存档",
        "换渲染器是最快能验证的办法：同一个实例换一个渲染器就能跑，说明是渲染器对显存缓冲映射的支持问题",
      ],
    };
  }

  if (e.type === "iris_sampler_npe") {
    return {
      fault: "Voxy 清 Iris sampler 时 Iris 的 samplers 数组为空（Voxy + Iris 不兼容）",
      evidence: A([
        e.npe ? `NullPointerException: ${e.npe}` : "空指针：IrisRenderSystem.samplers 为 null",
        e.irisCaller ? `，崩溃帧 ${e.irisCaller}` : "",
        e.voxyVer ? `；Voxy ${e.voxyVer}` : "",
        e.irisVer ? ` 与 Iris ${e.irisVer} 的 sampler 生命周期没对上` : "",
      ]).join(""),
      steps: A([
        e.voxyVer ? `更新 Voxy（当前 ${e.voxyVer}）和 Iris，两个都要换到同一游戏版本的构建` : "同时更新 Voxy 和 Iris 到同一游戏版本的构建",
        "先关闭光影再进游戏；关闭光影后不崩，就是两者的光影对接问题",
        "仍然崩就暂时移除 Voxy，先确认游戏本体能进世界",
        "不要先删 Sodium：崩溃是从 Sodium 的区块渲染里调进 Voxy 的",
      ]),
      notes: ["这是两个渲染模组的接口不兼容，与显卡驱动或内存不足无关"],
    };
  }

  if (e.type === "render_mixin_npe") {
    const injector = e.renderMixinMod || "";
    const injectorVer = e.renderMixinModVer || "";
    const host = e.renderHostMod || "";
    const hostVer = e.renderHostModVer || "";
    const hostClassShort = e.renderHostClass ? e.renderHostClass.split(".").pop() : "";
    const injectorName = injector ? `${injector}${injectorVer ? ` ${injectorVer}` : ""}` : "";
    const hostName = host ? `${host}${hostVer ? ` ${hostVer}` : ""}` : hostClassShort;
    const verList = A([
      injectorVer ? injectorName : "",
      host && hostVer ? hostName : "",
    ]).filter(Boolean).join(" / ");
    return {
      fault: injector && host
        ? `${injector} 和 ${host} 的渲染注入不兼容（空指针崩溃）`
        : injector
          ? `${injector} 的 Mixin 注入触发空指针崩溃`
          : "渲染线程空指针崩溃（模组 Mixin 注入）",
      evidence: A([
        e.renderCrashWrapper || "崩溃报告",
        e.npe ? `：NullPointerException: ${e.npe}` : "：NullPointerException（空指针）",
        e.renderHostClass && (e.renderMixinHandler || e.renderMixinMethod)
          ? `；崩溃发生在 ${e.renderHostClass}.${e.renderMixinHandler || e.renderMixinMethod}`
          : "",
        verList ? `；日志中版本：${verList}` : injector ? `；Mixin 注入方：${injector}` : "",
        e.renderPacket ? `；触发点：收到 ${e.renderPacket} 数据包时处理区块` : "",
      ]).join(""),
      steps: A([
        injector
          ? `先把 ${injector} 从 mods 文件夹里移出去（或在启动器里关掉它），再启动游戏试一次`
          : "先把最近装的渲染优化模组移出去，再启动游戏试一次",
        injector && host
          ? `如果不崩了，把 ${injector} 和 ${host} 都更新到支持当前 Minecraft 版本的最新版（日志里当前是 ${injectorName} 和 ${hostName}）`
          : injector
            ? `如果不崩了，把 ${injector} 更新到支持当前 Minecraft 版本的最新版${injectorVer ? `（日志里当前是 ${injectorName}）` : ""}`
            : "如果不崩了，把注入方和对应的渲染模组都更新到支持当前 Minecraft 版本的最新版",
        host
          ? `更新后还崩，就把 ${host} 也暂时移出去，或关掉光影和其他渲染优化模组再试`
          : "更新后还崩，就再逐个移除其他客户端功能模组排查，别一次删一批",
        injector && !host
          ? "先建个新存档进世界试；这是模组注入触发的问题，不是存档坏了，原来的存档不用删"
          : "先建个新存档进世界试；这是渲染模组之间的问题，不是存档坏了，原来的存档不用删",
      ]),
      notes: A([
        injector && host
          ? `这是 ${injector} 与 ${host} 之间的注入兼容问题，不是存档或电脑配置坏了`
          : injector
            ? `这是 ${injector} 的 Mixin 注入触发的问题，不是存档或电脑配置坏了`
            : "这是模组 Mixin 注入触发的问题，不是存档或电脑配置坏了",
        e.renderModelJsonWarning
          ? "日志里的 Failed to load model ... MalformedJsonException 只是某个资源包物品模型没加载好，不影响启动，也不是这次崩溃的原因"
          : "",
      ]),
    };
  }

  if (e.type === "render_pipeline_missing") {
    const pid = e.pipelineId || "minecraft:pipeline/gui_default";
    const short = pid.split("/").pop();
    return {
      fault: A(["启动时加载 GUI 渲染管线失败（", short, "）"]).join(""),
      evidence: A([
        `IllegalStateException: Failed to find or load pipeline ${pid}`,
        e.pipelineFrame ? `；崩溃帧 ${e.pipelineFrame}` : "",
        "，Minecraft 初始化界面（loadCriticalShaders）时渲染器没给出这条管线",
        e.glDriver ? `；当前显卡驱动 ${e.glDriver}` : "",
        e.glType ? `（${e.glType}）` : "",
      ]).join(""),
      steps: A([
        "把渲染器（MobileGlues / Krypton Wrapper / GL4ES）更新到最新版，再启动一次；这类报错通常是渲染器对当前游戏版本的管线支持不全",
        "更新后还报，就换另一个渲染器对照测试（例如从 MobileGlues 换成 Krypton Wrapper）",
        "同时把游戏版本降到渲染器明确支持的版本，或等渲染器发布对应版本",
        "先把光影包移出再试，光影更容易触发管线加载失败",
        "不要盲目逐个删模组：当前证据指向渲染管线支持问题；若更新或更换渲染器后仍复现，再检查会改写渲染管线的 Mixin / 渲染模组",
      ]),
      notes: [
        "日志里前面那些 “The specified mixin ... was not found” 只是 WARN，不是崩溃原因",
        "和存档、内存、Java 版本无关",
      ],
    };
  }

  if (e.type === "render_type_oit") {
    return {
      fault: "渲染类型没有对应的 OIT 管线（渲染管线缺失）",
      evidence: A([
        e.npe ? `IllegalStateException: ${e.npe}` : "IllegalStateException: 某 render type 没有 OIT pipelines",
        e.irisCaller ? `，崩溃帧 ${e.irisCaller}` : "",
        "：光影/OIT 渲染已接管，但该渲染类型没注册管线",
      ]).join(""),
      steps: A([
        "先关闭光影（Iris / Oculus）再进游戏，确认是否只在开光影时崩",
        "更新光影和 Iris，让它们支持当前的 26.3 渲染管线",
        "如果游戏仍然崩溃，请换一个光影包，或暂时移除新增的染色/饰品渲染模组",
      ]),
      notes: [
        "这是渲染管线注册不全，不是显卡不支持；前面资源包缺 min_format 只是警告",
        "不是资源包或存档问题，重新安装整合包通常也无法解决此问题",
      ],
    };
  }

  if (e.type === "old_fcl_cacio") {
    const ver = e.fclVersionCode ? `FCL Version Code ${e.fclVersionCode} 的` : "当前 FCL 的";
    return {
      fault: "FCL 旧版兼容层不支持 Java 25",
      evidence: A([
        `${ver} CTCJavaAgent 找不到 sun.java2d.SurfaceManagerFactory`,
        e.cacioCascade ? `，${e.cacioCascade}` : "，游戏还没进主菜单就退出",
      ]).join(""),
      steps: [
        "把 FCL 更新到最新版：旧版的 Cacio/JVM 兼容层不支持 26.3 + Java 25",
        "更新后重新启动该版本，让启动器重新下载运行库",
        "不要移除模组或换渲染器，问题在启动器的兼容层",
        "仍然失败就换用新版 FCL 或其它支持 26.3 的启动器",
      ],
    };
  }

  if (e.type === "surface_minimized") {
    return {
      fault: "窗口最小化导致渲染表面丢失",
      evidence: "游戏在窗口最小化时无法获取 surface texture（Cannot acquire minimized window），随后进程退出",
      steps: [
        "先把游戏窗口恢复并保持前台，重新启动游戏",
        "不要在加载、切换光影或全屏时切出去最小化",
        "把 FCL 和 26.3 实例更新到最新构建；旧渲染层对最小化恢复处理不完整",
        "仍频繁崩溃就改用窗口模式，并关闭 Discord / GeForce / 系统游戏助手等覆盖层",
      ],
    };
  }

  if (e.type === "wrong_loader_variant") {
    return {
      fault: `语言提供器缺失（${e.modId} 装成了 NeoForge 版）`,
      evidence: `${e.modId} 的 jar 是 +neoforge 构建，但实例是 Forge；提供器 ${e.provider} 找不到`,
      steps: [
        `换成 Forge 1.20.1 对应的 KotlinLangForge / Kotlin for Forge 构建`,
        "删掉旧的 +neoforge jar，只保留一个",
        "没有 Kotlin 模组的话，也可以直接移除它",
        "不要把它当普通缺前置去补，版本变体不对",
      ],
    };
  }

  if (e.type === "asset_path_missing") {
    const mod = e.modId || "相关模组";
    return {
      fault: `模组资源路径不存在（${e.assetPath}）`,
      evidence: `java.io.UncheckedIOException: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: ${e.assetPath}；${e.modId ? `路径属于 ${e.modId}` : "这是模组 jar 内的资源路径"}，ModLauncher 在发现服务阶段就中止`,
      steps: A([
        `重新下载 ${mod} 的完整 jar，覆盖现有文件（多半是下载不全 / 解压丢文件）`,
        `整合包用户直接校验文件完整性，让它重下缺的 jar`,
        `确认没有资源包或解包工具把 jar 里的 assets 改坏`,
        `不需要 ${mod} 就暂时移除`,
      ]),
      notes: [
        "这不是缺前置，也不是存档问题；是 jar 里少了自己声明要读的资源",
        "只补一个同名空文件通常不够，jar 里缺失往往成片",
      ],
    };
  }

  if (e.type === "damaged_mod_assets") {
    const mod = e.modId || "相关模组";
    return {
      fault: `模组资源损坏（${mod}）`,
      evidence: `${mod} 在资源重载时抛出 Missing fallback icons. The mod is damaged，后续的注册表加载失败只是连锁反应`,
      steps: [
        `重新下载 ${mod}，替换旧 jar（可能是下载不完整或解压损坏）`,
        `不需要 ${mod} 的话，暂时移除它`,
        "不要先删资源包或存档，问题在模组 jar 本身",
        "整合包用户可以直接校验文件/重新解压整合包",
      ],
    };
  }

  if (e.type === "loader_too_old") {
    if (e.loaderReqs && e.loaderReqs.length) {
      const all = e.reqs || e.loaderReqs;
      const lowerOf = (r) => {
        const s = String(r || "").trim();
        const m = s.match(/^[[(]\s*([^,)\]]+)/) || s.match(/>=?\s*([^\s,]+)/);
        return m ? m[1].trim() : "";
      };
      const bestLoader = e.loaderReqs.reduce((best, r) => {
        if (!best) return r;
        const a = versionNums(lowerOf(best.range));
        const b = versionNums(lowerOf(r.range));
        if (!a && b) return r;
        if (a && b && cmpVersion(b, a) > 0) return r;
        return best;
      }, null);
      const loaderRange = bestLoader ? bestLoader.range : e.loaderRange;
      // fabric-api 的几十个子模块（fabric-xxx）是同一个模组的拆包，合并成一条，别把 46 行子模块 id 全列出来
      // fabric-language-kotlin 等独立 fabric-* 模组不是 Fabric API 子模块
      const isApiSub = (r) => /^fabric-/.test(r.id) && !/^fabric-(?:api|language-kotlin|permissions-api)$/.test(r.id) && r.id !== "fabric-api";
      const apiSub = all.filter(isApiSub);
      const apiSelf = all.find((r) => r.id === "fabric-api");
      const rest = all.filter((r) => !apiSub.includes(r) && r !== apiSelf);
      const groupTxt = (list) => list
        .map((r) => `${r.id} 需要 ${r.target} ${formatRange(r.range)}，当前 ${cleanVersion(r.actual)}`)
        .join("；");
      const evParts = [];
      if (rest.length) evParts.push(groupTxt(rest));
      if (apiSub.length || apiSelf) {
        const grp = apiSelf ? [apiSelf, ...apiSub] : apiSub;
        const ranges = Array.from(new Set(grp.map((r) => formatRange(r.range)))).join("/");
        evParts.push(`Fabric API 及其 ${apiSub.length} 个子模块（fabric-*）需要 Fabric Loader ${ranges}，当前 ${cleanVersion(grp[0].actual)}`);
      }
      const rmMods = Array.from(new Set(all.map((r) => (r.id === "fabric-api" || isApiSub(r) ? "fabric-api" : r.id))));
      // 除 Loader 外，是否还有其它“版本不够”的目标（如 fabric-api），有就把它们一起写进 fault 和步骤
      const tid = (r) => r.targetId || r.id;
      const apiReq = all.find((r) => tid(r) === "fabric-api");
      const nonLoader = all.filter((r) => !/fabric loader/i.test(r.target) && tid(r) !== "fabric-api" && !/^fabric-/.test(tid(r)));
      const othersTxt = (list) => list
        .map((r) => `${r.id} 需要 ${r.target} ${formatRange(r.range)}，当前 ${cleanVersion(r.actual)}`)
        .join("；");
      const apiStep = apiReq
        ? `Fabric API 也要换：当前 ${cleanVersion(apiReq.actual)}，需要 ${formatRange(apiReq.range)}，到它的发布页选满足该版本、且支持当前 Minecraft 的构建`
        : "";
      const parts = [];
      if (loaderRange) parts.push(`Fabric Loader ${formatRange(loaderRange)}`);
      if (apiReq) parts.push(`Fabric API ${formatRange(apiReq.range)}`);
      if (nonLoader.length) parts.push(...nonLoader.map((r) => `${r.target} ${formatRange(r.range)}`));
      return {
        fault: parts.length > 1
          ? `模组要求的版本比实例装的高：${parts.join("、")}`
          : "Fabric Loader 版本过低",
        evidence: evParts.join("；"),
        steps: A([
          `在当前 Minecraft 版本支持的 Fabric Loader 中，选择满足 ${formatRange(loaderRange)} 要求的版本`,
          apiStep,
          nonLoader.length ? `同时更新：${othersTxt(nonLoader)}` : "",
          `或者移除要求更高版本的模组：${rmMods.join("、")}`,
          e.logHasFabricModJson ? "不要只改 fabric.mod.json 里的版本号，Loader 仍会拒绝启动" : "不要只改配置文件里的版本号，Loader 仍会拒绝启动",
          "通过启动器安装所选 Loader 版本，确认实例使用的是新版本后重新启动游戏",
        ]),
      };
    }
    const lv = e.loaderVersion ? `Fabric Loader ${e.loaderVersion} ` : "当前 Fabric Loader ";
    const javaVersion = Number(e.classMajor) >= 49 ? Number(e.classMajor) - 44 : null;
    const classLabel = javaVersion ? `class file ${e.classMajor}（Java ${javaVersion}）` : `class file ${e.classMajor}`;
    return {
      fault: javaVersion ? `Fabric Loader 的 ASM 无法读取 Java ${javaVersion} 类` : "Fabric Loader 的 ASM 无法读取类文件",
      evidence: `${lv}的 ASM 无法读取 ${classLabel}，游戏还没加载就失败`,
      steps: [
        "核对 Fabric Loader 的发布说明，选择同时支持当前 Minecraft 和 Java 版本的版本",
        "通过启动器重新安装该实例的 Fabric Loader，确认实例实际使用了所选版本",
        "若仍无法读取该 class file，核对启动器支持的 Java 版本与模组要求，再选择兼容的 Java 运行时",
      ],
      notes: ["请同时核对游戏和模组要求的 Java 版本，避免仅凭 class file 版本切换运行时"],
    };
  }

  if (e.type === "mixin_missing_mod") {
    return {
      fault: `Mixin 依赖缺失（${e.modId} 需要 ${e.missingMod}）`,
      evidence: `${e.modId} 的 ${e.mixinName} 引用了 ${e.missingClass}，但实例没有安装 ${e.missingMod}`,
      steps: A([
        `安装 ${e.missingMod}（与当前 Minecraft 版本匹配），再启动`,
        `不需要 ${e.modId} 的话，直接移除它`,
        "不要只补缺失类，缺的是整个模组",
      ]),
    };
  }

  if (e.type === "bad_main_class" && e.mainManifestJar) {
    return {
      fault: `启动时把模组 jar 当成游戏主 jar（${e.mainJarName}）`,
      evidence: `${e.mainJarName} 没有 Main-Class（no main manifest attribute），启动器却拿它当游戏主 jar，所以 JVM 起不来`,
      steps: [
        "在启动器里换回正确的版本（游戏主 jar 由原版/Forge 安装生成，不在 mods 里）",
        `把 ${e.mainJarName} 放回 mods，别放在版本目录或当版本 jar 选`,
        "版本列表里已经选错，就在启动器删除该版本后重新安装",
        "1.12.2 的 Forge 模组 jar 本来就不能直接双击/直接运行",
      ],
      notes: ["这不是模组坏了，也不是内存不够"],
    };
  }

  if (e.type === "bad_main_class" && e.mainLaunchRelay) {
    return {
      fault: `启动主类不存在（${e.mainClass}）`,
      evidence: `Exception in thread "main" java.lang.ClassNotFoundException: ${e.mainClass}；栈里是启动器重新拉起 JVM（MinecraftLaunch.relaunch）时找不到这个主类，说明版本目录里的主 jar / 版本 JSON 不完整`,
      steps: [
        "在 FCL 里删除该版本后重新安装，让启动器重新下载版本 JSON 和游戏主 jar",
        "检查版本目录里是否有残留的旧版本 jar 或被人改过的版本 JSON，别手改主类字段",
        "确认该实例没有混用其它启动器的版本文件，重新安装后仍缺就换一个同版本实例测试",
        "不要先去移除 mods 里的模组，报错发生在游戏主类加载之前",
      ],
      notes: ["这不是模组缺前置，也不是 Java 版本问题，是版本安装不完整"],
    };
  }

  if (e.type === "bad_main_class") {
    return {
      fault: `启动参数损坏（主类名变成 ${e.mainClass}）`,
      evidence: `Java 把 ${e.mainClass} 当成主类，说明版本 JSON / 启动参数里有被拆坏的残缺项`,
      steps: [
        "在 FCL 里重新安装或修复该版本，让版本 JSON 重新生成",
        "检查版本设置/版本 JSON 里多出来的启动参数（常见于系统版本号被拆成单独一项）",
        "把 FCL 更新到最新版，旧版对参数引号处理可能有问题",
        "不要按“缺类”去移除模组，这个错误在启动参数",
      ],
    };
  }

  if (e.type === "iris_shadow_npe") {
    return {
      fault: "Oculus / Iris 阴影渲染空指针",
      evidence: "切换光影或视频设置后，Oculus 的 ShadowRenderer 渲染阴影时拿到的 LevelRenderer 渲染目标为 null",
      steps: [
        "先退出世界或重启游戏，不要在游戏内直接开启或关闭光影",
        "关闭光影（或将光影包移出 shaderpacks 目录）后进入游戏，再重新选择光影",
        "更新 Oculus 与 Embeddium 到互相匹配的版本",
        "如果游戏仍然崩溃，请换一个光影，或暂时移除 Oculus",
      ],
    };
  }

  if (e.type === "kilt_hybrid") {
    return {
      fault: "Kilt 混合加载器启动失败",
      evidence: "日志显示 Kilt 把 Forge 模组注入 Fabric，随后 RenderSystem 等原版类初始化失败",
      steps: [
        "换纯 Fabric 或纯 Forge 版本，别在同一实例里用 Kilt 混装 Forge 模组，这是最稳定的解",
        "必须用 Kilt 的话，先移除 VulkanMod 等对加载器敏感的渲染模组再试",
        "补回对应版本的模组时，按纯 Fabric / 纯 Forge 各装一份，别混用同一个 mods 目录",
        "类映射问题会反复出现；能换单一加载器就不要靠删单个模组硬凑",
      ],
    };
  }

  if (e.type === "modernfix_dynamic") {
    return {
      fault: "ModernFix 动态资源崩溃（渲染物品展示实体）",
      evidence: A([
        "ModernFix 的 DynamicModelSystem 在提取",
        e.entityType ? ` ${e.entityType} ` : "实体",
        "的渲染状态时对 null 调用 Optional.of，抛出 NullPointerException",
      ]).join(""),
      steps: [
        "更新 ModernFix 到最新版，这是它的动态资源缓存 bug",
        "如果问题仍然存在，请在 ModernFix 配置里关闭动态资源 / 动态模型优化选项，重启",
        "或者暂时移除 ModernFix",
      ],
      notes: ["这和光影、资源包无关，不用先删材质"],
    };
  }

  if (e.type === "config_early") {
    return {
      fault: `模组在配置加载前读取配置（${e.modId}）`,
      evidence: `${e.modId}${e.cls ? ` 的 ${e.cls}${e.method ? `.${e.method}` : ""}` : ""} 在资源重载时提前读取配置，资源加载失败，游戏随后在恢复流程里崩溃`,
      steps: A([
        `先移除或更新 ${e.modId}：它在配置尚未加载时就读取配置`,
        `把 ${e.modId} 换成支持当前 NeoForge / 游戏版本的构建`,
        "找不到更新就暂时不用这个模组",
      ]),
      notes: ["后面的渲染/粒子模组报错是恢复流程里的二次崩溃，不用先删它们"],
    };
  }

  if (e.type === "stitcher") {
    const ns = e.texture && e.texture.includes(":") ? e.texture.split(":")[0] : "";
    return {
      fault: `材质图集过大（${e.stitcherErr || "StitcherException"}: Unable to fit）`,
      evidence: A([
        e.texture ? `材质 ${e.texture}` : "",
        e.textureSize ? `（${e.textureSize}）` : "",
        e.stitcherRecovered
          ? "无法拼进一张图集，游戏随后移除了所有资源包并继续运行（资源包重载失败）"
          : "无法拼进一张图集，游戏在加载材质时退出",
      ]).join(""),
      steps: A([
        ns
          ? `这个材质来自 ${ns}：把 ${ns} 换成低分辨率版本，或先移除它`
          : "先把资源包/材质分辨率降低，或移出最近加的材质包",
        "减少高分辨率材质包，只保留必要的",
        "能进游戏后再逐个加回，找出撑爆图集的那个",
      ]),
    };
  }

  if (e.type === "transformer_conflict") {
    const mod = e.transformerMod || "相关模组";
    const isIris = /coderbot\.iris/i.test(e.brokenClass || "");
    return {
      fault: `模组转换器冲突（${mod}）`,
      evidence: `${e.transformerClass || mod} 在转换 ${e.brokenClass || "目标类"} 时抛 IllegalArgumentException，类没加载成功`,
      steps: A([
        `看堆栈里的 TRANSFORMER/${mod}@ 或 jar 名，确认转换器属于哪个模组`,
        `把 ${mod} 更新到与当前 Minecraft 版本匹配的构建，再启动`,
        `仍报同一缺类就移除 ${mod}；别单独补 ${e.brokenClass || "缺失类"} 的 jar`,
        isIris ? "这是 Angelica 的光影入口；要用光影就用 Angelica 自带的，别同时装这个转换器" : "",
        e.angelica ? "确认 Angelica 与 GTNHLib 都是最新版本" : "",
      ]),
    };
  }

  if (e.type === "fcl_internal_crash") {
    return {
      fault: "FCL 启动器内部错误",
      evidence: (e.fclError || "启动器界面发生异常") + (e.fclFrame ? "；堆栈落在 " + e.fclFrame : ""),
      steps: [
        "把 FCL 更新到最新版后重试刚才的页面操作",
        "如果发生在模组下载或仓库详情页，退出该页面后重新打开；持续出现时附上 launcher_log 和操作步骤反馈给 FCL",
        "不要先移除 Minecraft 模组或删除存档，这段异常发生在启动器代码中",
      ],
      notes: ["这是 FCL 启动器自身异常，不是游戏崩溃报告中的模组故障"],
    };
  }

  if (e.type === "fcl_launcher_crash") {
    return {
      fault: "FCL 启动器自身崩溃",
      evidence: `${e.method || "某个 Android 方法"}() 在 ${e.androidClass || "Android 系统类"} 中不存在，堆栈停在 FCL 的 JVMActivity`,
      steps: [
        "把 FCL 更新到已修复的版本：新版只在 Android 14（API 34）调用 clearFrameRate，Android 13 会改成 setFrameRate(0)",
        "旧版临时规避：把游戏菜单里的“请求最高刷新率”打开；关闭时反而会走 clearSurfaceFrameRate，触发这个崩溃",
        "反馈时附上这段堆栈",
      ],
      notes: ["这不是模组问题，不要移除模组或换渲染器"],
    };
  }

  if (e.type === "burningwave_init") {
    const modName = e.bwModule ? `${e.bwModule}${e.bwModuleVer ? ` ${e.bwModuleVer}` : ""}` : "";
    const cls = e.bwClass ? e.bwClass.split(".").pop() : "GetDeclaredFieldsFunction";
    const archNote = e.bwArch && e.logArch && e.bwArch !== e.logArch
      ? `；反射库把运行环境识别成 ${e.bwArch}，但启动日志里系统是 ${e.logArch}，两者对不上`
      : e.bwArch ? `；反射库按 ${e.bwArch} 架构加载` : "";
    return {
      fault: A([
        modName ? `${modName} 的反射库初始化失败` : "反射库（BurningWave / ToolFactory）初始化失败",
        e.bwLocatorFailed ? "，导致模组定位器加载失败" : "",
      ]).join(""),
      evidence: A([
        `ObjectProvider$BuildingException：构建 ${cls} 时失败`,
        e.bwJava ? `（jvm version ${e.bwJava}）` : "",
        archNote,
        `；这个反射库是 ${modName || "相关模组"} 用来改 JDK 内部结构的，在当前 Java / 平台上没跑起来`,
        e.bwLocatorFailed ? "，外层是 ServiceConfigurationError：IModLocator Provider 无法实例化，游戏停在 mod 发现阶段" : "",
      ]).join(""),
      steps: A([
        `先移除 ${modName || "这个用到 BurningWave 的模组"}，确认游戏能正常启动`,
        "把 FCL 里这个版本使用的 Java 换回加载器推荐的大版本，不要用比加载器要求更高的新 Java 跑老模组",
        "确认设备架构是 arm64：反射库对 Android / AArch64 的兼容性差，尽量换回加载器要求的 Java 版本，且不要开启自定义的 JVM 架构参数",
        "如果这个模组只是别的模组的前置库，同时更新依赖它的模组，或等作者适配新版 Java",
        "在 mods 里找不到对应功能就删掉这个模组再启动，先确保能进游戏",
      ]),
      notes: [
        "这是反射库（BurningWave / ToolFactory）对当前 Java 与设备架构不兼容，不是缺前置，补前置都无效",
        "反射库会按自己的判断加载 native 实现，日志里的 jvm architecture 与实际设备架构不一致时更容易失败",
      ],
    };
  }

  if (e.type === "fabric_entrypoint") {
    if (e.entryUnsatisfiedLink) {
      return {
        fault: `模组 ${e.modId} 初始化失败（本地库缺少 ${e.entryMissingSo || "依赖库"}）`,
        evidence: A([
          `Could not execute entrypoint stage 'client' 的模组 ${e.modId}：Caused by: java.lang.UnsatisfiedLinkError: ${e.entryUnsatisfiedLink}`,
          e.entryNativeFrame ? `；调用点 ${e.entryNativeFrame}` : "",
        ]).join(""),
        steps: A([
          `把 ${e.modId} 更新到支持当前平台（Android / arm64）的版本${e.entryMissingSo ? `，它调用的本地库依赖 ${e.entryMissingSo}` : ""}`,
          `如果更新后仍报同一句，先把 ${e.modId} 移出 mods 确认游戏能进；换 Java 或改内存无效`,
          "不要把它当成缺前置模组：这条是客户端入口加载 .so 失败",
        ]),
        notes: e.entryNoiseLibs && e.entryNoiseLibs.length
          ? [`日志前面 ${e.entryNoiseLibs.map((x) => `lib${x}`).join(" / ")} 的本地库报错只是 WARN${e.entryNoiseMissingSo ? `（缺 ${e.entryNoiseMissingSo}）` : ""}，不会中止启动；真正让游戏退出的是 ${e.modId} 的入口异常`]
          : [],
      };
    }
    if (e.missingLib) {
      return {
        fault: `缺少 ${e.missingLib} 前置（${e.modId}）`,
        evidence: `${e.modId} 的客户端入口引用了 ${e.missingLib} 的类，但实例里没有装 ${e.missingLib}`,
        steps: [
          `安装与当前 Minecraft 版本匹配的 ${e.missingLib}`,
          `不需要 ${e.modId} 的话，也可以把它移除`,
          "安装完成后重新启动游戏，不要再同时装多个版本",
        ],
      };
    }
    if (e.missingClass) {
      return {
        fault: `模组入口缺少依赖类（${e.modId}）`,
        evidence: `${e.modId} 的入口引用了 ${e.missingClass}，但实例里没有这个类`,
        steps: A([
          `安装提供 ${e.missingClass} 的模组 / 运行库，或把 ${e.modId} 换成包含它的构建`,
          `不需要 ${e.modId} 的话，可以把它移除`,
          `不要只改 ${metaFilesLabel(e)} 里的版本号，类还是不存在`,
          "如果是 JavaFX 等 JDK 自带模块，确认启动器使用的 Java 包含该模块",
        ]),
      };
    }
    if (e.entryNoSuchMethod) {
      const mcNow = e.mcVersion ? `Minecraft ${e.mcVersion}` : "当前 Minecraft 版本";
      const tgt = e.modMcTarget ? `（模组是为 Minecraft ${e.modMcTarget} 编译的）` : "";
      const fr = e.entryFrameClass ? `，栈里 ${e.entryFrameClass.split(".").pop()}.${e.entryFrameMethod}` : "";
      return {
        fault: `模组 ${e.modId} 入口调用了不存在的方法（版本不匹配）`,
        evidence: A([
          `NoSuchMethodError: '${e.entryNoSuchMethod}'`,
          fr,
          `；这个方法在当前游戏版本（${mcNow}）里已经不存在或签名改了${tgt}，说明模组与游戏版本不匹配`,
        ]).join(""),
        steps: A([
          `把这个模组换成与 ${mcNow} 匹配的构建（同一条发布线里选对应 MC 版本的文件）`,
          `如果它是别的模组的前置库，也要同步更新，避免主模组和前置版本错位`,
          `暂时没有适配版本就移除 ${e.modId}，先让游戏能进`,
          e.logHasFabricModJson ? "不要只改 fabric.mod.json 里的版本号或依赖声明，方法签名仍然对不上" : "不要只改配置文件里的版本号或依赖声明，方法签名仍然对不上",
        ]),
        notes: [
          e.logHasFabricApi ? "这不是缺前置，补 fabric-api 也无效；真正原因是模组为另一个 MC 版本编译，原版方法签名变了" : "这不是缺前置，补前置也无效；真正原因是模组为另一个 MC 版本编译，原版方法签名变了",
          e.entryFrameClass ? "报错栈落在模组自己的类初始化里，属于这个模组与游戏版本不匹配" : "报错方法名里的混淆名（如 method_xxxxx）属于当前游戏版本",
        ],
      };
    }
    return {
      fault: `模组 ${e.modId} 初始化失败（Fabric entrypoint）`,
      evidence: `Fabric 执行 ${e.modId} 的客户端入口时抛异常，游戏在启动阶段退出`,
      steps: [
        `先补 ${e.modId} 要求的依赖，看同篇日志里的“缺少/建议安装”`,
        `把 ${e.modId} 更新到与当前 Minecraft 版本匹配的构建`,
        `仍然报错就移除 ${e.modId}`,
      ],
    };
  }

  if (e.type === "launcher_abort") {
    const jv = e.javaVersion || "";
    const oldJava = /^8\b/.test(jv);
    return {
      fault: "启动器拉起游戏失败（没有 Java 异常）",
      evidence: A([
        `启动器只报告 unable to launch，exit code ${e.exitCode != null ? e.exitCode : 1}`,
        jv ? `；当前 Java ${jv}` : "",
        e.fclVersionCode ? `，FCL Version Code ${e.fclVersionCode}` : "",
      ]).join(""),
      steps: [
        "先把 FCL 更新到最新版，旧版对新 Java 和新渲染器兼容较差",
        oldJava
          ? "当前使用 Java 8。请核对当前 Minecraft 和加载器要求的 Java 版本"
          : "确认实例要求的 Java 版本，在 FCL 里切换到对应 Java",
        "若日志指向 Holy-GL4ES 初始化失败，可切换至支持当前游戏版本的其它渲染器测试",
        e.logHasLatestLog
          ? "仍然只有这一段日志，就补完整的 latest.log（带 Caused by）再查"
          : "仍然只有这一段日志，就补完整的启动日志（带 Caused by）再查",
      ],
    };
  }

  if (e.type === "native_crash") {
    const mod = e.nativeModule || "";
    const off = e.nativeOffset ? `+${e.nativeOffset}` : "";
    if (isHolyCrash(e)) {
      const rendererName = e.renderer || "Holy-GL4ES";
      const renderMods = Array.isArray(e.renderMods) ? e.renderMods : [];
      const renderModText = renderMods.length ? renderMods.join("、") : "光影 / 渲染优化类模组";
      const exList = (e.evidence && Array.isArray(e.evidence.exceptions)) ? e.evidence.exceptions : [];
      const hasAuthWarn = exList.some((x) => /InvalidCredentials|401|SignedJWT|Realms/i.test(`${x.type || ""} ${x.message || ""} ${x.context || ""}`));
      return {
        fault: `渲染器 ${rendererName} 原生崩溃${e.signal ? `（${e.signal}）` : ""}${mod ? ` / ${mod}` : ""}`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          mod ? `，崩溃帧是 ${mod}${off}` : "",
          `；渲染器是 ${rendererName}（gl4es）`,
          renderMods.length ? `，同时加载了 ${renderMods.join("、")}` : "",
          "，属于渲染器原生库崩溃而不是模组 Java 异常",
        ]).join(""),
        steps: A([
          /gl4es|holy/i.test(rendererName) || !e.renderer
            ? (e.logHasMobileGlues
              ? `在 FCL 里把渲染器从 ${rendererName} 换成 MobileGlues（MG），重启后再试`
              : `在 FCL 里把渲染器从 ${rendererName} 换成另一个渲染器（Zink 或 Krypton Wrapper），重启后再试`)
            : `渲染器是 ${rendererName}，改用 ${e.logHasMobileGlues ? "MobileGlues（MG）" : "另一个渲染器"} 或清掉实例里的 Holy-GL4ES 配置后重启`,
          "FCL 对 Holy-GL4ES 的 Minecraft 版本支持有上限。更高版本请切换至支持该版本的渲染器",
          `若换用${e.logHasMobileGlues ? " MobileGlues " : "其它渲染器"}后仍然崩溃，可尝试设备支持的 Zink 或 Krypton Wrapper 进行对照`,
          ...(renderMods.some((m) => /shader|shadow|iris|oculus|optifine/i.test(m)) ? ["先关闭光影并把 shaderpacks 里启用的光影移出，再启动做对照"] : []),
          `如果换渲染器后还是崩，先暂时移除 ${renderModText}，确认能否正常进游戏`,
          `若能进入游戏，请先核对 ${renderModText} 与当前游戏版本和渲染器的兼容性，再逐个启用`,
          "更新 FCL 和渲染器插件，并清理渲染器缓存后重启",
          e.mobile
            ? "检查系统更新和渲染器兼容性，可换用设备支持的渲染器测试"
            : "桌面端可更新显卡驱动后重试",
        ]),
        notes: [
          "这是渲染器的原生库崩溃，不是存档损坏；日志里的 unable to launch / exit code 只是退出结果",
          hasAuthWarn
            ? "日志里的 401 / Realms 认证警告只是联网信息，不是这次原生崩溃的原因"
            : "",
        ].filter(Boolean),
      };
    }
    if (/libllvm-/i.test(mod)) {
      const isMg = e.mobileGlues;
      const rn = isMg ? "MobileGlues" : (e.renderer || "原生库");
      const lib = mod;
      return {
        fault: `渲染器 ${rn} 崩溃（${lib}）`,
        evidence: A([
          `崩溃发生在 ${mod}${off}，这是渲染器的 LLVM 着色器编译库`,
          e.renderer ? `；日志里的渲染器是 ${e.renderer}` : "",
          e.modernui ? "；同篇日志里 ModernUI 的着色器也因缺少 GL_EXT_texture_query_lod 编译失败" : "",
        ]).join(""),
        steps: A([
          e.logHasMobileGlues
            ? "换渲染器：MobileGlues → Krypton Wrapper 或 Zink，重新启动游戏后再试"
            : (e.renderer && !/zink/i.test(e.renderer)
              ? `换渲染器：${e.renderer} → 另一个渲染器（例如 Zink），重新启动游戏后再试`
              : "换渲染器：Zink → Krypton Wrapper，重新启动游戏后再试"),
          e.modernui ? "用了 ModernUI 的话，先关闭它的高级文字渲染，或暂时移除 ModernUI" : "",
          "更新启动器与渲染器后再试",
          "不要先删普通模组或资源包，这个崩溃在渲染器的原生库",
        ]),
      };
    }
    if (/libasyncProfiler/i.test(mod)) {
      const pm = mod.match(/^(.*?)-libasyncProfiler/i);
      const owner = (pm ? pm[1] : "spark").replace(/[-_][0-9a-f]{6,}$/i, "").replace(/[-_]v?\d[\w.-]*$/, "");
      return {
        fault: `性能分析器 ${owner} 的原生库崩溃${e.signal ? `（${e.signal}）` : ""} / ${mod}`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          `；崩溃帧是 ${mod}${off}`,
          "，这是性能分析器自带的 libasyncProfiler 本地库",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          `先在 mods 里把 ${owner} 更新到支持当前 Minecraft 与 Java 版本的最新版，或临时移出它再启动`,
          "如果只是开了性能分析/采样才崩，就先关掉采样（或删除 spark 的 profiling 配置）再试",
          "再更新启动器和 Java 运行时；不要先删存档，也不是光影/显卡驱动的问题",
        ]),
      };
    }
    if (e.gcThread && /jvm\.dll/i.test(mod)) {
      return {
        fault: `JVM 垃圾回收线程原生崩溃（${e.gcThread}）`,
        evidence: A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          `，崩溃帧是 ${mod}${off}`,
          `，当时在 ${e.gcThread} 线程做垃圾回收`,
          e.jvmSummary ? `；运行环境 ${e.jvmSummary}` : "",
          "，崩溃位置在 JVM 回收器；触发来源仍需结合 Java 帧和复现结果判断",
        ]).join(""),
        steps: [
          "把 Java 换成同版本的最新补丁版，或改用当前 LTS 版再启动",
          e.xmxMB ? `把实例内存从 ${e.xmxMB}M 调小一些，减轻回收压力` : "把实例内存调小一些，减轻回收压力",
          "启动器里的额外 JVM 参数恢复默认，先别加 -XX:+UseG1GC 之类的手动参数",
          "关闭内存 XMP / CPU 超频后再试，回收线程崩溃常由内存不稳触发",
        ],
        notes: A([
          e.surfaceWarn ? "日志前面的 SurfaceException（窗口最小化时无法获取窗口）只是警告，后面还会继续跑；真正致命的是几小时后的 hs_err" : "",
          "优先排查 JVM 与内存；若 hs_err 的 Java 帧或隔离复现明确指向模组，再更新或移出对应模组，不要仅凭线程名排除模组",
        ]),
      };
    }
    if (e.jitFrame) {
      // hs_err 的 “J ... c2 类.方法” 帧：崩溃在 JIT 编译出来的代码里。
      // 编译器只是“背锅”，真正触发它的多半是这个模组的代码（常与渲染/高频 tick 有关）
      const jt = e.jitClass || e.nativeModule;
      const pkg = e.jitTopPackage || "";
      const van = !!e.jitVanilla;
      const shortCls = jt ? jt.split(".").pop() : "";
      return {
        fault: A([
          van ? "原版 Minecraft 的代码在运行中被 JVM 优化后崩溃" : "游戏在一段编译后的代码里崩了",
          jt ? `（${jt}）` : "",
        ]).join(""),
        evidence: A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          jt ? `；崩溃帧是 ${jt}${van ? "（原版类，不属于任何模组）" : ""}，属于 ${e.jitCompiler || "C2"} 编译后的代码` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          van
            ? (shortCls
              ? `崩溃帧 ${shortCls} 是原版类，不用去 mods 里找它；先更新显卡驱动，再把光影 / 渲染优化类模组${e.renderMods ? `（日志里的 ${e.renderMods.join("、")}）` : ""}更新到与当前 Minecraft 版本匹配的版本`
              : "崩溃帧是原版类，不用去 mods 里找它；先更新显卡驱动，并检查光影 / 渲染优化类模组")
            : (pkg ? `先查 ${pkg} 是哪个模组（mods 文件夹里对应它的 jar），把它更新到最新版` : "先把最近装/更新的模组更新到最新版"),
          e.logHasTieredStop
            ? "在启动器里把额外 JVM 参数恢复默认；如果还崩，可临时加 -XX:TieredStopAtLevel=1 关掉高级优化（游戏会稍卡，但能验证）"
            : "在启动器里把额外 JVM 参数恢复默认，关掉 JIT 高级优化（只跑解释器，游戏会稍卡，但能验证）",
          van ? "关掉内存超频（XMP）/CPU 超频后再试，原版代码被优化后崩溃常与内存不稳或 JVM 版本有关" : "更新显卡驱动，并关掉内存超频（XMP）/CPU 超频后再试",
          "仍然复现：先把光影和渲染类模组移出去再启动，确认是不是它们",
          e.hsErrPath ? "如果还崩，带 hs_err 文件找整合包作者反馈" : "如果还崩，带上启动器生成的 hs_err 文件反馈",
        ]),
        notes: [
          van
            ? "这是 JVM 把原版 Minecraft 代码编译加速后执行时崩的，不是存档坏了，也不是内存不够；崩溃常发生在渲染线程，先查驱动和光影/渲染类模组"
            : "这是 JVM 把模组代码编译加速后执行时崩的，不是存档坏了，也不是内存不够",
        ],
      };
    }
    if (e.javaFrame) {
      // “j 类.方法” 是解释执行中的 Java 帧，崩溃点仍在 JVM 里；
      // 是否“还没进游戏”要看线程和运行时长，不能一律写死
      const sig = e.nativeCode ? `${e.nativeCode}${e.nativeCodeHex ? ` ${e.nativeCodeHex}` : ""}` : (e.signal || "");
      const frame = e.nativeModule || "Java 帧";
      const thr = e.hsThread ? `线程 ${e.hsThread}` : "";
      const dur = e.hsElapsed
        ? (() => {
            const m = e.hsElapsed.match(/(\d+)d (\d+)h (\d+)m (\d+)s/);
            if (!m) return e.hsElapsed;
            const [, d, h, mi, s] = m.map(Number);
            return [d ? `${d} 天` : "", h ? `${h} 小时` : "", mi ? `${mi} 分` : "", s && !mi ? `${s} 秒` : ""].filter(Boolean).join(" ");
          })()
        : "";
      const kind = String(e.javaFrameKind || "");
      const interpreted = kind === "j";
      const frameMod = e.javaFrameMod || "";
      const invoke = e.lastPcInvoke || "";
      const frameLabel = interpreted ? "解释执行的 Java 帧" : "Java 帧";
      const invokeTxt = invoke
        ? `，最后停在 ${invoke}${/^invoke/i.test(invoke) ? "（方法调用指令）" : " 指令"}上`
        : "";
      const noteParts = A([
        `崩溃帧以 ${kind || "j"} 开头，是 JVM ${frameLabel}${frameMod ? `（来自 ${frameMod}）` : ""}，不是原生 C 库那类问题${invokeTxt}`,
        e.hsNativeOnlyBare
          ? "hs_err 的 Native frames 只有一行没有源码信息的 C 地址，也没有可读的 Java 调用栈，单凭它还不能定位到具体模组"
          : !e.hsHasJavaFrames
            ? "hs_err 没有给出可读的 Java 调用栈，单凭它还不能定位到具体模组"
            : "",
        "先从 Java 运行时 / JVM 参数和内存稳定性排查，再查涉及这个帧所属类或库的模组 / 光影",
      ]);
      return {
        fault: interpreted
          ? `JVM 解释执行 Java 帧时原生崩溃${sig ? `：${sig}` : ""}`
          : `JVM 运行时原生崩溃${sig ? `：${sig}` : ""}`,
        evidence: A([
          sig ? `hs_err 头是 ${sig}` : "hs_err 报告原生崩溃",
          `，崩溃发生在${frameLabel} ${frame}${frameMod && !frame.includes(frameMod) ? `（来自 ${frameMod}）` : ""}`,
          invoke ? `，最后停在 ${invoke} 指令` : "",
          thr ? `，${thr}` : "",
          dur ? `，此时游戏已经运行了 ${dur}` : "，JVM 还没开始跑游戏就退出",
          e.jvmSummary ? `；运行环境 ${e.jvmSummary}` : "",
        ]).join(""),
        steps: A([
          "换一个完整的 Java 运行时（同版本最新补丁版或当前 LTS 版），当前运行时可能被裁剪或与该架构不匹配",
          e.xmxMB ? `把实例内存从 ${e.xmxMB}M 调小一些，并恢复启动器默认 JVM 参数` : "在启动器里把 JVM 参数恢复默认，别加 -XX:+UseG1GC 之类的手动参数",
          "关闭内存 XMP / CPU 超频后再试，这类崩溃常由内存不稳触发",
          "如果还崩，带 hs_err 文件找启动器或 Java 提供方反馈",
        ]),
        notes: A([
          e.surfaceWarn ? "日志前面的 SurfaceException（窗口最小化时无法获取窗口）只是警告；真正致命的是 hs_err" : "",
          ...noteParts,
        ]),
      };
    }
    if (e.internalError) {
      return {
        fault: "JVM 内部错误（hs_err）",
        evidence: `hs_err 报告 JVM 内部错误：${e.internalError}${e.signal ? `（${e.signal}）` : ""}`,
        steps: [
          "换一个完整的 Java 运行时（重新安装/换版本），这是 JVM 自身报错",
          "更新 FCL / 启动器后再试",
          "不要移除模组或换渲染器，这个错误在 Java 运行时",
          "如果问题仍可复现，请带 hs_err 找启动器或 Java 提供方",
        ],
      };
    }
    if (e.agentCrash) {
      if (e.agentCaller) {
        const agentList = e.agents && e.agents.length ? e.agents.join("、") : "";
        return {
          fault: `模组 ${e.agentCaller.id} 调用 JVM 插桩接口时崩溃（libinstrument.so）`,
          evidence: A([
            "崩溃发生在 libinstrument.so（JVM 插桩本地库），main 线程",
            e.agentCaller.frame
              ? `；调用栈里是 ${e.agentCaller.id}@${e.agentCaller.ver} 的 ${e.agentCaller.frame}`
              : `；调用栈里出现了模组 ${e.agentCaller.id}@${e.agentCaller.ver}`,
            e.agentApi ? ` 调用了 InstrumentationImpl.${e.agentApi}` : "",
            agentList ? `；当前加载的 javaagent：${agentList}` : "",
          ]).join(""),
          steps: A([
            `先更新或临时移出 ${e.agentCaller.id} 模组，它在启动时调用 JVM 插桩接口触发了这个本地崩溃`,
            "再把 FCL 更新到最新版，或在启动器里换一个完整的 Java 运行时",
            agentList
              ? `仍然复现时，再关闭额外 javaagent 排查（当前加载：${agentList}）`
              : "仍然复现时，再关闭额外 javaagent 排查",
            "带 Problematic frame 和 hs_err 一起反馈给启动器或 Java 提供方",
          ]),
        };
      }
      return {
        fault: "启动器插件 / Java Agent 崩溃（libinstrument.so）",
        evidence: A([
          "崩溃发生在 libinstrument.so（Java Agent 的本地库），main 线程",
          e.agents && e.agents.length ? `；当前加载：${e.agents.join("、")}` : "",
          "，不是模组或光影问题",
        ]).join(""),
        steps: [
          "先把 FCL 更新到最新版",
          "到“设置 → 插件管理”关闭 MioLibPatcher 等兼容补丁后再启动",
          "改用不带额外 javaagent 的启动配置；不要先移除模组或换渲染器",
          "仍然复现就把 Problematic frame 和 hs_err 一起反馈给开发者",
        ],
      };
    }
    if (e.jitCompiler) {
      const sigText = A([
        e.nativeCode ? `${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "",
        e.signal ? e.signal : "",
      ]).join(" ") || "原生信号";
      const dur = e.hsElapsed
        ? (() => {
            const m = e.hsElapsed.match(/(\d+)d (\d+)h (\d+)m (\d+)s/);
            if (!m) return "";
            const [, d, h, mi] = m.map(Number);
            return [d ? `${d} 天` : "", h ? `${h} 小时` : "", mi ? `${mi} 分钟` : ""].filter(Boolean).join(" ") || "不到 1 分钟";
          })()
        : "";
      const javaLine = e.hsJre;
      const scope = e.compileTaskScope || "unknown";
      const targetClass = e.compileTaskClass || "";
      const taskAdvice = scope === "mod"
        ? `编译任务明确指向 ${targetClass}：先按完整类名对照模组列表和 jar 确认所属模组或依赖，更新到支持当前 Minecraft 与 Java 的版本；无法定位时，临时移出最近新增或更新的模组后逐个加回`
        : scope === "jdk"
          ? "编译任务指向 JDK 内部类，优先更新 Java 到同版本最新补丁版或换用稳定 LTS，并恢复默认 JVM 参数"
          : scope === "vanilla"
            ? "编译任务指向原版类，先更新 Java、显卡驱动与渲染类模组；原版类也可能受到 Mixin 或渲染改写影响，不能仅凭类名排除模组"
            : scope === "loader"
              ? "编译任务指向加载器类，先更新加载器及相关兼容补丁，再核对它们与当前 Java、Minecraft 版本是否匹配"
              : "编译任务没有可确认的非 JDK 类名，不能只凭 CompilerThread 断定是 Java 或模组：先回退最近新增/更新的模组，保留一份可复现的模组组合";
      return {
        fault: A([
          "JVM 编译器（C2）崩溃",
          scope === "mod" && targetClass ? `，编译目标为 ${targetClass}` : "",
        ]).join(""),
        evidence: A([
          `hs_err 报告 ${sigText}`,
          e.compileTask ? `；崩溃发生在 ${e.jitCompiler} CompilerThread，当时正在编译 ${e.compileTask}` : `；崩溃发生在 ${e.jitCompiler} CompilerThread`,
          scope === "jdk" ? "；编译任务是 JDK 内部类" : "",
          scope === "vanilla" ? "；编译任务是原版类" : "",
          scope === "loader" ? "；编译任务是加载器类" : "",
          scope === "mod" && targetClass ? `；编译任务是 ${targetClass}，需按类名追查所属模组或依赖` : "",
          scope === "unknown" && e.compileTask ? "；该任务名不足以确认所属模组" : "",
          `，崩溃帧是 ${mod}${off}`,
          dur ? `；崩溃前游戏已运行 ${dur}` : "",
          javaLine ? `；运行环境 ${javaLine}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          taskAdvice,
          "在启动器里把额外 JVM 参数恢复默认，去掉与 JIT、GC 或内存预分配有关的手动调优参数",
          e.logHasTieredStop
            ? "日志里已有 -XX:TieredStopAtLevel=1，可用它只启用 C1 来验证；能进游戏但会略卡"
            : "需要验证 JIT 影响时可临时加 -Xint 只跑解释器（能进游戏但会明显变慢），观察是否不再崩溃",
          "更新 Java 运行时后再试；Android 端可在启动器里选内置的 Java 运行时",
          "按上述分流处理后仍复现，再关闭内存 XMP/CPU 超频并检查系统稳定性",
          A([
            "仍然复现就带上完整 hs_err 日志",
            e.logHasReplayPid ? "、replay_pid 文件" : "",
            "、崩溃时的模组列表和最近改动记录反馈",
          ]).join(""),
        ]),
        notes: A([
          scope === "mod"
            ? "CompilerThread 只说明崩溃发生在编译过程中；编译目标已经指向具体类，应先查该类所属模组，不能一概归为 Java 自身故障"
            : scope === "unknown"
              ? "C2 CompilerThread 是崩溃位置，不是根因证明；混淆或缺失的编译任务不能用来武断排除模组"
              : "C2 CompilerThread 是崩溃位置，不单独构成根因证明；按编译任务和复现结果继续分流",
          dur ? `崩溃发生在游戏已运行 ${dur} 之后，不是启动阶段的问题` : "",
        ]),
      };
    }
    if (/jemalloc/i.test(mod)) {
      const gb = e.xmxMB ? Math.round((e.xmxMB / 1024) * 10) / 10 : 0;
      return {
        fault: "JVM 原生崩溃（jemalloc 内存分配器）",
        evidence: `崩溃帧是 ${mod}${off}，这是 Windows 上的原生内存分配器，不是模组的 Java 异常${e.xmxMB ? `；实例分配了 ${e.xmxMB}M（约 ${gb}G）` : ""}`,
        steps: A([
          e.xmxMB
            ? `把实例分配内存从 ${e.xmxMB}M（约 ${gb}G）调小，给系统留出余量，重新启动游戏后再试`
            : "把实例分配内存调小，给系统留出余量，重新启动游戏后再试",
          e.logHasAlwaysPreTouch
            ? "启动器里额外的 JVM 参数先恢复默认，特别是 -XX:+AlwaysPreTouch"
            : "启动器里额外的 JVM 参数先恢复默认，去掉手动调优 / 预分配类参数",
          "更新 Java 和启动器后再试",
          "如果游戏仍然崩溃，请暂时移出光影和渲染类模组，再逐个加回",
        ]),
      };
    }
    if (/^(libjvm|jvm)\.(so|dll|dylib)$/i.test(mod)) {
      return {
        fault: `JVM 自身原生崩溃${e.nativeCode ? `（${e.nativeCode}）` : e.signal ? `（${e.signal}）` : ""}（${mod}）`,
        evidence: A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          e.signal ? `，信号 ${e.signal}` : "",
          `；崩溃帧落在 ${mod}${off}，是 JVM 自己的原生代码`,
          e.jvmSummary ? `；运行环境 ${e.jvmSummary}` : "",
          "，崩溃位置在 JVM 原生代码；相关模组是否触发仍需看 Java 帧，不能仅凭库名排除",
          e.javaStackTop ? `；崩溃前最近的 Java 帧是 ${e.javaStackTop}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          e.logHasAlwaysPreTouch
            ? "先把启动器里的 JVM 参数恢复默认，尤其是过大的 -Xmx 和 -XX:+AlwaysPreTouch"
            : "先把启动器里的 JVM 参数恢复默认，尤其是过大的 -Xmx 和手动调优参数",
          e.xmxMB ? `把实例分配内存从 ${e.xmxMB}M（约 ${Math.round((e.xmxMB / 1024) * 10) / 10}G）调小，给系统留余量` : "把实例分配内存调小，给系统留余量",
          "重新安装或换一个完整的 Java 运行时（同版本最新补丁版更稳）",
          "更新启动器后再试；如果游戏仍然崩溃，请看 hs_err 里崩溃前的 Java 帧，暂时移出对应模组",
        ]),
      };
    }
    // 崩溃帧落在显卡驱动的 OpenGL/Vulkan 本地库里（Intel/AMD/NVIDIA 的 DLL 命名特征）
    const gpuDriver =
      /^(?:ig(?:xe?lpic|xp?ic|4icd|7icd|9icd|10icd|11icd)|atio6axx|atioglxx|atig6pxx|atidxx|amdvlk|amdgvapi|nvoglv|nvd3dum|nvwgf2um|nvopencl)/i.test(mod);
    if (gpuDriver && !e.mobile) {
      const vendor = /^(?:ig)/i.test(mod) ? "Intel" : /^(?:atio|atidxx|amd)/i.test(mod) ? "AMD" : "NVIDIA";
      return {
        fault: `显卡驱动原生崩溃${e.nativeCode ? `（${e.nativeCode}）` : ""}${mod ? ` / ${mod}` : ""}`,
        evidence: A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          `；崩溃帧是 ${mod}${off}`,
          `，这是 ${vendor} 显卡驱动提供的图形库`,
          e.osName ? `；系统 ${e.osName}` : "",
          e.javaStackTop ? `；崩溃前的 Java 帧 ${e.javaStackTop}` : "",
        ]).join(""),
        steps: A([
          "先到显卡官网（Intel / AMD / NVIDIA）下载并安装最新驱动，装完重启电脑",
          "驱动更新后还崩，就在游戏里关闭光影、把渲染距离调低，再启动一次",
          "仍然崩溃的话，试试关闭游戏内的各向异性过滤/抗锯齿等高级画面选项",
          "别急着删模组：这个崩溃发生在显卡驱动里，和存档、模组数据无关",
        ]),
        notes: [
          "这是显卡驱动的图形库崩溃（hs_err 里的原生崩溃），不是相关模组的 Java 异常",
        ],
      };
    }
    // macOS 的 OpenGL 框架（GLEngine / GLDriver）：苹果已废弃 OpenGL，GL 调用都转成 Metal，
    // 崩溃在这里说明是系统图形栈 + 渲染器/光影的组合问题，不是相关模组的 Java 异常
    if (/^GLEngine$/i.test(mod) && e.macGlFramework) {
      const hw = A([
        e.cpuBrand || e.glRenderer ? `${e.cpuBrand || e.glRenderer} 芯片` : "",
        e.glVersion ? `系统只提供 ${e.glVersion}` : "",
        e.macOsVersion ? `系统 ${e.macOsVersion}` : "",
      ]).join("，");
      return {
        fault: `macOS 的 OpenGL 框架崩溃${e.signal ? `（${e.signal}）` : ""} / GLEngine`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          `；崩溃帧是 GLEngine${off}（gleUpdateCtxDirtyStateForBufStampChange），这是 macOS 自带的 OpenGL 框架，苹果早已停止维护，它只是把 OpenGL 调用转成 Metal`,
          hw ? `；这台机器是 ${hw}` : "",
          e.javaStackTop ? `；崩溃前最后一次 GL 调用是 ${e.javaStackTop}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          "先关掉光影（Iris 里的光影包换成“无”），把渲染距离、画质调低，再启动一次；光影最容易把大量 GL 调用堆到系统 OpenGL 框架上",
          "把 Iris / Sodium 这两个渲染模组更新到支持当前 Minecraft 版本的最新版，旧版常给系统 OpenGL 传不合法的缓冲数据",
          e.logHasAlwaysPreTouch
            ? "启动器里的 JVM 参数恢复默认（去掉 -XX:+AlwaysPreTouch 之类的手动参数），把实例内存调小一些再试"
            : "启动器里的 JVM 参数恢复默认（去掉手动调优类参数），把实例内存调小一些再试",
          "更新启动器和 Java 到最新版后再启动一次；仍然崩就换一个更轻量的光影包，或暂时不装光影玩",
        ]),
        notes: [
          "崩溃发生在 macOS 自带的 OpenGL 框架里（苹果已废弃 OpenGL），不是存档坏了，也不是相关模组的 Java 异常",
          "日志里“Failed to create shader rendering pipeline, disabling shaders”是光影加载失败后的自动降级，游戏还能继续跑；真正结束进程的是这次的 hs_err",
        ],
      };
    }
    // 系统 GLES 驱动库：libGLESv2_mtk.so（MediaTek/Mali）、libGLESv2_adreno.so（高通）、
    // libGLESv2_mali.so、libGLESv2_powervr.so —— 崩溃在设备 GPU 驱动里，不是模组的 Java 异常
    const systemGles = /^lib(?:GLESv2|GLESv1|EGL)_(?:mtk|adreno|mali|powervr|sgx|img)/i.test(mod);
    if (systemGles) {
      const vendor = /mtk|mali|powervr|sgx|img/i.test(mod) ? "MediaTek / Mali 系 GPU" : "Qualcomm Adreno GPU";
      const callerMod = e.angleCallerClass || "";
      const callerJar = e.angleCallerJar || "";
      return {
        fault: `GPU 驱动原生崩溃${e.signal ? `（${e.signal}）` : ""}（${mod}）`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          `；崩溃帧是 ${mod}${off}`,
          `，这是 ${vendor} 的 OpenGL ES 驱动库`,
          callerMod ? `；崩溃前最后一个模组 Java 帧来自 ${callerMod}${callerJar ? `（${callerJar}）` : ""}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          "先把游戏内的光影关闭，把渲染距离、各向异性过滤、抗锯齿等画面选项调低，再启动一次",
          callerMod ? `再临时停用 ${callerJar || callerMod.split(".").pop()} 这个模组，确认是不是它的画面调用触发的` : "把光影和渲染优化类模组（Sodium / Iris / Embeddium 等）移出，确认是否由它们触发",
          "更新手机系统的 GPU 驱动 / 系统更新，并更新启动器与渲染器后再试",
          "换个渲染器（Zink / Krypton Wrapper）对照测试，确认是驱动还是渲染器的问题",
        ]),
        notes: [
          "崩溃发生在手机 GPU 驱动的图形库里，不是相关模组的 Java 异常；删存档、重装整合包都没用",
        ],
      };
    }
    // FCL 的 Krypton / gl4es 渲染器原生库（libng_gl4es.so）
    if (/libng_gl4es/i.test(mod)) {
      const rn = e.renderer || "Krypton Wrapper";
      return {
        fault: `渲染器 ${rn} 的 gl4es 原生库崩溃${e.signal ? `（${e.signal}）` : ""} / ${mod}`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          `；崩溃帧是 ${mod}${off}`,
          `，这是 gl4es 的 OpenGL 转译原生库；当前渲染器是 ${rn}`,
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          e.logHasMobileGlues
            ? `在 FCL 里把渲染器从 ${rn} 换成 Zink 或其它渲染器，重新启动后再试`
            : `在 FCL 里把渲染器从 ${rn} 换成另一个渲染器（例如 Zink），重新启动后再试`,
          "更新 FCL 和渲染器插件到最新版，并清理渲染器缓存",
          e.renderMods && e.renderMods.length
            ? `还崩就暂时关闭光影/移出渲染类模组（日志里有 ${e.renderMods.slice(0, 3).join("、")}）做对照`
            : "还崩就暂时关闭光影、把渲染距离调低做对照",
          "不要先删存档或普通模组：崩溃在 gl4es 渲染器原生库里",
        ]),
      };
    }
    // MobileGlues 渲染器把 GL 调用转给 ANGLE（libGLESv2_angle.so / libEGL_angle.so），
    // 崩溃帧落在 ANGLE 的图形库里且 native 栈经过 glRenderbufferStorage 等，属于渲染器/驱动问题
    const angleLib = /^lib(?:GLESv2|GLESv1|EGL)_angle(?:\.so)?/i.test(mod);
    if (angleLib && e.mobileGlues) {
      const callerMod = e.angleCallerClass || "";
      const callerJar = e.angleCallerJar || "";
      return {
        fault: `渲染器 MobileGlues 原生崩溃${e.signal ? `（${e.signal}）` : ""} / ${mod}`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          `；崩溃帧是 ${mod}${off}`,
          "，这是 MobileGlues 使用的 ANGLE 图形库（GL → ANGLE 转译）",
          callerMod ? `；崩溃前的 Java 调用帧来自 ${callerMod}${callerJar ? ` ${callerJar}` : ""}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          "把渲染器 MobileGlues 换成 Krypton Wrapper 或 Zink，或把 MobileGlues 更新到最新版后再启动",
          callerMod ? `先临时停用日志里崩溃调用链上的 ${callerJar || callerMod.split(".").pop()} 模组，验证是否由它的画面调用触发` : "先把光影和渲染类模组移出，验证是否由它们触发",
          "同时把光影关闭、把渲染距离调低再试",
          "别先删存档或重装整合包：这是渲染器的原生图形库崩溃，不是模组数据损坏",
        ]),
        notes: [
          "这不是相关模组的 Java 异常：崩溃发生在 MobileGlues 转译给 ANGLE 的原生图形库里",
        ],
      };
    }
    const isAddr = /^0x[0-9a-f]+$/i.test(mod);
    return {
      fault: `原生崩溃${e.nativeCode ? `（${e.nativeCode}）` : e.signal ? `（${e.signal}）` : ""}${mod && !isAddr ? ` / ${mod}` : ""}`,
      evidence: isAddr
        ? A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          `，崩溃地址 ${mod} 不在已加载模块里（JIT 代码段）`,
          e.javaStackTop ? `；最近的 Java 帧是 ${e.javaStackTop}` : "",
          e.nativePlatform ? `（${e.nativePlatform}）` : "",
          "，属于 JVM 外的原生代码崩溃",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join("")
        : A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          e.signal ? `，信号 ${e.signal}` : "",
          `；崩溃帧是 ${mod || "本地库"}${off}`,
          `，运行环境 ${e.jvmSummary || "Java"}${e.osName ? ` / ${e.osName}` : ""}，属于 JVM 外的原生代码崩溃`,
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
      steps: A([
        "先把光影和渲染类模组移出，确认是否由它们触发",
        "启动器里的 JVM 参数恢复默认，再更新 Java 和启动器",
        "移除带本地库（.dll/.so）的模组后重试",
      ]),
    };
  }

  if (e.type === "missing_library") {
    return {
      fault: `缺少前置库 ${e.libName}`,
      evidence: `模组 ${e.modId} 创建实例时找不到 ${e.cls}，说明 ${e.libName} 没装或版本不对`,
      steps: [
        `安装与当前 Minecraft 版本匹配的 ${e.libName}`,
        `已经装过的话，删掉旧版本，只保留一个 ${e.libName}`,
        `不需要 ${e.modId} 的话，把它移除`,
      ],
    };
  }

  if (e.type === "env_version_mismatch") {
    const reqs = e.reqs || [];
    const allMc = reqs.length > 0 && reqs.every((r) => r.target === "Minecraft");
    if (allMc) {
      const ids = reqs.map((r) => r.id).join("、");
      return {
        fault: "模组支持的 Minecraft 版本与当前实例不匹配",
        evidence: reqs
          .map(
            (r) =>
              `${r.id} 需要 Minecraft ${formatRange(r.range).replace(/^等于\s*/, "")}，当前 ${cleanVersion(r.actual)}`
          )
          .join("；"),
        steps: [
          `移除不匹配的模组：${ids}`,
          `或者把实例的 Minecraft 换成这些模组支持的版本（当前 ${cleanVersion(reqs[0].actual)}）`,
          `不要只改 ${metaFilesLabel(e)} 里的版本号，加载器仍会拒绝`,
        ],
      };
    }
    // Fabric 的 "Fix:" 行会直接给“把模组换成兼容版本”的建议，这比改 Minecraft/Java 更现实
    const replaceSugg = e.fixReplace || [];
    const modIds = Array.from(new Set(reqs.map((r) => r.id)));
    // 实例的基础环境：加载器 / Minecraft / Java。这些不能为模组随手改，但必须在步骤里点名版本要求
    const isEnvTarget = (r) => /^(Minecraft|Java|Fabric Loader|NeoForge|Forge)$/i.test(r.target);
    const envTargets = [];
    for (const r of reqs) if (isEnvTarget(r) && !envTargets.some((x) => x.target === r.target)) envTargets.push(r);
    const depTargets = reqs.filter((r) => !isEnvTarget(r));
    const steps = [];
    // 1) 环境类要求先点名（按日志里出现的顺序）：换模组版本时要对着这些数字选
    for (const r of envTargets) {
      const want = formatRange(r.range);
      if (/^Java$/i.test(r.target)) {
        steps.push(`当前 Java 是 ${cleanVersion(r.actual)}，模组要求 ${want}：把启动器使用的 Java 换成 ${want} 的版本，再重新启动游戏`);
      } else if (/^Minecraft$/i.test(r.target)) {
        steps.push(`当前 Minecraft 是 ${cleanVersion(r.actual)}，模组要求 ${want}：把模组换成支持当前 ${cleanVersion(r.actual)} 的版本，或把游戏换到 ${want} 的版本再用这些模组`);
      } else {
        steps.push(`当前 ${r.target} 是 ${cleanVersion(r.actual)}，模组要求 ${want}：要么换支持当前 ${cleanVersion(r.actual)} 的模组版本，要么给这些模组单独开一个满足 ${want} 的实例，不要直接改这个实例`);
      }
    }
    // 2) 日志给出的“换模组版本 / 换前置版本”建议
    const shown = new Set();
    for (const s of replaceSugg) {
      if (shown.has(s.id)) continue;
      shown.add(s.id);
      const envs = (s.envs || []).map((x) => {
        const str = String(x);
        const mm = str.match(/^(minecraft|java|[\w.-]+)\s+(.+)$/i);
        if (!mm) return str;
        const label = /^(minecraft|java)$/i.test(mm[1]) ? mm[1][0].toUpperCase() + mm[1].slice(1).toLowerCase() : mm[1];
        return `${label} ${mm[2]}`;
      });
      steps.push(A([
        `把 ${s.name ? `${s.name}（${s.id}）` : s.id}${s.version ? ` ${s.version}` : ""} 换成支持当前环境的版本`,
        s.want ? `（日志建议：${s.want}）` : "",
        envs.length ? `（日志建议的目标环境：${envs.join(" / ")}）` : "",
      ]).join(""));
    }
    if (!replaceSugg.length && modIds.length) {
      steps.push(`把 ${modIds.join("、")} 换成支持当前 Minecraft ${cleanVersion(reqs.find((r) => r.target === "Minecraft")?.actual || reqs[0].actual)} 和当前 Java 的版本；模组主页一般标注了支持的版本区间`);
    }
    // 3) 依赖类（前置模组）差版本：可以直接升级那个前置
    for (const r of depTargets) {
      steps.push(`如果选择保留 ${r.id}，就把前置 ${r.target}（${r.targetId || ""}）升到 ${formatRange(r.range)} 以上，当前是 ${cleanVersion(r.actual)}`);
    }
    if (e.fixRemove && e.fixRemove.length) {
      steps.push(`日志里还建议移除 ${e.fixRemove.map((r) => `${r.name}（${r.id}）`).join("、")}`);
    }
    steps.push(`不想折腾版本的话，先把 ${modIds.join("、")} 移出 mods 确认游戏能进，再逐个找兼容版本`);
    steps.push(`不要只改 ${metaFilesLabel(e)} 里的版本号，加载器仍会拒绝`);
    return {
      fault: "模组要求的版本与当前环境不匹配",
      evidence: A([
        reqs
          .map((r) => {
            const lo = String(r.range || "").replace(/^\[|\]|\)$/g, "").split(",")[0].trim();
            return `${r.id} 需要 ${r.target} ${formatRange(r.range)}，当前 ${cleanVersion(r.actual)}（日志原文：模组 '${r.name || r.id}' (${r.id}) 需要 模组 '${r.target}' (${(r.targetId || r.target).toLowerCase()}) 的 ${lo || formatRange(r.range)} 及以上版本，但已经安装了的版本 ${r.actual} 不对）`;
          })
          .join("；"),
        e.fixRemove && e.fixRemove.length ? `；日志建议同时移除 ${e.fixRemove.map((r) => r.id).join("、")}` : "",
      ]).join(""),
      steps: A(steps),
    };
  }

  if (e.type === "fabric_conflict") {
    const seen = new Set();
    const lines = [];
    for (const c of e.conflicts || []) {
      const key = `${c.aId}|${c.bId}|${c.range}|${c.installed}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(
        c.kind === "dep"
          ? `${c.a} 需要 ${c.b} ${c.range}，当前是 ${cleanVersion(c.installed)}`
          : `${c.a} 与 ${c.b} ${cleanVersion(c.installed)} 不兼容（要求 ${c.range}）`
      );
    }
    const names = Array.from(new Set((e.conflicts || []).flatMap((c) => [c.aId, c.bId])));
    return {
      fault: `模组版本冲突（${names.slice(0, 2).join(" ↔ ")}）`,
      evidence: lines.join("；"),
      steps: [
        `按冲突链把 ${names.join(" / ")} 调到互相兼容的版本`,
        "日志给出“替换/移除”建议时优先照做；先动兼容补丁，别先删核心模组",
        `没有兼容组合就二选一：移除 ${names.slice(0, 2).join(" 或 ")} 中的一个`,
        "修改完成后重新启动游戏，Fabric 会重新解析依赖",
      ],
    };
  }

  if (e.type === "dep_version_mismatch") {
    const range = formatRange(e.depRange);
    // 被要求的前置版本在日志里被脱敏（**.**.**.**）时，“大于等于 日志里被遮挡的版本”读不通，改成“更新版本”
    const depMasked = /日志里被遮挡的版本/.test(range);
    const modMasked = /日志里被遮挡的版本/.test(cleanVersion(e.modVersion));
    const reqText = depMasked
      ? `比现在新的 ${e.depId}（日志里要求的版本号被脱敏成 **.**.**.**）`
      : `${e.depId} ${range}`;
    return {
      fault: "前置模组版本不匹配",
      evidence: A([
        modMasked
          ? `${e.modName || e.modId}（日志里版本号被遮挡）需要 ${reqText}`
          : `${e.modId} ${cleanVersion(e.modVersion)} 需要 ${reqText}`,
        `，当前装的是 ${e.depId} ${cleanVersion(e.current)}`,
        "，版本太低所以加载被拒绝",
      ]).join(""),
      steps: A([
        depMasked
          ? `把 ${e.depId} 从 ${cleanVersion(e.current)} 换成比现在更新的版本（日志里要求的版本号被脱敏成 **.**.**.**，装最新版即可），要支持当前 Minecraft 和模组加载器`
          : `把 ${e.depId} 从 ${cleanVersion(e.current)} 换成满足 ${range} 的版本，要支持当前 Minecraft 和模组加载器`,
        `也可以反过来，把 ${modMasked ? (e.modName || e.modId) : e.modId} 换成还支持 ${e.depId} ${cleanVersion(e.current)} 的旧版本`,
        `换完启动一次；如果 ${e.depId} 的更新版又要求更高版本的其它模组，按日志里新的“更多信息”继续调`,
      ]),
      notes: [
        "这是加载器在开游戏前就检查出来的，不是游戏本身出错；不用动存档",
      ],
    };
  }

  if (e.type === "dep_version") {
    return {
      fault: "前置模组版本不符合要求",
      evidence: `${e.modId} 要求 ${e.depId} ${formatRange(e.depRange)}`,
      steps: A([
        `在 ${e.depId} 的发布页选择满足 ${formatRange(e.depRange)} 要求的版本`,
        `确认该文件支持当前 Minecraft、模组加载器及 ${e.modId}，再替换已安装的旧文件`,
        `若不想升级，移除 ${e.modId}`,
      ]),
    };
  }

  if (e.type === "version_mismatch") {
    const range = formatRange(e.expected);
    const loaderName = /neo/i.test(e.target)
      ? "NeoForge"
      : /forge/i.test(e.target)
        ? "Forge"
        : /fabric/i.test(e.target)
          ? "Fabric Loader"
          : "";
    if (loaderName) {
      if (e.brokenMod) {
        const bm = e.brokenMod;
        return {
          fault: `${loaderName} 版本不符合要求，且 ${bm.modName} 安装不完整`,
          evidence: `${e.modId} 需要 ${loaderName} ${range}（当前 ${e.actual}）；同时 ${bm.modName} 缺少自己的类 ${bm.modClass}`,
          steps: [
            `选择支持当前 Minecraft 且满足 ${range} 要求的 ${loaderName} 版本`,
            `重新下载与当前 Minecraft 对应的 ${bm.modName}，删掉旧版本和重复 jar`,
            "两个问题都会阻止启动，先都处理完再重新启动游戏",
            e.logHasModsToml ? "不要只改 mods.toml 里的版本号" : "不要只改配置文件里的版本号",
          ],
        };
      }
      // 同一个模组的要求清单里可能还有没装的前置：一起列出来，否则玩家换完加载器还是进不去
      const others = (e.depIssues || []).filter((d) => d.id !== e.target);
      const missOthers = others.filter((d) => d.missing);
      const badOthers = others.filter((d) => !d.missing);
      const masked = /\*/.test(String(e.expected || ""));
      // 日志里加载器版本可能被脱敏（neoforge **.**.**.** or above），这时说清“要升到更新版本”而不是念遮挡号
      const loaderLine = masked
        ? `${e.modId} 需要比现在更新的 ${loaderName}（日志里要求的版本号被脱敏成 **.**.**.**）`
        : `${e.modId} 需要 ${loaderName} ${range}`;
      const loaderStep = masked
        ? `把 ${loaderName} 升级到最新版（当前 ${e.actual} 太旧了，${e.modId} 要求更高；日志里具体版本号被脱敏成 **.**.**.**）`
        : `选择支持当前 Minecraft 且满足 ${range} 要求的 ${loaderName} 版本，安装后重新启动游戏`;
      const extraEv = [
        ...badOthers.map((d) => `${e.modId} 需要 ${d.id} ${formatRange(d.range)}，当前是 ${cleanVersion(d.actual)}`),
        ...missOthers.map((d) => `${e.modId} 需要 ${d.id} ${formatRange(d.range)}，当前没有安装`),
      ];
      return {
        fault: A([
          `${e.modId} 要求不同版本的 ${loaderName}`,
          missOthers.length ? `，还缺少 ${Array.from(new Set(missOthers.map((d) => d.id))).join("、")}` : "",
        ]).join(""),
        evidence: [`${loaderLine}，当前实例是 ${e.actual}`, ...extraEv].join("；"),
        steps: A([
          loaderStep,
          ...badOthers.map((d) => `把 ${d.id} 换成满足 ${formatRange(d.range)} 的版本（当前 ${cleanVersion(d.actual)}）`),
          ...missOthers.map((d) => `安装 ${d.id}（${formatRange(d.range)}），和 ${e.modId} 一起放进 mods`),
          `或者移除 ${e.modId}，或换成支持 ${loaderName} ${e.actual} 的旧版本`,
          missOthers.length || badOthers.length
            ? "加载器和前置都满足之后才能进游戏，缺一个都会停在加载阶段"
            : `不要只改 ${metaFilesLabel(e)} 里的版本号，会继续崩`,
        ]),
      };
    }
    if (/^minecraft$/i.test(e.target || "")) {
      return {
        fault: "模组与游戏版本不兼容",
        evidence: `模组 ${e.modId} 要求 Minecraft ${range}，当前实例是 ${e.actual}`,
        steps: A([
          `把 ${e.modId} 换成支持 Minecraft ${e.actual} 的版本`,
          `没有对应版本就移除 ${e.modId}，或另建一个 ${range} 的实例`,
          `不要只改 ${metaFilesLabel(e)} 里的版本号，会继续崩`,
        ]),
      };
    }
    const depName = e.target || e.depId || "前置模组";
    const pos = rangePosition(e.expected, e.actual);
    const masked = /\*|\{MINECRAFT_USERNAME\}/.test(String(e.expected || "")) || /\*|\{MINECRAFT_USERNAME\}/.test(String(e.actual || ""));
    const maskedNote = masked
      ? (String(e.expected || "").includes("{MINECRAFT_USERNAME}") || String(e.actual || "").includes("{MINECRAFT_USERNAME}")
        ? "日志里版本号被脱敏成占位符 {MINECRAFT_USERNAME}"
        : "日志里版本号被脱敏成占位符 **")
      : "";
    // 同一份依赖清单里还有“没装”或“版本不对”的其他项时，逐条给出，避免只处理第一个
    const issues = (e.depIssues || []).filter((d) => d.id !== depName);
    if (issues.length) {
      const missList = issues.filter((d) => d.missing);
      const badList = issues.filter((d) => !d.missing);
      return {
        fault: A([
          `${depName} 版本不符合要求`,
          missList.length ? `，还缺少 ${missList.map((d) => d.id).join("、")}` : "",
        ]).join(""),
        evidence: A([
          `${e.modId} 要求 ${depName} ${range}，当前版本为 ${e.actual}`,
          maskedNote ? `（${maskedNote}）` : "",
          ...badList.map((d) => `；${d.modId} 要求 ${d.id} ${formatRange(d.range)}，当前 ${cleanVersion(d.actual)}`),
          ...missList.map((d) => `；${d.modId} 要求 ${d.id} ${formatRange(d.range)}，但实例里没有安装`),
        ]).join(""),
        steps: A([
          masked
            ? `先处理 ${depName}：${maskedNote}，按当前 Minecraft 和模组加载器到 ${depName} 发布页选对应版本`
            : `先处理 ${depName}：选择满足 ${range} 要求、且支持当前 Minecraft 和模组加载器的版本`,
          ...badList.map((d) => `再处理 ${d.id}：换成满足 ${formatRange(d.range)} 的版本（当前 ${cleanVersion(d.actual)}）`),
          ...missList.map((d) => `还要安装 ${d.id}（满足 ${formatRange(d.range)}），放在 mods 文件夹里`),
          `这些缺依赖都是 ${e.modId} 启动前被检查出来的，全部处理完才能进游戏`,
          `修改 ${metaFilesLabel(e)} 的版本声明无法保证接口兼容`,
        ]),
      };
    }
    return {
      fault: `${depName} 版本不符合要求（${e.modId} 需要 ${range}）`,
      evidence: A([
        `${e.modId} 要求 ${depName} ${range}，当前版本为 ${e.actual}`,
        maskedNote ? `（${maskedNote}）` : "",
        pos === "high" ? `，比要求的上限还新（需要降级而不是升级）` : "",
        pos === "low" ? `，低于要求的下限` : "",
      ]).join(""),
      steps: A([
        masked
          ? `到 ${depName} 发布页选支持当前 Minecraft 和模组加载器的版本（${maskedNote}，不要照搬占位符当版本号）`
          : pos === "high"
            ? `把 ${depName} 换成 ${range} 范围内的版本（${cleanVersion(e.actual)} 太新，要降级）`
            : `选择满足 ${range} 要求、且支持当前 Minecraft 和模组加载器的 ${depName} 版本`,
        `也可选择支持当前 ${depName} 版本的 ${e.modId}，没有兼容版本时再考虑暂时移除`,
        `修改 ${metaFilesLabel(e)} 的版本声明无法保证接口兼容`,
      ]),
    };
  }

  if (e.type === "ferrite_radium") {
    const vers = A([
      e.ferriteVer ? `FerriteCore ${e.ferriteVer}` : "",
      e.radiumVer ? `Radium ${e.radiumVer}` : "",
    ]).join(" / ");
    return {
      fault: "FerriteCore 与 Radium 冲突（模组兼容问题）",
      evidence: A([
        e.ferriteRaw || "FerriteCore 的 CrashNeighborTable 检测到 Radium 直接访问方块状态邻接表",
        "：两个模组对邻接表的实现冲突",
        vers ? `（当前 ${vers}）` : "",
      ]).join(""),
      steps: [
        "在 FerriteCore 配置中启用 populateNeighborTable，然后重启",
        "把 FerriteCore 和 Radium 更新到互相兼容的版本",
        "仍然冲突就二选一：移除 FerriteCore，或移除 Radium",
      ],
      notes: [
        "这是两个模组的兼容冲突，属于模组问题；不是 Java、内存或光影问题",
        "在留哪一个是取舍：要性能就留 Radium，要更省内存就留 FerriteCore",
      ],
    };
  }

  if (e.type === "invalid_rl") {
    const mod = e.rlMod || null;
    return {
      fault: "资源标识符含非法字符（ResourceLocation / Identifier）",
      evidence: A([
        `${e.rlException || "ResourceLocationException"}：${e.rl ? `非法标识符 ${e.rl}` : "路径含不允许的字符"}`,
        mod ? `；异常发生在 ${mod} 的加载入口` : "",
      ]).join(""),
      steps: [
        mod
          ? `检查 ${mod} 创建该标识符的代码、配置或数据文件，并更新到修复此 ID 的版本`
          : `根据异常栈和标识符 ${e.rl || "日志中的 ID"} 找到创建它的模组、数据包或配置，再核对格式要求`,
        "在测试副本中隔离对应组件验证；只有确认由它触发后，才暂时停用或移除",
        "如果 ID 来自数据包或配置，先备份并修正生成该 ID 的来源，不要直接改正式存档",
      ],
    };
  }

  if (e.type === "payload_side") {
    const mods = (e.payloadMods || []).slice(0, 3);
    const list = mods.length ? mods.join("、") : "日志里点名的发包模组";
    const steps = [
      "不建议使用 Forbric 这类 Fabric + NeoForge 融合内核：换回纯 Fabric 或纯 NeoForge 的对应版本，这是唯一稳定的解",
      `换回单一加载器后，再按需保留或更新日志点名的发包模组：${list}`,
      "确实要继续用 Forbric，也不要在正式整合包上用 beta 版本，更不要靠逐个移除模组硬凑",
    ];
    if (e.forbric) {
      steps.unshift("日志已确认使用 Forbric 融合加载器：直接换回纯 Fabric / 纯 NeoForge，不建议在 Forbric 上继续排查");
    }
    return {
      fault: e.forbric
        ? "Forbric 融合加载器兼容性崩溃（不建议使用）"
        : "客户端网络包方向错误（Payload 被当成发给服务端）",
      evidence: e.payloads && e.payloads.length
        ? `客户端专用包 ${e.payloads[0]} 被子加载器/内核按服务端包校验`
        : "日志出现 Payload ... may not be sent to the server",
      steps,
      notes: [
        "这是加载器/融合内核把客户端专用包走错了方向，不是模组损坏，也不是渲染器或光影问题",
        "不要用换渲染器、关闭光影来排查这类崩溃，方向不对",
      ],
    };
  }

  if (e.type === "forge_patch_missing") {
    const fw = loadersLabel(e);
    if (e.libraryDirMissing) {
      return {
        fault: `${fw} 找不到 libraries 目录`,
        evidence: `启动补丁后的 ${fw} 时抛 IllegalStateException: Library directory: \`${e.libraryDirMissing}\` does not exist，调用栈停在 ForgeProdLaunchHandler.getMinecraftPaths，${fw} 拿不到 Maven 库目录`,
        steps: [
          `在启动器里删除这个版本，然后重新安装对应的 ${fw}，让启动器重新生成 libraries`,
          "确认 libraries 目录和 versions 目录在同一层，没有被移动或删掉",
          "手动整理过 .minecraft 目录的话，改回启动器默认路径再启动",
          "装好后先用原版启动器进一次，确认能启动再装模组",
        ],
        notes: [
          `${fw} 只报 libraries 目录不存在，不是补丁 jar 缺失，所以不会出现 .forge_patched_minecraft 路径`,
          `不要手动建一个空的 libraries 目录，${fw} 要的是里面完整的库文件`,
        ],
      };
    }
    return {
      fault: `${fw} 安装不完整`,
      evidence: e.patchMissingFile
        ? `加载器报安装已损坏，并缺少必需的 ${e.patchMissingFile}：补丁后的游戏 jar 没有正确生成`
        : `${fw} 找不到 .forge_patched_minecraft，说明补丁后的游戏 jar 没有正确生成`,
      steps: [
        `在启动器里删除这个版本，然后重新安装对应的 ${fw}`,
        "不要手动替换版本 jar 或单独补 libraries 里的文件",
        `如果用的是 FCL，先更新到最新版；如果仍然失败，请换一个 ${fw} 版本试试`,
        "装好后确认版本目录里的游戏 jar 是启动器自动生成的，不是手动放进去的",
      ],
    };
  }

  if (e.type === "asm_module_conflict") {
    return {
      fault: "ASM / 模块路径冲突",
      evidence: e.asmRaw
        ? `${e.asmRaw}；同一个 ASM 库同时出现在 JVM 模块路径和 classpath`
        : "同一个 ASM 库同时出现在 JVM 模块路径和 classpath",
      steps: [
        "移除重复的 ASM jar，只保留 Forge 自带的那一份",
        "清理启动参数里手动添加的 -cp 和旧 javaagent",
        "给这个整合包单独的 .minecraft 目录，避免和其它启动器共用 libraries",
      ],
    };
  }

  if (e.type === "mobile_x11_api") {
    return {
      fault: A([
        "移动端模组调用了只有桌面才有的 X11 接口，启动即崩",
        e.x11Jar ? `（${e.x11Jar.replace(/\.jar$/i, "")}）` : (e.x11Mod ? `（${e.x11Mod}）` : ""),
      ]).join(""),
      evidence: A([
        e.x11Class ? `崩溃报告栈顶是 ${e.x11Class} 的静态初始化` : "崩溃报告栈顶是相关模组的静态初始化",
        e.x11Jar ? `（${e.x11Jar}）` : "",
        e.x11Call ? `，它调用 org.lwjgl.glfw.${e.x11Call} 时抛 UnsupportedOperationException: Not implemented` : "，它调用 GLFW 的 X11 接口时抛 UnsupportedOperationException: Not implemented",
        "——Android 上 LWJGL 的 X11 接口没有实现",
      ]).join(""),
      steps: A([
        e.x11Jar
          ? `先移出 ${e.x11Jar} 再启动，确认游戏能进；它要读窗口的 X11 ID，Android 上没有这个接口`
          : `先移出报错的那个模组（崩溃报告栈里带它包名的 jar）再启动，确认游戏能进`,
        "找它有没有给 Android / 移动端的版本或设置项（例如关闭输入法联动 / 窗口焦点处理），有就关掉或换版本",
        "没有可用版本就别装它，进游戏后能正常玩再逐个把其它模组加回来",
        "不要以为是缺 Java 或缺前置；报错是 UnsupportedOperationException: Not implemented，不是类找不到",
      ]),
      notes: ["这是模组直接调了桌面 Linux 的 X11 接口，和显卡、内存、存档无关"],
    };
  }

  if (e.type === "mobile_libc_jna") {
    return {
      fault: "移动端 JNA 加载 libc.so.6 失败",
      evidence: A([
        e.renderer === "KW" ? "渲染器是 Krypton Wrapper" : e.renderer === "MG" ? "渲染器是 MobileGlues" : "",
        e.renderer ? "；" : "",
        `JNA 临时库 dlopen 失败：library "${e.jnaLib || "libc.so.6"}" not found`,
        "；崩溃发生在 Description: Loading JNA，JNA 临时库解压后加载 libc.so.6 失败",
      ]).join(""),
      steps: [
        "检查 FCL 和当前 Java 运行时是否支持设备架构，优先使用启动器推荐的运行时",
        "确认报错的 JNA 本地库适用于 Android；若来自模组，检查它是否提供 Android 兼容版本",
        "退出游戏后可清理启动器的 JNA 临时缓存，再启动一次",
        "若只在某个渲染器下出现，可换用设备支持的渲染器对照测试",
      ],
    };
  }

  if (e.type === "zip_corrupt") {
    const isEnd = e.zipEnd;
    const why = e.zipError
      ? `${e.zipClass ? `${e.zipClass}: ` : ""}${e.zipError}`
      : isEnd
        ? "zip END header not found"
        : /Invalid or corrupt jarfile/i.test(e.zipJarfile || "") ? "Error: Invalid or corrupt jarfile" : "zip 文件为空";
    if (e.zipJarfile) {
      const jfName = e.zipJarfile.split(/[\\/]/).pop();
      return {
        fault: `JVM 读不出启动用的 jar 文件（${jfName}）`,
        evidence: A([
          `日志原文：Error: Invalid or corrupt jarfile ${e.zipJarfile}`,
          e.exitCode ? `；进程随后以退出码 ${e.exitCode} 结束` : "",
          "，-jar 后面跟的文件不是可读的 jar（文件损坏、不完整，或启动器把缓存里的压缩包当成了游戏 jar）",
        ]).join(""),
        steps: A([
          "先在启动器里重新选择或修复 Java 运行时，让它把运行库文件完整重新下载",
          "如果是自己填过启动参数，确认 -jar 后面跟的是真正的游戏 jar；不确定就先恢复默认启动参数",
          `仍然报错就删除启动器缓存里的运行时文件后重下${e.exitCode ? `；重下后仍以退出码 ${e.exitCode} 结束，就保存完整启动日志继续排查` : ""}`,
          "同时确认启动器已更新到最新版，下载源和手机架构匹配",
        ]),
        notes: ["Invalid or corrupt jarfile 是 JVM 读不了 -jar 指向的文件，不是缺少前置模组"],
      };
    }
    if (e.zipEncrypted) {
      return {
        fault: e.zipModpack ? "整合包 zip 带加密条目，启动器读不出清单" : "ZIP 带加密条目，启动器读不出内容",
        evidence: A([
          why,
          e.zipModpack ? "，FCL 在 readModpackManifest / LocalModpackPage 导入本地整合包时失败" : "，压缩包条目被加密",
          "，还没开始安装或启动",
        ]).join(""),
        steps: A([
          "先用压缩软件（ZArchiver / MT 管理器）打开该 zip，确认能不能直接看到文件；要密码就是加密包",
          "用同一工具“重新压缩”成普通 zip，或让整合包作者导出未加密版本",
          "也可以先在电脑上解压，再把文件夹放回设备导入",
          "不要反复重下同一个加密包，问题不在下载是否完整",
        ]),
        notes: ["invalid CEN header (encrypted entry) 是 zip 条目加密，不是文件损坏或空间不足"],
      };
    }
    if (e.zipBadClass) {
      return {
        fault: `模组 jar 损坏，tick 时加载类失败${e.zipMod ? `（${e.zipMod}）` : ""}`,
        evidence: A([
          e.zipDuringTick ? "世界 tick 时 " : "",
          `加载类 ${e.zipBadClass} 失败：`,
          why,
          e.coords ? `；崩溃位置 ${e.coords}` : "",
          "，对应 jar 的数据区已损坏，不是实体本身的问题",
        ]).join(""),
        steps: A([
          e.zipMod ? `删除并重新下载模组 ${e.zipMod} 的 jar，或让整合包重新校验该文件` : "重新下载加载失败的那个模组 jar",
          "启动器缓存里同名文件也删掉，避免再次读到坏包",
          "重下后先备份存档再进世界，确认对应实体/玩家能正常 tick",
          "不要先删实体或存档，坏的是 jar 文件",
        ]),
        notes: ["invalid LOC header 是压缩包数据损坏，不是缺前置模组"],
      };
    }
    return {
      fault: e.file ? `JAR / ZIP 文件损坏（${String(e.file).split(/[\\/]/).pop()}）` : "ZIP / JAR 文件为空或损坏",
      evidence: A([
        e.files && e.files.length
          ? `${e.files.slice(0, 3).join("、")}${e.files.length > 3 ? ` 等 ${e.files.length} 个文件` : ""}读取失败：${why}`
          : `日志出现 ${e.zipClass || "java.util.zip.ZipException"}: ${e.zipError || why}，某个 jar/zip 下载不完整或存储已损坏`,
        e.zipScan ? "；Forge 在 scanMods 扫描 mods 目录里 jar 的时候就抛出，游戏还没开始加载" : "",
        e.exitCode ? `；进程以退出码 ${e.exitCode} 结束` : "",
      ]).join(""),
      steps: A([
        e.files && e.files.length
          ? `删除并重新下载：${e.files.slice(0, 3).join("、")}${e.files.length > 3 ? " 等文件" : ""}`
          : "日志没打出坏的是哪个 jar：把 mods 目录里最近新增或手动放进去的 jar 先移走，逐个放回确认是哪个，再重新下载那个文件",
        "整合包用户在 FCL 里重新校验文件，或删掉整合包目录后重新解压",
        "也检查一下手机存储空间是否够、下载时有没有中断",
      ]),
    };
  }

  if (e.type === "iris_attachment") {
    return {
      fault: "Iris 渲染层缺少 attachment group",
      evidence: `Iris 在处理 ${e.attachment || "渲染目标"} 时找不到 attachment group，26.x 渲染层与当前 Iris 不兼容`,
      steps: [
        "更新 Iris 到支持当前 Minecraft 的版本；没有就暂时移除 Iris",
        "先关闭光影（或移出 shaderpacks）再进游戏",
        "把 Iris、Sodium、光影包换到同一 26.x 构建，别混装 Oculus 与 Iris",
        "仍缺 attachment 就先移除 Iris，确认能进游戏后再逐个加回渲染模组",
      ],
    };
  }

  if (e.type === "invalid_module_name") {
    const modName = e.invalidModuleName;
    const where = e.scanStage === "ModDirTransformerDiscoverer"
      ? "调用栈顶部是 ModDirTransformerDiscoverer.visitFile，Forge 在扫描 mods 目录时读取该 jar 的自动模块名"
      : "调用栈显示加载器在读取某个 jar 的自动模块名";
    // 模块名为空：jar 文件名几乎不可能生成空模块名，通常是 jar 本身结构异常
    // （损坏 / 重打包后 Manifest 的 Automatic-Module-Name 为空 / 是 0 字节或目录误当文件）
    if (!modName) {
      return {
        fault: "某个 JAR 的 Java 模块名为空，加载器无法继续",
        evidence: A([
          `Caused by: java.lang.IllegalArgumentException: Invalid module name: '' is not a Java identifier`,
          `；${where}`,
          e.jarName ? `；异常栈能看到的 JAR：${e.jarName}` : "；日志没有直接打印出问题 JAR 的文件名",
        ]).join(""),
        steps: A([
          "日志没打出问题 jar 的文件名，直接打开实例的 mods 目录：把最近手动替换、改名或解压出来的文件先移出试启动",
          "再把 mods 全移出确认能启动，然后分批放回，定位到具体是哪个 jar",
          "重点看 0 字节文件、被解压成文件夹的 jar、把 zip 内容直接放进去的目录，以及 Manifest 里 Automatic-Module-Name 为空的 jar",
          "找到后重新下载该 jar；若它自带空 Automatic-Module-Name，删掉这个属性或换新版本",
        ]),
        notes: A([
          "模块名为空说明 jar 的文件名和 Manifest 都没给出可用名字，通常是文件本身损坏或被改过",
          "不要修改 Java 版本或 Forge 版本，这个报错与它们无关",
        ]),
      };
    }
    return {
      fault: `Java 模块名无效（${modName}）`,
      evidence: A([
        `Caused by: java.lang.IllegalArgumentException: Invalid module name: '${modName}' is not a Java identifier`,
        `；${where}，这个名字不是合法 Java 标识符`,
        e.jarName ? `；异常栈能看到的 JAR：${e.jarName}` : "",
      ]).join(""),
      steps: A([
        "根据异常栈确认出错的 JAR 文件及其来源",
        "若模块名由文件名生成，可备份后改用以英文字母开头的简单文件名",
        "若仍报错，重新下载对应版本或向模组作者反馈完整异常栈",
        "修改完成后重新启动游戏",
      ]),
    };
  }

  if (e.type === "bad_launch_target") {
    // 只点名日志里出现过的加载器，没出现就写通用说法
    const loaderNames = A([
      e.logHasForgeWord ? (e.logHasNeoForge ? "Forge / NeoForge" : "Forge") : "",
      e.logHasFabricLoader ? "Fabric" : "",
    ]);
    return {
      fault: `启动目标不存在（${e.launchTarget}）`,
      evidence: `版本 JSON 指定的启动目标是 ${e.launchTarget}，加载器随后抛出 java.lang.RuntimeException: Cannot find launch target`,
      steps: [
        loaderNames.length
          ? `在 FCL 里重新安装对应版本的 ${loaderNames.join(" / ")}，不要手改版本 JSON`
          : "在 FCL 里重新安装对应版本的加载器，不要手改版本 JSON",
        "检查实例是否混用了其它加载器的版本文件",
        "让启动器重新校验/修复该版本",
        "不要先移除模组，问题在版本与加载器的启动目标",
      ],
    };
  }

  if (e.type === "compat_class_missing") {
    return {
      fault: `兼容补丁 ${e.failedMod} 缺少目标类所在模组的类`,
      evidence: A([
        e.failureMessage ? `Failure message: ${e.failureMessage}` : `-- Mod loading issue for: ${e.failedMod} --`,
        `；Caused by: java.lang.NoClassDefFoundError: ${e.missingClass.replace(/\./g, "/")}`,
        e.modFile ? ` （${e.modFile}）` : "",
      ]).join(""),
      steps: A([
        `${e.failedMod} 是兼容补丁，它要用的 ${e.missingClass} 在当前目标类所在模组版本里不存在`,
        `先把 ${e.failedMod} 更新到与当前目标类所在模组配套的构建`,
        `没有对应更新就移除 ${e.failedMod}，先保证游戏能启动`,
        `要保留 ${e.failedMod} 就把目标类所在模组换回它支持的版本，不要删目标类所在模组本体`,
      ]),
      notes: [
        "这是兼容补丁和目标类所在模组版本错位，不是缺 Java 库，也不是 Java 版本问题",
        "前面的 SSL 握手失败只是拉取信息超时，模组加载崩溃才是本次退出原因",
      ],
    };
  }

  if (e.type === "mod_no_ctor") {
    const who = e.modId || "这个模组";
    return {
      fault: `模组 ${who} 加载失败：主类没有无参构造函数`,
      evidence: A([
        `日志原文：Failed to create mod instance. ModID: ${who}`,
        e.modJar ? `（${e.modJar}）` : "",
        `；NoSuchMethodException: ${e.noCtorClass || who}.<init>()`,
        e.failureMessage ? `；崩溃报告 Failure message: ${e.failureMessage}` : "",
      ]).join(""),
      steps: A([
        e.modJar
          ? `先移出 ${e.modJar} 再启动，确认游戏能进`
          : `先移出 ${who} 再启动，确认游戏能进`,
        `${who} 的 jar 是坏包或版本下错（模组主类缺无参构造函数，Forge/NeoForge 无法实例化它）；重新下载 ${who} 对应当前 Minecraft 版本的正式构建`,
        "换了新构建还报同一行，说明该版本本身有问题，暂时别用它，或找它的替代模组",
        "不要以为是缺前置或版本冲突：崩溃报告 Failure message 里只有这一个模组加载失败",
      ]),
      notes: [
        "这是单个模组的 jar 自身问题，不是 Java 版本、内存或存档损坏",
        "日志后面若还有别的模组报注册表条目缺失，那是加载失败后其它模组的连锁反应，先修好这一个",
      ],
    };
  }

  if (e.type === "mod_init_crash") {
    const who = e.modName || e.modId || "这个模组";
    const jar = e.modJar ? e.modJar : "";
    const kind = e.initCauseKind || "";
    const detail = e.initCauseDetail ? `: ${e.initCauseDetail}` : "";
    const isLink = /NoSuch(?:Field|Method)Error/.test(kind);
    // NeoForge 的 Mod loading issue 报告没有 LoaderExceptionModCrash 行，
    // 而是 “X (modid) encountered an error while dispatching the <Event> event”；
    // Forge 1.20.1 的 -- MOD <id> -- 段则写 “encountered an error during the ... event phase”
    const nfMsg = e.failureMessage || "";
    return {
      fault: A([
        "模组初始化崩溃：",
        `${who}${e.modId ? `（${e.modId}）` : ""}在启动阶段抛异常，游戏直接退出`,
        kind ? `（${kind}）` : "",
      ]).join(""),
      evidence: A([
        nfMsg
          ? `Failure message: ${nfMsg}`
          : `LoaderExceptionModCrash: Caught exception from ${who}${e.modId ? ` (${e.modId})` : ""}`,
        kind ? `；Caused by: ${e.initCauseClass || `java.lang.${kind}`}${detail}` : "",
        e.initFrame ? `；崩溃点 ${e.initFrame}` : "",
        e.modJar ? `；对应文件 ${e.modJar}` : "",
      ]).join(""),
      steps: A([
        jar ? `先把 ${jar} 移出 mods 再启动，确认游戏能进` : `先把 ${who} 移出 mods 再启动，确认游戏能进`,
        isLink
          ? `${who} 在初始化时调用了当前 Minecraft / 加载器里不存在的成员（${detail.replace(/^: /, "") || kind}），说明它和当前游戏版本不配套：重新下载支持当前 Minecraft 版本的 ${who}`
          : nfMsg
            ? `${who} 在初始化时直接报 ${kind || "异常"}（${detail.replace(/^: /, "") || "日志没有给出细节"}）：先到它的发布页核对是否支持当前 Minecraft / ${e.loaderName || loadersLabel(e)} 版本，换一个匹配的构建`
            : `${who} 在初始化阶段直接报错，先更新 ${who} 到支持当前 Minecraft 版本的构建`,
        "同时检查同系列模组（同一作者的附属模组）是否都要用同一 Minecraft 版本的构建，混用会互相调用不存在的类/字段",
        "换了新构建仍报同一行，就把这个模组暂时移除，或换它的替代品",
      ]),
      notes: A([
        e.mixinApplyFailed ? "前面的 Mixin apply failed 只是警告，游戏继续跑了；真正让游戏退出的是这次模组初始化崩溃" : "",
        "不要改模组的 jar 内部文件；只替换成对应当前游戏版本的正式构建",
      ]),
    };
  }

  if (e.type === "mod_incompatible") {
    const builtIn = /built in/i.test(e.reason || "");
    const issues = e.incompatibleIssues && e.incompatibleIssues.length ? e.incompatibleIssues : null;
    if (issues) {
      // “cannot be used if X is present / cannot coexist” 这类才是硬冲突；其它是版本要求
      const isHard = (it) => /cannot be used if|cannot coexist|not be used (?:together|with)|already (?:installed|present)|will not work/i.test(`${it.message} ${it.reason}`);
      const isVersion = (it) => /below|above|or above|at least|requires|Please update/i.test(`${it.message} ${it.reason}`);
      const hard = issues.filter(isHard);
      const core = hard.length ? hard : issues;
      // 同一对模组（A↔B 和 B↔A）只算一处
      const pairKey = (it) => {
        const m = it.message.match(/incompatible with\s+([\w.-]+)/i);
        const other = m ? m[1] : (it.currentMod || "?");
        return [it.mod, other].sort().join("|");
      };
      const seenPair = new Set();
      const pairs = [];
      for (const it of core) {
        const k = pairKey(it);
        if (seenPair.has(k)) continue;
        seenPair.add(k);
        const m = it.message.match(/incompatible with\s+([\w.-]+)/i);
        pairs.push(`${it.mod} ↔ ${m ? m[1] : (it.currentMod || "?")}`);
      }
      const fixMods = Array.from(new Set(core.map((it) => it.mod)));
      const corePairKeys = new Set(core.map(pairKey));
      // 需要更新的模组：原因里点名 update X 就更新 X，否则更新这条 issue 的主体（它自己版本不够）
      const updateMods = Array.from(new Set(issues.filter((it) => isVersion(it) && !corePairKeys.has(pairKey(it)))
        .map((it) => {
          const up = (it.reason || "").match(/update\s+([\w.-]+)/i);
          const name = (up ? up[1] : it.mod).replace(/[.,;:]+$/, "").toLowerCase();
          return name || it.mod;
        })));
      const onlySodiumLike = /sodium|embeddium|oculus|iris/i.test(pairs.join(" "));
      // 只有 issue 明确是“不能共存 / 二选一”才是硬冲突；其余是版本区间要求（“X is incompatible with Y A or above, and below B”），
      // 不能笼统说成“渲染模组互相排斥”
      const isVersionOnly = core.every((it) => isVersion(it) && !isHard(it));
      return {
        fault: A([
          "模组加载失败：",
          isVersionOnly ? "模组版本不兼容（" : "多个模组互不兼容（",
          pairs.slice(0, 3).join("、"),
          pairs.length > 3 ? ` 等 ${pairs.length} 处` : "",
          "）",
        ]).join(""),
        evidence: A([
          `崩溃报告是 “Mod loading failures have occurred”，共有 ${issues.length} 处模组不兼容：`,
          issues.map((it) => {
            const m = it.message.match(/incompatible with\s+([\w.-]+)\s*([^\n]*)/i);
            return `\n- ${it.mod} 与 ${m ? m[1] : (it.currentMod || "?")}：${it.message}${it.currentVer ? `（当前 ${it.currentMod} 是 ${cleanVersion(it.currentVer)}）` : ""}${it.reason ? ` —— ${it.reason}` : ""}`;
          }).join(""),
        ]).join(""),
        steps: A([
          isVersionOnly
            ? (() => {
                const targets = Array.from(new Set(pairs.map((p) => p.split(" ↔ ")[1]))).join("、");
                const subject = fixMods.length > 1 ? `${fixMods.join(" 和 ")} 与 ${targets}` : `${fixMods[0]} 与 ${targets}`;
                return `${subject} 之间的版本区间对不上：按日志里的要求把 ${fixMods[0]} 换成与 ${targets} 兼容的版本（日志原文写明了兼容区间），或者反过来把被依赖的模组升级到区间之内；不要只改 mods 文件夹里的文件名`;
              })()
            : onlySodiumLike
              ? `${fixMods.join(" 和 ")} 这类渲染模组互相排斥，同一时间只能留一套：先只保留一个渲染模组（例如留 ${fixMods[0]} 就把 ${fixMods.slice(1).join(" / ") || "其它渲染模组"} 移出 mods），再启动一次`
              : `${fixMods.join(" 和 ")} 之间是硬冲突，同一时间只能留一个；先移出${fixMods.length > 1 ? "其中" : ""} ${fixMods.slice(0, 2).join(" 或 ")} 再启动`,
          updateMods.length
            ? `版本要求没满足的，把 ${updateMods.join("、")} 更新到日志里要求的最低版本（或更高），别只改 mods 文件夹里的文件名`
            : "",
          `全部改完再启动；还报同一个不兼容，就按上面清单逐条处理，不要强行保留两个冲突版本`,
          "不要因此去改资源包或删存档：崩溃是模组加载阶段，和世界内容无关",
        ]),
        notes: [
          "日志里同时出现的模型 / 资源 JSON 报错只是加载警告，不是这次退出的原因",
        ],
      };
    }
    return {
      fault: `模组冲突（${e.modId} ↔ ${e.otherMod}）`,
      evidence: `${e.modId} 与 ${e.otherMod} ${cleanVersion(e.otherVersion)} 不兼容${e.reason ? `：${e.reason}` : ""}`,
      steps: A([
        `二选一：移除 ${e.otherMod}，或移除 ${e.modId}`,
        builtIn ? `${e.modId} 已经内置相同功能，优先移除 ${e.otherMod}` : "",
        "找不到兼容版本时，不要强行保留两个",
        "修改完成后重新启动游戏，让加载器重新解析",
      ]),
    };
  }

  if (e.type === "required_shaders") {
    const r = e.renderer || "渲染器";
    const isMG = /mobileglues|\bMG\b/i.test(r);
    const isKW = /krypton|libng_gl4es|\bKW\b/i.test(r);
    const ver = e.glTargetVersion ? `GL ${e.glTargetVersion}` : "";
    const who = `${r}${ver ? `（${ver}）` : ""}`;
    const ce = e.shaderCompileErrors && e.shaderCompileErrors.length ? e.shaderCompileErrors : null;
    if (ce) {
      const first = ce[0];
      return {
        fault: `游戏的核心画面程序编不出来，游戏没法启动（${r}）`,
        evidence: A([
          `Failed to load required shader programs`,
          `；${who} 编译 minecraft 自带着色器时报错 ${e.shaderCompileCount || ce.length} 次，例如 ${first.pipeline}：${first.error}`,
          ce.length > 1 && ce[1].error !== first.error ? `；另一条：${ce[1].error}` : "",
        ]).join(""),
        steps: A([
          `把渲染器 ${r} 更新到最新版；这类报错是渲染器把着色器代码转译错了，新版常会修好`,
          isMG
            ? `更新后还报，就换成另一个渲染器（例如 Krypton Wrapper 或 GL4ES）再启动一次，确认是不是 ${r} 自己的问题`
            : e.logHasMobileGlues
              ? `更新后还报，就换成另一个渲染器（例如 MobileGlues）再启动一次，确认是不是 ${r} 自己的问题`
              : "更新后还报，就换成另一个渲染器（例如 Zink 或 GL4ES）再启动一次，确认是不是渲染器自己的问题",
          "同时把游戏版本降到渲染器支持的那个版本对照测试（比如换回上一个 Minecraft 版本）",
          "先关掉光影、把画质调低再试，光影的着色器更容易触发编译错误",
        ]),
        notes: [
          "这不是模组问题，移除模组通常无效；问题在渲染器怎么把游戏自带的画面程序交给显卡",
          e.shaderLogHasAuthNoise ? "日志里同时出现的 401 / Realms 报错只是账号服务连不上，不影响启动，不是这次崩溃的原因" : "",
        ].filter(Boolean),
      };
    }
    // 设备/渲染器信息：玩家要据此判断“是我的手机太旧，还是渲染器版本不对”
    const dev = A([
      e.gpuDevice ? `设备显卡 ${e.gpuDevice}` : "",
      e.glesVersion ? `驱动只提供 ${e.glesVersion}` : "",
      e.rendererVersion ? `渲染器 ${e.rendererVersion}` : "",
      e.customGlVersion ? `MobileGlues 里设的 GL 版本是 ${e.customGlVersion}` : "",
      e.angleEnabled === false ? "MobileGlues 的 ANGLE 是关着的（enableAngle=false）" : "",
    ]).join("，");
    const tooNewMc = !!e.newMcRequiresGfx;
    return {
      fault: `游戏自带的着色器（画面程序）编不出来，游戏没法启动（${r}）`,
      evidence: A([
        `Failed to load required shader programs`,
        `；${who} 加载游戏自带着色器失败`,
        e.pipelines && e.pipelines.length ? `（${e.pipelines.slice(0, 3).join("、")} 等 ${e.pipelines.length} 个）` : "",
        dev ? `；${dev}` : "",
        e.glesNoMultiDraw ? "；日志里还写着 Not Detected GL_EXT_multi_draw_indirect，说明渲染器没有提供游戏要用的多绘制扩展" : "",
      ]).join(""),
      steps: A([
        isMG
          ? `把 MobileGlues 更新到最新正式版（现在是 ${e.rendererVersion || "当前版本"}），换完重启游戏再试`
          : isKW
            ? (e.logHasMobileGlues
              ? `把渲染器 ${r} 换成 MobileGlues 或其它支持更高 GL 版本的渲染器，重启再试`
              : `把渲染器 ${r} 换成其它支持更高 GL 版本的渲染器，重启再试`)
            : (e.logHasMobileGlues
              ? "把渲染器换成支持 GL 4.x 的 MobileGlues，重新启动游戏后再试"
              : "把渲染器换成支持 GL 4.x 的渲染器（例如更新到最新版，或换用 Zink），重新启动游戏后再试"),
        isMG && e.angleEnabled === false
          ? "在 MobileGlues 的设置里打开 ANGLE（enableAngle），它是把 GL 调用转给系统图形库的关键开关；打开后再启动一次"
          : "",
        isMG && e.customGlVersion && e.glesVersion && /ES 3\.[0-2]/i.test(e.glesVersion)
          ? `手机驱动只到 ${e.glesVersion}，而 MobileGlues 报的是 GL ${e.customGlVersion}；把 customGLVersion 调到与手机驱动一致的版本（或先关掉相关扩展）再试`
          : "",
        tooNewMc
          ? "这个 Minecraft 版本（26.x）对新图形功能要求高，先在实例列表里换成上一个 Minecraft 版本对照测试，确认是游戏版本还是渲染器的问题"
          : "同时把游戏版本降到渲染器支持的那个版本对照测试（比如换回上一个 Minecraft 版本）",
        "先关掉光影、把画质调低再试，光影的着色器更容易触发编译错误",
      ]),
      notes: [
        "这不是模组问题，移除模组通常无效；问题在渲染器怎么把游戏自带的画面程序交给显卡",
      ],
    };
  }

  if (e.type === "mod_metadata" && e.metaModId) {
    return {
      fault: `模组 ${e.metaModId} 的 mods.toml 缺少必填元数据`,
      evidence: `mods.toml missing metadata for modid ${e.metaModId}：${e.metaModId} 的 jar 里 mods.toml 不完整，Forge 拒绝加载`,
      steps: A([
        `删除并重新下载 ${e.metaModId} 的 jar`,
        "不要用记事本手改 mods.toml；改过就恢复原始文件",
        "整合包用户重新解压 / 校验，确认没有留下半个 jar",
      ]),
    };
  }

  if (e.type === "mod_metadata" && e.metaTomlCorrupt) {
    const jar = e.metaJarName || "该 jar";
    return {
      fault: `模组 ${jar} 的元数据文件损坏，加载器无法解析`,
      evidence: `日志原文：Mod candidate ${jar} contains a corrupt or misconfigured toml；Forge 在读取这个 jar 的模组信息时解析失败并退出`,
      steps: A([
        `删除并重新下载 ${jar}，别用记事本改 jar 里的文件`,
        "整合包用户重新校验 / 解压，确认 jar 完整且没有留下半个文件",
        "还不行就暂时移出这个 jar，再启动确认其它模组能过加载",
      ]),
      notes: ["这是这个 jar 自带的元数据文件语法坏了，不是前置缺失或版本冲突"],
    };
  }

  if (e.type === "mod_metadata") {
    const jar = e.metaJarName || "该 jar";
    return {
      fault: `配置文件损坏（${e.metaFile}）`,
      evidence: `${jar} 的 ${e.metaFile} 读取失败${e.metaError ? `：${e.metaError}` : ""}`,
      steps: A([
        `删除并重新下载 ${jar}`,
        `检查 ${e.metaFile} 是否为合法 JSON / TOML，不要用记事本改坏编码`,
        "整合包用户重新校验 / 解压；不要同时保留同名 jar 的两个版本",
      ]),
    };
  }

  if (e.type === "file_not_found") {
    return {
      fault: "启动时下载依赖文件失败",
      evidence: `${e.fileName || "依赖文件"} 下载失败${e.url ? `：${e.url}` : ""}`,
      steps: A([
        e.url ? `先确认网络能打开 ${e.url}，代理 / 镜像也要检查` : "先确认网络能打开对应的依赖下载地址",
        "这是 CoreMod / LibLoader 在启动时拉取的 jar；仓库 404 时手动下载并放到 libraries 对应目录，或换用自带依赖的整合包",
        "不要只删 CoreMod，先看日志里是哪个加载器在拉取这个文件",
        "如果只是更新检查返回 404、游戏还能启动，可以忽略",
      ]),
    };
  }

  if (e.type === "launcher_elf_loader") {
    return {
      fault: "启动器本地库加载失败（ELF_LOADER 找不到 JNI 符号）",
      evidence: A([
        e.elfSymbol ? `ELF_LOADER: ${e.elfSymbol}` : "ELF_LOADER 报 undefined symbol（Java_org_lwjgl_system_JNI_*）",
        e.javaVersion ? `；运行环境 java.version ${e.javaVersion}` : "",
        e.windowError ? `；随后图形后端报 ${e.windowError}` : "",
        "，启动器加载的 libjava.so / libinstrument.so 与当前 JVM 对不上",
      ]).join(""),
      steps: A([
        "先把启动器更新到最新版，让内置 JVM 与本地库成套",
        "在启动器里换一个 Java 运行时（同一启动器提供的 17/21 都试一次），不要混用外部 JRE",
        "如果问题仍然存在，请清除启动器的 Java/运行环境缓存后重新下载（会重新安装内置 JVM）",
        "换官方启动器或其它启动器，用同一实例验证是启动器环境问题",
      ]),
      notes: [
        "这是启动器自身的本地库符号解析失败，不是模组、存档或资源包问题",
        "ELF_LOADER 是启动器的加载器日志，不要按模组列表逐项删",
      ],
    };
  }

  if (e.type === "native_lib") {
    if (e.mcef) {
      return {
        fault: "MCEF 本地库加载失败（libjcef）",
        evidence: `加载 ${e.lib} 失败；MCEF 自带的 Chromium 本地库和当前系统/架构不匹配`,
        steps: [
          "重新下载与系统架构匹配的 MCEF（macOS arm64 / Windows x64 / Linux 对应架构）",
          "macOS 上确认 libjcef.dylib 有执行权限，且没有被隔离（可右键打开一次）",
          "不需要网页/浏览器类模组的话，直接移除 MCEF",
        ],
        notes: ["不要按 Visual C++ 运行库处理，这不是系统运行库问题"],
      };
    }
    if (e.jniSymbol) {
      const mod = e.jniMod ? ` ${e.jniMod}` : "";
      return {
        fault: `原生库缺少 JNI 符号${mod ? `（${e.jniMod}）` : ""}`,
        evidence: A([
          `UnsatisfiedLinkError: '${e.jniSymbol}'`,
          e.jniClass ? `，Java 侧在调 ${e.jniClass}` : "",
          e.jniJar ? `（${e.jniJar}）` : "",
          "，原生库里没有导出这个符号，Java 代码和随附的 so/dll 不是同一版本",
        ]).join(""),
        steps: A([
          e.jniMod ? `重新下载并覆盖 ${e.jniMod} 的完整 jar，或更新到支持当前游戏与 CPU 架构的版本` : "重新下载这个模组的完整 jar，或更新到匹配当前版本的构建",
          "确认 jar 内的 natives 与设备架构一致，别从 x86_64 的包复制 so/dll",
          "没有修复版就暂时移除这个模组；存档一般不受影响",
          "不要先换 Java 版本，这是模组原生库自身缺符号",
        ]),
        notes: ["这不是 Java 版本过低，也不是缺前置模组"],
      };
    }
    if (e.archMismatch) {
      const name = e.libName || e.lib || "本地库";
      return {
        fault: "本地库架构不匹配（LWJGL / native）",
        evidence: `${name} 只有 ${e.haveArch || "不兼容"} 架构，当前设备需要 ${e.needArch || "arm64"}`,
        steps: A([
          `换用带 ${e.needArch || "arm64"} natives 的启动器 / Java，当前 ${name} 是 ${e.haveArch || "x86_64"} 构建`,
          "不要手工改 dylib/so 文件名，也不要把 x86_64 的库复制进实例",
          "删掉重复的 natives 目录，只保留与设备架构一致的一套",
          "只有 x86_64 构建时，改用 Rosetta 运行的 Java，或换支持当前架构的启动器",
        ]),
      };
    }
    if (e.noAwt) {
      const lib = e.libName || "awt";
      const mod = e.libMod || "";
      return {
        fault: `Java 运行时缺少 ${lib} 本地库（no ${lib} in system library path）`,
        evidence: A([
          `UnsatisfiedLinkError: no ${lib} in system library path`,
          e.javaLibPath ? `：${e.javaLibPath}` : "",
          mod ? `；调用栈来自 ${mod} 初始化时使用 Java 图形库` : "",
        ]).join(""),
        steps: A([
          `换一个完整的 Java 运行时（同一启动器里的其他 Java 版本，必须带 ${lib} 等桌面库；不要用精简过的运行时）`,
          mod ? `如果换 Java 后仍报错，请更新或暂时移除 ${mod}，确认游戏能启动` : "如果换 Java 后仍报错，请逐个移除调用图形界面的模组",
          "在启动器里重新下载所选 Java 运行时，排除运行时文件损坏",
        ]),
        notes: [`缺少的是 Java 自带的 ${lib} 本地库，不是模组缺少前置`],
      };
    }
    if (e.dlopenNamespace) {
      const mod = e.libMod || "";
      return {
        fault: `${mod ? `${mod} 的` : ""}本地库被 Android 链接器拦截（dlopen 命名空间限制）`,
        evidence: A([
          mod ? `${mod} 从 ${e.lib} 加载 ${e.libName} 时` : `从 ${e.lib} 加载 ${e.libName} 时`,
          " dlopen failed，Android 只允许加载应用私有目录里的 .so，该路径对 linker 命名空间不可访问（not accessible for the namespace）",
        ]).join(""),
        steps: A([
          mod ? `把 ${mod} 更新到适配 Android / FCL 的版本，或先移除它再启动` : "把带这个原生库的模组更新到适配 Android / FCL 的版本，或先移除它再启动",
          mod ? `没有 Android 适配版就关闭 ${mod} 的原生加速/物理功能，不要仅更换 Java` : "没有 Android 适配版就关闭它的原生加速/物理功能，不要仅更换 Java",
          "不要手动把 .so 复制到系统目录或改 dlopen 路径，也别按 Windows 运行库处理",
        ]),
        notes: ["这是 Android linker 的命名空间限制，不是缺系统运行库或 Java 版本问题"],
      };
    }
    if (e.libSymbol) {
      const mod = e.libMod || "模组";
      const sym = e.libSymbol.replace(/^undefined symbol:\s*/i, "");
      const symText = e.libSymbol.replace(/^undefined symbol:\s*/i, "缺少符号 ");
      return {
        fault: `本地库加载失败（${e.libName} 缺少符号）`,
        evidence: A([
          `${e.libMod ? e.libMod + " " : "调用代码"}在初始化时调用系统加载 ${e.libName}，报错 Failed to dynamically load library: ${e.libName}(error = ${symText})`,
          e.android ? "；Android 的 libc 和桌面 Linux 不同，这个桌面 LWJGL / Linux 原生符号在手机上不存在" : "；当前运行环境里这个符号不存在，原生库与 Java 侧版本不匹配",
        ]).join(""),
        steps: A([
          e.libMod ? `把 ${mod} 更新到支持当前平台（${e.android ? "Android / FCL" : "当前系统与启动器"}）的版本` : "把调用该原生库的模组更新到匹配当前平台的版本",
          e.libMod ? `如果仍然报错，请移除 ${mod} 或关闭它的原生加速功能；存档一般不受影响` : "如果仍然报错，请移除相关模组或关闭原生加速功能",
          "不要安装 Visual C++ 运行库或先换 Java，问题是原生库符号和平台不匹配",
        ]),
        notes: [`日志里的符号是 ${sym}，属于原生链接错误，不是缺前置模组`],
      };
    }
    if (e.libDynError) {
      const mod2 = e.libMod || "";
      return {
        fault: `本地库加载失败（找不到 ${e.libName}）`,
        evidence: A([
          mod2 ? `${mod2} 在初始化时调用系统加载 ${e.libName}` : `调用代码在初始化时调用系统加载 ${e.libName}`,
          `，报错 Failed to dynamically load library: ${e.libName}(error = ${e.libDynError})`,
          e.android ? "；手机的应用沙箱没有这个桌面 Linux 库，或系统不提供该库名" : "；当前系统里找不到这个本地库，或它的架构/依赖不匹配",
        ]).join(""),
        steps: A([
          mod2 ? `把 ${mod2} 更新到支持当前平台（${e.android ? "Android / 当前启动器" : "当前系统"}）的版本` : "把调用这个本地库的模组更新到匹配当前平台的版本",
          e.android ? (mod2 ? `没有 Android 适配版就移除 ${mod2} 或关闭它的系统集成/原生加速功能，不要手动把桌面 .so 复制到手机目录` : "没有 Android 适配版就移除它或关闭它的系统集成/原生加速功能，不要手动把桌面 .so 复制到手机目录") : "确认系统已装对应库且架构一致，如果仍然报错，请重新安装对应模组或移除它",
          "不要安装 Visual C++ 运行库或先换 Java，这不是 Java 环境问题",
        ]),
        notes: [`日志停在 dlopen 找不到 ${e.libName}，不是 Java 符号或前置模组缺失`],
      };
    }
    if (e.android || /\.so$/i.test(e.libName || "")) {
      const miss = e.libMissing || "";
      return {
        fault: miss
          ? `本地库缺失或不兼容：加载 ${e.libName || e.lib} 时缺少系统库 ${miss}`
          : "本地库缺失或不兼容（Android / Linux 原生库）",
        evidence: A([
          e.lib ? `加载本地库失败：${e.lib}` : "日志中出现 UnsatisfiedLinkError",
          miss ? `；dlopen failed: library "${miss}" not found（缺少系统库 ${miss}，被 ${e.libName || e.lib} 依赖）` : "",
        ]).join(""),
        steps: A([
          miss
            ? `设备/运行环境缺少 ${miss}：优先更新启动器或换用自带完整系统库的 Java 运行时，并确认 ${e.libName || e.lib} 有对应 Android / Linux 架构的版本`
            : (e.lib ? `确认 ${e.libName || e.lib} 与设备架构一致，删掉损坏的 .so 后重新下载对应模组` : "确认本地库与设备架构一致"),
          miss
            ? `更新提供 ${e.libName || e.lib} 的模组/启动器，别混用其它启动器的 natives；仍报缺 ${miss} 就换兼容运行时`
            : "把启动器和模组更新到支持当前 Android 设备的版本，别混用其它启动器的 natives",
          "只有电脑版原生库的模组在手机上无法加载，没有适配版就移除它",
        ]),
        notes: [
          miss
            ? `日志明确缺的是系统库 ${miss}（不是 Java 类，也不是缺前置模组）`
            : "Android 上不是 Visual C++ 运行库问题，也不要直接套用 Windows 的 dll 修复步骤",
        ],
      };
    }
    return {
      fault: "本地库缺失或不兼容",
      evidence: e.libName ? `无法加载本地库 ${e.libName}，可能缺少文件或依赖，或架构不匹配` : "日志中出现 UnsatisfiedLinkError",
      steps: A([
        e.libName ? `核对 ${e.libName} 由系统、启动器还是模组提供，并检查架构是否匹配` : "查看完整异常栈，确认缺失的本地库及其来源",
        /vulkan-1\.dll/i.test(e.libName || "")
          ? "检查显卡驱动是否提供 Vulkan 支持，通过设备或显卡厂商的官方渠道更新驱动"
          : /(?:vcruntime|msvcp|msvcr)\d/i.test(e.libName || "")
            ? "检查 Windows 上与程序架构匹配的 Microsoft Visual C++ 运行库"
            : "通过启动器校验文件，或重新下载提供该库的兼容模组",
        "避免从不明来源下载动态库或复制到系统目录",
      ]),
    };
  }

  if (e.type === "vulkan_missing") {
    return {
      fault: "Vulkan 缺少必需特性（渲染后端不支持）",
      evidence: e.gpu
        ? `${e.gpu} 缺少 Vulkan 特性${e.missing ? `：${e.missing}` : ""}`
        : "日志出现 Device missing capabilities / vulkan_missing_extension",
      steps: [
        "在 FCL 版本设置 → 渲染 → 图形后端选 opengl，重启；渲染器用 MG 或 KW，不要用 Vulkan 图形后端",
        "仍不行换 Zink 或降低渲染距离/画质",
      ],
      notes: ["这不是模组问题，移除模组通常无效"],
    };
  }

  if (e.type === "net_timeout") {
    const target = e.netHost ? `（${e.netHost}）` : "";
    const file = e.netUrl && /\.(?:zip|jar|json|toml|txt|log|cfg)(?:[?#]|$)/i.test(e.netUrl)
      ? `，目标是 ${e.netUrl.split("/").pop()}`
      : "";
    if (e.authlibProxy) {
      const srv = e.authlibServer || "";
      return {
        fault: "启动器的登录服务没连上，游戏还没开始加载",
        evidence: A([
          `[authlib-injector] [ERROR] Failed to fetch metadata: ${e.authlibMetaError || e.netError}`,
          srv ? `；它要连的登录地址是 ${srv}` : "",
          e.authlibVer ? `；authlib-injector ${e.authlibVer}` : "",
        ]).join(""),
        steps: A([
          "先重启启动器（FCL），它启动时会在本机开一个登录服务；被卡住或没起来时游戏就连不上",
          srv ? `看看 ${srv} 是不是被别的软件占了；在启动器里把“登录方式 / 验证服务器”改成默认或换一个可用的方式再试` : "在启动器里把“登录方式 / 验证服务器”改成默认或换一个可用的方式再试",
          "确认当前账号已登录（离线账号换成正版登录，或重新登录一次）",
          "还不行就更新启动器，或把启动器的插件里 authlib-injector 相关项关掉后再启动",
        ]),
        notes: [
          "这不是模组或存档问题，也不用改游戏文件；日志停在登录元数据拉取，游戏还没走到加载模组",
        ],
      };
    }
    return {
      fault: `网络连接失败（${e.netError}）`,
      evidence: `${e.netError}: ${e.netMessage || "连接超时"}${target}${file}`,
      steps: A([
        "检查网络连接，必要时换一个网络对照测试",
        e.netHost ? `检查 ${e.netHost} 对应服务是否可访问；连接失败也可能与服务状态有关` : "",
        "如果使用代理或加速器，检查其设置，或暂时切换节点测试",
        "网络恢复后重启游戏；下载类内容会让启动器重新拉取",
      ]),
      notes: ["这不是模组问题，移除模组无效"],
    };
  }

  if (e.type === "crash_saved") {
    if (e.crashTail) {
      return {
        fault: "游戏在世界内崩溃，报告正文未写入日志",
        evidence: A([
          `日志只剩崩溃报告尾部：Affected level 显示崩溃在世界 ${e.levelDim || "unknown"}${e.coords ? `（坐标 ${e.coords}）` : ""}`,
          e.exitCode != null ? `，随后进程以退出码 ${e.exitCode} 结束` : "",
          `；完整报告在 ${e.crashPath}`,
          "，报告头和异常栈已被截掉",
        ]).join(""),
        steps: A([
          `打开 ${e.crashPath}，看 Description 和第一个 Caused by 指向哪个模组`,
          "同目录/版本目录里找 hs_err 文件；有就按原生崩溃处理，先查渲染器和本地库",
          "报告里没有模组名时，用最后安装/更新的模组对半移出复现",
          "备份存档后再进世界，别先删世界",
        ]),
        notes: ["日志不完整，不能只按最后的 /proc/stat 或退出码猜原因"],
      };
    }
    return {
      fault: "游戏崩溃，详细原因写在崩溃报告里",
      evidence: e.brokenModState
        ? `日志里已被动跳过事件分发（Cowardly refusing to send event … to a broken mod state），说明有模组加载失败；最后一行是：Crash report saved to ${e.crashPath}`
        : `日志本身没有异常正文，最后一行是：Crash report saved to ${e.crashPath}`,
      steps: [
        `打开 ${e.crashPath}，搜 Description、Failed to create mod instance 或第一个 Caused by 指向哪个模组`,
        "把崩溃报告里点名的模组更新到与当前 Minecraft 一致的版本",
        "没有更新就移除它；报告只写一行时，把完整报告发出来",
      ],
      notes: ["当前日志不完整，别只按最后几行猜原因"],
    };
  }

  if (e.type === "jit_log") {
    return {
      fault: "日志是 JVM JIT 编译输出，不是游戏正文",
      evidence: A([
        "整份日志以 version 2 开头，只有 HotSpot 的 instanceKlass / ciMethodData 记录",
        e.jitClass ? `（例如第一条是 ${e.jitClass}）` : "",
        "，没有 Minecraft Crash Report、Description 或 Caused by 异常栈",
      ]).join(""),
      steps: [
        "重新导出启动器里的普通游戏日志（不是 JVM 编译日志）",
        "启动器开了“记录 JVM 编译日志 / PrintCompilation”时会输出这种格式，先关闭再复现一次",
        e.logHasCrashReports
          ? "有 crash-reports 的话打开最新一份，那里才有真正原因"
          : "有崩溃报告目录的话打开最新一份，那里才有真正原因",
        "要现在的日志也能用：搜索 Minecraft Crash Report、Caused by、Exception，只把命中的段落发出来",
        "不要把 instanceKlass / ciMethodData 里的类名当成模组列表",
      ],
      notes: ["JIT 编译日志本身不是崩溃原因，缺正文时没法直接定位故障"],
    };
  }

  if (e.type === "log_truncated") {
    const where = A([e.mcVersion ? `Minecraft ${e.mcVersion}` : "", e.javaVersion ? `Java ${e.javaVersion}` : ""]).join(" / ");
    const phase = e.logPhase === "stop" ? "关闭收尾阶段" : e.logPhase === "play" ? "游戏加载途中" : "启动早期";
    if (e.logPhase === "stop") {
      return {
        fault: "日志只剩关闭收尾（没有异常，也没有启动段）",
        evidence: A([
          `日志从运行中直接跳到关闭收尾，最后停在「${e.lastStage || "Stopping server"}」`,
          "，附近是保存区块、停止 Storage thread 与卸载配置，全程没有异常",
        ]).join(""),
        steps: A([
          e.logHasLatestLog
            ? "这份日志只覆盖退出前一小段，复现问题要拿完整的 latest.log"
            : "这份日志只覆盖退出前一小段，复现问题要拿完整的启动日志",
          "关闭过程中若游戏暂时无响应，先等待保存完成；强制结束可能导致未保存的数据丢失",
          e.logHasCrashReports
            ? "看 crash-reports 目录有没有同一时间的报告"
            : "看崩溃报告目录有没有同一时间的报告",
          "把日志开头与末尾一起发出来，只发末尾看不出启动阶段发生了什么",
        ]),
        notes: ["保存区块与停止线程是正常关闭流程，不是崩溃"],
      };
    }
    return {
      fault: `日志不完整（${phase}就结束）`,
      evidence: A([
        `日志在${where ? ` ${where} 的` : ""}${phase}就结束，最后停在「${e.lastStage || "启动早期"}」`,
        "，之后既没有异常也没有进游戏",
      ]).join(""),
      steps: A([
        e.logHasLatestLog
          ? "重新启动一次，等它彻底退出后再复制 latest.log，别复制一半"
          : "重新启动一次，等它彻底退出后再复制完整启动日志，别复制一半",
        e.logHasCrashReports
          ? "有 crash-reports 的话打开最新一份，那里才有真正原因"
          : "有崩溃报告的话打开最新一份，那里才有真正原因",
        "启动器如果直接崩溃退出，先在启动器设置里打开“保留日志 / 输出到文件”",
        "再不行就换 Java / 启动器版本复现一次，确认是不是启动器自身问题",
      ]),
      notes: ["日志里没有异常不代表没问题，只是这份日志截断了"],
    };
  }

  if (e.type === "gpu_driver_old") {
    const vendor = e.gpuVendor || "显卡";
    const gpu = e.gpuName ? `${e.gpuName} ` : "";
    return {
      fault: A([
        `${vendor} 显卡驱动版本过低，游戏直接拒绝启动`,
        gpu ? `（${e.gpuName}）` : "",
      ]).join(""),
      evidence: A([
        `日志原文：The game failed to start because the currently installed ${vendor} Graphics Driver is not compatible.`,
        e.gpuDriverInstalled ? `；当前驱动版本 ${e.gpuDriverInstalled}` : "",
        e.gpuDriverRequired ? `，要求 ${e.gpuDriverRequired}` : "",
      ]).join(""),
      steps: A([
        `去 ${vendor} 官网（或笔记本厂商的驱动页面）把显卡驱动更新到 ${e.gpuDriverRequired || "新版"}`,
        e.gpuDriverInstalled ? `当前是 ${e.gpuDriverInstalled}，太旧了：笔记本要用厂商提供的驱动，别只靠系统自带的更新` : "笔记本请用厂商提供的驱动包，别只靠系统自带的更新",
        "驱动装好后重启电脑，再启动游戏确认能进主菜单",
        `如果这台设备拿不到新驱动，可先移除要求新驱动的渲染优化模组${e.renderMods ? `（日志里的 ${e.renderMods.join("、")}）` : "（光影 / 渲染优化类模组）"}再试`,
      ]),
      notes: [
        "这不是模组冲突，也不是内存或 Java 问题：驱动版本不够时游戏在启动早期就退出了",
      ],
    };
  }

  if (e.type === "jvm_option_invalid") {
    if (e.jvmHeapInvalid) {
      const opt = e.jvmOption || "-Xmx";
      return {
        fault: `内存上限 ${opt} 超过当前 Java 能表示的范围（通常是 32 位 Java）`,
        evidence: A([
          `JVM 报 Invalid maximum heap size: ${opt}`,
          "，并提示 The specified size exceeds the maximum representable size",
          e.javaVersion ? `；当前 Java 是 ${e.javaVersion}` : "",
          "；32 位 JVM 的堆上限只有 1.5～2G 左右，超过就建不出虚拟机",
        ]).join(""),
        steps: A([
          `先确认启动器里这个实例用的是不是 64 位 Java：换成 64 位 Java 后，${opt} 可以保留`,
          `暂时换不了 64 位 Java 时，把内存调到 2G 以下（例如 -Xmx1536M）再启动`,
          "改完重启；能进游戏后再按实际内存需求调整",
          "不要动模组，JVM 还没加载游戏就退出了",
        ]),
        notes: [
          "这不是模组问题，移除模组无效",
          "32 位 Java 装不下 4G 以上的堆，不是参数写法写错了",
        ],
      };
    }
    return {
      fault: e.jvmOptionGarbled ? "JVM 启动参数非法（参数名已损坏）" : e.jvmOptionMalformed ? `JVM 启动参数格式不对（${e.jvmOption}）` : e.jvmOption ? `JVM 不认识启动参数（${e.jvmOption}）` : "JVM 启动失败（参数 / 内存设置）",
      evidence: A([
        e.jvmOptionGarbled ? `JVM 报 Unrecognized VM option${e.jvmOptionRaw ? ` '${e.jvmOptionRaw}'` : ""}，参数名后面是一串乱码，说明启动器里的 JVM 参数被写坏了` : e.jvmOptionMalformed ? `JVM 报 Improperly specified VM option '${e.jvmOption}'，这个参数的写法或取值不对，或者当前 Java 不支持它` : e.jvmOption ? `JVM 报 Unrecognized VM option '${e.jvmOption}'` : "JVM 报启动参数非法",
        e.jvmSuggestion ? `，并提示 Did you mean '${e.jvmSuggestion}'` : "",
        e.javaVersion ? `；当前 Java 是 ${e.javaVersion}` : "",
        "，JVM 直接提示 Could not create the Java Virtual Machine",
      ]).join(""),
      steps: A([
        e.jvmOptionGarbled ? "把启动器设置里的自定义 JVM 参数全部清空，再只填回需要的几项" : e.jvmOptionMalformed ? `把启动器设置里的 ${e.jvmOption} 删掉或改成当前 Java 支持的写法；拿不准就整个删掉` : e.jvmOption ? `把启动器设置里的 ${e.jvmOption} 去掉，或换成当前 Java 支持的写法` : "把启动器里的自定义 JVM 参数清空后再启动",
        e.javaVersion ? `当前 Java 是 ${e.javaVersion}，参数名里的选项要对应这个版本的 JDK 才认得` : "先在启动器里确认这个版本用的 Java 版本，参数要对应这个 JDK 才认得",
        "换回启动器默认的 Java 参数后重启；能启动再逐项加回去",
        "不要动模组，JVM 还没加载游戏就退出了",
      ]),
      notes: ["这不是模组问题，移除模组无效"],
    };
  }

  if (e.type === "launcher_sqlite_io") {
    return {
      fault: "启动器数据库损坏（SQLite disk I/O error）",
      evidence: A([
        `${e.dbError || "SQLiteDiskIOException"}：${e.dbMessage || "disk I/O error"}`,
        "，编译 PRAGMA journal_mode 时被系统拒绝；启动器还没进游戏就退出",
        e.device ? `；设备 ${e.device}` : "",
        e.osVersion ? `（${e.osVersion}）` : "",
      ]).join(""),
      steps: [
        "先看手机存储是不是满了或快满，腾出至少 2～3G 空间",
        "设置 → 应用 → FCL → 存储，清“缓存”；仍不行再清“存储空间”（会丢启动器设置，存档另备份）",
        "把 FCL 的 .minecraft 目录移到内置存储的其它路径，避开被系统只读挂载的外置卡",
        "重启手机后再打开启动器；还报同一 SQLite 错误就重新安装 FCL",
      ],
      notes: ["这是启动器自己的数据库问题，移除模组无效", "游戏存档通常还在，清数据前先备份"],
    };
  }

  if (e.type === "vulkan_semaphore_timeout") {
    return {
      fault: "Vulkan 渲染超时（等待 VK semaphore）",
      evidence: A([
        e.vkError ? `${e.vkError}：${e.vkMessage || "waiting for VK semaphore"}` : "渲染线程等待 VK semaphore 超时",
        e.vkDriver ? `；当前 Vulkan 驱动 ${e.vkDriver}` : "",
      ]).join(""),
      steps: A([
        "启动器图形设置里从 Vulkan 切回 OpenGL（或反之）后重启",
        e.mobile
          ? "检查系统更新，并在启动器中切换到支持的 OpenGL 后端测试"
          : "更新 GPU 驱动，必要时更新系统图形驱动",
        "降低渲染距离、关闭光影和 VSync 后再试",
        "如果问题仍可复现，请换回 OpenGL 实例",
      ]),
      notes: [
        "这是新版 Vulkan 后端的等待超时，不是相关模组的 Java 异常",
        "不是模组问题，不必急着移除模组",
        "26.x 的 Vulkan 后端还在早期，回退 OpenGL 最稳",
      ],
    };
  }

  if (e.type === "core_jar_missing") {
    return {
      fault: "启动器找不到游戏核心 jar（Invalid paths argument）",
      evidence: `Forge 拼接核心文件路径时发现有文件不存在：${e.corePath || "libraries 下的核心 jar"}`,
      steps: [
        "在启动器里对该版本执行“修复 / 重新下载”，让启动器补回 libraries 里的核心 jar",
        "检查这个路径下是不是被清理软件删了文件；有备份就恢复",
        "不要手动从别的整合包复制 libraries，版本号对不上仍会报同一错误",
        "修复后重启；还是同一路径缺失就删掉该版本重新安装",
      ],
      notes: ["这不是模组问题，移除模组无效"],
    };
  }

  if (e.type === "quilt_gui_crash") {
    return {
      fault: "Quilt Loader 启动失败（错误界面通信超时）",
      evidence: A([
        e.quiltVersion ? `Quilt Loader ${e.quiltVersion}` : "Quilt Loader",
        " 抛出 LoaderGuiException: Forked communication failure，底层是 TimeoutException（错误界面通信超时没弹出来）",
        e.crashPath ? `；完整报告在 ${e.crashPath}` : "",
      ]).join(""),
      steps: A([
        e.crashPath ? `先打开 ${e.crashPath}，看 -- Crash -- 里第一个模组相关的 Caused by` : `先找崩溃报告目录里对应的 quilt_loader 报告，看第一个模组相关的 Caused by`,
        "把 Quilt Loader 更新到最新版，再重新启动游戏",
        "如果仍然失败，请临时移出一半模组二分定位；Quilt 与部分 Forge 模组混装也容易触发",
        "不需要 Quilt 独占功能的话，换 Fabric 或 Forge 对应版本更稳",
      ]),
      notes: ["错误界面超时只是表象，真正原因通常在崩溃报告或前面的模组报错里"],
    };
  }

  if (e.type === "java_path_missing") {
    const via = e.viaRelauncher ? "Cleanroom Relauncher 重启第二段进程时" : "启动器";
    return {
      fault: `启动器设置的 Java 路径不存在${e.javaPath ? `（${e.javaPath}）` : ""}`,
      evidence: A([
        `${via}执行 ${e.javaPath || "配置的 java"} 失败`,
        "：Cannot run program … CreateProcess error=2（系统找不到指定的文件）",
        e.workDir ? `；工作目录 ${e.workDir}` : "",
        "，游戏还没开始加载就退出",
      ]).join(""),
      steps: A([
        "进启动器的 Java 设置，重新选一个当前设备上真实存在的 Java（列表里失效的条目先删掉）",
        e.javaPath ? `确认 ${e.javaPath} 所在磁盘盘符和目录没有改名、移动或被卸载` : "Windows 下必须是完整的 bin\\javaw.exe",
        "没有可用 Java 就重新下载/导入一个 64 位运行时，再启动",
        "不要移除模组，这时 JVM 还没启动",
      ]),
      notes: [e.viaRelauncher ? "Relauncher 会按版本设置再启动一次，第一段 Java 8 能跑不代表配置的 Java 25 存在" : "CreateProcess error=2 是找不到文件，不是权限不足"],
    };
  }

  if (e.type === "disk_full") {
    return {
      fault: "设备存储空间不足，游戏写文件失败",
      evidence: A([
        e.accessErr ? `日志原文：${e.accessErr}` : "日志原文：IOException: No space left on device",
        e.diskWriter ? `；失败发生在 ${e.diskWriter} 写文件时` : "",
        "，游戏已经启动过、是在保存时写不进磁盘",
      ]).join(""),
      steps: A([
        "先清理设备存储：至少空出几 GB，Android 上要看的是游戏所在分区（内部存储 / SD 卡），不只是系统分区",
        "删掉不用的整合包、备份、录屏、截图、日志，必要时清空崩溃报告和日志目录",
        "关掉云盘/相册自动备份，别让它边玩边占空间",
        "空间够了再启动；如果存档所在磁盘本身就满，先把存档移到有空间的盘",
      ]),
      notes: [
        "这不是模组问题，也不用删模组或改 Java 参数；报错是 IOException 磁盘空间不足",
        "只删日志不够时，检查启动器的“下载缓存 / 安装包缓存”目录，那里通常占几个 GB",
      ],
    };
  }

  if (e.type === "launch_requirement") {
    const name = e.reqName || "";
    const needG = e.reqNeedGB || (e.xmxMB ? Math.ceil(e.xmxMB / 1024) : 0);
    const haveG = e.reqHaveGB || (e.xmxMB ? Math.round((e.xmxMB / 1024) * 10) / 10 : 0);
    const who = e.reqLauncher ? `（检测到的启动器：${e.reqLauncher}）` : "";
    if (/Memory/i.test(name) || /RAM/i.test(e.reqTitle || "") || e.reqNeedGB) {
      return {
        fault: A([
          "分配内存低于整合包要求，启动前检查拦截了启动",
          needG ? `（要求至少 ${needG}G，当前 ${haveG ? `${haveG}G` : "更低"}）` : "",
        ]).join(""),
        evidence: A([
          `日志里的致命错误：The unmet requirement is: "${name}"`,
          who,
          e.reqBody ? `；${e.reqBody}` : "",
          "；游戏被启动前检查拦下，Java 进程随后以退出码 1 结束",
        ]).join(""),
        steps: A([
          haveG
            ? `在启动器的实例内存设置里把最大内存调到至少 ${needG}G（当前约 ${haveG}G），再启动一次`
            : needG
              ? `在启动器的实例内存设置里把最大内存调到至少 ${needG}G，再启动一次`
              : "在启动器的实例内存设置里把最大内存调到 4G 或以上，再启动一次",
          "先关掉浏览器、录屏等占内存的程序，确认系统还有足够可用内存（物理内存不足时调高只会让系统去用交换分区，反而更卡）",
          "如果设备内存本身不足，去掉整合包里不用的大型模组、降低渲染距离，或换更小的整合包",
          "调整后仍提示同样的要求，就检查是不是改了错误的实例（多开/分身场景下配置容易写到另一个实例）",
        ]),
        notes: A([
          "这是整合包自带的启动前检查（常见于 itlt 这类“启动要求检查”模组），不是崩溃，也不是相关模组的 Java 异常",
          "日志里同时出现的 Permission denied / IOException 是它在后台尝试弹出提示窗口失败留下的噪声，不是主因",
        ]),
      };
    }
    return {
      fault: `整合包的启动要求未满足（${name}）`,
      evidence: A([
        `日志里的致命错误：The unmet requirement is: "${name}"`,
        who,
        e.reqBody ? `；${e.reqBody}` : "",
        e.reqGuide ? `；日志给出的说明链接 ${e.reqGuide}` : "",
        "；游戏被启动前检查拦下，Java 进程随后以退出码 1 结束",
      ]).join(""),
      steps: A([
        "按日志给出的说明处理：先把该启动器/整合包更新到最新版，再启动一次",
        e.reqGuide ? `日志里的说明链接 ${e.reqGuide} 讲了具体原因，可以照着处理` : "",
        "仍然不满足就去整合包主页查看要求，或者先移除那个“启动要求检查”类模组，再启动一次确认游戏本体没问题",
      ]),
      notes: [
        "这是整合包自带的启动前检查，不是崩溃",
        "日志里同时出现的 Permission denied / IOException 是后台尝试弹出提示窗口失败留下的噪声，不是主因",
      ],
    };
  }

  if (e.type === "access_disk") {
    const space = /no space left|enospc/i.test(e.accessErr || "");
    if (e.accessZipClose) {
      return {
        fault: "关闭压缩包时存储 I/O 错误",
        evidence: A([
          e.accessErr ? `日志原文：java.io.IOException: ${e.accessErr}` : "ZipFile 关闭时底层存储返回 I/O 错误",
          e.mobile ? "；Android 的 ErrnoException 在后台清理线程关闭 ZipFile 时报告该错误" : "；关闭 ZipFile 时底层文件系统返回 I/O 错误",
        ]).join(""),
        steps: A([
          "先重启启动器或游戏再试一次：这是后台清理线程关闭 ZipFile 时的 I/O 错误，可能偶发",
          "检查实例所在存储是否正常可写：确认剩余空间充足，没有同步或扫描程序占用该目录；外置存储或 SD 卡路径可把实例复制到内置存储再试",
          "仍出现就重新下载或重新解压当前整合包和模组压缩包，排除压缩包或存储位置损坏",
        ]),
        notes: ["报错发生在 ZipFile 的清理线程（cleaner/finalizer）关闭文件时，不是具体模组代码主动抛出的异常"],
      };
    }
    if (e.accessDiscovery) {
      const jar = e.accessModJar || "这个 jar";
      return {
        fault: `权限不足，Fabric 读取模组文件失败（${jar}）`,
        evidence: A([
          e.accessErr ? `日志原文：${e.accessErr}` : "读取模组文件时被系统拒绝（Permission denied）",
          "；Fabric 在 Mod discovery 阶段分析这个 jar 失败，随后报 Incompatible mods found! 并以退出码 1 结束",
        ]).join(""),
        steps: A([
          `先确认 ${jar} 还能正常读取：在文件管理里检查权限，或删除后重新下载、从整合包重新解压这一个文件`,
          "手机 / 移动端给启动器“所有文件访问”权限，确认实例和 mods 目录不是只读，也没被同步或其它程序占用",
          "把实例复制到启动器内置目录再启动测试，排除外部存储路径的权限限制",
          "只处理这一个模组文件即可，不要因为 Incompatible mods found! 就去删其它模组",
        ]),
        notes: ["这是读取 jar 的权限问题，不是真的模组版本冲突；Incompatible mods found! 是 Mod discovery 失败后的统一提示"],
      };
    }
    // 读 /sys/devices/... 这类系统伪文件被拒绝，是某个组件在枚举硬件信息，不是游戏目录权限
    const sysfs = /^\/sys\/|^\/proc\/|^\/dev\//.test(e.accessPath || "");
    if (sysfs) {
      return {
        fault: `有组件在读取系统文件时被系统拒绝（${e.accessPath}）`,
        evidence: A([
          `崩溃报告里的异常是 ${e.accessErr || `AccessDeniedException: ${e.accessPath}`}`,
          "，路径在 /sys/ 下，是系统内核暴露的硬件信息（CPU 频率/电压），普通应用默认读不到",
          e.accessStage === "tick"
            ? "；游戏已经启动、跑客户端 tick 时崩掉，不是模组文件或游戏目录坏了"
            : "；不是模组文件或游戏目录坏了",
        ]).join(""),
        steps: A([
          "这不是模组、Java 或存档的问题，先不要删模组",
          "在系统设置里给启动器“所有文件访问”权限（部分机型 /sys 下的节点仍然读不到，属正常）",
          "更新启动器和它的硬件信息组件到最新版；新版通常会对读不到的系统节点做容错",
          "还崩就换一个内置运行时的启动器版本对照，确认是不是启动器组件在枚举 CPU 信息",
        ]),
        notes: ["报错路径 /sys/devices/system/cpu/... 是系统内核文件，和 mods 文件夹无关"],
      };
    }
    return {
      fault: space ? "磁盘空间不足" : "权限不足，启动器无法访问文件",
      evidence: A([
        e.accessPath ? `无法执行或写入 ${e.accessPath}` : "文件访问失败",
        e.accessErr ? `：${e.accessErr}` : "",
        e.accessBy ? `（${e.accessBy}时被拒绝）` : "",
        "，游戏还没进入，不是模组抛出的异常",
      ]).join(""),
      steps: space
        ? [
          "清理设备存储，至少留出几 GB 空间",
          "删掉不用的整合包、存档备份和录屏，再启动",
          "检查文件管理里该目录是否只读",
        ]
        : e.mobile
          ? [
            "在系统文件管理里给启动器“所有文件访问”权限",
            "确认 Java 运行时目录和游戏目录可读写，不是被锁或只读",
            "移动端还要关闭系统的应用双开/分身，换回原始安装目录",
            "如果仍然失败，请重新安装 Java 运行时或换一个内置运行时的启动器版本",
          ]
          : [
            "看报错路径（如 fml.toml 所在目录）是不是只读或被锁：右键属性确认不是“只读”，有杀毒/安全软件正在扫描就加白名单",
            "用管理员身份运行启动器，或把整个游戏目录放到当前用户可写的路径（别放 C 盘 Program Files、系统盘根目录）",
            "路径里别带太长的中文/空格/括号组合，必要时换个短路径测试",
            "确认没有其它程序（备份同步、压缩软件、另一个启动器）正打开这个目录，关掉后重启",
          ],
      notes: [
        e.sawExitTrapped
          ? "后面的 FMLSecurityManager$ExitTrappedException 只是 System.exit 被捕获，不是真正原因"
          : "游戏还没进入就报这个错，是启动器写配置/读文件被系统拒绝，不是模组问题",
      ],
    };
  }

  if (e.type === "forge_bootstrap_module") {
    // 需要的 Java 版本只从日志里抽（加载器/实例清单声明的 “requires Java N”“Java N or above”），不写死对照表
    const reqJava = e.requiredJava;
    return {
      fault: A([
        "Forge 启动早期模块解析失败（还没进游戏就退出，退出码 1）",
        e.bootstrapVersion ? ` / Forge Bootstrap ${e.bootstrapVersion}` : "",
      ]).join(""),
      evidence: A([
        "net.minecraftforge.bootstrap",
        e.bootstrapVersion ? `@${e.bootstrapVersion}` : "",
        " 的 Bootstrap.moduleMain 在 java.lang.module.Configuration.resolveAndBind 处抛异常",
        e.instanceVersion ? `；实例版本：${e.instanceVersion}` : "",
        e.javaVersion ? `；当前 Java ${e.javaVersion}` : "",
        reqJava ? `；日志要求 Java ${reqJava} 及以上` : "",
        "（日志在这里被截断，没留下异常类型）",
      ]).join(""),
      steps: A([
        reqJava && e.javaVersion && !e.javaVersion.startsWith(String(reqJava))
          ? `当前是 Java ${e.javaVersion}，日志要求 Java ${reqJava} 及以上：在启动器里把 Java 换成 Java ${reqJava} 或更高再启动`
          : reqJava
            ? `确认启动器用的是 Java ${reqJava} 或更高版本（日志要求）；换错 Java 会直接卡在模块解析`
            : "确认启动器用的 Java 版本符合该 Minecraft 版本和加载器的要求（以加载器日志或版本说明里写的为准），别混用旧 Java",
        "Forge 安装不完整也会在这一步失败：重新安装/修复这个 Forge 版本，或换一个已装好的实例再试",
        "确认没有同时用两个启动器往同一个 versions 目录里写同一个 Forge 版本",
        "仍然复现就保留完整启动器日志（别截断），按日志里被截掉的异常类型继续排查",
      ]),
      notes: [
        "这是 Forge 还没加载 Minecraft 就失败，和模组、光影、存档无关；先别删 mods",
      ],
    };
  }

  if (e.type === "mc_jar_corrupt") {
    const cls = e.mcJarClass || "ClientBrandRetriever";
    const jar = e.mcJarName || "Minecraft 本体 jar";
    return {
      fault: `Minecraft 本体 jar 被改动或损坏，FML 拒绝启动（${cls} 校验失败）`,
      evidence: A([
        e.mcJarRaw ? `日志原文：${e.mcJarRaw}` : "日志提示 The minecraft jar file appears to be corrupt!",
        e.mcJarFmlStop ? "；For your safety, FML will not launch minecraft" : "",
        cls ? `；校验的类为 ${cls}` : "",
        e.mcJarName ? `（${jar}）` : "",
      ]).join(""),
      steps: A([
        `先用启动器重新安装/修复 Forge（或用干净的原版 jar 重新打补丁），让 FML 重新生成干净的 Minecraft 本体 jar`,
        "如果手动改过 minecraft jar、装过修改器或替换过版本 jar：恢复成干净的官方版本再装 Forge；不要手动修改原版类文件",
        e.mcJarIgnoreFlag
          ? "只想先启动测试：在启动器 JVM 参数里加 -Dfml.ignoreInvalidMinecraftCertificates=true（日志原文给出的跳过校验参数），但之后仍建议换回干净 jar"
          : "只想先启动测试：可在启动器 JVM 参数里加 -Dfml.ignoreInvalidMinecraftCertificates=true 跳过校验，但之后仍建议换回干净 jar",
        "还是不行就新建一个干净实例，只装 Forge 和必要模组，排除旧 jar / 启动器残留",
      ]),
      notes: [
        "这是 Forge/FML 在启动早期校验 Minecraft 本体 jar 失败，不是模组列表、Java 或内存问题",
        e.mcJarName ? `问题 jar：${jar}` : "",
      ].filter(Boolean),
    };
  }

  if (e.type === "server_tick_npe") {
    const mod = e.stMod || "";
    const shortCls = e.stClass ? e.stClass.split(".").pop() : "";
    const method = e.stMethod || "";
    const where = shortCls && method ? `${shortCls}.${method}` : (shortCls || "模组代码");
    const modTxt = mod ? `模组 ${mod}${e.stVersion ? ` ${e.stVersion}` : ""}` : "模组";
    return {
      fault: `${modTxt} 的服务端 tick 回调空指针（${where}）`,
      evidence: A([
        "日志原文：Description: Exception in server tick loop",
        e.stNpe ? `；java.lang.NullPointerException: ${e.stNpe}` : "；java.lang.NullPointerException",
        e.stClass ? `；出错栈顶 ${e.stClass}.${method}(${e.stLine || ""})` : "",
        mod ? `，来自模组 ${mod}${e.stVersion ? ` ${e.stVersion}` : ""}${e.stJar ? `（${e.stJar}）` : ""}` : "",
        e.stHandler ? `；tick 入口是 ${e.stHandler}` : "",
      ]).join(""),
      steps: A([
        "先备份存档，再进游戏复现；这是服务端 tick 循环里模组回调取到 null 而崩，先别在原档上反复触发同一场景",
        mod
          ? `把 ${mod}${e.stJar ? `（${e.stJar}）` : ""} 更新到与当前 Minecraft 版本匹配的最新版；日志里出错点是 ${where}${e.stHandler ? `，由 ${e.stHandler} 在每个 tick 调用` : ""}`
          : `把栈里的模组（${where}）更新到与当前 Minecraft 版本匹配的构建`,
        mod
          ? `若已是最新版，先暂时移出 ${mod} 进存档确认不再崩；仍崩就按 ${where} 的栈帧反馈给模组作者`
          : `若已是最新版，先暂时移出对应模组进存档确认不再崩；仍崩就按 ${where} 的栈帧反馈给模组作者`,
        "如果只在某个存档或场景出现，用备份副本测试，必要时回退到崩溃前的存档；这和 Java/内存无关",
      ]),
      notes: [
        "崩溃发生在服务端 tick 循环（Exception in server tick loop），不是启动缺类或资源解析错误",
        e.stHandler ? `tick 入口：${e.stHandler}` : "",
      ].filter(Boolean),
    };
  }

  if (e.type === "process_exit") {
    const code = String(e.exitCodeRaw || e.exitCode || "未知");
    // 0xc0000005 = Windows 访问违例：JVM 原生崩溃，日志里常来不及写异常栈，多半对应 hs_err / crash-report
    const isWinAV = /^0xc0000005$/i.test(code);
    // SIGTERM(143) / SIGINT(130)：Linux / macOS 上关闭游戏窗口、启动器点“停止”都会让进程收到这个信号；
    // 日志里没有崩溃证据时，这不是崩溃
    const isSignalStop = (code === "143" || code === "130") && !isWinAV && e.exitSignalStop !== false;
    if (isSignalStop) {
      return {
        fault: `游戏进程被主动结束（退出码 ${code}，对应 SIGTERM / SIGINT），日志里没有崩溃异常`,
        evidence: A([
          `进程以退出码 ${e.exitCodeRaw} 结束（Linux/macOS 下 143 = 收到 SIGTERM，130 = 收到 SIGINT）`,
          e.stage ? `，日志末尾停在 "${e.stage}"` : (e.logHasLatestLog ? "（latest.log 末尾）" : "（日志末尾）"),
          "，这是关闭窗口 / 启动器停止进程时系统发出的正常终止信号，不是崩溃",
        ]).join(""),
        steps: A([
          "确认这次是不是自己关掉了游戏窗口，或在启动器里点了“停止”；如果是，可以直接忽略",
          "启动游戏后先别急着关：日志停在主界面附近就说明游戏已经正常加载完成",
          `如果反复出现退出码 ${code} 且不是你主动关闭的，检查启动器是否在后台自动更新、或者杀毒软件/系统把游戏进程结束了`,
          e.logHasCrashReports
            ? "仍然异常时再去找同一时间的 crash-reports 和 hs_err 文件；没有这两个文件就基本可以确认不是崩溃"
            : "仍然异常时再去找同一时间的崩溃报告和 hs_err 文件；没有这两个文件就基本可以确认不是崩溃",
        ]),
        notes: A([
          "143 = SIGTERM，130 = SIGINT：都是进程被要求正常退出的信号，常见于点关闭按钮",
          "这个退出码和日志最后一行都不能单独说明有故障；没有崩溃报告就不需要排查模组",
        ]),
      };
    }
    const steps = e.exitAfterStop
      ? [
          "日志末尾已经走完正常关服流程（玩家断开 → 关闭服务器 → 存档 → 卸载维度），说明游戏本身没有崩溃；先确认这次不是自己点“退出游戏”或启动器里点了“停止”",
          `反复出现同样的退出码 ${code}，检查启动器是否在后台更新、以及系统是否把这个进程结束了（查看系统 / 启动器的进程终止记录）`,
          "把启动器更新到最新版再试一次；启动器版本太旧时，给游戏进程的结束码可能不准",
          "如果进游戏后一直很卡，把渲染距离调低、光影关掉，减少内存和显存压力",
        ]
      : A([
      e.exitModJar
        ? `日志最后打印的是 ${e.exitModJar} 的输出（"${e.stage || ""}"），随后进程以退出码 ${code} 结束：先把 ${e.exitModJar} 移出 mods 再启动一次，确认能进主菜单`
        : "",
      e.logHasCrashReports
        ? "先检查同一时间生成的 crash-reports 和 hs_err 文件；如果有，按报告中的异常栈定位根因"
        : "先检查同一时间生成的崩溃报告和 hs_err 文件；如果有，按报告中的异常栈定位根因",
      `退出码 ${code} 本身不能指出故障组件；核对启动器完整日志中退出前的最后阶段及 JVM 崩溃记录`,
      "确认启动器使用的 Java 路径、系统架构和运行时文件完整且来自同一套安装",
      e.logHasLatestLog
        ? "若再次发生，保留完整 latest.log、退出码和对应的崩溃报告，再按最早的致命错误排查"
        : "若再次发生，保留完整启动日志、退出码和对应的崩溃报告，再按最早的致命错误排查",
    ]);
    if (e.exitCode === 137) steps.splice(2, 0, "退出码 137 常见于系统终止进程；同时检查设备内存和系统的进程终止记录");
    return {
      fault: isWinAV
        ? `游戏进程以 Windows 访问违例（0xc0000005）结束，JVM 没来得及记录异常`
        : e.exitAfterStop
          ? `游戏已正常关服后进程被结束（退出码 ${code}）`
          : e.exitModJar
            ? `游戏进程异常退出（退出码 ${code}，最后输出自 ${e.exitModJar}）`
            : "游戏进程异常退出（日志里没有 Java 异常）",
      evidence: A([
        `进程以退出码 ${e.exitCodeRaw} 结束`,
        e.exitAfterStop ? "，但日志末尾是正常关服序列（玩家断开 → 关闭服务器 → 存档 → 卸载维度），游戏本身已经正常结束，进程随后被启动器/系统结束" : "",
        e.stage ? `，日志末尾停在 "${e.stage}"` : (e.logHasLatestLog ? "（latest.log 末尾）" : "（日志末尾）"),
        e.exitModJar ? `；这一行是 ${e.exitModJar} 打印的，之后没有更多日志` : "",
        e.exitAfterStop ? "" : "，日志没有记录足以确认根因的异常栈",
      ]).join(""),
      steps: isWinAV
        ? A([
          "0xc0000005 是 Windows 的“访问违例”，等于 Java 进程在原生代码里崩了；先去崩溃报告目录和实例目录找同一时间的 hs_err 文件或崩溃报告，按里面的 Problematic frame 定位",
          "没有 hs_err 的话，先在启动器里把额外 JVM 参数恢复默认、把渲染器换成另一个（或关闭光影）再启动一次",
          "更新显卡驱动，并关掉内存超频（XMP）/CPU 超频后再试",
          e.exitModJar ? `日志最后阶段有 ${e.exitModJar} 的输出，但它只是最后打印的：二分排查时先移出 ${e.exitModJar} 验证` : "如果每次都崩在同一位置，再二分排查 mods（先移出一半，看能否进主菜单）",
          e.logHasLatestLog
            ? "如果仍然复现，把完整的 latest.log、退出码和 hs_err（若有）一起反馈"
            : "如果仍然复现，把完整的启动日志、退出码和 hs_err（若有）一起反馈",
        ])
        : steps,
      notes: A([
        isWinAV ? "0xc0000005 是 Windows 原生访问违例，不是普通的 Java 异常；日志可能来不及写出崩溃栈，要以 hs_err 和崩溃报告为准" : "",
        e.exitAfterStop ? "日志里已经正常关服，所以这不是模组或游戏崩溃；退出码只是进程结束方式，不代表相关模组出了问题" : "",
        !isWinAV && !e.exitAfterStop ? "退出码和日志最后一行都不能单独确认根因" : "",
        !isWinAV && e.exitModJar ? "只说明“最后输出的是它”，不等于已确认就是它导致退出：移除后能进就基本确定" : "",
      ]),
    };
  }

  if (e.type === "auth_header_illegal_char") {
    return {
      fault: "登录令牌里有非法字符，Realms 请求头被 JDK 拒绝",
      evidence: A([
        e.headerRaw ? `java.lang.IllegalArgumentException: Illegal character(s) in message header value: ${e.headerRaw}` : "java.lang.IllegalArgumentException: Illegal character(s) in message header value",
        "；崩溃链是 RealmsClient.clientCompatible → Request.cookie → HttpURLConnection.setRequestProperty",
        e.screenName ? `，崩在 ${e.screenName}` : "",
      ]).join(""),
      steps: [
        "退出当前账号后重新登录，让启动器重新签发一次令牌",
        "外置登录用户确认令牌里没有空格、中文或换行；重新签发令牌再试",
        "换用启动器内置的正版账号登录，能进游戏就说明是原账号令牌的问题",
        "把启动器更新到最新版，旧版拼 sid cookie 时不会过滤非法字符",
      ],
      notes: [
        "这是登录 cookie（sid=token:…;user=…）被原样塞进 HTTP 头导致的，不是模组或存档问题",
        "Realms 的兼容性检查在标题界面就会跑，所以还没进世界就崩",
      ],
    };
  }

  if (e.type === "auth_401") {
    return {
      fault: "账号认证失败（401 / Realms）",
      evidence: A([
        e.authError ? `日志出现 ${e.authError}` : "日志出现 401 未授权",
        e.authPath ? `，接口 ${e.authPath}` : "",
        "（HTTP 401 / Realms 未授权）",
        e.signedJwt ? "；Realms 随后报 Failed to parse into SignedJWT" : "",
      ]).join(""),
      steps: [
        "退出启动器账号后重新登录，刷新正版令牌",
        "外置登录（皮肤站 / 第三方登录）检查皮肤站是否可访问、令牌是否过期",
        "刷新后仍 401，就换启动器内置账号登录，确认令牌不是被其它设备挤掉",
      ],
      notes: ["只玩单人/局域网时，401 通常只是警告，可以先忽略"],
    };
  }

  if (e.type === "loader_config_null") {
    return {
      fault: "加载器自身配置读取失败（Forge/FML 配置项为 null）",
      evidence: A([
        "游戏启动阶段崩溃：Forge 的 FMLConfig$ConfigValue.getConfigValue 返回 null，",
        "Cannot invoke \"java.lang.Boolean.booleanValue()\" 因为读到的值是空",
        e.fmlConfigFile ? `（${e.fmlConfigFile}）` : "",
        "；日志里那些 Error loading class 只是可选兼容层的警告",
      ]).join(""),
      steps: A([
        "先把版本目录下 config 文件夹里的 forge-common.toml、forge-client.toml 备份后删掉，让 Forge 重新生成",
        "启动器里该版本先删除再重新安装一次，确保 Forge 库文件完整",
        "如果问题仍然存在，请换一个同版本区间的 Forge 构建",
      ]),
      notes: [
        "这是加载器自己的配置文件读失败，不是缺模组前置或 Java 版本问题",
        "日志里缺的 sodium 类只是可选兼容层的警告，移除模组无法解决此问题",
      ],
    };
  }

  if (e.type === "api_mismatch") {
    const shortCls = e.apiClass ? e.apiClass.split(".").pop() : "";
    return {
      fault: `${e.apiCaller} 引用的 ${e.apiDep} 接口类不存在（版本不匹配）`,
      evidence: A([
        `${e.apiCaller} 的 ${e.apiHost || "兼容层"}${e.apiMethod ? `.${e.apiMethod}` : ""} 引用了 ${e.apiDep} 的 API 类 ${e.apiClass}`,
        `，但日志里装的 ${e.apiDep}${e.apiDepVersion ? ` ${e.apiDepVersion}` : ""} 没有 ${shortCls}（ClassNotFoundException），启动加载兼容代码时直接崩`,
      ]).join(""),
      steps: A([
        `把 ${e.apiCaller} 和 ${e.apiDep} 更新到互相匹配的版本，${e.apiCaller} 的兼容层通常只认特定 ${e.apiDep} 版本`,
        `在 ${e.apiCaller} 的发布页核对对 ${e.apiDep} 的版本要求；选择同时支持当前 Minecraft、模组加载器和该依赖版本的文件`,
        `不需要 ${e.apiCaller} 联动 ${e.apiDep} 时可以临时移除其中一个`,
      ]),
      notes: ["这是兼容代码引用了已装版本里不存在的类，不是缺 Java 库或内存问题"],
    };
  }

  if (e.type === "class_init") {
    return {
      fault: "类初始化失败（NoClassDefFoundError）",
      evidence: `${e.initClass || "该类"} 在初始化时失败；请查看更早的异常以确定原因`,
      steps: [
        "在日志中查找首次出现的 ExceptionInInitializerError 或该类的初始化异常",
        "沿 Caused by 检查具体原因，例如配置读取失败或本地库加载失败",
        "结合异常栈核对对应模组或运行库的版本和来源",
      ],
    };
  }
  if (e.type === "loader_class_missing") {
    return {
      fault: `${e.loaderName || "模组加载器"} 启动入口类缺失`,
      evidence: A([
        `${e.missingClassError || "ClassNotFoundException"}：找不到 ${e.missingClass || "加载器启动入口"}；这是加载器自己的入口类，不是相关模组的前置依赖`,
        e.loaderModuleMissing
          ? `；启动参数里模块路径指向了 ${e.loaderModuleJar || e.loaderModuleMissing}，但 JVM 报 Unknown module: ${e.loaderModuleMissing}，说明这个 jar 文件缺失或为空`
          : "",
        e.loaderJre ? `；实例使用的是 FCL 自带的 ${e.loaderJre}` : "",
        e.exitCode ? `；进程以退出码 ${e.exitCode} 结束` : "",
      ]).join(""),
      steps: A([
        `在启动器中校验或重新安装当前实例的 ${e.loaderName || "加载器"} 版本及其 libraries 文件${e.loaderModuleJar ? `（重点看 libraries/cpw/mods/bootstraplauncher/ 下的 ${e.loaderModuleJar} 是否存在且不为 0 字节）` : ""}`,
        "确认 Minecraft 版本、加载器版本和实例目录来自同一次安装，没有混用其他实例的版本文件",
        e.loaderJre ? `日志里用的是 ${e.loaderJre}：如果是自动选的 JRE，可在 FCL 里换回与 ${e.loaderName || "加载器"} 配套的 Java 版本再试` : "如果重新安装后仍缺类，删除该实例损坏的加载器安装并由启动器重新生成；不要把加载器 jar 放进 mods",
        "保留完整启动日志和加载器版本号，以便区分启动器下载失败与实例文件损坏",
      ]),
      notes: [
        e.logHasKnot
          ? "BootstrapLauncher、KnotClient / KnotServer 属于加载器自己的启动入口类，缺的是它们说明游戏本体或启动器不完整"
          : "缺的是加载器自己的启动入口类，说明游戏本体或启动器安装不完整，不是模组前置",
      ],
    };
  }
  if (e.type === "missing_class") {
    if (/^net\.minecraft\./.test(e.missingClass || "")) {
      // 实例装了会改写原版类的转换器（TransformationService / Tweaker）：
      // 类找不到多半是它与当前加载器 / Minecraft 版本不兼容，不是客户端 jar 坏了
      if (e.classTransformers && e.classTransformers.length) {
        const tc = e.classTransformers[0];
        const tName = tc.name || "类转换器";
        const tFull = tc.full || tName;
        const mcVer = (e.mcVersion || e.gameVersion || "").trim()
          || ((e.launchVersionArg || "").match(/\d+\.\d+(?:\.\d+)?/) || [""])[0];
        return {
          fault: `${tName} 改写了原版类，导致 ${e.missingClass.split(".").pop()} 找不到`,
          evidence: A([
            `ClassNotFoundException：${e.missingClass}`,
            `；日志里有 ${tFull}，它在启动时重写原版类`,
            e.missingCount > 1 ? `；同样的找不到原版类共 ${e.missingCount} 处` : "",
            e.mcVersion ? `（实例 Minecraft ${e.mcVersion}）` : "",
          ]).join(""),
          steps: A([
            `先把 ${tName} 从实例里移出去再启动，确认游戏能进主菜单；这类报错通常是 ${tName} 与当前加载器 / Minecraft 版本不兼容`,
            mcVer ? `不想移除 ${tName} 的话，换成与 Minecraft ${mcVer} 及当前加载器版本匹配的 ${tName} 构建` : `不想移除 ${tName} 的话，换成与当前 Minecraft 和加载器版本匹配的 ${tName} 构建`,
            `不要先删存档或重下整个游戏本体：原版类是被 ${tName} 改写后找不到的，不是客户端文件坏了`,
            `如果移除 ${tName} 后仍然报同样的类找不到，再按“客户端 jar 不完整”处理（重下/校验游戏版本）`,
          ]),
          notes: [
            `日志里同时缺多个 net.minecraft 类时，先看是不是 ${tName} 在改写它们，而不是直接判定客户端坏了`,
          ],
        };
      }
      return {
        fault: "游戏本体类缺失（客户端 jar 不完整或版本对不上）",
        evidence: `ClassNotFoundException：${e.missingClass}；加载时找不到游戏类，可能与客户端文件不完整或版本不匹配有关`,
        steps: [
          "在启动器里重新下载/校验该游戏版本，或删掉 versions 里的版本 jar 让它重新下载",
          "确认实例的 libraries 与游戏版本一致，不要从别的整合包直接复制版本文件",
          "不要先移除模组：原版类缺失不是模组前置问题",
        ],
        notes: ["日志里同时缺多个 net.minecraft 类时，基本就是客户端本体坏了或版本混装"],
      };
    }
    if (e.mcOwner) {
      const owner = e.mcOwner;
      const pkg = e.mcPkgSeg || "";
      const KNOWN_DEP = [
        [/^mezz\.jei(?:\.|$)/i, { name: "Just Enough Items（JEI）", id: "jei" }],
        [/^dev\.emi\.emi/i, { name: "EMI", id: "emi" }],
        [/^me\.shedaniel\.rei(?:\.|$)/i, { name: "Roughly Enough Items（REI）", id: "rei" }],
        [/^appeng\./i, { name: "Applied Energistics 2", id: "ae2" }],
        [/^top\.theillusivec4\.curios/i, { name: "Curios API", id: "curios" }],
        [/^com\.blakebr0\.mysticalagriculture/i, { name: "Mystical Agriculture", id: "mysticalagriculture" }],
      ];
      const known = KNOWN_DEP.find(([re]) => re.test(String(e.missingClass || "")));
      const depLabel = known ? known[1].name : (pkg ? `${pkg} 包所属的模组` : "它依赖的模组");
      const shortCls = String(e.missingClass || "").split(".").pop();
      return {
        fault: known
          ? `模组 ${owner} 缺少前置 ${depLabel}（缺 ${shortCls}）`
          : `模组 ${owner} 缺少它依赖的类（${e.missingClass}）`,
        evidence: A([
          `日志原文：${e.mcOwnerLine || `Failed to register automatic subscribers. ModID: ${owner}`}`,
          e.mcOwnerFailure ? `；崩溃报告 Failure message: ${e.mcOwnerFailure}` : "",
          e.missingCallerClass ? `；崩溃时调用它的是 ${e.missingCallerClass}` : "",
          `；${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
          e.mcPkgOnlyInError
            ? `；日志的模组列表和 jar 名里都没有 ${known ? `${depLabel}${known ? `（id ${known[1].id}）` : ""}` : `提供 ${pkg} 包的 jar`}，说明那个前置没有装`
            : "",
        ]).join(""),
        steps: A([
          e.mcOwnerJar
            ? `先把 ${e.mcOwnerJar} 移出 mods，确认游戏能启动（它是唯一报错的模组，先排除它）`
            : `先把 ${owner} 移出 mods，确认游戏能启动`,
          known
            ? `在发布页下载 ${depLabel}（${known[1].id}），版本要支持当前 Minecraft 和加载器（${loadersLabel(e)}），放进 mods 后再把 ${owner} 放回来`
            : (pkg && e.mcPkgOnlyInError
              ? `${owner} 依赖提供 ${pkg} 包的模组（日志的模组列表里没有它）：装上与当前 Minecraft 和加载器匹配的版本，再把 ${owner} 放回来`
              : `${owner} 用到了 ${e.missingClass}，把它依赖的模组一起装上，版本要和 ${owner} 对得上`),
          `${owner} 和它依赖的模组要同一批版本：升级其中一个就两个一起升，别只换补丁不换本体`,
          "只删存档、改内存或换 Java 都没用，这是缺类导致的启动失败",
        ]),
        notes: [
          e.mcOwnerLine && /Failed to create mod instance/i.test(e.mcOwnerLine)
            ? "这类报错发生在创建模组实例时，此时游戏还没进主菜单"
            : "这类报错发生在注册事件监听时（AutomaticEventSubscriber），此时游戏还没进主菜单",
          e.mcOwnerJar ? `崩溃报告里的 Mod File 就是这个补丁的 jar，问题出在补丁而不是本体：${e.mcOwnerJar}` : "",
        ].filter(Boolean),
      };
    }
    // 缺类的包段和调用它的模组包段相同（如 org.mtr.* 调 org.mtr.libraries.*）：
    // 是这个模组自己的 jar 不完整 / 版本对不上，不是少装了别人的前置
    const sameOwner = e.missingCallerPkg && e.missingClass && e.missingCallerPkg === e.missingClass.split(".").slice(0, 2).join(".");
    if (sameOwner) {
      const who = e.missingCallerMod || e.missingCallerPkg;
      return {
        fault: `${who} 找不到它自己 jar 里的类（${e.missingClass.split(".").pop()}）`,
        evidence: A([
          `日志原文：${e.missingClassError || "ClassNotFoundException"}: ${e.missingClass}`,
          e.missingCallerClass ? `；崩溃时调用它的是 ${e.missingCallerClass}` : "",
          e.missingCallerMod ? `，属于 ${e.missingCallerMod}` : "",
          "；缺类和调用方属于同一个模组，不是少装了别的前置",
        ]).join(""),
        steps: A([
          e.missingCallerMod ? `先把 ${e.missingCallerMod} 从 mods 移出去再启动，确认游戏能进主菜单（先排除它）` : `先把 ${who} 从 mods 移出去再启动，确认游戏能进主菜单`,
          e.missingCallerMod ? `再重新下载一份 ${e.missingCallerMod}，确认下载的是对应 Minecraft 版本和加载器（Fabric / Forge / NeoForge）的构建` : `再重新下载一份 ${who}，确认下载的是对应 Minecraft 版本和加载器（Fabric / Forge / NeoForge）的构建`,
          "放回去后如果还缺这个类，就带上完整日志和 jar 文件名反馈给模组作者",
          "不用去装别的模组补这个类：它本来就应该在同一个 jar 里",
        ]),
        notes: [
          "日志里没有说缺前置模组，缺的是这个模组自己 jar 里的类，不是少装了别人的前置",
        ],
      };
    }
    if (e.mcInstalledDep && e.missingCallerMod) {
      const caller = e.missingCallerMod;
      const dep = e.mcInstalledDep;
      const shortCls = String(e.missingClass || "").split(".").pop();
      const KNOWN_DEP = [
        [/^mezz\.jei(?:\.|$)/i, { name: "Just Enough Items（JEI）", id: "jei" }],
        [/^dev\.emi\.emi/i, { name: "EMI", id: "emi" }],
        [/^me\.shedaniel\.rei(?:\.|$)/i, { name: "Roughly Enough Items（REI）", id: "rei" }],
        [/^appeng\./i, { name: "Applied Energistics 2", id: "ae2" }],
        [/^top\.theillusivec4\.curios/i, { name: "Curios API", id: "curios" }],
        [/^com\.blakebr0\.mysticalagriculture/i, { name: "Mystical Agriculture", id: "mysticalagriculture" }],
      ];
      const known = KNOWN_DEP.find(([re]) => re.test(String(e.missingClass || "")));
      const depIsKnownBase = !!known && new RegExp(`^${known[1].id}(?:[-_]|$)`, "i").test(dep);
      if (known && !depIsKnownBase) {
        return {
          fault: `${caller} 需要的 ${known[1].name} 没有安装（缺 ${shortCls}）`,
          evidence: A([
            `日志原文：${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
            e.missingCallerClass ? `；崩溃时调用它的是 ${e.missingCallerClass}` : "",
            `，属于 ${caller}`,
            `；日志的模组列表里只有 ${dep}${e.mcInstalledVersion ? ` ${e.mcInstalledVersion}` : ""}，没有提供这个类的 ${known[1].name}（id ${known[1].id}）`,
          ]).join(""),
          steps: A([
            `在发布页下载 ${known[1].name}（${known[1].id}），版本要支持当前 Minecraft 和加载器（${loadersLabel(e)}），放进 mods`,
            `装好后重新启动；如果 ${caller} 还报同一个类，说明装的 ${known[1].name} 版本太旧或太新，换一个与 ${caller} 配套的版本`,
            `只想先进游戏的话，先把 ${caller} 从 mods 移出去，等装好 ${known[1].name} 再放回来`,
            "这类崩溃发生在启动阶段，和存档内容无关，删存档没有用",
          ]),
          notes: [
            `缺的类由 ${known[1].name} 提供，不是已安装的 ${dep} 的版本问题`,
          ],
        };
      }
      return {
        fault: `${caller} 需要的 ${dep} 类不存在（版本不匹配）`,
        evidence: A([
          `日志原文：${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
          e.missingCallerClass ? `；崩溃时调用它的是 ${e.missingCallerClass}` : "",
          `，属于 ${caller}`,
          `；日志的模组列表里已经装了 ${dep}${e.mcInstalledVersion ? ` ${e.mcInstalledVersion}` : ""}，但这个版本里没有 ${shortCls}`,
        ]).join(""),
        steps: A([
          `把 ${caller} 和 ${dep} 更新到互相匹配的版本：新版的 ${caller} 可能要求更高版本的 ${dep}，旧版也可能不兼容`,
          `在 ${caller} 的发布页核对对 ${dep} 的版本要求，选择同时支持当前 Minecraft 和 ${loadersLabel(e)} 的文件`,
          `不需要 ${caller} 联动 ${dep} 时，可以临时移除其中一个再启动`,
        ]),
        notes: [
          `缺的类由已安装的 ${dep} 提供，不是少装了前置模组；是两边版本对不上`,
        ],
      };
    }
    // 缺类的包段在日志里完全找不到对应模组（模组列表 / jar 名 / from mod）：
    // 就是少装了一个前置；此时有调用方的话，直接点名“谁引用了它”
    if (e.mcPkgOnlyInError && e.mcPkgSeg && e.missingCallerMod) {
      const caller = e.missingCallerMod;
      const shortCls = String(e.missingClass || "").split(".").pop();
      // 包名不是模组名：已知的“类所在包 → 模组”映射，映射不到就只说包
      const KNOWN_DEP = [
        [/^mezz\.jei(?:\.|$)/i, { name: "Just Enough Items（JEI）", id: "jei" }],
        [/^dev\.emi\.emi/i, { name: "EMI", id: "emi" }],
        [/^me\.shedaniel\.rei(?:\.|$)/i, { name: "Roughly Enough Items（REI）", id: "rei" }],
        [/^appeng\./i, { name: "Applied Energistics 2", id: "ae2" }],
        [/^top\.theillusivec4\.curios/i, { name: "Curios API", id: "curios" }],
        [/^com\.blakebr0\.mysticalagriculture/i, { name: "Mystical Agriculture", id: "mysticalagriculture" }],
      ];
      const known = KNOWN_DEP.find(([re]) => re.test(String(e.missingClass || "")));
      const depLabel = known ? known[1].name : `${e.mcPkgSeg} 包所属的模组`;
      return {
        fault: `${caller} 需要的 ${depLabel} 没有安装（缺 ${shortCls}）`,
        evidence: A([
          `日志原文：${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
          e.missingCallerClass ? `；崩溃时调用它的是 ${e.missingCallerClass}` : "",
          `，属于 ${caller}`,
          `；日志的模组列表和 jar 名里都没有 ${depLabel}${known ? `（id ${known[1].id}）` : ""}`,
        ]).join(""),
        steps: A([
          `在发布页下载 ${depLabel}${known ? `（${known[1].id}）` : ""}，版本要支持当前 Minecraft 和加载器（${loadersLabel(e)}），放进 mods`,
          `装好后重新启动；如果 ${caller} 还报同一个类，说明装的 ${depLabel} 版本太旧或太新，换一个与 ${caller} 配套的版本`,
          `只想先进游戏的话，先把 ${caller} 从 mods 移出去，等装好 ${depLabel} 再放回来`,
          "这类崩溃发生在启动阶段，和存档内容无关，删存档没有用",
        ]),
        notes: [
          `缺的是 ${depLabel} 提供的东西，不是 ${caller} 自己的 jar 坏了`,
        ],
      };
    }
    return {
      fault: "找不到模组需要的类（缺少前置 / jar 不完整）",
      evidence: A([
        `${e.missingClassError || "ClassNotFoundException"}：${e.missingClass || "未知类"}`,
        e.missingCallerClass ? `；崩溃时调用它的是 ${e.missingCallerClass}` : "",
        e.missingCallerClass ? "" : "；日志未确认该类所属的组件是否缺失",
      ]).join(""),
      steps: A([
        e.missingCallerMod ? `先看 ${e.missingCallerMod} 依赖什么：它要用的 ${e.missingClass.split(".").pop()} 应该在别的模组里` : "查看异常栈中调用该类的模组，结合完整类名和模组列表确认类的来源",
        "若加载器明确提示缺少前置，按提示安装支持当前游戏和加载器的版本",
        "若相关模组已安装，核对调用方与目标类所在模组的版本；必要时重新下载完整的 JAR 文件",
      ]),
    };
  }

  if (e.type === "model_parse") {
    const loaders = (e.modelLoaders && e.modelLoaders.length) ? e.modelLoaders : (e.modelId ? [e.modelId] : []);
    if (e.modelResource) {
      const res = e.modelResource;
      const domain = res.includes(":") ? res.split(":")[0] : "";
      const missingFile = e.modelMissingVariant || /FileNotFoundException/i.test(e.modelError || "");
      return {
        fault: (missingFile ? `方块状态 / 模型文件缺失（${res}）` : `模型 JSON 解析失败（${res}）`) + (loaders.length ? `；另有 Model loader '${loaders[0]}' not found` : ""),
        evidence: A([
          e.modelVariant ? `Exception loading model for variant ${e.modelVariant}` : "",
          e.modelMissingVariant ? "ModelBlockDefinition$MissingVariantException" : "",
          e.modelError ? e.modelError : "",
          e.modelSuppressedCount ? `Suppressed additional ${e.modelSuppressedCount} model loading errors for domain ${e.modelSuppressedDomain}` : "",
          loaders.length ? loaders.map((x) => `Model loader '${x}' not found`).join("；") : "",
        ].filter(Boolean)).join("；") || `${res} 无法加载`,
        steps: A([
          `核对 ${res} 属于哪个模组${domain ? `（${domain}）` : ""}或资源包，先更新提供方到支持当前 Minecraft 版本的构建`,
          e.modelSuppressedCount
            ? `同类模型缺失被折叠了 ${e.modelSuppressedCount} 条，多半是模组 jar 下载不完整或版本不匹配：重新下载 ${domain || "对应模组"} 的完整 jar 覆盖旧文件`
            : "若该模型由第三方资源包覆盖，暂时移出该资源包后重试",
          e.modelSuppressedCount
            ? `仍报错再移出第三方资源包排查，或换回支持当前 Minecraft / 加载器的 ${domain || "模组"} 构建`
            : "问题仍在时，保留完整日志并反馈给该模型资源的提供方；不要因此改 TOML 配置",
        ]),
      };
    }
    if (loaders.length) {
      const ids = loaders.map((x) => `'${x}'`).join("、");
      const domain = loaders[0].includes(":") ? loaders[0].split(":")[0] : "";
      return {
        fault: `模型加载器未注册（${loaders[0]}）`,
        evidence: A([
          loaders.map((x) => `Model loader '${x}' not found`).join("；"),
          "；模型用到的自定义加载器没有被当前模组/加载器注册，游戏会跳过这些方块或物品模型",
        ]).join(""),
        steps: A([
          e.logHasPortingLib
            ? `更新提供模型加载器的模组${domain ? `（${domain}）` : ""}以及 Porting Lib / 当前加载器到同一批兼容版本，再重启`
            : `更新提供模型加载器的模组${domain ? `（${domain}）` : ""}与当前加载器到互相兼容的版本，再重启`,
          `确认没有混装不同 Minecraft 版本的${domain ? ` ${domain} ` : ""}模组或资源包，先移出第三方资源包验证`,
          `仍然报错就重新下载${domain ? ` ${domain} ` : ""}的完整 jar；日志点名的加载器：${ids}`,
        ]),
      };
    }
    return {
      fault: "模型 / 方块状态 JSON 解析失败",
      evidence: e.modelVariant
        ? `Exception loading model for variant ${e.modelVariant}；模型或方块状态 JSON 解析失败，常见于资源包或模组版本不匹配`
        : "模型或方块状态 JSON 解析失败（MissingVariant / Missing required field），常见于资源包或模组版本不匹配",
      steps: A([
        "先把 resourcepacks 里的第三方资源包全部移出",
        "能启动后逐个加回，找出解析失败的那个包",
        "更新日志点名的模组，或换对应游戏版本",
      ]),
    };
  }

  if (e.type === "index_oob") {
    return {
      fault: "渲染批次越界崩溃（IndexOutOfBounds）",
      evidence: "Batching sections 时抛出 IndexOutOfBoundsException，通常是光影 / 渲染模组与当前版本不兼容",
      steps: A([
        "先移出光影包和渲染类模组（Iris / Sodium / RTX 相关）",
        "更新渲染模组到与游戏完全一致的版本",
        "不要只删一个无关模组碰运气",
      ]),
    };
  }

  if (e.type === "slot_range") {
    return {
      fault: `物品栏槽位越界（Slot ${e.slot}，有效范围 ${e.slotRange}）`,
      evidence: `java.lang.RuntimeException: Slot ${e.slot} not in valid range - ${e.slotRange}；通常是容器 / 背包 / 整理模组的槽位数量和界面不一致`,
      steps: A([
        "更新或临时移除背包、容器、物品整理类模组",
        "检查是否装了给容器扩容的模组，但客户端界面没跟上",
        "回退到能正常打开背包的版本组合",
      ]),
    };
  }

  if (e.type === "concurrent_mod") {
    if (e.concurrentLoaderRace) {
      const mods = (e.concurrentFailedMods || []).filter(Boolean);
      return {
        fault: "模组加载阶段崩溃：ModLauncher 并发加载模组时集合被修改（ConcurrentModificationException）",
        evidence: A([
          "Caused by: java.util.ConcurrentModificationException",
          "，栈帧在 cpw.mods.modlauncher.LaunchPluginHandler.computeLaunchPluginTransformerSet（加载器遍历插件集合时被并发修改）",
          mods.length ? `；同一时刻有 ${mods.length} 个模组创建实例失败：${mods.join("、")}` : "",
          e.concurrentMod ? `；首个报错的是 ${e.concurrentMod}${e.concurrentVersion ? ` ${e.concurrentVersion}` : ""}` : "",
        ]).join(""),
        steps: A([
          "这不是某一个模组坏了：是多个模组在加载阶段同时初始化时，加载器自身的插件集合被并发修改",
          "先重试启动一两次；偶发的竞态多半会过去，能进就说明不是配置损坏",
          "反复出现就升级 Forge/NeoForge 与启动器到当前 Minecraft 版本的最新版（加载器侧有修复），并确认启动器用的 Java 是配套版本",
          mods.length > 1
            ? `还不行就用二分法排查：先把日志里这批失败模组（${mods.slice(0, 4).join("、")} 等）临时移出一半，看失败数是否减少`
            : "还不行就把模组对半移出，看失败数是否减少",
          "不要按单个模组的版本不匹配去反复换版本：日志里是多个模组同时失败，指向加载器竞态",
        ]),
        notes: A([
          "日志里多个模组一起报 Failed to create mod instance，且 Caused by 指向 LaunchPluginHandler，属于加载器竞态",
          "先保留完整启动日志和崩溃报告，便于确认是否每次都停在同一个模组",
        ]),
      };
    }
    const owner = e.concurrentMod
      ? `；首个模组调用帧属于 ${e.concurrentMod}${e.concurrentVersion ? ` ${e.concurrentVersion}` : ""}`
      : e.concurrentJar ? `；首个非框架调用帧来自 ${e.concurrentJar}` : "";
    const caller = e.concurrentClass && e.concurrentMethod
      ? `（${e.concurrentClass}.${e.concurrentMethod}）`
      : e.concurrentCaller ? `（${e.concurrentCaller}）` : "";
    return {
      fault: e.concurrentMod ? `并发修改异常（调用栈指向 ${e.concurrentMod}）` : "并发修改异常（ConcurrentModificationException）",
      evidence: A(["ConcurrentModificationException：遍历集合时集合被修改", owner, caller]).join(""),
      steps: A([
        e.concurrentMod ? `核对 ${e.concurrentMod} 与当前 Minecraft、加载器版本是否匹配，并更新到兼容版本` : e.concurrentJar ? `核对 ${e.concurrentJar} 是否与当前 Minecraft、加载器版本匹配` : "查看异常后的首个非 Java / 加载器调用帧，确认具体模组或组件",
        e.concurrentMod ? `在测试副本中暂时停用 ${e.concurrentMod} 验证；确认复现关系后再决定是否移除` : "在测试副本中按调用栈逐项验证，避免根据异常类型猜测声音或实体模组",
        "如果首个调用帧来自 Minecraft 或加载器，继续检查其后第一个模组帧，并保留完整崩溃报告",
      ]),
    };
  }

  if (e.type === "asm_parse") {
    const base = e.asmJar ? e.asmJar.split(/[\\/]/).pop() : "";
    const shown = e.file ? e.file.split(/[\\/]/).pop() : base;
    const asmMsg = e.asmErrorLine ? e.asmErrorLine.replace(/^java\.lang\.IllegalArgumentException\s*:?\s*/, "") : "";
    return {
      fault: shown ? `模组 jar 里有无法解析的 class 文件（${shown}）` : "模组 jar 里有无法解析的 class 文件",
      evidence: A([
        e.asmInvalidClass
          ? A([
            "日志出现 Invalid class file，紧接着 java.lang.IllegalArgumentException",
            asmMsg ? `（${asmMsg}）` : "",
            "，栈在 org.objectweb.asm.ClassReader.<init>",
          ]).join("")
          : e.asmEntry
            ? `读取 ${shown || "某个 jar"} 里的 ${e.asmEntry} 时报 Unable to read a class file correctly`
            : "Unable to read a class file correctly：ASM ClassReader 无法读取这个 class",
        e.zipError ? `底层是 ${e.zipError}` : "",
        "jar 可能损坏、被改过，或不是合法 class",
      ]).join("；"),
      steps: A([
        shown ? `删除并重新下载 ${shown}` : e.asmInvalidClass ? "日志没点名具体 jar：先移出最近新增或替换过的模组 jar，再重新下载怀疑的文件" : "找出日志里正在读取的 jar，删掉重新下载",
        "确认没有用压缩软件改过 jar 内部文件",
        "整合包用户重新校验文件完整性",
      ]),
      notes: A([
        e.asmEntry && /^META-INF\/versions\//.test(e.asmEntry)
          ? "报错条目在 META-INF/versions 下：说明这个 jar 是多版本 class 包，旧版 Forge 的 ASM 读不了它，直接换适配 1.12.2 的版本或删掉"
          : "",
      ]),
    };
  }

  if (e.type === "cleanroom_relauncher_java8") {
    return {
      fault: "Cleanroom Relauncher 无法使用 Java 8 启动（Apache HttpClient 需要 Java 11+）",
      evidence: A([
        e.javaVersion ? `当前 Java 是 ${e.javaVersion}` : "当前用的是 Java 8",
        "，Relauncher 内置的 Apache HttpClient 在 ",
        (e.httpClientFrame || "org.apache.hc.client5.http.impl.io.DefaultHttpClientConnectionOperator.<clinit>"),
        " 里访问 Java 11 才有的 TCP_KEEPIDLE 字段，抛 java.lang.NoSuchFieldError: TCP_KEEPIDLE",
        e.relauncherFrame ? `（下载线程停在 ${e.relauncherFrame}）` : "",
      ]).join(""),
      steps: A([
        "在启动器的版本设置 → Java 里把该实例换成 Java 17 或 21（Cleanroom 支持新 Java，1.12.2 本体也能跑）",
        "更换完成后启动游戏；Relauncher 完成下载后不再读取此字段",
        e.javaVersion && /^1\.8/.test(e.javaVersion) ? "" : "确认启动器实际用的是新路径，别只改列表里的名字",
        "启动器里没有可选的新 Java，就先把启动器更新到内置新 JRE 的版本",
        "如果仍然失败，请用 Cleanroom 官方安装器另开一个实例对照，排除启动器打包的 Relauncher 版本过旧",
      ]),
      notes: [
        "这是下载器自己的依赖要新 Java，不是 1.12.2 或模组不兼容，也跟内存无关",
        "HttpClient 是 Relauncher 内置的，不在 mods 文件夹里，移除模组无法解决此问题",
      ],
    };
  }

  if (e.type === "linkage") {
    if (e.linkKind === "AbstractMethodError" && e.absOwner) {
      const who = e.hostMod || (e.absCallerClass ? e.absCallerClass.split(".").slice(0, 3).join(".") : "");
      const dep = e.absImpliedDep;
      const depName = dep ? dep : "";
      return {
        fault: A([
          `${who || "相关模组"} 调用的 ${depName || "接口"} 方法在当前版本里是抽象的，模组与 ${depName || "被调用方"} 版本不兼容`,
        ]).join(""),
        evidence: A([
          `java.lang.AbstractMethodError: Method ${e.absOwner.replace(/\./g, "/")}.${e.absMethod}(${e.absDesc})V is abstract`,
          `；抛出点 ${e.absCallerClass || who}，崩溃线程继续渲染时被调用`,
          depName ? `；方法名带 ${depName}$ 前缀，说明它是 ${depName} 提供的扩展点` : "",
        ]).join(""),
        steps: A([
          depName
            ? `把 ${who || "这个模组"} 换成支持当前 ${depName} 版本的构建；没有就把它换回 ${depName} 支持的旧版本`
            : `把 ${who || "这个模组"} 更新到与当前环境配套的版本`,
          depName
            ? `两者版本必须成对：${depName} 更新后 ${who || "它"} 也要跟着更新，反之亦然`
            : "同时更新它依赖的前置，保持同一批版本",
          `不想折腾版本就先把 ${who || "这个模组"} 移出 mods，确认游戏能进，再找兼容版本`,
          e.logHasModsToml ? "不要只改 jar 名或 mods.toml 里的版本号，AbstractMethodError 是编译时接口变了" : "不要只改 jar 名或元数据文件里的版本号，AbstractMethodError 是编译时接口变了",
        ]),
        notes: A([
          "AbstractMethodError 表示类在编译时继承的方法在当前运行版本里是抽象方法，属于 API 版本错位",
          "这与缺少前置模组、Java 版本太低都不是同一类问题",
        ]),
      };
    }
    if (e.mixinConfig && e.hostMod) {
      return {
        fault: `模组版本不匹配（${e.mixinConfig} ↔ ${e.hostMod}）`,
        evidence: `${e.mixinConfig} 的 ${e.mixinClass || "Mixin"} 访问 ${e.hostMod} 的 ${e.member || "成员"}，当前 ${e.hostMod} 没有这个字段/方法`,
        steps: A([
          `把 ${e.mixinConfig} 和 ${e.hostMod} 更新到互相兼容的版本`,
          `不清楚对应关系时，先移除 ${e.mixinConfig}（兼容补丁），保留 ${e.hostMod}`,
          e.logHasModsToml ? "不要只改 jar 名或 mods.toml 里的版本号" : "不要只改 jar 名或元数据文件里的版本号",
        ]),
      };
    }
    if (e.hostMod && /^(forge|neoforge|fmlcore|minecraftforge|bootstraplauncher)$/i.test(e.hostMod)) {
      const hv2 = e.hostVer ? ` ${e.hostVer}` : "";
      const memName = (e.member || "").replace(/\(.*/, "").split(".").pop();
      return {
        fault: `${e.hostMod === "fmlcore" ? "Forge 核心" : e.hostMod} 与游戏版本不匹配${memName ? `（找不到 ${memName}）` : ""}`,
        evidence: A([
          `出现 ${e.linkKind || "NoSuchMethodError"}：${e.member || "未知成员"}`,
          `，调用方是加载器自己的 ${e.hostMod}${hv2}`,
          e.hostClass ? `（${e.hostClass}）` : "",
          "，当前游戏版本里没有这个成员",
        ]).join(""),
        steps: A([
          `用启动器重新安装当前游戏版本对应的 Forge，不要手动拷 universal jar`,
          "删掉 versions 里这个实例的 Forge 版本文件再让启动器重下，避免新旧版本混在一起",
          "确认没有把别的游戏版本的 Forge / 模组放进这个实例",
          "不要先移除模组：报错在加载器自己的注册表扫描阶段",
        ]),
        notes: [
          "这是加载器与游戏本体版本错位，模组只是被调用链带着崩",
          e.logHasModsToml ? "只改 mods.toml 或重命名 jar 都无效" : "只改配置文件或重命名 jar 都无效",
        ],
      };
    }
    // 原版类（minecraft）上出现 NoSuchMethod/Field，且实例装了改写原版类的转换器：
    // 通常是转换器改了原版类导致，不是“minecraft 模组版本不对”
    if (e.hostMod && /^(?:minecraft|client|minecraftforge|forge)$/i.test(e.hostMod) && e.classTransformers && e.classTransformers.length) {
      const hv = e.hostVer ? ` ${e.hostVer}` : "";
      const memName = (e.member || "").replace(/\(.*/, "").split(".").pop();
      const tc = e.classTransformers[0];
      const tName = tc.name || "类转换器";
      const tFull = tc.full || tName;
      return {
        fault: A([`${tName} 改写了原版类，导致 `, memName || "原版方法", " 找不到"]).join(""),
        evidence: A([
          `出现 ${e.linkKind || "NoSuchMethodError"}：${e.member || "未知成员"}`,
          `，调用方是原版 ${e.hostMod}${hv}`,
          e.hostClass ? `（${e.hostClass}）` : "",
          `；实例装了 ${tName}（日志里有 ${tFull}），它会重写原版类`,
        ]).join(""),
        steps: A([
          `先把 ${tName} 移出实例再启动一次，确认游戏能进；这类报错通常是 ${tName} 与当前加载器版本不兼容`,
          `不想删 ${tName} 就换一个和当前加载器版本匹配的 ${tName} 构建，或换用日志里其它渲染/优化类模组替代`,
          `移出 ${tName} 后仍报同一个方法找不到，再把版本实例整个重新安装一次（启动器里重新下载加载器）`,
          "不要以为是“minecraft 模组”版本不对：日志里的 minecraft 指的是游戏本体，不是模组",
        ]),
        notes: [
          `原版方法不会凭空消失，是 ${tName} 的转换器改写了原版类`,
          e.logHasModsToml ? "只改 jar 名或 mods.toml 里的版本号没有用" : "只改 jar 名或元数据文件里的版本号没有用",
        ],
      };
    }
    if (e.hostMod) {
      const hv = e.hostVer ? ` ${e.hostVer}` : "";
      return {
        fault: `模组 ${e.hostMod} 与当前环境不匹配`,
        evidence: A([
          `出现 ${e.linkKind || "NoSuchFieldError"}：${e.member || "未知成员"}`,
          `，调用方是 ${e.hostMod}${hv}`,
          e.hostClass ? `（${e.hostClass}）` : "",
          "，当前环境里没有这个字段/方法",
        ]).join(""),
        steps: A([
          `把 ${e.hostMod} 更新到与当前游戏、加载器版本配套的构建`,
          e.hostClass && /<clinit>|lambda\$/.test(e.hostClass) ? `错误发生在 ${e.hostMod} 的静态初始化里，先更新它，不要动世界或存档` : "",
          `没有新版本就移除 ${e.hostMod}，或用它支持的旧版游戏/加载器开一个实例`,
          "同时检查它依赖的前置是否也更新到了同批版本",
        ]),
        notes: [
          "这是模组编译时用的字段在运行环境里被改名或删除，属于版本错位，不是 Java 版本太低",
          e.logHasModsToml ? "只改 jar 文件名或 mods.toml 里的版本号没有用" : "只改 jar 文件名或元数据文件里的版本号没有用",
        ],
      };
    }
    const sig = e.member ? shortSig(e.member) : "";
    const owner = e.member ? (e.member.match(/^([\w.$]+)\.[\w$<>]+(?:\()/) || [])[1] : "";
    return {
      fault: A([
        "模组方法/字段与当前版本不匹配",
        e.linkHostJar && e.linkTargetJar ? `（${e.linkHostJar} 调用 ${e.linkTargetJar}）` : "",
      ]).join(""),
      evidence: e.member
        ? A([
            `出现 ${e.linkKind || "NoSuchMethodError / NoSuchFieldError"}：${sig}`,
            owner ? `，${e.linkTargetJar ? `目标类 ${owner} 来自 ${e.linkTargetJar}` : `目标类 ${owner} 里没有这个成员`}` : "，当前游戏 / 目标类所在模组里没有这个成员",
            e.linkHostJar ? `，调用方是 ${e.linkHostJar}` : "",
          ]).join("")
        : "出现 NoSuchMethodError / NoSuchFieldError",
      steps: A([
        e.linkHostJar && e.linkTargetJar
          ? `核对 ${e.linkHostJar} 和 ${e.linkTargetJar} 的版本：${e.linkHostJar} 编译时用的是 ${e.linkTargetJar} 的旧 API，现在对不上`
          : "根据异常中的方法或字段名，核对调用方和目标类分别属于哪个模组或游戏版本",
        e.linkHostJar && e.linkTargetJar
          ? `把 ${e.linkHostJar} 更新到支持 ${e.linkTargetJar} 当前版本的构建；没有更新就把 ${e.linkTargetJar} 降回它支持的版本`
          : "在调用方的发布说明中核对目标类所在模组的 API 版本要求，选择互相兼容且支持当前 Minecraft 和加载器的文件",
        e.linkHostJar ? `两者仍不配套就移除 ${e.linkHostJar}，保留 ${e.linkTargetJar || "目标类所在模组"} 本体` : "若没有兼容组合，可在备份实例后暂时移除不需要的调用方或兼容补丁",
        "不要混用不同 Minecraft 版本的模组 jar",
      ]),
    };
  }

  if (e.type === "oom") {
    const cur = e.xmxMB ? `${e.xmxMB}M` : "";
    const at = e.oomAtClass ? `，崩溃点 ${e.oomAtClass.split(".").pop()}` : "";
    const bs = e.blockstateWarnCount
      ? `；之前有 ${e.blockstateWarnCount} 条方块模型缺失警告（例如 ${e.blockstateWarnExample || "方块模型"}）`
      : "";
    // 证据必须用日志原文里的那一行 OOM，不能一律写成 “Java heap space”
    const oomLine = e.oomLine || "OutOfMemoryError: Java heap space";
    const thr = e.oomThreads && e.oomThreads.length
      ? `（报错线程：${e.oomThreads.slice(0, 4).join("、")}${e.oomThreads.length > 4 ? " 等" : ""}）`
      : "";
    if (e.mobile) {
      return {
        fault: "内存不足（Java 堆耗尽）",
        evidence: A([
          oomLine,
          cur ? `，当前 Java 堆上限为 ${cur}` : "",
          at,
          bs,
        ]).join(""),
        steps: A([
          cur
            ? `在 FCL 版本设置 → 游戏内存中检查最大内存（当前 ${cur}），在系统仍有可用内存的前提下适当提高`
            : "在 FCL 版本设置 → 游戏内存中检查最大内存，结合设备可用内存适当提高",
          "关闭不需要的后台应用，为系统和原生库保留内存；若设备内存不足，继续增大 Java 堆可能导致进程被系统终止",
          "降低渲染距离 / 模拟距离，或移除不用的模组",
          "手机内存本身不够的话，换更小的整合包",
        ]),
      };
    }
    return {
      fault: "内存不足（Java 堆耗尽）",
      evidence: A([
        oomLine,
        thr,
        cur ? `，当前 Java 堆上限为 ${cur}` : "",
        at,
        bs,
        e.oomDuring ? `（阶段：${e.oomDuring}）` : "",
      ]).join(""),
      steps: A([
        cur
          ? `检查启动器的最大内存设置（当前 ${cur}），在系统仍有可用内存的前提下适当提高`
          : "在启动器中检查最大内存设置，结合系统可用内存适当提高，为系统和原生库保留余量",
        e.oomThreads
          ? "日志里是在资源重载 / 后台线程阶段堆被吃满的：先把整合包的内存往上调（大型整合包常见要 6G 以上），再进游戏试"
          : "",
        "移除大型整合包里不用的模组，降低渲染距离",
      ]),
    };
  }

  if (e.type === "mixin_class_missing") {
    return {
      fault: `模组 ${e.modId || ""} 的 Mixin 类不存在（${e.mixinName || "Mixin"}）`.replace("  ", " "),
      evidence: A([
        e.mixinSourcesJar
          ? `mods 文件夹里加载的 ${e.modId} 是源码包 ${e.mixinSourcesJar}，源码包里没有编译好的类，`
          : "",
        e.modId ? `${e.modId} 的 ` : "",
        e.mixinConfig ? `${e.mixinConfig}` : "Mixin 配置",
        e.mixinClass ? ` 声明了 ${e.mixinClass}` : " 声明的 Mixin 类",
        e.mixinSourcesJar
          ? "，所以 Mixin 在 PREPARE 阶段报 InvalidMixinException: The specified mixin was not found"
          : "，但 jar 里找不到这个类，Mixin 在 PREPARE 阶段抛 InvalidMixinException: The specified mixin was not found",
      ]).join(""),
      steps: A([
        e.mixinSourcesJar
          ? `删掉 mods 里的 ${e.mixinSourcesJar}，到发布页重新下载不带 -sources 的正式构建 jar（文件名通常类似 ${e.modId}-版本号.jar）`
          : `重新下载 ${e.modId || "这个模组"} 的完整 jar，替换现在这份（多半是下载不全或被解压工具改过）`,
        e.modId ? `更新 ${e.modId} 到与当前游戏版本配套的构建` : "更新这个模组到与当前游戏版本配套的构建",
        e.mixinSourcesJar
          ? "源码包只给开发者看代码用，游戏不能加载；放进 mods 就会报类找不到"
          : "不要只删这个 Mixin 配置：配置和主类在同一份 jar 里，缺类说明整包有问题",
      ]),
      notes: [
        "这不是缺前置，也不是两个模组抢注入点；是 jar 内缺少自己声明的 Mixin 类",
      ],
    };
  }

  if (e.type === "mixin_early_load") {
    const mod = e.modId || "";
    const target = e.targetClass || "";
    const targetShort = e.targetShort || (target ? target.split(".").pop() : "");
    const others = e.earlyOthers && e.earlyOthers.length ? e.earlyOthers : [];
    return {
      fault: A([
        "模组加载顺序冲突：",
        mod ? `${mod} 的注入改动来不及生效` : "相关模组的注入改动来不及生效",
        targetShort ? `（它要改的是 ${targetShort}）` : "",
      ]).join(""),
      evidence: A([
        `Critical problem: ${e.mixinConfig || ""}${e.mixinName ? `:${e.mixinName}` : ""}`,
        mod ? ` from mod ${mod}` : "",
        target ? ` target ${target} was loaded too early` : " was loaded too early",
        e.mixinJar ? `；报错模组 jar：${e.mixinJar}` : "",
        others.length ? `；同批还有 ${others.join("、")} 也是这个原因` : "",
      ]).join(""),
      steps: A([
        mod
          ? `把 ${mod} 更新到支持当前 Minecraft 版本的最新版；这是模组自己要修的问题，新版本多半已改好加载顺序`
          : "把报错的那几个模组更新到支持当前 Minecraft 版本的最新版",
        others.length
          ? `日志里 ${[mod, ...others].filter(Boolean).join("、")} 都报了这个错，优先升级这几个；实在不行先只留其中一个启动`
          : mod
            ? `如果 ${mod} 已经是最新版，就临时把它移出 mods 文件夹启动，确认问题消失后再找替代品`
            : "如果这些模组已经是最新版，就逐个移出 mods 文件夹试，找出是哪一个",
        "顺便把启动器里别的“兼容补丁 / 注入类”模组也更新到同一批版本，版本混用最容易出现这种加载顺序冲突",
        "不要按缺前置处理：日志里没有 which is missing，问题在模组之间谁先加载",
      ]),
      notes: [
        "这不是缺前置模组，也不是存档坏了；是模组之间加载顺序不兼容，靠更新模组解决",
      ],
    };
  }

  if (e.type === "mixin_plugin_abstract") {
    const who = e.absPluginMod || "这个模组";
    const iface = (e.absPluginIface || "IMixinConfigPlugin").replace(/\.$/, "").split(".").pop();
    // 日志原文是 "abstract void onLoad(java.lang.String)"，fault 里只要方法签名
    const rawM = e.absPluginMethod || "void onLoad(java.lang.String)";
    const mname = rawM.replace(/^abstract\s+/, "");
    const mShort = mname.replace(/\(.*$/, "");
    // 日志里常同时有“coremod 缺类”这类前置问题，能取到就一并说清
    const callerName = e.missingCallerClass
      ? e.missingCallerClass.replace(/<init>$/, "").split(".").filter(Boolean).slice(-1)[0] || ""
      : "";
    const callerMod = e.missingCallerMod && e.missingCallerMod !== who ? e.missingCallerMod : who;
    const alsoMiss = e.missingClass
      ? `${callerMod} 的 ${callerName ? `${callerName} ` : "coremod "}还缺 ${e.missingClass.split(".").pop()}（${e.missingClass}）`
      : "";
    return {
      fault: `${who} 的 Mixin 插件和当前加载环境不兼容（${e.absPluginClass ? e.absPluginClass.split(".").pop() : "MixinConfigPlugin"} 没有实现 ${iface} 的 ${mShort}）`,
      evidence: A([
        `日志原文：AbstractMethodError: Receiver class ${e.absPluginClass || who}`,
        ` does not define or inherit an implementation of the resolved method '${rawM}' of interface ${e.absPluginIface || "org.spongepowered.asm.mixin.extensibility.IMixinConfigPlugin"}`,
        "；插件是按旧版 Mixin API 编译的，当前环境里这个方法还是抽象方法",
        alsoMiss ? `；同一份日志里还有：${alsoMiss}` : "",
      ]).join(""),
      steps: A([
        `先把 ${who} 从 mods 移出去再启动，确认游戏能进主菜单`,
        alsoMiss ? `它依赖的模块 ${e.missingClass.split(".").slice(0, 4).join(".")}（日志里那个缺的类）也要一起装：缺了它 coremod 注册就会失败` : "",
        `换一个与当前加载器 / Mixin 版本匹配的 ${who} 构建；版本对不上时宁可先不装`,
        e.logHasModsToml ? "不要只改 jar 名或 mods.toml 里的版本号，加载阶段的问题不在配置里" : "不要只改 jar 名或元数据文件里的版本号，加载阶段的问题不在配置里",
      ]),
      notes: [
        "这是模组自身针对旧版 Mixin API 编译导致的加载期不兼容，不是缺前置模组，也不是内存或 Java 版本问题",
      ],
    };
  }

  if (e.type === "mixin") {
    if (e.mixinInitError) {
      return {
        fault: `Mixin 配置初始化失败${e.mixinConfig ? `（${e.mixinConfig}）` : ""}${e.compatLevel ? `：兼容级别 JAVA_${e.compatLevel} 无法启用` : ""}`,
        evidence: A([
          `MixinInitialisationError: Error initialising mixin config ${e.mixinConfig || "Mixin 配置"}`,
          e.compatLevel ? `；IllegalArgumentException: The requested compatibility level JAVA_${e.compatLevel} could not be set` : "",
          e.javaVersion || e.asmVersion ? `（当前 Java ${e.javaVersion || "版本未知"}、ASM ${e.asmVersion || "版本未知"}）` : "",
          "；Mixin 配置在当前 Java / Mixin 环境下初始化失败",
        ]).join(""),
        steps: A([
          e.compatLevel ? `把实例使用的 Java 换成至少 Java ${Number(e.compatLevel) >= 17 ? `${e.compatLevel} 或更高` : e.compatLevel} 的版本（当前 ${e.javaVersion || "日志里的 Java 版本"} 不支持该兼容级别）` : "把实例使用的 Java 换成能支持该 Mixin 配置的较新版本",
          "同时把加载器和 Mixin 更新到支持当前 Java 的版本，再重新启动游戏",
          e.mixinConfig ? `不想换 Java 就先把提供 ${e.mixinConfig} 的模组移除或换成支持当前 Java 的旧版` : "不想换 Java 就先把提供这个 Mixin 配置的模组移除或换成支持当前 Java 的旧版",
          "改内存、换渲染器或只删其它模组都不能解决兼容级别设置失败",
        ]),
        notes: ["这是 Mixin 配置要求的 Java / ASM 兼容级别高于当前运行环境，不是缺少前置模组"],
      };
    }
    if (e.illegalClassLoadError) {
      return {
        fault: `Mixin 类被直接加载（IllegalClassLoadError）${e.modId ? `：${e.modId}` : ""}`,
        evidence: A([
          `IllegalClassLoadError: Illegal classload request for ${e.illegalClassLoad || e.mixinName || "Mixin 类"}`,
          e.mixinConfig ? `. Mixin is defined in ${e.mixinConfig} and cannot be referenced directly` : "（Mixin 类不能被其它代码直接引用）",
          e.illegalClassFrame ? `；直接加载发生在 ${e.illegalClassFrame}` : "",
        ]).join(""),
        steps: A([
          e.modId ? `更新或移除 ${e.modId}；它的 Mixin 类被别的代码当成普通类直接加载了` : "更新日志里对应的模组，它的 Mixin 类被当成普通类直接引用了",
          e.illegalClassFrame ? `重点检查 ${e.illegalClassFrame} 所在的调用方，改成不要直接引用 Mixin 类` : "检查是否有兼容补丁 / 附属模组直接引用了另一个模组的 Mixin 类",
          "同时确认所有模组都对应同一个 Minecraft 版本，再重新启动",
        ]),
        notes: ["这是 Mixin 类被直接引用导致的 IllegalClassLoadError，不是缺前置或 Java 版本问题"],
      };
    }
    if (e.missingMetaClass) {
      if (e.metaVanilla || e.metaLoader) {
        const kind = e.metaLoader ? "加载器" : "原版";
        if (e.metaClassCause) {
          const cause = e.metaClassCause;
          const obf = /obfuscat|holder field/i.test(cause);
          return {
            fault: `${kind}类 ${e.missingMetaClass} 在 Mixin 阶段加载失败（${obf ? "混淆/转换器冲突" : "类加载异常"}）`,
            evidence: A([
              `${e.modId ? `${e.modId} 的 ` : ""}${e.mixinName || "Mixin"} 引用了${kind}类 ${e.missingMetaClass}`,
              e.targetClass ? `（转换目标 ${e.targetClass}）` : "",
              `，但加载该${kind}类时先抛出 ${cause}`,
              `，Mixin 随后报 ClassMetadataNotFoundException: ${e.missingMetaClass}`,
            ]).join(""),
            steps: A([
              "看日志里紧挨着 Error loading class 的那条异常：这次是别的 ASM 转换器 / Mixin 兼容补丁把类改坏了，不是类真的缺失",
              "移除最近加入或更新的 Coremod / ASM 转换器 / Mixin 兼容补丁，只保留与当前游戏版本匹配的一份",
              "确认没有混用不同游戏版本或混淆映射（如 1.12.2 的开发环境映射与正式版混装），核对无误再让启动器校验/重下客户端本体",
            ]),
            notes: [`不要按“没装 Minecraft”处理：${kind}类在游戏文件里，是加载阶段被别的转换器处理失败`],
          };
        }
        return {
          fault: `${kind}类 ${e.missingMetaClass} 在 Mixin 阶段不存在`,
          evidence: A([
            `${e.modId ? `${e.modId} 的 ` : ""}${e.mixinName || "Mixin"} 引用了${kind}类 ${e.missingMetaClass}`,
            e.targetClass ? `（转换目标 ${e.targetClass}）` : "",
            `，混入器找不到该类的元数据（ClassMetadataNotFoundException）`,
          ]).join(""),
          steps: [
            "在启动器里校验/重新下载当前游戏版本，确认版本 jar 与 libraries 完整",
            "移除最近更新的 Mixin/ASM 补丁，确认没有把别的游戏版本的类混进实例",
            "确认加载器版本与游戏版本匹配，不要混用不同加载器的版本文件",
          ],
          notes: [`不是缺前置模组：缺的是${kind}自身的类，先校验游戏本体而不是移除模组`],
        };
      }
      const owner = e.metaMissingMod;
      const who = e.modId
        ? `${e.modId} 的 ${e.mixinName || "Mixin"}`
        : e.mixinName
          ? `${e.mixinName}${e.triggerMod ? `（加载 ${e.triggerMod} 相关类时应用）` : ""}`
          : e.triggerMod
            ? `加载 ${e.triggerMod} 相关类时应用的 Mixin`
            : "日志里的 Mixin";
      const similar = e.metaSimilar && e.metaSimilar.length ? e.metaSimilar.join(" / ") : "";
      return {
        fault: `Mixin 引用的接口类不存在${owner ? `（${owner}）` : ""}`,
        evidence: A([
          `${who} 写死了 ${e.missingMetaClass}`,
          owner ? `（属于 ${owner}）` : "",
          `，预处理器按这个名字找不到类（ClassMetadataNotFoundException）`,
          e.mixinConfig ? `；失败配置 ${e.mixinConfig}` : "",
          e.mixinJar ? `，报错 Mixin 所在 jar：${e.mixinJar}` : "",
          e.targetClass ? `，转换目标 ${e.targetClass}` : "",
          owner
            ? e.metaInstalled
              ? `；日志里已装 ${owner}${e.metaJar ? `（${e.metaJar}）` : ""}，但其中没有这个类，通常是两边版本不配套`
              : similar
                ? `；日志里只看到名字相近的 ${similar}，没有 ${owner} 本体`
                : `；日志里没有发现 ${owner} 本体，可能是没装或版本不对`
            : "",
        ]).join(""),
        steps: A([
          owner
            ? e.metaInstalled
              ? `核对 ${e.modId || who} 与已装 ${owner} 的版本是否配套；类名在 ${owner} 里不存在就升级 ${owner} 或换回配套的 ${e.modId || "Mixin 模组"} 版本`
              : `先确认 ${owner} 装没装：没装就补装与当前游戏版本对应的 ${owner}${similar ? `（不是 ${similar}）` : ""}，装了就看版本是否匹配`
            : `按日志里的包名 ${e.missingMetaClass.split(".").slice(0, -1).join(".")} 找对应前置模组，先补装或更新它`,
          e.metaInstalled
            ? `不知道配哪版就先把 ${owner} 更新到最新，仍报错再检查 ${e.modId || who} 是否有适配当前 ${owner} 的构建`
            : e.modId
              ? `确定还要保留 ${e.modId} 就补装能提供 ${e.missingMetaClass.split(".").pop()} 的 ${owner} 版本；不需要就去掉引用它的模组`
              : `确定还要保留引用它的模组就补装能提供 ${e.missingMetaClass.split(".").pop()} 的 ${owner} 版本；不需要就去掉引用它的模组`,
          e.modId
            ? `日志里报错的是 ${e.modId}${e.mixinName ? `（${e.mixinName}）` : ""}，先处理这一份 Mixin 再启动`
            : "定位最近安装或更新的兼容补丁 / Mixin 模组，把它更新到与当前模组列表配套的版本",
        ]),
        notes: ["这不是 Java 版本问题，改内存或换渲染器无效"],
      };
    }
    if (e.interfaceMixin) {
      return {
        fault: `Mixin 接口里有非 public 方法${e.modId ? `（${e.modId}）` : ""}`,
        evidence: `${e.modId || "相关模组"} 的 ${e.mixinName || "Mixin"} 是 Interface mixin，里面含有非 public 方法（Interface mixin contains a non-public method），预校验阶段直接失败`,
        steps: A([
          `把 ${e.modId || "这个模组"} 更新到修复了该 Mixin 的版本`,
          `没有更新就移除 ${e.modId || "这个模组"}`,
        ]),
        notes: ["这不是 Java 版本问题，改 JVM 参数无效"],
      };
    }
    if (e.initClass && !e.modId) {
      return {
        fault: `Mixin 注入失败（初始化 ${e.initClass.split(".").pop()} 时）`,
        evidence: `${e.initClass} 的静态初始化触发 Mixin 转换并抛出 MixinTransformerError${e.mixinDetail ? `（${e.mixinDetail}）` : ""}${e.initFrame ? `；栈顶是 ${e.initFrame} 的静态初始化，日志没有给出具体冲突的 Mixin` : "；日志没有给出具体冲突的 Mixin"}`,
        steps: [
          `先移除最近安装或更新的渲染 / 优化类模组：它们往 ${e.initFrame || e.initClass} 这类启动早期类里注入 Mixin`,
          "把最近更新过的渲染 / 优化类模组更新到与当前游戏版本一致的构建",
          "还定位不到就把模组对半移除，用二分法缩小到具体 jar",
          "确认没有把需要前置的优化扩展模组装进缺前置的实例",
        ],
        notes: ["日志里的 @Mixin target ... was not found 只是警告，不一定是这次的注入点"],
      };
    }
    if (e.mixinName && !e.modId) {
      return {
        fault: "Mixin 注入失败",
        evidence: `注入点来自 ${e.mixinName}；入口异常只是外层包装，具体冲突模组要看完整 Mixin 堆栈`,
        steps: [
          "先更新日志里点名的 Mixin 模组，或更新它注入的目标类所在模组",
          "更新后如果仍然失败，请二选一移除冲突的兼容补丁",
          "不要只按 Fabric entrypoint 的模组名移除模组，那通常只是外层异常",
          "确认所有模组都对应同一个 Minecraft 版本",
        ],
      };
    }
    const steps = [];
    if (e.castMixinExtras) {
      steps.push(`MixinExtras${e.mixinExtrasVer ? ` ${e.mixinExtrasVer}` : ""} 在预转换 ${e.targetClass || "目标类"} 时类型不匹配，和加载器/调用模组版本有关`);
      steps.push(e.mixinJar ? `先更新或移除调用方 ${e.mixinJar}` : `先更新或移除调用方 ${e.modId || "这个模组"}`);
      steps.push(e.mixinExtrasJar ? `MixinExtras 由加载器内置（${e.mixinExtrasJar}）：升级/重新安装加载器到配套版本，不要单独添加 JAR 文件` : "升级或重新安装加载器，让内置 MixinExtras 与当前版本配套");
      steps.push("不要只移除 fabric-api；外层 MixinTransformerError 只是包装");
    } else if (e.conflictMixin) {
      const simple = e.conflictMixin.split(".").pop();
      const pkg = e.conflictMixin.includes(".")
        ? e.conflictMixin.split(".").slice(0, -1).join(".")
        : "";
      steps.push(`把 ${e.modId || "这个模组"} 更新到支持当前 Minecraft 的构建`);
      steps.push(
        `再找提供 ${simple} 的模组（看包名 ${pkg || "和同段堆栈的 jar"}，两者改的是 ${e.targetClass || "同一个类"}），把它也更新到同一 MC 版本`
      );
      steps.push(`两边都最新仍冲突，就移除兼容补丁 ${e.modId || "这个模组"}，保留它依赖的核心模组本体`);
    } else if (e.initClass && !e.modId) {
      steps.push(`先移除最近安装或更新的渲染 / 优化类模组：它们往 ${e.initFrame || e.initClass} 这类启动早期类里注入 Mixin`);
      steps.push("把最近更新过的渲染 / 优化类模组更新到与当前游戏版本一致的构建");
      steps.push("还定位不到就把模组对半移除，用二分法缩小到具体 jar");
      steps.push(`确认没有把需要前置的优化扩展模组装进 ${e.initFrame && /Tesselator/.test(e.initFrame) ? "缺前置" : "不匹配"}的实例`);
    } else if (e.missingMethod) {
      const sig = shortSig(e.missingMethod);
      steps.push(
        A([
          `${e.modId || "这个模组"} 的 ${e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 里找不到 ${sig}（方法签名对不上）`,
          e.mixinTargetJar ? `；被注入的是 ${e.mixinTargetJar}，它的这个 API 变了` : "",
          "，属于兼容补丁和目标类所在模组版本错位",
        ]).join("")
      );
      steps.push(
        e.mixinTargetJar
          ? `把 ${e.modId || "这个模组"} 更新到支持 ${e.mixinTargetJar} 当前版本的构建；实在没有更新，就先把 ${e.mixinTargetJar} 降回 ${e.modId || "这个模组"} 支持的版本`
          : `更新 ${e.modId || "这个模组"} 到与当前目标类所在模组版本匹配的版本`
      );
      steps.push(`两者仍不配套就移除 ${e.modId || "这个模组"}（兼容补丁），保留目标类所在模组本体`);
    } else if (e.injectConflictKind && e.redirectMod) {
      const cm2 = e.injectConflictMod || e.modId || "这个模组";
      const rm2 = e.redirectMod;
      steps.push(`${cm2} 和 ${rm2} 都想改游戏里同一段代码，${rm2} 先占了位置，${cm2} 的改动被丢掉，游戏启动时${e.failedMod ? ` ${e.failedMod} ` : ""}就崩了；这两个模组一般不能同时用`);
      steps.push(`先试试删掉 ${cm2} 再启动（日志里是它被跳过的一方）；如果必须留着 ${cm2}，那就改成删掉 ${rm2}`);
      steps.push(`两个都想留的话，去发布页看看有没有互相适配的新版本，更新后还冲突就只能留一个`);
    } else if (e.injectionFailed) {
      if (e.classTransformers && e.classTransformers.length) {
        const tName = e.classTransformers[0].name || "类转换器";
        steps.push(`实例装了 ${tName}：先移除 ${tName} 再试，它会改写原版类，和很多模组的 Mixin 冲突`);
      }
      steps.push(`${e.modId || "这个模组"} 的 ${e.mixinName || "Mixin"}${e.mixinCallback ? ` 回调 ${e.mixinCallback}` : ""}${e.targetClass ? ` 在 ${e.targetClass} 上` : ""}注入失败，游戏在初始化阶段就崩`);
      steps.push(`先把 ${e.modId || "这个模组"} 更新到适配当前游戏版本的构建`);
      if (e.failedMod) steps.push(`没有更新就移除 ${e.modId || "这个模组"}，不要删 ${e.failedMod} 本体`);
      else if (e.scannedZero) steps.push(`日志是 Scanned 0 target(s)、No refMap loaded，说明目标类没找到：确认被注入的模组已安装且版本匹配，再不行就移除 ${e.modId || "这个模组"}`);
      else steps.push(`没有更新就移除 ${e.modId || "这个模组"}，先保证能启动`);
    } else if (e.injectKindByMethod && e.injectorMethod) {
      const cm3 = e.injectKindByMethod;
      steps.push(
        e.scannedZero
          ? `${cm3} 的 ${e.injectorMethod} 注入检查 0/1 失败，日志显示 Scanned 0 target(s)、No refMap loaded，说明目标类里根本没找到这个位置`
          : `${cm3} 的 ${e.injectorMethod} 注入检查 0/1 失败，目标类找到了但常量位置对不上`
      );
      steps.push(`先把 ${cm3} 更新到当前 Minecraft 版本的最新构建，别用其它版本的 jar`);
      steps.push(`还在同一处报错，就把同样修改这个界面的模组一起更新；仍旧冲突就二选一移除 ${cm3}`);
      steps.push("先保留被注入的目标类所在模组，核对修改同一界面的模组及兼容补丁的版本");
    } else if (e.accessorField) {
      const tgt = (e.accessorTarget || "").split(".").pop();
      const ak = /METHOD|INVOKER/i.test(e.accessorKind || "") ? "方法" : "字段";
      steps.push(`${e.modId || "这个模组"} 的 ${e.mixinName || "Mixin"} 要找${ak} ${e.accessorField}${tgt ? `（${tgt}）` : ""}，目标类里没有，属于访问器与目标版本不匹配`);
      steps.push(`核对 ${e.modId || "这个模组"} 的发布说明，选择支持当前 Minecraft、加载器及目标类所在模组 API 的版本`);
      steps.push(`没有对应更新就移除 ${e.modId || "这个模组"}`);
    } else if (e.mixinMissingRefClass && e.modId) {
      const pkg = modIdFromClass(e.mixinMissingRefClass);
      steps.push(`${e.modId} 的 ${e.mixinName || "Mixin"} 还是按旧版 ${pkg || "目标类所在模组"} 写的，它要用的 ${e.mixinMissingRefClass.split(".").pop()} 这个类已经没有了`);
      steps.push(`把 ${e.modId} 更新到与当前 ${pkg || "目标类所在模组"} 版本配套的构建（${e.modId} 的作者一般会跟版本同步发布）`);
      steps.push(`不想等更新就先二选一：把 ${pkg || "目标类所在模组"} 退回到 ${e.modId} 支持的老版本，或暂时移除 ${e.modId}`);
      steps.push(`改动前先备份存档和 mods 文件夹，避免退回版本时弄丢东西`);
    } else if (e.mixinException) {
      const kind = e.invalidDescriptor || /Invalid descriptor/i.test(`${e.mixinException || ""} ${e.mixinDetail || ""}`)
        ? "要注入的方法签名对不上"
        : /could not find any targets|No candidates were found|0\/1 succeeded/i.test(e.mixinException || "")
          ? "在目标类里找不到注入点"
          : "注入失败";
      steps.push(
        `${e.modId || "这个模组"} 的 ${e.mixinName || "Mixin"}${e.targetClass && !/^(?:json|APPLY)$/i.test(e.targetClass) ? ` 要往 ${e.targetClass} ` : " "}里注入代码，但${kind}（${e.mixinException}）`
      );
      const mixinMod = e.modId || "这个模组";
      const mixinTarget = e.targetClass && !/^(?:json|APPLY)$/i.test(e.targetClass) ? e.targetClass : "";
      steps.push(`把 ${mixinMod} 更新到与当前 Minecraft 版本配套的构建${mixinTarget ? `（日志里它注入的是 ${mixinTarget}）` : ""}`);
      steps.push(`没有兼容更新就暂时移除 ${mixinMod}${mixinTarget ? `，或换回支持 ${mixinTarget} 当前版本的旧构建` : ""}`);
    } else if (e.redirectMod && (!e.modId || e.redirectMod === e.modId || e.redirectSource === e.modId)) {
      steps.push(`日志里 ${e.modId || "这个模组"} 和 ${e.redirectMod} 都在重定向同一个方法，后加载的注入失败`);
      steps.push(`把 ${e.modId || "这个模组"} 或 ${e.redirectMod} 更新到互相兼容的版本`);
      steps.push(`二选一：不需要 ${e.modId || "这个模组"} 就移除它，或移除 ${e.redirectMod}`);
    } else if (e.redirectMod) {
      steps.push(`把 ${e.modId || "这个模组"} 更新到当前游戏版本；日志里另有它和 ${e.redirectMod} 的重定向冲突，但不一定是本次崩因`);
      steps.push(`更新后仍失败，再把 ${e.modId || "这个模组"} 和 ${e.redirectMod} 二选一移除`);
      steps.push(`确认所有模组都是同一 Minecraft 版本`);
    } else if (e.scannedZero) {
      steps.push(`把 ${e.modId || "这个模组"} 换成支持当前 Minecraft 版本的构建`);
      steps.push(`没有对应版本就移除 ${e.modId || "这个模组"}，不要靠删其它模组硬凑`);
    } else if (e.classTransformers && e.classTransformers.length) {
      const tName = e.classTransformers[0].name || "类转换器";
      steps.push(`实例装了 ${tName}：先移除 ${tName} 再试，它会改写原版类，和很多模组的 Mixin 冲突`);
      steps.push(`不想删 ${tName} 就移除 ${e.modId || "这个模组"}，或换成兼容版本`);
      steps.push("确认所有模组都是同一 Minecraft 版本");
    } else {
      steps.push(e.modId ? `先更新 ${e.modId} 到支持当前 Minecraft 的构建` : "看堆栈里的 TRANSFORMER/<模组>@ 或 Mixin 配置文件名，先更新那个模组");
      steps.push("再查 merged by / already redirected：两个模组改同一个类时，先移除兼容补丁");
      steps.push("确认所有模组都是同一 Minecraft 版本，别混装跨版本 jar");
    }
    if (Array.isArray(e.mixinFailures) && e.mixinFailures.length > 1) {
      const list = e.mixinFailures;
      const names = Array.from(new Set(list.map((x) => x.mod)));
      return {
        fault: names.length === 1
          ? `${names[0]} 有 ${list.length} 处 Mixin 注入失败`
          : `多个模组的 Mixin 注入失败（${names.join("、")}）`,
        evidence: A(list.map((x) => A([
          `${x.mod} 的 ${x.mixin}`,
          x.target ? `（目标 ${x.target}）` : "",
          x.exc ? `：${x.exc}` : "",
          x.detail ? `，${x.detail}` : "",
        ]).join(""))).join("；"),
        steps: A([
          `日志里有 ${list.length} 处独立的 Mixin 失败，先把 ${names.join("、")} 更新到与当前 Minecraft 版本匹配的构建`,
          names.length === 1
            ? `${names[0]} 是兼容补丁/扩展模组，改的是目标类所在模组的内部方法；目标类所在模组版本一升级，补丁就得跟着升`
            : "这些是兼容补丁/扩展模组，改的是目标类所在模组的内部方法；目标类所在模组版本一升级，补丁就得跟着升",
          `没有对应更新就移除 ${names.join("、")}，保留被注入的目标类所在模组本体`,
          "全部移除后仍报错，再检查是不是加载器或 Mixin 版本不配套",
        ]),
        notes: [
          `这些失败各自针对不同的目标类，不是同一个问题的连带报错，要逐条处理`,
          "不要删被注入的目标类所在模组本体：报错的是往它们里面注入代码的模组",
        ],
      };
    }
    return {
      fault: e.missingMethod && e.shadowKind
        ? `Mixin 的 @Shadow ${e.shadowKind} ${e.missingMethod} 与目标类不匹配${e.modId ? `（${e.modId}）` : ""}`
        : e.castMixinExtras
          ? `MixinExtras 类型不匹配（转换 ${e.targetClass || "目标类"} 失败）`
        : e.initClass && !e.modId
          ? `Mixin 注入失败（初始化 ${e.initClass.split(".").pop()} 时）`
        : e.injectConflictKind && e.redirectMod
          ? `Mixin 注入冲突（${e.injectConflictMod || e.modId || "相关模组"} 与 ${e.redirectMod} 改同一处）`
        : e.injectKindByMethod && e.injectorMethod
          ? `Mixin 常量修改没有命中（${e.injectKindByMethod} 的 ${e.injectorMethod}）`
        : e.accessorField
          ? `Mixin 的 ${/METHOD|INVOKER/i.test(e.accessorKind || "") ? "@Invoker 找不到方法" : "@Accessor 找不到字段"} ${e.accessorField}${e.accessorTarget ? `（${e.accessorTarget.split(".").pop()}）` : ""}${e.modId ? `（${e.modId}）` : ""}`
        : e.injectionFailed
          ? (e.failedMod ? `模组 ${e.failedMod} 初始化失败（${e.modId || "相关模组"} 的 Mixin 注入不进去）` : `Mixin 注入失败（${e.modId || "相关模组"} 的 ${e.mixinName || "Mixin"}）`)
        : e.missingMethod && e.mixinException
          ? `兼容补丁 ${e.modId || "相关模组"} 注入失败（在${e.mixinTargetJar ? ` ${e.mixinTargetJar}` : e.targetClass ? ` ${e.targetClass.split(".").pop()}` : "目标类所在模组"} 里找不到方法 ${shortSig(e.missingMethod)}）`
        : e.mixinMissingRefClass && e.modId
          ? `兼容补丁 ${e.modId} 与 ${modIdFromClass(e.mixinMissingRefClass)} 版本不匹配`
        : e.modId ? `Mixin 注入失败（${e.modId}）` : "Mixin 注入失败",
      evidence: e.missingMethod && e.shadowKind
        ? `${e.modId || "相关模组"} 的 ${e.mixinName || "Mixin"} 的 @Shadow ${e.shadowKind} ${e.missingMethod} 在 ${e.targetClass || "目标类"} 里不存在`
        : e.castMixinExtras
          ? `${e.mixinJar || e.modId || "相关模组"} 预转换 ${e.targetClass || "目标类"} 时，MixinExtras${e.mixinExtrasVer ? ` ${e.mixinExtrasVer}` : ""} 的 FactoryRedirectWrapperMixinTransformer 抛出 ${e.fromClass} cannot be cast to ${e.toClass}`
        : e.initClass && !e.modId
          ? `${e.initClass} 的静态初始化触发 Mixin 转换并抛出 MixinTransformerError${e.mixinDetail ? `（${e.mixinDetail}）` : ""}${e.initFrame ? `；栈顶是 ${e.initFrame} 的静态初始化，日志没有给出具体冲突的 Mixin` : "；日志没有给出具体冲突的 Mixin"}`
        : e.injectConflictKind && e.redirectMod
          ? A([
              `${e.injectConflictMod || e.modId || "相关模组"} 的 ${e.injectConflictMixin || e.mixinName || "Mixin"}${e.injectorMethod ? `（${e.injectorMethod}）` : ""} 与 ${e.redirectMod} 的 ${e.redirectMixin || "Mixin"} 同时修改同一处常量`,
              `，日志显示 @${e.injectConflictKind} conflict. Skipping ${e.injectConflictMod ? `${e.injectConflictMod}.mixins.json:${e.injectConflictMixin}` : ""}${e.injectConflictPriority ? ` with priority ${e.injectConflictPriority}` : ""}, already redirected by ${e.redirectMod}${e.redirectPriority ? `（priority ${e.redirectPriority}）` : ""}`,
              `，随后 ${e.injectorMethod || "该注入"} 的 injection check 0/1 失败`,
              e.failedMod ? `，最终 Failed to create mod instance. ModID: ${e.failedMod}` : "",
            ]).join("")
        : e.injectKindByMethod && e.injectorMethod
          ? `Critical injection failure: Constant modifier method ${e.injectorMethod}${e.injectorSig || "(I)I"} in ${e.injectKindByMethod}.mixins.json:${e.injectMixinByMethod || "Mixin"} failed injection check, (0/1) succeeded. Scanned ${e.scannedCount != null ? e.scannedCount : 1} target(s)${e.scannedZero ? ". No refMap loaded." : ""}`
        : e.accessorField
          ? (() => {
              const ak = /METHOD|INVOKER/i.test(e.accessorKind || "") ? "方法" : "字段";
              const ann = ak === "方法" ? "@Invoker" : "@Accessor";
              return A([
                `${e.modId || "相关模组"} 的 ${e.mixinName || e.mixinConfig || "Mixin"}${e.accessorMethod ? ` 用 ${ann} 方法 ${e.accessorMethod}` : ` 的 ${ann}`} 想${ak === "方法" ? "找方法" : "取字段"} ${e.accessorField}`,
                e.accessorTarget ? `，但 ${e.accessorTarget} 里没有这个${ak}（No candidates were found matching）` : `，但目标类里没有这个${ak}（No candidates were found matching）`,
                "，属于访问器与目标类版本不匹配",
              ]).join("");
            })()
        : e.injectionFailed
          ? A([
              `${e.modId || "相关模组"} 的 ${e.mixinName || "Mixin"}`,
              e.mixinCallback ? ` 回调 ${e.mixinCallback}` : "",
              " 注入失败（failed injection check, 0/1 succeeded）",
              e.targetClass ? `，目标是 ${e.targetClass}` : (e.scannedZero ? "，日志显示 Scanned 0 target(s)、No refMap loaded" : ""),
              e.failedMod ? `，最终 Failed to create mod instance. ModID: ${e.failedMod}` : "",
              e.classTransformers && e.classTransformers.length ? `；实例同时装了 ${e.classTransformers[0].name}，它会改写原版类，和很多模组的 Mixin 冲突` : "",
            ]).join("")
        : e.mixinMissingRefClass
          ? A([
              `${e.modId || "相关模组"} 的 ${e.mixinConfig || e.mixinName || "Mixin"}（${e.mixinName || "Mixin"}${e.mixinCallback ? `，注入点 ${e.mixinCallback}` : ""}）` ,
              " 预检查时找不到它引用的类 ",
              e.mixinMissingRefClass,
              `（ClassNotFoundException，日志原文：MixinPreProcessorException: Attach error for ${e.mixinConfig || ""}${e.mixinName ? `:${e.mixinName}` : ""}${e.modId ? ` from mod ${e.modId}` : ""}）`,
              `，说明 ${e.modId || "该补丁"} 是按旧版本 ${modIdFromClass(e.mixinMissingRefClass)} 写的，这个类在已安装的新版本里已经不存在`,
            ]).join("")
        : e.mixinException
          ? (e.missingMethod && e.targetClass
              ? `${e.modId || "相关模组"} 的 ${e.mixinName || e.mixinConfig || "Mixin"} 在 ${e.targetClass} 里找不到匹配 '${e.missingMethod}' 的目标（could not find any targets matching）`
              : e.conflictMixin
                ? A([
                    `${e.modId || "相关模组"} 的 ${e.mixinConfig || e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 注入失败：${e.mixinException}`,
                    e.mergedByRaw ? `，日志原文：${e.mergedByRaw}` : `，日志显示目标被 ${e.conflictMixin} 改过（merged by）`,
                  ]).join("")
                : `${e.modId || "相关模组"} 的 ${e.mixinConfig || e.mixinName || "Mixin"}${e.targetClass ? ` 在 ${e.targetClass}` : ""} 注入失败：${e.mixinException}${e.mixinDetail ? `（${e.mixinDetail}）` : ""}`)
        : e.redirectMod && (!e.modId || e.redirectMod === e.modId || e.redirectSource === e.modId)
          ? `${e.modId || "相关模组"} 与 ${e.redirectMod} 同时修改${e.targetClass ? ` ${e.targetClass}` : "同一个类"}，${e.modId || "这个模组"} 的注入失败`
        : e.conflictMixin
          ? `${e.modId || "相关模组"} 的 Mixin 与 ${e.conflictMixin} 在 ${e.targetClass || "同一个类"} 上冲突`
        : e.missingMethod
          ? `${e.modId || "相关模组"} 的 ${e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 里找不到 ${e.shadowKind ? `@Shadow ${e.shadowKind} ` : ""}${e.missingMethod}`
          : e.scannedZero
            ? `${e.modId || "相关模组"} 的 ${e.mixinName || "Mixin"} 没有找到注入目标（Scanned 0 target(s)），与当前 Minecraft 版本不匹配`
            : e.modId
                ? `模组 ${e.modId} 的 ${e.mixinName || "Mixin"} 注入失败${e.targetClass ? `（目标 ${e.targetClass}）` : ""}${e.classTransformers && e.classTransformers.length ? `，实例同时装了 ${e.classTransformers[0].name}` : ""}`
                : e.mixinName
                  ? `注入点来自 ${e.mixinName}${e.targetClass ? `（目标 ${e.targetClass}）` : ""}，入口异常只是外层包装`
                  : e.logHasInvalidMixin ? "出现 Mixin apply failed / InvalidMixinException" : "出现 Mixin apply failed 等注入失败信息",
      steps: A(steps),
      notes: e.injectConflictKind && e.redirectMod
        ? A([
            `真正致命的是 ${e.injectConflictMod || e.modId || "相关模组"} 与 ${e.redirectMod} 的 @${e.injectConflictKind} 冲突（${e.injectConflictMod || e.modId || "相关模组"} 被跳过、注入检查失败），不是 Java/内存问题`,
            e.failedMod ? `日志里 “Failed to create mod instance. ModID: ${e.failedMod}” 是连带结果：${e.failedMod} 本体没问题，别删它` : "",
            "不要删被注入的核心模组本体；先二选一移除冲突的兼容模组",
          ])
        : e.injectionFailed
        ? A([
            `真正致命的是 ${e.modId || "注入方"} 的 Mixin${e.failedMod ? ` 往 ${e.failedMod}` : ""}${e.targetClass ? ` 的 ${e.targetClass}` : ""} 注入失败，前面别的 Mixin 警告只是噪声`,
            "不要删被注入的模组本体，先更新或移除注入方补丁",
          ])
        : e.conflictMixin
        ? [
            `这是两个 Mixin 抢 ${e.targetClass || "同一个类"} 的注入点，属于模组兼容冲突，不是 Java/内存问题`,
            "不要先删核心模组；先移除兼容补丁通常就能启动",
          ]
        : undefined,
    };
  }

  if (e.type === "shader") {
    if (e.shaderLink) {
      return {
        fault: `GLSL 程序链接失败（${e.shaderLink}）`,
        evidence: A([
          `Link error: ${e.shaderLink}`,
          e.shaderClass ? `；失败在 ${e.shaderClass}` : "",
          e.shaderMod ? `（来自 ${e.shaderMod}）` : "",
          "，着色器程序链接时失败",
        ]).join(""),
        steps: A([
          "先关闭光影并恢复默认资源包，检查问题是否仍出现",
          e.shaderMod ? `核对 ${e.shaderMod} 与当前游戏、加载器和渲染器的版本要求` : "若仍报错，查看异常堆栈以确认由哪个渲染模组或资源包提供着色器",
          e.mobile
            ? "检查系统更新，并核对 Sodium 和 Iris 是否支持当前游戏及加载器版本"
            : "同时更新显卡驱动和 Sodium/Iris 组合，别混装多套渲染模组",
          "不要只调低渲染距离，链接错误发生在着色器编译阶段",
        ]),
        notes: [e.logHasFabricApi ? "这不是缺前置模组，移除 fabric-api 无效" : "这不是缺前置模组，移除其它模组无效"],
      };
    }
    if (e.shaderCompile) {
      const mod = e.shaderMod || "";
      return {
        fault: `模组着色器编译失败${mod ? `（${mod}）` : ""}`,
        evidence: A([
          e.shaderCompile,
          e.shaderClass ? `，失败在 ${e.shaderClass}` : "",
          e.shaderJar ? `（${e.shaderJar}）` : "",
          "；模组自己的 ShaderProgram 在初始化时没编译过",
        ]).join(""),
        steps: A([
          mod ? `把模组 ${mod} 更新到支持当前 Minecraft / 渲染栈的构建；没有更新就暂时移除` : "更新或暂时移除抛编译错误的模组",
          "移除后确认能进游戏，再向作者反馈编译失败日志",
          "先不要调低画质或删存档，失败发生在着色器初始化阶段",
          "同时确认没有混装多套渲染模组",
        ]),
        notes: [e.logHasFabricApi ? "这不是缺前置模组，移除 fabric-api 无效" : "这不是缺前置模组，移除其它模组无效"],
      };
    }
    if (e.shaderId || e.shaderFile) {
      const mod = e.shaderMod || (e.shaderId ? e.shaderId.split(":")[0] : "");
      return {
        fault: `模组着色器编译失败${mod ? `（${mod}）` : ""}`,
        evidence: A([
          e.shaderFile ? `Invalid ${e.shaderFile}` : `Invalid ${e.shaderId}`,
          e.shaderStage ? `：${e.shaderStage} program 编译失败` : "：着色器编译失败",
          e.shaderError ? `，${e.shaderError}` : "",
          mod ? `（模组 ${mod}）` : "",
        ]).join(""),
        steps: A([
          mod ? `把模组 ${mod} 更新到支持当前 Minecraft 的构建；没有更新就暂时移除` : "更新或暂时移除提供该着色器的模组",
          "移除后确认能进游戏，再向作者反馈这份 GLSL 错误",
          "资源包/光影包替换了同名 shader 时，也先换回默认包",
          "不要先删存档，这是启动时的着色器编译问题",
        ]),
        notes: ["GLSL 报错行号在模组自己的 json 里，改视频设置通常无效"],
      };
    }
    return {
      fault: "着色器加载失败",
      evidence: e.shaderRaw
        ? `${e.shaderRaw}；日志没带出具体模组或 GLSL 行号，先按编译失败排查`
        : "日志出现 shader 编译/链接失败",
      steps: [
        "先关闭光影/着色器包，确认能正常启动",
        e.mobile
          ? "检查系统更新和渲染器兼容性，可换用设备支持的渲染器测试"
          : "若默认资源包下仍报错，检查显卡驱动和渲染器是否兼容",
        "核对光影包是否支持当前 Minecraft 和渲染模组版本",
      ],
    };
  }

  if (e.type === "metaspace") {
    return {
      fault: "Metaspace 内存不足",
      evidence: "Java 类元数据区不足，不是普通堆内存",
      steps: [
        "在 FCL 的 Java 参数里加 -XX:MaxMetaspaceSize=512m（不要只调 -Xmx，Metaspace 是另一块）",
        "先移出体积大的模组（大整合包、光影/优化类、大型内容模组），能启动后再逐个加回",
        "不要在同一进程里反复热重载资源/光影；分次重启排查",
      ],
    };
  }

  if (e.type === "native_oom") {
    const xmx = e.xmxMB ? `-Xmx${e.xmxMB}M` : "";
    // 机器总内存的 50% 是给 Java 堆的上限建议，四舍五入到 256M；
    // 这个值必须比当前 -Xmx 明显更小，否则“调小到 X”等于没减
    const memWhere = e.mobile
      ? "在 FCL「设置 → 游戏内存」里改"
      : "在启动器的实例设置 / JVM 参数里改 -Xmx";
    return {
      fault: xmx && e.totalMB
        ? (e.freeMB
            ? `内存不够用：电脑总内存 ${e.totalMB}M，给 Java 分了 ${e.xmxMB}M，启动时系统只剩 ${e.freeMB}M 空闲`
            : `内存不够用：给 Java 分了 ${e.xmxMB}M，但系统无法再分配`)
        : "内存不够用（Java 向系统申请内存失败）",
      evidence: A([
        e.allocBytes
          ? `Native memory allocation (mmap/malloc) failed to map ${e.allocBytes} bytes`
          : "Java 向系统申请内存失败",
        e.oomPurpose ? `（${e.oomPurpose}）` : "",
        e.totalMB && e.freeMB
          ? `；Memory: system-wide physical ${e.totalMB}M (${e.freeMB}M free)`
          : "",
        xmx ? `；启动参数设了 ${xmx}` : "",
      ]).join(""),
      steps: A([
        xmx
          ? `把最大内存从 ${e.xmxMB}M 调小（${memWhere}），别超过电脑总内存的一半，给系统和游戏的原生库留出余量`
          : "把最大内存（-Xmx）调小，一般别超过电脑总内存的一半，给系统和游戏的原生库留空间",
        xmx
          ? `启动前把浏览器、其它游戏、视频软件关掉，给系统空出内存（当前 -Xmx${e.xmxMB}M${e.freeMB ? `，日志里启动时只剩 ${e.freeMB}M 空闲` : ""}）`
          : "启动前把浏览器、其它游戏、视频软件关掉，给系统空出内存",
        "内存还是不够，就换更小的整合包，或减少模组数量、降低渲染距离",
        "改完重启游戏再试；如果还报同一句，说明是模组/光影吃内存太狠，继续删减",
      ]),
      notes: [
        "这条不是模组损坏，也不是缺前置；是系统当时可用的物理内存不够（总内存偏小或被其它程序占用了）",
      ],
    };
  }

  if (e.type === "chunk_nbt") {
    return {
      fault: "区块 NBT 损坏",
      evidence: e.chunkRaw
        ? `${e.chunkRaw}；存档里的区块 NBT 读取失败`
        : "存档区块数据读取失败（Chunk NBT Read Error）",
      steps: [
        "先备份整个存档目录（手机端用文件管理器把 saves 复制一份）",
        "在电脑上用 MCA Selector 打开 region 文件，按日志坐标定位并删除损坏区块",
        "有备份时优先整包恢复；反复损坏检查存储空间和写区块的模组",
      ],
    };
  }

  if (e.type === "mismatched_mods") {
    if (e.dupMods && e.dupMods.length) {
      const ids = Array.from(new Set(e.dupMods.map((d) => d.id)));
      return {
        fault: `模组重复安装（${ids.join("、") || "同一 Mod ID 多份"}）`,
        evidence: `Found duplicate mods：${e.dupMods
          .map((d) => `Mod ID ${d.id} 同时存在于 ${d.files.join("、")}`)
          .filter((x, i, a) => a.indexOf(x) === i)
          .join("；")}`,
        steps: [
          "在 mods 目录里删掉重复的那一份，同一个 Mod ID 只保留一个 jar",
          "注意区分官方版和 fork/重打包版，两者只能留一个",
          "移除后重新启动游戏，别再让启动器自动补装另一个版本",
        ],
      };
    }
    return {
      fault: "客户端与服务端模组不一致",
      evidence: e.mismatchLines && e.mismatchLines.length
        ? `${e.mismatchLines.join(" / ")}；两端模组 ID 或版本对不上`
        : "日志出现 Mismatched mod list，两端模组 ID 或版本不一致",
      steps: [
        "把客户端和服务端整合包更新到同一版本，别只更新其中一边",
        "导出/截图两边 mods 列表，逐项对比模组 ID 和版本号",
        "服务端不能装纯客户端模组（小地图、光影、HUD），客户端可以多装",
      ],
    };
  }

  if (e.type === "duplicate_mods") {
    const ids = Array.from(new Set((e.dupMods || []).map((d) => d.id)));
    return {
      fault: `模组重复安装（${ids.join("、") || "同一 Mod ID 多份"}）`,
      evidence: `Found duplicate mods：${(e.dupMods || [])
        .map((d) => `Mod ID ${d.id} 同时存在于 ${d.files.join("、")}`)
        .filter((x, i, a) => a.indexOf(x) === i)
        .join("；")}`,
      steps: [
        "在 mods 目录里删掉重复的那一份，同一个 Mod ID 只保留一个 jar",
        "注意区分官方版和 fork/重打包版，两者只能留一个",
        "移除后重新启动游戏，别再让启动器自动补装另一个版本",
      ],
    };
  }

  if (e.type === "mixin_config_conflict") {
    const pair = (e.conflictMods || []).map((id, i) => `${id}${e.conflictVersions && e.conflictVersions[i] ? ` ${e.conflictVersions[i]}` : ""}`);
    return {
      fault: `两个模组带同名 Mixin 配置（${(e.conflictMods || []).join(" / ")}）`,
      evidence: A([
        `Non-unique Mixin config name ${e.mixinConfig || "?"} used by the mods ${(e.conflictMods || []).join(" and ")}`,
        pair.length ? `；日志里装的是 ${pair.join("、")}` : "",
        "，Fabric 在初始化 Mixin 时直接拒绝重复配置",
      ]).join(""),
      steps: A([
        `只保留 ${(e.conflictMods || []).join(" 和 ")} 中的一个 jar，另一个删掉`,
        "要换版本就先删旧 jar 再放新 jar，别直接覆盖成两份",
        "移除后重新启动游戏，别让启动器再自动补回另一个",
      ]),
      notes: [
        "这不是 sodium / 配置损坏，是两份模组抢同一个 mixin 配置名",
        "Xaero 的普通版和 Fair-Play 版可能共用 xaerohud.mixins.json，请检查是否重复安装",
      ],
    };
  }

  if (e.type === "id_conflict") {
    if (e.regKind === "client_extensions") {
      return {
        fault: `客户端扩展重复注册（${e.regId}）`,
        evidence: A([
          `Create 在 RegisterClientExtensionsEvent 里为 ${e.regId} 注册了两次`,
          e.regOld ? `：old ${e.regOld}` : "",
          e.regNew ? `，new ${e.regNew}` : "",
        ]).join(""),
        steps: [
          "检查 mods 里是否有两份 Create 或它的 fork/重打包版，只保留一份",
          "确认没有两个模组同时给同一个物品注册客户端扩展",
          "移除重复的 JAR 文件 后重启，不要仅修改配置文件",
        ],
      };
    }
    return {
      fault: "注册 ID 冲突",
      evidence: e.regId ? `重复注册的 ID：${e.regId}` : "两个模组注册了相同 ID",
      steps: [
        "在 mods 目录搜索同名模组，删除重复版本",
        "根据报错 ID 找到对应模组，二选一移除",
        "检查是否同时装了官方版和 fork 版",
      ],
    };
  }

  if (e.type === "chunk_gen_fail") {
    const who = e.chunkGenMod || e.chunkGenClass || "";
    return {
      fault: A([
        "区块生成崩溃",
        who ? `（${who} 的地形生成规则）` : "",
        e.chunkGenErr ? `：${e.chunkGenErr}` : "",
      ]).join(""),
      evidence: A([
        e.chunkGenDesc ? `崩溃报告是 Description: ${e.chunkGenDesc}` : "崩溃报告是 Description: Exception generating new chunk",
        e.chunkGenErr ? `，异常 ${e.chunkGenErr}` : "",
        e.chunkGenClass ? `；出错栈帧在 ${e.chunkGenClass}` : "",
        e.chunkGenJar ? `（${e.chunkGenJar}）` : "",
        e.chunkGenMod && e.chunkGenVer ? `，模组 ${e.chunkGenMod} ${e.chunkGenVer}` : "",
      ]).join(""),
      steps: A([
        who
          ? `先移除 ${who} 再进游戏确认能生成新区块；它给地形加的地表规则为空，区块生成时就会崩`
          : "先移除崩溃报告栈顶的模组再进游戏确认能生成新区块",
        "这个模组多半只支持特定 Minecraft 版本或它的世界生成配置与当前版本不配套，更新到对应当前版本的构建再装回去",
        "没有更新就暂时不用它，或者开一个不用它的新世界；已有存档的区块生成仍会触发同一个错误",
        "崩溃发生在生成新区块时，不是内存不够也不是显卡问题，不要删存档",
      ]),
      notes: [
        "日志前面若有 mixin @Shadow / 注入失败的 WARN，那只是启动期的警告，不是这次退出的原因",
      ],
    };
  }

  if (e.type === "registry_parse_fail") {
    const items = e.regParseItems || [];
    const packs = Array.from(new Set(items.map((it) => it.pack.split(/[\\/]/).pop())));
    const reg = e.regParseRegistry;
    return {
      fault: A([
        "注册表数据文件解析失败",
        packs.length ? `（${packs.slice(0, 2).join("、")}）` : "",
        reg ? `：${reg}` : "",
      ]).join(""),
      evidence: A([
        "崩溃报告是 Failed to load registries due to above errors；日志里注册表加载阶段报：",
        items.map((it) => `\n- Failed to parse ${it.resource} from pack ${it.pack}`).join(""),
      ]).join(""),
      steps: A([
        packs.length
          ? `把 ${packs.join("、")} 更新到支持当前 Minecraft 版本的构建（文件是它自带的 ${reg || "注册表数据"}，解析失败多半是版本不配套）`
          : "把日志里 Failed to parse 点名的那个模组更新到支持当前 Minecraft 版本的构建",
        items[0] && items[0].resource
          ? `若已经是最新版，检查是不是有其它数据包覆盖了 ${items[0].resource}（resourcepacks / datapacks 里的同名文件），删掉冲突的数据包再试`
          : "检查有没有数据包/资源包覆盖了同一个注册表文件，删掉冲突的再试",
        "仍报同一个文件解析失败，先临时移出这个模组确认游戏能进，再去找它对应 Minecraft 版本的构建",
        "不要只删崩溃报告：崩溃报告只是记录，原因在日志里 Failed to parse 那几行",
      ]),
      notes: [
        "这是模组自带的数据文件在当前游戏版本里解析不了，不是 Java 或内存问题",
        e.regParseAlsoModInstance
          ? "前面那条 Failed to create mod instance 的模组实例创建失败是另一件事，但这次真正让游戏退出的是注册表加载失败"
          : "",
      ].filter(Boolean),
    };
  }

  if (e.type === "registry_object_missing") {
    const ns = String(e.regObject || "").split(":")[0];
    const refMod = e.regMod || "";
    return {
      fault: A([
        refMod && ns && refMod === ns && !e.regInGame
          ? `${refMod} 自己在初始化时找不到注册项 ${e.regObject}（模组和它的前置/附属版本不配套）`
          : e.regInGame && e.regObject
            ? `${refMod || "模组"} 要用到的注册项 ${e.regObject} 在当前数据包里不存在`
            : "有个模组要用到一个还不存在的物品/方块",
        refMod && ns && refMod === ns && !e.regInGame ? "" : e.regInGame ? "" : (e.regObject ? `（${e.regObject}）` : ""),
      ]).join(""),
      evidence: A([
        e.regInGame
          ? `${e.regObject} 在当前数据包/资源里不存在（${e.regCrashDesc ? `崩溃发生在 "${e.regCrashDesc}"` : "崩溃发生在游戏内事件里"}）`
          : `${e.regObject} 在注册或同步完成前被取用时还不存在`,
        refMod ? `；需要它的是模组 ${refMod}${e.regJar ? `（${e.regJar}）` : ""}` : (e.regJar ? `；引用方 jar：${e.regJar}` : ""),
        refMod && ns && refMod === ns && !e.regInGame
          ? `；${refMod} 在自身初始化事件里取这个注册项时它就还不存在，通常是 ${refMod} 本体和它的前置/附属版本不配套`
          : "",
        e.regClass ? `，代码位置 ${e.regClass}` : "",
      ]).join(""),
      steps: A([
        e.regInGame
          ? ns
            ? `这个条目在 ${ns} 命名空间下：先确认提供它的模组（${ns}）已安装、本体和数据包/资源完整，没有被替换成不完整的版本`
            : `这个条目由 ${refMod || "它自己的模组"} 提供：先确认实例里的数据包/资源完整，没有被替换成不完整的版本`
          : refMod && ns && refMod === ns
            ? `确认 ${refMod} 本体 jar 没损坏、没被启动器禁用，并且和它配套的前置模组（如 Registrate 之类）版本一致`
            : ns
              ? `看 ${e.regObject} 冒号前的命名空间 ${ns} 是哪个模组（mods 文件夹里对应它的 jar），确认它已安装且没被启动器禁用`
              : "先确认提供这个物品/方块的模组已安装，并且没有在启动器里被禁用",
        e.regInGame
          ? `把 ${refMod || "用到它的模组"} 和提供 ${ns || "该物品"} 的模组都更新到与当前 Minecraft 版本配套的构建；版本对不上时它会去取一个已不存在的条目`
          : refMod && ns && refMod === ns
            ? `把 ${refMod} 换成一个完整的发布版（重新下载本体），并把所有以 ${refMod} 为前置的附属模组也更新到同一批兼容版本；只更新一半会缺注册项`
            : refMod
              ? `把 ${refMod} 和提供 ${ns || "该物品"} 的模组都更新到支持当前 Minecraft 版本的最新版；版本不配套时会缺东西`
              : `把提供 ${ns || "该物品"} 的模组和用到它的模组都更新到同一批兼容版本`,
        e.regInGame
          ? `确认提供 ${ns || "该条目"} 的模组/数据包确实定义了这个条目（数据包/资源没装全、或者换了不完整的数据包都会缺）`
          : "更新后再启动一次；仍报同一个注册项，就逐个移出最近新增的附属模组对照排查",
        e.regInGame ? "先备份存档再试，别直接在原档上反复触发" : "别急着删世界，这个错误发生在模组初始化阶段，和存档内容无关",
      ]),
      notes: e.regInGame
        ? A([
            `这是游戏运行中（${e.regCrashDesc || "游戏内事件"}）取注册项失败，不是启动期问题`,
            "备份存档后再排查数据包是否完整",
          ])
        : ["这个错误发生在模组加载阶段，和存档内容无关，不用删存档"],
    };
  }

  if (e.type === "worldgen_state") {
    return {
      fault: "世界生成写入了无效的方块状态",
      evidence: A([
        e.worldFeature ? `世界生成特征 ${e.worldFeature} ` : "世界生成阶段 ",
        e.worldgenBlock ? `${e.worldgenBlock} 的 ` : "",
        e.worldgenProperty ? `${e.worldgenProperty}=${e.worldgenValue || "?"} 不在允许值内` : "方块属性值不在允许范围内",
        e.worldgenMod ? `；首个模组帧来自 ${e.worldgenMod}` : "",
      ]).join(""),
      steps: A([
        "先备份存档；同一世界生成位置可能反复触发崩溃，不要直接用原档反复重进",
        e.worldgenMod
          ? `更新或暂时停用 ${e.worldgenMod}，并核对它与当前 Minecraft 版本及数据包的兼容性`
          : "在存档副本或新世界复现，按崩溃栈首个非原版帧和世界生成特征定位相关模组 / 数据包",
        "如果来源不明确，逐个停用最近添加的世界生成模组和数据包测试；确认正常后再逐个加回",
        "若只在某一区域复现，先绕开该区域，并把完整崩溃报告提供给相关模组或数据包作者",
      ]),
      notes: ["这是世界生成期间的方块状态错误；同一日志里的更新检查 JSON 警告不一定与崩溃有关"],
    };
  }

  if (e.type === "ticking_world") {
    // 只有日志里真的出现 LootModifierManager 时，才按“加载器未就绪”来讲
    const lootMgr = /LootModifierManager/i.test(e.worldCause || "");
    const loader = e.loaderName || "";
    const biomeCase = !lootMgr && (e.worldBiome || /shouldFreeze|tickPrecipitation/i.test(e.worldCause || ""));
    return {
      fault: lootMgr
        ? "世界 tick 崩溃（战利品表/加载器尚未就绪）"
        : biomeCase
          ? "世界 tick 崩溃（生物群系/天气逻辑空指针）"
          : "世界 tick 崩溃（Exception ticking world）",
      evidence: A([
        e.worldCause || "ReportedException: Exception ticking world",
        e.worldFluid ? "；触发点是流水 tick 冲掉方块，掉落物去取战利品表" : "",
        e.worldMod ? `（世界 tick 抛在 ${e.worldMod} 上）` : "",
        e.coords ? `；位置 ${e.coords}` : "",
        e.worldFrame ? `；栈顶 ${e.worldFrame}` : "",
        lootMgr ? "，此时资源还没完成一次加载，Forge 的 LootModifierManager 不可用" : "",
        biomeCase ? "，发生在区块 tick 的降水/结冰判断里（pos 为 null）" : "",
      ]).join(""),
      steps: A([
        lootMgr
          ? "先重启游戏，进世界后等资源重载完全结束，不要一进去就连挖方块或放水"
          : biomeCase
            ? "先备份存档；这是进世界后区块 tick 在降水/结冰判断里崩，不是启动阶段的问题"
            : "先备份存档，再看崩溃报告里 Caused by 的第一行和栈顶",
        e.worldMod
          ? `重新安装或更新 ${e.worldMod}，确认只保留与当前游戏版本匹配的一套`
          : biomeCase
            ? `逐个移出影响天气/生物群系/区块生成的模组（${loader ? `${loader} 实例里的气候、地形、粒子类模组` : "气候、地形、粒子类模组"}），用二分法找出哪一个后能正常进入世界`
            : (loader ? `重新安装与当前游戏版本匹配的 ${loader}` : "重新安装与当前游戏版本匹配的模组加载器"),
        lootMgr
          ? "有修改战利品表的数据包/模组就先移出，确认正常刷掉落再逐个加回"
          : biomeCase
            ? "找出触发它的模组后更新到与当前 Minecraft 版本匹配的构建；仍崩就先不用它"
            : "有修改世界生成/数据包/战利品表的模组就先移出，确认正常再逐个加回",
        "如果问题仍可复现，请备份存档，并把完整崩溃报告发出来；不要先删世界",
      ]),
      notes: lootMgr
        ? ["资源晚一点加载只是时机，根因是加载器或模组提前访问战利品表"]
        : biomeCase
          ? ["日志里没有任何模组栈帧直接指向崩点，所以只能按崩溃位置反推是哪类模组改坏了降水/结冰判断", "删区块或换存档通常治不了，这是代码逻辑问题"]
          : ["先看 Caused by 的第一行，再决定动哪个模组"],
    };
  }

  if (e.type === "dh_server_level_null") {
    return {
      fault: "Distant Horizons 世界层为空（addPlayer 空指针）",
      evidence: A([
        'java.lang.NullPointerException: Cannot invoke "com.seibel.distanthorizons.core.level.AbstractDhServerLevel.addPlayer(...)"',
        ' because the return value of "com.seibel.distanthorizons.core.world.AbstractDhServerWorld.getLevel(...)" is null',
        "；服务端 tick 循环里玩家加入时触发",
      ]).join(""),
      steps: A([
        "把 Distant Horizons 和 Iris 更新到同一批兼容版本（DH 的 Iris 集成必须配套）",
        "确认客户端与服务端的 DH 版本一致；单机先移除 DH 启动一次，排除世界层没建起来",
        "如果问题仍可复现，请只留 Iris 或只留 DH，二分确认是哪一个的版本问题",
        "不要按实体损坏或存档问题处理，日志里没有实体 tick 栈",
      ]),
      notes: [
        "这是 DH 的服务端世界层返回 null，不是真正的实体 tick 崩溃，也不是内存问题",
        "不要用 /kill 或删区块，问题在世界层还没注册好",
      ],
    };
  }

  if (e.type === "create_belt_npe") {
    return {
      fault: "Create 传送带库存空指针",
      evidence: "Create 的 BeltBlockEntity.getInventory() 返回 null，随后 BeltInventory.getTransportedItems() 抛出 NullPointerException",
      steps: A([
        "先备份存档，再更新 Create 和所有修改传送带库存的兼容模组",
        e.createBeltAddon
          ? "日志显示 " + e.createBeltAddon + " 向 Create 的传送带注入了 Mixin；先更新它，若仍崩溃就在存档副本中暂时禁用它验证"
          : "在存档副本中逐个停用最近更新的 Create 附属模组，确认是哪一个改动传送带库存",
        "如果只在特定传送带附近崩溃，先不要继续加载原存档；确认模组组合兼容后再处理该区域",
      ]),
    };
  }

  if (e.type === "ticking_entity") {
    if (/is larger than end element/i.test(e.sectionRangeRaw || "") || e.sectionOverflow) {
      return {
        fault: "实体分区坐标区间溢出（EntitySectionStorage）",
        evidence: A([
          e.sectionRangeRaw ? `IllegalArgumentException: ${e.sectionRangeRaw}` : "IllegalArgumentException: Start element is larger than end element",
          "，栈里是 LongAVLTreeSet.subSet ← EntitySectionStorage.forEachAccessibleNonEmptySection ← Entity.collide",
          "；报在外层 Ticking entity，但没有具体生物名",
        ]).join(""),
        steps: A([
          "先备份存档",
          "核对 NeoForge 和 Minecraft 的更新说明，检查是否有相关修复",
          "退出重进存档或服务器，让实体分区重新同步；单机可以重启客户端再进",
          "如问题持续，备份存档后检查异常坐标，避免直接删除区块或实体",
          "不要按某只生物处理：日志里没有实体类型，删生物模组通常无效",
        ]),
        notes: [
          "这是实体分区索引在极大坐标下溢出的原版/加载器问题，不是某只实体坏了",
          "表现为 Ticking entity，但真正的 Cause 是 fastutil 的 Start element 大于 end element",
        ],
      };
    }
    const isBlock = !e.entityType && !!e.blockEntityType;
    const type = e.entityType || e.blockEntityType;
    const modId = type && type.includes(":") ? type.split(":")[0] : "";
    const crashMod = modId || e.tickMod || "";
    const vanilla = crashMod === "minecraft";
    const le = e.tickLinkError;
    const labelOf = (name, id, cls) => {
      const n = String(name || "").trim();
      const i = String(id || "").trim();
      if (n && i && n.toLowerCase() !== i.toLowerCase()) return `${n}（${i}）`;
      return n || i || cls || "";
    };
    const callerLabel = le ? labelOf(le.callerName, le.callerId, le.callerClass) : "";
    const targetLabel = le ? labelOf(le.targetName, le.targetId, le.targetClass) : "";
    const callerRef = callerLabel || (le && le.callerClass ? `${le.callerClass}${le.callerMethod ? `.${le.callerMethod}` : ""}` : "调用链上的模组");
    const targetRef = targetLabel || (le && le.targetClass ? le.targetClass : "被调用的类");
    const memberRef = le
      ? (le.targetMemberRaw
        ? A([le.targetClass ? `${le.targetClass} ` : "", le.targetMemberRaw]).join("").trim()
        : (le.targetClass ? `${le.targetClass}.${le.targetMember || ""}` : (le.targetMember || "")))
      : "";
    const baseFault = type
      ? `${isBlock ? "方块实体" : "实体"} ${type} tick 崩溃`
      : e.tickClass
        ? `实体 tick 时 ${e.tickClass} 抛异常${e.tickMod ? `（${e.tickMod}）` : ""}`
        : "实体/方块 tick 崩溃";
    const linkFault = le
      ? `：${le.type}${memberRef ? ` 找不到成员 ${memberRef}` : ""}${callerLabel ? `（${callerLabel} 调用${targetLabel ? ` ${targetLabel}` : ""}）` : ""}`
      : "";
    const linkEvidence = le
      ? A([
          `；${le.type}: ${le.message}`,
          le.callerClass ? `；栈顶调用方是 ${le.callerClass}.${le.callerMethod || ""}${le.callerJar ? `（${le.callerJar}）` : ""}` : "",
          memberRef ? `，调用的成员 ${memberRef}${le.targetJar ? ` 在 ${le.targetJar}` : ""}` : "",
        ]).join("")
      : "";
    return {
      fault: `${baseFault}${linkFault}`,
      evidence: A([
        type
          ? A([
            `${type}${e.coords ? ` 在 ${e.coords} ` : ""}每 tick 抛异常`,
            e.npe ? `：${e.npe}` : "",
          ]).join("")
          : e.tickClass
            ? `${e.tickDesc ? `日志 ${e.tickDesc} 时` : "服务端 Ticking entity 时"}，${e.tickJar || `${e.tickMod || ""}${e.tickModVer ? `@${e.tickModVer}` : ""}`} 的 ${e.tickClass} 抛出异常${e.tickErrorKind ? `：${e.tickErrorKind}${e.tickErrorMsg ? `: ${e.tickErrorMsg}` : ""}` : e.npe ? `：${e.npe}` : ""}`
            : A([
              "世界中的实体或方块实体每 tick 抛异常",
              e.npe ? `：${e.npe}` : "",
            ]).join(""),
        linkEvidence,
      ]).join(""),
      steps: A([
        "先备份存档",
        e.entityType
          ? `先根据崩溃报告中的坐标定位 ${e.entityType}；确认目标后再单独处理，避免清除其他同类实体`
          : isBlock
            ? e.coords
              ? `到坐标 ${e.coords} 附近，把 ${type} 方块挖掉或替换`
              : `把 ${type} 方块挖掉或替换`
            : "先传送到别处，或清掉该坐标附近的实体/方块实体",
        le
          ? `根因是 ${callerRef} 和 ${targetRef} 的版本对不上（${le.type}${memberRef ? `：找不到成员 ${memberRef}` : ""}）；先更新 ${callerRef}${le.callerJar ? `（${le.callerJar}）` : ""} 到与 ${targetRef} 匹配的构建`
          : vanilla
            ? "最近装过附魔、战斗或生物类模组的话，先移出再试"
            : crashMod
              ? `${isBlock ? "这个方块实体" : "这个实体"}来自模组 ${crashMod}，反复出现就更新或暂时移除这个模组`
              : `确认是哪个模组添加的${isBlock ? "方块实体" : "实体"}，更新或暂时移除这个模组`,
        le
          ? `同时把 ${targetRef}${le.targetJar ? `（${le.targetJar}）` : ""} 换成提供 ${memberRef} 的版本，或把 ${callerRef} 换成适配当前 ${targetRef} 的构建；只更新实体所属模组 ${crashMod || type} 通常不够`
          : e.tickJar
            ? `崩溃帧落在 ${e.tickJar}，先更新这个模组；没有修复版就暂时移除`
            : vanilla
              ? `原版${isBlock ? "方块实体" : "实体"}反复 tick 崩溃时，先在存档里清理它，不要替换 minecraft 本体`
              : crashMod
                ? ""
                : `${isBlock ? "该方块" : "该实体"}反复 tick 崩溃时，更新或暂时移除对应模组`,
        le
          ? `如果暂时不想折腾版本，就先移除 ${callerRef} 测一次，或按崩溃报告坐标清掉这只实体`
          : vanilla
            ? ""
            : `如果是移除模组后才出现，先装回这个模组清理${isBlock ? "该方块" : "该实体"}，再移除`,
      ]),
      notes: A([
        vanilla ? "这是原版实体，不是模组生物；多半是实体身上的模组效果或近期加入的模组导致的" : "",
        le ? `这是实体 tick 时发生的 ${le.type}，根因在 ${callerRef} 与 ${targetRef} 的 API 版本不匹配，不是实体数据损坏，也不是缺前置` : "",
      ]),
    };
  }

  if (e.type === "manual_crash") {
    return {
      fault: "手动触发的调试崩溃",
      evidence: "日志包含 F3+C / Ctrl+F3+C 的调试崩溃特征",
      steps: [
        "正常重启游戏即可，不需要修复",
        "删除游戏目录下生成的 hs_err_pidXXXX.log",
        "F3+C 是复制坐标，点按即可，不要长按超过 10 秒",
      ],
    };
  }

  if (e.type === "fabric_remap_fs") {
    return {
      fault: "Fabric 重映射时打不开 jar 文件系统",
      evidence: A([
        "Fabric 在首次启动准备/重映射版本 jar 时报 ",
        "ProviderNotFoundException: Provider \"jar\" not found",
        e.fsMcVersion ? `（Minecraft ${e.fsMcVersion}，Fabric Loader ${e.fsLoaderVersion || "未知"}）` : "",
        "，说明版本 jar 缺失或不完整，或 Java 运行库没有 zipfs",
      ]).join(""),
      steps: [
        "在启动器里删除这个版本/实例后重新安装，让 versions/<版本>/<版本>.jar 重新下载",
        "删除 .minecraft/.fabric 下的 remappedJars 缓存，再启动一次",
        "用启动器自带的 Java 启动，别手动换成精简版 JRE",
      ],
      notes: ["这不是模组问题，先别删 mods"],
    };
  }

  if (e.type === "fabric_loader") {
    return {
      fault: "Fabric Loader 未初始化",
      evidence: A([
        e.loaderRaw || "日志出现 Fabric Loader is not initialized",
        e.loaderCause ? `；${e.loaderCause}` : "",
      ]).join(""),
      steps: [
        "用官方 Fabric Installer 或 FCL 重新安装对应版本，不要仅替换加载器的 JAR 文件",
        "确认启动的是 Fabric 版本，不是原版/Forge；mods 里也不能混 Forge 模组",
        "检查 fabric-loader 与 Minecraft 版本是否匹配，再重新启动游戏",
      ],
    };
  }

  if (e.type === "forge_patch") {
    return {
      fault: "Forge 补丁/转换失败",
      evidence: e.patchRaw
        ? `${e.patchRaw}；加载器打补丁/转换类时中断，通常是 coremod 或 Mixin 与当前 Forge 不兼容`
        : "Forge patch 系统与模组 Mixin/coremod 冲突（Failed to apply patch / Cannot apply transform）",
      steps: [
        "把 Forge 更新到该版本的最新推荐版，别混用不同 Forge 构建的 libraries",
        "看日志 Caused by 里的第一个 coremod（模组自己的 coremod 类），更新或移除它",
        "移除旧版 coremod 或重复 Mixin 模组，让 Forge 重新打补丁",
        "仍失败时换一个 Forge 构建或改用 NeoForge",
      ],
      notes: ["不要手动替换版本 jar 或单独补 libraries 里的文件，Forge 会继续判定安装损坏"],
    };
  }

  if (e.type === "vulkan_exit_crash") {
    return {
      fault: "退出游戏时 Vulkan 驱动原生崩溃（vulkan.adreno.so）",
      evidence: `Adreno Vulkan 驱动在关闭/回收渲染资源时 SIGSEGV${e.driver ? `（${e.driver}）` : ""}`,
      steps: [
        "先确认世界能正常进入；退出时崩一般不影响已保存的存档",
        "在 FCL 里把图形后端改成 opengl：版本设置 → 渲染 → 图形后端选 opengl，重启后再试",
        "关闭光影（Iris）后重新启动游戏进行测试；如果仍然崩溃，请切换至 Zink 等 OpenGL 渲染器",
      ],
      notes: ["这发生在退出世界/关闭游戏时，存档通常已经保存，不要急着删存档"],
    };
  }

  if (e.type === "old_lwjgl") {
    return {
      fault: "启动器自带的 LWJGL 太旧（缺少 SDL / liblwjgl.so）",
      evidence: e.lwjgl
        ? `日志里 LWJGL 是 ${e.lwjgl}，同时缺少 SDLPlatform 和 liblwjgl.so，常见于旧版启动器启动 26.2+`
        : "日志同时缺少 SDLPlatform 和 liblwjgl.so，常见于旧版启动器启动 26.2+",
      steps: [
        "把 FCL 更新到最新版，不要用旧版启动 26.2 及以后版本",
        "更新后重新启动该版本，让启动器重新下载 LWJGL 和 natives",
        "如果仍然失败，请在 FCL 中删除该版本后重新安装，让启动器重新生成 libraries",
      ],
      notes: ["不要手动复制 libraries 里的 LWJGL，也不要混用不同启动器的运行库"],
    };
  }

  if (e.type === "fabric_version_mismatch") {
    if (Array.isArray(e.reqs) && e.reqs.length) {
      const reqs = e.reqs;
      const mcReq = reqs.find((r) => r.target === "Minecraft");
      const depReqs = reqs.filter((r) => r.target !== "Minecraft");
      const depTxt = depReqs.map((r) => `${r.target}${r.targetId ? ` (${r.targetId})` : ""}`).join("、");
      return {
        fault: `模组要求的版本与当前实例不匹配${depTxt ? `（${depTxt}）` : ""}`,
        evidence: reqs
          .map((r) => `${r.id} 需要 ${r.target}${r.targetId ? ` (${r.targetId})` : ""}${r.range ? ` ${formatRange(r.range)}` : ""}，当前 ${cleanVersion(r.actual)}`)
          .join("；"),
        steps: A([
          ...depReqs.map((r) => `把前置 ${r.target} 更新到满足 ${formatRange(r.range)} 的版本（当前 ${cleanVersion(r.actual)}），或把要求它的 ${r.id} 换成支持当前 ${r.target} 的构建`),
          mcReq ? `当前 Minecraft 是 ${cleanVersion(mcReq.actual)}：把要求 ${formatRange(mcReq.range)} 的模组换成支持当前 Minecraft 的版本，或另建匹配的实例` : "",
          reqs.some((r) => r.target === "Minecraft") ? "不要只改配置文件里的版本号，Fabric 仍会按实际文件检查依赖" : "",
          "一次把所有不匹配的模组 / 前置都换成同一套游戏版本的构建，再重新启动",
        ]),
      };
    }
    const mods = Array.from(new Map((e.badMods || []).map((m) => [m.id || m.name, m])).values());
    const displayName = (m) => {
      const name = String(m.name || "").trim().replace(/\s+\d+(?:\.\d+)+\s+(?:implementation|compileOnly|runtimeOnly|api)(?:\s+[\w.+-]+)?$/i, "").trim();
      return name && name.length <= 80 && !/[\r\n]|\b(?:implementation|compileOnly|runtimeOnly|api)\s+\d/i.test(name)
        ? name : m.id || "这个模组";
    };
    const list = Array.from(new Set(mods.map(displayName).filter(Boolean))).join("、");
    const range = formatRange(e.badMods && e.badMods[0] ? e.badMods[0].range : "");
    if (!list && e.conflicts && e.conflicts.length) {
      const seen = new Set();
      const lines = [];
      for (const c of e.conflicts) {
        const key = `${c.aId}|${c.bId}|${c.range}|${c.installed}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(
          c.kind === "dep"
            ? `${c.a} 需要 ${c.b} ${c.range}，当前是 ${cleanVersion(c.installed)}`
            : c.bMax && c.aVersion
              ? `装的 ${c.a} ${cleanVersion(c.aVersion)} 与 ${c.b} ${cleanVersion(c.bMax)} 或更早的版本不兼容，而实例里装的 ${c.b} 是 ${cleanVersion(c.installed)}`
              : c.declaredAny
                ? `${c.a} ${cleanVersion(c.aVersion || c.installed)} 与 ${c.b} 的 ${cleanVersion(c.installed)} 及更低版本不兼容，而实例里装的 ${c.b} 正是 ${cleanVersion(c.installed)}`
                : `${c.a} 声明和 ${c.b} 的任何版本都不兼容，当前装的是 ${c.b} ${cleanVersion(c.installed)}`
        );
      }
      const names = Array.from(new Set(e.conflicts.flatMap((c) => [c.aId, c.bId])));
      // 和多个模组同时不兼容的那个（例如 OptiFabric）才是关键，其余只是被它连累
      const pairCnt = new Map();
      for (const c of e.conflicts) {
        if (c.kind !== "pair") continue;
        pairCnt.set(c.bId, (pairCnt.get(c.bId) || 0) + 1);
        pairCnt.set(c.aId, (pairCnt.get(c.aId) || 0) + 1);
      }
      const hub = Array.from(pairCnt.entries()).sort((x, y) => y[1] - x[1])[0];
      const hubId = hub && hub[1] > 1 ? hub[0] : "";
      const hubName = hubId ? e.conflicts.find((c) => c.aId === hubId || c.bId === hubId).aId === hubId
        ? e.conflicts.find((c) => c.aId === hubId).a : e.conflicts.find((c) => c.bId === hubId).b : "";
      const hubPartners = hubId
        ? Array.from(new Set(e.conflicts.filter((c) => c.kind === "pair" && (c.aId === hubId || c.bId === hubId))
            .map((c) => (c.aId === hubId ? c.bId : c.aId)))).filter((n) => n !== hubId)
        : [];
      const fixPeers = e.fixReplace && e.fixReplace.peers && e.fixReplace.peers.length
        ? e.fixReplace.peers.map((x) => `${x.id} ${cleanVersion(x.version)}`).join("、")
        : (e.fixReplace && e.fixReplace.peerId ? `${e.fixReplace.peerId} ${cleanVersion(e.fixReplace.peerVersion)}` : "");
      const javaReqs = (e.javaReqs || []).filter((r) => r.range || r.actual);
      const javaNeed = (r) => {
        const raw = String(r.range || "").replace(/^\[|\]$/g, "").split(",")[0].trim();
        return raw.replace(/^>=\s*/, "至少 ");
      };
      const javaTxt = javaReqs.length
        ? javaReqs.map((r) => `${r.id} 需要 Java ${javaNeed(r)}${r.actual ? `，当前是 ${cleanVersion(r.actual)}` : ""}`).join("；")
        : "";
      return {
        fault: A([
          hubId ? `${hubName || hubId} 与多个模组互不兼容` : `模组版本互不兼容（${names.slice(0, 2).join(" ↔ ")}）`,
          javaReqs.length ? `，同时还要求更高版本的 Java` : "",
        ]).join(""),
        evidence: A([
          hubId ? `${hubName || hubId} 与 ${hubPartners.length} 个模组同时不兼容：${hubPartners.join("、")}` : "",
          javaTxt ? `${hubId ? "；" : ""}${javaTxt}` : "",
          `；原文明细：${lines.join("；")}`,
        ]).join("").replace(/^；/, ""),
        steps: A([
          javaReqs.length
            ? `先把 Java 换到满足要求的版本：${javaReqs.map((r) => `${r.id} 要 Java ${javaNeed(r)}`).join("、")}；这一条不解决，调模组版本也没用`
            : "",
          hubId && e.fixReplace
            ? `按日志给的方案：把 ${e.fixReplace.name}（${e.fixReplace.id}）换到 ${e.fixReplace.want} 的版本${e.fixReplace.peers && e.fixReplace.peers.length ? `，这样能和 ${e.fixReplace.peers.map((x) => `${x.id} ${cleanVersion(x.version)}`).join("、")} 一起用` : ""}（现在是 ${cleanVersion(e.fixReplace.from)}）`
            : hubId
              ? `二选一：把 ${hubPartners.join("、")} 更新到能和 ${hubName || hubId} 一起用的新版本，或者把 ${hubName || hubId} 换回 ${hubPartners.join("、")} 支持的那一版`
              : e.fixReplace
                ? `按日志给的方案：把 ${e.fixReplace.name}（${e.fixReplace.id}）${cleanVersion(e.fixReplace.from)} 换成 ${e.fixReplace.want} 版本的，换完就能和 ${fixPeers || "当前已安装的其它模组"} 一起用`
                : `把 ${names.join(" / ")} 调到互相兼容的版本`,
          hubId && e.fixReplace
            ? `如果不想动 ${e.fixReplace.name}：那就把 ${e.fixReplace.peers && e.fixReplace.peers.length ? e.fixReplace.peers.map((x) => x.id).join("、") : hubPartners.join("、")} 一起升到不再被它拒绝的新版本`
            : e.fixReplace
              ? `或者反过来：把 ${fixPeers || e.conflicts.map((c) => c.bId).filter((v, i, arr) => arr.indexOf(v) === i && v !== e.fixReplace.id).join("、") || "冲突的对端模组"} 更新到不再与 ${e.fixReplace.id} ${cleanVersion(e.fixReplace.from)} 冲突的新版本`
              : (() => {
                const depMods = e.conflicts.filter((c) => c.kind === "dep").map((c) => c.aId).filter((v, i, arr) => arr.indexOf(v) === i);
                if (depMods.length) return `然后把 ${depMods.join("、")} 和它的前置更新到同一批版本`;
                const c0 = e.conflicts.find((c) => c.kind === "pair") || e.conflicts[0];
                return `把 ${names.join(" / ")} 的 jar 一起换成互相兼容的版本；仍冲突就先把 ${c0.aId} 换回能与 ${c0.bId} ${cleanVersion(c0.installed)} 搭配的旧版，或把 ${c0.bId} 升到 ${c0.aId} 支持的新版`;
              })(),
          `不要只改 ${metaFilesLabel(e)} 里的版本号，加载器仍会拒绝`,
        ]),
      };
    }
    if (!list && e.missingClass) {
      return {
        fault: `模组与当前 Minecraft 版本不匹配（${e.modId || "相关模组"}）`,
        evidence: `${e.modId || "模组"} 加载时找不到 ${e.missingClass}，通常是模组装了别的 Minecraft 版本`,
        steps: A([
          `把 ${e.modId || "这个模组"} 换成与当前 Minecraft 版本一致的构建`,
          "若没有兼容版本，可暂时移出这个模组或另建匹配的游戏实例",
          e.logHasModsToml ? "不要通过改名或修改 mods.toml 中的版本声明绕过检查" : "不要通过改名或修改配置文件中的版本声明绕过检查",
        ]),
      };
    }
    return {
      fault: "模组支持的游戏版本与当前实例不匹配（依赖要求与实例不符）",
      evidence: range
        ? mods.map((m) => `${displayName(m)} 要求 Minecraft ${formatRange(m.range)}，当前是 ${m.actual || e.actualMc}`).join("；")
        : `${list} 与当前 Minecraft 版本不匹配`,
      steps: A([
        `在 ${list} 的发布页选择支持 Minecraft ${e.actualMc} 和当前加载器的版本，替换原文件`,
        "没有兼容版本时，暂时移除对应模组或另建匹配的游戏实例",
        "需要保留这些模组时，另建同时满足上述版本要求的 Minecraft 实例",
        e.pairConflict
          ? `另外 ${e.pairConflict.aName} 与 ${e.pairConflict.bName} ${cleanVersion(e.pairConflict.installed)} 也不兼容，换 ${e.pairConflict.aName} 的其它版本，或更新 ${e.pairConflict.bName}`
          : "",
        "修改完成后重新启动游戏，Fabric 会重新解析依赖",
      ]),
    };
  }

  if (e.type === "entity_desync_npe") {
    const mcNow = e.mcVersion ? `Minecraft ${e.mcVersion}` : "当前版本";
    const pkt = e.entityPacket || "SPacketEntity";
    const handler = e.entityHandler || "handleEntityMovement";
    const where = e.entityPacketRaw
      ? `空指针发生在 ${e.entityPacketRaw}` +
        (e.entityHandler ? `，由 ${e.entityHandler} 处理数据包` : "")
      : `空指针发生在 ${handler} 处理 ${pkt} 时`;
    return {
      fault: "客户端收到实体数据包时找不到实体（空指针）",
      evidence: A([
        where,
        `：服务端发来一个实体的位置/属性/头部朝向数据包，但客户端里没有这个实体，取实体时拿到 null`,
        `，常见于实体被区块卸载或优化模组剔除后，数据包还在路上`,
      ]).join(""),
      steps: [
        "先把实体渲染剔除、区块优化类模组暂时移出 mods（名字里带 culling / 实体剔除 / 区块优化之类的），重启进游戏复现",
        `如果只在 ${mcNow} 的联机/服务器里出现，先在单人世界测试，判断是不是服务器端实体卸载与客户端不同步`,
        "把日志里出现的优化类模组（光影 / 渲染优化那类）换成互相兼容的组合，或暂时全部移除再逐个加回排查",
        "如果游戏仍然崩溃，请提供该日志和崩溃报告目录中的崩溃报告，附上完整的 mods 列表",
      ],
      notes: [
        "这是客户端网络层收到未知实体的数据包，属于实体同步/剔除不同步，不是显卡或内存问题",
        "报错里 Suspected Mods: Unknown 是正常的，原版包处理器本身没问题，问题在实体已经不在客户端了",
        "不要只看最后的 NullPointerException，往前翻有没有实体被剔除、区块卸载的日志",
      ],
    };
  }

  if (e.type === "class_cast") {
    const shortType = (s) => String(s || "").split(".").pop();
    const from = shortType(e.fromClass);
    const to = shortType(e.toClass);
    if (e.castMod) {
      const modVer = e.castModVer ? ` ${e.castModVer}` : "";
      const rawTarget = e.castTarget || "";
      if (!rawTarget || /^(?:minecraft|forge|neoforge|fabricloader)$/i.test(rawTarget)) {
        const mcVer = e.mcVersion || e.castTargetVer || "";
        return {
          fault: `${e.castMod} 调用处发生类型转换失败（把 ${from} 当成 ${to}）`,
          evidence: A([
            `ClassCastException: class ${e.fromClass} cannot be cast to class ${e.toClass}`,
            rawTarget === "minecraft" && e.castTargetVer ? `（日志标注两者都在 module minecraft@${e.castTargetVer}）` : "",
            e.castFrame ? `；报错栈帧在 ${e.castFrame}` : `；调用方是 ${e.castMod}${modVer}`,
          ]).join(""),
          steps: A([
            `把 ${e.castMod}${modVer} 更新或回退到与当前 Minecraft ${mcVer} 配套的版本，先排除它自身版本不匹配`,
            `检查同时安装的渲染/方块实体相关模组是否与 ${e.castMod} 版本配套，日志在渲染区块阶段触发时优先更新这些模组`,
            `仍然报错就暂时移除 ${e.castMod} 再启动，确认游戏能否正常进入世界`,
            "不要先改存档或 Java，类型转换发生在模组处理原版方块数据时",
          ]),
          notes: ["报错的两类都来自原版模块，说明是调用方按旧接口处理原版对象，不是缺前置"],
        };
      }
      const target = rawTarget;
      const isBlade = /slashblade/i.test(target);
      const targetName = isBlade ? "SlashBlade（拔刀剑）" : target;
      const shortTarget = isBlade ? "拔刀剑" : target;
      return {
        fault: `${e.castMod} 与 ${targetName} 的版本可能不兼容`,
        evidence: `当前 ${e.castMod}${modVer} 按旧版${shortTarget}的接口调用（把 ${from} 当成 ${to}），${targetName}${e.castTargetVer ? ` ${e.castTargetVer}` : ""} 已经改了接口`,
        steps: [
          `在 ${e.castMod} 的发布说明中核对支持的 ${targetName} 版本，同时确认两者支持当前 Minecraft 和模组加载器`,
          `去 ${e.castMod} 发布页核对它要求的${shortTarget}版本，装指定的那一版；或找支持当前${shortTarget}的 ${e.castMod}`,
          `找不到配套版本就删 ${e.castMod}：它只是${shortTarget}的兼容补丁，删了本体还能用`,
        ],
        notes: [
          "这是两个模组版本对不上，不是 Java、内存或手机问题",
          `删掉 ${e.castMod} 一般不影响${shortTarget}本体，只是少一些兼容功能；日志后面其它报错多半是连带`,
        ],
      };
    }
    if (e.selfCastOwner) {
      const modTxt = e.selfCastMod
        ? `${e.selfCastName ? `${e.selfCastName}（${e.selfCastMod}）` : e.selfCastMod}${e.selfCastVer ? ` ${e.selfCastVer}` : ""}`
        : `日志里 ${e.selfCastOwner}.* 包的模组`;
      const frameTxt = e.selfCastFrame && e.selfCastFrame.length ? e.selfCastFrame[0] : e.selfCastOwner;
      return {
        fault: `${modTxt} 的 mixin 没生效，进游戏后把自己定义的接口当成原版类的接口用，崩溃了`,
        evidence: A([
          `日志原文：java.lang.ClassCastException: ${e.fromClass} cannot be cast to ${e.toClass}`,
          `；栈帧 ${frameTxt} 把这个对象强转成 ${e.selfCastOwner} 包里自己定义的接口 ${to}`,
          `，${from} 并不是这个接口的实现类——说明模组自己的 mixin 没有把接口织入 ${from}（混入没加载 / 目标类没匹配上）`,
        ]).join(""),
        steps: A([
          `把 ${modTxt} 换成与当前 Minecraft ${e.mcVersion || e.gameVersion || ""} 对应的正式版（版本下错、下载不全或混入了旧版都会让 mixin 加载失败）`.replace(/Minecraft\s+对应/, "Minecraft 对应"),
          "同目录里如果同时放了多个版本的同一个模组 jar，只保留一个",
          "仍报同样错误就删掉这个模组，用副本实例验证游戏能否正常进世界",
          "不要去改模组 jar 里的类或版本号，混入失效改配置也救不回来",
        ]),
        notes: [
          "这是模组自身的混入（mixin）没加载成功，不是 Java、内存或显卡问题",
          "游戏在进世界后触发 tick 事件时崩溃，日志后面其它报错多半是连带",
        ],
      };
    }
    return {
      fault: "模组接口可能不兼容（类型转换失败）",
      evidence: `${from} 无法转换成 ${to}：调用方按旧接口使用，另一方已经换了类型`,
      steps: [
        "看堆栈里被转换的两个类分别来自哪个模组（同段 TRANSFORMER / jar 名）",
        "把这两个模组一起更新到同一 Minecraft 版本的配套版本，别只升一个",
        "仍报同样错误就删掉兼容补丁那个，保留被调用的本体模组",
      ],
      notes: ["这不是 Java 或内存问题，是模组接口版本不匹配"],
    };
  }

  if (e.type === "classtweaker_namespace") {
    const mod = e.ctModName ? `${e.ctModName}（${e.ctMod}）` : e.ctMod || "相关模组";
    return {
      fault: `模组 classTweaker 命名空间与当前游戏不匹配（${e.ctMod || "未知模组"}）`,
      evidence: A([
        `ClassTweakerFormatException: line ${e.ctLine || "1"}: Namespace (${e.ctNamespace || "intermediary"}) does not match current runtime namespace (${e.ctRuntimeNamespace || "official"})`,
        `，读取 ${mod} 的 classTweaker 文件时失败`,
        e.ctModVersion || e.ctJar ? `；这个模组是 ${e.ctModVersion || "?"}（${e.ctJar || "?"}）` : "",
        e.mcVersion ? `，当前游戏是 Minecraft ${e.mcVersion}` : "",
      ]).join(""),
      steps: A([
        `把 ${e.ctMod || "这个模组"} 换成适配当前 Minecraft 的版本；文件名带 1.21.1 的通常不能用于 26.x`,
        "连带升级同作者/同系列的前置（sodium、lib 等），版本要同一个 MC 分支",
        "不要只删 classTweaker 或整个 sodium，多数情况下换新版即可",
        "更新后仍报同样错误，就逐个回退最近更新的模组确认来源",
      ]),
      notes: ["这是模组版本与游戏版本不配套，不是 Java 或内存问题"],
    };
  }

  if (e.type === "mixin_compat_java") {
    const guess = Number(e.compatLevel) >= 21 ? "Java 25" : `Java ${e.compatLevel}`;
    return {
      fault: `Mixin 兼容级别 JAVA_${e.compatLevel} 无法启用（当前 Java / ASM 太旧）`,
      evidence: `IllegalArgumentException: The requested compatibility level JAVA_${e.compatLevel} could not be set；Level is not supported by the active JRE or ASM version（当前 Java ${e.javaVersion}、ASM ${e.asmVersion}）`,
      steps: A([
        `把实例 Java 换成 ${e.javaVersion && Number(e.javaVersion.split(".")[0]) >= Number(e.compatLevel) ? "更新的版本" : guess}，至少能支持 class file ${e.compatLevel}`,
        e.logHasForgeWord && e.logHasNeoForge
          ? "同时把 Fabric Loader / NeoForge 更新到最新，旧 Loader 自带的 ASM 也不认新版本"
          : e.logHasForgeWord
            ? "同时把 Forge 更新到最新，旧 Loader 自带的 ASM 也不认新版本"
            : e.logHasFabricLoader
              ? "同时把 Fabric Loader 更新到最新，旧 Loader 自带的 ASM 也不认新版本"
              : "同时把加载器更新到最新，旧 Loader 自带的 ASM 也不认新版本",
        "不支持换 Java 的设备就退回支持当前 Java 的游戏版本",
        "不要先移除模组：报错发生在 Mixin 初始化，与模组内容无关",
      ]),
      notes: [
        `class file ${e.compatLevel} 高于当前运行的 Java ${e.javaVersion}，Mixin 无法设置转换级别`,
        "如果 Java 已经够新还报同一句，就是 Loader / ASM 太旧，先升级 Loader",
      ],
    };
  }

  if (e.type === "java_too_new") {
    const javaFor = (v) => (v >= 49 ? v - 44 : null);
    const need = javaFor(e.classMajor);
    const target = e.mixinTarget ? `Mixin 转换 ${e.mixinTarget} 失败` : "Mixin 转换失败";
    return {
      fault: `Java 版本过高（Mixin / ASM 读不懂 class file ${e.classMajor}）`,
      evidence: A([
        `${target}：Unsupported class file major version ${e.classMajor}`,
        need ? `；class file ${e.classMajor} 对应 Java ${need}，当前 Mixin 的 ASM 版本还不支持` : "",
        e.javaVersion ? `（日志里 Java 版本为 ${e.javaVersion}）` : "",
      ]).join(""),
      steps: A([
        `${e.javaVersion ? `日志里当前 Java 是 ${e.javaVersion}，` : ""}在启动器里把该实例的 Java 换成这个游戏和加载器要求的 LTS 版本（常见 17 或 21），不要继续用日志里的新 Java`,
        `升级 ${e.loaderName || "加载器"} 到支持新 Java 的版本后可以再试，但不保证所有模组都跟得上`,
        "更换完成后启动游戏；这次崩溃发生在 Mixin 转换原版类，不用改模组配置",
      ]),
      notes: [
        "不是 Java 太低，恰恰是 Java 太新：Mixin 自带的 ASM 还不认识这个版本的 class 文件",
        "先核对 Java 版本，暂时无需修改模组或配置文件",
      ],
    };
  }

  if (e.type === "class_version") {
    const javaFor = (v) => (v >= 49 ? v - 44 : null);
    const need = javaFor(e.requiredClass);
    const cur = javaFor(e.currentClass);
    const reqTxt = e.requiredClass && !e.requiredClassMasked ? `（class file ${e.requiredClass}）` : "";
    return {
      fault: need ? `Java 版本过低（需要 Java ${need}）` : "Java 版本过低",
      evidence: need
        ? `游戏/模组用 Java ${need} 编译${reqTxt}，当前 Java ${cur || "版本太低"} 只支持到 class file ${e.currentClass}`
        : `当前 Java 只支持到 class file ${e.currentClass}，低于游戏/模组需要的 class 版本`,
      steps: need
        ? [
            `在 FCL 版本设置里把 Java 换成 Java ${need}`,
            `列表里没有 Java ${need} 的话，先下载/导入再启动`,
          ]
        : ["在 FCL 版本设置里切换到更高的 Java 版本后重新启动"],
    };
  }

  if (e.type === "file_locked") {
    const file = e.file || "对应的配置文件";
    return {
      fault: "配置文件被占用，无法写入",
      evidence: `写入 ${file} 时失败：另一个程序正在使用此文件`,
      steps: [
        "关闭其它正在运行的游戏/启动器实例，以及同步盘、杀毒软件对该目录的占用",
        `如果仍然失败，请备份后删除 ${file}，让游戏重新生成`,
      ],
    };
  }

  if (e.type === "missing_mixinbooter") {
    const cmName = e.coremodMod || "前置 coremod";
    const cmVer = e.coremodVer ? ` ${e.coremodVer}` : "";
    const fw = e.loaderLabel || "Forge";
    return {
      fault: `缺少 ${cmName} 前置`,
      evidence: `${fw} 加载 coremod 时找不到 ${e.coremodClass || cmName} 这个类`,
      steps: [
        `下载与当前 Minecraft 和 ${fw} 版本匹配的 ${cmName}${cmVer}，放进 mods 文件夹`,
        `删除重复的 ${cmName} 或它的旧版启动引导模组，只保留一个版本`,
        `整合包 / 重启动器实例要确认 ${cmName} 与当前 ${fw} 构建匹配，再重新启动游戏`,
      ],
    };
  }

  if (e.type === "fence_object") {
    return {
      fault: "渲染同步对象创建失败（Failed to create fence object）",
      evidence: A([
        e.fenceMod ? `渲染线程在 ${e.fenceMod} 的 postRender 回调里创建 fence 时抛出 RuntimeException` : "渲染线程创建 fence 同步对象时抛出 RuntimeException",
        e.angleVulkan ? "；日志里同时出现 ANGLE Vulkan error，说明渲染后端/驱动没能建出同步对象" : "；通常是渲染器/驱动不支持或显存状态异常",
      ]).join(""),
      steps: [
        e.logHasMobileGlues
          ? "在启动器里换渲染器（MobileGlues 与 Zink/系统 GL 互换），换完重启"
          : "在启动器里换渲染器（Zink 与系统 GL 互换），换完重启",
        "把渲染距离/画质调低，关闭光影再进世界",
        "更新启动器和渲染优化模组（如 sodium），别混用不同版本",
        "如果仍然失败，请清掉该版本的渲染缓存或换一个启动器渲染后端",
      ],
      notes: ["这是渲染后端问题，不是存档或模组数据损坏"],
    };
  }

  if (e.type === "renderer_plugin") {
    const api = e.pluginApi || "fabric-renderer-api";
    const apiVer = e.pluginApiVer ? ` ${e.pluginApiVer}` : "";
    const iris = e.pluginIris || "";
    const irisVer = iris && e.pluginIrisVer ? ` ${e.pluginIrisVer}` : "";
    const call = e.pluginCallClass ? ` → ${e.pluginCallClass}` : "";
    return {
      fault: iris
        ? `Fabric Renderer API 的渲染插件尚未注册就被取用（与 ${iris} 的版本/加载顺序有关）`
        : "Fabric Renderer API 的渲染插件尚未注册就被取用（渲染模组版本/加载顺序问题）",
      evidence: A([
        `java.lang.UnsupportedOperationException: ${e.pluginMessage || "Attempted to retrieve active rendering plug-in before one was registered."}`,
        `；调用链是 RendererManager.getRenderer → Renderer.get${call}`,
        `；日志里相关版本：${api}${apiVer}${iris ? `、${iris}${irisVer}` : ""}`,
      ]).join(""),
      steps: A([
        iris
          ? `先把 ${iris} 移出 mods 或换成与当前 Minecraft、${api} 匹配的版本，重启看能否进入游戏`
          : `先把最近安装的渲染 / 光影模组移出 mods，重启看能否进入游戏`,
        `确认 ${api}${apiVer} 与当前 Minecraft 和加载器版本匹配：重新下载完整 jar 覆盖旧文件，别只换其中一个渲染模组`,
        "日志里若还有其它渲染优化 / 光影模组，把它们更新到同一批兼容版本；不确定就全部移出，再一个个加回定位",
        `如果仍然崩溃，附完整日志和崩溃报告，重点说明 ${api}${iris ? ` 与 ${iris}` : ""} 的版本组合`,
      ]),
      notes: [
        "这是渲染插件注册顺序或版本不匹配，不是缺前置，也不是 Java 版本问题",
      ],
    };
  }

  if (e.type === "stack_overflow") {
    const cyc = e.soCycle && e.soCycle.length ? e.soCycle.join(" ↔ ") : "";
    const msg = e.soMessage ? `：${e.soMessage}` : "";
    const raw = e.soRaw || "java.lang.StackOverflowError";
    return {
      fault: "栈溢出（StackOverflowError）",
      evidence: A([
        `日志出现 ${raw}${msg}`,
        cyc ? `；调用栈反复在 ${cyc} 之间递归，直到栈空间耗尽` : e.soTop ? `；栈顶是 ${e.soTop}` : "",
        e.soMod ? `；递归栈里点名的模组：${e.soMod}` : "",
        e.soCoremod ? `；前面还有 coremod ${e.soCoremod} 的转换报错` : "",
      ]).join(""),
      steps: A([
        e.soMod
          ? `先更新或移除日志栈里的 ${e.soMod}，重启再试`
          : cyc
            ? `把 mods 里的模组先移出一半再启动，用二分法找出引发无限递归的模组：堆栈反复卡在 ${cyc}，常见是模组的 Mixin/coremod 把这段原版逻辑改成了无限递归`
            : "把 mods 里的模组先移出一半再启动，用二分法找出引发无限递归的模组",
        e.soCoremod
          ? `日志前面有 coremod ${e.soCoremod} 的转换报错：确认 ${loadersLabel(e)} 与 Minecraft 版本匹配，并移除最近加入的 coremod`
          : "确认所有模组的 Minecraft 版本与加载器一致，移除旧版 Mixin/coremod 兼容补丁",
        cyc
          ? `仍报 ${cyc} 递归就校验并重装当前游戏版本与 ${loadersLabel(e)}，再逐个把模组加回`
          : "仍报栈溢出就校验并重装当前游戏版本与加载器，再逐个把模组加回",
      ]),
      notes: ["栈溢出不是内存不足，调大 -Xmx 解决不了"],
    };
  }

  if (e.type === "gl_framebuffer") {
    if (e.glFbIncomplete) {
      const r = String(e.renderer || "").toLowerCase();
      const hint = e.rendererHint || "";
      const isMG = e.mobileGlues || /mobileglues|sfpew/i.test(hint);
      const isKW = /krypton|\bkw\b/.test(r) || /krypton/i.test(hint);
      const other = isMG ? "Krypton Wrapper（KW）" : isKW ? "MobileGlues（MG）" : "另一个渲染器（KW / MG / Zink）";
      return {
        fault: "启动时建帧缓冲失败，渲染器没能创建画面缓冲（GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT）",
        evidence: A([
          `日志原文：${e.glFbIncomplete ? "java.lang.RuntimeException: GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT" : ""}`,
          e.fbDesc ? `，崩溃阶段是 Description: ${e.fbDesc}` : "",
          e.backendApi ? `；渲染后端：${e.backendApi}` : "",
          e.fbGlDebug && e.fbGlDebug.length
            ? `；同一时段 GL 还报了：${e.fbGlDebug.join(" / ")}`
            : "",
          e.fbCallerVanilla
            ? e.fbHasMainTarget
              ? "；报错位置在原版 MainTarget / RenderTarget 初始化，不是相关模组主动调用"
              : "；报错位置在原版 RenderTarget 初始化，不是相关模组主动调用"
            : "",
        ]).join(""),
        steps: A([
          `先把渲染器换成${other}再启动：FCL 里长按实例的“启动”，在渲染器里改选`,
          e.backendApi ? `如果换过渲染器还报同样的错，到启动器的渲染器设置里关掉它的扩展/自定义后端，让 Backend API 恢复成默认的 GL 路径` : "如果换过渲染器还报同样的错，到启动器的渲染器设置里关掉扩展项",
          "同时把渲染距离先调到 8 区块、关闭光影，排除显存不够导致的附件创建失败",
          "改完还崩溃的话，更新 FCL 与渲染器插件，并把这份日志反馈给渲染器作者（日志里有 GL 格式不合法的报错）",
        ]),
        notes: [
          "报错发生在进主菜单之前，通常和模组无关，先别删 mods；换渲染器是最快能验证的办法",
        ],
      };
    }
    const r = String(e.renderer || "").toLowerCase();
    const first = /krypton/.test(r)
      ? (e.logHasMobileGlues
        ? "把渲染器从 Krypton 换成 MobileGlues（MG），重启后再试"
        : "把渲染器从 Krypton 换成另一个渲染器（MG / Zink），重启后再试")
      : "换一个渲染器后重试（Krypton / MG）";
    const glRaw = e.glRaw || "GL_FRAMEBUFFER_UNSUPPORTED";
    return {
      fault: e.glStatus ? `帧缓冲不支持（glCheckFramebufferStatus 返回 ${e.glStatus}）` : "帧缓冲不支持（GL_FRAMEBUFFER_UNSUPPORTED）",
      evidence: e.glCaller
        ? `${e.glCaller}${e.glMod ? `（模组 ${e.glMod}）` : ""} 请求模板缓冲时，渲染器创建帧缓冲失败（${glRaw}）`
        : `模组要求带模板缓冲的帧缓冲，渲染器不支持（${glRaw}）`,
      steps: A([
        first,
        e.glMod ? `更新 ${e.glMod} 到与当前 Minecraft 和渲染器匹配的版本` : "更新触发崩溃的模组",
        e.glMod ? `不需要 ${e.glMod} 的话，移除它` : "如果仍然崩溃，请移除最近安装的渲染类模组",
      ]),
    };
  }

  if (e.exitCode === 137 || id === "exit-code-137") {
    return {
      fault: "游戏进程被系统杀死",
      evidence: "退出码 137，通常是内存不足触发 OOM Killer",
      steps: [
        "把最大内存调低，给系统留 1～2G；-Xmx 不是越大越好",
        "移动端关闭后台应用、清理缓存，确认剩余存储充足",
        "降低渲染距离和模拟距离，再启动",
      ],
    };
  }

  if (e.exitCode === 139 || id === "exit-code-139" || id === "sigsegv-sigabrt") {
    return {
      fault: "原生崩溃 / 段错误",
      evidence: "退出码 139 或 SIGSEGV/SIGABRT",
      steps: [
        e.logHasMobileGlues
          ? `换渲染器：Krypton → MobileGlues → Zink → LTW`
          : `换渲染器：Zink → LTW → 其它渲染器`,
        "关闭光影，降低渲染距离到 8 区块以下",
        e.mobile
          ? "更新 FCL 和渲染器插件，并检查 Android 系统更新"
          : "更新启动器、渲染器插件和显卡驱动",
        "如果仍然崩溃，再逐个移除最近安装的模组",
      ],
    };
  }

  if (e.exitCode === 6 || id === "exit-code-6") {
    const r = String(e.renderer || "").toLowerCase();
    let first;
    if (/krypton|kw/.test(r)) first = "当前是 Krypton Wrapper（KW），换成 MobileGlues（MG）后重启：FCL 长按“启动”选择 MobileGlues";
    else if (/mobileglues|\bmg\b/.test(r)) first = "渲染器是 MobileGlues。关闭其所有扩展，按 SoC 调整 ANGLE 后端；如果仍然崩溃，切换至 Zink";
    else if (/zink/.test(r)) first = "当前是 Zink：换成 MG（光影和兼容性优先），或检查 Mesa/Turnip 驱动";
    else if (/holy|virgl|angle|vgpu/.test(r)) first = "渲染器已不推荐，换成 MG 或 KW";
    else first = "优先换渲染器：KW → MG → Zink → LTW";
    return {
      fault: "移动端退出码 6（渲染器/原生库初始化失败）",
      evidence: A([
        e.renderer ? `渲染器：${e.renderer}` : "退出码 6，通常没有 Java 异常栈",
        e.stage ? `；日志最后记录的阶段：${e.stage}` : "",
        e.shaderMissing ? `；同时出现 ${e.shaderMissing}` : "",
      ]).join(""),
      steps: [
        first,
        "先关闭光影和 shaderpacks；MG 用户关闭所有扩展",
        "如果关闭光影后仍出现退出码 6，请使用文件管理器打开 .minecraft/shaderpacks，把启用的光影移出该目录或删除，再重新启动游戏",
        e.flywheel
          ? "日志里出现 Flywheel（飞轮）：更新到匹配版本，如果仍然崩溃，请暂时移除它"
          : `如果仍出现退出码 6，再检查日志里的渲染 / 优化类模组${e.renderMods && e.renderMods.length ? `：${e.renderMods.join("、")}` : "（看模组列表里名字带 shader / sodium / iris / optifine 之类的）"}`,
        "Exynos / 麒麟 / 紫光展锐启用 ANGLE 后端；骁龙保持禁用",
        "更新 FCL 和渲染器插件；清理渲染器缓存",
        "如果同时有 SIGSEGV，按原生崩溃页处理（换渲染器顺序相同）",
      ],
    };
  }

  // 按文章兜底
  const fallback = {
    vulkan: ["在启动器里把图形后端切到 OpenGL", "关闭光影和 Vulkan 相关模组再启动", "桌面端更新显卡驱动；手机端更新系统版本，不能单独换 GPU 驱动"],
    gpudevicelossexception: ["把图形后端切到 OpenGL 后重启", "关闭光影、降低渲染距离", "如果游戏仍然崩溃，尝试切换至 MobileGlues 或 Zink 渲染器"],
    "npe-render": [
      "从堆栈找第一个非原版帧（TRANSFORMER/<模组>@ 或 jar 名），先更新那个模组",
      "关闭光影和优化模组逐个排查，别一次删一批",
      "如果游戏仍然崩溃，请将完整堆栈提交到对应模组的 GitHub Issues 页面",
    ],
    "no-class-def-sdl-lwjgl": [
      "把 FCL 更新到最新版，不要用旧版启动 26.2 及以后版本",
      "更新后重新启动该版本，让启动器重新下载 LWJGL 和 natives",
      "如果仍然失败，请在 FCL 中删除该版本后重新安装，让启动器重新生成 libraries",
    ],
    "mod-dependency-missing": [
      "搜日志里的 requires / which is missing，按点名的前置和版本去装",
      e.logHasModsToml ? "前置已装就核对版本区间，别只改 mods.toml" : "前置已装就核对版本区间，别只改配置文件",
      "不需要依赖它的模组就移除，别留着半套依赖",
    ],
    "hs-err-access-violation": [
      "看 Problematic frame 里的 dll/so 属于哪个模组，先更新或移除它",
      "检查 Java 版本与架构（32/64 位、arm64/x86_64）是否和实例一致",
      e.logHasLatestLog
        ? "如果游戏仍然崩溃，请附上 hs_err 日志和完整的 latest.log 反馈"
        : "如果游戏仍然崩溃，请附上 hs_err 日志和完整的启动日志反馈",
    ],
  }[id];

  if (fallback && e.mobile && (id === "vulkan" || id === "gpudevicelossexception")) {
    fallback[0] = "检查系统更新和渲染器兼容性，可换用设备支持的渲染器测试";
  }

  if (id === "stitcher-texture-too-large") {
    return {
      fault: "材质图集过大（StitcherException: Unable to fit）",
      evidence: "高分辨率材质无法拼进一张图集，游戏在加载材质时退出",
      steps: [
        "先把 resourcepacks 里的高分辨率材质包移出，只留原版材质启动",
        "能进游戏后逐个加回，找出撑爆图集的那个包",
        "把该材质包换成与当前 Minecraft 版本对应的版本，或降低分辨率",
      ],
    };
  }

  if (id === "mod-loading-failed" || /Forge \/ NeoForge/.test(String(fault.title || ""))) {
    const loader = e.loaderName || "模组加载器";
    return {
      fault: `${loader} 模组加载失败（依赖缺失或版本不匹配）`,
      evidence: "日志没有给出更具体的模组名或异常；先看同篇日志里的 Failure message 或 Caused by",
      steps: [
        "打开完整崩溃报告，搜 Failure message、Missing or unsupported、Caused by 三段",
        "按日志点名的模组先更新或移除；缺前置就补前置，别先删一大批",
        "确认所有模组对应同一个 Minecraft 版本，Forge 与 Fabric 模组不能混装",
        e.logHasCrashReports
          ? (e.logHasLatestLog
            ? "仍看不出就附完整 latest.log / crash-report，不要只发最后几行"
            : "仍看不出就附完整启动日志 / crash-report，不要只发最后几行")
          : (e.logHasLatestLog
            ? "仍看不出就附完整 latest.log，不要只发最后几行"
            : "仍看不出就附完整启动日志，不要只发最后几行"),
      ],
    };
  }

  if (fallback) {
    return {
      fault: fault.title,
      evidence: summarizeEvidence(id, e.evidence) || fault.title,
      steps: fallback,
      notes: id === "no-class-def-sdl-lwjgl"
        ? ["不要手动复制 libraries 里的 LWJGL，也不要混用不同启动器的运行库"]
        : undefined,
    };
  }

  const quick = Array.isArray(fault && fault.quickSteps) ? fault.quickSteps.filter(Boolean) : [];
  if (quick.length) {
    return { fault: fault.title, evidence: summarizeEvidence(id, e.evidence) || fault.title, steps: quick.slice(0, 4) };
  }

  return {
    fault: fault.title,
    evidence: summarizeEvidence(id, e.evidence) || "日志没有提供更具体的异常信息",
    steps: [
      "查看崩溃报告中的异常栈，沿 Caused by 查找底层异常及相关模组",
      "结合异常发生前的日志，对照对应错误页排查",
      e.logHasLatestLog
        ? "若日志不完整，请重新导出 latest.log 和同一时间的崩溃报告"
        : "若日志不完整，请重新导出完整启动日志和同一时间的崩溃报告",
    ],
  };
}

/** 步骤只留动作：以“不要/别”开头的提醒和“无效/没意义”类结论统一进注意事项 */
export function buildSolution(fault, entities) {
  let sol = buildSolutionRaw(fault, entities);
  if (!sol) return sol;
  const e = entities || {};
  if (e.netBindError && !/BindException|Permission denied/.test(String(sol.evidence || ""))) {
    const extra = `${sol.evidence ? "；" : ""}日志还出现 ${e.netBindError}（本地端口 / 联网权限被系统拒绝）`;
    sol = { ...sol, evidence: `${sol.evidence || ""}${extra}`.replace(/^；/, "") };
  }
  const moved = [];
  const steps = (sol.steps || []).filter((step) => {
    const t = String(step || "").trim();
    if (!t) return false;
    if (/^(?:不要|别)/.test(t) || /(?:通常无效|通常也没用|没意义|不会回档)/.test(t)) {
      moved.push(t);
      return false;
    }
    return true;
  });
  if (!moved.length) return sol;
  return { ...sol, steps, notes: A([...(sol.notes || []), ...moved]) };
}
