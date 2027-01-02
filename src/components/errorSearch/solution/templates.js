/**
 * 解决方案模板渲染器。
 * 输入是结构化实体 + 最终页面，输出短文案与可执行步骤。
 */

import { summarizeEvidence } from "../evidence.js";
import { getFact } from "../factInterface.js";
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
const unresolvedDeps = (rows) => (rows || []).filter((x) => x.relation !== "requires" || x.actual === "[MISSING]" || rangePosition(x.range, x.actual) !== "in");
const maskedVersion = (v) => /\*\.\*|\{[A-Z][A-Z0-9_]*\}|日志里被(?:遮挡|脱敏)|redacted/i.test(String(v || ""));
const visibleVersion = (v) => maskedVersion(v) ? "日志里被遮挡的版本" : cleanVersion(v);
const visibleRequirement = (range) => maskedVersion(range) ? "日志里版本号被遮挡（已脱敏），按该模组发布页要求选择" : range;
function naturalRequirement(range) {
  const text = String(range || "").trim();
  const exact = text.match(/^\[\s*([^,()[\]]+)\s*,\s*([^,()[\]]+)\s*\]$/);
  if (exact && exact[1].trim() === exact[2].trim()) return `等于 ${cleanVersion(exact[1])}`;
  return formatRange(text);
}

// 多条要求指向同一环境组件时，保留可证明的最强下界或共同精确版本，避免重复路线。
function summarizeConstraints(ranges) {
  const unique = Array.from(new Set((ranges || []).filter(Boolean)));
  const allows = (range, version) => {
    const text = range.replace(/\s*版本$/, "").trim();
    if (text === version) return true;
    const between = text.match(/^从\s*([\w.+-]+?)-?\s*[（(]含[）)]\s*到\s*([\w.+-]+?)-?\s*[（(]不含[）)]/);
    if (between) return cmpVersion(versionNums(version) || [], versionNums(between[1]) || []) >= 0
      && cmpVersion(versionNums(version) || [], versionNums(between[2]) || []) < 0;
    return rangePosition(text, version) === "in";
  };
  const exact = unique.map((range) => range.replace(/\s*版本$/, ""))
    .find((range) => /^[\w.+-]+$/.test(range) && /\d/.test(range)
      && unique.every((other) => allows(other, range)));
  if (exact) return exact;
  if (unique.every((range) => /^(?:>=|(?:大于等于|至少)\s*|[\w.+-]+\s*(?:及以上|或更高))/.test(range))) {
    const lower = unique.map((range) => range.match(/(?:>=|大于等于|至少)\s*([\w.+-]+)/)?.[1]
      || range.match(/^([\w.+-]+)\s*(?:及以上|或更高)/)?.[1]).filter(Boolean)
      .sort((a, b) => cmpVersion(versionNums(a) || [], versionNums(b) || [])).pop();
    if (lower) return `>=${lower}`;
  }
  return unique.join("、");
}

// 模板里点到配置文件文件时，只点名日志里真正出现过的那个；都没出现就用通用说法
function metaFilesLabel(e) {
  const parts = A([
    getFact(e, "logHasModsToml", false) ? "mods.toml" : "",
    getFact(e, "logHasFabricModJson", false) ? "fabric.mod.json" : "",
  ]);
  return parts.length ? parts.join(" / ") : "配置文件";
}

// 启动器品牌只从日志已抽取的版本字段或实例路径识别，未知时不写死品牌。
function launcherLabel(e) {
  const hint = `${e.fclVersionCode || ""} ${e.hsErrPath || ""} ${e.gamePath || ""}`;
  if (e.fclVersionCode || /com\.tungsten\.fcl|(?:^|\/)FCL(?:\/|$)/i.test(hint)) return "FCL";
  if (/com\.movtery\.zalith|ZALITH_VERSION_CODE/i.test(hint)) return "Zalith";
  if (/pojav|PojavLauncher/i.test(hint)) return "PojavLauncher";
  return "当前启动器";
}

// 模板里点到“加载器”时，只点名日志里真正出现过的加载器；都没出现就用通用说法
function loadersLabel(e) {
  if (e.loaderName) return e.loaderName;
  const parts = A([
    getFact(e, "logHasNeoForge", false) ? "NeoForge" : "",
    getFact(e, "logHasForgeWord", false) && !getFact(e, "logHasNeoForge", false) ? "Forge" : "",
    getFact(e, "logHasFabricLoader", false) ? "Fabric" : "",
  ]);
  return parts.length ? parts.join(" / ") : "当前加载器";
}

// 方法描述符太长（带完整类型签名），文案里只保留 方法名(...)
function shortSig(sig) {
  const s = String(sig || "");
  const i = s.indexOf("(");
  return i > 0 ? `${s.slice(0, i)}(…)` : s;
}

// 仅引用日志明确说出的 refmap 文件名，不把“使用 refmap”改写成“未加载 refmap”。
function refmapLabel(e) {
  return String(e.mixinDetail || "").match(/Using\s+refmap\s+([^\s,]+)/i)?.[1] || e.refmap || "";
}

// 同一前置被多个模组要求时合并成一个可安装区间，避免让用户依次安装互斥版本。
function mergeMissingDependencies(rows) {
  const groups = [];
  for (const row of rows || []) {
    const hit = groups.find((g) => g.id === row.dep);
    if (!hit) {
      groups.push({ id: row.dep, range: row.range || "", reqs: [row.mod], bounds: rangeBounds(row.range) });
      continue;
    }
    if (!hit.reqs.includes(row.mod)) hit.reqs.push(row.mod);
    const bounds = rangeBounds(row.range);
    if (hit.bounds && bounds) {
      const loCmp = bounds.lo && hit.bounds.lo ? cmpVersion(versionNums(bounds.lo) || [], versionNums(hit.bounds.lo) || []) : 0;
      const hiCmp = bounds.hi && hit.bounds.hi ? cmpVersion(versionNums(bounds.hi) || [], versionNums(hit.bounds.hi) || []) : 0;
      if (bounds.lo && (!hit.bounds.lo || loCmp > 0 || (loCmp === 0 && bounds.lo.length > hit.bounds.lo.length))) hit.bounds.lo = bounds.lo;
      if (bounds.hi && (!hit.bounds.hi || hiCmp < 0 || (hiCmp === 0 && bounds.hi.length < hit.bounds.hi.length))) hit.bounds.hi = bounds.hi;
      hit.range = `[${hit.bounds.lo || ""},${hit.bounds.hi ? `${hit.bounds.hi})` : ")"}`;
    } else {
      hit.unmerged = hit.unmerged || [];
      hit.unmerged.push(row.range || "任意版本");
    }
  }
  return groups;
}

function rangeBounds(range) {
  const s = String(range || "").trim();
  if (!s || s === "任意版本") return { lo: "", hi: "" };
  const m = s.match(/^[[(]\s*([^,)\]]*)\s*,\s*([^)\]]*)\s*[)\]]$/);
  if (!m) {
    const single = s.match(/^[[(]\s*(?:>=|>)\s*([^,)\]]+)\s*[)\]]$/)
      || s.match(/^(?:>=|>)\s*([\w.+-]+)/);
    const natural = s.match(/(\d+(?:\.\d+)*(?:[-+][\w.]+)?)\s*(?:及以上|或更高)/)
      || s.match(/(?:大于等于|至少)\s*(\d+(?:\.\d+)*(?:[-+][\w.]+)?)/);
    return single || natural ? { lo: (single || natural)[1], hi: "" } : null;
  }
  return { lo: (m[1] || "").trim(), hi: (m[2] || "").trim() };
}

function renderConflictRoutes(e) {
  const edges = (e.secondaryModIncompatibilities || []).map((c) => [c.a, c.b]).filter((x) => x[0] && x[1]);
  const nodes = Array.from(new Set(edges.flat()));
  const center = nodes.length >= 3 ? nodes.find((id) => nodes.every((other) => other === id
    || edges.some(([a, b]) => (a === id && b === other) || (b === id && a === other)))) : "";
  return center ? { center, others: nodes.filter((x) => x !== center) } : null;
}

function buildSolutionRaw(fault, entities) {
  const e = entities || {};
  const id = fault.id;

  // 没有最终异常/崩溃证据时，页面候选只能算线索，不能据页面标题虚构故障与动作。
  if (id === 'unknown' && !e.type && !e.suspectPage && !e.fdsanRaw) {
    return {
      fault: '日志证据不足，暂不能确认故障原因',
      evidence: e.finalEvidence?.raw || '日志未记录足以确认根因的最终异常、崩溃报告或失败退出码',
      steps: ['重新导出完整启动日志，保留退出前的错误、加载器提示和退出状态', '核对是否手动停止游戏、日志被截断或启动器仍在运行', '若再次复现，附上同一时间的 latest.log 与 crash-reports，不要只保留最后几行'],
      notes: ['当前状态与根因均未确认；未据规则候选推断具体文件、模组、退出码或信号'],
    };
  }

  if (e.lifecycleRegistrationFailure || (e.warningOnly && (e.registrationMod || e.lifecycleDetail))) {
    const mod = e.registrationMod || "涉及模组";
    return {
      fault: `已启动，但 ${mod} 在进世界后的注册或生命周期阶段发生故障`,
      evidence: A([
        e.lifecycleDetail || "日志记录注册或生命周期事件失败",
        e.lifecycleEvent ? `；失败事件：${e.lifecycleEvent}` : "",
        e.lifecycleErrorCount ? `；事件共报告 ${e.lifecycleErrorCount} 个错误` : "",
        "；日志已确认进入世界，启动状态保持正常，但相关功能可能未正确注册或初始化",
      ]).join(""),
      steps: [
        `备份存档后，在测试副本中暂时移出 ${mod} 或它新增的重复资源，再进入同一世界验证`,
        "检查报错涉及的注册表条目、资源键和重复数据包内容，只保留一份有效注册",
        `更新 ${mod} 到支持当前 Minecraft 与加载器的构建，确认相关事件监听和设置能够重新执行`,
        "重新进入世界验证实体、方块、物品或配置是否恢复；若仍复现，保留完整注册错误栈反馈维护者",
      ],
      notes: ["这是启动后的注册/生命周期警告，不是进程崩溃；修复后应同时验证事件监听和模组设置恢复"],
    };
  }

  if (e.type === "loader_mod_incompatible" || e.dependencyLoaderMismatch) {
    const installed = e.installedLoaderMod || {};
    const active = e.dependencyLoaderMismatch?.activeLoader || e.loaderName || "当前加载器";
    const builtFor = e.dependencyLoaderMismatch?.installedAs || installed.loader || "其它加载器";
    return {
      fault: `${installed.name || e.modId || "请求方"} 所需的 ${installed.id || e.depId || "前置模组"} 已安装，但不适用于当前 ${active} 实例`,
      evidence: A([
        `${installed.name || installed.id || e.depId || "前置模组"}${installed.version ? ` ${visibleVersion(installed.version)}` : ""} 已在模组清单中，构建面向 ${builtFor}；当前实例由 ${active} 启动`,
        installed.jar ? `；对应文件 ${installed.jar}` : "",
        `；依赖检查把 ${installed.id || e.depId || "该前置"} 报成缺失，是加载器不可见，不等于文件未安装`,
      ]).join(""),
      steps: [
        `备份后移出面向 ${builtFor} 的 ${installed.jar || installed.name || installed.id || e.depId || "前置文件"}，再安装支持 ${active} 的同名或兼容替代构建`,
        `若该前置没有 ${active} 构建，暂时移出请求方 ${installed.requestedBy || e.modId || "涉及模组"}，不要安装任意版本继续混用`,
        "重新启动并确认加载器识别该前置及依赖检查通过",
      ].filter(Boolean),
      notes: ["已安装但加载器不匹配不能按未安装处理，也不能用任意版本修复；必须换用当前加载器体系的构建"],
    };
  }

  if (e.type === "missing_dep" && e.requiredDependencyRows?.length && !e.brokenMod && !e.depLoaderMissing && !e.mcMismatch?.length
    && !(e.dependencyIssues || []).some((x) => /^minecraft$/i.test(x.target) && x.actual !== "[MISSING]" && rangePosition(x.range, x.actual) !== "in")) {
    const allRows = [...e.requiredDependencyRows, ...(e.missingDepRows || [])];
    const rows = allRows.filter((r, i) => allRows.findIndex((x) => x.id === r.id && x.modId === r.modId && x.range === r.range) === i);
    const groups = mergeMissingDependencies(rows.map((r) => ({ dep: r.id, mod: r.modId, range: r.range })));
    const reqText = (r) => !r.range ? "Expected range 为空（已安装，不能判断版本高低）" : r.range === "*" ? "任意版本" : naturalRequirement(visibleRequirement(r.range));
    const requirementLabel = (g) => !g.range || g.range === "任意版本" || g.range === "*"
      ? "日志未给出可解析的具体版本范围，按该前置发布页选择当前 Minecraft 与加载器的配套构建"
      : naturalRequirement(visibleRequirement(g.range));
    return {
      fault: rows.some((r) => !r.missing) ? "必需依赖检查未通过（缺失或版本不符合要求）" : groups.length === 1 ? `缺少阻止启动的前置模组（${groups[0].id}）` : `缺少 ${groups.length} 个阻止启动的前置模组`,
      evidence: `Missing or unsupported mandatory dependencies：${rows.map((r) => `${r.modId} 需要 ${r.id} ${reqText(r) || (r.missing ? "请求方发布要求" : "Expected range 为空（已安装，但不能据此判断版本高低）")}，实际为 ${r.missing ? "未安装" : `已安装 ${r.actual}`}`).join("；")}`,
      steps: [
        ...groups.map((g) => {
          const installed = rows.filter((r) => r.id === g.id && !r.missing);
          if (!installed.length) return `安装一次与当前 Minecraft、加载器匹配的 ${g.id}，同时满足 ${g.reqs.join("、")} 的要求：${requirementLabel(g)}；同一前置只保留一个 jar`;
          return `处理已安装的 ${g.id} ${visibleVersion(installed[0].actual)}：${requirementLabel(g)}。按发布页换成满足全部请求方的具体构建，或改用支持当前 ${g.id} 的 ${g.reqs.join("、")} 构建；它并非未安装`;
        }),
        groups.length > 1 ? `按上述范围一次装齐：${groups.map((g) => g.id).join("、")}，同一前置只保留一个 jar` : "完成上述前置的安装或版本替换后重新启动，确认依赖检查通过",
        e.optionalDeps?.length ? `可选依赖建议另行处理：${e.optionalDeps.map((d) => `${d.requester} 请求 ${d.id} ${visibleRequirement(d.range)}`).join("；")}；它们不能代替上面的必需修复` : "",
      ].filter(Boolean),
      notes: ["必需依赖失败优先于同日志的可选依赖建议；同一依赖的多个请求已合并，不要依次安装互斥版本；[MISSING] 只说明未找到，不能断言已经装着"],
    };
  }

  // Forge/NeoForge 崩溃报告里的 Failure message 块：可能同时有缺失和版本不满足
  if (e.fmRows && e.fmRows.length && ["missing_dep", "version_mismatch", "game_jar_missing"].includes(e.type)) {
    const missing = e.fmRows.filter((r) => r.missing);
    const wrong = e.fmRows.filter((r) => !r.missing);
    const maskedVer = (r) => /\{MINECRAFT_(?:USERNAME|UUID)\}|\*/.test(String(r.range || "") + " " + String(r.actual || ""));
    const fmt = (r) => `${r.dep}${r.range ? ` ${formatRange(r.range)}` : "（任意版本）"}${maskedVer(r) ? "（日志里版本号被遮挡，已脱敏）" : ""}`;
    if (wrong.length) {
      const conflictRoutes = renderConflictRoutes(e);
      const depIds = Array.from(new Set(wrong.map((r) => r.dep)));
      const mcW = wrong.find((r) => /^minecraft$/i.test(r.dep));
      const mcPos = mcW ? rangePosition(mcW.range, mcW.actual) : "";
      const fixStep = mcW
        ? mcPos === "high"
          ? `Minecraft 当前是 ${mcW.actual}，比该模组支持的上限还新；降级到满足${formatRange(mcW.range)} 的版本，或换成支持 ${mcW.actual} 的模组构建`
          : mcPos === "low"
            ? `Minecraft 当前是 ${mcW.actual}，低于模组要求；升级到满足${formatRange(mcW.range)} 的版本，或换成支持 ${mcW.actual} 的模组构建`
            : `模组要求 ${formatRange(mcW.range)}，当前是 ${mcW.actual}；换成匹配这个区间的游戏或模组构建`
        : wrong.length === 1
          ? (() => {
              const r = wrong[0];
              const p = rangePosition(r.range, r.actual);
              if (p === "high") return `当前 ${r.dep} 是 ${cleanVersion(r.actual)}，比 ${r.mod} 支持的上限还新：换成满足 ${formatRange(r.range)} 的旧版本（是降级，不是升级）`;
              if (p === "low") return `当前 ${r.dep} 是 ${cleanVersion(r.actual)}，低于 ${r.mod} 要求的 ${formatRange(r.range)}：把 ${r.dep} 换成满足 ${formatRange(r.range)} 的版本`;
              return maskedVer(r)
                ? `当前 ${r.dep} 是 ${cleanVersion(r.actual)}，与 ${r.mod} 要求的 ${formatRange(r.range)} 不一致（日志里的版本号被遮挡）：在 ${r.dep} 发布页选与当前 Minecraft、加载器对应且能和 ${r.mod} 配套的版本，或换用与当前 ${r.dep} 匹配的 ${r.mod} 版本`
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
          ...wrong.map((r) => `${r.mod} 需要 ${fmt(r)}，当前是 ${cleanVersion(r.actual)}`),
          ...missing.map((r) => `${r.mod} 需要 ${fmt(r)}，当前没有安装`),
          ...(e.secondaryModIncompatibilities || []).map((c) => `；${c.a} 与 ${c.b} ${cleanVersion(c.actual)} 不兼容（要求 ${c.range}）`),
        ]).join("；"),
        steps: A([
          fixStep,
          mcW ? "不想改整个实例的版本，就移除这些模组，或找支持当前 Minecraft 的替代品" : "",
          ...missing.map((r) => `安装 ${r.dep}${r.range ? `，版本要${formatRange(r.range)}` : ""}`),
          conflictRoutes ? `渲染组件二选一，不要依次执行：路线一保留 ${conflictRoutes.others.join("、")}，移除 ${conflictRoutes.center}；路线二保留 ${conflictRoutes.center}，移除 ${conflictRoutes.others.join("、")}` : "",
          conflictRoutes ? "路线确定后，把该路线所需的库和其余模组一次性配套到当前 Minecraft 与加载器，再重新启动" : "",
        ]),
        notes: [getFact(e, "logHasModsToml", false) ? "仅修改 mods.toml 或配置文件中的版本号无法解决问题。模组代码仍按旧版本编译，加载后仍会崩溃" : "仅修改配置文件里的版本号无法解决问题。模组代码仍按旧版本编译，加载后仍会崩溃"],
      };
    }
    const uniqMissing = missing.filter((r, i, arr) => (
      arr.findIndex((x) => x.mod === r.mod && x.dep === r.dep && x.range === r.range) === i
    ));
    const needers = Array.from(new Set(uniqMissing.map((r) => r.mod)));
    const mergedMissing = mergeMissingDependencies(uniqMissing);
    const depIds = mergedMissing.map((g) => g.id);
    return {
      fault: depIds.length === 1 ? "缺少前置模组" : "缺少多个前置模组",
      evidence: uniqMissing
        .map((r) => `${r.mod} 需要 ${fmt(r)}，但当前没有安装`)
        .join("；"),
      steps: A([
        ...mergedMissing.map((g) => {
          if (g.unmerged) return `安装 ${g.id}，同时满足：${[g.range, ...g.unmerged].filter(Boolean).join("、")}`;
          if (!g.range || g.range === "任意版本") return `安装 ${g.id}（它跟 ${g.reqs.join("、")} 一起用，选发布页上标着配套的版本）`;
          if (/\*/.test(String(g.range))) return `安装 ${g.id}（日志里版本号被遮挡，选支持当前 Minecraft ${e.mcVersion || e.gameVersion || ""} 和模组加载器的版本即可）`;
          return `安装 ${g.id} ${formatRange(g.range)}`;
        }),
        ...(mergedMissing.length > 1 ? [`一次装齐：${depIds.join("、")}`] : []),
        ...(needers.length > 1 && depIds.length > 1
          ? [`如果同一个前置有多个版本要求，要选同时满足这些要求的版本`]
          : []),
        needers.length === 1 ? `不需要 ${needers[0]} 的话，可以把它移除` : "不需要其中涉及模组的话，可以把它移除",
        "安装完成后重新启动游戏，不要仅修改配置文件中的版本号",
      ]),
      notes: e.fmRaw && !/\{MINECRAFT_(?:USERNAME|UUID)\}|\*\*/.test(e.fmRaw) ? [`日志原文：${e.fmRaw}`] : [],
    };
  }

  if (e.type === "jvm_instrument" && e.jvmAgentClass) {
    return {
      fault: `JVM 启动代理类缺失（${e.jvmAgentClass}）`,
      evidence: A([
        `java.lang.ClassNotFoundException: ${e.jvmAgentClass}`,
        "；随后 java.lang.instrument ASSERTION FAILED，FATAL ERROR in native method: processing of -javaagent failed",
        e.exitCode ? `；OpenJDK exited with code : ${e.exitCode}` : "",
      ]).join(""),
      steps: [
        "检查实例的 JVM 启动参数：移除失效的 -javaagent 指向，或重新指定完整、存在的代理 JAR",
        "更新启动器和提供该代理的插件/模组，让启动器重新生成启动参数及 classpath",
        "若参数由整合包或脚本配置，先恢复默认 JVM 参数再逐项排查",
        "不要先换渲染器或删游戏模组：失败发生在游戏类加载之前的 JVM 代理初始化阶段",
      ],
      notes: ["这是 JVM 代理类找不到，不是退出码 6 所暗示的图形渲染器初始化问题"],
    };
  }

  if (e.type === "jvm_instrument") {
    return {
      fault: "JVM 运行时注入失败（ByteBuddy attach 连不上目标 JVM）",
      evidence: A([
        e.jvmAttachError ? `IllegalStateException: ${e.jvmAttachError}` : "IllegalStateException: Error during attachment",
        e.jvmTargetError ? `；${e.jvmTargetError}` : "",
        e.jvmAttachCaller ? `；调用方 ${e.jvmAttachCaller} 在静态初始化里加载注入工具` : "",
        e.jvmAttachMod ? `；调用帧归属 ${e.jvmAttachMod}` : "",
      ]).join(""),
      steps: A([
        e.jvmAttachMod ? `优先更新或备份后暂时移出 ${e.jvmAttachMod}，确认它是否使用 ByteBuddy attach 当前 JVM` : "先移除最近安装或更新的预加载 / 优化 / 注入类模组，它们会在启动时用 ByteBuddy attach 到当前 JVM",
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
    const dependencyRows = [...(e.missingDepRows || []), ...(e.depIssues || [])];
    const realMissing = Array.from(new Map(dependencyRows.filter((x) => x.missing || x.actual === "[MISSING]")
      .filter((x) => !/^(?:minecraft|java|forge|neoforge|fabricloader|fabric_loader)$/i.test(x.id || x.target))
      .map((x) => [`${x.id || x.target}|${x.modId || x.requester}|${x.range}`, x])).values());
    const environmentMissing = Array.from(new Set(dependencyRows.filter((x) => x.missing || x.actual === "[MISSING]")
      .filter((x) => /^(?:minecraft|java|forge|neoforge|fabricloader|fabric_loader)$/i.test(x.id || x.target)).map((x) => x.id || x.target)));
    if (realMissing.length || environmentMissing.length) {
      return {
        fault: "必需依赖检查失败，最终启动入口因元数据取值为空而终止",
        evidence: A([
          e.noSuchRaw || "java.util.NoSuchElementException: No value present",
          ...realMissing.map((x) => `；${x.modId || x.requester || "请求方"} 需要 ${x.name || x.id || x.target} ${naturalRequirement(x.range)}，日志记录为缺失`),
          environmentMissing.length ? `；${environmentMissing.join("、")} 的缺失属于游戏或加载器元数据异常，不是需要安装同名模组` : "",
          e.noSuchModFrame ? `；最终异常调用帧：${e.noSuchModFrame}` : "",
        ]).join(""),
        steps: [
          ...realMissing.map((x) => `安装与 ${x.modId || x.requester || "当前请求方"} 配套的 ${x.name || x.id || x.target}，满足 ${naturalRequirement(x.range)}；同一前置只保留一个 jar`),
          environmentMissing.length ? `在启动器中校验并重新安装当前 Minecraft 与加载器，使游戏和加载器元数据能被启动入口读取` : "",
          "重新启动并确认依赖检查通过、最终 NoSuchElementException 不再出现",
          "仍复现时保留完整依赖清单和最终异常栈反馈整合包或加载器维护者",
        ].filter(Boolean),
        notes: ["最终异常决定失败状态；Optional 取值为空是启动入口的包装结果，不能把它单独解释成渲染、内存或存档问题"],
      };
    }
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
        "若刚更新过 Minecraft 或物品/盔甲纹饰涉及模组，换回支持当前版本的构建",
        e.noSuchMod ? "不要仅凭查表为空就卸载其它渲染模组；先用该模组支持当前游戏的构建做对照" : "检查材料/纹饰数据包是否完整，先移出最近加入的数据包或资源包再试",
        "问题出在渲染时查表为空，不是实体损坏或内存不足",
      ]),
      notes: ["这是 Optional 查不到数据时抛出的 NoSuchElementException，不是缺前置或内存问题"],
    };
  }

  if (e.worldSessionLock) {
    return {
      fault: "单人世界会话锁失效（Lock is no longer valid）",
      evidence: A([
        e.finalEvidence?.raw || "java.lang.IllegalStateException: Lock is no longer valid",
        "；LevelStorage$Session.checkValid 在创建存档处理器时拒绝继续，随后 Starting integrated server 崩溃",
      ]).join(""),
      steps: [
        "先完全退出游戏并确认没有另一个实例或服务器进程打开同一存档，再重新进入世界",
        "备份存档后在测试副本中复现；检查云同步、文件占用、磁盘空间与存档目录读写权限",
        "若锁文件或 session.lock 残留，先结束所有相关进程，再由启动器/游戏重新创建会话；不要直接删除 level.dat 或整个世界",
        "只有确认存档目录被外部程序反复占用或同步时，才暂停同步并重新验证",
      ],
      notes: ["这是世界会话锁校验失败，不是配方 JSON 或普通渲染异常；日志没有证明应移除某个模组"],
    };
  }

  if (e.type === "recipe_parse") {
    const mod = e.recipeMod || "涉及模组";
    if (e.missingItem) {
      const provider = e.missingItemNamespace || "缺失物品的命名空间";
      return {
        fault: `配方引用了不存在的物品 ${e.missingItem}`,
        evidence: `解析配方 ${e.recipeId || "（未识别 ID）"} 时发现 ${e.missingItem} 未注册；配方被跳过`,
        steps: [
          `核对 ${provider} 是否提供了 ${e.missingItem}，以及该提供方是否与当前 Minecraft、加载器版本兼容`,
          "检查配方或数据包是否混用了其它版本的内容；缺失物品来自数据包时，应修正数据包而不是更新原版 Minecraft",
          "在测试副本中暂时移出最近更新的数据包/模组对照，确认配方来源后恢复完整依赖",
        ],
        notes: ["minecraft 等配方 ID 前缀只是命名空间，不是责任模组；本方案没有把原版游戏列为更新对象"],
      };
    }
    return {
      fault: `配方 JSON 解析失败（${mod}）`,
      evidence: A([
        e.recipeId ? `解析配方 ${e.recipeId} 时失败` : "日志出现配方 JSON 解析失败",
        e.recipeFile ? `（${e.recipeFile}）` : "",
        e.recipeError ? `：${e.recipeError}` : "",
        "；JSON 语法或引用的注册项不完整，配方加载被跳过",
      ]).join(""),
      steps: A([
        /Unknown (?:item|registry key)|No key (?:id|amount)|Failed to parse either/i.test(`${e.recipeError || ''} ${e.finalEvidence?.raw || ''}`)
          ? `先核对配方 ${e.recipeId || mod} 引用的物品、流体或标签由哪个模组/数据包提供，并确认它与 ${mod} 版本配套`
          : e.recipeFile ? `先备份并检查 ${e.recipeFile} 对应的配方文件，修正 JSON 语法或更新提供它的模组` : `检查 ${mod} 的配方 JSON 文件，修正语法错误`,
        `把 ${mod} 和缺失引用项的提供方更新到与当前 Minecraft 版本匹配的构建，或暂时移出它对比启动`,
        "如果同时有多个模组报配方解析错误，先逐个移出最近更新的模组定位来源",
        "确认数据包和模组版本一致，别混用不同游戏版本的文件",
      ]),
      notes: [e.finalEvidence?.severity === 'error' && /Unknown item/i.test(e.finalEvidence?.raw || '')
        ? "这是配方引用物品缺失，不是普通 JSON 语法错误；被跳过不等同于游戏已经正常启动"
        : "这类报错只是部分配方被跳过；如果游戏还能启动，先按报错里的模组更新即可"],
    };
  }

  if (e.type === "data_parse_general" && e.imageTexture) {
    const mod = String(e.imageResource || "").split(":")[0] || "资源所属模组";
    return {
      fault: `动态纹理帧尺寸不匹配（${mod}）`,
      evidence: A([
        e.finalEvidence?.raw || `Image ${e.imageResource || "未知资源"} 尺寸不是帧尺寸的整数倍`,
        e.imageSize && e.imageFrameSize ? `；图片尺寸 ${e.imageSize}，声明的帧尺寸 ${e.imageFrameSize}` : "",
        "；纹理无法按声明帧数正确切分，属于资源内容问题",
      ]).join(""),
      steps: [
        `更新或重新下载 ${mod} 中提供 ${e.imageResource || "该动态纹理"} 的构建，确认图片宽高均为帧尺寸的整数倍`,
        "若纹理由资源包覆盖，先换回默认资源包；再检查覆盖同一路径的资源包是否符合原版帧尺寸约定",
        `临时移出 ${mod} 或相关资源包做对照；不要通过补装 ClassNotFoundException 所指类来修复图片尺寸问题`,
        "保留资源路径、图片尺寸与帧尺寸反馈资源包或模组维护者",
      ],
      notes: ["图片尺寸不匹配不是 Java 缺类；游戏后续是否退出仍以最终进程状态为准"],
    };
  }

  if (e.type === "render_blur") {
    return {
      fault: "屏幕渲染重复模糊（Can only blur once per frame）",
      evidence: A([
        "IllegalStateException: Can only blur once per frame",
        e.shaderpackName ? `；此前日志报 Failed to load the shaderpack "${e.shaderpackName}"` : "",
        e.renderBlurCaller ? `；崩溃界面在 ${e.renderBlurCaller}` : "",
      ]).join(""),
      steps: A([
        e.shaderpackName ? `先到启动器的 shaderpacks 文件夹把 ${e.shaderpackName} 移出或改名，再启动一次作对照` : "先把 shaderpacks 里正在用的光影包移出，或先关闭光影再启动",
        "更新 Iris / Oculus 到支持当前 Minecraft 版本的构建，再重新选择光影",
        "如果只是切换光影时出问题，重启游戏后进入视频设置重新选一个光影包",
        "确认没有同时装多个光影/渲染模组，并把客户端渲染类模组更新到同一游戏版本",
      ]),
      notes: ["崩溃发生在界面渲染，不是实体 tick；光影加载失败是排查线索，但不能仅凭它认定光影文件已损坏"],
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
        getFact(e, "logHasLatestLog", false)
          ? "若仍复现，提交完整断言位置、调用栈、模组版本和 latest.log 给对应模组作者"
          : "若仍复现，提交完整断言位置、调用栈、模组版本和完整启动日志给对应模组作者",
      ]),
      notes: ["Mixin WARN 中的可选目标 ClassNotFoundException 不等于缺少 Sodium 或 Embeddium 前置"],
    };
  }

  if (e.type === "java_too_new" && /Unsupported class file major version \d+/i.test(e.finalEvidence?.raw || "")) {
    const major = String(e.finalEvidence.raw).match(/Unsupported class file major version (\d+)/i)?.[1] || e.classMajor;
    const java = Number(major) >= 49 ? Number(major) - 44 : null;
    return {
      fault: `Java 运行时或旧加载器不支持 class file ${major}${java ? `（Java ${java} 编译）` : ""}`,
      evidence: e.finalEvidence.raw,
      steps: [
        `在启动器中把实例切换到 Minecraft 与该加载器明确支持的 Java 运行时${e.mcVersion ? `（当前 Minecraft ${e.mcVersion}）` : ""}，不要继续使用生成 class file ${major} 的新 Java`,
        "重新启动验证 JDK 核心类能否加载；不要通过修改 continuity 或删除 Java 核心类修复",
        "若游戏必须使用新 Java，则整套升级 Minecraft、加载器和 Mixin 到明确支持该 Java 的构建",
      ],
      notes: ["日志批量在 JDK 核心类上报 major version 不兼容；下游 Boolean 缺类和 Mixin attach 是连带结果"],
    };
  }

  if (e.type === "duplicate_jvm_option") {
    const option = e.duplicateOption || "重复参数";
    return {
      fault: `JVM 启动参数重复（--${option}${e.duplicateOptionValues?.length ? `：${e.duplicateOptionValues.join("、")}` : ""}）`,
      evidence: `Found multiple arguments for option ['${option}'], but you asked for only one${e.duplicateOptionValues?.length ? `；日志中的值：${e.duplicateOptionValues.join("、")}` : ""}`,
      steps: [
        `在启动器 JVM 参数中只保留一个 --${option}${e.duplicateOptionValues?.length ? `，根据实例加载器选择 ${e.duplicateOptionValues.join(" 或 ")} 中合适的一个` : ""}，删除重复项后重新启动`,
        "若需要多个 Tweak 入口，使用加载器支持的兼容启动方式，不要重复添加同一个参数",
        "其余 JVM 参数保持不变，用副本实例复验以确认是重复参数导致启动失败",
      ],
      notes: ["重复参数与 --gameDir 无关，不需要修改游戏目录"],
    };
  }

  if (e.type === "fabric_jar_provider") {
    return {
      fault: 'Fabric Loader 无法打开模组 jar 的压缩文件系统',
      evidence: 'ProviderNotFoundException: Provider "jar" not found；调用栈为 FileSystemUtil.getJarFileSystem → ModContainerImpl → loadAccessWideners',
      steps: [
        '核对 Fabric Loader 与 Java zipfs/jar FileSystemProvider 是否完整，并重新启动验证',
        '检查触发读取的模组 jar 是否为有效 ZIP；先备份后逐个替换最近改动过的 jar',
        '不要仅凭这条异常删除版本 jar 或清空重映射缓存；日志没有证明首次重映射失败',
      ],
      notes: ['当前只能确认 jar 文件系统提供方不可用，provider 缺失的更深原因仍需结合运行时与加载器版本核对'],
    };
  }

  if (e.type === "jna_native_mismatch") {
    return {
      fault: `系统 JNA 原生库版本与游戏不匹配（期望 ${e.jnaExpected || "未知"}，实际 ${e.jnaFound || "未知"}）`,
      evidence: `Description: Loading JNA；There is an incompatible JNA native library installed on this system；Expected: ${e.jnaExpected || "未知"}；Found: ${e.jnaFound || "未知"}${e.jnaPath ? `；${e.jnaPath}` : ""}`,
      steps: [
        "先按日志建议设置 jna.nosys=true，让游戏使用 JNA jar 自带的 jnidispatch，再启动验证",
        "若启动器支持自定义 JVM 参数，也可设置 jna.boot.library.path 指向与当前 JNA jar 同版本的原生库目录",
        "不要继续混用系统旧版 libjnidispatch.so；早期 OSHI setutxent 警告不能替代这份最终 JNA 版本检查",
      ],
      notes: ["最终崩溃发生在 JNA 初始化，不是日志已证实的 OSHI FFM 或渲染器故障"],
    };
  }

  if (e.type === "registry_id_limit") {
    return {
      fault: `模组注册 ID 超出上限${e.modId ? `（${e.modId}）` : ""}`,
      evidence: e.finalEvidence?.raw || "Invalid id - maximum id range exceeded",
      steps: [
        e.modId ? `在备份实例中更新或暂时移出 ${e.modId}，确认注册事件是否恢复` : "按异常栈中的真实注册调用方更新或暂时移出对应模组，确认注册事件是否恢复",
        "检查是否同时安装了重复的内容包或为不同 Minecraft 版本分别编译的整合组件；不要继续叠加增加注册项的模组",
        "若更新单个模组后仍失败，核对整合包作者给出的 Minecraft、加载器与模组版本组合",
      ],
      notes: [`注册 ID 已超过 ${e.registryId || "允许范围"}；早期 Mixin 或加载警告不能替代这份最终注册现场`],
    };
  }

  if (e.type === "registry_frozen") {
    return {
      fault: `注册表冻结后仍尝试注册方块或物品${e.modId ? `（${e.modId}）` : ""}`,
      evidence: e.finalEvidence?.raw || "IllegalStateException: Registry is already frozen",
      steps: [
        e.modId ? `更新 ${e.modId} 到与当前 Minecraft 和加载器匹配的构建，或暂时移出该模组验证` : "按异常栈中的模组调用方更新对应构建，或暂时移出该模组验证",
        "确认没有让模组在注册表冻结后执行注册；保留完整异常栈供维护者定位",
        "用副本实例只改变这一项后重新启动，确认注册顺序问题是否复现",
      ],
      notes: ["这是注册生命周期冲突，不是 IllegalArgumentException，也不能靠修改注册表 JSON 解决"],
    };
  }

  if (e.type === "ioexception" || e.finalEvidence?.exception === "EOFException") {
    const eof = e.finalEvidence?.exception === "EOFException" || /EOFException/.test(e.finalEvidence?.raw || "");
    const externalProgram = e.externalProgram || (e.finalEvidence?.raw || "").match(/Cannot run program\s+"([^"]+)"/i)?.[1] || "";
    if (/Protected resources are unavailable with Java instrumentation/i.test(e.finalEvidence?.raw || "")) {
      return {
        fault: `Java instrumentation 阻止读取受保护资源${e.modId ? `，导致 ${e.modId} 初始化失败` : ""}`,
        evidence: e.finalEvidence.raw,
        steps: [
          "核对启动器、Java agent 和 instrumentation 相关 JVM 参数，移除不需要的 agent 后用默认启动参数做对照",
          "若必须使用该 agent，更新到支持当前 Java 和游戏加载器的版本，并确认其资源重写规则没有拦截模组资源",
          "保留入口初始化异常链向维护者反馈；不要仅凭这条 I/O 提示重新下载 jar 或处理后台认证错误",
        ],
        notes: ["Protected resources 是 instrumentation 的资源保护检查失败，不是普通磁盘 I/O；日志中的认证错误是独立问题"],
      };
    }
    if (e.warningOnly && externalProgram) {
      return {
        fault: `游戏尝试启动外部程序 ${externalProgram} 失败，但日志显示游戏已继续运行`,
        evidence: e.finalEvidence.raw,
        steps: [
          `确认系统是否安装并允许执行 ${externalProgram}；若该功能不需要它，可在对应模组设置中关闭外部程序调用`,
          "不要把这条恢复后的 I/O 记录当成最终加载失败，也不要据此重下游戏核心或全部模组 jar",
          "若该外部程序功能必须使用，保留完整调用栈并向调用方模组维护者反馈路径和权限问题",
        ],
        notes: ["日志已有进入世界及后续活动；这条异常只影响外部程序调用功能，不是进程退出证据"],
      };
    }
    return {
      fault: eof ? "类文件读取中断（EOFException），最终崩溃不是核心 jar 路径缺失" : "最终 I/O 异常导致加载失败",
      evidence: e.finalEvidence?.raw || "java.io.EOFException",
      steps: [
        "保留最终异常及其调用栈，核对报错模组 jar 是否完整、是否仍在下载或被同步软件改动",
        "备份后重新下载同一版本并校验 ZIP 完整性，再替换原文件，避免新旧版本同时存在",
        "用测试副本复验类加载；若仍失败，再检查实例所在磁盘的读取错误和权限",
      ],
      notes: ["以最终 EOF/类文件读取现场为准；早期认证、Mixin 或 Invalid paths argument 记录不能替代这条因果链"],
    };
  }

  if (e.type === "config_io") {
    if (/系统找不到指定的文件|No such file or directory/i.test(e.finalEvidence?.raw || "")) {
      return {
        fault: "模组配置文件缺失，读取失败",
        evidence: e.finalEvidence?.raw,
        steps: [
          "关闭游戏后核对该配置文件是否被移动、删除或从未生成；只备份并处理日志点名的文件",
          "让模组在可用实例中重新生成默认配置；原文没有证明文件存在或写入权限不足，不要优先修改磁盘权限",
        ],
        notes: ["这条证据只能确认配置 I/O 失败，不能断言写入失败或磁盘已满"],
      };
    }
    return {
      fault: "模组配置读取或写入失败（I/O error）",
      evidence: e.finalEvidence?.raw || "java.io.IOException: I/O error",
      steps: [
        "关闭游戏，备份报错模组的配置文件后检查文件是否存在、是否可读写",
        "移除损坏的空配置文件或只读文件，让模组重新生成默认配置",
        "检查实例目录所在磁盘空间、权限和同步软件占用，再启动验证",
      ],
      notes: ["I/O error 是配置文件访问失败，不能据此判断缺少前置模组"],
    };
  }

  if (e.type === "config_parse") {
    if (/there is no corresponding data file/i.test(e.configError || e.finalEvidence?.raw || "")) {
      const owner = e.configMod || "对应模组";
      return {
        fault: `${owner} 的枪包/数据文件引用不完整（缺少对应数据文件）`,
        evidence: `${e.finalEvidence?.raw || e.configError}；日志给出 GUN_INDEX 数据引用，但对应数据文件不存在`,
        steps: [
          `重新下载完整的 ${owner} 与当前版本配套的枪包/数据包，确认 data 目录中的 JSON 没有被漏装或只保留索引`,
          `备份后移除不完整的自定义枪包，只用 ${owner} 默认内容做对照`,
          "更新后重新进入世界验证；若仍报同一文件，保留资源路径与加载栈反馈整合包维护者",
        ],
        notes: ["这是数据引用/文件缺失，不是 TOML 语法错误；不要修改无关配置文件或删除存档"],
      };
    }
    if (e.configKind === 'versioncheck') {
      return {
        fault: '版本检查服务返回的 JSON 无法解析，不是本地配置文件损坏',
        evidence: `${e.finalEvidence?.raw || e.configError}；调用链显示由版本检查器读取远端响应`,
        steps: [
          '先检查网络代理与版本检查服务状态；该错误通常不影响游戏继续启动',
          '更新版本检查组件或整合包到兼容版本；若使用镜像源，确认其返回的是有效 JSON',
          '不要备份或修改本地游戏配置来修复远端响应解析；若之后另有崩溃，再单独处理最终异常',
        ],
        notes: ['证据指向 VersionChecker 的远端 JSON 解析，不应引导用户修改本地配置'],
      };
    }
    const file = e.configFile ? e.configFile.split(/[\\/]/).pop() : "";
    const who = e.configMod ? `（${e.configMod}）` : "";
    const isJson = /\.json$/i.test(file);
    const isJsonError = /JsonSyntaxException|JsonParseException|MalformedJsonException|Expected BEGIN_/i.test(e.configError || "");
    const isYaml = /\.ya?ml$/i.test(file);
    const jsonFailure = isJson || (!file && isJsonError);
    if (/LLibrary bug not putting particle into textures set/i.test(e.configError || e.finalEvidence?.raw || "")) {
      const resource = e.modelResource || e.modelErrorRaw?.match(/([\w.-]+:models\/[^\s:]+\.json)/)?.[1] || "报错的模型 JSON";
      return {
        fault: `模型 ${resource} 的 textures.particle 不是合法资源位置，导致模型解析失败`,
        evidence: `${e.finalEvidence?.raw || e.configError}；前一现场是 Failed to load model ${e.modelResource || resource}`,
        steps: [
          `更新或修复提供 ${resource} 的模组/资源包，确认 textures.particle 使用带命名空间的合法资源路径`,
          "用默认资源包并临时移出最近替换该模型的模组做对照，确认是否由单个资源触发",
          "备份后修正对应 JSON 的 particle 字段；不要修改 Forge 配置或删除存档",
        ],
        notes: ["异常虽由 LLibrary 的解析提示引出，实际待修的是模型资源字段，不是 LLibrary 前置缺失"],
      };
    }
    if (/Unsupported type:\s*CHOICE/i.test(`${e.configError || ""} ${e.configType || ""}`) || /主题/.test(`${e.configFile || ""} ${e.configKind || ""}`)) {
      const owner = e.configMod || "自定义主题配置提供方";
      return {
        fault: `${owner} 的自定义主题配置不受支持（${file || "自定义主题配置"}）`,
        evidence: `${file || "自定义主题配置"}：${e.configError || "Unsupported type: CHOICE"}；这是主题配置类型无法解析，不是 TOML 引号或文件损坏的证据`,
        steps: [
          `先更新 ${owner} 到与当前 Minecraft、加载器匹配的构建，再重新启动`,
          `若仍失败，备份 ${file || "自定义主题配置"} 后关闭或移出该自定义主题，让客户端恢复默认主题`,
          "确认默认主题下不再报 Unsupported type 后，再逐个恢复主题排查",
        ],
        notes: ["日志指向主题配置类型 CHOICE 不受支持；优先处理配置提供方与主题的兼容性，不指导无依据地修改 TOML"],
      };
    }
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
    if (e.resourceDataWarning) {
      return {
        fault: file ? `资源数据加载失败（${file}）` : "配方或资源数据加载失败",
        evidence: A([
          file ? `${file} 无法加载` : "日志记录配方/资源数据解析错误",
          e.configError ? `：${e.configError}` : "",
          e.auth401Warning ? "；同篇日志另有账号认证 HTTP 401，属于独立问题" : "",
        ]).join(""),
        steps: [
          file ? `定位提供 ${file} 的模组或数据包，核对其依赖的物品、方块与配方格式` : "按异常中的物品 ID 和配方路径定位所属模组或数据包",
          "备份后更新该提供方，或临时停用对应数据包复测，确认是否能恢复加载",
          "若同时有认证错误，先分别重登和修复数据；不要用重登录替代数据修复",
        ],
        notes: ["游戏已继续运行，但对应配方/资源数据未成功加载，不能只当成普通版本检查 JSON，页面保留为警告", e.auth401Warning ? "认证 HTTP 401 与数据解析是两项独立故障" : "这条警告不是账号、内存或显卡问题"],
      };
    }
    if (e.configRootType) {
      return {
        fault: `${e.configMod || "模组"} 读取配置时遇到 JSON 根节点类型错误`,
        evidence: `${e.configError || "JsonSyntaxException: Expected a JsonObject but was a JsonPrimitive; at path $"}${e.configFrame ? `；调用帧为 ${e.configMod} 的 ${e.configFrame}` : ""}`,
        steps: [
          `备份 ${e.configMod || "该模组"} 的配置目录，检查实际读取的 JSON；根节点必须是对象（{...}），不能是字符串、数字或布尔值`,
          `备份后仅重置 ${e.configMod || "该模组"} 的配置并重启，让模组重新生成默认配置；确认文件为 UTF-8 且没有残留内容`,
          `若默认配置仍触发同一异常，更新或临时移出 ${e.configMod || "该模组"}，并保留完整初始化堆栈反馈维护者`,
        ],
        notes: ["错误发生在模组自身初始化读取 JSON 时；日志没有给出具体配置文件名，不能凭空指定路径，也不是普通版本 JSON 检查失败"],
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
        isYaml ? "按 YAML 语法核对缩进、键名、冒号与不可见字符；日志若给出行列号，以该位置为准" : jsonFailure ? "按报错行列和字段路径核对 JSON 结构，不要默认去改 TOML" : "按报错位置修改配置文件里的键名、引号或不可见字符，保存为 UTF-8 后再启动",
        "整合包用户重新校验/解压配置",
      ]),
      notes: A([
        isYaml ? "YAML 对缩进和冒号后的空格敏感，不能套用其他配置格式的键名/括号规则；保存为 UTF-8" : jsonFailure ? "JSON 的引号/括号/逗号要成对，保存为 UTF-8" : "TOML 的键名/括号要符合语法，键名不能含不可见字符，保存为 UTF-8",
        e.auth401Warning ? "同篇日志还有账号认证 HTTP 401；它与数据解析错误是两项独立问题，重登后仍失败再检查网络/服务端" : "",
        e.resourceDataWarning ? "这些 JSON、配方或战利品表错误影响对应数据加载，不能只当成普通版本检查 JSON 或启动器版本元数据" : "",
        e.warningOnly ? "启动状态正常，但资源/数据加载仍有错误；页面保留为警告，不能说游戏完全无故障" : "",
      ]).filter(Boolean),
    };
  }

  if (e.type === "session_lock") {
    // D4.6：session_lock 模板改为通过稳定事实接口读取；旧字段仍由 getFact 兼容。
    const sessionLockInvalid = getFact(e, "sessionLockInvalid", false);
    const sessionLockCall = getFact(e, "sessionLockCall", "");
    const sessionLockBackup = getFact(e, "sessionLockBackup", false);
    const sessionLockServer = getFact(e, "sessionLockServer", false);
    const sessionLockName = getFact(e, "sessionLock", "");
    const logHasSessionLock = getFact(e, "logHasSessionLock", false);
    if (sessionLockInvalid) {
      return {
        fault: "存档会话已关闭（Lock is no longer valid）",
        evidence: A([
          "IllegalStateException: Lock is no longer valid",
          sessionLockCall ? `；栈里 ${sessionLockCall}` : "",
          sessionLockBackup ? "，说明这个存档会话已经被关闭，界面还在拿它做备份" : sessionLockServer ? "，说明这个存档会话已经被关闭，游戏又拿它开集成服务器" : "，说明这个存档会话已经被关闭，游戏还在继续使用它",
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
    const lockName = sessionLockName || "锁文件";
    return {
      fault: logHasSessionLock ? `存档被 ${lockName} 占用（另一个游戏进程未退出）` : "存档被另一个游戏进程占用（会话锁校验失败）",
      evidence: `日志出现 Failed to check session lock, aborting；存档目录被另一个进程占用，或没有写权限${sessionLockName ? `（涉及 ${sessionLockName}）` : ""}`,
      steps: logHasSessionLock
        ? [
            "先关闭所有正在运行的游戏 / 启动器实例，包括后台进程",
            `确认没有游戏在跑后，删除存档目录里的${sessionLockName ? ` ${sessionLockName}` : "锁文件"}，再启动`,
            `如果${sessionLockName ? ` ${sessionLockName}` : "锁文件"}反复出现，检查存储权限 / 空间，或把存档复制到新目录`,
            `不要删除整个存档，仅删除${sessionLockName ? ` ${sessionLockName}` : "这个锁文件"}`,
          ]
        : [
            "先关闭所有正在运行的游戏 / 启动器实例，包括后台进程",
            `确认没有游戏在跑后，删除存档目录里的${sessionLockName ? ` ${sessionLockName}` : "锁文件（session lock 文件）"}再启动`,
            "如果反复出现，检查存储权限 / 空间，或把存档复制到新目录",
            `不要删除整个存档，仅删除${sessionLockName ? ` ${sessionLockName}` : "锁文件"}`,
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
        getFact(e, "logHasLibcSo", false) ? "不要按 JNA / libc.so.6 处理，这个错误在 OSHI 的 FFM 实现" : "不要按 JNA / 系统 libc 处理，这个错误在 OSHI 的 FFM 实现",
      ],
    };
  }

  if (e.type === "fabric_adapter_missing") {
    const who = e.modName || e.modId || "该模组";
    const adapter = e.adapterName || "kotlin";
    const isKotlin = /^kotlin$/i.test(adapter);
    const provider = isKotlin
      ? (getFact(e, "logHasFabricLanguageKotlin", false) ? "Fabric Language Kotlin（fabric-language-kotlin）" : "Fabric Kotlin 语言适配器（Fabric Language Kotlin）")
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
    const requestingFiles = (e.kotlinFiles || []).map((x) => String(x.file || "").split(/[\\/]/).pop()).filter(Boolean);
    return {
      fault: e.kotlinInstalled ? `已安装 ${providerLabel}，但语言提供器未成功注册` : `缺少语言提供器 ${providerLabel}，模组无法加载`,
      evidence: A([
        e.kotlinInstalled ? "日志已发现 Kotlin For Forge 及嵌套 kfflang jar，加载器仍报告没有可用的 klf 提供器" : "",
        files.length
          ? `${files.slice(0, 2).join("、")}${files.length > 2 ? ` 等 ${files.length} 个文件` : ""} 需要 ${providerLabel}${e.providerVersion ? ` ${e.providerVersion} 或更高` : " 提供器"}`
          : `日志提示需要 ${providerLabel} 提供器`,
        "日志里的 language provider 没有加载成功，加载器在识别 jar 阶段就中止了",
      ]).join("；"),
      steps: [
        e.kotlinInstalled
          ? `备份后重装与当前 ${loadersLabel(e)} 版本匹配的官方 Kotlin For Forge，确认 kfflang 被识别为语言提供器；不要继续叠加安装多个 Kotlin 提供器`
          : `安装与当前加载器 / 游戏版本匹配的 ${e.provider || "Kotlin for Forge"}`,
        "Forge 用 Kotlin for Forge，Fabric 用 Fabric Language Kotlin，请选择与当前加载器匹配的版本",
        e.kotlinInstalled ? `若重装后仍没有 ${e.provider || "所需"} 提供器，临时移出${requestingFiles.length ? `请求模组 ${requestingFiles.join("、")}` : "请求模组"}做单项对照，并保留加载器扫描结果反馈维护者` : "",
        getFact(e, "logHasModsToml", false) ? "安装完成后重新启动游戏；不要只改 mods.toml 里的依赖声明" : "安装完成后重新启动游戏；不要只改配置文件里的依赖声明",
      ],
    };
  }

  if (e.type === "fatal_mod_combo") {
    const lang = e.languageNeed;
    const conflict = e.explicitConflict;
    const skipped = e.skippedWrongLoader || e.secondarySkippedJars || [];
    return {
      fault: "模组加载失败：语言提供器版本不足且存在模组不兼容",
      evidence: A([
        lang ? `Missing language ${lang.provider} version [${lang.minimum},) wanted by ${lang.requester}` : "",
        conflict ? `Mod '${conflict.a}' is incompatible with '${conflict.b}', versions: '${conflict.incompatible}'; Version found: '${conflict.actual}'` : "",
        skipped.length ? `另有 ${skipped.length} 个其它加载器 jar 被跳过：${skipped.slice(0, 6).join("、")}` : "",
      ]).join("；"),
      steps: A([
        lang ? `安装或升级 ${lang.provider} 至 ${lang.minimum} 或更高，并确认它支持当前 Minecraft 与加载器` : "",
        conflict ? `把 ${conflict.b} 升级到 ${conflict.incompatible} 范围之外，或换用支持当前 ${conflict.b} ${conflict.actual} 的 ${conflict.a}` : "",
        skipped.length ? `这些被跳过的 Fabric jar 是独立的加载器混装问题：${skipped.join("、")}。移出该 NeoForge 实例或换成对应加载器构建` : "",
        `不要只重新下载 ${lang ? lang.requester : "请求模组"} 或修改 jar 内依赖声明；提供器版本和明确的不兼容组合必须分别处理`,
      ]),
      notes: ["语言提供器缺失与模组不兼容都会阻止预加载；被跳过的 Fabric jar 不能替代这两个致命原因"],
    };
  }

  if (e.type === "verify_error") {
    const owner = e.verifyMod || e.verifyOwner;
    const detail = e.verifyDetail || e.verifyMessage;
    return {
      fault: `${owner || "模组"} 字节码校验失败${e.verifyClass ? `（${e.verifyClass.split(".").pop()}）` : ""}`,
      evidence: A([
        `最终崩溃报告：java.lang.VerifyError: ${detail || "Expecting a stack map frame"}`,
        owner ? `；报错帧指向真实模组 ${owner}` : "",
        e.verifyLocation ? `；Location: ${e.verifyLocation}` : "",
        e.verifyFrame ? `；报错帧：${e.verifyFrame}` : "",
        e.verifyHasResourceWarnings ? "；早期资源包或配方 JSON 警告不是这份最终报告的直接异常" : "",
      ]).join(""),
      steps: A([
        owner ? `先备份并更新 ${owner} 到与当前 Minecraft、Java 和加载器配套的构建；没有兼容构建就临时移出它验证` : "更新或回退报错类所属模组到与当前 Minecraft、Java 和 Mixin 配套的构建",
        "核对实例 Java 与加载器版本；必要时换用该整合包要求的 Java 运行时",
        "用测试副本暂时移出报错模组及其兼容补丁，确认是否由字节码转换组合触发",
        "不要按普通 JSON 配置错误处理；若已确认是某个配置触发加载，再单独检查该配置的兼容性",
      ]),
      notes: [owner ? `VerifyError 表示 JVM 拒绝验证 ${owner} 的字节码，日志帧已归属该真实模组；常见于模组、Mixin 或 Java 版本不兼容` : "VerifyError 表示 JVM 拒绝验证类字节码，常见于模组、Mixin 或 Java 版本不兼容"],
    };
  }

  if (e.type === "language_provider") {
    const lp = e.languageProvider || {};
    return {
      fault: `语言提供器 ${lp.provider}${lp.actual ? ` 版本不足（需要 ${lp.minimum} 及以上，当前 ${lp.actual}）` : " 缺失"}`,
      evidence: A([
        `Missing language ${lp.provider} version [${lp.minimum || "?"},)${lp.actual ? `, found ${lp.actual}` : ""}`,
        e.languageFiles?.length ? `；请求方文件：${e.languageFiles.map((x) => x.file).join("、")}` : "",
        lp.provider === "javafml" ? "；javafml 是 Forge 的语言提供器，不是 Kotlin 适配器" : "",
      ]).join(""),
      steps: A([
        lp.provider === "javafml"
          ? `优先把 ${e.modId || "报错模组"} 换成支持当前 Minecraft/Forge 版本的构建；其文件版本与实例的 ${lp.minimum}+ 语言提供器要求不匹配`
          : `补齐或更新 ${lp.provider} 到满足 [${lp.minimum || "所需版本"},) 的构建，并核对请求方模组的环境要求`,
        lp.actual && e.loaderName === "Forge" ? `若保留该模组，需将 Forge 及其语言提供器升级到能提供 ${lp.minimum} 及以上的配套版本；同时核对 Minecraft 版本` : "",
        lp.provider === "javafml" ? "不要安装 Kotlin for Forge，也不要试图把 javafml 当作普通前置 jar 放进 mods" : "",
        "修改版本后重新启动，确认加载器不再报告 language provider 版本不足",
      ]),
    };
  }

  if (e.type === "bad_mod_file") {
    const loader = e.loaderName || "";
    const jars = e.badJars || [];
    const invalid = jars.filter((j) => j.kind === "invalid");
    const wrong = jars.filter((j) => j.kind === "wrongLoader");
    const missingMetadata = invalid.filter((j) => /Missing ModLoader/i.test(j.reason));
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
        ...missingMetadata.slice(0, 3).map((j) => `先处理 ${j.jar}：确认它是否为当前加载器提供的模组，重新下载对应加载器的正式构建；Missing ModLoader in file 表示 jar 缺少当前加载器要求的元数据`),
        ...invalid.filter((j) => !missingMetadata.includes(j)).slice(0, 3).map((j) => `把 ${j.jar} 从 mods 文件夹里删掉，再从模组发布页重新下载同一个模组的正式版 jar（这个文件多半下载不全或是网页存下来的假 jar）`),
        ...wrong.slice(0, 3).map((j) => `把 ${j.jar} 从 mods 文件夹里删掉，换成 ${loader || "当前加载器"} 版本的同一个模组（这是 ${j.actualLoader || "另一个加载器"} 的 jar，不能混装）`),
        invalid.length + wrong.length > 6 ? `日志里一共有 ${invalid.length + wrong.length} 个加载不了的 jar，先用上面的方法处理这 ${Math.min(3, invalid.length) + Math.min(3, wrong.length)} 个，剩下的在日志里搜“cannot be loaded”或“not a valid mod file”逐个找` : "",
        deps.length
          ? `确认上面这些模组换好后，再看日志里的 ${deps.map((d) => d.id).join("、")} 是否还需要单独安装；坏 jar 修好后通常就不用另装了`
          : "修好后重新启动游戏，看日志里是否还有别的前置缺失",
        getFact(e, "logHasModsToml", false) ? "别手动改 jar 里的 mods.toml 或只改版本号，文件不完整只能重新下载" : "别手动改 jar 里的元数据文件或只改版本号，文件不完整只能重新下载",
      ]),
      notes: deps.length
        ? ["日志里的“缺少前置模组”可能只是连带结果；先修复坏 jar，再按依赖结果核对是否仍需安装"]
        : ["这里没有缺少前置模组的报告；应优先处理列出的无效 jar"],
    };
  }

  if (e.type === "missing_dep" && e.finalEvidence?.id === 'language-provider-missing') {
    return {
      fault: `${e.modId || '该模组'} 缺少 ${e.depId} 语言提供器`,
      evidence: e.finalEvidence.raw,
      steps: [
        `安装与当前 Minecraft、Forge/NeoForge 和 ${e.modId || '该模组'} 匹配的 ${e.depId}，版本满足 ${formatRange(e.depRange || '[5.3,)')}`,
        `保留 ${e.modId || '请求模组'}，补齐 ${e.depId} 后再启动；不要用删除 jar 内元数据的方式绕过语言提供器检查`,
        "后续出现的其它模组异常可能是加载链中断的次生结果；先确认 pre-loading 阶段不再报缺少语言提供器",
      ],
      notes: ["日志明确缺少的是语言提供器，不是普通 Java 库或可选模组"],
    };
  }

  if (e.type === "missing_dep" && e.unsupportedDependencies?.length) {
    const rows = e.unsupportedDependencies;
    return {
      fault: "加载器判定已安装的依赖缺失或不受支持",
      evidence: `Missing or unsupported mandatory dependencies：${rows.map((x) => `${x.modId} 请求 ${x.id}，Expected range 为空${x.actual ? `，Actual version: '${x.actual}'` : ""}`).join("；")}`,
      steps: [
        `核对 ${Array.from(new Set(rows.map((x) => x.modId))).join("、")} 的发布要求，处理 ${Array.from(new Set(rows.map((x) => x.id))).join("、")} 这两类依赖，而不是只更新其中一个`,
        "日志的 Expected range 为空，不能判断已安装版本过高或过低；选择加载器能识别、且与当前 Minecraft 和模组版本配套的构建",
        "若使用了 Connector 或跨加载器兼容层，核对它与当前加载器及被桥接模组版本的配套关系",
        "替换后重新启动，确认加载器不再把已有 Actual version 的依赖判为缺失或不受支持",
      ],
      notes: ["空 Expected range 不构成版本不匹配证据；后续 CustomSkinLoader 的自身缺类不能覆盖这份前置检查"],
    };
  }

  if (e.type === "missing_dep" && e.missingDepRows?.length > 1 && !e.mcMismatch?.length && !e.brokenMod && !e.depLoaderMissing
      && !e.missingDepRows.some((row) => /^fabric-/i.test(row.id) && !/^(?:fabric-api|fabric-language-kotlin)$/i.test(row.id))) {
    const rows = e.missingDepRows;
    const byTarget = Array.from(rows.reduce((groups, row) => {
      const list = groups.get(row.id) || [];
      list.push(row); groups.set(row.id, list); return groups;
    }, new Map()).entries());
    const fixes = Array.isArray(e.fixAdd) ? e.fixAdd : [];
    return {
      fault: `缺少必需前置 ${byTarget.map(([id]) => id).join("、")}，不是已安装版本互斥`,
      evidence: rows.map((d) => `${d.modId} 需要 ${d.id}${d.range && d.range !== "*" ? `，要求 ${visibleRequirement(d.range)}` : "（任意版本）"}，当前未安装`).join("；"),
      steps: [
        ...byTarget.map(([id, list]) => {
          const targetFix = fixes.find((f) => String(f).split(/\s+/)[0] === id);
          return `安装与当前 Minecraft、加载器匹配的 ${id}${targetFix ? `，日志 Fix 给出 ${targetFix}` : `，满足 ${Array.from(new Set(list.map((x) => x.range).filter(Boolean))).map(visibleRequirement).join(" 且 ")}`}；同一前置只保留一个 jar`;
        }),
        `保留请求方 ${Array.from(new Set(rows.map((x) => x.modId))).join("、")}，全部前置补齐后再启动`,
        ...(fixes.length ? ["日志 Fix 只覆盖列出的目标；不要漏掉同一缺失清单中的其它前置"] : []),
      ],
      notes: ["[MISSING] 表示加载器未找到前置，不能断言已经装着，也不能改写成已装旧版本或版本冲突；这些请求约束必须同时满足"],
    };
  }

  if (e.type === "missing_dep" || e.type === "game_jar_missing") {
    if (e.missingDep && !e.depLoaderMissing && !e.depWrong?.length) {
      const d = e.missingDep;
      return {
        fault: `缺少前置 ${d.id}（${d.requester} 需要）`,
        evidence: A([
          `Mod ID: '${d.id}', Requested by: '${d.requester}', Expected range: '${visibleRequirement(d.range)}', Actual version: '[MISSING]'`,
        ]).join(""),
        steps: A([
          `安装与当前 Minecraft、加载器匹配的 ${d.id}，版本需满足 ${visibleRequirement(d.range)}`,
          `保留 ${d.requester}，启动后确认依赖检查不再把 ${d.id} 报成 [MISSING]`,
          "日志里被跳过的其它加载器 jar 是另一项不匹配；先修正它的加载器，再单独处理前置",
        ]),
        notes: ["被跳过的 jar 不能证明缺失前置已内置或不需要安装；[MISSING] 是加载器给出的前置状态",
          ...(e.dupMods?.length ? [`同日志还发现 ${e.dupMods.map((x) => x.id).join("、")} 重复安装，这是独立副问题；先补前置，再单独保留一份匹配的 jar，同一个 Mod ID 只保留一个`] : [])],
      };
    }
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
          `另外核对并补齐日志列出的前置：${depTxt}；这是独立背景，不要把它当成本次最终异常`,
          "先修复最终缺类，再单独验证前置检查是否仍失败",
          getFact(e, "logHasModsToml", false) ? "不要只改 jar 里的版本号或 mods.toml，类不存在改配置也没用" : "不要只改 jar 里的版本号或元数据文件，类不存在改配置也没用",
        ]),
        notes: [`${bm.modName} 缺类是最终实时异常；前置缺失记录仍需核对，但不能据此断言两者都是本次致命原因`],
      };
    }
    // 同一份 Fabric 报错里除了缺前置，还可能给出“把某个已装模组换成另一版本”的依赖版本修正
    const depWrongRows = Array.isArray(e.depWrong) ? e.depWrong : [];
    const depWrongText = depWrongRows.length
      ? `另外日志提示 ${depWrongRows.slice(0, 2).map((r) => `${r.name}（${r.modId || r.depId}）需要 ${r.depName}（${r.depId}）的 ${r.range}，但当前是 ${r.actual}，版本不对`).join("；")}`
      : "";
    const depWrongSteps = [];
    const duplicateRows = e.dupMods || [];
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
      const conn = e.connectorVersion ? `Sinytra Connector ${e.connectorVersion}` : e.depLoaderIsFabric ? "Sinytra Connector" : "当前加载器";
      if (e.depGameJarMissing && !e.depLoaderIsFabric) {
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
        fault: `${e.depLoaderIsFabric ? `${conn} ` : "当前加载器"}实例未能提供有效的 ${ids} 版本信息，模组依赖检查把 ${ids} 报成“未安装”`,
        evidence: A([
          `日志报告 ${lm.total} 处前置缺失，其中 ${lm.count} 处缺的是 ${ids}，Actual version 为 [MISSING]`,
          `，要求方包括 ${mods} 等；[MISSING] 本身不能证明已安装版本错误`,
        ]).join(""),
        steps: A([
          `这不是真的缺前置：先在启动器核对实例的 Minecraft / 加载器版本与安装完整性，确认 ${ids} 的版本元数据能被加载器读取`,
          "按模组发布页核对 Minecraft 与 NeoForge / Forge 要求；实例元数据异常时重新安装对应游戏版本和加载器，不要直接删除本体",
          `仍报 [MISSING] 时检查依赖解析与版本隔离，并保留 ${mods} 等模组的要求范围供维护者复核`,
        ]),
        notes: ["日志只给出 [MISSING]，没有实际安装版本；先核对元数据或安装完整性，不能断言已经装着或版本区间对不上"],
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
        // fabric 是模组依赖 id；只有明确由加载器提供的模块才排除在 mods 安装清单外。
        const loaderIds = ids.filter((x) => /^(?:fabricloader|fabric_loader|quilt_loader|quilt_resource_loader|fabric-resource-loader-v0)$/i.test(x));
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
      // 同一前置的多个约束合并为一个安装区间，并保留所有请求方。
      const grouped = mergeMissingDependencies(e.deps.map((d) => ({ dep: d.id, mod: d.name || d.modId || "未知模组", range: d.range })));
      const distinctConstraints = new Set(e.deps.map((d) => `${d.id}|${d.modId}|${d.range}`));
      const shown = distinctConstraints.size > grouped.length
        ? Array.from(distinctConstraints).slice(0, 6).map((row) => {
            const [id, requester, range] = row.split("|");
            const display = e.deps.find((d) => d.id === id && d.modId === requester)?.name || requester;
            return `${display} 需要 ${id}${range ? ` ${formatRange(range)}` : "（日志未指定版本范围）"}`;
          })
        : grouped.slice(0, 6).map((g) => {
            const reqs = g.reqs.length > 4 ? `${g.reqs.slice(0, 4).join("、")} 等 ${g.reqs.length} 个模组` : g.reqs.join("、");
            return `${g.id}（${rangeText(g.range)}，${reqs} 需要）`;
          });
      const constraintCount = Math.max(grouped.length, distinctConstraints.size);
      const more = constraintCount > shown.length ? ` 等 ${constraintCount} 组` : "";
      const allDepIds = Array.from(new Set(grouped.map((g) => g.id)));
      const bundledApiIds = allDepIds.includes("fabric-api")
        ? allDepIds.filter((id) => /^fabric-/i.test(id) && !/^(?:fabric-api|fabric-language-kotlin|fabricloader)$/i.test(id))
        : [];
      const ids = allDepIds.filter((id) => !bundledApiIds.includes(id));
      // 同一份日志里 Fix 段会给出确切要装的版本（如“安装 sodium，0.9.3+mc26.3 版本”），有就用它
      const fixMap = new Map();
      for (const f of (Array.isArray(e.fixAdd) ? e.fixAdd : [])) {
        const fm = String(f).match(/^([\w.-]+)\s+(.+)$/);
        if (fm) fixMap.set(fm[1], `${fm[1]} ${cleanVersion(fm[2])}`);
      }
      for (const id of bundledApiIds) fixMap.delete(id);
      // 完整 Fabric API 必须同时满足所有组成模块的下限，不能采用 Fix 中过低的示例版本。
      const rawFixTxt = Array.from(fixMap.values()).join("、");
      const explicitFixIds = Array.from(fixMap.keys()).filter((id) => ids.includes(id));
      // 有直接 fabric-api 下限时只采用它；仅缺子模块时才沿用组成模块下限示例。
      // 子模块与 fabric-api 版本号体系不同，不能把 transfer-api 的 5.1.0 当 fabric-api 版本。
      const directApi = e.deps.filter((d) => d.id === "fabric-api");
      const apiMinimums = (directApi.length ? directApi : e.deps.filter((d) => bundledApiIds.includes(d.id)))
        .map((d) => (String(d.range).match(/\d+(?:\.\d+)*(?:[-+][\w.]+)?/g) || [])[0]).filter(Boolean).sort((a, b) => cmpVersion(versionNums(a), versionNums(b)));
      if (ids.includes("fabric-api") && apiMinimums.length) fixMap.set("fabric-api", `fabric-api ${apiMinimums[apiMinimums.length - 1]}`);
      for (const id of ids) {
        if (!fixMap.has(id)) fixMap.set(id, id);
        if (fixMap.get(id) === id) {
          const g = grouped.find((row) => row.id === id);
          if (g && ((g.bounds?.lo || (!g.unmerged && g.range)) && g.range !== "任意版本")) fixMap.set(id, `${id} ${formatRange(g.range || g.bounds.lo)}`);
        }
      }
      const hasFixAdd = explicitFixIds.length > 0;
      const fixTxt = Array.from(fixMap.values()).join("、");
      const maskedFix = /\*\*|\{MINECRAFT/.test(Array.from(e.fixAdd || []).join("、"));
      const maskedFixNote = maskedFix ? "（日志里部分版本号被遮挡，已脱敏；按当前 Minecraft 和加载器选择满足要求的构建）" : "";
      const rm = e.replaceMod || (Array.isArray(e.fixReplaceAny) ? e.fixReplaceAny[0] : null);
      const remainingMc = (Array.isArray(e.mcMismatch) ? e.mcMismatch : []).filter((r) => r.id !== rm?.id);
      const mcMis = remainingMc.length
        ? `另外日志提示 ${remainingMc.slice(0, 2).map((r) => `${r.name} 需要 Minecraft ${r.range}，当前 ${r.actual}`).join("；")}`
        : "";
      const mcFirst = remainingMc.length
        ? `先解决 Minecraft 版本约束：把实例换成 ${remainingMc[0].name || remainingMc[0].id} 支持的 ${remainingMc[0].range}，或换用支持当前 ${remainingMc[0].actual} 的模组构建；两条路线二选一，不要先按冲突的当前版本安装前置`
        : "";
      const targetEnv = remainingMc.length ? "目标 Minecraft 版本" : "当前 Minecraft";
      // 已明确要求替换的模组，其旧构建的 Java/Minecraft 要求由替换步骤解决，不能再要求用户升级到冲突环境。
      const jr = (e.javaReqs || []).filter((r) => r.range && r.id !== rm?.id);
      const javaTxt = jr.length
        ? `${jr[0].name || jr[0].id} 需要 Java ${String(jr[0].range).replace(/^\[|[,)]$/g, "").split(",")[0].replace(/^>=\s*/, "")} 及以上`
        : "";
      const rmWant = rm && rm.want && !/任意/.test(rm.want) ? rm.want.replace(/^任意\s*/, "") : "";
      const rmConstraints = rm ? [
        ...(e.gameVersion || e.mcVersion ? [`Minecraft ${e.gameVersion || e.mcVersion}`] : []),
        ...e.deps.filter((d) => d.modId === rm.id && d.id !== rm.id)
          .map((d) => `${d.id}${d.range ? ` ${formatRange(d.range)}` : ""}`),
      ].filter((x, i, a) => a.indexOf(x) === i) : [];
      const rmTarget = rmWant || (rm?.peers?.length ? `与 ${rm.peers.map((x) => `${x.id}${x.version ? ` ${x.version}` : ""}`).join(" / ")} 兼容的版本` : rmConstraints.length ? `同时满足 ${rmConstraints.join(" / ")} 的兼容构建` : rm?.envs?.length ? `与 ${rm.envs.join(" / ")} 兼容的版本` : "兼容版本");
      const envPeer = rm && /^(?:minecraft|java|forge|neoforge|fabricloader|fabric_loader)$/i.test(rm.peer || "");
      const rmMc = Array.isArray(e.mcMismatch) ? e.mcMismatch.find((x) => x.id === rm?.id) : null;
      const rmText = rm
        ? `另外日志 Fix 要求把 ${rm.name || rm.id} ${rm.version || rm.from || ""} 替换为${rmTarget}${rmMc ? `；当前构建要求 Minecraft ${rmMc.range}` : ""}${rm.peer && !envPeer ? `；当前它还与 ${rm.peer}${rm.peerRange ? ` ${rm.peerRange}` : ""} 的约束冲突${rm.installedPeer ? `（已装 ${rm.installedPeer}）` : ""}` : ""}`
        : "";
      const fixRemoveText = (e.fixRemove || []).map((r) => `移除 ${r.name || r.id}${r.version ? ` ${r.version}` : ""}`);
      const wrongPackages = new Set(depWrongRows.map((r) => r.depId).filter(Boolean));
      const totalPackages = new Set([...allDepIds, ...Array.from(wrongPackages)]).size;
      return {
        fault: depWrongRows.length
          ? `缺少${ids.length > 1 ? "多个" : ""}前置模组，且有依赖版本不对`
          : ids.length > 1 ? "缺少多个前置模组" : bundledApiIds.length ? "缺少 Fabric API 及所需组成模块" : "缺少前置模组",
        evidence: A([
          wrongPackages.size
            ? `日志列出 ${allDepIds.length} 个缺失前置，另有 ${wrongPackages.size} 个已安装依赖版本不符，共涉及 ${totalPackages} 个模组/包：${shown.join("；")}${more}`
            : `日志列出 ${e.deps.length} 条前置缺失要求，涉及 ${grouped.length} 个不同模组/包：${shown.join("；")}${more}`,
          javaTxt ? `另外 ${javaTxt}` : "",
          mcMis,
          rmText,
          depWrongText,
        ]).join("；"),
        steps: A([
          mcFirst,
          ...(hasFixAdd ? [] : grouped.map((g) => {
            if (g.unmerged) return `安装 ${g.id}，同时满足：${[g.range, ...g.unmerged].filter(Boolean).join("、")}`;
            if (!g.range || g.range === "任意版本") return `安装 ${g.id}（选与当前 Minecraft 和加载器匹配的版本）`;
            if (/\*/.test(String(g.range))) return `安装 ${g.id}（日志里版本号被遮挡，按当前 Minecraft 和加载器选择满足要求的构建）`;
            return `安装 ${g.id} ${formatRange(g.range)}`;
          })),
          `一次装齐：${fixTxt}${maskedFixNote}`,
          hasFixAdd
            ? (/add:fabric-api\s/i.test(rawFixTxt)
              ? `日志“Fix/确定了一种可能的解决方法”明确建议 ${rawFixTxt}${maskedFix ? "（部分版本号被遮挡，需按当前 Minecraft 和加载器核对）" : ""}；实际安装按全部约束合并为 ${fixTxt}${explicitFixIds.length < ids.length ? `，其余 ${ids.filter((id) => !explicitFixIds.includes(id)).join("、")} 按上面的要求选版本` : ""}，注意加载器要和当前实例一致，再重新启动游戏`
              : `日志“Fix/确定了一种可能的解决方法”给出了 ${rawFixTxt}${maskedFix ? "（部分版本号被遮挡，需按当前 Minecraft 和加载器核对）" : ""}；安装时按各前置约束合并为 ${fixTxt}，同一前置的多条要求要同时满足，不要分别重复安装，确认加载器与当前实例一致后重新启动`)
            : `在 ${ids.join("、")} 的发布页选与${targetEnv}、加载器匹配的版本，装完重新启动游戏`,
          bundledApiIds.length ? `安装完整 Fabric API，并确认其包含 ${bundledApiIds.join("、")} 的所需版本；合并后的安装目标为 ${fixMap.get("fabric-api") || "满足全部组成模块下限的构建"}，不要采用低于组成模块下限的示例版本，也不要分别重复安装` : "",
          fixRemoveText.length ? `日志的修复操作明确要求：${fixRemoveText.join("、")}；不要改成移除冲突描述中的另一方` : "",
          rm ? `备份并移出 ${rm.name || rm.id} ${rm.version || rm.from || ""} 的旧 jar，再换成${rm.peer && !/^与 /.test(rmTarget) ? `与 ${rm.peer} 兼容的` : ""}${rmTarget}（日志已给出替换建议）${rmMc ? `；当前构建要求 Minecraft ${rmMc.range}，不能原样保留` : ""}；同一时间只保留一个 ${rm.id}，不要让旧版与新版并存` : "",
          ...depWrongSteps,
          duplicateRows.length ? `同日志还发现 ${duplicateRows.map((x) => x.id).join("、")} 重复安装，这是独立副问题；先补前置，再单独保留一份匹配的 jar，同一个 Mod ID 只保留一个` : "",
          javaTxt ? `先把 Java 换成 ${javaTxt.replace(/^.*?需要 Java\s*/, "")}；这一条不解决，只装前置也起不来` : "",
          mcMis && !mcFirst ? `另外把游戏版本或需要更高版本的模组换成互相匹配的构建（${remainingMc.slice(0, 2).map((r) => `${r.name} 要 ${r.range}`).join("、")}）` : "",
        ]),
        notes: A([
          rm ? `日志 Fix 的替换动作必须完整执行：先移出 ${rm.name || rm.id} ${rm.version || rm.from || ""}，再安装满足上述全部约束的新构建，不能只加装新 jar 而保留旧版` : "",
          hasFixAdd ? "Fix 列出的安装项与替换项属于同一套修复，不要只执行其中一部分" : "",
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
    const anyRange = /^(?:\*|任意(?:版本)?|any(?: version)?)$/i.test(String(e.depRange || "").trim());
    const masked = !anyRange && (/\*|\{MINECRAFT_USERNAME\}/.test(String(e.depRange || "")) || /\*|\{MINECRAFT_USERNAME\}/.test(String(e.depActual || "")));
    const fixSelf = (Array.isArray(e.fixAdd) ? e.fixAdd : []).find((f) => {
      const text = String(f);
      return text.startsWith(`${e.depId} `) && !/(?:^|\s)\d+(?:\.\d+)*(?:[-+][\w.]*)?-\s*$/.test(text);
    });
    const structuredRange = e.depMavenRange
      || (e.dependencyIssues || []).find((x) => x.target === e.depId && x.missing)?.range
      || (/^\[\s*>=/.test(e.depRange || "") ? e.depRange : "");
    const depTitle = e.depId === "fabric-api"
      ? (getFact(e, "logHasFabricApi", false) ? "fabric-api" : "Fabric API")
      : e.depId;
    const normalizedRange = String(structuredRange || e.depRange || "").replace(/(\d)-\s*(及以上版本|或更高)/, "$1$2");
    // “0.9.3- 及以上版本”和 Maven “[>=0.9.3-]”里的尾部连字符表示下限写法，
    // 不是可安装版本号；只展示去掉该写法后的下限，不猜测具体最新版本。
    const minimumVersion = normalizedRange.match(/^(?:\[\s*>=\s*|>=\s*)(\d+(?:\.\d+)*)-?\s*\]?$/)?.[1]
      || normalizedRange.match(/^(\d+(?:\.\d+)*)-?\s*(?:及以上版本|或更高)$/)?.[1]
      || "";
    const range = minimumVersion ? `${minimumVersion} 或更高版本`
      : !masked && normalizedRange && !/^(?:\*|任意(?:版本)?|any(?: version)?)$/i.test(normalizedRange.trim())
        ? formatRange(normalizedRange, Boolean(structuredRange)) : "";
    const ver = range ? ` ${range}` : "";
    const needWord = masked && e.depRange
      ? "（日志里要求的版本号被遮挡，已脱敏；原文是大于等于该版本；按当前 Minecraft 和加载器选对应版本即可）"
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
            : `模组 ${who} 需要 ${e.depId === "fabric-api" ? (e.sawFabricApi ? "Fabric API(fabric-api)" : "Fabric API(fabric api)") : e.depId}${ver}${needWord}，但当前没有安装${e.entrypointMissingError && e.missingClass ? `（缺少类 ${e.missingClass}）` : ""}${e.entrypointMissingError && e.missingClass ? `；最终异常为 ${e.entrypointMissingError}: ${e.missingClass}` : ""}`
          : A([
              `缺少前置模组 ${e.depId}${ver}`,
              e.modClass ? `，${e.modClass} 在启动时抛出 "not present, not yet loaded or too old"` : "",
              e.modJar ? `（${e.modJar}）` : "",
              e.modClass ? "，Forge 直接 Unable to launch" : "",
            ]).join(""),
        extra ? `；另外日志还要求：${extra}` : "",
        depWrongText ? `；${depWrongText}` : "",
        masked ? "；相关版本号已脱敏" : "",
      ]).join(""),
      steps: A([
        (e.fixRemove || []).length ? `日志的修复操作明确要求：${e.fixRemove.map((r) => `移除 ${r.name || r.id}${r.version ? ` ${r.version}` : ""}`).join("、")}；不要改成移除冲突描述中的另一方` : "",
        jr.length ? `先把 Java 换成 ${jr[0].range.replace(/^\[|[,)]$/g, "").split(",")[0].replace(/^>=\s*/, "")} 及以上版本；这一条不解决，只装前置也起不来` : "",
        masked
          ? `安装 ${depTitle}，版本要跟上 ${who || "请求它的模组"}（日志里被遮挡，直接看 ${depTitle} 发布页上与当前 Minecraft、加载器对应的那一版）`
            : minimumVersion
              ? `安装 ${depTitle} ${minimumVersion} 或更高版本（选择支持当前 Minecraft 与加载器的构建）`
              : !masked && fixSelf && !structuredRange
                ? `按日志 Fix 建议安装 ${fixSelf}（${depTitle} 放在 mods 里，版本需匹配当前 Minecraft 和加载器）`
                : ver ? `在 ${depTitle} 的发布页选择 ${range.replace(/\s*版本$/, "")}、且支持当前 Minecraft 和模组加载器的版本` : `在 ${depTitle} 的发布页选择支持当前 Minecraft 和模组加载器的版本`,
        mcUniq.length
          ? `另外把 ${mcUniq.map((r) => `${String(r.name || r.id).toLowerCase() === "minecraft" ? r.id : r.name}（日志要求 Minecraft ${r.range}）`).join("、")} 换成支持当前 Minecraft ${Array.from(new Set(mcUniq.map((r) => r.actual))).join(" / ")} 的构建；这与上面的前置安装必须同时完成，不能只改其中一项。若坚持使用其要求的 Minecraft ${mcUniq[0].range}，则另建对应实例，把游戏、加载器、模组和前置成套更换`
          : "",
        who || mcUniq.length
          ? `不需要这些模组的话，可以一起移除：${Array.from(new Set([who, ...mcUniq.map((r) => String(r.name || r.id).toLowerCase() === "minecraft" ? r.id : r.name)].filter((x) => x && String(x).toLowerCase() !== "minecraft"))).join("、")}${mcUniq.some((r) => String(r.name || r.id).toLowerCase() === "minecraft") || String(who).toLowerCase() === "minecraft" ? "；Minecraft 游戏本体不是可移除模组" : ""}`
          : "",
        ...depWrongSteps,
        duplicateRows.length ? `同日志还发现 ${duplicateRows.map((x) => x.id).join("、")} 重复安装，这是独立副问题；先补前置，再单独保留一份匹配的 jar，同一个 Mod ID 只保留一个` : "",
        extra || depWrongRows.length ? "以上几条要一起改完再启动，Fabric 会一次性拒绝" : "",
      ]),
      notes: [mcUniq.length
        ? "缺失前置与 Minecraft 版本约束是同一组阻塞条件：保留当前游戏时需同时换用兼容模组，只有整套迁移到新 Minecraft 实例才是另一条路线"
        : depWrongRows.length
          ? "缺失前置与版本不符项属于同一组加载阻塞条件，必须一起修复；日志没有给出 Minecraft 版本约束时，不要额外更换游戏本体"
          : "日志只证明前置缺失，没有给出版本不符或 Minecraft 版本约束；不要额外更换游戏本体"],
    };
  }

  if (e.type === "keymapping_api_mismatch") {
    return {
      fault: `${e.keymappingMod || '业务模组'} 的按键注册 API 与当前 Minecraft 不匹配`,
      evidence: e.finalEvidence?.raw || 'KeyBinding 构造方法签名不匹配',
      steps: [
        `更新 ${e.keymappingMod || '该模组'} 到明确支持当前 Minecraft 与加载器的构建，核对 KeyBinding 构造参数和按键映射 API`,
        '备份后临时移出该模组验证；不要通过重装游戏核心或删除 KeyBinding 来修复',
        '保留完整 NoSuchMethodError 签名和入口栈，反馈给对应维护者',
      ],
      notes: ['失败发生在客户端入口初始化，尚未进入世界；签名不匹配不是按键文件损坏'],
    };
  }

  if (e.type === "forge_config_registration") {
    return {
      fault: `${e.configCallerMod ? `${e.configCallerMod} 经 ` : ''}${e.configMod || '业务模组'} 在 Forge 配置注册阶段调用失败`,
      evidence: e.finalEvidence?.raw || 'Where is minecraft???!',
      steps: [
        `对齐 ${e.configCallerMod || '调用方'}、${e.configMod || '配置库'} 与当前 Forge 的版本；配置注册时模组容器尚未激活，不能仅凭一条 RuntimeException 断言配置库单独损坏`,
        '备份后临时移出该模组验证，并保留 Fragmentum/ForgeConfigService 的完整初始化栈',
        '若刚更新 Forge 或配置库，先恢复此前配套版本；不要修改游戏核心 jar',
      ],
      notes: ['这是配置注册调用链失败，不是存档或按键映射问题'],
    };
  }

  if (e.type === "keymapping_npe") {
    const mod = e.keyModName || e.keyModId || "该模组";
    return {
      fault: `${mod} 的按键处理器在未连接服务器时发送网络包，触发空指针崩溃`,
      evidence: A([
        e.keyNpeLine ? `崩溃报告原文：${e.keyNpeLine}` : "崩溃报告里是 NullPointerException：客户端连接为 null",
        "；也就是 Minecraft.getInstance().getConnection() 为 null，游戏还没连上世界",
        e.keyModClass ? `；调用它的模组类是 ${e.keyModClass}.${e.keyModMethod || ""}` : "",
        "，由 net.minecraft.client.KeyMapping 的按键回调触发",
      ]).join(""),
      steps: A([
        `先把 ${mod} 的 jar 从 mods 移出去启动，确认不进世界时按这个键不会再崩`,
        "如果是在主菜单 / 加载界面按了某个按键：进世界之后再按同一个键，看是否只在该模组检查连接的地方崩",
        `把 ${mod} 更新到与当前 Minecraft / 加载器版本匹配的构建；更新后仍然崩就暂时不用它的快捷键`,
        "不要靠改 JVM 参数或 Java 版本解决，这不是内存或 Java 问题",
      ]),
      notes: [
        "崩溃发生在游戏连接为空时（例如主菜单），不是进世界后网络断开导致的",
      ],
    };
  }

  if (e.type === "runtime_index") {
    return {
      fault: "游戏读取按键状态时下标越界，实时异常堆栈只有原版和加载器帧",
      evidence: A([
        e.indexMessage ? `IndexOutOfBoundsException: ${e.indexMessage}` : "java.lang.IndexOutOfBoundsException（无异常消息）",
        e.indexFrames?.length ? `；真实调用链 ${e.indexFrames.join(" → ")}` : "",
        "；没有可归属到第三方模组的调用帧",
      ]).join(""),
      steps: [
        "先复现崩溃前的操作：是否在加载世界或关闭界面时按下按键；若可避免该操作，先正常进入世界",
        "用未修改按键绑定、未安装全局按键/输入类模组的测试副本对照，确认是否是输入状态切换期间发生越界",
        "仍可复现时保留这段实时异常堆栈和同一时间的崩溃报告，向对应 Minecraft/加载器维护者反馈 InputConstants.isKeyDown 调用链",
      ],
      notes: ["本日志没有非原版模组帧，不能点名或要求更新某个模组；索引越界也不是 Java 堆内存不足"],
    };
  }

  if (e.type === "array_index_bounds") {
    const owner = e.chunkGenMod || e.arrayOwner || e.finalAttributedMod || e.modId || "";
    const biome = /Biome/i.test(e.chunkGenDesc || '') || /Biome decoration|Biome\.decorate|\bBiome\b/i.test(e.finalEvidence?.raw || "");
    return {
      fault: biome
        ? `${owner ? `${owner} 在` : ""}群系装饰阶段触发数组索引越界`
        : `${owner ? `${owner} 触发` : "运行时发生"}数组索引越界`,
      evidence: A([
        e.finalEvidence?.raw ? `最终异常：${e.finalEvidence.raw}` : "最终异常为 IndexOutOfBoundsException",
        biome ? "；崩溃描述为 Biome decoration，故障发生在世界生成/群系装饰路径" : "",
        owner ? `；可归属调用方为 ${owner}` : "；日志没有可确认的业务模组调用方",
      ]).join(""),
      steps: [
        biome ? "先用备份存档在新世界复现，区分世界生成数据问题与进世界后的装饰问题" : "保留完整崩溃报告与复现操作，确认越界发生前的最后一个动作",
        owner ? `把 ${owner} 更新到与当前 Minecraft、加载器及世界生成组件匹配的构建；若最近才出现，用更新前版本做对照` : "用最近改动前后的模组组合做对照，不要仅凭异常类名点名模组",
        "不要通过扩大数组或修改存档来绕过；若更新后仍复现，附上 Description、首个 Caused by 和完整调用栈反馈给对应组件",
      ],
      notes: ["索引越界不是 Java 堆内存不足；最终报告之外的后置异常不能覆盖这个根因"],
    };
  }

  if (e.type === "suspected_mod") {
    if ((e.relatedStackMods || []).length > 1) {
      const mods = e.relatedStackMods;
      return {
        fault: `同一渲染调用链涉及 ${mods.join(" 与 ")}，不能认定单一责任模组`,
        evidence: A([
          e.exceptionType ? `${e.exceptionType}: ${e.exceptionMsg || "（无消息）"}` : e.finalEvidence?.raw || "",
          `崩溃栈同时包含 ${mods[0]} 的 ConditionalSwing.doTest 与 ${mods[1]} 的 TlmHeartDemonRenderer 渲染调用`,
          "两者都出现在最终报告中，但日志不足以证明哪一方单独造成 Invalid hand null",
        ]).join("；"),
        steps: [
          `在测试副本中分别临时移出 ${mods[0]} 与 ${mods[1]} 对照，确认是哪条兼容路径触发无效手势`,
          `保留另一方时单独更新触发问题的模组，核对 Minecraft、Forge 与 GeckoLib 配套版本`,
          "若只有两者同时启用才复现，优先反馈给整合包维护者，附上完整渲染栈和双方版本",
          "不要仅凭 Suspected Mod 列表删除一个模组后宣称已修复",
        ],
        notes: ["TLM 的条件动画帧和小龙翔的渲染帧都是直接证据；本方案没有把列表中的其它模组列为责任方"],
      };
    }
    if (/maximum value must be greater than the minimum value/i.test(e.exceptionMsg || e.finalEvidence?.raw || '')
        && /SliderControl|FullscreenResolutionHelper/.test(e.finalAttributedFrame || e.frameModClass || '')) {
      return {
        fault: "Embeddium 创建全屏分辨率滑杆时给出非法的最小/最大值范围",
        evidence: e.finalEvidence?.raw,
        steps: [
          "先更新 Embeddium 到与当前 Minecraft、加载器及渲染组件配套的构建；异常发生在它自己的 SliderControl 范围校验",
          "同时核对 FancyMenu 与 Embeddium 的兼容版本；FancyMenu 是后续 GUI 分发参与者，不能仅凭 Suspected Mod 列表认定它调用 Embeddium",
          "若更新后仍复现，在备份实例中临时移出 FancyMenu 对照，再单独验证 Embeddium 默认设置",
        ],
        notes: ["最终直接失败帧是 Embeddium 的 SliderControl/FullscreenResolutionHelper，不是 FancyMenu 的下游调用"],
      };
    }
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
    const mod = (e.renderTargetLifecycle && e.frameMod) || frameOverride || (e.multiSuspected ? e.modId : e.finalAttributedMod || e.modId);
    const callee = ((frameOverride || e.renderTargetLifecycle) && e.frameModCallee && e.frameModCallee !== mod) ? e.frameModCallee : "";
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
        e.finalFrameAttribution && !frameOverride
          ? `最终崩溃报告的调用帧属于 ${mod} ${cleanVersion(e.modVersion)}，早期“跳过 jar”或依赖检查警告不能覆盖这次运行时崩溃`
          : (frameOverride || e.renderTargetLifecycle)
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
      steps: /Registry is already frozen/i.test(e.rootCauseMsg || "")
        ? [
            `先更新或回退 ${mod} 到与当前 Minecraft、加载器及 Connector 配套的版本；日志显示它在注册表冻结后仍尝试注册方块或方块实体`,
            "如果实例使用 Sinytra Connector 运行 Fabric 模组，同时更新 Connector；必要时在测试副本中暂时移出 Connector 及其 Fabric 模组对照",
            `确认 ${mod} 的注册代码只在加载阶段执行后，再启动游戏；早期被跳过的 Fabric jar 不是这份最终报告的根因`,
          ]
        : callee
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
    if (e.watchdogRecovered && e.watchdogKind !== 'server-tick' && !e.watchdogCausalityUnproven) {
      return {
        fault: "关闭阶段出现 watchdog 报告，但随后已完成正常关服",
        evidence: A([e.watchdogDesc || "Client shutdown from post-main", "同次日志在报告后完成玩家保存、世界保存和 Stopping!，没有最终崩溃或失败退出"]).join("；"),
        steps: ["若每次退出都出现该报告，保留完整关闭日志并更新到与当前游戏配套的渲染、UI 或关闭优化组件", "这份日志没有证明存档损坏；再次正常进出世界并确认存档可读取"],
        notes: ["watchdog 报告是关闭阶段警告，不能覆盖随后已完成的正常关闭流程"],
      };
    }
    if (e.watchdogEvidenceIncomplete) {
      return {
        fault: "游戏关闭阶段出现 ModernFix watchdog 活动（触发行未保留）",
        evidence: A([
          e.watchdogError ? `线程转储：${e.watchdogError}` : "ModernFix integrated server watchdog 正在生成线程转储",
          "；日志没有保留 single server tick / shutdown timeout 触发行，不能仅凭线程存在认定具体超时原因",
        ]).join(""),
        steps: [
          "先备份存档并等待正常关闭；若进程仍卡住，记录 watchdog 线程转储前后的最后操作",
          "更新或回退 ModernFix，确认它与当前 Minecraft、加载器配套",
          "复现时导出完整 latest.log 与崩溃报告，重点核对 watchdog 前的世界生成、保存和渲染任务",
        ],
        notes: ["已确认 watchdog 参与关闭阶段，但具体超时对象与因果尚未由这份日志证明"],
      };
    }
    const watchdogFacts = A([
      e.watchdogDesc ? `崩溃报告描述：${e.watchdogDesc}` : "",
      e.watchdogError ? `异常：${e.watchdogError}` : "",
      e.watchdogThread ? `日志线程：${e.watchdogThread}` : "",
      e.watchdogSaving ? `关闭前保存流程出现过维度 ${e.lastDimension || "（日志未注明）"}（不代表已完整写入）` : "",
      e.watchdogContext || "",
    ]);
    return {
      fault: e.watchdogKind === 'server-tick' ? "服务器 tick 超时并触发 watchdog" : "关闭游戏超时（Client shutdown watchdog）",
      evidence: A([
        watchdogFacts.length ? watchdogFacts.join("；") : "关闭游戏时触发了 Client shutdown watchdog",
        e.watchdogKind === 'server-tick' ? "；ModernFix 记录单个服务器 tick 超过阈值，并输出线程转储" : "；Client shutdown watchdog 线程在等待游戏关闭时超时并生成了崩溃报告",
      ]).join(""),
      steps: A([
        "先等待正常关闭完成；若必须强制结束，备份存档，因为未保存内容仍可能丢失",
        e.watchdogKind === 'server-tick'
          ? `核对 tick 超时前的世界生成与卸载任务${e.watchdogMod ? `，线程转储指向 ${e.watchdogMod}` : ""}；更新该组件到与当前游戏配套的构建，或临时关闭其世界生成/卸载功能做对照`
          : "每次退出都卡的话，先关闭光影或换一个渲染器再试",
        e.watchdogContext
          ? `Distant Horizons 的锁等待和世界生成异常只是上下文${e.watchdogCausalityUnproven ? "，尚未证明它导致 watchdog" : ""}；先在副本中关闭 DH 世界生成验证，不要直接删除存档`
          : "如果仍然卡住，请更新或移除最近加入的渲染、UI 类模组",
        "保留关闭阶段的完整日志，确认 watchdog 前最后一个正在执行的保存、世界生成或渲染任务",
      ]),
      notes: [e.watchdogContext
        ? "watchdog 是终止结果；DH 世界生成异常与锁等待需分别验证因果，保存流程出现过也不代表所有写入均已成功"
        : "日志显示关闭流程超时，不等于已经证明主线程卡死；保存流程出现过也不代表所有写入均已成功，强制关闭前仍应备份存档"],
    };
  }

  if (e.type === "jvm_broken") {
    if (e.javaRuntimeNativeLib) {
      return {
        fault: "Java 运行时的字体本地库（fontmanager）无法加载",
        evidence: e.finalEvidence?.raw || "no fontmanager in system library path",
        steps: [
          "在启动器中重新下载或切换一套完整、与当前系统和 CPU 架构匹配的 Java 运行时",
          "核对日志点名的 Java bin 目录与 java.library.path，清理损坏或仍在安装中的运行时后重启",
          "不要通过移除游戏模组或下载所谓兼容模组修复 Java 自带的字体库",
        ],
        notes: ["失败位于 Java 运行时字体库加载链，不是业务模组缺失；早期 Fabric 依赖冲突仍需单独处理"],
      };
    }
    const inst = e.instance ? `（${e.instance}）` : "";
    if (e.javaNativeMismatch) {
      const lib = e.javaNativeLib ? `（${e.javaNativeLib}）` : "";
      const what = /^lib\w+\.(?:so|dll|dylib)$/i.test(e.javaNativeClass || "")
        ? `JVM 运行时符号 ${e.javaNativeMethod || ""}`
        : `${e.javaNativeClass || "Java 内部类"}.${e.javaNativeMethod || "native 方法"}`;
      return {
        fault: `Java 运行时文件与本地实现不匹配${getFact(e, "logHasUnsatisfiedLinkError", false) ? "（UnsatisfiedLinkError）" : ""}`,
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
        notes: ["这是 Java 启动环境本身的 native 链接失败；当前日志没有指向涉及模组"],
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
        notes: ["这是 Java 安装本身缺文件；当前日志没有指向涉及模组"],
      };
    }
    if (e.vmReason) {
      const rt = A([e.javaRuntime ? `Java Runtime: ${e.javaRuntime}` : "", e.mcVersion ? `Minecraft ${e.mcVersion}` : ""]).join(" / ");
      const mem = Array.isArray(e.jvmMemArgs) && e.jvmMemArgs.length ? `（日志里当前是 ${e.jvmMemArgs.join(" / ")}）` : "";
      const evidenceText = [e.vmOptionError, e.invalidJvmOption, typeof e.evidence === "string" ? e.evidence : JSON.stringify(e.evidence || "")].filter(Boolean).join("；");
      const optionError = evidenceText.match(/Missing \+\/- setting for VM option ['"]([^'"]+)['"]/i);
      const badOption = optionError?.[1] || evidenceText.match(/(?:^|\s)-XX:(DisableExplicitGC)(?=\s|$)/)?.[1] || "";
      const invalidOptionPage = e.suspectPage === "jvm-option-invalid";
      return {
        fault: badOption ? `JVM 启动参数缺少开关符号（-XX:${badOption}）` : "Java 虚拟机无法创建（Could not create the Java Virtual Machine）",
        evidence: `启动器调用 JVM 时直接报 ${optionError?.[0] || e.vmOptionError || e.invalidJvmOption || "Could not create the Java Virtual Machine"}${rt ? `（${rt}）` : ""}${mem}；JVM 在游戏加载前就拒绝启动`,
        steps: [
          badOption ? `先修正 JVM 启动参数：把 -XX:${badOption} 改成 -XX:+${badOption}（启用该行为）或 -XX:-${badOption}（禁用该行为），按原用途二选一；也可删除这一项恢复启动器默认值，保存后再启动`
            : invalidOptionPage ? "排查实验（不是已确认修复）：先备份并恢复默认 JVM 参数后复测；日志没有给出具体非法 -XX 名称，不要凭空补写 +/-"
            : "先恢复启动器默认 JVM 参数，移除不完整或手写的 -XX 选项后再启动",
          "先换一个完整的 64 位 Java 运行时（版本按该 Minecraft / 加载器的要求选），再启动",
          `把内存上限调低${mem}：先减半再试，排除设备内存不足`,
          "核对 JVM 启动参数和 javaagent 配置，移除重复或损坏的条目；日志没有点名具体模组，不要按名称盲删",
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
    if (e.javaSeLib) {
      return {
        fault: `Java 运行时缺少本地库（${e.javaSeLib}）`,
        evidence: `Error occurred during initialization of VM；java.lang.UnsatisfiedLinkError: no ${e.javaSeLib} in java.library.path${inst}`,
        steps: [
          "在 FCL 版本设置里换一套完整、匹配当前系统和 CPU 架构的 Java 运行时",
          "列表里没有合适的 Java，就先重新下载/导入一份完整运行时",
          "不要先移除模组或修改游戏配置，这个错误发生在 JVM 初始化阶段",
        ],
        notes: ["日志只证明当前 Java 运行时找不到 zip 本地库，不能据此推断具体游戏版本或模组问题"],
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
      fault: "Java 虚拟机初始化失败，运行时核心库加载异常",
      evidence: `${e.jvmRuntimeError || "Error occurred during initialization of VM"}${inst}；日志未证明具体哪个 Java 文件损坏`,
      steps: [
        "在启动器的 Java 版本设置中核对当前运行时文件是否完整，并用同一 Minecraft 版本支持的完整 Java 运行时对照启动",
        "具体用哪个 Java 以日志里加载器声明的要求为准；日志里没写就按该 Minecraft 版本对应的大版本选",
        "列表里没有合适的 Java，就先下载或导入一个；仍失败时核对日志点名的 rt.jar 等运行时文件",
        "不要先移除模组、改内存或换渲染器；当前证据只证明 VM 初始化失败，不能直接认定 Java 已损坏",
      ],
    };
  }

  if (e.type === "window_init_timeout") {
    return {
      fault: "Forge 早期图形窗口初始化超时",
      evidence: "Failed to initialize graphics window with current settings；Timed out trying to setup the Game Window；随后 DisplayWindow.initWindow 抛出 IllegalStateException，是窗口创建失败的包装异常",
      steps: [
        "先更新显卡驱动，并在启动器中换一个可用的渲染器对照测试",
        "确认渲染器、Minecraft 与 Forge 版本配套；临时关闭光影并移出最近新增的渲染类模组后再试",
        "检查显示分辨率与全屏设置，先用窗口模式和一个常见分辨率复现",
        "仍失败时保留完整早期显示日志，向渲染器或 Forge 维护者反馈；不要先排查注册表或存档",
      ],
      notes: ["失败发生在注册表和世界加载之前，不是模组正文或存档问题"],
    };
  }

  if (e.type === "glfw_profile") {
    return {
      fault: "所有候选 OpenGL 版本都无法创建窗口（GLFW profile 失败）",
      evidence: A([
        "Failed to find a valid GLFW profile",
        e.glfwProfiles && e.glfwProfiles.length ? `；已逐一尝试 GL ${e.glfwProfiles.join("、")}` : "",
        "；Failed to create a GLFW window with any profile",
      ]).join(""),
      steps: A([
        "先更新显卡驱动，并确认启动器使用的渲染器与当前 Minecraft、加载器版本匹配",
        "在启动器中换一个可用的渲染器对照测试；若默认走 OpenGL，优先排除驱动或渲染器兼容性问题",
        "关闭光影并暂时移出最近新增的渲染类模组，再复现一次",
        "仍然失败时保留完整日志，向渲染器或启动器维护者反馈尝试过的 GL 版本列表",
      ]),
      notes: ["失败发生在创建游戏窗口阶段，还没有进入模组正文；不要先删存档或盲目补前置"],
    };
  }

  if (["old_lwjgl_sdl", "sdl_lwjgl_missing"].includes(e.type)) {
    const fcl = e.fclVersionCode ? `FCL Version Code ${e.fclVersionCode}，` : "";
    if (/^libSDL3\.so$/i.test(e.libName || "")) {
      return {
        fault: "LWJGL 的 SDL3 运行库加载失败（libSDL3.so）",
        evidence: `${fcl}UnsatisfiedLinkError: ${e.lib || "libSDL3.so"}；SDL3 属于 LWJGL 图形运行库的本地依赖，日志只证明该运行库加载失败，不能单凭它断定 LWJGL 版本过旧`,
        steps: [
          `更新${launcherLabel(e)}与当前 Minecraft 配套的 LWJGL / SDL3 运行库组件，再重新启动`,
          "核对 libSDL3.so 是否完整、与设备 CPU 架构匹配，并由启动器重新下载 natives；不要手动混用其它实例的库",
          "若仍失败，换用支持当前 Minecraft 的另一套完整 Java / 图形运行库做对照，并保留完整日志反馈启动器维护者",
        ],
        notes: ["先处理 LWJGL 配套的 SDL3 运行库本身；没有进一步证据时不要把 LWJGL 过旧当成确定结论"],
      };
    }
    if (e.sdlUnsatisfied) {
      return {
        fault: `SDL 本地库加载失败（找不到 ${e.missingLib || "SDL 本地库"}）`,
        evidence: A([
          `${fcl}UnsatisfiedLinkError: Failed to locate library: ${e.missingLib || "SDL 本地库"}`,
          "；日志只能确认库未被定位，不能单独证明具体缺失位置或启动器版本",
        ]).join(""),
        steps: [
          "尝试更新 FCL 到最新版，并核对当前 Minecraft 版本配套的 LWJGL natives 运行库是否完整",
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
      fault: "当前运行时的 LWJGL classpath 缺少 SDL 后端类",
      evidence: A([
        fcl,
        quoted,
        "；日志证明这些类未能在运行时 classpath 中加载，不能单独区分 LWJGL 版本过旧、运行库不完整或实例组合不匹配",
      ]).join(""),
      steps: [
        "更新 FCL 并核对当前 Minecraft 版本配套的 LWJGL 运行库，排除旧版或不完整构建",
        "已经是新版就在 FCL 删除该版本重新安装，让启动器重新下载 LWJGL 和 natives",
        "如果仍然失败，核对实例的 Minecraft 版本是否和启动器/运行库版本配套，必要时换回受支持的游戏版本",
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

  if (e.type === "loader_restart") {
    return {
      fault: "加载器完成更新后请求重启游戏",
      evidence: "日志包含 ForkedNeedsRestartUI.exit 主动请求重启，并由 FMLSecurityManager$ExitTrappedException 包装退出；这不是加载失败",
      steps: ["让启动器完成它要求的重启，再进入游戏确认新组件已生效", "若同一更新反复下载并请求重启，保留下载与版本日志向整合包维护者反馈"],
      notes: ["这次退出是加载器主动请求的重启生命周期，不应按普通崩溃处理"],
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

  if (e.type === "module_name_conflict") {
    const runtimeModule = /^(?:java\.[\w.]+|jsr\d+)$/i.test(e.moduleName || "");
    const culprit = runtimeModule || /^(?:minecraft|client|server)$/i.test(e.moduleName || "")
      ? `同时读取多个 ${e.duplicateModuleName} 的提供方（${e.moduleName || "报错模块"} 是运行时模块名，不是具体 jar）`
      : `与 ${e.moduleName || "报错模块"} 对应的 jar`;
    return {
      fault: `JVM 模块名冲突（${e.duplicateModuleName}）`,
      evidence: e.moduleConflictMessage || `java.lang.module.ResolutionException: Module ${e.moduleName} reads more than one module named ${e.duplicateModuleName}`,
      steps: A([
        runtimeModule || /^(?:minecraft|client|server)$/i.test(e.moduleName || "")
          ? `先核对启动器附带的 Java 运行时与 libraries 是否配套；${e.moduleName} 是运行时模块名，不要把它当成 mods 中的 jar 或模组 ID 移出`
          : `先在 mods 中找到并备份移出 ${culprit}，再启动做对照；日志把它报成同时读取两个 ${e.duplicateModuleName} 模块，应先隔离这个具体 jar`,
        `若隔离后不再报错，检查父 jar 的 Jar-in-Jar 目录是否还内嵌了另一个声明为 ${e.duplicateModuleName} 的库；分别查看父 jar 与内嵌库的模块描述，不要仅凭文件名判断`,
        `核对运行时 libraries 是否还提供了另一个 ${e.duplicateModuleName}。这些库可能是游戏或加载器正常运行所需文件，不要直接删除；优先更换不再内嵌冲突库的构建`,
        "确认重复提供方后，由启动器重新校验并生成当前版本的 libraries；仍失败再重装整合包，不需要手动拼接模块参数",
      ]),
      notes: ["模块名冲突发生在 JVM 模块解析阶段，游戏尚未进入主菜单；日志没有点名具体冲突 jar，不能据此移除 JDK 模块或断言某个模组损坏"],
    };
  }

  if (e.type === "log4j_linkage") {
    return {
      fault: "Log4j 与启动器/Forge 的崩溃报告组件不兼容",
      evidence: A([
        e.log4jMember ? `NoSuchMethodError: ${e.log4jMember}` : "NoSuchMethodError: ThrowableProxy.formatExtendedStackTraceTo",
        "；调用帧为 ModLauncher TransformingThrowablePatternConverter → Forge CrashReportExtender → CrashReport",
        "；异常发生在生成崩溃报告扩展栈时，日志没有给出游戏模组调用帧",
      ]).join(""),
      steps: [
        "对齐启动器、Forge 与 Java 运行时自带的 Log4j API/core 版本，避免混用不同启动器或加载器的 libraries",
        "用启动器重新生成或修复当前 Forge 版本的 libraries，不要只替换任意一个 log4j jar",
        "若更新加载器后出现，回退到之前可正常启动的启动器与 Forge 组合",
        "保留包含最初 InvocationTargetException 的完整日志，向启动器或 Forge 维护者反馈日志组件版本",
      ],
      notes: ["这是崩溃报告格式化阶段的继发链接错误，不能据此点名或移除游戏模组"],
    };
  }

  if (e.type === "module_split_package") {
    const secondaryDeps = [
      ...(e.dependencyIssues || []).filter((x) => x.relation === "requires" && x.actual === "[MISSING]"),
      ...(e.depIssues || []).filter((x) => x.missing !== false && (!x.actual || x.actual === "[MISSING]")).map((x) => ({ requester: x.modId, target: x.id, range: x.range, actual: "[MISSING]" })),
      ...(e.missingDepRows || []).map((x) => ({ requester: x.modId, target: x.id, range: x.range, actual: x.actual })),
    ];
    const secondaryDepText = Array.from(new Map(secondaryDeps.map((x) => [`${x.requester}:${x.target}:${x.range}`, x])).values())
      .map((x) => `${x.requesterName || x.requester} 需要 ${x.targetName || x.target} ${visibleRequirement(x.range)}，当前缺失`).join("；");
    const sodium = /sodium/i.test(`${e.splitModA} ${e.splitModB}`);
    const runtimeLibraries = !sodium && e.splitMode !== "contains"
      && (/^(?:java\.[\w.]+|jsr\d+)$/i.test(e.splitModA) || /^(?:java\.[\w.]+|jsr\d+)$/i.test(e.splitModB));
    if (runtimeLibraries) {
      return {
        fault: `启动器模块库重复导出包（${e.splitModA} / ${e.splitModB} → ${e.splitPackage}）`,
        evidence: A([`Error while resolving modules. java.lang.module.ResolutionException: Modules ${e.splitModA} and ${e.splitModB} export package ${e.splitPackage} to module ${e.splitTarget}`, secondaryDepText ? `；另有独立加载阻塞：${secondaryDepText}` : ""]).join(""),
        steps: [
          "先确认启动器使用的 Java 运行时与随启动器附带的 libraries 是否来自同一套安装，不要单独替换其中一个模块 jar",
          ...(secondaryDeps.length ? [`另行补齐独立缺失前置：${secondaryDepText}；它们不是 split package 的根因，但补齐模块冲突后仍会阻塞启动`] : []),
          `更新或完整重装启动器及其运行时/libraries，让 ${e.splitModA} 与 ${e.splitModB} 恢复为启动器配套的一组模块`,
          "若问题在更新后出现，回退到之前可正常启动的启动器版本；保留实例配置，不必先删除游戏模组",
          "仍无法启动时，把完整模块解析栈和启动器版本反馈给启动器维护者，确认应由哪一套运行时模块提供该包",
        ],
        notes: ["冲突发生在启动器/Java 运行时模块层，不是模组缺前置；日志没有证明更新某一个目标组件就能解决它"],
      };
    }
    if (e.splitMode === "contains" && /spongepowered/i.test(e.splitModB)) {
      return {
        fault: `${e.splitTarget} 内嵌的包与 Mixin 模块冲突（${e.splitPackage}）`,
        evidence: `java.lang.module.ResolutionException: Module ${e.splitModA} contains package ${e.splitPackage}, module ${e.splitModB} exports package ${e.splitPackage} to ${e.splitTarget}`,
        steps: [
          `检查 ${e.splitTarget} 的构建是否内嵌了旧版 ${e.splitModB} 或其类，优先更换不重复打包该模块的正式构建`,
          "同时核对实例中其他模组的 Minecraft 版本；混入不同游戏版本的构建也可能改变模块解析结果",
          `不要试图通过安装或升级一个同名“${e.splitModB}”普通模组来解决；这里是 Java 模块提供方与 ${e.splitTarget} 的包冲突`,
          "更换构建后重新启动；若仍冲突，保留模块解析栈和完整模组清单反馈给整合包维护者",
        ],
        notes: [`冲突包是 ${e.splitPackage}；日志没有证明应把 ${e.splitModB} 当普通用户模组做版本对齐`],
      };
    }
    return {
      fault: `模块重复导出包（${e.splitModA} / ${e.splitModB} → ${e.splitTarget}）`,
      evidence: e.splitMode === "contains"
        ? `java.lang.module.ResolutionException: Module ${e.splitModA} contains package ${e.splitPackage}, module ${e.splitModB} exports package ${e.splitPackage} to ${e.splitTarget}`
        : `java.lang.module.ResolutionException: Modules ${e.splitModA} and ${e.splitModB} export package ${e.splitPackage} to module ${e.splitTarget}`,
      steps: A([
        e.splitMode === "contains"
          ? `${e.splitTarget} 自己已经带着 ${e.splitPackage}，又收到 ${e.splitModB} 导出的同一个包，是两边版本不配套`
          : `${e.splitTarget} 同时收到 ${e.splitModA} 和 ${e.splitModB} 导出的 ${e.splitPackage}，当前模块路径存在重复提供方`,
        sodium ? "核对 Sodium 与 sodium_service 是否同属一套构建，并换成与当前游戏、Mixin 配套的版本" : `核对 ${e.splitModA} / ${e.splitModB} 各自由哪个组件提供；优先采用不再重复打包 ${e.splitPackage} 的配套构建，不要同时保留两个提供方`,
        e.splitMode === "contains" ? `若确认 ${e.splitTarget} 内嵌了重复包，再更新它或移除其重复打包内容；不要盲目升级其它模块` : `确认冲突由 ${e.splitModA} 或 ${e.splitModB} 引起后，更新或临时移除其中一方；日志本身不能证明必须先升级 ${e.splitTarget}`,
        "如果不清楚模块归属，先备份模组目录并请整合包维护者确认版本组合，不要只删一个 jar 碰运气",
      ]),
      notes: [
        "这是 Java 模块层的包冲突（Split package），不是缺前置，也不是 Java 版本太低",
        `优先核对 ${Array.from(new Set(e.splitMode === "contains" ? [e.splitTarget, ...(e.splitModB && e.splitModB !== e.splitTarget ? [e.splitModB] : [])] : [e.splitModA, e.splitModB])).join(" 或 ")} 的构建与模块路径；日志不能证明必须先改其中某一方，也不是改 JVM 参数就能解决`,
      ],
    };
  }

  if (e.type === "unsupported_look_feel") {
    return {
      fault: "Swing 界面主题不受当前 Java 环境支持（owo-sentinel 崩溃窗口）",
      evidence: `${e.lafName ? `javax.swing.UnsupportedLookAndFeelException: [${e.lafName}] not supported on this platform` : "UnsupportedLookAndFeelException: GTK look and feel not supported on this platform"}，启动器随后输出 Error thrown while opening sentinel! Exiting${e.sentinelFrame ? `（弹窗入口 ${e.sentinelFrame}）` : ""}`,
      steps: [
        "先更新启动器到最新版，并在启动器设置中检查是否使用了当前运行环境不支持的 Swing 主题或界面组件",
        "若确认是 GTK 主题不可用，可在测试副本中为启动器指定另一种当前 Java 环境实际支持的 Swing 主题；不要照搬其它平台的类名",
        "仍失败时用官方启动器或当前设备支持的运行环境对照复现，保留 UnsupportedLookAndFeelException 完整堆栈反馈维护者",
        "不要仅凭 owo-sentinel 弹窗帧删除某个业务模组；它只是显示启动失败的界面组件",
      ],
      notes: [
        "注入参数的位置是启动器的“Java 参数 / JVM 参数”，不是游戏内设置",
        "这是 Java Swing 界面主题失败，不是模组报错、存档损坏或显卡问题；sentinel 只是崩溃窗口，不是崩因",
      ],
    };
  }

  if (e.type === "launcher_ui_layout") {
    return {
      fault: "Android 启动器界面布局测量触发空指针",
      evidence: A([
        "java.lang.NullPointerException 发生在 StaticLayout / SwitchCompat 的布局测量路径",
        e.uiFrame ? `调用链停在 ${e.uiFrame}` : "调用链只有 Android / AndroidX 框架帧",
      ]).join("；"),
      steps: [
        "完全退出启动器后重开，切回触屏操作并进入触发问题的界面",
        "更新启动器到最新版；若刚切换主题、字体或外接键盘，先恢复默认设置对照",
        "记录设备型号、启动器版本和触发界面，向启动器维护者反馈这段 Android 布局栈",
      ],
      notes: ["调用链没有 Minecraft、加载器或业务模组帧，不能据此更新游戏模组或修改渲染设置"],
    };
  }

  if (e.type === "launcher_ui_focus") {
    return {
      fault: "Android 启动器界面焦点分发失败",
      evidence: A([
        "IllegalStateException: focus search returned a view that wasn't able to take focus!",
        e.uiFrame ? `调用链停在 ${e.uiFrame}` : "调用链只有 Android TextView / View / ActivityThread 框架帧",
        e.device ? `设备 ${e.device}` : "",
      ]).join("；"),
      steps: [
        "切回触屏操作，完全退出启动器后重开，再进入游戏设置界面",
        "更新启动器到最新版；若刚切换过输入法或外接键盘，先断开后对照",
        "记录触发的界面、设备型号与外接输入设备，向启动器维护者反馈这段 Android 焦点栈",
      ],
      notes: ["日志没有 Minecraft、加载器或模组调用帧，不能据此要求更新模组或修改游戏渲染设置"],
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
          `把 ${hostPkg || "该 App"} 更新到最新版，或联系作者让它给 Activity 声明 AppCompat 系主题`,
          "能用官方 FCL 独立安装这个版本时，直接换 FCL 启动，避免在内嵌库环境里再触发",
          "换一个 Android 版本更高的设备或升级系统版本再试；老系统上宿主 App 的主题兼容问题更常见",
        ]
        : [
          "把 FCL 更新到最新版，并确认出问题的 Activity 使用 AppCompat 系主题",
          "如果问题仍可复现，请在 FCL 里清缓存后重新安装，避免残留旧版 Activity 配置",
          "若在第三方 App 内嵌 FCL 库，需要那个 App 给 Activity 声明 Theme.AppCompat 系主题，或改用官方 FCL 启动",
          "换一台系统版本更高的设备或升级系统版本再试",
        ],
      notes: [
        "这是 Android 主题配置问题，FCLAlertDialog/FCLDialog 继承 AppCompatDialog，必须挂 AppCompat 主题；移除模组、换 Java 都无法解决此问题",
        "日志里的 Build version 与官方 FCL 当前版本号不一致时，可结合包名和 Activity 判断是否来自第三方集成了 FCL 库的 App",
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
      fault: e.dhClass || e.iris
        ? `${who} 在 render pass 未关闭时触发纹理写入，导致渲染崩溃`
        : "渲染调用方在 render pass 未关闭时写入纹理，导致渲染崩溃",
      evidence: A([
        "IllegalStateException: Close the existing render pass before performing additional commands",
        e.passWriter ? `${e.passWriter} 试图在 render pass 未关闭时写纹理` : "",
        e.passCaller ? `调用方 ${e.passCaller}` : "",
      ]).join("；"),
      steps: [
        e.dhClass
          ? "先更新或暂时移除 Distant Horizons，确认是否由它的 LOD 渲染路径触发"
          : e.iris
            ? "先更新 Iris 到支持当前游戏与渲染后端的构建；没有兼容更新就暂时移除 Iris 再进游戏"
            : `核对 ${e.passCaller || "调用栈中的渲染类"} 所属模组与当前游戏、渲染后端的兼容性`,
        e.iris ? "备份实例后先暂时关闭或移出 Iris 做对照，确认是否只在启用光影时出现同一渲染失败" : "备份实例后暂时关闭渲染增强或光影做对照，确认具体触发条件",
        e.iris ? "若关闭 Iris 后恢复，改装明确支持当前 Minecraft 与渲染后端的 Iris 构建，并重新选择光影包验证" : "按对照结果更新触发渲染路径的模组，不要混装不同 Minecraft 版本的构建",
        `保留最终异常栈${e.passCaller ? `（含 ${e.passCaller}）` : ""}反馈给对应渲染模组作者，请其核对纹理写入前的 render pass 生命周期`,
        "更新当前游戏对应的渲染后端及相关渲染模组，不要混装不同 Minecraft 版本的构建",
        "不要先删普通模组；先按调用栈定位到具体渲染模组",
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
          "更新当前游戏版本对应的 Sodium 和渲染涉及模组，让它们与当前渲染后端同步",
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
        "更新游戏、加载器与光影涉及模组，让 renderpearl 的调用方同步",
        "先关闭光影再进游戏，确认是否只在开后处理时触发",
        "不要先删普通模组，问题在渲染后处理链给 renderpearl 传了空参数",
      ],
    };
  }

  if (e.type === "renderpearl_map") {
    if (e.mapGui) {
      return {
        fault: "GUI 渲染的顶点缓冲映射失败（Failed to map buffer）",
        evidence: e.finalEvidence?.raw || e.mapError || "java.lang.IllegalStateException: Failed to map buffer",
        steps: [
          "更新当前渲染器、图形驱动及启动器运行库，确认显存缓冲映射稳定",
          "用测试副本临时停用最近新增的 GUI/渲染模组，再复验打开界面时的崩溃",
          "换用另一套可用渲染器对照；日志未证明 Sodium/Iris 启用时，不把它们作为已确认冲突方",
        ],
        notes: ["真实调用链是 GuiRenderer/StagedVertexBuffer，不是区块渲染缓冲；更换渲染器只是对照排查，不保证修复"],
      };
    }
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
        "报错发生在渲染帧缓冲映射时，不是普通 JSON 配置错误，先别删存档",
        "更换渲染器是验证步骤，不保证一定解决；仍需结合复现结果判断渲染器对显存缓冲映射的支持",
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
    const vanillaHost = /^(?:minecraft|client)$/i.test(e.renderHostMod || "");
    const host = vanillaHost ? "" : e.renderHostMod || "";
    const hostVer = e.renderHostModVer || "";
    const hostClassShort = e.renderHostClass ? e.renderHostClass.split(".").pop() : "";
    const injectorName = injector ? `${injector}${injectorVer ? ` ${injectorVer}` : ""}` : "";
    const hostEvidenceName = vanillaHost ? `Minecraft 游戏本体${hostVer ? ` ${hostVer}` : ""}` : host ? `${host}${hostVer ? ` ${hostVer}` : ""}` : "";
    const hostName = hostEvidenceName || hostClassShort;
    const verList = A([injectorVer ? injectorName : "", hostEvidenceName]).filter(Boolean).join(" / ");
    return {
      fault: injector && vanillaHost
        ? `${injector} 与 Minecraft 游戏核心渲染接口不兼容（空指针崩溃）`
        : injector && host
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
        vanillaHost ? "Minecraft 游戏本体不是可移除的模组；不要删除或替换客户端 jar，应更新注入方模组" : "",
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

  if (e.type === "config_init_npe") {
    return {
      fault: `${e.modId || "模组"} 的配置未初始化就用于渲染覆盖层`,
      evidence: A([
        `最终崩溃报告：NullPointerException: ${e.npe}`,
        e.runtimeFrame ? `调用帧：${e.runtimeFrame}` : "",
        `空配置字段：${e.configClass || "配置对象"}`,
      ]).join("；"),
      steps: [
        `更新 ${e.modId || "报错模组"} 到与当前 Minecraft 和加载器匹配的构建，核对配置初始化是否依赖特定启动阶段`,
        `备份 ${e.modId || "该模组"} 的配置目录后，移出旧配置让游戏重新生成，再启动验证`,
        "用测试副本暂时停用该模组，确认渲染覆盖层崩溃是否消失",
        e.configHasClassVersion ? "日志前面的 UnsupportedClassVersionError 也是加载错误，但最终报告的直接异常是配置空指针；两个问题分别处理" : "若日志前面还有加载错误，应与这次最终配置空指针分别处理",
      ],
      notes: ["这是配置对象为 null 引发的最终运行时崩溃，不是单纯的 Java 版本错误"],
    };
  }

  if (e.type === "render_gl_query_failed") {
    const mod = e.modId || "相关渲染模组";
    return {
      fault: `${mod} 在渲染传送门时 GL 查询结果校验失败`,
      evidence: `IllegalArgumentException: The validated expression is false；真实调用帧 ${e.renderFailureClass || "GlQueryObject"}.${e.renderFailureMethod || "fetchQueryResult"}${e.renderFailureJar ? `（${e.renderFailureJar}）` : ""}`,
      steps: [
        `更新 ${mod}${e.modVersion ? `（当前 ${e.modVersion}）` : ""}到与当前 Minecraft、加载器和渲染器匹配的构建`,
        "更新渲染器与系统图形驱动，确认 GL 查询结果可在当前驱动下正常返回",
        `备份实例后临时移出 ${mod} 对照测试；若不再复现，再核对它与其他渲染/优化模组的兼容性`,
        "仍失败时保留最终异常栈、渲染器版本和模组清单反馈维护者",
      ],
      notes: ["最终实时渲染异常优先于早期后台账号 401；后者不是这次退出的原因"],
    };
  }

  if (e.type === "final_member_mismatch") {
    if (e.memberNativeLibrary) {
      return {
        fault: `${e.memberOwnerName || e.memberOwner} 调用的 LWJGL OpenAL 方法不存在`,
        evidence: A([
          e.memberRaw,
          e.memberCallerFrame ? `；真实调用帧 ${e.memberCallerFrame}` : "",
          "；资源重载失败后进程 Stopping! / EGLBridge: Terminating，最终以该成员链接错误为准",
        ]).join(""),
        steps: [
          `更新 ${e.memberOwnerName || e.memberOwner} 到支持当前 Minecraft 与 LWJGL 的构建`,
          "通过启动器重新安装或校验当前版本配套的 LWJGL natives，避免桌面库与 Android 运行时混用",
          "修复后重新启动；若仍缺同一方法，保留最终异常栈和 LWJGL 版本反馈维护者",
        ],
        notes: ["早期 Vulkan 能力探测和 Realms 401 不是最终退出原因；不要据此建议切换图形后端或移除渲染模组"],
      };
    }
    const owner = e.memberOwnerName || e.memberOwner || "调用方模组";
    const target = e.memberTargetOwner ? `${e.memberTargetOwner}${e.memberTargetVersion ? ` ${e.memberTargetVersion}` : ""}` : "";
    const versionNote = e.memberMismatch
      ? `；该构建标注面向 Minecraft ${e.memberGameTargetVersion}，当前日志版本为 ${e.memberGameVersion}`
      : e.memberVersion ? `；调用方版本 ${e.memberVersion}` : "";
    return {
      fault: `${owner} 调用了${target ? ` ${target} 中` : "当前游戏中"}不存在的${e.memberKind === "NoSuchFieldError" ? "字段" : "方法"}`,
      evidence: A([
        e.memberRaw,
        `；直接调用帧 ${e.memberCallerFrame}`,
        e.memberJar ? `；调用方 jar ${e.memberJar}` : "",
        target ? `；缺失成员所属目标 ${target}（${e.memberTargetClass || e.memberClass}）` : "",
        versionNote,
      ]).join(""),
      steps: A([
        e.memberMismatch
          ? `把 ${owner}${e.memberOwner ? `（${e.memberOwner}）` : ""} 更新到明确支持 Minecraft ${e.memberGameVersion} 的构建，不要继续使用 ${e.memberGameTargetVersion} 构建`
          : `优先更新 ${owner}${e.memberOwner ? `（${e.memberOwner}）` : ""} 到与当前 Minecraft、映射和加载器匹配的构建`,
        target && e.memberTargetJar
          ? `把 ${owner} 与目标类提供方 ${target} 配对升级到互相兼容的构建；不要只升级其中一个，也不要把目标提供方当成可随意移除的调用方`
          : target ? `同时核对 ${target} 的版本；若调用方已是最新仍报同一成员缺失，再升级或暂时移出该目标组件做对照` : "核对调用方与目标组件是否来自同一套兼容版本",
        "没有兼容构建时，在测试副本中暂时移出该调用方模组；不要升级或移除游戏本体 minecraft",
        "早期注册项、依赖检查或后台异常不能替代最终报告里的成员链接错误",
      ]),
      notes: ["这是最终报告直接抛出的成员链接错误，归属只采用真实调用栈；目标组件版本不能冒充调用方版本"],
    };
  }

  if (e.type === "duplicate_player_stats") {
    return {
      fault: `${e.statsOwner || "统计模组"} 重复合并同一玩家的统计记录`,
      evidence: A([
        e.statsError,
        e.statsFrame ? `；调用帧 ${e.statsFrame}` : "",
        e.statsVersion ? `；对应版本 ${e.statsVersion}` : "",
        "；服务端 tick 中同一 UUID 的 ServerStatsCounter 被合并两次",
      ]).join(""),
      steps: A([
        `更新 ${e.statsOwner || "统计模组"}到与当前 Minecraft 和服务端兼容的构建`,
        "没有新版本时先暂时移出该统计模组，确认玩家加入后不再崩溃",
        "不要把同一 UUID 重复加入统计缓存；若手动改过玩家统计或整合包脚本，恢复其默认内容",
        "若由多人统计附属模组共同触发，保留一套统计实现，避免两个模组同时写入同一玩家的 ServerStatsCounter",
      ]),
      notes: ["Duplicate key 的直接对象是玩家统计缓存，不是资源包 JSON 或方块实体损坏"],
    };
  }

  if (e.type === "chunk_palette_missing") {
    return {
      fault: "存档区块的调色板条目缺失",
      evidence: `最终异常：Missing Palette entry for index ${e.paletteIndex}；发生在服务器读取或保存区块时，调用栈为原版区块/存档代码`,
      steps: [
        "先备份整个存档和当前整合包，不要直接在唯一存档上反复进世界",
        "回忆最近是否更换过世界生成、方块状态或存档涉及模组，用出问题前的模组组合打开存档副本",
        "优先恢复最近的存档备份；没有备份时，用备份副本定位并重建受影响区块，避免直接删除整份世界",
        "若多个模组同时改写区块，先只保留必需模组进入副本，逐个加回以确认触发组合",
      ],
      notes: ["日志没有给出第三方模组调用帧，不能据此点名或移除模组；账号 401 是独立问题"],
    };
  }

  if (e.type === "fcl_ui_crash") {
    return {
      fault: "FCL 启动器界面组件类型不兼容",
      evidence: A([
        e.fclUiCastRaw,
        e.fclUiOperation ? `；触发操作 ${e.fclUiOperation}.onCheckedChanged` : "",
        "；调用栈位于 FCL/FCLLibrary，没有 Minecraft 游戏模组帧",
      ]).join(""),
      steps: [
        "更新 FCL 及其 FCLLibrary 组件到相互匹配的版本后重启启动器",
        "临时切回默认主题，再复现多人游戏开关操作，排除自定义主题替换视图组件",
        "清除启动器界面缓存或重新安装前先备份启动器配置；不要修改 Minecraft 模组",
      ],
      notes: ["这是启动器 UI 崩溃，发生在游戏加载之前"],
    };
  }

  if (e.type === "optional_dependency_warning") {
    const dep = e.optionalDeps?.[0];
    return {
      fault: "日志记录了可选依赖版本建议，但没有确认的崩溃原因",
      evidence: dep
        ? `Unsupported installed optional dependencies：${dep.requester} 可选请求 ${dep.id} ${dep.range}，实际为 ${dep.actual}；日志随后进入启动流程并结束，没有异常栈或崩溃报告`
        : "日志只有可选依赖版本建议，没有异常栈或崩溃报告",
      steps: [
        "先重新导出完整日志；若启动失败，同时提供启动器日志和崩溃报告",
        dep ? `可选处理：把 ${dep.id} 调整到 ${dep.range}，或在 ${dep.requester} 中关闭对应可选集成` : "检查可选依赖的版本建议",
        "在确认最终异常前，不要仅凭这条 optional dependency 提示删除模组或断言崩溃根因",
      ],
      notes: ["optional dependency 不是必需前置，版本建议本身不足以证明它阻止了启动"],
    };
  }

  if (e.type === "invalid_package_name") {
    return {
      fault: `模组 jar 含非法 Java 包名（${e.invalidPackage}）`,
      evidence: `IllegalArgumentException: Invalid package name: '${e.invalidPackage}' is not a Java identifier`,
      steps: A([
        e.invalidPackageJar ? `日志在读取 ${e.invalidPackageJar} 时失败：先备份并移出这个 jar，确认启动扫描恢复` : "先根据异常前的 “Loading mod” 行定位包含该包名的具体 jar，备份并移出它",
        `检查 ${e.invalidPackageJar || "该 jar"} 的模块描述和类路径：${e.invalidPackage} 中的连字符不是合法 Java 标识符，不能靠修改文件名或去掉文件名空格解决`,
        `从可信来源获取作者已修复包名的构建；日志没有给出具体目标版本时不要编造版本号`,
        "替换前保留旧 jar 备份，替换后确认 mods 中只保留一个版本，再重新启动验证",
      ]),
      notes: ["非法的是 jar 模块描述中的 Java 包名，不是实例路径、TOML 或资源包内容；不要手工改 jar 内部字节码作为常规修复"],
    };
  }

  if (e.type === "transform_npe") {
    return {
      fault: `${e.transformTool || "字节码转换器"} 处理 ${e.transformTargetClass || "目标类"} 时发生空指针`,
      evidence: A([
        `NullPointerException: Cannot assign field "index" because "insnNode" is null`,
        `at ${e.transformToolClass || "com.teampotato.redirector.RedirectorLaunchPluginService"}.processClass`,
        e.transformTargetMod ? `；正在加载 ${e.transformTargetMod} ${e.transformTargetVersion || ""} 的 ${e.transformTargetClass}` : "",
      ]).join(""),
      steps: [
        e.transformTargetMod ? `保留完整日志，先更新或暂时移出 ${e.transformTargetMod} 与 ${e.transformTool || "Redirector"} 做对照测试` : "保留完整日志，对照更新目标组件与字节码转换器",
        `核对 ${e.transformTool || "Redirector"} 是否支持当前 Minecraft、Java 和加载器版本；优先使用配套的正式构建`,
        "目标类上的注入方法名只能说明注入了哪个目标，不能据此把其它模组认定为已确认冲突组合",
        "若仍复现，把目标类名和 processClass 的完整异常栈反馈给转换器维护者",
      ],
      notes: ["失败发生在字节码变换阶段，不是普通 Mixin 配置缺失，也不能只按注入方法名里的中间段点名模组"],
    };
  }

  if (e.type === "gl_context_missing") {
    return {
      fault: "OpenGL 后端创建失败，当前线程没有可用的 GL 上下文",
      evidence: A([
        e.glFatalRaw || (e.glError ? `BackendCreationException: ${e.glError}` : "") || e.glContextRaw || e.finalEvidence?.raw,
        e.glNativeAbort && e.glFatalFrames?.length ? `；崩溃前调用帧：${e.glFatalFrames.join(" → ")}` : "",
      ]).filter(Boolean).join("") || "最终图形上下文创建失败",
      steps: [
        "在启动器中切换到可用的图形后端重新测试，先确认是否能创建窗口和 GL 上下文",
        "更新显卡驱动、系统图形组件和启动器自带的 LWJGL / OpenGL 运行库；自定义图形封装先恢复默认设置",
        "若切换后端后正常，再逐个恢复光影和渲染模组，区分后端问题与单个集成问题",
        "401 是独立的账号属性请求警告，重新登录不能修复 GL 上下文创建失败",
      ],
      notes: [e.glNativeAbort ? "最终致命项是 LWJGL 原生方法发现当前线程没有 GL 上下文并中止 JVM；此前被捕获的 OSHI NPE 不是最终根因" : /requires an OpenGL/i.test(e.finalEvidence?.raw || "") ? "最终异常明确指出所需 OpenGL core profile 上下文创建失败；不能据此断言 Iris 或其它渲染模组是根因" : "最终异常是图形上下文缺失；日志未证明具体渲染模组是独立根因"],
    };
  }

  if (e.type === "lwjgl_library_init") {
    return {
      fault: "LWJGL 原生库初始化失败，GLFW 无法继续创建窗口",
      evidence: "NoClassDefFoundError: Could not initialize class org.lwjgl.system.Library；最终 Could not initialize class org.lwjgl.glfw.GLFW",
      steps: [
        "通过启动器重新安装或校验当前 Minecraft 版本配套的 LWJGL 与 natives，确认库文件完整且与 Java、CPU 架构匹配",
        "检查是否混用了其他实例或整合包的 libraries/natives，暂时恢复该版本原装的库组合",
        "若刚更新 Java 或加载器，换回该整合包要求的运行时再试",
        "stagevoice 等此前的 WARN 级 Mixin 失败不是最终致命异常，不要只移除它们后忽略原生库问题",
        e.optionalNativeLib ? `日志另有 Controlify HID 服务缺少 ${e.optionalNativeLib} 的错误；它属于可选手柄功能，可暂时移出 Controlify 对照，但不能据此认定它就是 LWJGL Library 初始化失败的原因` : "",
      ],
      notes: A([
        "根因在 LWJGL Library 初始化；某个模组最先触发 MemoryUtil 不代表该模组提供了这个原生库",
        e.optionalNativeLib ? `${e.optionalNativeLib} 缺失有独立原文证据，修复手柄环境与修复 LWJGL/natives 是两项检查，不能互相替代` : "",
      ]),
    };
  }

  if (e.type === "config_not_loaded") {
    if (e.configReason === "not_registered") {
      return {
        fault: `${e.configMod || "模组"} 的配置提供者尚未注册，界面代码过早读取配置`,
        evidence: A([
          `RuntimeException: Config 'class ${e.configClass}' has not been registered`,
          e.configFrame ? `；真实调用帧 ${e.configFrame}.client` : "",
          "；最终报告为 Rendering overlay",
          "；早期其它模组的初始化缺类是独立问题，不是这次最终渲染崩溃的直接原因",
        ]).join(""),
        steps: [
          e.configMod ? `更新或重新安装与当前 Minecraft、加载器配套的 ${e.configMod} 构建，核对其 AutoConfig 注册生命周期` : "核对配置提供者所属模组与当前 Minecraft、加载器配套的构建",
          e.configMod ? `暂时移出 ${e.configMod} 做对照测试，确认是否恢复加载界面` : "用测试副本逐个移出最近更新的模组，定位提前读取配置的集成",
          "早期加载失败项另行修复并分别验证；不要只处理早期缺类而忽略最终渲染异常",
        ],
        notes: ["这是配置提供者未注册，不是 TOML 损坏；不要仅靠删除配置目录或反复调内存处理"],
      };
    }
    return {
      fault: `${e.configMod || "模组"} 在配置加载完成前读取配置值`,
      evidence: A([
        "IllegalStateException: Cannot get config value before config is loaded.",
        e.configMod ? `注入帧包含 ${e.configMod}` : "",
      ]).filter(Boolean).join("；"),
      steps: [
        e.configMod ? `更新或重新安装 ${e.configMod}，并核对其与当前 Minecraft、加载器配套的构建` : "更新最近改动过的模组，核对其配置生命周期相关构建",
        e.configMod ? `暂时移出 ${e.configMod} 验证实体渲染时是否还崩溃；不要删除配置目录后保留同一问题版本` : "用测试副本逐个移出最近更新的模组，确认哪个集成在配置就绪前访问配置",
        "若刚合并配置，先备份并恢复该模组在对应游戏版本的默认配置，再启动验证",
        "401 是启动阶段独立的认证警告，不作为本次实体渲染崩溃的修复步骤",
      ],
      notes: ["这是配置值访问时机错误，不是 TOML 语法解析失败，也不是账号令牌问题"],
    };
  }

  if (e.type === "mod_runtime_exception") {
    const mod = e.runtimeMod || "";
    return {
      fault: `${mod ? `${mod} 的` : ""}服务端 tick 回调抛出 ${e.runtimeErrorClass || "IllegalArgumentException"}${e.runtimeErrorMsg ? `：${e.runtimeErrorMsg}` : ""}`,
      evidence: A([
        `${e.runtimeErrorClass || "IllegalArgumentException"}: ${e.runtimeErrorMsg || "非法参数"}`,
        e.runtimeFrame ? `；最终调用帧 ${e.runtimeFrame}` : "",
        e.runtimeChain ? `；调用链 ${e.runtimeChain}` : "",
        mod ? `；调用帧归属 ${mod}` : "",
      ]).join(""),
      steps: A([
        /faction .* has no rank/i.test(e.runtimeErrorMsg || "")
          ? "日志中的阵营没有所引用的军衔：先检查单位/阵营数据是否漏定义 commander 等军衔，并确认配置与该模组构建配套"
          : mod ? `先核对 ${mod} 的阵营、单位或事件配置是否引用不存在的枚举/成员，并确认配置来自与当前 ${mod} 配套的版本` : "按最终异常中的对象和成员名检查对应配置或数据包，确认提供方版本匹配",
        e.runtimeErrorMsg ? `日志明确报 ${e.runtimeErrorMsg}：先恢复被引用成员的有效定义，或更新生成该配置的整合包/模组构建` : "依据完整异常信息修正被引用的配置成员",
        "用测试副本复现触发场景；若更新配置后不再复现，再逐个恢复其它模组，避免一次改多项",
        mod ? `没有可用修复时暂时移出 ${mod}，或向维护者提供最终异常栈和触发场景` : "保留完整最终异常栈向整合包维护者反馈",
      ]),
      notes: ["这是最终服务端 tick 异常，早先的网络或资源警告不是本次终止原因；配置修正与模组更新应针对同一引用链验证"],
    };
  }

  if (e.type === "screen_thread_misuse") {
    return {
      fault: `${e.screenMod || "界面模组"} 在错误线程切换尚未初始化的屏幕`,
      evidence: A([
        e.screenCause ? `IllegalStateException: ${e.screenCause}` : "IllegalStateException: The current screen has not been correctly initialised",
        e.screenClass ? `；涉及屏幕类 ${e.screenClass}` : "",
        e.screenMod ? `；调用链归属 ${e.screenMod}` : "",
      ]).join(""),
      steps: [
        e.screenMod ? `先更新或暂时移出 ${e.screenMod}，确认触发 setScreen 的界面流程是否恢复` : "根据最终屏幕类定位对应界面模组，再更新或暂时移出验证",
        "检查触发屏幕切换的按键/事件是否在客户端主线程执行；不要在服务端或工作线程直接创建、移除界面",
        "记录崩溃前的界面操作和完整调用栈，向界面模组维护者反馈 setScreen 的线程与初始化时机",
        "早期被捕获的其它模组异常需另行处理，但它们不能替代这份最终屏幕异常",
      ],
      notes: ["最终异常明确指出屏幕未正确初始化并在错误线程调用 setScreen；早期已捕获的注入警告不是这份崩溃报告的直接根因"],
    };
  }

  if (e.type === "server_tick_illegal_state") {
    return {
      fault: `${e.tickStateMod} 在服务器 tick 中重复创建 AE2 网络连接，触发 IllegalStateException`,
      evidence: A([
        `java.lang.IllegalStateException: ${e.tickStateMessage}`,
        `；真实调用帧 ${e.tickStateFrame}`,
      ]).join(""),
      steps: A([
        `检查 ${e.tickStateMod} 与 AE2、AE2LT 的版本兼容性，更新到相互支持的配套构建`,
        "保留崩溃前现场，检查消息中两端设备的频段连接与网络状态；必要时备份后暂时移出相关设备复现",
        `在测试副本中临时移出 ${e.tickStateMod} 做对照，确认同一 tick 场景是否还出现重复连接`,
        "早期资源包、JEI 或另一 Mixin 警告不是这份最终实时异常的根因，不要只处理那些警告",
      ]),
      notes: ["AE2 类负责抛出异常，真实调用方来自后续 FrequencyBandManager 帧；不能仅按抛出点归属 AE2"],
    };
  }

  if (e.type === "server_save_io") {
    return {
      fault: `${e.saveIoMod} 保存世界时创建名称缓存文件失败，底层为 IOException`,
      evidence: A([
        `Caused by: java.io.IOException: ${e.saveIoMessage}`,
        `；真实调用帧 ${e.saveIoFrame}`,
      ]).join(""),
      steps: A([
        `检查 ${e.saveIoMod} 名称缓存文件所在目录是否存在、可写，以及同步软件或只读挂载是否拦截 File.createNewFile`,
        "保留日志中的异常消息和完整保存调用栈，核对缓存路径不要指向不存在或受限的位置",
        "备份后清理异常名称缓存再复现；不要直接删除世界存档",
        "权限和路径正常仍失败时，更新该模组或反馈完整 IOException 栈",
      ]),
      notes: ["失败发生在世界保存事件中，不是启动器找不到核心 jar，也不是网络连接问题"],
    };
  }

  if (e.type === "mod_java_too_low") {
    return {
      fault: `${e.lowJavaMod} 构造实例时检查 Java 版本，当前运行时版本过低`,
      evidence: A([
        `Failed to create mod instance. ModID: ${e.lowJavaMod}`,
        `\njava.lang.RuntimeException: Java runtime version too low: ${e.lowJavaVersion}`,
        e.lowJavaClass ? `；构造调用帧 ${e.lowJavaClass}` : "",
      ]).join(""),
      steps: A([
        "把启动器使用的 Java 调整为该 Minecraft / Forge 整合包要求的运行时，再重新启动",
        `核对 ${e.lowJavaMod} 发布页的 Java 要求，不要只修改 jar 内版本声明`,
        "早期 Mixin、资源或主题警告需另行处理，但不能替代这次模组构造失败",
      ]),
      notes: ["最终失败来自模组构造阶段的真实版本检查，不是早期兼容性探测警告"],
    };
  }

  if (e.type === "screenshot_gl_error") {
    return {
      fault: "Essential 截图路径触发 OpenGL 错误，纹理复制失败",
      evidence: A([
        `java.lang.IllegalStateException: ${e.screenshotMessage}`,
        `；截图调用帧 ${e.screenshotFrame}`,
        `；入口调用帧 ${e.screenshotModFrame}`,
      ]).join(""),
      steps: A([
        "临时停用截图快捷键，确认是否只在执行截图时出现",
        "更新显卡驱动和渲染器，核对 Essential 与当前 Minecraft / 渲染后端是否兼容",
        "仍复现时更新 Essential，并保留这段截图调用栈反馈维护者",
      ]),
      notes: ["这是截图任务异常，不能据此断言整个客户端崩溃；早期可选类加载 WARN 已被后续运行证明非致命"],
    };
  }

  if (e.type === "render_opengl_error") {
    if (/Can't map buffer, opengl error/i.test(e.openglError || e.glError || "")) {
      return {
        fault: "OpenGL 上下文或缓冲区映射失败，GUI 渲染无法继续",
        evidence: e.finalEvidence?.raw || e.openglError,
        steps: [
          "先更新图形驱动与启动器渲染后端（MobileGlues/GL4ES 等），再用默认渲染设置复测",
          "核对 LWJGL 与设备 CPU 架构、OpenGL ES 版本是否匹配，并由启动器重新下载 natives",
          "在备份实例中暂时停用最近更新的渲染优化或界面模组，做单项对照；日志中的原版 GpuBufferManager 帧不是责任模组",
        ],
        notes: ["异常前的 No context is current 与最终 map buffer 失败同属渲染上下文问题；没有证据把责任归给业务模组或 Minecraft 本体"],
      };
    }
    const owner = e.modId || "渲染组件";
    return {
      fault: `${owner} 在渲染时触发 OpenGL 错误（${e.openglError || "OpenGL error"}）`,
      evidence: A([
        `Caused by: ${e.openglError || "OpenGL error"}`,
        e.openglFrame ? `；日志中的注入/调用标识：${e.openglFrame}` : "",
      ]).join(""),
      steps: A([
        e.modId ? `先更新 ${e.modId} 到与当前游戏、加载器和渲染后端匹配的构建；没有对应更新再临时移出它验证` : "根据实时异常栈定位触发渲染错误的组件；没有真实模组调用帧时，先核对当前渲染器与图形驱动",
        "更新显卡驱动，并在启动器中切换到 OpenGL 后端做对照",
        "若只在特定地图或操作时出现，保留该场景的完整日志",
        "不要把 Minecraft 本体当可移除模组；早期认证警告不能替代这次渲染异常",
      ]),
      notes: ["这是最终实时渲染崩溃；早期 401 或其它后台警告只是附带信息"],
    };
  }

  if (e.type === "texture_alloc_failed") {
    return {
      fault: `原生纹理分配失败（${e.textureAllocation || "Unable to allocate texture"}）`,
      evidence: A([
        `IllegalStateException: ${e.textureAllocation || "Unable to allocate texture"}`,
        e.textureFrame ? `；分配调用链：${e.textureFrame}` : "",
        e.textureScreenshot ? "；同段栈显示由 GameRenderer.takeAutoScreenshot 触发" : "",
      ]).join(""),
      steps: [
        "先关闭其它占内存的程序，降低游戏分辨率和渲染距离后重试",
        "更新显卡驱动与启动器，核对当前图形后端及渲染插件是否匹配",
        e.textureScreenshot ? "日志显示失败发生在自动截图路径；若近期安装了截图或界面模组，临时停用后对照验证" : "若只在特定地图、资源包或操作后出现，逐个隔离对应内容验证",
        "仍失败时保留从最后一次进入到异常之间的日志，检查是否还有显存或原生内存不足的报告；不能仅凭这一行断言具体耗尽原因",
      ],
      notes: ["最终 ReportedException 指向纹理分配失败，不是早期 401 认证问题；日志没有点名应删除的模组"],
    };
  }

  if (e.type === "worldgen_negative_size") {
    const owner = e.modId || "世界生成组件";
    return {
      fault: `${owner} 的世界生成模板使用负数位集长度，触发 NegativeArraySizeException`,
      evidence: A([
        `NegativeArraySizeException: ${e.worldgenError || "nbits < 0"}`,
        e.worldgenFrame ? `；首个相关调用帧：${e.worldgenFrame}` : "",
      ]).join(""),
      steps: A([
        e.modId ? `更新 ${e.modId} 到与当前游戏及数据包匹配的构建；没有对应版本时，在备份实例中临时停用它验证` : "根据世界生成调用帧定位对应模组或数据包，更新到匹配构建后再验证",
        "核对最近更换的世界生成模组、结构和数据包版本，不要混用不同游戏版本的构建",
        "用备份副本测试进入同一存档；若特定结构会触发，记录位置与维度并向维护者反馈",
        "不要仅因权限警告或其它早期错误删除无关组件，也不要直接删除正式存档",
      ]),
      notes: ["直接异常是世界生成模板的位集长度为负；早期文件权限错误不是这次崩溃的根因"],
    };
  }

  if (e.type === "runtime_task_npe") {
    if (/PositionedSoundRecord\.<init>|WorldClient\.playSound|NetHandlerPlayClient\.handleSoundEffect/i.test(e.runtimeFrame || "")) {
      return {
        fault: "客户端处理音效播放任务时触发空指针，日志未确认缺失文件或无效声音事件",
        evidence: A(["Error executing task", e.finalEvidence?.raw || "NullPointerException", e.runtimeFrame ? `；代表调用帧 ${e.runtimeFrame}` : ""].filter(Boolean)).join(""),
        steps: [
          "检查完整日志中是否另有 Missing sound、FileNotFoundException 或具体声音事件 ID；有这些证据时才核对该事件的 sounds.json 和音效文件",
          "没有缺失文件证据时，先保留异常栈并对照最近更换的资源包、声音模组和游戏版本，不要直接断言 sounds.json 损坏",
          "在测试副本中临时移出最近加入的声音资源包做对照；仍复现时沿真实调用帧定位组件，不要仅凭原版音效帧点名模组",
        ],
        notes: ["调用栈只证明故障发生在音效处理/播放路径，未证明具体资源缺失或哪个模组有错；FutureTask 和 runGameLoop 只是任务包装帧"],
      };
    }
    return {
      fault: `客户端任务执行时发生空指针${e.taskCount > 1 ? `（日志记录 ${e.taskCount} 次）` : ""}`,
      evidence: A([
        `Error executing task${e.taskCount > 1 ? `，共 ${e.taskCount} 次` : ""}；`,
        `NullPointerException${e.npe ? `: ${e.npe}` : "（未给出消息）"}`,
        e.runtimeFrame ? `；代表调用帧 ${e.runtimeFrame}` : "",
      ]).join(""),
      steps: [
        "先备份当前实例，暂时移出最近更新的客户端模组后重启，确认任务循环空指针是否仍出现",
        e.runtimeFrame ? `保留包含 ${e.runtimeFrame} 的完整日志，按该帧所属模组核对当前 Minecraft 与加载器兼容构建` : "保留完整任务异常栈，按首个真实模组调用帧核对兼容构建",
        "调用栈只证明客户端任务执行阶段出错；未点名具体模组，不要仅凭 FutureTask 包装帧认定版本冲突",
        "修复后连续进入世界和切换维度，确认不再出现 Error executing task",
      ],
      notes: ["这是任务执行阶段的真实故障；已经进入世界或最后显示 Stopping 都不能把它当作无故障正常日志"],
    };
  }

  if (e.classLoaderCast) {
    return {
      fault: "旧启动器/LaunchWrapper 与当前 JDK 类加载器接口不兼容",
      evidence: e.finalEvidence?.raw || "AppClassLoader cannot be cast to URLClassLoader",
      steps: [
        "更新启动器及其 LaunchWrapper/启动依赖到支持当前 Java 的构建",
        "用启动器重新生成或修复实例运行库，不要混用旧版 Forge/LaunchWrapper 文件",
        "若实例必须使用旧加载器，改用该加载器明确支持的 Java 运行时做对照",
      ],
      notes: ["AppClassLoader 与 URLClassLoader 是 JDK 类，不是两个模组；不应要求删除模组或兼容补丁"],
    };
  }

  if (e.renderVertexOwner) {
    return {
      fault: `${e.renderVertexOwner} 提交的顶点缺少 ${e.vertexElement || "必需"} 元素`,
      evidence: e.finalEvidence?.raw || `Missing elements in vertex: ${e.vertexElement || ""}`,
      steps: [
        `更新 ${e.renderVertexOwner} 到与当前 Minecraft 渲染接口配套的构建`,
        "用测试副本临时移出该模组复验，确认自定义渲染是否恢复",
        "核对同实例内其它改写顶点格式或自定义 feature 渲染的模组，逐个加回以排除叠加影响",
      ],
      notes: ["归属取自最终异常后第一个真实模组调用帧；原版 BufferBuilder 只是接受不完整顶点的入口"],
    };
  }

  if (e.finalEvidence?.exception === 'ArrayIndexOutOfBoundsException') {
    const detail = String(e.finalEvidence.raw || '').replace(/^Caused by:\s*/i, '');
    return {
      fault: `${e.arrayOwner ? `${e.arrayOwner} 触发` : ""}数组索引越界（ArrayIndexOutOfBoundsException）`,
      evidence: detail,
      steps: [
        e.arrayOwner ? `更新 ${e.arrayOwner} 到与当前 Minecraft、Mixin 和加载器配套的构建` : "按最终异常的真实调用帧更新对应模组到与当前 Minecraft、Mixin 和加载器配套的构建",
        e.arrayOwner ? `用测试副本临时移出 ${e.arrayOwner} 复验，确认 Mixin 转换是否恢复` : "用测试副本临时移出最终调用方模组复验，确认 Mixin 转换是否恢复",
        "保留完整异常栈；若仍在原版路径复现，再核对资源包或数据包中的对应结构",
      ],
      notes: ["索引和数组长度直接取自最终异常；早期缺类警告不是这次数组越界的证据"],
    };
  }

  if (e.spirvFunction) {
    return {
      fault: `当前渲染后端的 SPIR-V 工具库缺少函数 ${e.spirvFunction}`,
      evidence: e.finalEvidence?.raw || `A required function is missing: ${e.spirvFunction}`,
      steps: [
        "更新启动器、渲染后端及其配套 LWJGL/shaderc/SPIR-V 运行库，确保使用同一套版本",
        "若早期 Vulkan 失败后已回退 OpenGL，按最终 OpenGL 现场排查，不要只修改 Vulkan 设置",
        "用另一套可用渲染后端做对照，保留完整日志确认缺失函数是否仍出现",
      ],
      notes: ["这是后端本地工具库接口缺失，不是 Vulkan 必需特性不足，也不能据此删除业务模组"],
    };
  }

  if (e.type === "illegalargumentexception" && /The maximum value must be greater than the minimum value/i.test(e.finalEvidence?.raw || "")
      && (e.frameMod === 'embeddium' || /FullscreenResolutionHelper|SliderControl/.test(e.finalEvidence?.raw || ''))) {
    return {
      fault: `${e.modId || "Embeddium"} 的全屏分辨率滑杆范围无效（最大值不大于最小值）`,
      evidence: A([
        e.finalEvidence?.raw,
        e.runtimeFrame || e.frameMod ? `；调用帧 ${e.runtimeFrame || e.frameMod}` : "",
        "；异常发生在打开选项界面创建 FullscreenResolutionHelper 时，不是存档或显卡驱动本身报错",
      ]).join(""),
      steps: [
        `更新 ${e.modId || "Embeddium"} 及与其配套的渲染组件到支持当前显示器和 Minecraft 的构建`,
        "先重置该模组配置文件中的全屏分辨率/窗口大小选项，或备份配置后恢复默认，再打开选项界面验证",
        "若仍复现，用备份实例临时移出它和冲突的渲染兼容补丁做对照，保留崩溃报告反馈维护者",
      ],
      notes: ["日志没有证明 commons-lang3 或游戏本体损坏；不要手动修改其 Validate 类"],
    };
  }

  if (e.type === "illegalargumentexception" && /No delegate exists for value null/i.test(e.finalEvidence?.raw || "")
      && (e.modId || /WillowFoliageColorsMixin/.test(e.finalAttributedFrame || ''))) {
    const owner = e.modId || "崩溃报告点名的模组";
    return {
      fault: `${owner} 的 ${e.mixinClass || 'Mixin'} 在 BlockColors 回调中向注册表传入空值，导致 delegate 为 null`,
      evidence: A([e.finalEvidence?.raw, e.finalAttributedFrame ? `；${e.finalAttributedFrame}` : '', e.mixinClass ? `；${e.mixinClass}` : '']).join(''),
      steps: [
        `先更新或临时移出 ${owner}，用同一世界和资源包复测方块颜色/树叶渲染`,
        "核对它注入 BlockColors 的 Mixin 与当前 Minecraft、渲染优化模组是否配套；不要把早期独立 Mixin 失败当作这一条的根因",
        "仍复现时保留最终崩溃报告中的 Suspected Mod 与 WillowFoliageColorsMixin 调用帧反馈维护者",
      ],
      notes: ["最终 Suspected Mod 与 BlockColors 回调帧已明确指向该模组；早期独立 Mixin 冲突不能覆盖这次最终归属"],
    };
  }

  if (e.type === "runtime_npe" && /Config ['"][^'"]+['"] has not been registered/i.test(e.finalEvidence?.raw || "")) {
    const config = (e.finalEvidence.raw.match(/Config ['"]([^'"]+)['"]/) || [])[1] || "配置类";
    const owner = (config.match(/(?:class\s+)?([\w.]+)\.config\./i) || [])[1] || "";
    return {
      fault: `模组在配置类注册前读取配置（${config}）`,
      evidence: e.finalEvidence.raw,
      steps: [
        `按异常调用栈更新${owner ? ` ${owner}` : "配置所属"}模组到与当前 Minecraft、加载器和 AutoConfig 配套的构建`,
        "暂时移出该模组验证启动是否恢复，确认是初始化顺序还是版本不匹配",
        "不要手工创建配置类替代文件；恢复默认配置后重新生成并复验",
      ],
      notes: ["这是配置注册生命周期问题，不是必需着色器程序缺失"],
    };
  }

  if (e.type === "runtime_npe" && /Resource\.load/.test(e.finalEvidence?.raw || "")) {
    return {
      fault: "资源监听器读取数据时发生空指针，最终异常来自模组资源加载接口",
      evidence: e.finalEvidence.raw,
      steps: [
        "保留最终异常，核对其调用方模组及其数据文件是否完整；日志只给出资源加载接口，未给出真实模组调用帧",
        "在测试副本中回退最近更新的模组或资源包，逐个复验，确认是否由某个监听器返回空资源触发",
        "若最小组合仍复现，向整合包维护者提供完整日志；不要仅凭异常中的 Majrusz Library 包名删除该库",
      ],
      notes: ["最终 NPE 与早期 LLibrary 粒子模型 JSON 错误不是同一条证据，不能合并归因；日志不足以确认具体模组"],
    };
  }

  if (e.type === "runtime_npe") {
    if (e.npeWorldTick) {
      return {
        fault: "世界 tick 的 LevelTicks 迭代 fastutil 映射时发生空指针",
        evidence: A(["Exception ticking world", e.finalEvidence?.raw || "", e.npeWorldFrame ? `；${e.npeWorldFrame}` : "", "；fastutil LongArrayList → Long2LongOpenHashMap → LevelTicks → ServerLevel"].filter(Boolean)).join(''),
        steps: [
          "备份世界后用副本复现，核对同批更新的世界 tick、区块或实体相关模组",
          "检查 Connector 与 Mixin 组合是否改变目标类行为，但不要仅凭调用帧直接点名 Connector 或 fastutil",
          "Suspected Mods: NONE 时保留完整栈反馈维护者；不要通过更新渲染器或光影修复世界 tick 空指针",
        ],
        notes: ["日志只证明 LevelTicks 内部 wrapped 为空，未确认具体责任模组"],
      };
    }
    if (/\bbpx\$a\.playing\b|\.playing\(SourceFile:460\)/.test(e.finalAttributedFrame || e.runtimeFrame || e.finalEvidence?.raw || '')) {
      return {
        fault: "游戏内部音频播放上下文发生空指针，具体责任模组未确认",
        evidence: e.finalEvidence?.raw,
        steps: [
          "保留完整 playing 调用栈，核对崩溃前是否正在播放声音、切换音效资源或进入/退出世界",
          "在备份实例中只回退最近更新的声音、资源包或音频相关改动，做单项对照",
          "若最小组合仍复现，反馈 Minecraft、加载器及音频运行环境维护者；日志没有渲染器或光影责任证据",
        ],
        notes: ["早期 OpenAL 初始化失败后已有 Sound engine started，不能继续把它当最终根因；最终 NPE 位于游戏内部 playing 调用链"],
      };
    }
    if (/cofh\.asm\.LoadingPlugin\.versionCheck/.test(e.finalAttributedFrame || "") || /CoFHCore-\[[^\]]+\][\w.+-]+\.jar/.test(e.finalEvidence?.raw || "")) {
      return {
        fault: "CoFHCore 在类初始化期间执行版本检查时触发空指针",
        evidence: A([e.finalEvidence?.raw || "NullPointerException", e.finalAttributedFrame ? `；调用帧 ${e.finalAttributedFrame}` : ""].filter(Boolean)).join(""),
        steps: [
          "先更新或暂时移出 CoFHCore，使用与当前 Minecraft、Forge 配套的构建复验版本检查",
          "日志中的 .jar.zip 是另外几个损坏文件，应分别校验完整性；不要把它们与 CoFHCore 初始化空指针合并归因",
          "若仍复现，保留 versionCheck 和 <clinit> 调用栈反馈维护者；没有证据表明需要先更新渲染器",
        ],
        notes: ["根因是 CoFHCore 版本检查/类初始化空指针，不是事件处理触发，也不是普通渲染故障"],
      };
    }
    const earlierInit = e.earlierInitFailure;
    const earlierInitText = earlierInit ? `此前 ${earlierInit.modId} 初始化已失败：${earlierInit.kind}: ${earlierInit.detail}` : "";
    if (e.cacioFailure) {
      return {
        fault: "Cacio agent 初始化异常后，FML 错误报告界面在 shutdownAutomaticRenderer 因 rendererFuture 为空再次抛出 NPE；首个 fatal 的根因尚未由日志确认",
        evidence: A([
          "ClassNotFoundException: sun/java2d.SurfaceManagerFactory；调用帧：CTCJavaAgent.initializeCTCEnvironment",
          `最终致命异常：NullPointerException: ${e.npe || "this.rendererFuture is null"}`,
          e.runtimeFrame ? `；最终调用帧：${e.runtimeFrame}` : "",
        ]).join("；"),
        steps: A([
          "优先对照更新 FCL/Cacio 运行库，确认 Cacio agent 与当前 Java、Minecraft 和加载器配套，再重新启动验证",
          "若仍复现，检查 FML earlydisplay 的自动渲染器初始化及 rendererFuture 状态，保留这条最终 NPE 栈向加载器维护者反馈",
          e.cacioJavaMajor ? `用测试副本对照支持当前 Minecraft 的 Java 运行时；日志当前使用 Java ${e.cacioJavaMajor}，不要同时更换多个组件` : "用测试副本对照支持当前 Minecraft 的 Java 运行时，不要同时更换多个组件",
          "日志未出现模组调用帧，不应盲目移模组；早期显示渲染器初始化仍需排查",
        ]),
        notes: ["Cacio 初始化失败是重要候选，但日志没有证明它必然是首个 fatal 的唯一原因；rendererFuture NPE 是最终致命异常，不能归为启动器拉起失败"],
      };
    }
    if (/gameMode.*is null/i.test(e.npe || "")) {
      return {
        fault: "客户端游戏模式尚未建立就执行 tick，发生空指针",
        evidence: A([`NullPointerException: ${e.npe}`, e.configurationCause ? `；配置阶段包处理时先出现 ${e.configurationCause}` : "", earlierInitText]).filter(Boolean).join(""),
        steps: A([
          e.configurationNpe ? "核对客户端、服务端及配置阶段流程的版本兼容性，记录是否发生在服务器重配置、切换维度或断线重连期间" : "先重进同一个世界复现；若只在进入世界或切换维度时出现，记录崩溃前是否刚断线或切换服务器",
          earlierInit ? `先单独核对 ${earlierInit.modId} 与当前加载器/API 的兼容性，确认早期初始化失败是否导致后续状态未建立` : "回退最近更新的客户端模组，尤其是修改游戏模式、连接流程或主循环 tick 的模组",
          "用测试副本只保留原版与必要前置进入世界，再逐个加回模组；当前报告没有第三方帧，不能直接点名某个模组",
          "保留完整崩溃报告和进入世界前后的日志，向能复现的整合包维护者反馈",
        ]),
        notes: A(["报告的直接帧只有原版 Minecraft.tick，更新渲染器不能修复这个尚未建立的 gameMode", earlierInitText ? `${earlierInitText}；这是独立加载错误，不能把它当作已确认的空指针根因` : ""]),
      };
    }
    if (e.runtimeReloadState) {
      return {
        fault: "资源重载的共享状态缺失，模型初始化发生空指针",
        evidence: A([`NullPointerException: ${e.npe}；调用链经过 ModelManager.reload 与 PreparableReloadListener$SharedState.get`, earlierInitText]).filter(Boolean).join("；"),
        steps: A([
          "先在测试副本中临时停用资源包和光影，只保留原版材质启动，确认是否由重载监听器注册顺序触发",
          "回退最近更新的资源重载、模型或渲染集成模组；若有多个模组改写 ModelManager，逐个恢复对照",
          "保留完整日志中第一条资源加载或重载失败；原版 NPE 是共享状态缺失的表现，不要据此删除 Minecraft 本体",
          "若最小组合仍复现，核对 Minecraft、加载器与运行库是否来自同一次完整安装",
          earlierInit ? `另先处理日志中 ${earlierInit.modId} 的 ${earlierInit.kind}，核对它与当前 API 的兼容性；不要只针对后续 NPE 调整资源包` : "",
        ]),
        notes: A(["这是资源重载共享状态缺失，不是普通的 JSON 语法错误；当前调用链不足以确认具体模组", earlierInitText ? `${earlierInitText}；最终 NPE 与它是两个需要分别验证的问题` : ""]),
      };
    }
    if (e.npeRootClass) {
      const mod = e.runtimeModName || e.runtimeMod || "涉及模组";
      return {
        fault: `${mod} 初始化时调用 ${e.npeRootClass} 触发无消息空指针`,
        evidence: A([
          `NullPointerException${e.npe ? `: ${e.npe}` : "（日志未给出消息）"}`,
          e.runtimeFrame ? `；调用帧 ${e.runtimeFrame}` : "",
          `；更底层的初始化帧为 ${e.npeRootClass}`,
          e.runtimeDesc ? `；发生阶段：${e.runtimeDesc}` : "",
        ]).join(""),
        steps: A([
          `先更新或暂时移出 ${mod}，确认类初始化路径是否还崩溃`,
          /^org\.lwjgl\.Version$/.test(e.npeRootClass)
            ? "核对当前 Minecraft 对应的 LWJGL / natives 是否完整且版本一致；不要单独删除 org.lwjgl.Version 所在库文件"
            : `核对与 ${e.npeRootClass} 相关的运行库是否完整且版本一致，不要直接删除库文件`,
          `若暂时移出 ${mod} 后不再复现，再把它换成与当前游戏和运行库匹配的构建`,
          "保留完整崩溃报告与加载库版本，向模组维护者反馈无消息 NPE 和底层初始化帧",
        ]),
        notes: ["无消息 NullPointerException 本身不能说明具体哪个变量为空；应结合模组调用帧和更底层的类初始化帧排查"],
      };
    }
    if (!e.runtimeModConfirmed) {
      return {
        fault: `${e.runtimeDesc ? `${e.runtimeDesc} 时` : "运行时"}发生空指针崩溃，日志未能确认具体模组`,
        evidence: A([
          e.runtimeLive ? (e.runtimeAnchor || "Unreported exception thrown!") : (e.runtimeDesc ? `Description: ${e.runtimeDesc}` : "最终崩溃报告"),
          `NullPointerException: ${e.npe || "空指针"}`,
          e.mcef ? `早期 mcef 的 ${e.libName || "JCEF 本地库"}加载失败也有记录，但不能替代最终报告的直接异常` : "",
          e.runtimeFrame || (e.finalAttributedMod && e.finalAttributedFrame) ? `；最终调用帧：${e.runtimeFrame || e.finalAttributedFrame}` : "",
          e.earlierClassCast ? `；早期另有 ClassCastException: ${e.earlierClassCast}，它是独立历史故障，不是最终 NPE 的根因` : "",
        ]).join("；"),
        steps: A([
          e.runtimeFrame && /DebugOverlayGui/.test(e.runtimeFrame)
            ? "保留最终 DebugOverlayGui 空指针栈，核对崩溃前是否正在显示调试覆盖层及近期 HUD/覆盖层改动；用备份实例做单项对照"
            : /Exception ticking world|MinecraftServer\.m_5703_/i.test(e.finalEvidence?.raw || "")
              ? "保留世界 tick 异常栈，用世界副本复现并核对最近更新的区块、实体或世界 tick 模组"
              : "先更新渲染器与当前游戏版本匹配的构建；如果崩溃发生在加载材质或画面时，再移出最近新增的渲染、光影模组对照测试",
          "核对崩溃前是否刚更新过 Minecraft、加载器或模组，把同批更新的组件退回或换成配套版本",
          "不要仅凭原版类调用帧删除模组；用完整崩溃报告和最近改动记录缩小范围，仍复现时向对应组件作者反馈",
          `早期链接错误或后台异常不是这次最终崩溃，先处理${e.runtimeLive ? "日志末尾的直接空指针" : "报告中的空指针"}`,
        ]),
        notes: [`最终${e.runtimeLive ? "实时日志" : "报告"}未出现可确认的模组调用帧或 Suspected Mods 归属，不能凭空点名模组`],
      };
    }
    if (e.configRegistrationMod) {
      const missingMod = e.configRegistrationMod;
      const caller = e.configRegistrationCaller || "";
      return {
        fault: `${caller || "配置加载器"} 读取不存在的模组 ${missingMod} 配置元数据时触发空指针`,
        evidence: A([
          e.npe ? `NullPointerException: ${e.npe}` : "NullPointerException",
          caller ? `；直接调用帧来自 ${caller}` : "",
          "；这是配置注册时的直接异常，早期模组加载失败需另行处理",
        ]).join(""),
        steps: A([
          `确认是否仍需 ${missingMod}；若已安装，重新下载并核对它与当前游戏、加载器匹配的完整 jar，若已移除则清理它的旧配置和缓存`,
          `保留 ${missingMod} 时同步更新 ${caller || "读取配置的组件"}，避免配置加载阶段早于目标组件进入 ModList`,
          `更新后仍复现，再临时移出 ${caller || "读取配置的组件"} 或 ${missingMod} 做单项对照；不要仅凭 Suspected Mods 删除其它模组`,
        ]),
        notes: A([
          e.failureMessage ? `早期模组加载失败另有记录：${e.failureMessage}；它不能替代最终报告里的配置注册 NPE，应分别处理` : "",
          "空指针来自配置加载器在 ModList 中找不到目标组件，不代表 Minecraft 本体损坏，也不能把早期加载失败当成这次 NPE 的根因",
        ]),
      };
    }
    const mod = e.runtimeModName || e.runtimeMod || "涉及模组";
    const owner = e.runtimeMod ? `${mod}${e.runtimeMod !== mod ? `（${e.runtimeMod}）` : ""}` : mod;
    return {
      fault: `${owner} 的 ${e.runtimeDesc || "事件处理"}触发空指针崩溃`,
      evidence: A([
        e.runtimeLive ? (e.runtimeAnchor || "Unreported exception thrown!") : (e.runtimeDesc ? `Description: ${e.runtimeDesc}` : "最终崩溃报告"),
        `NullPointerException: ${e.npe || "空指针"}`,
        e.runtimeFrame || e.finalAttributedFrame ? `崩溃调用帧：${e.runtimeFrame || e.finalAttributedFrame}` : "",
        e.runtimeVersion ? `对应版本 ${e.runtimeVersion}` : "",
        e.runtimeTriggerMod ? `；触发路径另经过 ${e.runtimeTriggerMod} 的 ${e.runtimeTriggerFrame}` : "",
      ]).join("；"),
      steps: A([
        `先暂时移出 ${e.runtimeMod || owner}，确认同样的操作不再崩溃，再逐个加回其它模组`,
        `把 ${owner} 更新到与当前 Minecraft 和加载器匹配的构建；若崩溃由快捷键或界面操作触发，进游戏后先避免对应操作`,
        e.runtimeTriggerMod ? `触发路径涉及 ${e.runtimeTriggerMod} 的 ${e.runtimeTriggerFrame}；先复现并核对它与 ${e.runtimeMod || owner} 的交互，不要把它误报成直接根因` : "",
        "更新无效时，用崩溃报告中的完整类名、方法和缺失对象名向作者反馈",
        e.failureMessage ? `早期另有 ${e.failureMessage}；它不能替代最终 NPE，应分别核对而不是只移除早期组件` : "早期独立警告不能替代最终 NPE；按最终调用帧和复现条件排查",
      ]),
      notes: A([
        e.failureMessage ? `早期模组加载失败另有记录：${e.failureMessage}；它不能替代最终报告里的直接 NPE，应分别处理` : "",
        "这是最终运行时异常，前面的警告或后台异常不能替代它作为崩溃根因",
      ]),
    };
  }

  if (e.type === "shaderc_native_api") {
    return {
      fault: `shaderc/SPIR-V 本地库缺少必需函数（${e.shadercMissingFunction}）`,
      evidence: A([
        `最终崩溃报告：org.lwjgl.util.shaderc.SPV.spvContextCreate 初始化失败`,
        `Caused by: NullPointerException: A required function is missing: ${e.shadercMissingFunction}`,
        e.oomDuring ? "" : "这是加载的 shaderc 库能力不完整，不是 OSHI 系统信息采集警告导致",
      ]).join("；"),
      steps: [
        "在启动器中更新或重新安装当前游戏版本配套的 LWJGL 与 natives，确认 shaderc 库完整且与 Java、系统架构匹配",
        "核对 Minecraft 与渲染后端要求的库版本；若刚切换图形后端，先恢复原先可用的组合再逐项更新",
        "用测试副本暂时关闭新增的渲染模组或光影，验证默认资源包能否完成游戏初始化",
        "不要只处理日志前面的 OSHI 系统信息警告；它不能修复 shaderc 缺失的 SPIR-V 函数",
      ],
      notes: ["ExceptionInInitializerError 发生在 SPV 静态初始化；根因是本地库没有导出 spvSoftwareVersionString 等必需函数"],
    };
  }

  if (e.type === "render_pipeline_compile") {
    return {
      fault: "Vulkan 后端编译游戏渲染管线失败",
      evidence: A([
        e.pipelineError ? `最终崩溃报告：${e.pipelineError}` : "最终崩溃报告：Vulkan 编译游戏渲染管线失败",
        e.pipelineFrame ? `；调用帧 ${e.pipelineFrame}` : "",
      ]).join(""),
      steps: [
        "先把图形后端切回 OpenGL 再启动，确认是否只在 Vulkan 下复现",
        "更新启动器、渲染器和系统图形驱动；手机端同时检查系统更新",
        "切回 OpenGL 后仍失败，再关闭光影并逐个移除最近更新的渲染类模组",
      ],
      notes: ["这是渲染管线编译失败，不是账号令牌或存档问题"],
    };
  }

  if (e.type === "render_pipeline_missing") {
    const pid = e.pipelineId || "minecraft:pipeline/gui_default";
    const short = pid.split("/").pop();
    const compile = e.shaderCompileErrors?.[0];
    if (compile) {
      return {
        fault: `图形后端无法编译游戏界面着色器（${compile.pipeline}）`,
        evidence: `IllegalStateException: Failed to find or load pipeline ${pid}；同一次最终启动失败前，编译器报告 ${compile.pipeline}：${compile.error}`,
        steps: [
          "更新当前渲染器和设备图形驱动，确认其支持日志要求的 GLSL 版本，再重新启动",
          "若渲染器提供 GLSL 版本/转译兼容选项，按日志要求核对并调整后做对照测试",
          "更新后仍失败，换用明确支持当前 Minecraft 的另一套渲染器验证",
        ],
        notes: ["管线缺失是编译失败后的结果；同段 GLSL 诊断是直接能力证据，不是账号或存档问题", /Language version/i.test(compile.error) ? `编译器明确报告：${compile.error}` : "日志没有进一步证明失败来自资源包或业务模组", "日志未证明光影包参与时，不要先关闭光影或删除业务模组"].filter(Boolean),
      };
    }
    return {
      fault: A(["启动时加载 GUI 渲染管线失败（", short, "）"]).join(""),
      evidence: A([
        `IllegalStateException: Failed to find or load pipeline ${pid}`,
        e.pipelineFrame ? `；崩溃帧 ${e.pipelineFrame}` : "",
        "；Minecraft 初始化界面（loadCriticalShaders）时未能加载这条管线",
        e.glDriver ? `；当前显卡驱动 ${e.glDriver}` : "",
        e.glType ? `（${e.glType}）` : "",
      ]).join(""),
      steps: A([
        `先核对并更新当前渲染器（${e.renderer || "启动器使用的渲染器"}），选择明确支持当前 Minecraft 版本的构建，再启动一次`,
        "更新后还报，就换另一个设备支持的渲染器对照测试",
        "核对渲染器与当前 Minecraft 版本的兼容性；只有明确不支持时，才降级到受支持版本或等待对应构建",
        "完成渲染器和游戏版本兼容性核对后，再把光影包移出做一次可选对照，确认是否与光影启用的渲染路径有关",
        "若上述对照测试无效，再检查会改写渲染管线的 Mixin / 渲染模组，不要盲目逐个删除",
      ]),
      notes: [
        "日志里前面那些 “The specified mixin ... was not found” 只是 WARN，不是最终崩溃证据",
        "日志只证明管线加载失败，尚不能区分渲染器能力、游戏版本、资源包或渲染模组改写；尚无证据表明由存档、内存或 Java 版本导致",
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

  if (e.type === "old_fcl_cacio" && e.cacioLauncherComponent) {
    return {
      fault: "FCL 的 components/caciocavallo17 运行时组件初始化失败",
      evidence: A([
        `CTCJavaAgent 找不到 ${e.missingClass || "sun/java2d/SurfaceManagerFactory"}`,
        e.cacioCascade ? `；${e.cacioCascade}` : "",
        "；日志把失败归属到启动器 Cacio 运行时组件，不是 mods 中的模组",
      ]).join(""),
      steps: [
        "先更新 FCL，让启动器重新下载并校验 components/caciocavallo17 运行时组件",
        "在启动器中重新安装或修复该组件后重启；不要到 mods 文件夹寻找或删除 Cacio",
        `若仍失败，再对照测试支持${e.mcVersion ? ` Minecraft ${e.mcVersion}` : "当前 Minecraft"} 的完整 Java 运行时`,
        "保留完整启动日志和 components/caciocavallo17 版本信息反馈给 FCL 维护者",
      ],
      notes: ["这是启动器运行时组件故障，不是模组缺失；不要通过删除 mods 或安装同名模组修复"],
    };
  }

  if (e.type === "old_fcl_cacio") {
    const launcher = e.launcherName || (e.fclVersionCode ? `FCL Version Code ${e.fclVersionCode}` : "当前启动器");
    const ver = `${launcher} 的`;
    const javaLabel = e.cacioJavaMajor ? `Java ${e.cacioJavaMajor}` : "当前 Java 运行时";
    const mcLabel = e.mcVersion ? `Minecraft ${e.mcVersion}` : "当前 Minecraft 版本";
    return {
      fault: `${ver} Cacio 兼容层初始化失败${e.cacioJavaMajor ? `，当前使用 ${javaLabel}` : ""}`,
      evidence: A([
        `CTCJavaAgent 找不到 ${e.missingClass || "sun/java2d/SurfaceManagerFactory"}`,
        e.cacioCascade ? `，${e.cacioCascade}` : "，游戏还没进主菜单就退出",
        "；日志没有版本兼容性对照，不能单凭启动器版本号断言唯一根因",
      ]).join(""),
      steps: [
        `更新 ${launcher} 并检查 Cacio/JVM 兼容层，再重新启动让启动器检查运行库`,
        `更新后仍失败时，对照测试支持${mcLabel}的 Java 运行时；不要同时更换多个组件`,
        "FML 错误报告界面的 rendererFuture 空指针是二次异常，先修复 Cacio 初始化",
        "保留完整日志向启动器维护者反馈；模组和渲染器不是当前首查对象",
      ],
      notes: ["直接证据是 Cacio 初始化失败及其后的二次 NPE；启动器与 Java 版本的兼容性需要更新或对照测试验证"],
    };
  }

  if (e.type === "surface_minimized") {
    return {
      fault: "窗口最小化导致渲染表面丢失",
      evidence: `游戏在窗口最小化时无法获取 surface texture（Cannot acquire minimized window）${e.warningOnly ? "；日志随后仍有进入世界、保存或持续活动，未证明进程退出" : "；是否终止需以同一日志的崩溃报告或退出状态为准"}`,
      steps: [
        "先把游戏窗口恢复并保持前台，再验证对应功能是否恢复",
        "不要在加载、切换光影或全屏时切出去最小化",
        `把启动器与渲染器更新到支持当前 Minecraft 的配套构建${e.mcVersion ? `（当前 ${e.mcVersion}）` : ""}，再对照测试最小化恢复`,
        "仍频繁出现就改用窗口模式，并关闭 Discord / GeForce / 系统游戏助手等覆盖层做对照",
      ],
      notes: [e.warningOnly ? "这是可恢复的表面丢失警告，不是日志已证实的最终崩溃；不要据此断言进程退出" : "表面丢失本身不能证明具体模组、驱动或启动器版本是根因"],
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
    const mod = e.modId || "";
    return {
      fault: `Forge 扫描 jar 时无法读取联合文件系统路径 ${e.assetPath}`,
      evidence: `java.io.UncheckedIOException: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: ${e.assetPath}；${mod ? `调用链归属 ${mod}` : "日志未点名具体 jar"}，异常发生在 ModDirTransformerDiscoverer 扫描 jar、发现服务阶段`,
      steps: A([
        mod ? `先核对 ${mod} 对应 jar 是否完整，并确认它的来源与当前加载器匹配` : "先记录最近新增或替换的模组 jar，核对文件完整性与来源；当前日志没有点名具体 jar",
        "用测试副本暂时移出一半 mods 启动，按是否复现逐步缩小到具体 jar，再单独更换该构建",
        "整合包用户校验文件完整性；不要手工向 jar 中添加同名空路径来绕过扫描",
        mod ? `若缩小范围后确认是 ${mod}，更新或暂时移除它并重新启动` : "定位到具体 jar 后，更新或暂时移除并重新启动",
      ]),
      notes: [
        "原文只证明该路径在 jar 扫描阶段无法读取，不能据此断定下载不全或资源成片缺失",
        "这不是缺前置，也不是存档问题；当前页面描述联合文件系统路径读取失败",
      ],
    };
  }

  if (e.type === "rhino_script_error") {
    return {
      fault: `KubeJS/Rhino 脚本访问不存在的 Java 成员 ${e.rhinoMember || "（未点名）"}`,
      evidence: A([
        e.rhinoScript ? `${e.rhinoScript}：` : "",
        e.rhinoJavaClass ? `Java 类 ${e.rhinoJavaClass} 没有公开字段或方法 ${e.rhinoMember || "（未点名）"}` : e.finalEvidence?.raw || "EvaluatorException",
      ]).join(""),
      steps: [
        `打开 ${e.rhinoScript || "报错的 startup_scripts 脚本"}，修正 ${e.rhinoMember || "该成员"} 的访问；先核对它是字段、方法还是需要调用 getter`,
        "同步核对 KubeJS、Rhino 与 Minecraft 映射版本；不要用另一启动里的缺类警告代替本次脚本错误",
        "修改后重新加载脚本并复现原界面操作；仍失败时保留脚本行号与完整 Rhino 调用栈",
      ],
      notes: ["触发脚本的回调类只说明调用位置，不能据此把该回调模组定为脚本根因"],
    };
  }

  if (e.type === "kubejs_script_error") {
    return {
      fault: `KubeJS 客户端 tooltip 脚本 ${e.kubeScript || ""} 第 ${e.kubeLine || "未知"} 行数组索引越界`,
      evidence: `${e.kubeScript || "KubeJS 脚本"}#${e.kubeLine || "未知"}：${e.kubeError || "IndexOutOfBoundsException"}；调用帧为 KubeJSClientEventHandler.itemTooltip → java.util.ArrayList.remove`,
      steps: [
        "检查该脚本删除数组元素前的长度和索引，确保 remove 的索引在当前列表中存在",
        "复现对应物品 tooltip，修正越界后再用同一物品验证",
        "早期已继续运行的反射字段警告不是这次脚本错误的根因，不要混改无关配置",
      ],
      notes: ["这是已进入世界后的客户端脚本警告，不是启动崩溃；修复脚本即可，不需要删除存档或重装游戏"],
    };
  }

  if (e.type === "access_transformer_missing") {
    return {
      fault: `${e.modName || e.modId || "模组"} 的 jar 缺少声明的 Access Transformer 文件`,
      evidence: e.accessTransformerRaw || `Access transformer file ${e.accessTransformer || ""} provided by mod ${e.modId || ""} does not exist`,
      steps: [
        `备份并移出当前的 ${e.modName || e.modId} jar，重新下载或换用同 Minecraft、加载器版本的完整构建`,
        "核对新 jar 内确实包含日志点名的 Access Transformer 文件，再放回 mods；不要手工创建空文件绕过校验",
        "若整合包自带该模组，优先校验整合包文件完整性",
        "重新启动复验；随后出现的 Optional/依赖解析异常应在文件修复后重新判断，不要据此升级本体或加载器",
      ],
      notes: ["日志直接证明该模组声明的 AT 文件不存在；同时出现的本体/加载器 [MISSING] 不能单独证明它们未安装或版本不匹配"],
    };
  }

  if (e.type === "damaged_mod_assets") {
    const mod = e.modId || "涉及模组";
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
      const mcRows = e.mcMismatch || [];
      const mcTxt = mcRows.map((r) => `${r.name || r.id} 要求 Minecraft ${r.range}，当前 ${r.actual}`).join("；");
      const parts = [];
      if (loaderRange) parts.push(`Fabric Loader ${formatRange(loaderRange)}`);
      if (apiReq) parts.push(`Fabric API ${formatRange(apiReq.range)}`);
      if (nonLoader.length) parts.push(...nonLoader.map((r) => `${r.target} ${formatRange(r.range)}`));
      if (mcRows.length) parts.push(...mcRows.map((r) => `Minecraft ${r.range}`));
      return {
        fault: parts.length > 1
          ? `模组要求的版本比实例装的高：${parts.join("、")}`
          : "Fabric Loader 版本过低",
        evidence: A([evParts.join("；"), mcTxt]).filter(Boolean).join("；"),
        steps: A([
          `在当前 Minecraft 版本支持的 Fabric Loader 中，选择满足 ${formatRange(loaderRange)} 要求的版本`,
          apiStep,
          nonLoader.length ? `同时更新：${othersTxt(nonLoader)}` : "",
          mcRows.length ? `Loader 与 Minecraft 约束必须同时解决：${mcRows.map((r) => `把 ${r.name || r.id} 换成支持当前 Minecraft ${r.actual} 的构建，或移除它；也可另建它要求的 Minecraft ${r.range} 实例`).join("；")}` : "",
          `或者移除要求更高版本的模组：${rmMods.join("、")}`,
          getFact(e, "logHasFabricModJson", false) ? "不要只改 fabric.mod.json 里的版本号，Loader 仍会拒绝启动" : "不要只改配置文件里的版本号，Loader 仍会拒绝启动",
          "通过启动器安装所选 Loader 版本，确认实例使用的是新版本后重新启动游戏",
        ]),
      };
    }
    if (e.loaderRange) {
      // 英文 Fabric Fix 只有 Loader 替换建议、没有结构化 reqs 时，仍须保留同份解析结果里的 API 约束。
      const seenApi = new Set();
      const extraReqs = (e.fabricApiRequirements || []).filter((r) => {
        if (r.id !== 'fabric-api' || seenApi.has(r.range)) return false;
        seenApi.add(r.range);
        return true;
      });
      return {
        fault: `Fabric Loader 版本过低（当前 ${cleanVersion(e.loaderVersion || "未知")}，需要 ${formatRange(e.loaderRange)}）`,
        evidence: A([
          e.finalEvidence?.raw || `Replace mod 'Fabric Loader' (fabricloader) ${e.loaderVersion || ""} with version ${e.loaderRange} or later.`,
          ...extraReqs.map((r) => `；${r.id} 同时需要 ${formatRange(r.range)}，这是整套依赖约束的一部分`),
        ]).join(""),
        steps: A([
          `通过启动器把 Fabric Loader 更新到满足 ${formatRange(e.loaderRange)} 且支持当前 Minecraft 的版本，确认实际加载的是新版本`,
          ...extraReqs.map((r) => `同时安装或更新 fabric-api 到满足 ${formatRange(r.range)} 的构建；只升级 Loader 而留下不满足的 Fabric API 仍会解析失败`),
          "不要只修改 fabric.mod.json 或日志里的版本号，Loader 仍会按真实版本拒绝启动",
          "若不能升级 Loader，移除要求更高 Loader 的模组后复测",
        ]),
        notes: ["这是 Loader 版本约束，不是 ASM 无法读取 class 或 Java 版本问题"],
      };
    }
    const loaderName = e.loaderName === "Fabric" ? "Fabric Loader" : (e.loaderName || "加载器");
    const lv = e.loaderVersion ? `${loaderName} ${e.loaderVersion} ` : `当前 ${loaderName} `;
    const javaVersion = Number(e.classMajor) >= 49 ? Number(e.classMajor) - 44 : null;
    const classLabel = javaVersion ? `class file ${e.classMajor}（Java ${javaVersion}）` : `class file ${e.classMajor}`;
    return {
      fault: javaVersion ? `${loaderName} 的 ASM 无法读取 Java ${javaVersion} 类` : `${loaderName} 的 ASM 无法读取类文件`,
      evidence: `${lv}的 ASM 无法读取 ${classLabel}，游戏还没加载就失败${e.javaVersion ? `（日志里运行的是 Java ${e.javaVersion}）` : ""}`,
      steps: [
        `核对 ${loaderName} 的发布说明，选择同时支持当前 Minecraft 和 Java 版本的版本`,
        `通过启动器重新安装该实例的 ${loaderName}，确认实例实际使用了所选版本`,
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
        "模组或插件 jar 通常没有可执行主类，不能直接作为游戏启动目标",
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
    if (/^\d+$/.test(e.mainClass || "") && !e.mainLaunchRelay && e.suspectPage !== "launcher-game-not-found") {
      return {
        fault: `启动主类名无效（${e.mainClass}）`,
        evidence: `Java 收到的主类名为 ${e.mainClass}，不是有效 Java 主类；${e.suspectPage === "jvm-option-invalid" ? "日志没有对应的 Minecraft argument 行，" : "模板未收到对应的 Minecraft argument 证据，"}不能据此断言该值来自版本 JSON`,
        steps: [
          "先在 FCL 中重新安装或修复该实例，让启动器重新生成版本配置和启动参数",
          "检查实例自定义 JVM 参数与版本设置，移除手写的异常主类或参数片段；不要猜测它一定来自哪个 JSON 字段",
          "更新 FCL 后重新启动；若仍报同一主类名，保留完整启动日志与实例版本信息反馈维护者",
        ],
        notes: ["当前只能确认主类名无效及配置可能异常；没有 Minecraft argument 对应行，不能确定损坏来源"],
      };
    }
    return {
      fault: `启动参数异常（主类名变成 ${e.mainClass}）`,
      evidence: `Java 把 ${e.mainClass} 当成主类；版本 JSON 或启动参数可能存在配置异常，但日志未直接给出具体字段来源`,
      steps: [
        "在 FCL 里重新安装或修复该版本，让版本 JSON 与启动参数重新生成",
        "检查版本设置中的自定义启动参数，重点核对主类及参数拆分；不要无依据修改 JSON 字段",
        "把 FCL 更新到最新版后重新启动，仍失败则保留完整启动日志反馈维护者",
        "不要按“缺类”去移除模组，这个错误发生在 JVM 启动入口",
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
      evidence: e.kiltEvidence ? `日志原文：${e.kiltEvidence}` : "日志明确记录了 Kilt 加载 Forge 模组或把模组注入 Fabric，同时出现类加载或初始化失败",
      steps: [
        "换纯 Fabric 或纯 Forge 版本，别在同一实例里用 Kilt 混装 Forge 模组，这是最稳定的解",
        "必须用 Kilt 的话，先只保留核心模组复现，再逐个加回其它模组，定位触发类加载失败的组件",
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
      fault: e.modId ? `模组在配置加载前读取配置（${e.modId}）` : "有模组在配置加载前读取配置",
      evidence: A([
        "最终崩溃报告：java.lang.IllegalStateException: Cannot get config value before config is loaded.",
        e.configFrame || e.finalAttributedFrame ? `；调用帧 ${e.configFrame || e.finalAttributedFrame}${e.modId ? `，处理器归属 ${e.modId}` : ""}` : (e.modId ? `；调用模组 ${e.modId}` : "；日志未确认具体调用模组"),
        "；配置值在加载完成前被读取，游戏随后崩溃",
      ]).join(""),
      steps: A([
        e.modId ? `先移除或更新 ${e.modId}：它在配置尚未加载时就读取配置` : "更新最近安装的模组：日志显示有模组在配置尚未加载时就读取配置",
        e.modId ? `把 ${e.modId} 换成支持当前${loadersLabel(e)} / 游戏版本的构建` : "确认所有模组都支持当前游戏和加载器版本",
        "找不到更新就暂时移除最近安装或更新的模组，确认能否进入主菜单",
      ]),
      notes: ["后面的渲染/粒子模组报错可能是恢复流程里的二次崩溃，先处理配置读取异常"],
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
    const mod = e.transformerMod || "涉及模组";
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
        "如果发生在模组下载或仓库详情页，退出该页面后重新打开；持续出现时附上完整堆栈和操作步骤反馈给 FCL",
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
        `；这个反射库是 ${modName || "涉及模组"} 用来改 JDK 内部结构的，在当前 Java / 平台上没跑起来`,
        e.bwLocatorFailed ? "，外层是 ServiceConfigurationError：IModLocator Provider 无法实例化，游戏停在 mod 发现阶段" : "",
      ]).join(""),
      steps: A([
        `先移除 ${modName || "这个用到 BurningWave 的模组"}，确认游戏能正常启动`,
        e.bwArch && e.logArch && e.bwArch !== e.logArch
          ? `优先更新 ${modName || "该反射库"}，或临时换回加载器推荐且与当前 ${e.logArch} 设备匹配的完整 Java 运行时做对照`
          : `核对加载器推荐的 Java 版本与当前构建是否配套；仅为排查可临时换回推荐 Java，不要无证据升级到更高大版本`,
        "如果该模组只是别的模组的前置库，同时更新依赖它的模组，或等作者适配新版 Java",
        "在 mods 里找不到对应功能就删掉该模组再启动，先确保能进游戏",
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
        evidence: `${e.modId} 的客户端入口引用 ${e.missingClass}，对应 ${e.missingLib} 的运行库类，但实例里没有装 ${e.missingLib}`,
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
          `把该模组换成与 ${mcNow} 匹配的构建（同一条发布线里选对应 MC 版本的文件）`,
          `如果它是别的模组的前置库，也要同步更新，避免主模组和前置版本错位`,
          `暂时没有适配版本就移除 ${e.modId}，先让游戏能进`,
          getFact(e, "logHasFabricModJson", false) ? "不要只改 fabric.mod.json 里的版本号或依赖声明，方法签名仍然对不上" : "不要只改配置文件里的版本号或依赖声明，方法签名仍然对不上",
        ]),
        notes: [
          getFact(e, "logHasFabricApi", false) ? "这不是缺前置，补 fabric-api 也无效；真正原因是模组为另一个 MC 版本编译，原版方法签名变了" : "这不是缺前置，补前置也无效；真正原因是模组为另一个 MC 版本编译，原版方法签名变了",
          e.entryFrameClass ? "报错栈落在模组自己的类初始化里，属于该模组与游戏版本不匹配" : "报错方法名里的混淆名（如 method_xxxxx）属于当前游戏版本",
        ],
      };
    }
    return {
      fault: `模组 ${e.modId} 的 Fabric 入口初始化失败（底层异常尚未展开）`,
      evidence: A([
        `Fabric 执行 ${e.modId} 的入口时收集到异常${e.entryStage ? `（${e.entryStage} 阶段）` : ""}`,
        "；当前日志未给出可展开的底层异常，不能据此断言缺前置、版本冲突或最终退出原因",
      ]).join(""),
      steps: [
        `备份后在测试副本中暂时移出 ${e.modId}，重新启动确认是否能绕过入口失败`,
        `把 ${e.modId} 更新到支持当前 Minecraft、加载器和设备平台的构建，再复现验证`,
        "重新导出包含完整 Caused by 的日志和同一时间崩溃报告，反馈维护者前先确认底层异常",
      ],
    };
  }

  const mdExceptions = Array.isArray(e.evidence?.exceptions) ? e.evidence.exceptions : [];
  const mdError = mdExceptions.find((x) => /ModDirectorException/i.test(x.type || ""));
  const mdCause = mdExceptions.find((x) => /ConnectException|SocketTimeoutException/i.test(x.type || ""));
  const mdExit = e.sawExitTrapped || e.exitTrapped || mdExceptions.some((x) => /ExitTrappedException/i.test(x.type || ""));
  if (e.type === "moddirector_network" || (mdError && mdCause && mdExit)) {
    const failed = Array.isArray(e.modDirectorMods) ? e.modDirectorMods.filter(Boolean) : [];
    return {
      fault: "ModDirector 下载数据库时网络连接失败，随后主动终止启动",
      evidence: A([
        e.modDirectorError || (mdError ? `${mdError.fullType || mdError.type}: ${mdError.message || ""}`.trim() : "ModDirectorException: Failed to retrieve StopModReposts database"),
        e.modDirectorCause || (mdCause ? `${mdCause.fullType || mdCause.type}: ${mdCause.message || ""}`.trim() : "") ? `；底层原因 ${e.modDirectorCause || `${mdCause.fullType || mdCause.type}: ${mdCause.message || ""}`.trim()}` : "",
        failed.length ? `；未能安装 ${failed.join("、")}` : "",
        e.modDirectorFailureCount ? `；共 ${e.modDirectorFailureCount} 次下载失败` : "",
        mdExit ? "；最后的 ExitTrappedException 是 ModDirector errorExit 主动退出形成的包装" : "",
      ]).join(""),
      steps: [
        "先检查网络、DNS、代理和防火墙，确认能访问 ModDirector 使用的数据库及模组下载地址",
        "网络恢复后重试；若只是临时超时，可以在不修改游戏文件的情况下重新启动",
        "把 ModDirector 更新到支持当前 Minecraft / Forge 的构建，或暂时关闭它的自动安装 / 在线检查功能",
        "仍需要自动下载功能时，在 config/mod-director 中核对对应规则，并只保留当前确实需要的条目",
        "不要为这次退出更换 Forge 或 Java：日志里的直接原因是数据库连接超时，不是加载器版本或 Java 运行时不兼容",
      ],
      notes: ["ModDirector 在下载失败后调用 errorExit，ExitTrappedException 是退出结果；先修复网络或暂停该工具的在线安装流程"],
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
        getFact(e, "logHasLatestLog", false)
          ? "仍然只有这一段日志，就补完整的 latest.log（带 Caused by）再查"
          : "仍然只有这一段日志，就补完整的启动日志（带 Caused by）再查",
      ],
    };
  }

  if (e.type === "native_crash") {
    const mod = e.nativeModule || "";
    const off = e.nativeOffset ? `+${e.nativeOffset}` : "";
    if (e.finalAttributedMod && mod && /^[\w.$]+$/.test(mod) && !/\.(?:dll|so|dylib)(?:\b|\.)/i.test(mod)) {
      return {
        fault: `${e.finalAttributedMod} 的 Java 方法在原生/JIT 执行时崩溃${e.nativeCode ? `（${e.nativeCode}）` : ""}`,
        evidence: A([
          e.finalEvidence?.raw || `Problematic frame：${e.nativeFrame || mod}`,
          `；帧所属模块为 ${e.finalAttributedMod}`,
          "；这是 hs_err 点名的 Java 方法帧，不是通用本地库缺失，也不能描述成 JVM 外的库崩溃",
        ]).join(""),
        steps: [
          `更新 ${e.finalAttributedMod} 及与当前 Minecraft、Java、加载器配套的构建，保留这份 hs_err 帧反馈维护者`,
          "用备份实例临时移出该模组做对照；若只在特定画面操作复现，记录操作步骤",
          "更新 Java 与启动器后复测；不要仅凭这条帧删除游戏本体或其它无关模组",
        ],
        notes: ["崩溃方法由 hs_err 直接点名；日志没有证明应改 JVM 参数或替换某个系统 DLL"],
      };
    }
    if (/^SIGILL$/i.test(e.nativeCode || e.signal || "")) {
      return {
        fault: "JVM / 本地库收到非法指令信号（SIGILL）",
        evidence: `hs_err 报告 SIGILL${e.nativeCodeHex ? ` (${e.nativeCodeHex})` : ""}${mod ? `；Problematic frame：${mod}${off}` : ""}；这是原生非法指令，不是访问越界`,
        steps: [
          "先更新启动器并换用完整、架构匹配的 Java 运行时做对照，排除裁剪或补丁运行时",
          e.renderer ? `核对并更新当前渲染器 ${e.renderer} 与设备图形驱动，再用另一套渲染器复测` : "更新设备图形驱动，并用另一套受支持的图形后端复测",
          "检查 CPU/内存超频与系统稳定性；SIGILL 也可能由硬件不支持当前指令集触发",
          "保留完整 hs_err、Problematic frame 和最近改动记录反馈启动器或运行时维护者",
        ],
        notes: ["SIGILL 表示非法指令，不能解释成 EXCEPTION_ACCESS_VIOLATION；日志未给出归属证据时，不要直接点名或批量移除模组"],
      };
    }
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
            ? (getFact(e, "logHasMobileGlues", false)
              ? `在 FCL 里把渲染器从 ${rendererName} 换成 MobileGlues（MG），重启后再试`
              : `在 FCL 里把渲染器从 ${rendererName} 换成另一个渲染器（Zink 或 Krypton Wrapper），重启后再试`)
            : `渲染器是 ${rendererName}，改用 ${getFact(e, "logHasMobileGlues", false) ? "MobileGlues（MG）" : "另一个渲染器"} 或清掉实例里的 Holy-GL4ES 配置后重启`,
          "FCL 对 Holy-GL4ES 的 Minecraft 版本支持有上限。更高版本请切换至支持该版本的渲染器",
          `若换用${getFact(e, "logHasMobileGlues", false) ? " MobileGlues " : "其它渲染器"}后仍然崩溃，可尝试设备支持的 Zink 或 Krypton Wrapper 进行对照`,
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
    if (e.osMesaContextCrash) {
      return {
        fault: `创建 OpenGL 上下文时 ${e.nativeContextLib || "OSMesa"} 原生崩溃${e.signal ? `（${e.signal}）` : ""}`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          `；${e.nativeContextLib || "OSMesa"} 的崩溃帧位于 OSMesaCreateContextAttribs → OSMesaCreateContext → glfwCreateWindow 调用链`,
          e.nativeJavaFrames ? `；日志保留了可读 Java 帧：${e.nativeJavaFrames.match(/org\.lwjgl\.glfw\.GLFW\.glfwCreateWindow[^\n]*/i)?.[0] || "GLFW 创建窗口"}` : "",
        ]).join(""),
        steps: [
          "先核对启动器/渲染器提供的 OSMesa 与当前 Java、LWJGL、CPU 架构是否配套，更新启动器及渲染器组件后重试",
          "在启动器中切换到设备支持的其它 OpenGL 后端做对照，确认是否只在当前上下文创建配置下崩溃",
          "崩溃发生在窗口/上下文创建阶段，日志尚未证明某个光影包参与；先修原生组件，再用默认光影复测",
          "保留 hs_err 的完整原生帧和 Java 帧反馈给启动器或渲染器维护者",
        ],
        notes: ["OSMesaCreateContext 是上下文创建调用，不是存档或模组 Java 异常；不能把顶层库名直接当作模组归属"],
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
          getFact(e, "logHasMobileGlues", false)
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
          !maskedVersion(e.jvmSummary) && e.jvmSummary ? `；运行环境 ${e.jvmSummary}` : "",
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
      // 编译器只是“背锅”，真正触发它的多半是该模组的代码（常与渲染/高频 tick 有关）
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
            : ((e.modId || e.javaFrameMod) ? `先更新或暂时移出 ${e.modId || e.javaFrameMod}${e.javaFrameModVer ? ` ${e.javaFrameModVer}` : ""}；hs_err 已点名它的代码帧，不要把包名 software 当作模组名` : pkg ? `先查 ${pkg} 是哪个模组（mods 文件夹里对应它的 jar），把它更新到最新版` : "先把最近装/更新的模组更新到最新版"),
          getFact(e, "logHasTieredStop", false)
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
            : e.jitCallerClass
              ? `顶层帧 ${frame} 是库或 JVM 代码，不能单独当作模组；调用链中的 ${e.jitCallerClass} 是进一步核对模组版本的线索，仍需复现确认`
              : "hs_err 有可读 Java 帧，但未确认具体模组归属，不能凭库帧点名模组",
        "先从 Java 运行时 / JVM 参数和内存稳定性排查；不要仅凭 Java 帧所属类点名具体模组或光影",
      ]);
      return {
        fault: interpreted
          ? `JVM 解释执行 Java 帧时原生崩溃${sig ? `：${sig}` : ""}`
          : `JVM 运行时原生崩溃${sig ? `：${sig}` : ""}`,
        evidence: A([
          sig ? `hs_err 头是 ${sig}` : "hs_err 报告原生崩溃",
          `，崩溃发生在${frameLabel} ${frame}${frameMod && !frame.includes(frameMod) ? `（来自 ${frameMod}）` : ""}`,
          e.jitCallStack && e.jitCallStack.length ? `；可读 Java 调用链：${e.jitCallStack.slice(0, 4).join(" → ")}` : "",
          invoke ? `，最后停在 ${invoke} 指令` : "",
          thr ? `，${thr}` : "",
          dur ? `，此时游戏已经运行了 ${dur}` : "，日志未提供可确认的游戏运行时长",
          !maskedVersion(e.jvmSummary) && e.jvmSummary ? `；运行环境 ${e.jvmSummary}` : "",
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
    if (e.internalError && e.jitCompiler) {
      const compiler = e.jitCompiler;
      return {
        fault: `JVM ${compiler ? `${compiler} ` : ""}编译器内部错误${e.compileTask ? `（编译 ${e.compileTask}）` : ""}`,
        evidence: A([
          `hs_err 报告 ${e.internalError}`,
          e.compileTask ? `；${compiler || "JVM"} CompilerThread 正在编译 ${e.compileTask}` : "",
          e.compileTaskScope === "mod" ? "；编译目标是模组代码，但内部错误发生在 JVM 汇编器，不能据此断言模组是唯一根因" : "",
          e.nativeModule ? `；崩溃帧是 ${e.nativeModule}${e.nativeOffset ? `+${e.nativeOffset}` : ""}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          "更新 FCL，并换一个完整、架构匹配的 Java 运行时（同版本最新补丁版或稳定 LTS）对照",
          e.compileTaskScope === "mod"
            ? `保留 hs_err；可在测试副本中更新或临时移出提供 ${e.compileTaskClass || e.compileTask} 的模组做对照，不要批量删除模组`
            : "保留 hs_err，并记录最近新增或更新的模组，用于复现对照",
          "检查自定义 JVM 参数，先恢复默认",
          "不要仅凭这条内部错误降低内存；日志没有提供内存耗尽证据",
          "仍复现时把完整 hs_err、replay 文件和编译任务反馈给启动器或 Java 提供方",
        ]),
        notes: ["这是 JVM 编译器内部致命检查，不是日志已证实的内存耗尽；编译任务是复现线索，不能排他归因给对应模组"],
      };
    }
    if (e.internalError) {
      return {
        fault: "JVM 内部错误（hs_err）",
        evidence: `hs_err 报告 JVM 内部错误：${e.internalError}${e.signal ? `（${e.signal}）` : ""}${e.nativeModule ? `；Problematic frame：${e.nativeModule}${e.nativeOffset ? `+${e.nativeOffset}` : ""}` : ""}`,
        steps: [
          "换一个完整的 Java 运行时（重新安装/换版本）对照，排除运行时文件损坏或补丁版本问题",
          "更新 FCL / 启动器后再试",
          "保留完整 hs_err 和崩溃前的类加载/转换记录，核对 JVM 参数与运行时组合",
          "如果问题仍可复现，请带 hs_err 找启动器或 Java 提供方，并提供最近新增或更新的模组清单以便对照",
        ],
        notes: ["JVM 内部错误确认运行时触发了致命检查；来源尚未确认，日志未证明非法字节码、内存压力、CPU/内存超频或具体模组是根因，不要无证据删除全部模组或渲染器"],
      };
    }
    if (e.agentCrash) {
      if (e.agentCaller) {
        const agentList = e.agents && e.agents.length ? e.agents.join("、") : "";
        return {
          fault: `libinstrument.so 原生崩溃，调用链经过 ${e.agentCaller.id}`,
          evidence: A([
            `崩溃发生在 libinstrument.so（JVM 插桩本地库）${e.hsThread ? `，当前线程 ${e.hsThread}` : ""}`,
            e.agentCaller.frame
              ? `；Java 调用链出现 ${e.agentCaller.id}@${e.agentCaller.ver} 的 ${e.agentCaller.frame}`
              : `；Java 调用链出现 ${e.agentCaller.id}@${e.agentCaller.ver}`,
            e.agentApi ? `；链路经过 InstrumentationImpl.${e.agentApi}` : "",
            agentList ? `；当前加载的 javaagent：${agentList}` : "",
            "；这段链路说明涉及该组件，但不能单凭调用顺序断定它就是原生崩溃根因",
          ]).join(""),
          steps: A([
            `先更新${launcherLabel(e)}，并换一个完整、架构匹配的 Java 运行时；保留当前 JVM 参数做对照`,
            agentList
              ? `用测试配置逐个关闭额外 javaagent 排查（当前加载：${agentList}），确认是否与插桩环境有关`
              : "用测试配置关闭额外 javaagent，确认是否与插桩环境有关",
            `若仍复现，再更新或临时移出 ${e.agentCaller.id} 做对照；它是调用链候选，不应在排除运行时和 javaagent 前直接定为唯一根因`,
            "带 Problematic frame、完整 Java 调用链和 hs_err 一起反馈给启动器或 Java 提供方",
          ]),
          notes: ["libinstrument.so 是 JVM 插桩本地库；模组调用帧、Java 运行时和 javaagent 都应作为候选分别核对"],
        };
      }
      return {
        fault: "libinstrument.so / Java Agent 原生崩溃，根因候选包括 Java 运行时、javaagent、模组与渲染路径",
        evidence: A([
          `崩溃发生在 libinstrument.so（JVM 插桩本地库）${e.hsThread ? `，当前线程 ${e.hsThread}` : ""}`,
          e.agents && e.agents.length ? `；当前加载的 javaagent：${e.agents.join("、")}` : "",
          "；原生帧只能定位崩溃库，不能绝对排除模组或光影",
        ]).join(""),
        steps: [
          `先更新${launcherLabel(e)}，并换用一套完整、与设备 CPU 架构匹配的 Java 运行时做对照`,
          "在“设置 → 插件管理”临时关闭 MioLibPatcher 等兼容补丁，或换用不带额外 javaagent 的启动配置，再启动验证",
          "若仍复现，用测试副本逐个更新或临时移出最近变更的模组，并在默认光影下做对照；模组和光影都仍是候选，不能预先排除",
          "仍复现时核对启动器、渲染器与 Java 版本组合；保留 Problematic frame、完整 Java 调用链和 hs_err 反馈给开发者",
        ],
      };
    }
    if (/lib(?:minikin|hwui)\.so/i.test(mod)) {
      return {
        fault: `Android 系统文字测量库原生崩溃（${mod}）`,
        evidence: A([
          `hs_err 的实际崩溃帧是 ${mod}${off}`,
          e.javaStackTop ? `；附近 Java 帧为 ${e.javaStackTop}` : "",
          "；该库属于 Android 文字布局/UI 原生层，日志没有证明它由光影或渲染模组触发",
        ]).join(""),
        steps: A([
          "保留完整 hs_err、复现时的界面/输入法与字体设置，先更新启动器、渲染器和 Android 系统 WebView/字体相关组件做对照",
          "用测试副本暂时移出最近新增的文字、字体、HUD 或界面模组，再逐个加回；不要把光影作为唯一默认根因",
          "若在特定输入法、字体或文本渲染场景稳定复现，记录该操作路径并向启动器或系统组件维护者反馈",
          "仍复现时换用已知稳定的渲染器组合验证，保留原生帧和完整 Java 调用链",
        ]),
        notes: ["原生库名只能定位系统文字测量层，不能据此断言具体模组、CPU 或图形驱动是根因"],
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
          `JVM ${e.jitCompiler || "C2"} 编译器内部崩溃`,
          e.internalError ? `（${e.internalError}）` : "",
          scope === "mod" && targetClass ? `，编译目标为 ${targetClass}` : "",
        ]).join(""),
        evidence: A([
          e.internalError ? `hs_err 报告 ${e.internalError}` : `hs_err 报告 ${sigText}`,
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
          getFact(e, "logHasTieredStop", false)
            ? "日志里已有 -XX:TieredStopAtLevel=1，可用它只启用 C1 来验证；能进游戏但会略卡"
            : "需要验证 JIT 影响时可临时加 -Xint 只跑解释器（能进游戏但会明显变慢），观察是否不再崩溃",
          "更新 Java 运行时后再试；Android 端可在启动器里选内置的 Java 运行时",
          "按上述分流处理后仍复现，再关闭内存 XMP/CPU 超频并检查系统稳定性",
          A([
            "仍然复现就带上完整 hs_err 日志",
            getFact(e, "logHasReplayPid", false) ? "、replay_pid 文件" : "",
            "、崩溃时的模组列表和最近改动记录反馈",
          ]).join(""),
        ]),
        notes: A([
          e.internalError ? "这是 JVM 编译器触发的内部致命检查，不是日志已证实的内存耗尽；降低内存不能作为确定修复" : "",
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
          e.nativeOom
            ? `把实例分配内存从 ${e.xmxMB ? `${e.xmxMB}M（约 ${gb}G）` : '当前值'}调小，给系统留出余量，重新启动游戏后再试`
            : '日志没有内存不足证据；仅在系统内存吃紧时把实例分配内存适当调小做对照，不能把降内存当成确定修复',
          getFact(e, "logHasAlwaysPreTouch", false)
            ? "启动器里额外的 JVM 参数先恢复默认，特别是 -XX:+AlwaysPreTouch"
            : "启动器里额外的 JVM 参数先恢复默认，去掉手动调优 / 预分配类参数",
          "更新 Java 和启动器后再试",
          "如果游戏仍然崩溃，请暂时移出光影和渲染类模组，再逐个加回",
        ]),
      };
    }
    if (/^(libjvm|jvm)\.(so|dll|dylib)$/i.test(mod) && !e.internalError && /shaderc|Shaderc|nshaderc_compile_into_spv/i.test(`${e.javaStackTop || ""} ${e.nativeJavaBusinessFrame || ""} ${e.nativeCallerFrame || ""}`)) {
      return {
        fault: "着色器编译的原生调用链崩溃（LWJGL shaderc / JVM upcall）",
        evidence: A([
          `hs_err 崩溃帧落在 ${mod}${off}，Java 调用链经过 LWJGL shaderc 编译 SPIR-V`,
          e.nativeJavaBusinessFrame ? `；关键 Java 帧 ${e.nativeJavaBusinessFrame}` : e.javaStackTop ? `；关键 Java 帧 ${e.javaStackTop}` : "",
          "；日志没有内存耗尽证据，不能据此确认 JVM 自身缺陷或要求降低内存",
        ]).join(""),
        steps: [
          "核对 Java、LWJGL 与 shaderc 是否为当前 Minecraft/渲染组件要求的配套构建",
          "更新 RenderPearl 与光影/渲染组件后，在测试副本中关闭光影做对照",
          "保留维度切换、创建 pipeline 和完整 shaderc 调用栈反馈对应渲染组件维护者",
        ],
        notes: ["jvm.dll 帧是 upcall 崩溃位置；实际调用链是 RenderPearl 经 LWJGL FFM/JNI 进入 shaderc，不是已确认的 JVM 根因"],
      };
    }
    if (/^(libjvm|jvm)\.(so|dll|dylib)$/i.test(mod) && !e.internalError) {
      return {
        fault: `JVM 自身原生崩溃${e.nativeCode ? `（${e.nativeCode}）` : e.signal ? `（${e.signal}）` : ""}（${mod}）`,
        evidence: A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          e.signal ? `，信号 ${e.signal}` : "",
          `；崩溃帧落在 ${mod}${off}，是 JVM 自己的原生代码`,
          !maskedVersion(e.jvmSummary) && e.jvmSummary ? `；运行环境 ${e.jvmSummary}` : "",
          "，崩溃位置在 JVM 原生代码；涉及模组是否触发仍需看 Java 帧，不能仅凭库名排除",
          e.javaStackTop ? `；崩溃前最近的 Java 帧是 ${e.javaStackTop}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          getFact(e, "logHasAlwaysPreTouch", false)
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
          "驱动内崩溃仍可能由模组的渲染调用触发；更新驱动后若仍复现，按 hs_err 中最后 Java 帧对应的模组做对照测试，不要直接删除游戏本体",
        ]),
        notes: [
          "这是显卡驱动的图形库崩溃（hs_err 里的原生崩溃），不是涉及模组的 Java 异常",
        ],
      };
    }
    // macOS 的 OpenGL 框架（GLEngine / GLDriver）：苹果已废弃 OpenGL，GL 调用都转成 Metal，
    // 崩溃在这里说明是系统图形栈 + 渲染器/光影的组合问题，不是涉及模组的 Java 异常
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
          `；崩溃帧是 GLEngine${off}（gleUpdateCtxDirtyStateForBufStampChange），这是 macOS 自带的 OpenGL 框架`,
          hw ? `；这台机器是 ${hw}` : "",
          e.javaStackTop ? `；崩溃前最后一次 GL 调用是 ${e.javaStackTop}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          "先关掉光影，把渲染距离、画质调低，再启动一次做对照；这只用于缩小范围，日志没有证明光影是根因",
          "检查 Iris / Sodium 与当前 Minecraft、RenderPearl 的版本配套；日志中的渲染调用帧只是排查候选，不是已确认根因",
          getFact(e, "logHasAlwaysPreTouch", false)
            ? "启动器里的 JVM 参数恢复默认（去掉 -XX:+AlwaysPreTouch 之类的手动参数），把实例内存调小一些再试"
            : "启动器里的 JVM 参数恢复默认（去掉手动调优类参数），把实例内存调小一些再试",
          "更新启动器和 Java 到最新版后再启动一次；仍然崩就换一个更轻量的光影包，或暂时不装光影玩",
        ]),
        notes: [
          "崩溃发生在 macOS 自带的 OpenGL 框架里；Sodium/Iris 调用链只是排查上下文，不能据此确认具体模组或存档损坏",
          "日志里“Failed to create shader rendering pipeline, disabling shaders”是光影加载失败后的自动降级，游戏还能继续跑；真正结束进程的是这次的 hs_err",
        ],
      };
    }
    // 系统 GLES 驱动库：libGLESv2_mtk.so（MediaTek/Mali）、libGLESv2_adreno.so（高通）、
    // libGLESv2_mali.so、libGLESv2_powervr.so —— 崩溃在设备 GPU 驱动里，不是模组的 Java 异常
    const systemGles = /^lib(?:GLESv2|GLESv1|EGL)_(?:mtk|adreno|mali|powervr|sgx|img)/i.test(mod);
    if (systemGles) {
      const vendor = e.gpuRendererName || (/mtk/i.test(mod) ? "MediaTek 设备" : /mali/i.test(mod) ? "Mali GPU" : /powervr|sgx|img/i.test(mod) ? "PowerVR GPU" : "Qualcomm Adreno GPU");
      const rawCaller = e.angleCallerClass || "";
      const callerMod = /^(?:net\.fabricmc\.loader\.|cpw\.mods\.|net\.minecraftforge\.|org\.quiltmc\.loader\.)/i.test(rawCaller) ? "" : rawCaller;
      const callerJar = callerMod ? e.angleCallerJar || "" : "";
      return {
        fault: `GPU 驱动原生崩溃${e.signal ? `（${e.signal}）` : ""}（${mod}）`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          `；崩溃帧是 ${mod}${off}`,
          `，这是 ${vendor} 环境中的 OpenGL ES 驱动库`,
          callerMod ? `；崩溃前最后一个模组 Java 帧来自 ${callerMod}${callerJar ? `（${callerJar}）` : ""}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          "先把游戏内的光影关闭，把渲染距离、各向异性过滤、抗锯齿等画面选项调低，再启动一次",
          callerMod ? `若关闭光影后仍复现，再在测试副本中临时停用 ${callerJar || callerMod.split(".").pop()} 做对照；不能把加载器类当作模组` : "关闭光影后仍复现，再检查最近更新的渲染类模组并逐项做对照，不要批量删除",
          "检查手机系统更新与 GPU 驱动，并更新当前渲染器后再试",
          "换个渲染器（Zink / Krypton Wrapper）对照测试，确认是驱动还是渲染器的问题",
        ]),
        notes: [
          "崩溃发生在设备 GPU 驱动的图形库里，不是涉及模组的 Java 异常；删存档不是优先措施，重装整合包通常也不能解决驱动内部崩溃",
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
          getFact(e, "logHasMobileGlues", false)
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
          "这不是涉及模组的 Java 异常：崩溃发生在 MobileGlues 转译给 ANGLE 的原生图形库里",
        ],
      };
    }
    if (/^libc\.so(?:\.\d+)*$/i.test(mod)) {
      return {
        fault: `libc 原生函数崩溃${e.nativeCode || e.signal ? `（${e.nativeCode || e.signal}）` : ""}`,
        evidence: A([
          e.nativeFrame ? `Problematic frame：${e.nativeFrame}` : `Problematic frame：${mod}${off}`,
          e.nativeCode || e.signal ? `；崩溃头：${e.nativeCode || e.signal}` : "",
          !maskedVersion(e.jvmSummary) && e.jvmSummary ? `；JVM：${e.jvmSummary}` : "",
          e.hsErrPath ? `；hs_err：${e.hsErrPath}` : "",
          "；这是系统 C 库中的原生崩溃，不是 Java 异常栈",
          e.nativeEarlyContext ? `；早期 ${e.nativeEarlyContext} 记录需另行核对，不能替代该崩溃帧` : "",
        ]).join(""),
        steps: [
          "更新启动器与 Java 运行时到当前 Minecraft 支持的版本，先排除运行时与系统库兼容问题",
          "核对最近是否更换过渲染器、系统或 Java；用备份实例做单项对照，保留 hs_err 原文",
          "若只在特定渲染器或设备出现，切换渲染器/图形后端验证；不要仅凭 libc 帧点名某个模组",
          "若 JVM 生成了 hs_err 文件，请一并提交；保留 Problematic frame 和退出前完整日志反馈给启动器或 Java 运行时维护者",
        ],
        notes: ["日志中的 libc 帧只说明原生执行位置，不能直接证明是某个模组的 Java 调用导致"],
      };
    }
    if (/osmesa/i.test(`${mod} ${e.nativeFrame || ""}`)) {
      return {
        fault: `OSMesa 原生库崩溃${e.nativeCode ? `（${e.nativeCode}）` : ""}`,
        evidence: A([
          `Problematic frame：${e.nativeFrame || mod}`,
          e.nativeCode ? `；信号 ${e.nativeCode}` : "",
          e.nativeEarlyContext ? `；早期记录 ${e.nativeEarlyContext}，需与原生帧分开验证` : "",
          "；没有上下文创建调用链时，不能改判为 OSMesa 上下文创建失败",
        ]).join(""),
        steps: [
          "优先更新 FCL 配套的 gl4es/OSMesa 与 OpenGL 运行库，核对 libOSMesa 的版本和设备架构",
          "更新或回退设备 GPU 驱动，并用另一个渲染器/图形后端做单项对照",
          "保留 hs_err_pid、Problematic frame 和符号缺失原文反馈维护者",
          "不要先移出光影或其它渲染模组；当前证据只定位到 OSMesa 原生库",
        ],
        notes: ["直接崩溃帧在 OSMesa；早期 Cacio/gl4es 记录和符号缺失需验证，不能据此点名某个 Java 模组"],
      };
    }
    const isAddr = /^0x[0-9a-f]+$/i.test(mod);
    if (/vulkan_freedreno|libvulkan|zink/i.test(`${mod} ${e.nativeFrame || ""}`)) {
      return {
        fault: `图形驱动原生崩溃${e.nativeCode ? `（${e.nativeCode}）` : ""} / ${mod}`,
        evidence: A([
          `Problematic frame：${e.nativeFrame || mod}`,
          e.nativeCode ? `；崩溃信号 ${e.nativeCode}` : "",
          e.gpuRendererName ? `；日志 GL info：${e.gpuRendererName}` : "",
          "；故障位于 Vulkan 图形驱动，不是某个模组的 Java 异常栈",
        ]).join(""),
        steps: A([
          "先更新或回退设备 GPU 驱动、Vulkan 运行库及渲染插件，核对 Mesa/Zink 组合是否兼容",
          "临时切换到其它图形后端或渲染器做对照，确认是否只在当前驱动组合复现",
          "用备份实例保留同一场景测试，并保存 hs_err、Problematic frame 和退出前完整日志",
          "早期认证或模组兼容警告不能替代这份原生崩溃帧，不要据此直接删除业务模组",
        ]),
        notes: ["真实故障库是 Vulkan 驱动；日志没有给出某个模组直接触发该原生帧的证据"],
      };
    }
    if (mod && !isAddr && /^[\w.$]+$/.test(mod) && !/\.(?:dll|so|dylib)(?:\b|\.)/i.test(mod)) {
      return {
        fault: `${e.modId || "该模组"} 的 Java 方法在原生/JIT 执行时崩溃${e.nativeCode ? `（${e.nativeCode}）` : ""}`,
        evidence: A([
          e.finalEvidence?.raw || `Problematic frame：${e.nativeFrame || mod}`,
          e.modId ? `；帧所属模块为 ${e.modId}` : "",
          "；这是 hs_err 点名的 Java 方法帧，不是通用本地库缺失，也不能描述成 JVM 外的库崩溃",
        ]).join(""),
        steps: [
          `更新${e.modId ? ` ${e.modId}` : "该模组"}及与当前 Minecraft、Java、加载器配套的构建，保留这份 hs_err 帧反馈维护者`,
          "用备份实例临时移出该模组做对照；若只在特定画面操作复现，记录操作步骤",
          "更新 Java 与启动器后复测；不要仅凭这条帧删除游戏本体或其它无关模组",
        ],
        notes: ["崩溃方法由 hs_err 直接点名；日志没有证明应改 JVM 参数或替换某个系统 DLL"],
      };
    }
    return {
      fault: `原生崩溃${e.nativeCode ? `（${e.nativeCode}）` : e.signal ? `（${e.signal}）` : ""}${mod && !isAddr ? ` / ${mod}` : ""}${e.nativeFrameMissing ? "（当前线程崩溃帧缺失）" : ""}`,
      evidence: isAddr
        ? A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          `，Problematic frame 只有裸地址 ${mod}，没有对应模块名`,
          e.javaStackTop ? `；最近的 Java 帧是 ${e.javaStackTop}` : "",
          e.nativePlatform ? `（${e.nativePlatform}）` : "",
          "；仅凭裸地址不能断言它属于 JIT 代码段或某个图形驱动",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join("")
        : A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          e.signal ? `，信号 ${e.signal}` : "",
          e.nativeFrameMissing ? "；没有可用的当前线程 Problematic frame；不能借用其它线程帧，报告若只保留 Signal Handlers 注册表，它也不是崩溃帧，不能据此认定 libjvm.so 是故障库或实际致命信号" : `；崩溃帧是 ${mod || "本地库"}${off}${e.nativeFrame ? `（${e.nativeFrame}）` : ""}`,
          `，运行环境 ${e.jvmSummary || "Java"}${e.osName ? ` / ${e.osName}` : ""}${e.nativeFrameMissing ? "；当前线程的原生崩溃帧缺失" : "，属于 JVM 外的原生代码崩溃"}`,
          e.nativeEarlyContext ? `；早期另有 ${e.nativeEarlyContext} 初始化记录，但它不是这份 hs_err 的直接崩溃帧，需与原生栈分开排查` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
      steps: A([
        /openal|libaudiobase|alc\w*\(|AudioDevice|SoundEngine/i.test(`${mod} ${e.nativeFrame || ""}`)
          ? "先更新启动器附带的 OpenAL/音频原生库与设备音频驱动，再用最小实例对照是否由自定义音频后端触发"
          : "先核对崩溃库所属的启动器或渲染组件，更新或回退对应组件做对照；日志未证明某个模组直接触发该原生帧，不要先批量移除模组",
        "启动器里的 JVM 参数恢复默认，再更新 Java 和启动器",
        "更新 Java 和启动器后复测；只有崩溃帧或动态库清单点名具体组件时，才更新或临时移出该组件",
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
    const extraMissing = (e.depIssues || e.deps || []).filter((d) => d.missing || !d.actual || d.range === "[MISSING]");
    for (const d of extraMissing) steps.push(`安装与 ${d.modId || "请求方"} 配套的 ${d.id} ${d.range && d.range !== "[MISSING]" ? formatRange(d.range) : ""}；Java 版本问题与这些缺失项需一起处理`);
    for (const d of (e.depIssues || []).filter((row) => !/^java$/i.test(row.id) && !extraMissing.includes(row))) {
      steps.push(`同时核对次级依赖：${d.modId || "请求方"} 需要 ${d.id} ${formatRange(d.range)}；修复 Java 后仍需单独确认该模组依赖满足要求`);
    }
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
      const mcActual = cleanVersion(reqs.find((r) => r.target === "Minecraft")?.actual || e.mcVersion || e.gameVersion || "");
      steps.push(`把 ${modIds.join("、")} 换成支持当前${mcActual ? ` Minecraft ${mcActual}` : " Minecraft"} 和当前 Java 的版本；模组主页一般标注了支持的版本区间`);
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

  if (e.type === "fabric_conflict" || (e.type === "dep_version_mismatch" && (e.conflicts || []).length
    && (e.dependencyIssues || []).every((x) => x.relation === "breaks"))) {
    const seen = new Set();
    const lines = [];
    const dependencyRows = Array.from(new Map((e.dependencyIssues || []).map((x) => [`${x.requester}|${x.target}|${x.range}|${x.actual}|${x.relation}`, x])).values());
    const universalBreak = dependencyRows.find((x) => x.relation === 'breaks'
      && /^(?:\*|任意版本?|any(?: version)?|\(?-∞,∞\)?)$/i.test(String(x.range || '').trim()));
    if (universalBreak) {
      return {
        fault: `${universalBreak.requester} 与 ${universalBreak.target} 声明的版本范围互斥`,
        evidence: `${universalBreak.requester} breaks ${universalBreak.target} @ [*]；当前安装 ${universalBreak.target} ${cleanVersion(universalBreak.actual) || '已安装'}`,
        steps: [
          `移除 ${universalBreak.requester} 或 ${universalBreak.target} 其一后重启，保留需要的另一个`,
          '当前 breaks 约束覆盖对端全部版本，日志不能证明存在可解除该声明的替代构建；不要把“替换为任意版本”当作已确认修复',
          '若两个功能都需要，请让维护者发布明确取消该全版本排除的构建，再按完整依赖树验证',
        ],
        notes: ['全版本互斥是当前可直接确认的最小修复边界，未虚构兼容版本'],
      };
    }
    for (const c of e.conflicts || []) {
      const pairRows = dependencyRows.filter((x) => x.requester === c.aId && x.target === c.bId);
      // 同一请求已由 dependencyRows 完整记录，避免使用冲突行的请求方版本作为 actual。
      if (pairRows.length) continue;
      const actual = c.installed;
      const key = `${c.aId}|${c.bId}|${c.range}|${actual}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(
        c.kind === "dep"
          ? `${c.a} 需要 ${c.b} ${c.range}，当前是 ${cleanVersion(actual)}${/^[\w.+-]+$/.test(c.range || "") ? "（不是要求的指定版本）" : ""}`
          : `${c.a} 通过 breaks 声明排除 ${c.b} 的 ${c.range}；当前安装 ${c.b} ${cleanVersion(actual)}`
      );
    }
    const described = new Set(lines);
    for (const x of dependencyRows) {
      const conflict = x.relation === "breaks" ? (e.conflicts || []).find((c) => c.aId === x.requester && c.bId === x.target && c.kind !== "dep") : null;
      const text = x.relation === "breaks"
        ? `${conflict?.a || x.requesterName || x.requester} 通过 breaks 声明排除 ${conflict?.b || x.targetName || x.target} 的 ${conflict?.range || x.range || "日志声明的版本"}；当前安装 ${conflict?.b || x.targetName || x.target} ${visibleVersion(conflict?.installed || x.actual)}`
        : `${x.requesterName || x.requester} 需要 ${x.targetName || x.target} ${naturalRequirement(x.range)}，当前安装 ${visibleVersion(x.actual)}`;
      if (!described.has(text)) { lines.push(text); described.add(text); }
    }
    const names = Array.from(new Set([...(e.conflicts || []).flatMap((c) => [c.aId, c.bId]), ...dependencyRows.flatMap((x) => [x.requester, x.target])]));
    const displayName = (id) => dependencyRows.find((x) => x.requester === id)?.requesterName
      || dependencyRows.find((x) => x.target === id)?.targetName
      || (e.conflicts || []).map((c) => c.aId === id ? c.a : c.bId === id ? c.b : "").find((name) => typeof name === "string" && name)
      || id;
    const shownNames = names.map(displayName);
    const removals = e.fixRemove || [];
    const environmentRows = Array.from(new Map((e.dependencyIssues || []).filter((x) => /^(?:minecraft|java|fabricloader|fabric_loader)$/i.test(x.target))
      .map((x) => [`${x.target}|${x.range}|${x.actual}`, x])).values());
    const allFixes = Array.isArray(e.fixReplace) ? e.fixReplace : e.fixReplace ? [e.fixReplace] : [];
    const fixRows = allFixes
      .filter((x) => !/^(?:任意(?:版本)?|any(?: version)?|\d+)$/i.test(String(x.fixRange || x.want || "").trim()));
    const sameVersionFix = fixRows.find((x) => x.from && String(x.from).split(/[、,]/).map(cleanVersion).includes(cleanVersion(x.want)));
    if (sameVersionFix) {
      const exactRequirements = dependencyRows.filter((x) => x.relation === "requires" && (/^[\w.+-]+$/.test(x.range || "") || (() => {
        const m = String(x.range || "").match(/^\[\s*([^,]+)\s*,\s*([^\]]+)\s*\]$/);
        return m && m[1].trim() === m[2].trim();
      })()));
      const linked = Array.from(new Set([...names, ...dependencyRows.flatMap((x) => [x.requester, x.target])]));
      return {
        fault: `加载器建议同版本替换，但 ${sameVersionFix.name || sameVersionFix.id} 的互斥约束仍未解决`,
        evidence: A([
          `日志 Fix 却建议把 ${sameVersionFix.name || sameVersionFix.id} 从 ${cleanVersion(sameVersionFix.from)} 替换为同版本 ${cleanVersion(sameVersionFix.want)}；${lines.join("；")}`,
          ...exactRequirements.map((x) => `${x.requesterName || x.requester} 精确要求 ${x.targetName || x.target} ${naturalRequirement(x.range)}，当前为 ${visibleVersion(x.actual)}；这条要求与互斥约束属于同一组`),
        ]).join("；"),
        steps: A([
          ...environmentRows.map((x) => /^java$/i.test(x.target)
            ? `把 Java 从 ${visibleVersion(x.actual)} 调整为满足 ${naturalRequirement(x.range)} 的运行时`
            : `把 ${x.targetName || x.target} 从 ${visibleVersion(x.actual)} 调整为满足 ${naturalRequirement(x.range)} 的版本，或更换请求方构建`),
          `放弃同版本重装 ${sameVersionFix.name || sameVersionFix.id} ${cleanVersion(sameVersionFix.want)}；同版本替换不会改变已声明的互斥关系`,
          ...dependencyRows.filter((x) => x.relation === "breaks" && x.targetName && x.actual && x.actual !== "[MISSING]")
            .map((x) => `在发布页为 ${x.requester}${x.requesterName && x.requesterName !== x.requester ? `（${x.requesterName}）` : ""}选择不再声明排除 ${x.targetName} ${visibleVersion(x.actual)}、且与当前 Minecraft 和加载器配套的整套构建${x.requester === sameVersionFix.id ? "；这也覆盖其同版本替换无法解决的冲突" : ""}`),
          exactRequirements.length
            ? `先按请求方去重，再把 ${exactRequirements.map((x) => `${x.requesterName || x.requester} → ${x.targetName || x.target} ${naturalRequirement(x.range)}`).join("；")} 与 ${names.join("、")} 的互斥关系作为同一组联动处理；调整冲突方时不能破坏这些精确版本要求`
            : `在测试副本中调整 ${shownNames.join("、")} 中至少一方，选择明确同时满足当前 Minecraft、加载器和彼此约束的构建；日志没有给出可推导的精确目标版本`,
          `若没有兼容构建，先暂时移出 ${linked.slice(0, 3).map(displayName).join(" 或 ")} 做对照，不继续保留已确认冲突的组合`,
          "保留这段 Fix 与完整依赖关系反馈给加载器或整合包维护者，确认求解结果是否异常",
        ]),
        notes: ["同版本替换不能解决版本声明中的 breaks/requires 冲突；重复的精确依赖请求已去重，必须与互斥约束一起处理，这里不编造正确版本号"],
      };
    }
    if (fixRows.length || removals.length || allFixes.length) {
      return {
        fault: `模组版本冲突（${shownNames.join("、")}），加载器给出了一组 Fix`,
        evidence: A([
          lines.join("；"),
          ...allFixes.map((x) => `Fix 要求把 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from)} 替换为 ${x.fixRange || x.want}；这是整套冲突中的配套约束，不是可忽略的任意版本`),
          ...removals.map((x) => `Fix 要求移除 ${x.id}${x.version ? ` ${x.version}` : ""}`),
        ]).join("；"),
        steps: A([
          ...environmentRows.map((x) => /^java$/i.test(x.target)
            ? `把 Java 从 ${visibleVersion(x.actual)} 调整为满足 ${naturalRequirement(x.range)} 的运行时`
            : `把 ${x.targetName || x.target} 从 ${visibleVersion(x.actual)} 调整为满足 ${naturalRequirement(x.range)} 的版本`),
          ...allFixes.map((x) => {
            const peers = names.filter((id) => id !== x.id).map(displayName);
            return /^(?:任意(?:版本)?|any(?: version)?|\d+)$/i.test(String(x.fixRange || x.want || "").trim())
              ? `按 Fix 将 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from)} 替换为与 ${peers.join("、")} 全部约束兼容的具体构建；“任意版本”不是可安装的版本号`
              : `按 Fix 将 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from)} 替换为满足 ${x.fixRange || x.want} 的具体构建；必须与其它 Fix 一起执行，不能保留已知冲突的旧版本`;
          }),
          ...removals.map((x) => `按日志 Fix 建议移除 ${x.id}${x.version ? ` ${x.version}` : ""}，不要遗漏这项配套移除`),
          "替换文件而不是修改 jar 内的版本声明；这些冲突与 Fix 属于同一套求解结果，必须一起执行",
          "重新启动让 Fabric 完整解析依赖；若仍失败，保留完整依赖树核对是否还有其它约束",
        ]),
        notes: ["日志中的版本约束与 Fix 要整体处理，不能只解决其中一条依赖或只删除一个冲突组件"],
      };
    }
    const allFixRows = Array.isArray(e.fixReplace) ? e.fixReplace : e.fixReplace ? [e.fixReplace] : [];
    const dedupEnvironment = Array.from(new Map(environmentRows.map((x) => [`${x.target}|${x.range}|${x.actual}`, x])).values());
    return {
      fault: `模组版本冲突（${names.slice(0, 2).join(" ↔ ")}）`,
      evidence: A([
        lines.join("；"),
        ...allFixRows.map((x) => `Fix 要求把 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from)} 替换为与整套约束兼容的构建；日志未给出具体目标版本`),
      ]).join("；"),
      steps: A([
        ...dedupEnvironment.map((x) => /^java$/i.test(x.target)
          ? `把 Java 从 ${visibleVersion(x.actual)} 调整为满足 ${naturalRequirement(x.range)} 的运行时`
          : `把 ${x.targetName || x.target} 从 ${visibleVersion(x.actual)} 调整为满足 ${naturalRequirement(x.range)} 的版本，或更换请求方构建`),
        ...removals.map((r) => `按日志 Fix 建议移除 ${r.id}${r.version ? ` ${cleanVersion(r.version)}` : ""}，或改用不在该 breaks 列表中的构建后重新测试`),
        ...allFixRows.map((x) => `按日志 Fix 将 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from)} 换成与当前实例及全部约束兼容的具体构建；“任意版本”不是可安装的版本号`),
        ...(removals.length ? [] : [`按冲突链把 ${names.join(" / ")} 调到互相兼容的版本`]),
        removals.length ? "这是日志明确给出的移除建议；不要改成移除冲突描述中的另一方" : "替换构建与版本调整属于同一组方案，不要只处理其中一条",
        "修改完成后重新启动游戏，Fabric 会重新解析依赖",
      ]),
    };
  }

  if (e.type === "dep_version_mismatch" && (e.dependencyIssues || []).length > 20) {
    const issues = unresolvedDeps(e.dependencyIssues);
    const loaderRows = issues.filter((x) => /^(?:fabricloader|fabric_loader)$/i.test(x.target));
    const pseudoRows = issues.filter((x) => /^(?:fabric|forge|neoforge)$/i.test(x.target));
    const missingRows = issues.filter((x) => x.relation === "requires" && x.actual === "[MISSING]" && !/^(?:fabricloader|fabric_loader|fabric|forge|neoforge)$/i.test(x.target));
    const installedRows = issues.filter((x) => x.relation === "requires" && x.actual !== "[MISSING]" && !/^(?:fabricloader|fabric_loader|fabric|forge|neoforge|minecraft|java)$/i.test(x.target));
    const minecraftRows = issues.filter((x) => x.relation === "requires" && /^minecraft$/i.test(x.target));
    const javaRows = issues.filter((x) => x.relation === "requires" && /^java$/i.test(x.target));
    const routeGroups = Array.from(minecraftRows.reduce((groups, x) => {
      const key = `${x.requester}|${x.range}`;
      const list = groups.get(key) || [];
      if (!list.some((r) => r.requester === x.requester && r.range === x.range)) list.push(x);
      groups.set(key, list); return groups;
    }, new Map()).values());
    const missingGroups = mergeMissingDependencies(missingRows.map((x) => ({ dep: x.target, mod: x.requester, range: x.range })));
    const loaderReplacement = loaderRows.map((x) => x.replacementVersion).filter(Boolean)
      .sort((a, b) => cmpVersion(versionNums(a) || [], versionNums(b) || [])).pop();
    const loaderRequirement = loaderReplacement ? `>=${loaderReplacement}` : summarizeConstraints(loaderRows.map((x) => x.range));
    const describeGroup = (g) => `${g.id}：${g.range ? visibleRequirement(g.range) : "按发布页选当前 Minecraft 的配套构建"}`;
    const apiGroups = missingGroups.filter((g) => g.id === "fabric-api");
    const otherGroups = missingGroups.filter((g) => g.id !== "fabric-api");
    return {
      fault: `多套 Minecraft 构建与加载器/依赖约束冲突（日志共 ${issues.length} 条直接约束）`,
      evidence: A([
        loaderRows.length ? `Fabric Loader 当前 ${visibleVersion(loaderRows[0].actual)}，模组要求合并为 ${visibleRequirement(loaderRequirement)}` : "",
        pseudoRows.length ? `另有 ${pseudoRows.length} 条把 fabric 当作包名的记录；日志没有给出名为 fabric 的真实模组，不据此安装或编造版本` : "",
        ...missingGroups.map(describeGroup),
        ...installedRows.map((x) => `${x.requesterName || x.requester} 需要 ${x.targetName || x.target} ${visibleRequirement(x.range)}，当前识别为 ${visibleVersion(x.actual)}，需按实际构建核对`),
        ...minecraftRows.map((x) => `${x.requesterName || x.requester} 的 Minecraft 构建要求 ${visibleRequirement(x.range)}`),
      ]).join("；"),
      steps: A([
        loaderRows.length ? `先选定一套 Minecraft 构建，再把 Fabric Loader 调整为满足 ${visibleRequirement(loaderRequirement)} 的版本；不要把它当普通模组放进 mods` : "先选定一套 Minecraft 构建",
        routeGroups.length ? `从下列互斥路线中任选一条：${routeGroups.map((rows) => `${rows[0].requesterName || rows[0].requester} → Minecraft ${visibleRequirement(rows[0].range)}`).join("；")}。只保留所选路线对应的模组构建，移出其它版本专用 jar；不要连续更换 Minecraft 版本` : "",
        javaRows.length ? `所选路线需要 Java 满足 ${visibleRequirement(summarizeConstraints(javaRows.map((x) => x.range)))}；以所选构建支持的最高要求为准，不能把互斥下限当连续升级步骤` : "",
        pseudoRows.length ? "核对实例由 Fabric Loader 启动，并按真实模组清单检查依赖；不要为这些包名记录创建或安装同名文件" : "",
        ...apiGroups.map((g) => `安装完整 Fabric API，同时满足 ${visibleRequirement(g.range)}，选择支持当前 Minecraft 与 Fabric Loader 的构建；不要再分别安装 fabric-api 子模块`),
        ...installedRows.map((x) => `处理 ${x.targetName || x.target}：当前识别为 ${visibleVersion(x.actual)}，日志要求 ${visibleRequirement(x.range)}；换成满足要求的构建，要求被遮挡时按该模组发布页核对`),
        otherGroups.length ? `其余缺失项按发布页一次配套安装（同一前置只留一个 jar）：${otherGroups.map(describeGroup).join("；")}` : "",
        "全部依赖与加载器调整到所选的那一套 Minecraft 构建后重新启动；被脱敏的版本号只能回发布页核对，不能猜数字",
      ]),
      notes: ["这里按环境、Fabric API、其它真实依赖归并请求；包名记录和被遮挡的版本不能作为安装目标，合并要求保留每个真实前置的可证明下限或区间"],
    };
  }

  if (e.type === "dep_version_mismatch" && (e.dependencyIssues || []).length > 0) {
    const issues = unresolvedDeps(e.dependencyIssues);
    const replacements = Array.isArray(e.fixReplace) ? e.fixReplace : e.fixReplace ? [e.fixReplace] : [];
    const sameVersionReplacement = replacements.find((x) => x.from && x.want && cleanVersion(x.from) === cleanVersion(x.want));
    if (sameVersionReplacement) {
      const replacement = sameVersionReplacement;
      return {
        fault: `${replacement.name || replacement.id} 的版本约束冲突，日志 Fix 却给出同版本替换`,
        evidence: A([
          ...issues.map((x) => `${x.requesterName || x.requester} 与 ${x.targetName || x.target} 的约束为 ${visibleRequirement(x.range)}，当前安装 ${visibleVersion(x.actual)}`),
          `Fix 把 ${replacement.name || replacement.id} 从 ${cleanVersion(replacement.from)} 原样替换为 ${cleanVersion(replacement.want)}，版本没有变化`,
        ]).join("；"),
        steps: [
          `放弃同版本重装 ${replacement.name || replacement.id} ${cleanVersion(replacement.want)}；保留这项 Fix 作为日志证据，不把它当有效修复`,
          ...issues.filter((x) => x.relation === "breaks" && x.targetName && x.actual && x.actual !== "[MISSING]")
            .map((x) => `在发布页为 ${x.requester}${x.requesterName && x.requesterName !== x.requester ? `（${x.requesterName}）` : ""}选择不再声明排除 ${x.targetName} ${visibleVersion(x.actual)}、且与当前 Minecraft 和加载器配套的整套构建`),
          "在发布页选择不再声明这项互斥、且与当前 Minecraft 和加载器配套的整套构建，或临时移除冲突组件中的一方做对照",
          ...issues.filter((x) => x.actual === "[MISSING]").map((x) => `另行补齐并安装 ${x.targetName || x.target}，满足 ${visibleRequirement(x.range)}`),
          "调整后重新启动，让加载器重新解析完整依赖树；不要修改 jar 内的版本声明",
        ],
        notes: ["日志 Fix 的同版本替换不是有效修复；不能把它写成升级或安装指令", `不要按原样重装 ${replacement.name || replacement.id} ${cleanVersion(replacement.want)}；同版本替换不会改变冲突声明`],
      };
    }
    if (issues.length === 1 && issues[0].relation === "requires") {
      const x = issues[0];
      return {
        fault: `${x.targetName || x.target} 版本不满足 ${x.requesterName || x.requester} 的要求`,
        evidence: `${x.requesterName || x.requester}${x.requesterVersion ? ` ${visibleVersion(x.requesterVersion)}` : ""} 需要 ${x.targetName || x.target} 的 ${visibleRequirement(x.range)}，当前安装 ${visibleVersion(x.actual)}`,
        steps: [
          `把 ${x.targetName || x.target} 从 ${visibleVersion(x.actual)} 调整为满足 ${visibleRequirement(x.range)} 且支持当前 Minecraft、加载器的构建`,
          `若不想调整 ${x.targetName || x.target}，改用仍支持当前版本的 ${x.requesterName || x.requester} 构建`,
          "修改后重新启动验证依赖检查；不要只编辑 jar 内的版本声明",
        ],
        notes: ["日志只证明这一条前置版本约束，不能据此虚构多个模组互斥"],
      };
    }
    const exactFix = replacements.find((x) => /^[\w.+-]+$/.test(String(x.want || "").trim())
      && issues.some((issue) => issue.target === x.id && rangePosition(issue.range, x.want) === "in"));
    // 多组件 Fix 与跨版本模组必须整套处理；无界“任意版本”只能结合本日志的实际环境生成建议。
    if (replacements.length && issues.some((x) => /^(?:minecraft|java|fabricloader|fabric-api)$/i.test(x.target))) {
      const envTargets = /^(?:minecraft|java|fabricloader|fabric-api)$/i;
      const runtimeTargets = envTargets;
      const actualEnv = new Map(issues.filter((x) => envTargets.test(x.target)).map((x) => [x.target, x.actual]));
      const compat = (x) => {
        const parts = [...(x.peers || []).map((p) => `${p.id}${p.version && /\d/.test(p.version) ? ` ${p.version}` : ""}`), ...(x.envs || [])];
        for (const issue of issues.filter((i) => i.requester === x.id && envTargets.test(i.target))) {
          const text = `${issue.targetName || issue.target} ${actualEnv.get(issue.target) || issue.actual}`;
          if (!parts.some((p) => p.toLowerCase() === text.toLowerCase())) parts.push(text);
        }
        return Array.from(new Set(parts.filter(Boolean)));
      };
      const fixContradictions = (x) => [
        ...(x.peers || []),
        ...(x.envs || []).map((env) => { const m = env.match(/^([\w.-]+)\s+([\w.+/-]+)$/); return m ? { id: m[1], version: m[2] } : null; }).filter(Boolean),
      ].flatMap((p) => {
        if (/^(?:minecraft|java|fabricloader|fabric_loader)$/i.test(p.id) || !p.version || !/\d/.test(p.version)) return [];
        return issues.filter((issue) => {
          if (issue.requester !== x.id || issue.target !== p.id || issue.relation !== "requires") return false;
          const raw = String(issue.range || "").trim();
          const lower = raw.match(/^([\w.+/-]+)\s*(?:及以上版本|及以上)$/);
          return rangePosition(lower ? `>=${lower[1]}` : raw, p.version) !== "in";
        }).map((issue) => `${x.name || x.id} 的 Fix 目标要求 ${p.id} ${p.version}，但原约束是 ${visibleRequirement(issue.range)}`);
      });
      const targetText = (x) => {
        if (exactFix === x) return `${cleanVersion(x.want)}（日志指定的精确版本，同时满足全部请求约束）`;
        const excludedPeer = issues.find((issue) => issue.relation === "breaks" && issue.requester === x.id && rangePosition(issue.range, issue.actual) === "in");
        if (excludedPeer) return `不再声明排除 ${excludedPeer.targetName || excludedPeer.target} ${cleanVersion(excludedPeer.actual)} 的构建`;
        if (x.fixRange && !/^\d+$/.test(x.fixRange)) return `满足 ${x.fixRange} 的构建`;
        if (fixContradictions(x).length) return `不再依赖上述矛盾目标版本的构建；需重新核对全部 requires/breaks`;
        const want = String(x.want || x.newRange || "").replace(/^换成\s*/, "").replace(/^与这一模组兼容的\s*/, "").trim();
        if (want && !/^任意(?:版本)?$|^\d+$|^any version that is compatible with|undefined/i.test(want)) return want;
        const peers = compat(x);
        if (peers.length) return `同时兼容 ${peers.join(" / ")} 的构建`;
        return "与日志实际 Minecraft、Loader 及 Java 环境兼容的构建";
      };
      const sameVersion = (x) => x.from && x.want && String(x.from).split(/[、,]/).map(cleanVersion).includes(cleanVersion(x.want));
      const replacedRequesters = new Set(replacements.map((x) => x.id));
      const remaining = issues.filter((x) => !replacements.some((r) => r.id === x.target));
      const mcGroups = Array.from(remaining.filter((x) => x.target === "minecraft" && !replacedRequesters.has(x.requester)).reduce((groups, x) => {
        const key = `${x.requester}|${x.range}`;
        groups.set(key, [...(groups.get(key) || []), x.requester]);
        return groups;
      }, new Map()).entries());
      const dependencyActions = Array.from(remaining.filter((x) => !envTargets.test(x.target) && x.relation === "requires" && (x.actual === "[MISSING]" || !replacedRequesters.has(x.requester)))
        .reduce((groups, x) => {
          const key = `${x.target}|${x.actual}`;
          const row = groups.get(key) || { target: x.target, targetName: x.targetName, actual: x.actual, ranges: [], requesters: [] };
          if (!row.ranges.includes(x.range)) row.ranges.push(x.range);
          if (!row.requesters.includes(x.requesterName || x.requester)) row.requesters.push(x.requesterName || x.requester);
          groups.set(key, row);
          return groups;
        }, new Map()).values()).map((row) => {
          const target = row.targetName || row.target;
          const requirement = summarizeConstraints(row.ranges);
          const fixes = (Array.isArray(e.fixAdd) ? e.fixAdd : []).flatMap((entry) => {
            const match = String(entry).match(/^([\w.+-]+)\s+([\w.+/-]+)$/);
            return match && match[1] === row.target ? [{ id: match[1], version: match[2] }] : [];
          });
          const satisfyingFix = fixes.find((fix) => row.ranges.every((range) => rangePosition(range, fix.version) === "in"));
          if (satisfyingFix) return `按日志 Fix 安装 ${target} ${satisfyingFix.version}，同时满足 ${row.requesters.join("、")} 的全部约束；同一前置只保留一个 jar`;
          if (fixes.length) return `日志 Fix 为 ${target} 给出的 ${fixes.map((fix) => fix.version).join("、")} 不满足合并约束 ${requirement}，不能照抄安装；请核对请求方构建或选择同时满足全部约束的版本`;
          return maskedVersion(requirement)
            ? `安装 ${target}（与 ${row.requesters.join("、")} 当前构建兼容；日志中的版本号已脱敏，按该发布页要求选择）`
            : row.actual === "[MISSING]" ? `安装 ${target} 的 ${requirement} 构建，同时满足 ${row.requesters.join("、")} 的要求` : `把 ${target} 从 ${visibleVersion(row.actual)} 调整为满足合并约束 ${requirement} 的版本`;
        });
      const hasContradiction = replacements.some((x) => fixContradictions(x).length)
        || dependencyActions.some((action) => action.includes("不满足合并约束"));
      return {
        fault: hasContradiction
          ? `实例存在多组件版本约束冲突（${Array.from(new Set(issues.flatMap((x) => [x.requester, x.target]))).join("、")}），Fix 不能只执行其中一项`
          : `实例存在多项依赖版本未满足（${Array.from(new Set(issues.flatMap((x) => [x.requester, x.target]))).join("、")}），需要按合并约束一起修复`,
        evidence: A([
          ...issues.map((x) => x.relation === "breaks"
            ? `${x.requesterName || x.requester} 声明排除 ${x.targetName || x.target} 的 ${visibleRequirement(x.range)}，当前安装 ${visibleVersion(x.actual)}`
            : `${x.requesterName || x.requester}${x.requesterVersion ? ` ${visibleVersion(x.requesterVersion)}` : ""} 需要 ${x.targetName || x.target} 的 ${visibleRequirement(x.range)}，当前是 ${x.actual === "[MISSING]" ? "缺失" : visibleVersion(x.actual)}`),
          ...replacements.map((x) => sameVersion(x)
            ? `Fix 条目把 ${x.name || x.id} 从 ${cleanVersion(x.from || x.version)} 原样替换为 ${cleanVersion(x.want)}，没有改变版本，不能据此解决互斥`
            : `Fix：把 ${x.name || x.id} 从 ${cleanVersion(x.from || x.version)} 替换为 ${targetText(x)}`),
          ...replacements.flatMap(fixContradictions).map((x) => `Fix 矛盾：${x}`),
        ]).join("；"),
        steps: A([
          ...[...replacements].sort((a, b) => Number(b === exactFix) - Number(a === exactFix)).map((x) => sameVersion(x)
            ? `放弃同版本重装 ${x.name || x.id} ${cleanVersion(x.want)}：选择真正兼容的其它构建，或调整冲突另一方；同版本不会改变冲突声明`
            : `按日志 Fix：把 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from || x.version)} 替换为 ${targetText(x)}；这只解决该项约束`),
          ...(() => {
            const keepRows = Array.from(issues.filter((x) => !replacements.some((r) => envTargets.test(r.id)) && replacements.some((r) => r.id === x.requester) && runtimeTargets.test(x.target) && (!replacements.some((r) => r.id === x.target) || /^fabricloader$/i.test(x.target))).reduce((groups, x) => {
              const key = `${x.target}|${x.actual}`;
              const row = groups.get(key) || { target: x.target, targetName: x.targetName, actual: x.actual, ranges: [] };
              if (!row.ranges.includes(x.range)) row.ranges.push(x.range);
              groups.set(key, row);
              return groups;
            }, new Map()).values());
            if (!keepRows.length) return [];
            const actions = keepRows.map((x) => {
              const target = x.targetName || x.target;
              const requirement = summarizeConstraints(x.ranges);
              return /^java$/i.test(x.target)
                ? `Java 从 ${visibleVersion(x.actual)} 调整为满足 ${requirement} 的运行时`
                : `${target} 从 ${visibleVersion(x.actual)} 调整为满足 ${requirement} 的版本`;
            });
            return [`若保留当前模组构建，则 ${actions.join("；")}，并清理下面列出的跨 Minecraft 版本 jar；这与替换路线二选一，只能选择一条`];
          })(),
          ...Array.from(new Map(remaining.filter((x) => /^(?:java|fabricloader|fabric-api)$/i.test(x.target) && !replacedRequesters.has(x.requester)).map((x) => [`${x.target}|${x.range}|${x.actual}`, x])).values())
            .map((x) => /^java$/i.test(x.target)
              ? `把 Java 从 ${visibleVersion(x.actual)} 调整为满足 ${visibleRequirement(x.range)} 的运行时`
              : `把 ${x.targetName || x.target} 从 ${visibleVersion(x.actual)} 调整为满足 ${visibleRequirement(x.range)} 的版本，或更换不再要求低版本 ${x.targetName || x.target} 的请求方构建；两条路线二选一`),
          ...dependencyActions,
          ...Array.from(new Map(remaining.filter((x) => x.relation === "breaks" && !replacements.some((r) => r.id === x.requester)).map((x) => [`${x.requester}:${x.target}`, x])).values())
            .map((x) => `解除 ${x.requesterName || x.requester} 与 ${x.targetName || x.target} 的已声明互斥：优先更换不再排除当前 ${visibleVersion(x.actual)} 的构建，找不到时再临时移出一方`),
          ...mcGroups.map(([key, ids]) => {
            const [id, range] = key.split("|");
            const issue = remaining.find((x) => x.requester === id && x.range === range);
            return /1\.1[45]/.test(range) && issue && cmpVersion(versionNums(issue.actual), versionNums("1.16")) >= 0
              ? `${Array.from(new Set(ids)).join("、")} 仅支持 Minecraft ${range}，不能用于当前 ${issue.actual}；移出这些版本专用 jar，或另建对应旧版本实例`
              : `把 ${Array.from(new Set(ids)).join("、")} 统一换成支持 Minecraft ${issue?.actual || "当前版本"} 的构建，不能只调整 Loader`;
          }),
          ...(mcGroups.length ? ["无论采用替换还是保留路线，都必须处理上述已列出的 Minecraft 版本不匹配构建；不能只升级 Loader 或 Fabric API"] : []),
          "以上约束必须一起满足；备份后移出旧 jar，避免新旧构建并存，再启动让加载器完整解析依赖",
        ]),
        notes: ["日志的“任意版本”和同版本替换不是可直接安装的修复；必须以实际环境、全部 requires/breaks 和未列入 Fix 的模组约束为准",
          ...(replacements.some((x) => fixContradictions(x).length) ? ["Fix 的兼容目标与原始依赖下限矛盾，不能直接照抄为安装版本；需更换请求方构建或调整依赖，并重新验证全部约束"] : [])],
      };
    }
    const mcFix = replacements.find((x) => /^minecraft$/i.test(x.id));
    if (mcFix) {
      const envIssues = issues.filter((x) => /^(?:minecraft|java|fabric-api|fabricloader)$/i.test(x.target));
      const replacedIds = new Set(replacements.map((x) => x.id));
      const fixedRequesterIds = new Set(replacements.flatMap((x) => issues.filter((i) => i.requester === x.id).map((i) => i.requester)));
      const remaining = issues.filter((x) => !fixedRequesterIds.has(x.requester) && !replacedIds.has(x.target));
      const mcFixWant = (mcFix.want || "").replace(/^换成\s*/, "");
      const fixTarget = (x) => x.fixRange
        ? `满足 ${x.fixRange} 的构建`
        : x.peers?.length
          ? `同时兼容 ${[mcFix.fixRange ? `Minecraft ${mcFix.fixRange}` : `Minecraft ${mcFixWant || mcFix.version || ""}`, ...x.peers.map((p) => `${p.id}${p.version ? ` ${p.version}` : ""}`)].join(" / ")} 的构建`
          : x.envs?.length
          ? `同时兼容 ${[mcFix.fixRange ? `Minecraft ${mcFix.fixRange}` : `Minecraft ${mcFixWant || mcFix.version || ""}`, ...x.envs].join(" / ")} 的构建`
          : x.want || "满足日志全部约束的构建";
      const fixFrom = (x) => cleanVersion(x.from || x.version);
      return {
        fault: "Minecraft、Java 与模组构建的版本约束冲突，加载器给出了一组替代版本",
        evidence: A([
          ...issues.map((x) => `${x.requesterName || x.requester}${x.requesterVersion ? ` ${x.requesterVersion}` : ""} 需要 ${x.targetName || x.target} 的 ${x.range}，当前是 ${x.actual}`),
          ...replacements.map((x) => `Fix：把 ${x.name || x.id} 从 ${fixFrom(x)} 替换为 ${(x.fixRange || x.want || "兼容构建").replace(/^换成\s*/, "")}`),
        ]).join("；"),
        steps: A([
          ...replacements.map((x) => `按日志 Fix：把 ${x.name || x.id}（${x.id}）从 ${fixFrom(x)} 替换为 ${fixTarget(x).replace(/^换成\s*/, "")}；不要只改版本号或文件名`),
          ...remaining.filter((x) => !envIssues.includes(x)).map((x) => `另行处理 ${x.requesterName || x.requester} 对 ${x.targetName || x.target} 的 ${x.range} 要求（当前 ${x.actual}），换成与上述整套环境兼容的构建`),
          "上述 Minecraft、Java 与模组替换必须作为同一套兼容路线执行；不要保留旧冲突构建后又把它加回来",
          "全部调整后重新启动，让加载器完整解析依赖；若仍失败，保留完整依赖树核对",
        ]),
        notes: ["日志的“任意版本”不是可执行版本号；替换构建必须同时满足同段日志中的 Minecraft、Java 和其它模组约束"],
      };
    }
    // Fix 已给出保留当前 Minecraft 的替代构建时，不能又把同一请求方要求升级游戏当作必做步骤。
    if (replacements.length && issues.some((x) => /^minecraft$/i.test(x.target))
        && replacements.some((r) => issues.some((x) => x.requester === r.id))) {
      const env = issues.filter((x) => /^(?:minecraft|java|fabric-api|fabricloader)$/i.test(x.target));
      const replacedRequesters = new Set(replacements.map((x) => x.id));
      const remaining = issues.filter((x) => !replacedRequesters.has(x.requester) && !replacements.some((r) => r.id === x.target));
      const replacementTarget = (x) => {
        if (x.fixRange) return `满足 ${x.fixRange} 的构建`;
        const want = String(x.want || "").replace(/^换成\s*/, "").replace(/^与这一模组兼容的\s*/, "").trim();
        if (want && !/任意|^undefined$/i.test(want)) return want;
        const compat = [...(x.peers || []).filter((p) => /^(?:minecraft|java|fabric-api|fabricloader|forgeconfigapiport)$/i.test(p.id)).map((p) => `${p.id}${p.version ? ` ${p.version}` : ""}`), ...issues.filter((i) => i.requester === x.id && /^(?:minecraft|java|fabric-api|fabricloader|forgeconfigapiport)$/i.test(i.target)).map((i) => `${i.targetName || i.target} ${i.actual}`)];
        return compat.length ? `同时兼容 ${Array.from(new Set(compat)).join(" / ")} 的构建` : "与当前实例及日志全部约束兼容的构建";
      };
      const remainingTargets = Array.from(new Set(remaining.map((x) => x.targetName || x.target))).join("、");
      return {
        fault: remainingTargets
          ? `加载器给出一组替代版本，但当前实例还有 ${remainingTargets} 不满足要求`
          : "加载器给出一组替代版本，当前模组构建与实例环境不兼容",
        evidence: A([
          ...issues.map((x) => `${x.requesterName || x.requester}${x.requesterVersion ? ` ${x.requesterVersion}` : ""} 需要 ${x.targetName || x.target} 的 ${x.range}，当前是 ${x.actual}`),
          ...replacements.map((x) => `Fix：把 ${x.name || x.id} 从 ${cleanVersion(x.from || x.version)} 替换为 ${replacementTarget(x)}`),
        ]).join("；"),
        steps: A([
          ...replacements.map((x) => `按日志 Fix：把 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from || x.version)} 替换为 ${replacementTarget(x)}；这只解决该模组的约束，不代表整套实例已兼容`),
          ...Array.from(new Map(remaining.map((x) => [`${x.target}|${x.range}`, x])).values()).map((x) => /^java$/i.test(x.target)
            ? `把 Java 从 ${cleanVersion(x.actual)} 调整为满足 ${x.range} 的运行时`
            : `把 ${x.targetName || x.target} 从 ${cleanVersion(x.actual)} 调整为满足 ${x.range} 的版本`),
          ...(env.some((x) => replacements.some((r) => r.id === x.requester))
            ? [`若选择保留 ${replacements.map((x) => x.name || x.id).join("、")} 当前版本，则需同时调整它要求的 ${Array.from(new Set(env.filter((x) => replacements.some((r) => r.id === x.requester)).map((x) => `${x.targetName || x.target} ${x.range}`))).join("、")}；这与上面的替代版本路线二选一，不要依次执行`]
            : []),
          "全部要求一起满足后再启动，让加载器重新解析依赖",
        ]),
        notes: ["Fix 替换解决的是其点名模组的约束，不会自动修复同一份日志里的 Java 或其它前置要求"],
      };
    }
    const versionAction = (x) => {
      const actual = versionNums(x.actual);
      const numbers = String(x.range).match(/\d+(?:\.\d+)*/g) || [];
      const low = versionNums(numbers[0]);
      const high = versionNums(numbers[1]);
      if (!actual || !low) return "调整";
      if (/及以上/.test(x.range) && cmpVersion(actual, low) < 0) return "升级";
      if (/^[\d.+-]+\s*版本$/.test(x.range) || numbers.length === 1) return "换到指定版本";
      if (high && cmpVersion(actual, high) >= 0) return "降级";
      if (cmpVersion(actual, low) < 0) return "升级";
      return "调整";
    };
    const fixedTargets = new Set([...(e.fixAdd || []).map((x) => String(x).split(/\s+/)[0]), ...replacements.map((x) => x.id)]);
    const minecraftIssues = issues.filter((x) => x.target === "minecraft");
    const exactMc = minecraftIssues.find((x) => /^[\d.+-]+\s*版本$/.test(x.range));
    const incompatibleRoutes = exactMc && minecraftIssues.some((x) => x !== exactMc && !new RegExp(`(?:^|[^\\d.])${exactMc.range.match(/[\d.+-]+/)[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^\\d.])`).test(x.range));
    const routeGroups = Array.from(minecraftIssues.reduce((groups, x) => {
      const key = x.range.replace(/\s+/g, " ");
      groups.set(key, [...(groups.get(key) || []), x.requester]);
      return groups;
    }, new Map()).entries());
    const javaIssues = Array.from((e.javaReqs || []).reduce((groups, r) => {
      const key = `${r.range}|${r.actual || ""}`;
      groups.set(key, [...(groups.get(key) || []), r.id]);
      return groups;
    }, new Map()).entries());
    const evidence = issues.map((x) => x.relation === "breaks"
      ? `${x.requester} 声明与 ${x.target} 的 ${x.range}不兼容，当前安装 ${x.target} ${x.actual}`
      : `${x.requester}${x.requesterVersion ? ` ${cleanVersion(x.requesterVersion)}` : ""} 需要 ${x.target} ${x.range}，当前安装 ${x.actual}`);
    evidence.push(...javaIssues.map(([key, ids]) => {
      const [range, actual] = key.split("|");
      return `${ids.join("、")} 需要 Java ${range.replace(/^\[|\]$/g, "").split(",")[0]}，当前是 ${actual || "未知"}`;
    }));
    return {
      fault: "多个模组的 Minecraft / 前置版本要求互相冲突",
      evidence: evidence.join("；"),
      steps: A([
        ...(e.fixAdd || []).map((x) => `按日志 Fix 安装 ${x}`),
        ...replacements.map((x) => {
          const current = x.from || issues.find((i) => i.target === x.id)?.actual || "当前版本";
          const want = x.want || (x.newRange ? `换成满足 ${x.newRange} 且支持当前实例的版本` : "");
          return /任意/.test(want)
            ? `按日志 Fix 将 ${x.name || x.id} 从 ${current} 换成与整套约束兼容的构建`
            : want
              ? `按日志 Fix 将 ${x.name || x.id} 从 ${current} 替换为 ${want}`
              : `按日志 Fix 将 ${x.name || x.id} 换成满足日志要求且支持当前实例的版本`;
        }),
        ...javaIssues.map(([key, ids]) => {
          const [range, actual] = key.split("|");
          return `把 Java 从 ${actual || "当前版本"} 调整到满足 ${range.replace(/^\[|\]$/g, "").split(",")[0]} 的运行时；${ids.join("、")} 都必须能在这套环境中运行`;
        }),
        incompatibleRoutes ? "以下 Minecraft 路线互斥，只能选择一条，不要依次执行：" : "",
        ...(incompatibleRoutes ? routeGroups.map(([range, ids]) => `路线：Minecraft 满足 ${range}，只保留 ${ids.join("、")} 中支持该版本的构建`) : []),
        ...(incompatibleRoutes ? ["所选路线之外的其他版本专用 jar 必须移除或换成支持该 Minecraft 的构建；不能只升级一个模组后同时保留全部冲突版本"] : []),
        ...(incompatibleRoutes ? [] : minecraftIssues.filter((x) => !fixedTargets.has(x.target)).map((x) => `${versionAction(x)} ${x.requester} 与 Minecraft：选择满足 ${x.range} 的整套模组与游戏版本`)),
        ...issues.filter((x) => x.target !== "minecraft" && !fixedTargets.has(x.target)).map((x) => x.relation === "breaks"
          ? `处理互斥组合 ${x.requester} ↔ ${x.target}：更新到不再声明此冲突的配套构建，或临时移除其中一个`
          : x.actual === "[MISSING]"
            ? `安装 ${x.target}${/^(?:\*|任意(?:版本)?|any(?: version)?)$/i.test(x.range.trim()) ? "" : `，满足 ${x.range.replace(/\s*的任意$/, "")}`}；${x.requester} 需要它，当前尚未安装`
            : /^>=/.test(x.range.trim())
              ? `升级 ${x.requester} 与 ${x.target}：将 ${x.target} 提升到满足 ${x.range.replace(/\s*的任意$/, "")} 的版本（当前 ${x.actual}）`
              : `${versionAction(x)} ${x.requester} 与 ${x.target}：满足 ${x.range.replace(/\s*的任意$/, "")}（当前 ${x.actual}）`),
        "日志的 Fix replace 是一组替代方案，按求解器给出的整套替换执行；其中“任意版本”或版本 1 不是已确认的具体版本，需在发布页选择仍满足全部约束的构建",
        "修正后重新启动，让加载器重新解析全部依赖；不要只调整其中一条前置，也不要修改 jar 内版本声明",
      ]),
      notes: ["这里列出日志解析出的全部直接冲突；多个模组对 Minecraft 的要求可能本身互斥，不能只升级其中一个前置后期待全部通过"],
    };
  }

  if (e.type === "dep_version_mismatch") {
    const range = formatRange(e.depRange);
    // 被要求的前置版本在日志里被遮挡（**.**.**.**）时，“大于等于 日志里被遮挡的版本”读不通，改成“更新版本”
    const depMasked = /日志里被遮挡的版本/.test(range);
    const modMasked = /日志里被遮挡的版本/.test(cleanVersion(e.modVersion));
    const reqText = depMasked
      ? `比现在新的 ${e.depId}（日志里要求的版本号已被遮挡，无法还原具体数字）`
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
          ? `把 ${e.depId} 从 ${cleanVersion(e.current)} 换成比现在更新的版本（日志里要求的版本号被遮挡，装最新版即可），要支持当前 Minecraft 和模组加载器`
          : `把 ${e.depId} 从 ${cleanVersion(e.current)} 换成满足 ${range} 的版本，要支持当前 Minecraft 和模组加载器`,
        `也可以反过来，把 ${modMasked ? (e.modName || e.modId) : e.modId} 换成还支持 ${e.depId} ${cleanVersion(e.current)} 的旧版本`,
        `换完启动一次；如果 ${e.depId} 的更新版又要求更高版本的其它模组，按日志里新的“更多信息”继续调`,
        (e.skippedWrongLoader || e.secondarySkippedJars || []).length ? `另有 ${(e.skippedWrongLoader || e.secondarySkippedJars).length} 个 Fabric jar 被跳过：${(e.skippedWrongLoader || e.secondarySkippedJars).join("、")}。这是独立的加载器混装问题，需移出或换成当前加载器构建` : "",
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

  if (e.type === "version_mismatch" && e.skippedWrongLoader) {
    const jars = e.skippedWrongLoader;
    const loaderName = /neo/i.test(`${e.target || ""} ${e.loaderName || ""}`) ? "NeoForge" : "Forge";
    return {
      fault: `${loaderName} 版本不满足要求，且 ${jars.length} 个 Fabric jar 被跳过`,
      evidence: A([
        `${e.modId || "涉及模组"} 需要 ${loaderName} ${formatRange(e.expected)}，当前是 ${cleanVersion(e.actual)}`,
        `${jars.length} 个 Fabric jar 均被记录为 Skipping jar ... is a Fabric mod and cannot be loaded`,
        e.loaderClassMissing ? `最终异常缺少 ${loaderName} 客户端类 ${e.loaderClassMissing}` : "",
        `被跳过的文件包括 ${jars.slice(0, 6).join("、")}${jars.length > 6 ? ` 等 ${jars.length} 个` : ""}`,
      ]).join("；"),
      steps: A([
        `先把 ${loaderName} 升级到满足 ${formatRange(e.expected)} 的版本，并确认 Minecraft 客户端文件完整`,
        `把 mods 里这 ${jars.length} 个 Fabric 专用 jar 移出该 ${loaderName} 实例；需要它们时另建对应版本的 Fabric 实例，不要混装`,
        e.loaderClassMissing ? `重新启动后若仍缺 ${e.loaderClassMissing}，在启动器里重新下载或校验游戏本体` : "升级加载器后重新启动，让全部模组重新解析依赖",
        "不要只改模组声明文件里的版本，也不要把依赖检查中的 Minecraft 缺失提示当成需要重复安装 Minecraft 模组",
      ]),
      notes: [e.loaderClassMissing ? "跳过 Fabric jar 是警告，真正阻止启动的是加载器版本不满足要求和客户端类缺失" : "跳过 Fabric jar 是次要警告，真正阻止启动的是加载器版本不满足模组依赖"],
    };
  }

  if (e.type === "version_mismatch" && (e.depIssues || []).length > 1
      && !getFact(e, "logHasFabricLoader", false) && !e.dependencyIssues?.length && !e.fixReplace && !e.secondaryModIncompatibilities?.length) {
    const rows = e.depIssues;
    const wrong = rows.filter((d) => !d.missing);
    const missing = rows.filter((d) => d.missing);
    return {
      fault: `多个模组依赖同时冲突（${wrong.length} 条版本不符、${missing.length} 项缺失；涉及 ${Array.from(new Set(rows.map((d) => ({ neoforge: "NeoForge", forge: "Forge", minecraft: "Minecraft", java: "Java" })[d.id] || d.id))).join("、")}）`,
      evidence: rows.map((d) => `${d.modId || "请求方"} 需要 ${d.id} ${formatRange(d.range)}，当前${d.missing ? "未安装" : `为 ${cleanVersion(d.actual)}`}`).join("；"),
      steps: [
        ...wrong.map((d) => `把 ${d.id} 调整为满足 ${formatRange(d.range)} 的版本，或改用支持当前 ${d.id} 的 ${d.modId} 构建`),
        ...missing.map((d) => `为 ${d.modId} 安装 ${d.id} ${formatRange(d.range)}`),
        `一次处理完整清单：${Array.from(new Set(rows.map((d) => d.id))).join("、")}；不要只改最后一条报错对应的模组`,
        ...(e.languageNeed ? [`同时把语言提供方 ${e.languageNeed.provider} 调整为满足 ${e.languageNeed.minimum} 的版本（当前 ${e.languageNeed.actual || "版本不符"}）；请求方包括 ${e.languageNeed.requester || "日志所列模组"}`] : []),
      ],
      notes: ["这是多请求方、多依赖的混合阻塞；不能把全部责任归给最后一条依赖或单一请求方"],
    };
  }

  if (e.type === "version_mismatch") {
    const range = formatRange(e.expected);
    const conflictRoutes = renderConflictRoutes(e);
    if (conflictRoutes && (e.depIssues || []).length) {
      const keepWithCenter = conflictRoutes.others;
      const depSteps = (e.depIssues || []).map((d) => d.missing
        ? `安装 ${d.id}（${formatRange(d.range)}），供 ${d.modId} 使用`
        : `把 ${d.id} 从 ${cleanVersion(d.actual)} 调整为满足 ${formatRange(d.range)} 的版本，或改用支持当前 ${d.id} 的 ${d.modId} 构建`);
      return {
        fault: `依赖版本不匹配，同时存在以 ${conflictRoutes.center} 为中心的多组件互斥`,
        evidence: A([
          ...(e.depIssues || []).map((d) => `${d.modId} 需要 ${d.id} ${formatRange(d.range)}，当前${d.missing ? "未安装" : `为 ${cleanVersion(d.actual)}`}`),
          ...(e.secondaryModIncompatibilities || []).map((c) => `；${c.a} 与 ${c.b} ${cleanVersion(c.actual)} 不兼容（要求 ${c.range}）`),
        ]).join("；"),
        steps: A([
          ...depSteps,
          `渲染组件二选一，不要依次执行：路线一保留 ${keepWithCenter.join("、")}，移除 ${conflictRoutes.center}；路线二保留 ${conflictRoutes.center}，移除 ${keepWithCenter.join("、")}`,
          "路线确定后，把该路线所需的库和其余模组一次性配套到当前 Minecraft 与加载器，再重新启动",
          "若仍失败，保留完整依赖树和互斥行核对是否还有其它组件冲突",
        ]),
        notes: ["多组件互斥必须整套选择；只处理依赖版本而保留冲突组合仍会停止加载"],
      };
    }
    const loaderName = /neo/i.test(e.target)
      ? "NeoForge"
      : /forge/i.test(e.target)
        ? "Forge"
        : /fabric[ _-]?loader/i.test(e.target)
          ? "Fabric Loader"
          : "";
    if (loaderName) {
      if (e.brokenMod) {
        const bm = e.brokenMod;
        const otherIssues = (e.depIssues || []).filter((d) => d.id !== e.target);
        const extraEvidence = otherIssues.map((d) => `${d.modId} 需要 ${d.id} ${formatRange(d.range)}，当前${d.missing ? "没有安装" : `是 ${cleanVersion(d.actual)}`}`);
        const mcRoutes = e.mcMismatch || [];
        const routeStep = mcRoutes.length
          ? `这里有两条路线，二选一，不要依次执行：保留 Minecraft ${Array.from(new Set(mcRoutes.map((r) => r.actual))).join(" / ")}，把 ${e.modId} 和它要求的前置换成支持当前游戏及 ${loaderName} ${cleanVersion(e.actual)} 的构建；或新建 Minecraft ${mcRoutes[0].range} 的实例，把游戏、${loaderName}、${e.modId} 和前置成套更换。不要尝试给当前 Minecraft 安装只支持另一个 Minecraft 版本的加载器`
          : "";
        return {
          fault: `${loaderName} 版本不符合要求，且 ${bm.modName} 安装不完整`,
          evidence: [`${e.modId} 需要 ${loaderName} ${range}（当前 ${e.actual}）`, `同时 ${bm.modName} 缺少自己的类 ${bm.modClass}`, ...extraEvidence].join("；"),
          steps: A([
            routeStep || `选择支持当前 Minecraft 且满足 ${range} 要求的 ${loaderName} 版本`,
            ...(routeStep ? [] : otherIssues.filter((d) => !d.missing).map((d) => `把 ${d.id} 换成满足 ${formatRange(d.range)} 的版本（当前 ${cleanVersion(d.actual)}）`)),
            ...(routeStep ? [] : otherIssues.filter((d) => d.missing).map((d) => `为 ${d.modId} 安装 ${d.id}（${formatRange(d.range)}）`)),
            `重新下载与当前 Minecraft 对应的 ${bm.modName}，删掉旧版本和重复 jar`,
            "这些加载器、前置和自身类问题都要处理完再重新启动游戏",
            getFact(e, "logHasModsToml", false) ? "不要只改 mods.toml 里的版本号" : "不要只改配置文件里的版本号",
          ]),
        };
      }
      // 同一个模组的要求清单里可能还有没装的前置：一起列出来，否则玩家换完加载器还是进不去
      const others = (e.depIssues || []).filter((d) => d.id !== e.target);
      const missOthers = others.filter((d) => d.missing);
      const badOthers = others.filter((d) => !d.missing);
      const masked = /\*|\{MINECRAFT_(?:USERNAME|UUID)\}/.test(String(e.expected || ""));
      // 日志里加载器版本可能被脱敏，这时说清“要升到更新版本”而不是念遮挡号。
      const loaderLine = masked
        ? `${e.modId} 需要比现在更新的 ${loaderName}（日志里要求的版本号被遮挡）`
        : `${e.modId} 需要 ${loaderName} ${range}`;
      const loaderStep = masked
        ? `把 ${loaderName} 升级到最新版（当前 ${cleanVersion(e.actual)} 太旧了，${e.modId} 要求更高；日志里具体版本号被遮挡）`
        : `选择支持当前 Minecraft 且满足 ${range} 要求的 ${loaderName} 版本，安装后重新启动游戏`;
      const extraEv = [
        ...badOthers.map((d) => `${d.modId} 需要 ${d.id} ${formatRange(d.range)}，当前是 ${cleanVersion(d.actual)}`),
        ...missOthers.map((d) => `${d.modId} 需要 ${d.id} ${formatRange(d.range)}，当前没有安装`),
      ];
      const mcOther = badOthers.find((d) => /^minecraft$/i.test(d.id));
      const mcRoute = mcOther
        ? `这里必须二选一：保留 Minecraft ${cleanVersion(mcOther.actual)}，把 ${mcOther.modId} 换成支持当前游戏的构建；或新建 Minecraft ${formatRange(mcOther.range)} 的实例，并重新选择与该游戏配套的 ${loaderName} 和全部模组。不能只升级加载器后仍保留不支持当前游戏的模组`
        : "";
      return {
        fault: A([
          `${e.modId} 要求不同版本的 ${loaderName}`,
          mcOther ? `，${mcOther.modId} 还要求另一 Minecraft 版本` : "",
          missOthers.length ? `，还缺少 ${Array.from(new Set(missOthers.map((d) => d.id))).join("、")}` : "",
        ]).join(""),
        evidence: [`${loaderLine}，当前实例是 ${cleanVersion(e.actual)}`, ...extraEv].join("；"),
        steps: A([
          mcRoute || loaderStep,
          ...(mcRoute ? [] : badOthers.map((d) => `把 ${d.id} 换成满足 ${formatRange(d.range)} 的版本（当前 ${cleanVersion(d.actual)}）`)),
          ...missOthers.map((d) => `为 ${d.modId} 安装 ${d.id}（${formatRange(d.range)}）`),
          `也可以移除 ${e.modId}，或换成支持 ${loaderName} ${cleanVersion(e.actual)} 的旧版本`,
          missOthers.length || badOthers.length
            ? "按选定路线配套完成后重新启动，确认加载器与全部依赖检查通过"
            : `不要只改 ${metaFilesLabel(e)} 里的版本号，会继续崩`,
        ]),
      };
    }
    if (/^minecraft$/i.test(e.target || "") && Array.isArray(e.fixReplace) && e.fixReplace.some((x) => x.id === "minecraft")) {
      const gameFix = e.fixReplace.find((x) => x.id === "minecraft");
      const modFixes = Array.from(new Map([...[...(e.fixReplaceAny || [])].reverse(), ...(e.fixReplace || [])].filter((x) => x.id !== "minecraft").map((x) => [x.id, x])).values());
      const loaderIssues = (e.dependencyIssues || []).filter((d) => /^(?:fabricloader|fabric_loader)$/i.test(d.target));
      const gameTarget = gameFix.newRange || gameFix.want || gameFix.fixRange || "兼容版本";
      const chestRows = (e.mcMismatch || []).filter((r) => modFixes.some((x) => x.id === r.id));
      const fixTarget = (x) => x.fixRange || (/任意/.test(x.want || "") ? "" : String(x.want || "").replace(/^与这一模组兼容的\s*/, ""));
      const fixFrom = (x) => x.from || x.version || "";
      return {
        fault: "多个模组与当前 Minecraft 不兼容，日志给出了整套替换方案",
        evidence: A([
          `模组 ${e.modId} 要求 Minecraft ${range}，当前实例是 ${e.actual}`,
          `；Fix 要求将 Minecraft ${gameFix.from || gameFix.version || e.actual} 替换为 ${gameTarget}`,
          ...modFixes.map((x) => `；并将 ${x.name || x.id}${fixFrom(x) ? ` ${fixFrom(x)}` : ""} 替换为${fixTarget(x) ? `满足 ${fixTarget(x)} 的构建` : "与目标 Minecraft 兼容的构建"}`),
          ...chestRows.map((r) => `；${r.name || r.id} 当前要求 Minecraft ${r.range}，不能直接沿用`),
          ...loaderIssues.map((d) => `；${d.requesterName || d.requester} 还要求 ${d.targetName || d.target} ${formatRange(d.range)}，当前为 ${cleanVersion(d.actual)}`),
        ]).join(""),
        steps: A([
          `按 Fix 将 Minecraft ${gameFix.from || gameFix.version || e.actual} 替换为 ${gameTarget}，并让游戏、加载器和模组使用同一套目标版本`,
          ...modFixes.map((x) => {
            const lower = fixTarget(x)?.match(/^\[([\w.+/-]+),\s*∞?\)?$/);
            const target = lower ? `${lower[1]} 及以上` : fixTarget(x);
            return `按 Fix 将 ${x.name || x.id}${fixFrom(x) ? ` ${fixFrom(x)}` : ""} 替换为${target ? `满足 ${target}、且支持 Minecraft ${gameTarget} 的构建` : `支持 Minecraft ${gameTarget} 的构建`}；不能只更换 Minecraft 而保留旧构建`;
          }),
          ...loaderIssues.map((d) => `选择支持当前 ${d.targetName || d.target} ${cleanVersion(d.actual)} 的替换构建；若坚持保留原版 ${d.requesterName || d.requester}，则必须把 ${d.targetName || d.target} 升至满足 ${formatRange(d.range)}`),
          "以上替换项属于同一套 Fix，要一起完成后再启动；不要新建实例后混入旧版模组",
          ...(modFixes.length ? [`不要只改 ${metaFilesLabel(e)} 里的版本号，应实际更换游戏与日志点名的模组构建`] : []),
        ]),
        notes: [modFixes.length || loaderIssues.length ? "首条依赖冲突只是整套版本不匹配的入口；完整 Fix 还点名了其它模组或加载器约束" : "首条依赖冲突是整套版本不匹配的入口；这里只按日志实际给出的 Minecraft 替换项处理"],
      };
    }
    if (/^minecraft$/i.test(e.target || "")) {
      return {
        fault: "模组与游戏版本不兼容",
        evidence: `模组 ${e.modId} 要求 Minecraft ${range}，当前实例是 ${e.actual}${e.apiMismatch ? `；随后还出现 NoSuchMethodError: ${e.apiMismatch}` : ""}`,
        steps: A([
          `把 ${e.modId} 换成支持 Minecraft ${e.actual} 的版本`,
          `没有对应版本就移除 ${e.modId}，或另建一个 ${range} 的实例`,
          e.apiMismatch ? "先解决版本约束；若仍出现同一句 NoSuchMethodError，再核对游戏与加载器工件是否成套、完整，不要凭空点名日志未出现的组件" : "",
          `不要只改 ${metaFilesLabel(e)} 里的版本号，会继续崩`,
        ]),
      };
    }
    const depName = e.target || e.depId || "前置模组";
    const pos = rangePosition(e.expected, e.actual);
    const expectedMasked = /\*|\{MINECRAFT_USERNAME\}/.test(String(e.expected || ""));
    const actualMasked = /\*|\{MINECRAFT_USERNAME\}/.test(String(e.actual || ""));
    const masked = expectedMasked || actualMasked;
    const maskedNote = expectedMasked
      ? "日志里要求的上限版本号已被遮挡（已脱敏）"
      : actualMasked ? "日志里当前版本号已被遮挡（已脱敏）" : "";
    const knownLower = (String(e.expected || "").match(/^[[(]\s*([^,*]+)/) || [])[1]?.trim() || "";
    const knownRequirement = masked && knownLower
      ? `不低于 ${cleanVersion(knownLower)}（上限被遮挡，需核对发布页）`
      : range;
    // 同一份依赖清单里还有“没装”或“版本不对”的其他项时，逐条给出，避免只处理第一个
    const issues = (e.depIssues || []).filter((d) => d.id !== depName);
    if (issues.length) {
      const missList = mergeMissingDependencies(issues.filter((d) => d.missing).map((d) => ({ dep: d.id, mod: d.modId, range: d.range })));
      const badList = issues.filter((d) => !d.missing);
      const mcIssues = badList.filter((d) => /^minecraft$/i.test(d.id));
      const otherBad = badList.filter((d) => !/^minecraft$/i.test(d.id));
      const keepCurrentSteps = [
        ...mcIssues.map((d) => `保留当前 Minecraft ${cleanVersion(d.actual)}：移除要求它的 ${d.modId}，或换成支持当前版本的构建`),
        masked
          ? `先处理 ${depName}：${maskedNote}，按当前 Minecraft 和模组加载器到 ${depName} 发布页选对应版本`
          : `选择满足 ${range} 要求、且支持当前 Minecraft 和模组加载器的 ${depName} 版本`,
      ];
      const changeEnvironmentSteps = [
        ...mcIssues.map((d) => {
          const p = rangePosition(d.range, d.actual);
          return `把 Minecraft ${p === "high" ? "降级" : "升级"}到满足 ${formatRange(d.range)} 的版本（当前 ${cleanVersion(d.actual)}）`;
        }),
        `按目标 Minecraft 重新选择 ${depName} 和其余涉及模组的配套构建，不能沿用只支持旧 Minecraft 的版本`,
      ];
      const routeSteps = mcIssues.length
        ? [
            "两条路线二选一，不要依次执行：",
            `路线一（保留当前游戏版本）：${keepCurrentSteps.join("；")}`,
            `路线二（更换 Minecraft）：${changeEnvironmentSteps.join("；")}`,
          ]
        : [
            masked
              ? `先处理 ${depName}：${maskedNote}，按当前 Minecraft 和模组加载器到 ${depName} 发布页选对应版本`
              : `先处理 ${depName}：选择满足 ${range} 要求、且支持当前 Minecraft 和模组加载器的版本`,
          ];
      return {
        fault: A([
          `${depName} 版本不符合要求`,
          missList.length ? `，还缺少 ${missList.map((d) => d.id).join("、")}` : "",
        ]).join(""),
        evidence: A([
          `${e.modId} 要求 ${depName} ${knownRequirement}，当前版本为 ${cleanVersion(e.actual)}`,
          maskedNote ? `（${maskedNote}）` : "",
          ...badList.map((d) => `；${d.modId} 要求 ${d.id} ${formatRange(d.range)}，当前 ${cleanVersion(d.actual)}`),
          ...missList.map((g) => `；${g.reqs.join("、")} 要求 ${g.id} ${g.range || "发布页要求的配套版本"}，但实例里没有安装`),
        ]).join(""),
        steps: A([
          ...routeSteps,
          ...otherBad.map((d) => {
            const p = rangePosition(d.range, d.actual);
            const action = /^(?:java|forge|neoforge|fabricloader|fabric_loader)$/i.test(d.id)
              ? p === "high" ? `降级到满足 ${formatRange(d.range)} 的版本` : p === "low" ? `升级到满足 ${formatRange(d.range)} 的版本` : `换成满足 ${formatRange(d.range)} 的版本`
              : `换成满足 ${formatRange(d.range)} 的版本`;
            return `再处理 ${d.id}：${action}（当前 ${cleanVersion(d.actual)}）；也可以移除要求它的 ${d.modId}，保留当前 ${d.id}`;
          }),
          ...missList.map((g) => `还要安装 ${g.id}${g.range && g.range !== "任意版本" ? `（同时满足 ${g.range}）` : "（选与当前 Minecraft 和加载器匹配的构建）"}，放在 mods 文件夹里；同一前置只保留一个 jar`),
          mcIssues.length ? "按选定路线把该路线的依赖配套处理完，再重新启动游戏" : "这些依赖问题都是启动前被检查出来的，全部处理完才能进游戏",
          `修改 ${metaFilesLabel(e)} 的版本声明无法保证接口兼容`,
        ]),
      };
    }
    return {
      fault: `${depName} 版本不符合要求（${e.modId} 需要 ${knownRequirement}）`,
      evidence: A([
        `${e.modId} 要求 ${depName} ${knownRequirement}，当前版本为 ${cleanVersion(e.actual)}`,
        maskedNote ? `（${maskedNote}）` : "",
        pos === "high" ? `，比要求的上限还新（需要降级而不是升级）` : "",
        pos === "low" ? (/^[\d.+-]+\s*版本$/.test(e.depRange || "") ? `，不是要求的指定版本` : `，低于要求的下限`) : "",
      ]).join(""),
      steps: A([
        masked
          ? `到 ${depName} 发布页选支持当前 Minecraft 和模组加载器的版本（${maskedNote}，以发布页标注为准）`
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
    if (e.invalidMod && e.invalidPath) {
      return {
        fault: `${e.invalidMod} 的资源包含非法字体路径，游戏已忽略该资源`,
        evidence: e.finalEvidence?.raw || `Invalid path in mod resource-pack ${e.invalidMod}: ${e.invalidPath}`,
        steps: [
          `更新或暂时移出 ${e.invalidMod}，核对其字体文件路径是否含控制字符、非法分隔符或损坏字符`,
          "对照该模组发布页提供的资源包构建，不要只重命名 fonts 目录中的单个文件",
          "修复后确认不再出现 Invalid path；早期已回退的 Vulkan 能力警告是独立问题",
        ],
        notes: ["游戏明确忽略了这个非法资源，日志没有证明 Vulkan 能力缺失是最终根因"],
      };
    }
    const mod = e.rlMod || null;
    return {
      fault: `资源标识符含非法字符（${e.rlException || "ResourceLocationException"}）`,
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
    const steps = e.forbric
      ? [
          "日志已确认使用 Forbric 融合加载器：优先换回纯 Fabric / 纯 NeoForge 的对应版本",
          `换回单一加载器后，再按需保留或更新日志点名的发包模组：${list}`,
          "如果必须保留融合环境，先更新加载器和这些模组到互相配套的正式构建，不要继续使用 beta 组合",
        ]
      : [
          `更新日志点名的发包模组到支持当前加载器的版本：${list}`,
          "如果这些问题出现在刚更新某个模组之后，先把该模组回退到上一版，再确认网络包方向是否恢复",
          "同时核对是否使用了 Connector / 融合加载器；如有，换成与该模组原生加载器配套的构建做对照",
        ];
    return {
      fault: e.forbric
        ? "Forbric 融合加载器兼容性崩溃（不建议使用）"
        : "客户端网络包方向错误（Payload 被当成发给服务端）",
      evidence: e.payloads && e.payloads.length
        ? `日志里的 ${e.payloads.slice(0, 4).join("、")} 被按错误方向校验（may not be sent to the client/server）`
        : "日志出现 Payload ... may not be sent to the server",
      steps,
      notes: [
        e.forbric ? "Forbric 融合环境改变了模组网络包的注册与校验方式，日志已确认该环境参与运行" : "这是网络包方向校验失败；仅凭异常类型不能断定某个融合加载器或模组是唯一根因",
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
        : e.finalEvidence?.raw
          ? `${e.finalEvidence.raw}；Forge/NeoForge 在系统模组扫描阶段没有找到 minecraft，游戏 jar 未被加载器识别`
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
        e.x11OuterStackTop ? `外层栈顶为 ${e.x11OuterStackTop}` : e.x11Class ? `最终异常由 ${e.x11Class} 的静态初始化触发` : "最终异常由涉及模组的静态初始化触发",
        e.x11Class ? `；调用链包含 ${e.x11Class}` : "",
        e.x11Jar ? `（${e.x11Jar}）` : "",
        e.x11Call ? `，直接抛出点为 org.lwjgl.glfw.${e.x11Call}，原因为 UnsupportedOperationException: Not implemented` : "，直接抛出点为 GLFW 的 X11 接口，原因为 UnsupportedOperationException: Not implemented",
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

  if (e.type === "native_jna_temp") {
    return {
      fault: "JNA 临时目录缺失，无法释放本地库",
      evidence: e.lib || `UnsatisfiedLinkError: JNA temporary directory '${e.jnaTempDir || ""}' does not exist`,
      steps: [
        `核对启动器实例的 natives 目录是否存在且可写：${e.jnaTempDir || "日志中的 JNA 临时目录"}`,
        "退出游戏后由启动器重新校验并解压 natives；不要只删除 lwjgl.dll，日志中的最终失败是 JNA 临时目录创建失败",
        "检查存储权限、磁盘空间和清理软件是否拦截了目录创建；仍失败时换用启动器推荐的 Java 运行时并保留完整日志",
      ],
      notes: ["早期 lwjgl.dll 加载错误与这次 JNA 临时目录失败是两条独立证据；本方案针对最终 JNA 失败"],
    };
  }

  if (e.type === "custom_mod_guard") {
    return {
      fault: `${e.guardMod || "附属模组"} 的启动保护校验主动拒绝启动`,
      evidence: e.guardDetail || "附属检测在进入世界前停止启动，并要求移除未放行的附属或 API 引用",
      steps: [
        "按日志列出的未放行附属/API 引用逐一核对，移除不需要的附属，或由整合包与附属作者确认放行名单",
        "不要安装日志未要求的依赖，也不要仅靠同 Mod ID 去重解决自定义保护校验",
        "保留保护校验的完整输出向整合包维护者确认授权范围；不要在未确认时绕过保护文件",
      ],
      notes: ["这是模组自定义的授权/附属检测，不是 Fabric 报告的前置缺失或重复 Mod ID"],
    };
  }

  if (e.type === "coremod_redirect") {
    return {
      fault: "CoreMod 字段重定向与当前映射不匹配",
      evidence: `ASMAPI.redirectFieldToMethod：${e.coremodRedirectDetail || "字段或目标方法不符合当前映射"}`,
      steps: [
        "核对实例 Minecraft、Forge 与 coremods 是否来自同一兼容组合，优先更新 Forge 和涉及字段重定向的 coremod",
        "不要直接修改原版类或删除映射文件；先让整合包重新校验 libraries 与 coremods",
        "仍失败时保留重定向字段名、目标签名和完整调用栈反馈 coremod 维护者",
      ],
      notes: ["报错发生在 Forge CoreMod 转换 API，不是普通模组配置错误，也不能据此断言 Java 损坏"],
    };
  }
  if (e.type === "mod_data_mismatch") {
    return {
      fault: "模组数据与实体声明不兼容",
      evidence: e.modDataMismatch || "IllegalStateException: Move is incompatible with attacker",
      steps: [
        `核对 ${e.modId || "日志点名的模组"} 与其动作数据来自同一版本，重新安装完整 jar 和配套数据包`,
        "备份后临时移出最近新增的动作数据包或附属做单项对照，确认是哪一个数据声明不兼容",
        "保留完整资源路径与 attacker ID 反馈整合包维护者，不要直接删除原版实体或映射文件",
      ],
      notes: ["这是模组自定义数据兼容性检查失败，不是 JSON 语法损坏，也不是 Minecraft 版本不满足"],
    };
  }

  if (e.type === "class_circularity") {
    return {
      fault: `类加载循环依赖（${e.classCircularity || "ClassCircularityError"}）`,
      evidence: `Caused by: java.lang.ClassCircularityError: ${e.classCircularity || "日志未给出类名"}`,
      steps: [
        "保留完整异常链，核对日志系统初始化阶段使用的 Log4j、Fabric Loader 与模组是否来自同一次完整安装",
        "在测试副本中暂时移出最近新增或更新的模组做单项对照；未确定具体模组前不要点名业务模组",
        "重新校验实例的 libraries 和加载器文件，仍失败时把 ClassCircularityError 及调用链反馈给整合包维护者",
      ],
      notes: ["日志明确记录了 Java 异常；该错误表示类初始化形成循环，不等于没有异常或普通进程退出"],
    };
  }

  if (e.type === "mod_file_missing") {
    const unreadable = /Unable to read the jar file/i.test(e.finalEvidence?.raw || "");
    const jar = String(e.missingModFile || "").split(/[\\/]/).pop() || "日志点名的 jar";
    return {
      fault: `模组文件${unreadable ? "无法读取或缺失" : "缺失"}（${jar}）`,
      evidence: unreadable ? e.finalEvidence.raw : `FileNotFoundException: ${e.missingModFile || "日志点名的模组 jar"} (No such file or directory)${e.modId ? `；调用方 ${e.modId}` : ""}`,
      steps: [
        `核对 ${jar} 是否存在、是否完整且可读，并从可信发布页重新下载；确认实例实际安装位置与加载器读取路径一致`,
        "通过启动器校验实例文件，排除整合包迁移、手动移动或下载不完整造成的缺文件",
        unreadable ? "修复该文件后重新验证 coremod 加载；后续 NEI 等调用方的缺类只是下游表现，不要只处理调用方 jar" : "不要只处理早期原生库或认证警告：最终文件缺失证据优先",
      ],
      notes: [unreadable ? "日志明确点名该 jar 无法读取并伴随 FileNotFoundException；NEI 只是调用方，不是缺失文件的提供方" : "最终 FileNotFoundException 与早期原生库加载失败是独立现场，不能互相替代"],
    };
  }

  if (e.type === "driver_probe_warning") {
    return {
      fault: "渲染器驱动探测失败，但主进程继续初始化",
      evidence: A([
        e.driverProbeRaw || e.finalEvidence?.raw || "Failed to launch driver probe",
        e.driverBackendRaw ? `随后记录 ${e.driverBackendRaw}` : "随后检测到后端绑定",
      ]).join("；"),
      steps: ["补充完整日志确认最终状态；若之后没有崩溃，可暂时保留该警告", "仍怀疑探测组件时，更新渲染器与启动器到匹配构建，再对照测试", "不要仅凭这条探测失败删除 .so 或模组"],
      notes: ["随后检测到后端绑定，说明至少进入过后端初始化；日志未记录最终退出状态，不能仅凭这条警告断言崩溃"],
    };
  }

  if (e.type === "network_packet_encode") {
    return {
      fault: `网络数据包编码失败${e.packetModName ? `（${e.packetModName}）` : ""}`,
      evidence: `${e.packetError || "EncoderException: Sending unknown packet"}${e.packetModId ? `；真实调用方 ${e.packetModId}` : ""}`,
      steps: [
        "核对服务端、客户端以及录制/网络模组的版本是否来自同一套兼容组合，重点确认报错数据包的注册双方一致",
        ...(e.packetModName ? [`在测试副本中暂时停用 ${e.packetModName} 的录制或相关功能，再进入同一服务器对照`] : ["在测试副本中暂时停用日志调用栈所示的录制或网络功能，再进入同一服务器对照"]),
        e.warningOnly ? "游戏已继续运行，本项按可恢复警告处理；若功能持续不可用，再向整合包或服务端维护者反馈完整异常栈" : "保留完整异常栈与数据包名称，按最终启动状态继续排查加载器或版本组合",
      ],
      notes: ["EncoderException 表示数据包无法编码，不是连接超时；日志未给出具体注册表字段时不要虚构缺失字段"],
    };
  }

  if (e.type === "zip_corrupt") {
    if (e.zipPngError) {
      return {
        fault: `纹理 PNG 的压缩数据损坏${e.zipResourcePack ? `（${String(e.zipResourcePack).split(/[\\/]/).pop()}）` : ""}`,
        evidence: `${e.zipResourcePack ? `Failed to open pack ${e.zipResourcePack}；` : ""}Suppressed ZIP exception loading PNG: ${e.zipError || "incorrect data check"}`,
        steps: [
          ...(e.zipResourcePack ? [`备份后停用或重新下载 ${e.zipResourcePack}，用 ZIP 工具校验全部条目`] : ["定位服务器资源包或当前使用的纹理包，备份后停用并重新下载，用 ZIP 工具校验全部条目"]),
          "重新下载后先单独启用该资源验证；损坏的 PNG 条目不能通过修改资源包元数据修复",
          "游戏已继续运行，本项是可恢复警告，不需要移出 mods 中的 jar",
        ],
        notes: ["证据指向纹理 PNG 的 ZIP 数据校验失败，不是资源包版本范围元数据问题；日志未给出路径时不虚构资源包名称"],
      };
    }
    if (e.zipResourcePack) {
      return {
        fault: `资源包压缩数据损坏（${String(e.zipResourcePack).split(/[\\/]/).pop()}）`,
        evidence: `Failed to open pack ${e.zipResourcePack}；Suppressed ZIP exception loading PNG: ${e.zipError || "incorrect data check"}`,
        steps: [
          `备份后停用或重新下载 ${e.zipResourcePack}，用 ZIP 工具校验全部条目`,
          "重新下载后先单独启用该资源包验证；损坏的 PNG 条目不能用修改 pack_format 元数据修复",
          "游戏已继续运行，本项是可恢复警告，不需要移出 mods 中的 jar",
        ],
        notes: ["证据指向 resourcepacks 下的 ZIP 和 PNG 数据校验失败，不是资源包 min_format/max_format 元数据问题"],
      };
    }
    const isEnd = e.zipEnd;
    const why = e.zipError
      ? `${e.zipClass ? `${e.zipClass}: ` : ""}${e.zipError}`
      : isEnd
        ? "zip END header not found"
        : /Invalid or corrupt jarfile/i.test(e.zipJarfile || "") ? "Error: Invalid or corrupt jarfile" : "zip 文件为空";
    if (e.zipJarfile && !e.zipReadFailure) {
      if (e.zipJar) {
        const jar = e.zipJar.split(/[\\/]/).pop();
        return {
          fault: `读取 ${jar} 时发现 ZIP/JAR 损坏`,
          evidence: `ZipException: ${why}；调用栈在 org.groovymc.gml.mappings.MappingsProvider.loadLayeredMappings，读取 ${jar}`,
          steps: [
            `重新下载 ${jar}，或让整合包重新校验并释放这个文件，不要只修改版本声明`,
            "确认该 jar 由启动器完整下载而非手动解压或改名的残片，必要时重新安装提供它的加载器组件",
            `暂时移出 ${jar} 对照测试，确认启动是否恢复`,
          ],
          notes: [e.file || e.files?.[0]
            ? `异常栈已点名 ${e.file || e.files[0]}，只需处理这个文件，不需要逐个删除所有模组；这不是缺前置或手机存储不足的结论`
            : "日志未点名具体 jar，先隔离定位，确认后只处理该文件；不要逐个删除无关模组，也不要把下载不完整当成缺前置"],
        };
      }
      const jfName = e.zipJarfile.split(/[\\/]/).pop();
      const wrongTarget = !/\.jar$/i.test(jfName);
      const imageTarget = /\.(?:png|jpe?g|webp|gif|bmp)$/i.test(jfName);
      return {
        fault: `JVM 读不出启动用的 jar 文件（${jfName}）`,
        evidence: A([
          `日志原文：Error: Invalid or corrupt jarfile ${e.zipJarfile}`,
          e.exitCode ? `；进程随后以退出码 ${e.exitCode} 结束` : "",
          imageTarget
            ? "；启动器实际把图片交给 java -jar，属于启动目标选错，应改指向真正的游戏主 jar"
            : wrongTarget
              ? "；启动器实际把该文件交给 java -jar。文件扩展名本身不能证明选错版本，但它不是游戏主 jar 的通常形式，应核对实例版本、启动目标和文件内容"
              : "；-jar 指向的文件不是可读的 jar（文件损坏、不完整，或启动参数指向了错误的文件）",
        ]).join(""),
        steps: A([
          wrongTarget
            ? `先在启动器里重新选择实例的游戏 jar，取消把 ${jfName} 当作启动目标；不确定就恢复默认启动参数`
            : "确认 -jar 后面跟的是真正的游戏 jar，并重新下载或校验这个文件",
          wrongTarget
            ? "确认实例版本和加载器安装完整后重新启动；若默认参数仍指向错误文件，修复或重新导入实例"
            : "如果自己填过启动参数，先恢复默认值，排除路径或文件名写错",
          `文件路径正确后仍报错，再重新下载对应的游戏文件或 Java 运行时${e.exitCode ? `；重下后仍以退出码 ${e.exitCode} 结束，就保存完整启动日志继续排查` : ""}`,
          "同时确认启动器已更新到最新版，下载源和手机架构匹配",
        ]),
        notes: ["Invalid or corrupt jarfile 是 JVM 读不了 -jar 指向的文件，不是缺少前置模组"],
      };
    }
    if (e.zipDataPack) {
      return {
        fault: `数据包 ${e.zipDataPack} 的压缩条目损坏`,
        evidence: A([
          `读取数据包 ${e.zipDataPack} 的标签/数据文件时抛出 ${e.zipError || why}`,
          e.files && e.files.length && /\.zip$/i.test(e.files[0]) ? `；对应文件 ${e.files[0]}` : "",
          "；后续注册表解析失败是这个坏条目引起的",
        ]).join(""),
        steps: [
          `重新下载或替换 ${e.zipDataPack} 对应的数据包/模组构建，确保压缩包完整`,
          "若日志给出了具体 zip 路径，先移出该资源包或数据包，再重新下载同一版本",
          "不要只删除注册表报错文件：压缩条目损坏会让每次读取继续失败",
        ],
        notes: ["invalid loc ... for entry reading 指向压缩包数据区损坏，不是 JSON 内容或游戏版本问题"],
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
    if (e.warningOnly && e.file) {
      return {
        fault: `扩展包读取失败（${String(e.file).split(/[\\/]/).pop()}），但游戏已继续运行`,
        evidence: A([`日志点名 ${e.file}`, why]).join("；"),
        steps: [
          `先备份并校验 ${e.file} 是否为完整 ZIP；损坏时从原发布页重新下载同一版本`,
          "替换前移出旧文件，避免新旧扩展包同时存在；恢复后验证对应扩展功能",
          "不要把这条运行中警告当成最终崩溃，也不要删除日志未点名的其它模组",
        ],
        notes: ["游戏在错误后仍有持续活动；当前只能确认该扩展包无法读取，不能断言进程因此退出"],
      };
    }
    return {
      fault: e.files?.length > 1
        ? `JAR / ZIP 文件损坏（${e.files.map((f) => String(f).split(/[\\/]/).pop()).join("、")}）`
        : e.file ? `JAR / ZIP 文件损坏（${String(e.file).split(/[\\/]/).pop()}）` : "ZIP / JAR 文件为空或损坏",
      evidence: A([
        e.files && e.files.length
          ? `${e.files.slice(0, 3).join("、")}${e.files.length > 3 ? ` 等 ${e.files.length} 个文件` : ""}读取失败：${why}`
          : `日志出现 ${e.zipClass || "java.util.zip.ZipException"}: ${e.zipError || why}，某个 jar/zip 下载不完整或存储已损坏`,
        e.zipScan ? `；${e.loaderName || "加载器"} 在 ${e.zipScanStage || "归档扫描"} 阶段读取 jar 时抛出，游戏还没开始加载` : "",
        e.exitCode ? `；进程以退出码 ${e.exitCode} 结束` : "",
      ]).join(""),
      steps: A([
        e.files && e.files.length
          ? `日志共点名 ${e.files.length} 个文件，先全部备份并移出：${e.files.join("、")}；再从可信来源重新下载各自相同的版本`
          : "日志未点名具体文件：备份后按最近变更范围分批移出 jar，每轮只改变一个变量；确认损坏文件后重新下载同一版本",
        e.files && e.files.length
          ? `把上述 ${e.files.length} 个新下载文件逐一用 ZIP 工具做完整性校验，确认能正常打开、无损坏条目后再放回 mods；校验失败就重新下载，不要覆盖备份`
          : "新文件先做 ZIP 完整性校验，确认能正常打开且无损坏条目后再放回 mods，不要覆盖备份",
        "整合包用户在 FCL 里重新校验文件，或删掉整合包目录后重新解压",
        "也检查一下手机存储空间是否够、下载时有没有中断",
      ]),
      notes: [e.files?.length
        ? `证据已点名 ${e.files[0]} 等日志列出的 ${e.files.length} 个文件，并未证明其它未列出的模组损坏；应处理完整清单${e.files.length > 3 ? "，不能只处理上面举例的前三个" : ""}，也不能据此断言存储空间不足`
        : "日志未点名具体 jar，先隔离定位，确认后只处理该文件；不要逐个删除无关模组，也不要把下载不完整当成缺前置"],
    };
  }

  if (e.type === "resource_pack_metadata") {
    return {
      fault: "资源包元数据与新版 Minecraft 不兼容",
      evidence: `Pack metadata: ${e.packMetadataError}；游戏已继续运行，属于可恢复的加载警告`,
      steps: [
        "更新该资源包到明确支持当前 Minecraft 版本的构建",
        "若暂时没有新版，先停用该资源包，再逐个启用以确认警告来源",
        "自行维护资源包时，按当前版本规范补齐 min_format 和 max_format，并核对其声明的格式范围",
      ],
      notes: ["游戏已继续运行，这不是本次崩溃根因；只处理实际触发该警告的资源包"],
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
      getFact(e, "logHasForgeWord", false) ? (getFact(e, "logHasNeoForge", false) ? "Forge / NeoForge" : "Forge") : "",
      getFact(e, "logHasFabricLoader", false) ? "Fabric" : "",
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
    const who = e.modId || "该模组";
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

  if (e.type === "coremod_library_missing") {
    const caller = e.callerMod || "涉及模组";
    const lib = e.providerHint === "CodeChickenLib" ? "提供 codechicken.lib 的运行库" : (e.providerHint || "配套运行库");
    return {
      fault: `${caller} 的 coremod 找不到${lib}中的 ${e.missingClass.split(".").pop()} 类`,
      evidence: A([
        `${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
        e.callerClass ? `；coremod 构造调用方 ${e.callerClass}` : "",
        e.callerJar ? `；调用方 jar ${e.callerJar}` : "",
        e.callerVersion ? `；调用方版本 ${e.callerVersion}` : "",
        e.providerInstalled ? `；列表已安装 ${lib}，应核对该类是否存在` : `；日志列表未显示提供缺失类的配套运行库`,
      ]).join(""),
      steps: [
        e.providerHint === "CodeChickenLib"
          ? `按 NotEnoughItems ${e.callerVersion || "对应版本"} 的发布说明选择同一 Minecraft / Forge 体系、提供 codechicken.lib 的运行库构建`
          : `核对 ${caller} 发布说明要求的 ${lib}，使用同一 Minecraft / 加载器体系的构建`,
        e.providerInstalled ? `备份并移出旧版 ${lib}，只保留一份并核对是否包含缺失类` : `从可信发布页安装提供 codechicken.lib 的配套运行库，不要安装一个名为 codechicken 的模组`,
        `重新下载完整的 ${e.callerJar || caller + " jar"}，确认不是旧版、残缺包或依赖包误装`,
        "不要手工修改 jar 内部或伪造版本声明；仍失败时保留 coremod 构造栈向维护者反馈",
      ],
      notes: ["日志证明的是 coremod 依赖库缺类；运行库未安装或构建不配套均为待核对原因，日志不能证明具体版本冲突，也不是 Mixin 引导前置缺失"],
    };
  }

  if (e.type === "mod_init_crash") {
    const who = e.modName || e.modId || "该模组";
    const jar = e.modJar ? e.modJar : "";
    const kind = e.initCauseKind || "";
    const detail = e.initCauseDetail ? `: ${e.initCauseDetail}` : "";
    const isLink = /NoSuch(?:Field|Method)Error/.test(kind);
    // NeoForge 的 Mod loading issue 报告没有 LoaderExceptionModCrash 行，
    // 而是 “X (modid) encountered an error while dispatching the <Event> event”；
    // Forge 1.20.1 的 -- MOD <id> -- 段则写 “encountered an error during the ... event phase”
    const nfMsg = e.failureMessage || "";
    if (e.initReflection && /object is not an instance of declaring class/i.test(e.initCauseDetail || "")) {
      return {
        fault: `${who} 初始化时反射注册失败，目标对象与声明方法不匹配`,
        evidence: A([
          `IllegalArgumentException: ${e.initCauseDetail}`,
          e.initFrame ? `；真实调用帧 ${e.initFrame}` : "",
          e.modVersion ? `；调用方版本 ${e.modVersion}` : "",
          "；这是最终入口初始化异常，不是缺少一个同名模组前置",
        ]).join(""),
        steps: A([
          `先更新或暂时移出 ${who}，确认入口初始化是否恢复；重点核对它反射调用的注册接口所属组件是否与 ${who} 配套`,
          "若日志还有 companion MixinPlugin 的 ClassNotFoundException 警告，单独核对对应模组 jar 是否完整；不要仅凭该警告安装一个同名前置",
          "用测试副本保留一套兼容的模组与 API 构建，重新启动验证初始化阶段",
          `仍复现时，把 ${e.initFrame || "最终反射调用帧"} 和完整崩溃报告反馈给维护者`,
        ]),
        notes: ["最终 IllegalArgumentException 发生在真实注册方法中；早期 Mixin 插件警告不能替代这个根因"],
      };
    }
    if (/ArrayIndexOutOfBoundsException/.test(kind)) {
      const dependency = e.initDependencyMod || "";
      const pair = dependency && dependency !== who ? `${who} 与 ${dependency}` : who;
      return {
        fault: `${pair} 初始化时数组索引越界`,
        evidence: A([
          `${e.initCauseClass || "java.lang.ArrayIndexOutOfBoundsException"}: ${e.initCauseDetail || "索引超出数组长度"}`,
          e.initFrame ? `；根因帧 ${e.initFrame}` : "",
          dependency && dependency !== who ? `；同段初始化调用还涉及 ${dependency}，需要一起核对版本配套` : "",
        ]).join(""),
        steps: A([
          dependency && dependency !== who
            ? `先暂时移出 ${who} 和 ${dependency} 做对照测试，确认是否由这对模组的初始化数据触发`
            : `先暂时移出 ${who} 及其同系列附属做对照测试，确认是否由某个组合的初始化数据触发`,
          dependency && dependency !== who
            ? `把 ${who} 与 ${dependency} 更新到彼此兼容、且支持当前 Minecraft 和加载器的正式构建；越界发生在静态初始化，不是存档或 Java 参数问题`
            : `更新 ${who} 到与当前 Minecraft、加载器和附属配套的正式构建；越界发生在静态初始化，不是存档或 Java 参数问题`,
          "若更新后仍复现，保留根因帧和完整附属清单反馈给作者，确认是否支持当前整合包配置",
          "不要把后续另一个模组打印的反射异常当成根因，也不要修改 jar 内版本号",
        ]),
        notes: ["后续模组的连带失败不能替代首个初始化越界；修复优先针对根因所属模组组合"],
      };
    }
    if (e.modJavaReq) {
      return {
        fault: `${who} 要求 Java ${e.modJavaReq.required}，当前实例使用 Java ${e.modJavaReq.actual}`,
        evidence: `Failed to create mod instance. ModID: ${e.modId}；IllegalStateException: ${e.initCauseDetail}`,
        steps: [
          `在启动器的实例设置中选择 Java ${e.modJavaReq.required} 或更高的受支持运行时，然后重新启动`,
          "不要只修改模组 jar 内的版本声明，Java 版本检查发生在模组构造阶段",
          "若该模组不支持当前 Minecraft，换用同时匹配游戏版本和 Java 要求的正式构建；无法满足时暂时移除该模组",
        ],
        notes: ["后续资源包 ZIP 损坏是另一项问题；先解决终止模组生命周期的 Java 版本要求，再单独重新下载日志点名的损坏资源包"],
      };
    }
    if (e.nativeArch) {
      return {
        fault: `${who} 的 tinyfd 原生库架构不匹配（${e.nativeArch.actual} → ${e.nativeArch.expected}）`,
        evidence: A([
          `Caught exception from ${who}${e.modId ? ` (${e.modId})` : ""}`,
          `；Caused by: ${e.initCauseClass || "java.lang.UnsatisfiedLinkError"}${detail}`,
          e.nativeArchLibrary ? `；缓存库 ${e.nativeArchLibrary}` : "",
          `；库文件是 ${e.nativeArch.actual}，设备要求 ${e.nativeArch.expected}`,
          e.initFrame ? `；调用点 ${e.initFrame}` : "",
        ]).join(""),
        steps: [
          `先备份并移出 ${jar || who}，确认游戏不再由它触发启动崩溃`,
          `更新 ${who} 到明确支持当前设备架构的构建，或让它重新下载与 ${e.nativeArch.expected} 匹配的 tinyfd 原生库；日志没有给出可推导的目标组件版本，不要编造版本号`,
          e.nativeArchLibrary ? `清理日志点名的错误架构缓存 ${e.nativeArchLibrary}，再让游戏重新生成/下载；不要只替换缓存文件而保留不兼容的模组构建` : "清理 Music Player / tinyfd 的错误架构缓存后重新生成或下载原生库",
          "替换前保留旧 jar 备份，替换后确认 mods 中只保留一个版本，再启动验证",
        ],
        notes: [`这是 ${e.nativeArch.actual} 原生库被加载到 ${e.nativeArch.expected} 设备，不是 Java 版本或内存不足；优先移除或更新触发加载的模组并清理错误缓存`],
      };
    }
    return {
      fault: A([
        "模组初始化崩溃：",
        `${who}${e.modId ? `（${e.modId}）` : ""}在启动阶段抛异常，游戏直接退出`,
        kind ? `（${kind}）` : "",
      ]).join(""),
      evidence: A([
        nfMsg
          ? `Failure message: ${nfMsg}`
          : /Caught exception from/i.test(e.initFailureRaw || "")
            ? e.initFailureRaw
            : `${e.initFailureRaw || `Failed to create mod instance. ModID: ${e.modId || "未知模组"}`}${(e.initFailureRaw || "").startsWith("Failed to create mod instance") ? "" : `；Caught exception from ${String(who).replace(/\s*\([^)]*\)$/, "")} (${e.modId})`}`,
        kind ? `；Caused by: ${e.initCauseClass || `java.lang.${kind}`}${detail}` : "",
        e.initMissingClass ? `；缺失类 ${e.initMissingClass}` : "",
        e.initFrame ? `；崩溃点 ${e.initFrame}` : "",
        e.modJar ? `；对应文件 ${e.modJar}` : "",
      ]).join(""),
      steps: A([
        jar ? `先把 ${jar} 移出 mods 再启动，确认游戏能进` : `先把 ${who} 移出 mods 再启动，确认游戏能进`,
        isLink
          ? `${who} 在初始化时调用了当前 Minecraft / 加载器里不存在的成员（${detail.replace(/^: /, "") || kind}），说明它和当前游戏版本不配套：重新下载支持当前 Minecraft 版本的 ${who}`
          : e.initMissingClass
            ? `${who} 初始化时找不到 ${e.initMissingClass}：更新提供该类的集成库，或换成与当前库版本配套的 ${who}；仍失败再暂时移出 ${who}`
            : nfMsg
            ? `${who} 在初始化时直接报 ${kind || "异常"}（${detail.replace(/^: /, "") || "日志没有给出细节"}）：先到它的发布页核对是否支持当前 Minecraft / ${e.loaderName || loadersLabel(e)} 版本，换一个匹配的构建`
            : `${e.modId || who} 在初始化阶段直接报错，先更新 ${e.modId || who} 到支持当前 Minecraft 版本的构建`,
        "同时检查同系列模组（同一作者的附属模组）是否都要用同一 Minecraft 版本的构建，混用会互相调用不存在的类/字段",
        "换了新构建仍报同一行，就把该模组暂时移除，或换它的替代品",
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
    if (e.shaderResourceMissing) {
      return {
        fault: `${e.shaderResourceOwner || "模组"} 的着色器资源缺失（${e.shaderResourceMissing}）`,
        evidence: e.finalEvidence?.raw || `FileNotFoundException: ${e.shaderResourceMissing}`,
        steps: [
          `重新下载或修复 ${e.shaderResourceOwner || "该模组"}，确认 jar 中包含 ${e.shaderResourceMissing}`,
          "备份后只保留一套该模组构建，清理旧版本和损坏的资源包缓存",
          "更新到与当前 Minecraft、加载器及渲染器配套的版本后复验；不要把早期其它管线清单当作本次缺失资源",
        ],
        notes: ["最终崩溃直接指向这个 shader 文件不存在；早期 required programs 清单属于先前重载，不能替代最终现场"],
      };
    }
    const r = e.renderer || "渲染器";
    const isMG = /mobileglues|\bMG\b/i.test(r);
    const isKW = /krypton|libng_gl4es|\bKW\b/i.test(r);
    const ver = e.glTargetVersion ? `GL ${e.glTargetVersion}` : "";
    const who = `${r}${ver ? `（${ver}）` : ""}`;
    const ce = e.shaderCompileErrors && e.shaderCompileErrors.length ? e.shaderCompileErrors : null;
    if (e.backendFailureMessage && /Device missing capabilities|Backend failure missing capabilities:|vulkan_missing_extension/i.test(e.backendFailureMessage)) {
      return {
        fault: `图形后端能力不足，游戏必需着色器加载失败${e.gpuDevice ? `（${e.gpuDevice}）` : ""}`,
        evidence: A([
          "Failed to load required shader programs",
          e.requiredPipelines?.length ? `；最终完整清单共 ${e.requiredPipelines.length} 个必需程序：${e.requiredPipelines.join("、")}` : "",
          ce ? `；同次重载的编译错误例如 ${ce[0].pipeline}：${ce[0].error}` : "",
          `；后端报告 ${e.backendFailureMessage}`,
          e.backendMissingCapabilities ? `；缺失能力：${e.backendMissingCapabilities}` : "",
        ]).join(""),
        steps: [
          "更新渲染器与系统图形驱动，确认设备/驱动具备日志列出的后端能力",
          "若当前设备无法提供这些能力，换用支持当前游戏所需后端特性的设备或图形后端做对照",
          "核对渲染器对当前 Minecraft 版本的支持；没有明确版本冲突证据时，不要直接降级游戏本体",
          "不要仅关闭光影或移除业务模组：最终失败的是游戏必需程序，且后端已明确报告能力缺失",
        ],
        notes: ["这是图形后端能力与游戏要求不匹配；早期账号或网络警告不是本次崩溃原因"],
      };
    }
    if (ce) {
      const first = ce[0];
      const coreOnly = ce.every((x) => /^minecraft:core\//i.test(x.pipeline || ""));
      if ((e.backendFailureReason || e.backendFailureMessage || e.backendMissingCapabilities)
          && /Device missing capabilities|Backend failure missing capabilities:|vulkan_missing_extension/i.test([e.backendFailureReason, e.backendFailureMessage, e.backendMissingCapabilities].filter(Boolean).join(" "))) {
        const required = e.requiredPipelines?.length ? e.requiredPipelines : [];
        return {
          fault: `图形后端能力不足，游戏必需着色器加载失败${e.gpuDevice ? `（${e.gpuDevice}）` : ""}`,
          evidence: A([
            "Failed to load required shader programs",
            required.length ? `；最终完整清单共 ${required.length} 个必需程序：${required.join("、")}` : "",
            `；编译错误例如 ${first.pipeline}：${first.error}`,
            e.backendFailureMessage ? `；后端报告 ${e.backendFailureMessage}` : "",
            e.backendFailureReason ? `（${e.backendFailureReason}）` : "",
            e.backendMissingCapabilities ? `；缺失能力：${e.backendMissingCapabilities}` : "",
            "；编译样例与最终必需程序清单是两段证据，不能把前者概括为后者的完整范围",
          ]).join(""),
          steps: A([
            `更新渲染器与系统图形驱动，确认设备/驱动具备日志列出的后端能力${e.backendMissingCapabilities ? `，尤其是 ${e.backendMissingCapabilities.split(",")[0].trim()}` : ""}`,
            "若当前设备无法提供这些能力，换用支持当前游戏所需后端特性的设备或图形后端做对照",
            "核对渲染器对当前 Minecraft 版本的支持；没有明确版本冲突证据时，不要直接降级游戏本体",
            "不要仅关闭光影或移除业务模组：最终失败的是游戏必需程序，且后端已明确报告能力缺失",
          ]),
          notes: ["这是图形后端能力与游戏要求不匹配；早期账号或网络警告不是本次崩溃原因"],
        };
      }
      if (coreOnly) {
        return {
          fault: `当前图形环境无法编译游戏核心着色器（${who}）`,
          evidence: A([
            "Failed to load required shader programs",
            `；失败的是游戏自带的 ${first.pipeline} 等核心着色器，抽样 ${ce.length} 条均属于 minecraft:core，${who} 报 ${first.error}`,
            e.requiredPipelines?.length ? `；最终完整清单共 ${e.requiredPipelines.length} 个：${e.requiredPipelines.join("、")}`
              : e.pipelines?.length ? `；日志共列出 ${e.pipelines.length} 个程序，未给出最终完整清单`
              : `；日志未给出最终完整清单，当前仅有 ${ce.length} 条编译样例`,
            "；日志没有证明光影包参与了这些核心程序的编译",
          ]).join(""),
          steps: A([
            `更新 ${r} 与系统图形驱动，重启后对照是否仍出现相同的核心着色器编译错误`,
            `更新后仍失败，备份实例后换用另一个支持当前游戏的渲染器对照测试，确认是否由 ${r} 引起`,
            "核对日志中的渲染器与游戏版本；没有明确版本不匹配证据时，不要直接降级游戏本体或断言渲染器与游戏必然不兼容",
          ]),
          notes: [
            "失败样例属于 minecraft:core，不是光影包管线；日志只能证明编译失败，不能确定是转译错误、驱动缺陷还是其它兼容问题",
            e.shaderLogHasAuthNoise ? "日志里同时出现的 401 / Realms 报错属于账号服务问题，不是这次核心着色器失败的原因" : "",
          ].filter(Boolean),
        };
      }
      return {
        fault: `游戏的核心画面程序编不出来，游戏没法启动（${r}）`,
        evidence: A([
          `Failed to load required shader programs`,
          `；${who} 编译 minecraft 自带着色器时报错 ${e.shaderCompileCount || ce.length} 次，例如 ${first.pipeline}：${first.error}`,
          e.requiredPipelines?.length ? `；最终完整清单共 ${e.requiredPipelines.length} 个：${e.requiredPipelines.join("、")}`
            : e.pipelines?.length ? `；日志共列出 ${e.pipelines.length} 个程序，未给出最终完整清单` : "",
          ce.length > 1 && ce[1].error !== first.error ? `；另一条：${ce[1].error}` : "",
        ]).join(""),
        steps: A([
          `把渲染器 ${r} 更新到支持当前 Minecraft 的版本，并更新系统图形驱动后重启`,
          isMG
            ? `更新后仍报相同错误，再换用另一个支持当前游戏的渲染器（例如 Krypton Wrapper 或 GL4ES）做对照`
            : getFact(e, "logHasMobileGlues", false)
              ? `更新后仍报相同错误，再换用另一个支持当前游戏的渲染器（例如 MobileGlues）做对照`
              : "更新后仍报相同错误，再换用另一个支持当前游戏的渲染器（例如 Zink 或 GL4ES）做对照",
          "没有明确版本冲突证据时，不要降级游戏本体；保留完整必需程序清单和错误反馈给渲染器维护者",
        ]),
        notes: [
          "日志只证明游戏自带程序编译失败，不能据此认定转译错误或绝对排除模组；先更新驱动、渲染器并做支持版本对照",
          e.shaderLogHasAuthNoise ? "日志里同时出现的 401 / Realms 报错属于账号服务问题，不是这次核心着色器失败的原因" : "",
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
      fault: `当前渲染器环境下游戏必需的着色器程序加载失败${r ? `（${r}）` : ""}`,
      evidence: A([
        `Failed to load required shader programs`,
        `；日志列出 ${who} 的必需着色器加载失败${e.shaderCompileErrors?.length ? "" : "，但没有给出具体 GLSL 编译错误"}`,
        e.requiredPipelines?.length ? `；最终完整清单共 ${e.requiredPipelines.length} 个：${e.requiredPipelines.join("、")}`
          : e.pipelines?.length ? `；日志共列出 ${e.pipelines.length} 个程序，未给出最终完整清单` : "",
        dev ? `；${dev}` : "",
        e.glesNoMultiDraw ? "；日志里还写着 Not Detected GL_EXT_multi_draw_indirect，说明渲染器没有提供游戏要用的多绘制扩展" : "",
      ]).join(""),
      steps: A([
        isMG
          ? `把 MobileGlues 更新到正式发布版本${e.rendererVersion ? `（日志记录版本 ${e.rendererVersion}）` : ""}，换完重启游戏再试`
          : isKW
            ? (getFact(e, "logHasMobileGlues", false)
              ? `把渲染器 ${r} 换成 MobileGlues 或其它支持更高 GL 版本的渲染器，重启再试`
              : `把渲染器 ${r} 换成其它支持更高 GL 版本的渲染器，重启再试`)
            : (getFact(e, "logHasMobileGlues", false)
              ? "把渲染器换成支持 GL 4.x 的 MobileGlues，重新启动游戏后再试"
              : "把渲染器换成支持 GL 4.x 的渲染器（例如更新到最新版，或换用 Zink），重新启动游戏后再试"),
        isMG && e.angleEnabled === false
          ? "在 MobileGlues 的设置里打开 ANGLE（enableAngle），它是把 GL 调用转给系统图形库的关键开关；打开后再启动一次"
          : "",
        "确认渲染器构建明确支持当前 Minecraft 版本；日志里的桌面 GL 与 OpenGL ES 版本号不能直接比较，不要仅凭数字相同就修改 GL 版本",
        tooNewMc
          ? "若渲染器尚未明确支持当前 Minecraft 大版本，再换回其已支持的版本对照测试"
          : "若当前游戏版本不在渲染器的支持列表中，再换回受支持版本对照测试",
        "保留完整着色器加载与编译日志，对照渲染器支持列表；没有具体编译错误时不要仅凭这条错误修改 GL 参数",
      ]),
      notes: [
        "日志只证明游戏必需着色器加载失败，优先排查渲染器与当前 Minecraft 的兼容性；不能据此绝对排除模组、资源包或光影，仅移除模组也不是已证实的修复",
        e.shaderLogHasAuthNoise ? "日志里同时出现的 401 / Realms 报错属于账号服务问题，不是这次着色器失败的原因" : "",
      ].filter(Boolean),
    };
  }

  if (e.type === "mod_metadata" && e.metaAuthorListWarning) {
    return {
      fault: "模组 mcmod.info 的 authorList 字段类型错误，加载器已忽略该元数据",
      evidence: e.finalEvidence?.raw || "JsonSyntaxException: Expected BEGIN_ARRAY but was STRING at path $.authorList",
      steps: [
        "把 mcmod.info 的 authorList 改为 JSON 字符串数组，或暂时移出该 mcmod.info 做对照",
        "用整合包维护者提供的原始文件恢复，不要手工替换整个模组 jar",
        "单独记录日志中的后台网络异常；当前没有证据表明它导致最终崩溃",
      ],
      notes: ["这是被忽略的元数据警告，不是最终崩溃归属；后台网络错误不能证明 eating 或 SignPicture 是崩溃模组"],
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
      fault: `模组 ${jar} 的 TOML 元数据损坏或配置有误，加载器无法解析`,
      evidence: `日志原文：Mod candidate ${jar} contains a corrupt or misconfigured toml；Forge 读取模组信息失败。原文不能单独区分 TOML 语法损坏与内容配置错误，也没有证据表明整个游戏已经退出`,
      steps: A([
        `先备份并从 mods 移出 ${jar}，重新启动确认能否绕过这次元数据读取失败`,
        `从该模组发布页重新下载支持当前 Minecraft 与 Forge 的完整 ${jar}，放回 mods 后再启动`,
        "整合包用户重新校验 / 解压，并核对是否混入了其它版本的 jar；不要手工编辑 jar 内 TOML 来绕过检查",
      ]),
      notes: ["这是 jar 内 TOML 的读取失败，不是前置缺失或版本冲突；日志到此结束，不能断言进程已退出或文件一定损坏"],
    };
  }

  if (e.type === "mod_metadata") {
    const jar = e.metaJarName || "该 jar";
    const file = e.metaFile || "模组元数据文件";
    return {
      fault: `配置文件损坏（${file}）`,
      evidence: `${jar} 的 ${file} 读取失败${e.metaError ? `：${e.metaError}` : ""}`,
      steps: A([
        `删除并重新下载 ${jar}`,
        `检查 ${file} 是否为合法 JSON / TOML，不要用记事本改坏编码`,
        "整合包用户重新校验 / 解压；不要同时保留同名 jar 的两个版本",
      ]),
      notes: ["先修复加载器明确点名的元数据错误，再处理后续 Mixin 或其它加载失败"],
    };
  }

  if (e.type === "file_not_found" || e.type === "download_failed") {
    const optionalDownload = e.type === "download_failed" && e.downloadKind === "optional-resource";
    return {
      fault: optionalDownload ? "可选远程资源下载失败" : "启动时下载依赖文件失败",
      evidence: `${e.fileName || (optionalDownload ? "远程资源" : "依赖文件")} 下载失败${e.url ? `：${e.url}` : ""}`,
      steps: A(optionalDownload ? [
        e.url ? `确认网络能打开 ${e.url}，同时检查代理 / 镜像是否拦截了该地址` : "确认网络能打开对应的远程资源地址",
        "若游戏随后正常进入世界，这项可单独记录为可恢复问题，不必按模组 jar 缺失处理",
        "只有对应功能缺失且下载持续失败时，才检查资源提供方或更换下载源",
      ] : [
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

  if (e.type === "loot_rule") {
    return {
      fault: "Apotheosis 战利品词缀规则执行失败",
      evidence: e.finalEvidence?.raw || e.lootRuleRaw,
      steps: [
        "核对日志点名的战利品规则及其物品、词缀池和稀有度定义，优先检查 Apotheosis 与整合包附带的战利品数据是否配套",
        "备份后临时移出最近修改的战利品数据包或 Apotheosis 附属做单项对照，确认是哪一份规则引入不兼容词缀",
        "仍复现时保留完整 LootRule 原文和其后 Failed to locate any affixes 栈，反馈整合包或 Apotheosis 维护者",
      ],
      notes: ["最终错误是 LootRule 执行失败；更早的配方 IndexOutOfBounds 是独立问题，不能替代这次故障方案"],
    };
  }

  if (e.type === "shader_uniform") {
    if (e.shaderUniformRaw && /Wrong uniform type/i.test(e.shaderUniformRaw)) {
      return {
        fault: `Iris 光影 uniform ${e.shaderUniform || "变量"} 类型声明不匹配（INT/FLOAT），相关程序已禁用该 uniform`,
        evidence: A([e.shaderUniformCount ? `共 ${e.shaderUniformCount} 个程序报告同一类型不匹配` : "", e.shaderUniformRaw]).filter(Boolean).join("；"),
        steps: [
          "更新或回退当前光影包，修正 heldBlockLightValue 等 uniform 的类型声明，使其与当前 Iris 提供的数据类型一致",
          "同时核对 Iris 与 Minecraft 版本；不要通过修改数据包、KubeJS 脚本或 Java 运行库修复",
          "备份后只保留一套光影包复验，确认这些程序不再报告 uniform 类型不匹配",
        ],
        notes: ["这是可恢复的光影 uniform 类型警告，不等于游戏进程崩溃；日志中的早期兼容类缺失是另一条线索"],
      };
    }
    return {
      fault: `Iris 光影 uniform${e.shaderUniform ? ` ${e.shaderUniform}` : ""}表达式引用未知变量${e.shaderUnknownVariable ? ` ${e.shaderUnknownVariable}` : ""}`,
      evidence: A([e.shaderUniformRaw, e.finalEvidence?.raw].filter(Boolean)).join("；"),
      steps: [
        "检查当前启用的光影包：修正 uniform 表达式中的变量名，或换用与当前 Iris、Minecraft 配套的光影包构建",
        "对照光影包文档确认该变量是否由当前版本提供；不要把它当成 KubeJS 脚本或数据包变量修改",
        "备份后只保留一套光影包做对照；仍失败时保留 Iris 版本、光影包版本和这段 uniform 解析栈反馈维护者",
      ],
      notes: ["证据来自 Iris 的 uniform 表达式解析，不是通用脚本/配置求值，也不是游戏核心着色器编译失败"],
    };
  }

  if (e.type === "runtimeexception" && /CCEUpdateSuppressException/i.test(e.finalEvidence?.raw || "")) {
    return {
      fault: "Carpet 扩展触发 CCE 更新抑制冲突，邻居更新使单人世界服务器崩溃",
      evidence: e.finalEvidence.raw,
      steps: [
        "核对 carpet-org-addition 与 carpet-tis-addition 的版本，并临时只保留一套 CCE/更新抑制功能复验",
        "检查触发位置的红石比较器、潜影盒和幽匿感测体组合；日志中的更新抑制异常是直接崩溃原因",
        "用世界备份复现同一坐标；若移出冲突扩展后恢复，再按整合包要求换成兼容构建",
        "早期资源包 description 的 JSON 错误应单独修复，它不是这次服务器 tick 崩溃的根因",
      ],
      notes: ["最终异常来自 org.carpetorgaddition.exception.CCEUpdateSuppressException；carpet-tis-addition 的包装帧不能替代直接归属"],
    };
  }

  if (e.type === "runtimeexception" && /Sodium's config could not be found/i.test(e.finalEvidence?.raw || "")) {
    return {
      fault: "Sodium 配置缺失，游戏已处于不完整状态；日志要求先排查更早的其它错误",
      evidence: e.finalEvidence.raw,
      steps: [
        "先检查最终崩溃报告之前的 latest.log，找到导致 Sodium 配置未生成的早期实质错误；不要直接把这份后续崩溃归责于 Sodium",
        "备份后删除 Sodium 的配置文件并重新生成；只处理配置，不要删除整个 Sodium 目录",
        "早期错误修复后，把 Sodium 及其附属统一到整合包指定版本，再启动验证",
      ],
      notes: ["这条 RuntimeException 明确说明更早的其它模组错误可能破坏状态；当前证据不能断言 Sodium 本身是最初根因"],
    };
  }

  if (e.type === "runtimeexception" && e.hyphenFailure) {
    const owner = e.modId || "notalpha";
    return {
      fault: `${owner} 的 DashLoader / Hyphen 在初始化模型 Transformation 时失败`,
      evidence: e.runtimeRaw || e.finalEvidence?.raw,
      steps: [
        `核对 ${owner} 的 DashLoader、Hyphen 与当前 Minecraft、映射及渲染模组是否为配套构建`,
        "在备份实例中临时移出 DashLoader 及其集成模组复测；若只有移除后恢复，再按整合包要求保留或替换兼容版本",
        "更新相关渲染/模型模组后复测；不要把更早的光影贴图缺失当作本次初始化失败的根因",
      ],
      notes: ["最终异常是 Hyphen 扫描 Transformation 构造器失败，不是找不到游戏文件；日志未证明需要重装 Java"],
    };
  }

  if (e.type === "runtimeexception" && e.runtimeConfigRaw) {
    return {
      fault: "脚本或配置运行时引用了未知变量",
      evidence: e.finalEvidence?.raw || e.runtimeConfigRaw,
      steps: [
        "按异常中的变量名检查对应脚本或数据包，修正拼写并确认变量由当前游戏版本提供",
        "把脚本、数据包和其依赖模组更新到互相配套的版本",
        "在测试副本中临时停用最近替换的脚本或数据包复测，确认是哪一项引入了该变量",
      ],
      notes: ["游戏已继续运行；这是脚本/配置求值失败，不能用早期资源 JSON 警告替代最终异常"],
    };
  }

  if (e.type === "runtimeexception" && e.glCapabilityRaw) {
    return {
      fault: `${e.modId || "模组"} 初始化失败：图形后端缺少所需 GL 能力`,
      evidence: e.glCapabilityRaw,
      steps: [
        "更新渲染器与系统图形驱动，确认当前 OpenGL 后端提供异常中要求的能力",
        "在测试副本中换用另一个支持当前游戏与模组的渲染器做对照",
        e.modId ? `核对 ${e.modId} 对渲染器和 Minecraft 版本的支持；若其最低要求高于当前后端，换用兼容构建或临时移出该模组验证` : "核对报错模组对渲染器和 Minecraft 版本的支持；没有明确版本冲突证据时不要直接降级游戏本体",
      ],
      notes: ["最终失败的是模组在图形后端的能力检查，不是 Vulkan 专属错误，也不是内存不足"],
    };
  }

  if (e.type === "runtimeexception" && e.sodiumPojav) {
    return {
      fault: "Sodium 与 PojavLauncher 不兼容",
      evidence: e.finalEvidence?.raw || "RuntimeException: Sodium 不支持当前 PojavLauncher 环境",
      steps: [
        "在测试副本中暂时移出 Sodium，确认游戏能否继续启动",
        "需要使用 Sodium 时，换用其明确支持的启动器或环境",
        "若保留 PojavLauncher，安装整合包提供的、与该环境兼容的渲染优化构建",
      ],
      notes: ["最终异常来自 Sodium 的启动后兼容性检查，不是入口类缺失，也不是配置文件丢失"],
    };
  }

  if (e.type === "runtimeexception" && e.configReason === 'not_registered') {
    const owner = e.configMod || e.modId || '对应模组';
    return {
      fault: `${owner} 的配置提供者未注册，初始化失败`,
      evidence: A([e.finalEvidence?.raw || `Config '${e.configClass || ''}' has not been registered`, e.configFrame ? `；配置调用帧 ${e.configFrame}` : '', e.configClass ? `；提供者 ${e.configClass}` : '']).join(''),
      steps: [
        `核对 ${owner} 与当前 Minecraft、加载器的配套构建，优先重新安装完整的 ${owner}`,
        '检查是否遗漏该模组要求的配置初始化入口或兼容模块；不要手工创建同名空配置类',
        `备份后临时移出 ${owner} 对照，若恢复则保留异常栈反馈维护者`,
      ],
      notes: ['最终异常明确点名未注册的配置提供者，不是早期缺类，也不是内存不足'],
    };
  }

  if (e.type === "runtimeexception") {
    return {
      fault: "运行时抛出 RuntimeException，具体原因需按最终异常消息和调用栈确认",
      evidence: e.finalEvidence?.raw || e.runtimeConfigRaw || "日志未给出可确认的 RuntimeException 消息",
      steps: [
        "保留最终异常及其 Caused by，优先处理消息中点名的具体资源、配置或运行库",
        "沿最终调用帧核对对应模组与当前 Minecraft、加载器版本；没有业务帧时不要凭异常类名点名模组",
        "用备份实例回退最近改动并做单项对照；仍复现时附完整崩溃报告向对应维护者反馈",
      ],
      notes: ["RuntimeException 是包装类型，不能仅凭页面标题断言为着色器、配置或模组版本问题"],
    };
  }

  if (e.type === "native_lib") {
    if (/Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror/i.test(e.libSymbol || "") && !e.archMismatch) {
      return {
        fault: `${e.libMod || e.modId || e.finalAttributedMod || "调用方"}${e.nativeCallerName && e.nativeCallerName !== e.libMod ? `（${e.nativeCallerName}）` : ""} 触发 libc.so.6 加载时缺少 LWJGL DynamicLinkLoader JNI 符号`,
        evidence: A([
          `${e.finalEvidence?.raw || e.lib || e.libSymbol}；调用帧 ${e.nativeCallerFrame || "日志未给出具体调用帧"}`,
          e.libInitCascade ? "；后续 Could not initialize class 是初始化失败包装，不是缺少名为 Could 的 API 类" : "",
        ]).join(""),
        steps: [
          "优先核对启动器、LWJGL 桌面原生库、Java 运行时和 natives 是否来自同一套兼容安装",
          "清理并重新下载当前版本配套的 LWJGL/natives 后复测，不要手工混用其它平台的库",
          `${e.libMod || e.modId || e.finalAttributedMod || "调用方"} 只是触发加载的调用方，日志没有证明它是根因，不建议通过移除它修复`,
        ],
        notes: ["缺失符号由 LWJGL 桌面原生库提供，不能按普通业务模组原生库故障处理"],
      };
    }
    if (e.javaRuntimeNativeLib || /^fontmanager$/i.test(e.libName || "")) {
      return {
        fault: "Java 运行时的字体本地库（fontmanager）无法加载",
        evidence: e.finalEvidence?.raw || "no fontmanager in system library path",
        steps: [
          "在启动器中重新下载或切换一套完整、与当前系统和 CPU 架构匹配的 Java 运行时",
          "核对日志点名的 Java bin 目录与 java.library.path，清理损坏或仍在安装中的运行时后重启",
          "不要通过移除游戏模组或下载所谓兼容模组修复 Java 自带的字体库",
        ],
        notes: ["失败位于 Java 运行时字体库加载链，不是业务模组缺失"],
      };
    }
    if (/^libjli\.so$/i.test(e.libName || "")) {
      return {
        fault: "Java 运行时的 JLI 本地启动库（libjli.so）无法加载",
        evidence: e.finalEvidence?.raw || e.lib,
        steps: [
          "核对启动器选择的 Java 运行时是否完整、与设备架构匹配，并通过启动器重新下载或切换同系列运行时",
          "检查 java.library.path 与 JLI 所在目录是否被错误配置；不要通过删除游戏模组修复 Java 启动库",
          "用同一实例分别验证启动器内置运行时和完整官方 JRE，保留加载失败的原始路径",
        ],
        notes: ["JLI 属于 Java 启动链，日志没有证据把失败归给入口模组"],
      };
    }
    if (/^libjavet[\w.-]*\.so$/i.test(e.libName || "")) {
      return {
        fault: `${e.libMod || "模组"} 的 JaVET 原生库无法被类加载器命名空间访问`,
        evidence: e.finalEvidence?.raw || e.lib,
        steps: [
          `核对 ${e.libMod || "该模组"} 的 JaVET natives 与当前 Android 系统、Java 和 CPU 架构是否匹配`,
          "在备份实例中更新或临时移出该模组对照；若仅移除后恢复，优先换用明确支持当前加载环境的构建",
          "清理对应 natives 缓存后由启动器重新解压，不要从桌面包复制 so 或手动改类加载命名空间",
        ],
        notes: ["最初的 libjavet 命名空间不可访问是原生根因，后续 NoClassDefFoundError/初始化包装不能改判成普通缺类"],
      };
    }
    if (/^liblwjgl\.so$/i.test(e.libName || "") && !e.libMod && !e.libraryBits && !e.libArchMismatch) {
      return {
        fault: "Minecraft / LWJGL 系统本地库 liblwjgl.so 无法加载",
        evidence: e.finalEvidence?.raw || e.lib,
        steps: [
          "核对启动器配套的 LWJGL 与 natives 是否完整，并确认设备架构与运行时一致",
          "通过启动器重新下载游戏运行组件；不要从其它架构包复制单个 so",
          "用完整默认实例复测，再逐项加回资源包和模组，避免把系统本地库问题误判为业务模组故障",
        ],
        notes: ["失败位于 NativeLibrariesBootstrap/LWJGL 系统加载链，原文未点名提供该库的业务模组"],
      };
    }
    if (e.warningOnly && e.libName) {
      return {
        fault: `${e.libName} 本地库不可用（运行中的功能警告）`,
        evidence: e.finalEvidence?.raw || `UnsatisfiedLinkError: no ${e.libName} in java.library.path；游戏随后仍继续运行`,
        steps: [
          `核对 ${e.libName} 由哪个功能组件提供，更新该组件到与当前设备架构匹配的构建`,
          "若不需要对应原生功能，可在备份实例后暂时禁用提供它的组件",
          "重新启动验证该功能是否恢复；不要手动从其它架构包复制动态库",
        ],
        notes: ["日志已证明进程继续运行，这是可选原生功能故障，不是游戏崩溃或缺少 Java 类"],
      };
    }
    if (e.libDlopenMissing && e.libMissing && /JNA/i.test(e.libMod || "")) {
      return {
        fault: `启动器 JNA 运行时无法加载本地依赖 ${e.libMissing}`,
        evidence: A([
          e.libDynError || `dlopen failed: library "${e.libMissing}" not found`,
          e.nativeCallerFrame ? `；真实调用帧 ${e.nativeCallerFrame}` : "",
          "；失败发生在 JNA 临时原生库加载链，日志没有指向业务模组",
        ]).filter(Boolean).join(""),
        steps: [
          "更新启动器及其 JNA 运行时到明确支持当前 Android 系统的构建，或换用启动器提供的完整运行时做对照",
          "在启动器中清理 JNA/natives 缓存后重新解压；不要从桌面 Linux 包复制 libc.so.6 或其它动态库到手机目录",
          "确认实例没有注入需要桌面原生库的组件；若日志另有业务模组调用帧，再单独核对该组件",
          "保留完整 UnsatisfiedLinkError、调用帧和启动器版本反馈启动器维护者",
        ],
        notes: [`最终证据是 ${e.libMissing} 加载失败；JNA 属于启动器运行时，不能按业务模组缺失处理`],
      };
    }
    if (e.libDlopenMissing && e.libMissing) {
      const owner = e.libMod || "本地库调用方（日志未确认）";
      if (/^libc\.so\.6$/i.test(e.libMissing) && (e.android || e.nativeCallerMod || e.nativeCallerFrame)) {
        return {
          fault: `Android 原生加载链无法加载 ${e.libMissing}`,
          evidence: A([
            e.libDynError || `dlopen failed: library "${e.libMissing}" not found`,
            e.nativeCallerMod ? `；触发加载的调用方是 ${e.nativeCallerMod}，不是已确认的库根因` : "",
            e.nativeCallerFrame ? `；真实调用帧 ${e.nativeCallerFrame}` : "",
          ]).filter(Boolean).join(""),
          steps: [
            "优先核对 Android 运行时、启动器 natives 与 JNA 的 libc 命名空间和架构，清理缓存后重新解压完整运行时",
            e.nativeCallerMod ? `只有在与其它 Android 构建对照复现后，才核对 ${e.nativeCallerMod} 是否打包了桌面原生组件；不要直接移除调用方` : "不要仅凭入口调用帧移除业务模组",
            `不要从桌面 Linux 包复制 ${e.libMissing} 或其它动态库到手机目录`,
            "保留完整 UnsatisfiedLinkError、调用帧和启动器/组件版本反馈对应维护者",
          ],
          notes: [`最终证据是 ${e.libMissing} 加载失败；调用方只说明是谁触发加载，不能据此断言它是根因`],
        };
      }
      return {
        fault: `${owner} 初始化时无法加载本地依赖 ${e.libMissing}`,
        evidence: A([
          e.libDynError || `dlopen failed: library "${e.libMissing}" not found`,
          e.nativeCallerFrame ? `；真实调用帧 ${e.nativeCallerFrame}` : "",
          "；失败发生在 Android 原生依赖加载链，日志没有证明是 Java 类或前置模组缺失",
        ]).join(""),
        steps: [
          /JNA/i.test(owner)
            ? "更新启动器及其 JNA 运行时到明确支持当前 Android 系统的构建；不要通过删除游戏模组修复启动器原生库缺失"
            : `更新 ${owner} 到明确支持当前 Minecraft、加载器和 Android 平台的构建，或备份后临时移出它做对照`,
          `核对启动器提取的 JNA 与 ${owner} 原生组件是否完整、同架构；清理该组件的 natives 缓存后让启动器重新解压`,
          `不要从桌面 Linux 包复制 ${e.libMissing || "其它"} 或其它动态库到手机目录；若整合包依赖未适配 Android 的原生组件，应更换对应构建`,
          "保留完整 UnsatisfiedLinkError、调用帧和启动器/组件版本反馈维护者",
        ],
        notes: [`最终证据是 ${e.libMissing} 加载失败；调用方按真实栈帧归属，不能据此断言 Java 损坏或其它未点名模组是根因`],
      };
    }
    if (e.libMissing && e.libName) {
      const owner = e.libMod || "入口模组";
      return {
        fault: `${owner} 加载 ${e.libName} 的本地依赖失败（缺少 ${e.libMissing}）`,
        evidence: A([
          `UnsatisfiedLinkError: ${e.libName} 依赖 ${e.libMissing}，但系统或运行库路径没有提供它`,
          e.libDynError ? `；原文：${e.libDynError}` : `；原文：dlopen failed: library "${e.libMissing}" not found`,
          e.libMod ? `；真实调用方为 ${e.libMod}` : "",
          e.nativeCallerFrame ? `；真实调用帧 ${e.nativeCallerFrame}` : "",
          "；这证明该本地依赖链加载失败，不能据此绝对排除其它模组",
        ]).join(""),
        steps: [
          `先更新 ${owner} 到与当前 Minecraft、加载器和设备架构匹配的构建，或备份后临时移出它做对照`,
          `核对 ${e.libMissing} 是否由 ${owner} 的 natives、整合包或系统运行库提供，并重新下载完整、同平台同架构的 ${e.libName} 依赖包`,
          "更新启动器与 Java 运行时后重启；若日志还点名其它模组的原生加载失败，再逐项独立核对",
          "保留 UnsatisfiedLinkError 和完整调用栈反馈给对应模组或整合包维护者",
        ],
        notes: [`这是 ${e.libName} 的本地库依赖 ${e.libMissing} 加载失败；没有证据把其它未点名模组定为根因，也不要只补一个 Java 类`],
      };
    }
    if (e.libNativeFormat) {
      const owner = e.libMod || "入口模组";
      return {
        fault: `${owner} 的原生库文件格式不兼容（${e.libName || "本地库"}）`,
        evidence: `UnsatisfiedLinkError: ${e.lib}；dlopen failed: ${e.libNativeFormat}；最终入口阶段由 ${owner} 触发失败`,
        steps: [
          `先备份并移出 ${owner} 对照启动，确认早期 Mixin 报错不是最终致命原因`,
          `清理日志点名的 ${e.lib}，重新下载或提取 ${owner} 对应 Android / Linux ARM64 的原生库`,
          "核对缓存与模组 jar 内的 natives，只保留当前平台架构文件；不要保留误放的 .dylib 或改名伪装成 .so",
          `若 ${owner} 没有兼容构建，暂时移除它；仍失败再单独检查早期 Mixin 注入方`,
        ],
        notes: ["最终 UnsatisfiedLinkError 指向入口模组的原生库格式错误，不能继续把早期 Mixin 注入失败当作主因"],
      };
    }
    if (e.mcef) {
      return {
        fault: `MCEF 加载 ${e.libName || "Chromium 本地库"} 失败`,
        evidence: A([
          e.finalEvidence?.raw || `UnsatisfiedLinkError: ${e.lib}`,
          e.libMod && !/^mcef$/i.test(e.libMod) ? `；MCEF 由 ${e.libMod} 加载` : "",
          "；失败文件位于 MCEF 自带 libraries 目录，应核对 MCEF 的平台包与依赖，而不是按 Java 缺类处理",
        ]).join(""),
        steps: [
          "重新下载与系统架构匹配的 MCEF 平台包，确认 mcef-libraries 完整且没有被安全软件隔离",
          "核对 Visual C++ 运行库和系统架构；Windows 使用 x64 包，macOS 使用对应 arm64/x64 包",
          e.libMod ? `更新或备份后临时移出 ${e.libMod} 做对照` : "不需要网页/浏览器功能时，可在备份实例后临时移出 MCEF",
          "不要只从其它目录复制单个 d3dcompiler DLL；保留原始路径和完整 UnsatisfiedLinkError 反馈整合包维护者",
        ],
        notes: ["MCEF 的 Chromium 原生依赖加载失败不等于游戏本体损坏，也不能据此判断缺少 Java 类"],
      };
    }
    if (e.libSymbol && !e.archMismatch) {
      const callerId = e.libMod || e.jniMod || e.nativeCallerMod || e.finalAttributedMod || "";
      const callerName = e.nativeCallerName || e.missingCallerName || "";
      const caller = callerId ? `${callerId}${callerName && callerName !== callerId ? `（${callerName}）` : ""}` : "日志中的调用模组";
      return {
        fault: `${caller} 触发 ${e.libName || "原生库"} 加载时缺少 JNI 符号`,
        evidence: A([
          `UnsatisfiedLinkError: ${String(e.lib || "").replace(/Failed to dynamically load library:\s*Failed to dynamically load library:/i, "Failed to dynamically load library:")}（${e.libSymbol}）`,
          callerId ? `；真实调用方为 ${caller}` : "",
          e.jniClass ? `；Java 侧调用 ${e.jniClass}` : e.nativeCallerFrame ? `；Java 侧调用 ${e.nativeCallerFrame}` : "",
          ...(e.secondaryNativeFailures || []).map((f) => `；另有 ${f.modId} 初始化失败：${f.detail}`),
          e.libInitCascade ? "；这是 Java 侧加载器与原生库符号不配套，后续 Could not initialize class 是初始化失败包装，不是缺少名为 Could 的 API 类" : "；这是 Java 侧加载器与原生库符号不配套，日志没有证明缺少 API 类",
        ]).join(""),
        steps: [
          `更新或备份后移出 ${caller} 做对照；先确认它提供了当前加载器所需的桌面/Android 平台构建`,
          "核对启动器、LWJGL 与 Java 运行时是否成套，清理后重新下载匹配当前平台的原生库组件",
          e.loaderName === "NeoForge" && e.secondarySkippedJars?.some((jar) => /fabric.?api/i.test(jar))
            ? "日志还明确记录 Fabric API 被 NeoForge 拒绝加载；这项加载器不匹配需单独处理，但不是 JNI 缺符号的直接根因"
            : "若日志显示调用方是其它加载器专用组件，换成与当前加载器对应的构建或移除，不要只补 Java 类",
          "保留 UnsatisfiedLinkError、调用方帧和最终崩溃报告反馈对应维护者",
          ...(e.secondaryNativeFailures || []).map((f) => `单独核对 ${f.modId} 的原生库；修复 ${caller} 不能替代这项检查`),
        ],
        notes: [e.libInitCascade
          ? "后续 NoClassDefFoundError: Could not initialize class 是初始化失败包装，不是缺少 API 类；调用方只能按真实栈帧归属"
          : "当前证据是 JNI 符号缺失，不应把它改写成缺类；调用方只能按真实栈帧归属"],
      };
    }
    if (e.libZeroSize) {
      return {
        fault: `${e.libMod || "模组"} 的原生库提取失败，缓存文件为 0 字节`,
        evidence: A([
          `加载本地库失败：${e.lib}`,
          e.libSizeRaw ? `；Android linker 报告 ${e.libSizeRaw}` : "；日志报告 file size: 0",
          e.libMod ? `；对应模组为 ${e.libMod}` : "",
        ]).join(""),
        steps: [
          e.nativeCacheDir
            ? `先备份并删除日志点名的零字节缓存 ${e.lib}，再清理 ${e.nativeCacheDir} 后重启，让启动器重新提取`
            : `备份并删除日志点名的零字节缓存 ${e.lib}，清理 extracted_library 后重启重新提取`,
          `核对 ${e.libMod || "该模组"} 的 jar 内包含 /natives/arm64-v8a/ 下完整的 ${e.libName || "原生库"}，不要从其它架构包复制`,
          "仍提取为 0 字节时，重新下载同版本模组并校验 ZIP；只有 jar 内资源也缺失或损坏时才需重装模组",
          "保留提取前后的文件大小和完整异常栈反馈启动器或模组维护者",
        ],
        notes: ["file offset >= file size: 0 >= 0 证明提取结果为空文件，不是设备架构不匹配；换 Java 或删其它模组不能修复零字节缓存"],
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
          e.jniMod ? `重新下载并覆盖 ${e.jniMod} 的完整 jar，或更新到支持当前游戏与 CPU 架构的版本` : "重新下载该模组的完整 jar，或更新到匹配当前版本的构建",
          "确认 jar 内的 natives 与设备架构一致，别从 x86_64 的包复制 so/dll",
          "没有修复版就暂时移除该模组；存档一般不受影响",
          "不要先换 Java 版本，这是模组原生库自身缺符号",
        ]),
        notes: ["这不是 Java 版本过低，也不是缺前置模组"],
      };
    }
    if (e.libraryBitsMismatch) {
      const name = e.libName || e.lib || "本地库";
      return {
        fault: `${name} 位数不匹配（${e.libraryBits} 位缓存库加载到 ${e.runtimeBits} 位${e.runtimePlatform ? ` ${e.runtimePlatform}` : ""} 环境）`,
        evidence: A([
          e.lib ? `；实际加载路径 ${e.lib}` : "",
          e.libArchRaw ? `；${e.libArchRaw}` : "",
          e.nativeCallerFrame ? `；真实调用帧 ${e.nativeCallerFrame}` : "",
        ]).join(""),
        steps: [
          e.nativeCacheDir ? `先清理日志点名的缓存目录 ${e.nativeCacheDir}，不只删除单个 .so` : "清理日志点名的启动器 natives 缓存目录，不只删除单个 .so",
          `更新启动器或重新执行 LWJGL natives 解压/重建，确保生成 ${e.runtimePlatform || "当前设备"} 的 ${e.runtimeBits} 位 ${name}`,
          "核验缓存库和实例运行时目录中的 natives 均为正确位数；目录名 arm64 不能证明文件是 64 位",
          "仍失败时重新安装该游戏版本，让实例与启动器 natives 成套恢复；不要从其它整合包复制 .so",
        ],
        notes: ["这是缓存原生库位数错误，不是模组缺前置；换渲染器、改内存或换 Java 不能修复错误位数的库"],
      };
    }
    if (e.archMismatch) {
      const name = e.libName || e.lib || "本地库";
      return {
        fault: `${name} 的二进制架构不匹配（与当前设备不一致）`,
        evidence: A([
          e.libArchRaw || `${name} 的架构与当前设备不一致`,
          `；${name} 是 ${e.haveArch || "不兼容"} 构建，当前设备需要 ${e.needArch || "日志未注明的架构"}`,
          ...(e.secondaryNativeFailures || []).map((f) => `；另有 ${f.modId} 初始化失败：${f.detail}`),
        ]).join(""),
        steps: A([
          e.libMod ? `更新 ${e.libMod}，或暂时移除 ${e.libMod}，改用包含 ${e.needArch || "当前设备架构"} 原生库的完整构建` : `重新获取 ${name} 对应 ${e.needArch || "当前设备架构"} 的完整构建，或暂时移除加载它的组件`,
          "检查整合包是否混用了不同 CPU 架构的模组或 natives，只保留与当前设备匹配的版本",
          "换 Java 运行时不能改变模组自带原生库的架构；不要靠重命名库文件或改加载参数处理",
          ...(e.secondaryNativeFailures || []).map((f) => `单独核对 ${f.modId} 与当前 LWJGL/Java 运行时的原生加载兼容性；修复 ${name} 的架构不能替代这项检查`),
        ]),
        notes: A([
          "这是加载器明确报出的二进制架构不匹配，不是辅助进程的临时权限问题，也不是 Java 版本过低",
          e.nativeCallerMod ? `日志入口由 ${e.nativeCallerMod} 提供：${name} 可能是其内置依赖，不能假定 mods 里一定有同名独立模组` : "",
          e.secondaryNativeFailures?.length ? "日志包含多个模组初始化错误，需要逐项验证，不能只修复第一个原生库" : "",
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
      if (/Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror/i.test(e.libSymbol)) {
        return {
          fault: `${e.libMod || e.modId || e.finalAttributedMod || "调用方"} 触发 libc.so.6 加载时缺少 LWJGL DynamicLinkLoader JNI 符号`,
          evidence: `${e.lib || e.libSymbol}；调用帧 ${e.nativeCallerFrame || "日志未给出具体调用帧"}`,
          steps: [
            "优先核对启动器、LWJGL 桌面原生库、Java 运行时和 natives 是否来自同一套兼容安装",
            "清理并重新下载当前版本配套的 LWJGL/natives 后复测，不要手工混用其它平台的库",
            `${e.libMod || e.modId || e.finalAttributedMod || "调用方"} 只是触发加载的调用方，日志没有证明它是根因，不建议通过移除它修复`,
          ],
          notes: ["缺失符号由 LWJGL 桌面原生库提供，不能按普通业务模组原生库故障处理"],
        };
      }
      const mod = e.libMod || "模组";
      const sym = e.libSymbol.replace(/^undefined symbol:\s*/i, "");
      const symText = e.libSymbol.replace(/^undefined symbol:\s*/i, "缺少符号 ");
      return {
        fault: `本地库加载失败（${e.libName} 缺少符号）`,
        evidence: A([
          `${e.libMod ? e.libMod + " " : "调用代码"}在初始化时调用系统加载 ${e.libName}，报错 Failed to dynamically load library: ${e.libName}(error = ${symText})`,
          e.nativeCallerFrame ? `；真实调用帧 ${e.nativeCallerFrame}` : "",
          e.android ? "；Android 的 libc 和桌面 Linux 不同，这个桌面 LWJGL / Linux 原生符号在手机上不存在" : "；当前运行环境里这个符号不存在，原生库与 Java 侧版本不匹配",
        ]).join(""),
        steps: A([
          e.libMod ? `把 ${mod} 更新到支持当前平台（${e.android ? "Android / FCL" : "当前系统与启动器"}）的版本` : "把调用该原生库的模组更新到匹配当前平台的版本",
          e.libMod ? `如果仍然报错，请移除 ${mod} 或关闭它的原生加速功能；存档一般不受影响` : "如果仍然报错，请移除涉及模组或关闭原生加速功能",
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
    if (e.libMod === "distanthorizons" && e.libMissing) {
      return {
        fault: `Distant Horizons 的 zstd-jni 原生库依赖 ${e.libMissing} 无法加载`,
        evidence: `Description: Distant Horizons critical setup error；UnsatisfiedLinkError: ${e.lib}；dlopen failed: library "${e.libMissing}" not found`,
        steps: [
          "优先更新 Distant Horizons 到适配当前 Minecraft、加载器和 Android/FCL 的构建，或备份后临时移出它验证启动",
          "核对 FCL 与 Java 运行时的原生库兼容性，避免混用其它启动器缓存或 natives",
          `不要按早期 KettleBlock Accessor 警告处理；最终失败的是 zstd-jni 加载 ${e.libMissing}`,
          "仍失败时保留最终异常栈、Distant Horizons 版本和 FCL/Java 版本反馈维护者",
        ],
      };
    }
    if (e.libSymbol && /cannot locate symbol/i.test(e.lib || "")) {
      return {
        fault: `原生库缺少当前运行环境提供的符号 ${e.libSymbol}`,
        evidence: e.lib,
        steps: [
          `核对 ${e.libName || "报错的原生库"} 的提供方及其 Android/当前系统兼容构建，重点确认它依赖的 ${e.libSymbol} 由哪个运行库提供`,
          "更新提供该原生库的组件与启动器/Java 运行时，避免混用桌面与 Android 的 natives",
          "无法确认提供方时不要删除启动器缓存中的临时 .so，也不要把符号缺失解释成文件损坏；保留完整异常反馈维护者",
        ],
        notes: ["cannot locate symbol 证明库与运行环境的符号接口不匹配，不证明文件损坏；早期 libc.so.6 加载失败也应单独核对"],
      };
    }
    if (/^libSDL3\.so$/i.test(e.libName || "") || /Failed to locate library:\s*libSDL3\.so/i.test(e.lib || "")) {
      return {
        fault: "libSDL3.so 未能被定位或加载",
        evidence: e.finalEvidence?.raw || e.lib || "Failed to locate library: libSDL3.so",
        steps: [
          "更新启动器及当前 Minecraft 配套的 LWJGL/SDL3 natives，确认库文件、架构和 Java 运行时来自同一套安装",
          "清理启动器中该版本的 LWJGL/natives 缓存后重新下载完整运行库",
          "日志未点名业务模组时，不要通过删除模组或手工复制其它平台的 libSDL3.so 修复",
        ],
        notes: ["日志只证明 SDL3 运行库未能定位，不能单凭此断言 LWJGL 过旧、架构不兼容或文件损坏；没有业务调用帧时不能猜测模组归属"],
      };
    }
    if (e.android || /\.so$/i.test(e.libName || "")) {
      const nativeEvidence = e.lib ? `加载本地库失败：${e.lib}`
        : getFact(e, "logHasUnsatisfiedLinkError", false) ? "日志中出现 UnsatisfiedLinkError"
          : e.nativeFrame ? `JVM 原生崩溃记录：${e.nativeFrame}` : "JVM 报告了原生崩溃";
      const miss = e.libMissing || "";
      return {
        fault: miss
          ? `本地库缺失或不兼容：加载 ${e.libName || e.lib} 时缺少系统库 ${miss}`
          : "本地库缺失或不兼容（Android / Linux 原生库）",
        evidence: A([
          nativeEvidence,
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
      evidence: e.libName ? `无法加载本地库 ${e.libName}，可能缺少文件或依赖，或架构不匹配`
        : getFact(e, "logHasUnsatisfiedLinkError", false) ? "日志中出现 UnsatisfiedLinkError"
          : e.nativeFrame ? `JVM 原生崩溃记录：${e.nativeFrame}` : "JVM 报告了原生崩溃",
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
        : "日志出现 Device missing capabilities",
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
    if (e.warningOnly && e.netError === "RealmsServiceException") {
      return {
        fault: "Realms 服务连接超时，联网功能不可用",
        evidence: e.netMessage || "RealmsServiceException: Realms service error (500): Connect timed out",
        steps: [
          "检查当前网络能否访问 Mojang 与 Realms 服务，换一个网络做对照",
          "核对系统时间、DNS、代理或加速器节点，暂时绕过代理测试",
          "服务恢复后重启游戏并重新打开 Realms；若持续失败，保留同时刻完整日志反馈服务提供方",
        ],
        notes: ["日志是服务端 500 与连接超时，不是 401；游戏已继续运行，不能把这项后台联网失败说成账号认证失败或游戏崩溃"],
      };
    }
    if (e.multiplayerDisconnect && /Connection reset/i.test(`${e.finalEvidence?.raw || ""} ${e.netMessage || ""}`)) {
      return {
        fault: "多人连接被重置（SocketException: Connection reset）",
        evidence: A([
          e.netMessage ? `Client disconnected with reason: Internal Exception: ${e.netError}: ${e.netMessage}` : "Client disconnected with reason: Internal Exception: java.net.SocketException: Connection reset",
          "；随后记录 Stopping!",
          "；日志没有给出最终退出码或崩溃报告，不能据此断言进程崩溃",
        ]).join(""),
        steps: [
          "先检查服务端与客户端之间的网络链路，换一个网络或服务端做对照",
          "核对服务端是否仍在运行、端口映射与代理/加速器是否转发了 Minecraft 流量",
          "若只有当前服务端复现，查看服务端同时刻的断连与崩溃记录；客户端保留完整日志反馈服务端维护者",
        ],
        notes: ["当前证据只证明连接被重置并记录 Stopping!；没有退出码或崩溃报告，不能据此判断客户端异常退出"],
      };
    }
    if (e.authlibProxy) {
      const srv = e.authlibServer || "";
      return {
        fault: "认证服务元数据拉取失败，连接被拒绝",
        evidence: A([
          `[authlib-injector] [ERROR] Failed to fetch metadata: ${e.authlibMetaError || e.netError}`,
          srv ? `；日志给出的认证服务地址是 ${srv}` : "",
          e.authlibVer ? `；authlib-injector ${e.authlibVer}` : "",
        ]).join(""),
        steps: A([
          "确认当前网络能够访问日志列出的认证服务地址，换一个网络并暂时关闭代理/加速器做对照",
          srv ? `检查 ${srv} 的服务状态与 DNS；日志没有证明它是启动器本机端口` : "检查认证服务的服务状态与 DNS；日志没有证明它属于启动器本机端口",
          "重新登录一次；仍失败时更新启动器与 authlib-injector，并保留日志中的服务地址和时间反馈维护者",
        ]),
        notes: [
          "证据只证明远程认证元数据连接被拒绝，不能归因于 FCL 本机登录服务、账号未登录或游戏文件损坏",
        ],
      };
    }
    if (e.netRootCause === "UnresolvedAddressException") {
      return {
        fault: "下载服务器的域名无法解析，游戏在启动初始化时崩溃",
        evidence: A([
          `Caused by: UnresolvedAddressException: ${e.netMessage || "无法解析下载服务器地址"}`,
          `外层异常：${e.netError}`,
          e.netUrl ? `；同一异常段给出的下载地址：${e.netUrl}` : "；异常段没有给出可靠的目标地址",
        ]).join(""),
        steps: [
          "检查 DNS 与网络连接，换一个可用网络对照测试",
          "确认系统时间与代理/加速器 DNS 设置正确，必要时改用可靠的 DNS 服务",
          e.netUrl ? `确认日志中的下载地址 ${e.netUrl} 当前可访问；服务停运时联系对应组件维护者获取可用镜像或版本` : "先恢复网络，再从异常栈定位需要下载的组件；不要仅凭日志其它位置的链接点名服务",
          "网络恢复后重启游戏，让对应组件重新下载",
        ],
        notes: ["域名解析失败不等于连接被拒，也不是模组版本冲突；日志未给出可靠目标地址时不要猜测主机名"],
      };
    }
    return {
      fault: `网络连接失败（${e.netMessage || e.netError || "连接超时"}）`,
      evidence: e.finalEvidence?.raw || `${e.netError}: ${e.netMessage || "连接超时"}${target}${file}`,
      steps: A([
        "检查网络连接，必要时换一个网络对照测试",
        e.netHost ? `检查 ${e.netHost} 对应服务是否可访问；连接失败也可能与服务状态有关` : "",
        "如果使用代理或加速器，检查其设置，或暂时切换节点测试",
        "网络恢复后重启游戏；下载类内容会让启动器重新拉取",
      ]),
      notes: [e.netHost ? "网络失败本身不是模组版本问题，但最终崩溃可能由依赖联网加载的组件触发；先恢复对应服务连通性，不要盲目删除模组" : "日志没有给出可靠的目标地址，不要仅凭其它位置的链接点名服务；先恢复网络，再确认是哪个组件需要这次下载"],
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
        "启动器若开启了 JVM 编译日志输出，先关闭该选项再复现一次",
        getFact(e, "logHasCrashReports", false)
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
    const phase = e.logPhase === "stop" ? "关闭收尾阶段" : e.logPhase === "play" ? "游戏加载途中" : e.logPhase === "resource" ? "资源加载阶段" : e.logPhase === "boot" ? "启动阶段" : "启动早期";
    if (e.logPhase === "stop") {
      return {
        fault: "日志只剩关闭收尾（没有异常，也没有启动段）",
        evidence: A([
          `日志从运行中直接跳到关闭收尾，最后停在「${e.lastStage || "Stopping server"}」`,
          "，附近是保存区块、停止 Storage thread 与卸载配置，全程没有异常",
        ]).join(""),
        steps: A([
          getFact(e, "logHasLatestLog", false)
            ? "这份日志只覆盖退出前一小段，复现问题要拿完整的 latest.log"
            : "这份日志只覆盖退出前一小段，复现问题要拿完整的启动日志",
          "关闭过程中若游戏暂时无响应，先等待保存完成；强制结束可能导致未保存的数据丢失",
          getFact(e, "logHasCrashReports", false)
            ? "看 crash-reports 目录有没有同一时间的报告"
            : "看崩溃报告目录有没有同一时间的报告",
          "把日志开头与末尾一起发出来，只发末尾看不出启动阶段发生了什么",
        ]),
        notes: ["保存区块与停止线程是正常关闭流程，不是崩溃"],
      };
    }
    const knownDeps = [
      ...(e.depIssues || []),
      ...(e.dependencyIssues || []).map((d) => ({ id: d.target, modId: d.requester, range: d.range, actual: d.actual })),
      ...(e.missingDepRows || []),
      ...(e.languageNeed ? [{ id: e.languageNeed.provider, modId: e.languageNeed.requester || "语言提供器请求方", range: e.languageNeed.minimum ? `>=${e.languageNeed.minimum}` : "", actual: e.languageNeed.actual || "[MISSING]" }] : []),
    ].filter((d) => d.id && /\[MISSING\]|>=|<=|=|requires/i.test(`${d.actual || ""} ${d.range || ""}`));
    const exceptionNames = (e.evidence?.exceptions || []).map((x) => x.type).filter(Boolean);
    return {
      fault: `日志不完整（${phase}就结束）`,
      evidence: A([
        `日志在${where ? ` ${where} 的` : ""}${phase}就结束，最后停在「${e.lastStage || "启动早期"}」`,
        knownDeps.length
          ? `；但截断前已记录 ${knownDeps.map((d) => `${d.modId || "请求方"}需要 ${d.id}${d.range ? ` ${d.range}` : ""}${d.actual ? `，当前 ${d.actual}` : ""}`).join("；")}`
          : "",
        exceptionNames.length ? `；已出现 ${Array.from(new Set(exceptionNames)).join("、")}，不能据此补写缺失的终态` : "",
        knownDeps.length || exceptionNames.length ? "" : "，之后没有最终异常栈，也没有进入主菜单或世界的记录",
      ]).join(""),
      steps: A([
        ...knownDeps.map((d) => `先保留并处理已记录的 ${d.id}${d.range ? `（要求 ${d.range}）` : ""}${d.actual === "[MISSING]" ? " 缺失" : d.actual ? `，当前 ${d.actual}` : ""}；它不因日志截断而消失`),
        getFact(e, "logHasLatestLog", false)
          ? "重新启动一次，等它彻底退出后再复制 latest.log，别复制一半"
          : "重新启动一次，等它彻底退出后再复制完整启动日志，别复制一半",
        getFact(e, "logHasCrashReports", false)
          ? "有 crash-reports 的话打开最新一份，那里才有真正原因"
          : "有崩溃报告的话打开最新一份，那里才有真正原因",
        "启动器如果直接崩溃退出，先在启动器设置里打开“保留日志 / 输出到文件”",
        "再不行就换 Java / 启动器版本复现一次，确认是不是启动器自身问题",
      ]),
      notes: [knownDeps.length || exceptionNames.length ? "截断只表示缺少最终终态证据，不表示日志里没有已记录的异常或依赖阻塞" : "日志里没有异常不代表没问题，只是这份日志截断了"],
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
        e.gpuHelpUrl ? `按日志给出的官方说明核对受支持驱动：${e.gpuHelpUrl}` : "若设备无法获得所需驱动，核对显卡厂商的支持列表，再决定是否使用较低版本的渲染组件",
      ]),
      notes: [
        "这不是模组冲突，也不是内存或 Java 问题：驱动版本不够时游戏在启动早期就退出了",
      ],
    };
  }

  if (e.type === "jvm_option_duplicate") {
    const option = e.duplicateOption || "gameDir";
    return {
      fault: `启动参数重复（${option}）`,
      evidence: A([
        `MultipleArgumentsForOptionException: Found multiple arguments for option ${option}, but you asked for only one`,
        e.duplicateOptions?.length > 1 ? `；Minecraft argument 清单中重复的不只 ${option}，还包括 ${e.duplicateOptions.filter((x) => x !== `--${option}`).join("、")}，是整组参数重复生成` : "",
      ]).join(""),
      steps: [
        `检查启动器版本设置和自定义 JVM/游戏参数，保留一份完整参数列表；不要只删除报错的 --${option}，否则后续重复选项仍会失败`,
        e.duplicateOptions?.length > 1
          ? `逐项核对重复的 ${e.duplicateOptions.join("、")}，修复启动器、包装器或整合包脚本重复追加整组 Minecraft 参数的来源；只用一个启动入口`
          : "若使用包装器或整合包启动脚本，核对脚本与启动器是否都自动追加了同一参数；只用一个启动入口",
        "恢复默认参数后重新启动，再逐项加回自定义参数",
      ],
      notes: ["这是启动参数解析失败，不是模组、Java 版本或内存问题"],
    };
  }

  if (e.type === "jvm_option_invalid") {
    if (e.jvmHeapReserve) {
      const heap = e.jvmHeapKB ? `${(e.jvmHeapKB / 1024).toFixed(0)}MB` : "配置的内存";
      return {
        fault: `JVM 无法预留 ${heap} 对象堆，虚拟机未能启动`,
        evidence: A([
          `Could not reserve enough space for ${e.jvmHeapKB ? `${e.jvmHeapKB}KB` : "足够"} object heap`,
          e.jvmOption ? `；启动参数为 ${e.jvmOption}` : "",
          "；失败发生在 Error occurred during initialization of VM 阶段",
        ]).join(""),
        steps: A([
          "在启动器的版本设置里降低游戏内存（-Xmx），先降到当前值的一半测试，不要继续增大",
          "关闭后台应用并确认设备剩余内存充足；堆预留同时受设备地址空间和可用内存限制",
          e.javaVersion ? `当前使用 Java ${e.javaVersion}，移动端优先换用启动器推荐且匹配设备架构的运行时` : "移动端优先换用启动器推荐且匹配设备架构的 Java 运行时",
          "能启动后再小步调整内存；这不涉及模组、存档或显卡",
        ]),
        notes: ["这是 JVM 初始化失败，不是游戏内崩溃，也不是日志缺少 Java 异常"],
      };
    }
    if (e.jvmOptionExperimental) {
      const opt = e.jvmOption || "实验性参数";
      return {
        fault: `JVM 实验性参数 ${opt} 未按正确顺序解锁`,
        evidence: `JVM 报 VM option '${opt}' is experimental and must be enabled via ${e.jvmOptionUnlock || "-XX:+UnlockExperimentalVMOptions"}；随后提示 The unlock option must precede '${opt}'`,
        steps: [
          `把 ${e.jvmOptionUnlock || "-XX:+UnlockExperimentalVMOptions"} 放在 ${opt} 前面，两个参数必须分属两行，顺序不能反`,
          `启动器的自定义 JVM 参数里修改，不要改游戏或模组文件；保存后重新启动`,
          `如果这个参数不是必须的，也可以暂时删除 ${opt}，恢复默认 JVM 参数后再试`,
          "仍然报错时，确认当前 Java 版本支持该实验参数；不要用升级模组的方式处理",
        ],
        notes: ["JVM 在加载游戏之前就拒绝了参数，和模组、存档及显卡无关"],
      };
    }
    if (e.jvmHeapInitial) {
      const opt = e.jvmOption || "-Xms";
      return {
        fault: `JVM 拒绝初始堆大小参数 ${opt}`,
        evidence: A([
          e.jvmHeapErrorRaw || `Invalid initial heap size: ${opt}`,
          e.javaVersion ? `；当前 Java 是 ${e.javaVersion}` : "",
          "；随后 JVM 提示无法创建虚拟机，日志没有证明是模组或显卡问题",
        ]).join(""),
        steps: A([
          `在启动器版本设置中核对 ${opt} 的数值、单位及参数拼接，临时恢复默认内存设置后重启`,
          "确认初始堆 -Xms 为正数且不超过最大堆 -Xmx；两者应使用一致、明确的单位",
          "若默认设置仍复现，记录完整 JVM 参数并换用启动器推荐且匹配设备架构的 Java 运行时",
          "不要通过删除模组或修改游戏文件处理；JVM 在加载游戏之前已经退出",
        ]),
        notes: ["Invalid initial heap size 指向初始堆参数，不是参数名称无法识别；日志未给出 -Xmx 时不要猜造其数值"],
      };
    }
    if (e.jvmHeapInvalid) {
      const opt = e.jvmOption || "-Xmx";
      return {
        fault: `JVM 拒绝内存上限参数 ${opt}`,
        evidence: A([
          `JVM 报 Invalid maximum heap size: ${opt}`,
          e.jvmHeapErrorRaw?.includes("The specified size exceeds") ? "，并提示 The specified size exceeds the maximum representable size" : "",
          e.javaVersion ? `；当前 Java 是 ${e.javaVersion}` : "",
          "；日志没有给出当前 JVM 的实际堆上限，不能据此断定 Java 位数",
        ]).join(""),
        steps: A([
          `先在启动器里把 ${opt} 临时降到较小值，确认虚拟机能启动；不要继续增大该值`,
          "再核对所选 Java 运行时的位数、设备可用内存和启动器允许的最大值，换用启动器推荐且匹配设备架构的运行时",
          "能启动后再小步提高内存；如果仍报同一错误，以当前运行时的实际限制为准",
          "不要动模组，JVM 还没加载游戏就退出了",
        ]),
        notes: [
          "这不是模组问题，移除模组无效",
          "Invalid maximum heap size 只说明该值被当前 JVM 拒绝，不能直接推断为 32 位 Java",
        ],
      };
    }
    const option = e.jvmOption || e.invalidJvmOption || "该选项";
    const missingSwitch = e.jvmOptionMalformed && /Missing \+\/- setting/i.test(e.vmOptionError || "");
    return {
      fault: e.jvmOptionGarbled ? "JVM 启动参数非法（参数名已损坏）" : e.jvmOptionMalformed ? `JVM 启动参数格式不对（${option}）` : e.jvmOption ? `JVM 不认识启动参数（${e.jvmOption}）` : "JVM 启动失败（参数 / 内存设置）",
      evidence: A([
        e.jvmOptionGarbled ? `JVM 报 Unrecognized VM option${e.jvmOptionRaw ? ` '${e.jvmOptionRaw}'` : ""}，参数名后面是一串乱码，说明启动器里的 JVM 参数被写坏了`
          : e.vmOptionError || (e.jvmOptionMalformed ? `JVM 报启动参数格式不正确（${option}）` : e.jvmOption ? `JVM 报 Unrecognized VM option '${e.jvmOption}'` : "JVM 报启动参数非法"),
        e.jvmSuggestion ? `，并提示 Did you mean '${e.jvmSuggestion}'` : "",
        e.javaVersion ? `；当前 Java 是 ${e.javaVersion}` : "",
        "，JVM 直接提示 Could not create the Java Virtual Machine",
      ]).join(""),
      steps: A([
        e.jvmOptionGarbled ? "把启动器设置里的自定义 JVM 参数全部清空，再只填回需要的几项"
          : missingSwitch ? `启动器参数中的 ${option} 缺少 +/- 开关符号：删除这一项，或按原用途改成 -XX:+${option}（启用）或 -XX:-${option}（禁用）`
          : e.jvmOptionMalformed ? `把启动器设置里的 ${option} 删掉或改成当前 Java 支持的写法；拿不准就整个删掉`
          : e.jvmOption ? `把启动器设置里的 ${e.jvmOption} 去掉，或换成当前 Java 支持的写法` : "把启动器里的自定义 JVM 参数清空后再启动",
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
        "这是新版 Vulkan 后端的等待超时，不是涉及模组的 Java 异常",
        "不是模组问题，不必急着移除模组",
        "26.x 的 Vulkan 后端还在早期，回退 OpenGL 最稳",
      ],
    };
  }

  if (e.type === "window_context_failed") {
    if (/primary monitor|glfwGetPrimaryMonitor/i.test(`${e.finalEvidence?.raw || ""} ${e.windowContextMessage || ""}`)) {
      return {
        fault: "无法找到主显示器，GLFW 图形窗口初始化失败",
        evidence: e.finalEvidence?.raw || e.windowContextMessage || "Failed to find a primary monitor",
        steps: [
          "确认设备已连接可用显示器；远程桌面、无头环境或显示器休眠时，先恢复有效显示会话再启动",
          "更新启动器、图形驱动及当前游戏配套的 LWJGL/GLFW 原生库，避免多套图形后端混用",
          "用启动器切换另一套图形后端做对照；日志没有点名业务模组时，不要先删除模组",
        ],
        notes: ["主显示器枚举发生在窗口创建前；这是图形显示环境问题，不是 JVM 内存参数或存档问题"],
      };
    }
    if (/SDLException|EGL_BAD_ACCESS|eglMakeCurrent/i.test(`${e.finalEvidence?.raw || ""} ${e.windowContextMessage || ""}`)) {
      return {
        fault: "SDL/EGL 图形上下文切换失败，窗口无法完成初始化",
        evidence: e.finalEvidence?.raw || e.windowContextMessage || "eglMakeCurrent failed",
        steps: [
          "更新启动器、图形驱动以及 LWJGL/SDL/EGL 兼容组件，确认它们与当前 Minecraft 和系统配套",
          "在测试副本中切换可用的图形后端做对照，检查是否由多窗口或后台渲染任务争用当前 EGL 上下文",
          "保留 SDLException、EGL_BAD_ACCESS 和完整调用栈反馈启动器或图形兼容组件维护者",
        ],
        notes: ["最终证据是 EGL 上下文切换失败；bettercrashes 等崩溃报告增强模组不能替代这个图形根因"],
      };
    }
    return {
      fault: "图形窗口上下文未创建成功，客户端在初始化窗口时退出",
      evidence: A([
        e.finalEvidence?.raw || e.windowContextMessage || "图形后端创建窗口失败",
        e.windowContextRenderer ? `；启动器指定渲染器：${e.windowContextRenderer}` : "",
        e.windowContextFrame ? `；真实调用帧为 ${e.windowContextFrame}` : "",
      ]).join(""),
      steps: A([
        "先更新启动器和设备图形驱动，并在启动器中切换到另一套可用的图形后端做对照",
        e.windowContextRenderer ? `检查 ${e.windowContextRenderer} 与当前设备、Minecraft 和 LWJGL/GLFW 版本是否兼容` : "检查当前渲染器与设备、Minecraft 和 LWJGL/GLFW 版本是否兼容",
        "核对 Vulkan/OpenGL 运行库及启动器 natives 是否完整，再重新启动复现",
        "早期可选模组缺类和音频库探测失败不能替代这次窗口上下文失败；没有真实模组调用帧时不要直接删除业务模组",
      ]),
      notes: ["这是窗口上下文缺失的连带异常；根因需结合 Failed to create window context 前的图形后端记录判断"],
    };
  }

  if (e.type === "graphics_backend") {
    return {
      fault: "OpenGL 和 Vulkan 图形后端都无法创建，窗口初始化失败",
      evidence: "Failed to create backend OpenGL；Failed to create backend Vulkan；Window$WindowInitFailed: No supported graphics backend was found.",
      steps: [
        "更新显卡驱动和启动器，并确认设备支持当前游戏需要的图形后端",
        "在启动器中切换可用的渲染后端，或暂时关闭 Vulkan 兼容 / 自定义渲染组件",
        "核对当前游戏版本对应的 LWJGL、GLFW 原生库是否完整，必要时重新安装",
      ],
      notes: ["退出码为 0 也不能覆盖明确的窗口初始化失败；这不是 JVM 参数问题"],
    };
  }

  if (e.type === "foodlist_capability") {
    return {
      fault: `${e.modId || "SolCarrot"} 的玩家食物能力缺失（FoodList）`,
      evidence: `FoodList$FoodListNotFoundException: ${e.foodCapabilityError || "Player must have food capability attached, but none was found."}${e.runtimeFrame ? `；调用位置 ${e.runtimeFrame}` : ""}`,
      steps: [
        `更新或重新安装 ${e.modId || "SolCarrot"}，并核对它依赖的食物 / 能力系统模组是否与当前游戏版本匹配`,
        "检查存档中玩家的食物能力数据是否损坏；必要时用备份或新角色测试，不要直接删除整个存档",
        "暂时移除该模组后能进入游戏，再逐个恢复其它模组以定位能力冲突",
      ],
      notes: ["Ticking player 只是外层包装；不要清理坐标附近的实体或方块实体"],
    };
  }

  if (e.type === "lwjgl_pixel_format") {
    return {
      fault: "LWJGL 无法设置像素格式 / 创建显示窗口，OpenGL 初始化失败",
      evidence: `Couldn't set pixel format；org.lwjgl.LWJGLException: ${e.pixelFormatError || "Failed to create Display window"}；随后 NullPointerException: Initializing game`,
      steps: [
        "更新显卡驱动，并确认启动器选择的 OpenGL / 图形后端与设备兼容",
        "核对 LWJGL、GLFW 与 Minecraft 版本是否配套，必要时重新安装该版本的原生库",
        "暂时关闭光影和渲染类模组，再分别测试可用的图形后端",
      ],
      notes: ["最后的 OpenGlHelper 空指针是窗口创建失败后的连带异常，不是独立根因"],
    };
  }

  if (e.type === "core_jar_missing") {
    if (e.coreKind === "forge-loader") {
      return {
        fault: "Forge 核心安装不完整或版本混杂，缺少 relauncher 接口",
        evidence: `NoClassDefFoundError: ${e.coreClass}；调用栈是 Forge 的 CoreModManager.loadCoreMod，日志中的核心文件为 ${e.coreFile}`,
        steps: [
          `重新安装与 Minecraft 及启动器匹配的 Forge，核验 ${e.coreFile} 是否完整`,
          "删除旧版本 Forge 的 libraries 和 mods 中残留的核心文件，避免多个版本同时被加载",
          "修复后重新启动，确认 Forge 的 relauncher 接口能够正常加载",
        ],
        notes: ["调用栈指向 Forge 自身，没有证据把缺类归因于某个第三方模组"],
      };
    }
    if (!e.coreKind) {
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
    return {
      fault: e.coreKind === "fabric" ? "Fabric 游戏核心 jar 缺失，游戏本体无法加载" : "客户端核心 jar 缺失，依赖检查无法正常完成",
      evidence: e.coreKind === "fabric"
        ? `Class path entries reference missing files: ${e.corePath}；Minecraft game provider couldn't locate the game!`
        : `Failed to find required file ${e.corePath}`,
      steps: [
        "在启动器里对该版本执行“修复 / 重新下载”，补回缺失的核心 jar 和 libraries 文件",
        e.coreKind === "neoforge" ? "核对 NeoForge 与 Minecraft 版本是否配套，必要时重新安装对应版本的 NeoForge" : "核对 Fabric 版本与游戏版本是否配套，再重新安装该版本",
        "检查这个路径下是不是被清理软件删了文件；有备份就恢复",
        "不要先移除 mods 里的模组；核心 jar 缺失发生在模组依赖检查之前",
      ],
      notes: ["这是游戏核心文件缺失，不是普通模组前置缺失"],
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
    if (/DataStore/i.test(e.diskWriteContext || "")) {
      return {
        fault: "Android 应用存储空间不足，DataStore 写入失败",
        evidence: A([
          e.finalEvidence?.raw || e.accessErr || "ENOSPC (No space left on device)",
          e.diskWriteContext ? `；${e.diskWriteContext}` : "",
          e.diskWriteFrames?.length ? `；相关栈帧 ${e.diskWriteFrames.slice(0, 4).join(" → ")}` : "",
          "，这次写入失败发生在启动器应用数据存储，不是游戏存档保存",
        ]).join(""),
        steps: [
          "先清理 FCL 所在内部存储或 SD 卡的空间，给应用数据写入留出余量",
          "删除不需要的整合包、安装包、下载缓存、备份和日志，必要时把实例迁移到有空间的目录",
          "空间释放后重新打开 FCL，再执行刚才触发写入的操作",
          "若仍报 ENOSPC，检查云盘或其它应用是否持续占满同一分区，并确认目标存储没有变为只读",
        ],
        notes: ["ENOSPC 只能确认该分区写入时空间不足；这份日志没有显示 Minecraft 存档写入失败，不需要删模组或改 Java 参数"],
      };
    }
    return {
      fault: "设备存储空间不足，游戏写文件失败",
      evidence: A([
        e.accessErr ? `日志原文：${e.accessErr}` : "日志原文：IOException: No space left on device",
        e.diskWriter ? `；失败发生在 ${e.diskWriter} 写文件时` : "",
        /remapping|deobfuscate|createDirectories/i.test(`${e.accessErr || ''} ${e.finalEvidence?.raw || ''}`)
          ? "，失败发生在游戏启动期创建重映射目录时，不是存档保存"
          : "，这次写入失败发生在游戏运行或停止阶段",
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
          e.reqStage === 'resource-reload' ? "客户端初始化/资源重载阶段，内存要求检查中止了启动" : "分配内存低于整合包要求，启动检查拦截了启动",
          needG ? `（要求至少 ${needG}G，当前 ${haveG ? `${haveG}G` : "更低"}）` : "",
        ]).join(""),
        evidence: A([
          `日志里的致命错误：The unmet requirement is: "${name}"`,
          who,
          e.reqBody ? `；${e.reqBody}` : "",
          e.reqStage === 'resource-reload' ? "；游戏已完成客户端资源重载，随后被内存要求检查中止" : "；游戏被启动检查拦下，Java 进程随后以退出码 1 结束",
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
          e.reqStage === 'resource-reload' ? "这是客户端初始化/资源重载阶段触发的整合包内存要求检查，不是崩溃，也不是涉及模组的 Java 异常" : "这是整合包自带的启动检查（常见于 itlt 这类“启动要求检查”模组），不是崩溃，也不是涉及模组的 Java 异常",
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
        e.reqStage === 'resource-reload' ? "这是客户端初始化/资源重载阶段触发的整合包要求检查，不是崩溃" : "这是整合包自带的启动检查，不是崩溃",
        "日志里同时出现的 Permission denied / IOException 是后台尝试弹出提示窗口失败留下的噪声，不是主因",
      ],
    };
  }

  if (e.type === "access_disk") {
    const space = /no space left|enospc/i.test(e.accessErr || "");
    if (e.externalCommandFailed) {
      const commandOwner = e.externalCommandMod || "界面组件";
      const inputMethod = commandOwner === "imblocker" || /^ibus$/i.test(e.externalProgram || "");
      return {
        fault: inputMethod ? `${commandOwner} 调用 ${e.externalProgram || "输入法"} 失败（error=13 权限不足）` : `BBS 界面调用外部 ${e.externalProgram || "系统打开程序"} 失败`,
        evidence: A([
          e.finalEvidence?.raw || e.accessErr || `Cannot run program "${e.externalProgram || "系统打开程序"}"`,
          inputMethod ? "；真实调用帧是 io.github.reserveword.imblocker.common.LinuxIMFramework.setState → Runtime.exec" : "；调用帧是 mchorse.bbs_mod.ui.utils.UIUtils.runSysCommand",
          e.worldEntered ? "；游戏已经进入世界，这是界面/输入法功能执行失败，不是启动器读写游戏文件" : "；这是界面调用外部程序失败，不是启动器文件权限不足",
        ]).join(""),
        steps: inputMethod ? [
          `确认 ${e.externalProgram || "ibus"} 已安装且可执行；在桌面环境中手动运行该命令验证权限`,
          "检查 Android/桌面运行环境是否为输入法进程提供了执行权限；不要通过放宽整个游戏目录权限修复",
          "更新 imblocker 到支持当前 Minecraft 与系统的构建，或备份后暂时禁用作对照",
        ] : [
          `在系统中安装或修复 ${e.externalProgram || "对应的默认浏览器/文件打开程序"}，确认手动调用能打开链接`,
          "检查桌面环境是否提供 xdg-open、kde-open 或 gnome-open，并给对应程序正常执行权限",
          "不需要外部打开链接时，可暂时不点击 BBS 的相关按钮；不要为这条错误修改游戏目录权限",
        ],
        notes: ["错误属于界面组件调用系统命令，不是 Minecraft 启动失败；若日志显示已进世界，不应描述成游戏还没进入"],
      };
    }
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
      const failedJars = e.accessDeniedJars || [];
      const many = failedJars.length > 1;
      return {
        fault: many ? "权限不足，模组目录中的多个 jar 无法读取" : `权限不足，Fabric 读取模组文件失败（${jar}）`,
        evidence: A([
          e.accessErr ? `日志原文：${e.accessErr}` : "读取模组文件时被系统拒绝（Permission denied）",
          many ? `；Mod discovery 阶段共有 ${failedJars.length} 个 jar 报 Permission denied：${failedJars.join("、")}` : "；Fabric 在 Mod discovery 阶段分析这个 jar 失败，随后报 Incompatible mods found! 并以退出码 1 结束",
        ]).join(""),
        steps: A([
          many ? "先修复实例和 mods 目录的访问权限，确认启动器可以读取目录内全部 jar，再逐个核对报错文件" : `先确认 ${jar} 还能正常读取：在文件管理里检查权限，或删除后重新下载、从整合包重新解压这一个文件`,
          "手机 / 移动端给启动器“所有文件访问”权限，确认实例和 mods 目录不是只读，也没被同步或其它程序占用",
          "把实例复制到启动器内置目录再启动测试，排除外部存储路径的权限限制",
          many ? "目录权限恢复后再处理仍无法读取的文件；多个 jar 同时被拒绝时，不要只重下载其中一个" : "只处理这一个模组文件即可，不要因为 Incompatible mods found! 就去删其它模组",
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
    if (e.accessConfigWrite) {
      return {
        fault: "Forge / NightConfig 写入游戏配置时权限不足",
        evidence: A([
          `最终 WritingException 的最深层为 ${e.accessErr || `AccessDeniedException: ${e.accessPath || "config/fml.toml"}`}`,
          "；写入路径是游戏实例的 config\\fml.toml，调用链在 NightConfig 的 ConfigWriter.write",
        ]).join(""),
        steps: [
          "关闭游戏和其它可能占用配置文件的程序，检查 config\\fml.toml 是否被设为只读",
          "把实例目录移到当前用户可写的位置，或修复该目录及 config 文件夹的写入权限",
          "不要用管理员权限覆盖整个磁盘的权限；只恢复游戏实例目录的正常写入权限后重试",
          "若使用同步/备份软件，临时排除游戏目录，确认没有其它进程锁定 fml.toml",
        ],
        notes: ["被拒绝的是 Forge 启动时写自身配置文件，不是启动器读取游戏文件；不要据此删除模组或重装游戏"],
      };
    }
    return {
      fault: space ? "磁盘空间不足" : "权限不足，启动器无法访问文件",
      evidence: A([
        e.accessPath ? `无法执行或写入 ${e.accessPath}` : "文件访问失败",
        e.accessErr ? `：${e.accessErr}` : "",
        e.accessBy ? `（${e.accessBy}时被拒绝）` : "",
        e.worldEntered ? "；游戏已经进入世界，这是运行中的文件访问失败" : "，游戏还没进入，不是模组抛出的异常",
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
          : e.worldEntered
            ? "游戏已经进入世界，这是运行中的文件访问被拒绝；不要把它描述成启动前故障"
            : "游戏还没进入就报这个错，是启动器写配置/读文件被系统拒绝，不是模组问题",
      ],
    };
  }

  if (e.type === "forge_bootstrap_module") {
    const reqJava = e.requiredJava;
    const detail = e.bootstrapError || e.finalEvidence?.raw || "java.lang.module.ResolutionException";
    return {
      fault: `启动早期模块解析失败（模块包冲突或模块缺失）${e.exitCode ? `，退出码 ${e.exitCode}` : ""}`,
      evidence: A([detail, e.bootstrapVersion ? `Bootstrap ${e.bootstrapVersion}` : "", e.instanceVersion ? `实例 ${e.instanceVersion}` : ""]).join("；"),
      steps: A([
        reqJava && e.javaVersion && !e.javaVersion.startsWith(String(reqJava))
          ? `当前是 Java ${e.javaVersion}，日志要求 Java ${reqJava} 及以上：在启动器里把 Java 换成 Java ${reqJava} 或更高再启动`
          : "",
        "在启动器中核对 Java 版本是否满足当前加载器要求，并确认运行时与 libraries 完整",
        "按 ResolutionException 的 Impacted Modules 更新或暂时移出日志点名的模组，核对它是否与 Mixin/ASM 库重复打包",
        "重新安装或修复当前加载器版本，确认 libraries 完整且没有混用其他实例文件",
        "用副本实例只改变一项后复验，并保留完整异常与模块清单",
      ]).filter(Boolean),
      notes: ["Bootstrap 只是启动入口，不是应删除的模组；这时还没加载 Minecraft 或业务模组，只有日志缺少具体模块时才需要进一步检查 Java 与加载器安装"],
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
    const modTxt = mod ? `模组 ${mod}${e.stVersion ? ` ${e.stVersion}` : ""}` : "";
    return {
      fault: `${modTxt ? `${modTxt} 的` : ""}服务端 tick 回调空指针（${where}）`,
      evidence: A([
        e.stLive ? "实时日志：服务端 tick 回调发生空指针" : "日志原文：Description: Exception in server tick loop",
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

  if (e.type === "launcher_native_registration") {
    return {
      fault: `原生注册无法找到 ${e.nativeRegistrationClass || "类"}，进程终止`,
      evidence: `Native registration unable to find class '${e.nativeRegistrationClass || ""}'; aborting...`,
      steps: [
        "更新启动器和当前渲染器插件到互相支持的版本后复测",
        "核对实例所选渲染器与设备架构；可用另一款受支持渲染器做对照，但不要仅凭渲染器名称断定根因",
        "保留从启动到非零退出码的完整日志，向启动器或渲染器维护者反馈该类注册失败",
      ],
      notes: ["日志只证明原生注册失败并终止进程；不能据此断言 Holy-GL4ES、某个光影模组或 Java 运行时损坏"],
    };
  }

  if (e.type === "lwjgl_version_mismatch") {
    return {
      fault: "实例的 LWJGL 版本与 Sodium 不兼容，游戏拒绝启动",
      evidence: A([
        "The game failed to start because the currently active LWJGL version is not compatible.",
        e.lwjglInstalled ? `；Installed version: ${e.lwjglInstalled}` : "",
        e.lwjglRequired ? `；Required version: ${e.lwjglRequired}` : "",
      ]).join(""),
      steps: A([
        "在启动器的版本/实例设置中把 LWJGL 调整为日志要求的版本后重启",
        e.lwjglInstalled && e.lwjglRequired ? `当前记录为 ${e.lwjglInstalled}，要求为 ${e.lwjglRequired}；不要只替换 mods 里的 jar` : "按当前 Minecraft 与 Sodium 要求选择 LWJGL，不要混用其它版本的库",
        "如果启动器没有对应选项，更新启动器和 Sodium 到互相支持的构建后再试",
      ]),
      notes: ["日志明确给出了 LWJGL 版本检查失败，最后的帮助链接不是日志截断，也不是 Java 运行时损坏"],
    };
  }

  if (e.type === "forge_patcher_empty") {
    return {
      fault: `Forge Patcher 读取 ${e.patcherClass || "原版类"} 时得到空 class data`,
      evidence: `Patcher expecting non-empty class data file for ${e.patcherClass || "原版类"}, but received empty`,
      steps: [
        "保留当前版本、Forge 和整合包信息，用启动器修复或重新安装该版本的原版 jar 与 Forge 库",
        "核对实例引用的原版 jar 完整且未被其它整合包或补丁文件替换；必要时重新下载同版本文件",
        "修复后重新启动；若仍复现，换用同 Minecraft 版本区间的另一 Forge 构建对照",
      ],
      notes: ["Patcher 在启动转换阶段拿不到有效 class data，日志说原版 jar 可能损坏；后续 ExitTrappedException 只是退出结果，与 shader 无关"],
    };
  }

  if (e.type === "model_atlases") {
    const mod = e.modelResource?.includes(":") ? e.modelResource.split(":")[0] : "";
    return {
      fault: `模型 ${e.modelResource || "（未提取到 ID）"} 同时引用了多个纹理图集`,
      evidence: A([e.modelError || "IllegalStateException: Multiple atlases used in model", e.modelResources?.length > 1 ? `；受影响模型：${e.modelResources.join("、")}` : ""]).join(""),
      steps: A([
        `定位 ${e.modelResource || "报错模型"} 的模型 JSON，检查 textures 是否同时引用了 items 与 blocks 等不同图集`,
        mod && mod !== "minecraft" ? `更新提供 ${mod} 的构建；若模型来自资源包，先更新或暂时停用该资源包对照` : "若模型来自资源包，先更新或暂时停用该资源包对照；本体模型不能被要求移除",
        "保留模型 ID 和完整错误反馈给模型或资源包作者，不要通过删除其它无关模组处理",
      ]),
      notes: ["这是模型定义引用了多个图集，不是缺少模型文件；日志没有证明某个渲染模组是根因"],
    };
  }

  if (e.type === "config_option_range") {
    return {
      fault: `配置项 ${e.optionName || "选项"} 的值 ${e.optionValue || ""} 超出允许范围`,
      evidence: `Error saving option ${e.optionName || ""}: Value ${e.optionValue || ""} outside of range [${e.optionRange || ""}]`,
      steps: [
        "退出游戏后备份该模组配置文件，把对应选项恢复到日志给出的允许范围内",
        "不要继续保存越界值；若配置由界面自动写回，更新提供该配置界面的模组后再试",
        "重启确认选项能正常保存，并保留原配置用于对照",
      ],
      notes: ["游戏已继续运行，这是配置值越界警告；日志没有证明它导致进程崩溃"],
    };
  }

  if (e.type === "registry_entry_mismatch") {
    return {
      fault: "注册表条目 ID 同步失败，游戏无法完成启动",
      evidence: A([e.finalEvidence?.raw || "One of more entry values did not copy to the correct id", e.missingClass ? `；日志还记录缺类 ${e.missingClass}` : ""]).join(""),
      steps: [
        "保留注册表同步失败前的完整日志，核对该 Minecraft 版本的客户端与 Forge 文件是否完整、是否混入其它版本的模组",
        "在测试副本中回退最近更新的模组，确认是否改变了注册表内容；不要直接修改存档中的数字 ID",
        "重新校验游戏本体和加载器后复测；仍失败时把日志中的 Expected/Got 与模组清单反馈给对应整合包维护者",
      ],
      notes: ["最终根因是注册表同步失败；日志中的缺类需要单独核对，不能把它当作这条同步错误的唯一原因"],
    };
  }

  if (e.type === "entity_model_recreation") {
    return {
      fault: "实体模型被反复创建，渲染层已停止继续加载对应模型",
      evidence: e.entityModelRaw || `model attempted creation more than 64 times {${e.entityModel || ""}}`,
      steps: [
        `更新提供 ${e.entityModel || "该实体模型"} 的模组及实体渲染相关组件到互相配套的构建`,
        "在测试副本中临时移出最近更新的实体模型/渲染模组对照，确认是哪一方重复创建模型",
        "保留完整实体模型日志和模组版本反馈维护者；不要通过删除存档或原版模型来绕过",
      ],
      notes: ["日志明确说渲染层已忽略继续创建；这是模型生命周期问题，不是账号、内存不足或普通缺文件"],
    };
  }

  if (e.type === "entity_reference_missing") {
    const raw = e.finalEvidence?.raw || "";
    return {
      fault: /Hanging entity/i.test(raw) ? "实体所在位置无效，实体数据未能正常加载" : "数据文件引用了不存在的实体类型",
      evidence: raw || `Could not find entity type ${e.entityReference || ""}`,
      steps: [
        "按日志中的实体位置或实体 ID 定位提供该实体的模组、数据包或存档数据；不要修改原版实体注册表来绕过",
        "更新对应提供方到与当前 Minecraft 匹配的构建；若来自存档或整合包数据，先在测试副本中对照加载",
        "保留完整资源重载日志和实体 ID，反馈给对应数据提供方核实引用",
      ],
      notes: ["日志没有证明这是配方语法、账号或内存问题；实体引用缺失可能使对应实体或方块无法加载"],
    };
  }

  if (e.type === "tag_reference_missing") {
    return {
      fault: `标签 ${e.tagId || "（未提取到 ID）"} 引用了不存在的条目`,
      evidence: `Couldn't load tag ${e.tagId || ""} as it is missing following references: ${e.tagMissing || ""}`,
      steps: [
        "检查日志点名的标签引用是否属于当前游戏版本；更新对应数据包或模组到匹配构建",
        "若来自整合包附带数据包，备份后停用最近修改的数据包做对照，确认缺失引用由谁提供",
        "不要凭空创建缺失注册项来绕过；应先确认提供该条目的模组或数据包版本",
      ],
      notes: ["标签加载失败会跳过对应标签，但日志表明游戏仍在运行；这不是账号、内存或显卡故障"],
    };
  }

  if (e.fdsanRaw) {
    return {
      fault: "Android fdsan 文件描述符所有权检查失败，进程以 exit 6 结束",
      evidence: A([e.fdsanRaw, `OpenJDK exited with code : ${e.exitCode ?? 6}`]).join("；"),
      steps: [
        "更新 FCL 与 Android 运行环境后复测，并保留完整 logcat 和游戏日志中的 fdsan 原文",
        "用干净的默认实例做对照，再逐项恢复渲染器、光影和模组，确认哪项改动会触发所有权错误",
        "日志中的 SDL、Vulkan 或渲染器加载记录只证明组件被加载，不能单独证明它们是根因",
      ],
      notes: ["这是 Android 原生文件描述符检查失败；没有证据把根因归给某个具体渲染器，也不应仅凭 exit 6 建议换渲染器"],
    };
  }

  if (e.type === "process_exit") {
    const code = String(e.exitCodeRaw || e.exitCode || "未知");
    if (e.cleanShutdown) {
      return {
        fault: "游戏已完成单人世界保存并正常停止",
        evidence: A([
          "日志记录了进入世界、玩家登出、Stopping server、Saving players / Saving worlds 与 Holder lookups applied",
          `；启动器最终记录退出码 ${code}，但同段没有崩溃报告或未捕获异常`,
        ]).join(""),
        steps: [
          "如果这是主动退出，无需修复；下次启动确认世界与玩家数据可正常加载",
          "若并非主动停止，保留同时刻启动器与系统日志，核对启动器是否另行结束进程；不要仅凭该退出码点名模组",
        ],
        notes: ["完整登出停服序列证明游戏已保存并停止；退出码本身不能覆盖这些正常收尾证据"],
      };
    }
    if (/^0xcfffffff$/i.test(code) && e.playedBeforeExit) {
      return {
        fault: `游戏已进入世界可游玩，但最后以非正常退出码 ${code} 结束`,
        evidence: A([
          "日志记录了 logged in with entity id / 加入了游戏，说明至少完成过一次进入世界；",
          `最后输出：Process exited with status: exit code: ${code}`,
          "；最后登录之后没有对应的正常关服或 Stopping! 收尾记录",
        ]).join(""),
        steps: [
          "先确认退出前正在进行的操作，以及是否由启动器、系统或设备省电策略结束进程",
          "保留从最后一次登录到退出之间的完整日志，检查同一时间是否还有崩溃报告或 hs_err 文件",
          "更新启动器后做对照；若只在特定操作或整合包中复现，再用备份实例逐个排查最近改动",
          "不要因为日志只显示退出码就点名某个模组；当前没有足够证据确定退出根因",
        ],
        notes: ["可游玩事实与非正常退出同时成立；早期 401、Vulkan 警告不能单独解释最终退出"],
      };
    }
    // 0xc0000005 = Windows 访问违例：JVM 原生崩溃，日志里常来不及写异常栈，多半对应 hs_err / crash-report
    const isWinAV = /^0xc0000005$/i.test(code);
    const isControlExit = /^0xc000013a$/i.test(code);
    if (isControlExit) {
      return {
        fault: `进程被结束（退出码 ${code}，STATUS_CONTROL_C_EXIT），结束原因未明`,
        evidence: A([`进程以退出码 ${code} 结束`, e.stage ? `，日志末尾停在 "${e.stage}"` : "", "；日志没有记录足以确认根因的异常栈"]).join(""),
        steps: [
          "核对退出前是否手动停止游戏、关闭启动器或由系统结束进程；该退出码本身不是 Java 崩溃证据",
          "检查同一时间是否生成崩溃报告或 hs_err 文件；若有，按其中的直接异常和调用帧继续定位",
          "若并非主动停止，保留完整启动日志和退出前最后阶段，向启动器维护者反馈",
        ],
        notes: ["不能仅凭 STATUS_CONTROL_C_EXIT 断定游戏异常崩溃或点名故障模组"],
      };
    }
    // SIGTERM(143) / SIGINT(130)：Linux / macOS 上关闭游戏窗口、启动器点“停止”都会让进程收到这个信号；
    // 日志里没有崩溃证据时，这不是崩溃
    const isSignalStop = (code === "143" || code === "130") && !isWinAV && e.exitSignalStop !== false;
    if (isSignalStop) {
      return {
        fault: `游戏进程被主动结束（退出码 ${code}，对应 SIGTERM / SIGINT），日志里没有崩溃异常`,
        evidence: A([
          `进程以退出码 ${e.exitCodeRaw} 结束（Linux/macOS 下 143 = 收到 SIGTERM，130 = 收到 SIGINT）`,
          e.stage ? `，日志末尾停在 "${e.stage}"` : (getFact(e, "logHasLatestLog", false) ? "（latest.log 末尾）" : "（日志末尾）"),
          "，这是关闭窗口 / 启动器停止进程时系统发出的正常终止信号，不是崩溃",
        ]).join(""),
        steps: A([
          "确认这次是不是自己关掉了游戏窗口，或在启动器里点了“停止”；如果是，可以直接忽略",
          "启动游戏后先别急着关：日志停在主界面附近就说明游戏已经正常加载完成",
          `如果反复出现退出码 ${code} 且不是你主动关闭的，检查启动器是否在后台自动更新、或者杀毒软件/系统把游戏进程结束了`,
          getFact(e, "logHasCrashReports", false)
            ? "仍然异常时再去找同一时间的 crash-reports 和 hs_err 文件；没有这两个文件就基本可以确认不是崩溃"
            : "仍然异常时再去找同一时间的崩溃报告和 hs_err 文件；没有这两个文件就基本可以确认不是崩溃",
        ]),
        notes: A([
          "143 = SIGTERM，130 = SIGINT：都是进程被要求正常退出的信号，常见于点关闭按钮",
          "这个退出码和日志最后一行都不能单独说明有故障；没有崩溃报告就不需要排查模组",
        ]),
      };
    }
    if (e.shaderWarnings?.length) {
      return {
        fault: `游戏以原生退出码 ${code} 结束，当前日志未确认崩溃根因`,
        evidence: `进程以退出码 ${e.exitCodeRaw} 结束；此前 Iris 警告 Unknown variable: ${e.shaderWarnings.join("、")}，但没有对应的致命异常栈`,
        steps: [
          "先检查同一时间是否保存了 JVM 崩溃记录或 hs_err 文件，并按其中的原生帧定位实际崩溃",
          "记录该退出是否稳定复现，并核对是否刚更换光影包、渲染器或图形驱动",
          "Unknown variable 是光影变量解析警告，不能仅据此断言它导致原生退出；如需排除，可在测试副本中临时换回默认光影",
          "若没有 JVM 或原生崩溃记录，保留完整日志和退出码向整合包维护者反馈，不要只修改日志中的变量名",
        ],
        notes: ["这里把可观测警告与未确定的原生退出原因分开；没有证据证明删去光影就能解决退出"],
      };
    }
    if (e.logPhase === "resource") {
      return {
        fault: `资源加载阶段进程异常退出（退出码 ${code}），根因未知`,
        evidence: A([`进程以退出码 ${code} 结束`, e.lastStage || e.stage ? `，日志末尾停在 "${e.lastStage || e.stage}"` : "", "；已进入资源加载阶段，但日志没有记录足以确认根因的异常栈"]).join(""),
        steps: [
          "先保留完整日志，并检查同一时间是否生成崩溃报告或原生错误报告；有报告时以最终异常栈为准",
          "核对退出前正在加载的资源包、模组与光影组合；在备份实例中做单项对照，不能仅凭最后一行归因",
          "更新启动器与显卡驱动后复验；仍无报告时反馈完整日志和退出码",
        ],
        notes: ["资源加载记录只说明终止阶段，不能证明某个模组或资源文件就是根因"],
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
        ? `日志最后打印的是 ${e.exitModJar} 的输出（"${e.stage || ""}"），随后进程以退出码 ${code} 结束；它只是定位退出阶段的线索，不能据此认定根因`
        : "",
      getFact(e, "logHasCrashReports", false)
        ? "先检查同一时间生成的 crash-reports 和 hs_err 文件；如果有，按报告中的异常栈定位根因"
        : "先检查同一时间生成的崩溃报告和 hs_err 文件；如果有，按报告中的异常栈定位根因",
      `退出码 ${code} 本身不能指出故障组件；核对启动器完整日志中退出前的最后阶段及 JVM 崩溃记录`,
      "确认启动器使用的 Java 路径、系统架构和运行时文件完整且来自同一套安装",
      e.exitModJar ? `若完整日志和崩溃报告仍无结论，可在备份实例中单独移出 ${e.exitModJar} 做对照，不要同时改动其它组件` : "",
      getFact(e, "logHasLatestLog", false)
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
            : "游戏进程异常退出（日志未记录最终 Java 异常）",
      evidence: A([
        `进程以退出码 ${e.exitCodeRaw} 结束`,
        e.exitAfterStop ? "，但日志末尾是正常关服序列（玩家断开 → 关闭服务器 → 存档 → 卸载维度），游戏本身已经正常结束，进程随后被启动器/系统结束" : "",
        e.stage ? `，日志末尾停在 "${e.stage}"` : (getFact(e, "logHasLatestLog", false) ? "（latest.log 末尾）" : "（日志末尾）"),
        e.exitModJar ? `；这一行是 ${e.exitModJar} 打印的，之后没有更多日志` : "",
        e.exitAfterStop ? "" : "，日志没有记录足以确认根因的异常栈",
      ]).join(""),
      steps: isWinAV
        ? A([
          "0xc0000005 是 Windows 的“访问违例”，等于 Java 进程在原生代码里崩了；先去崩溃报告目录和实例目录找同一时间的 hs_err 文件或崩溃报告，按里面的 Problematic frame 定位",
          "没有 hs_err 的话，先在启动器里把额外 JVM 参数恢复默认、把渲染器换成另一个（或关闭光影）再启动一次",
          "更新显卡驱动，并关掉内存超频（XMP）/CPU 超频后再试",
          e.exitModJar ? `日志最后阶段有 ${e.exitModJar} 的输出，但它只是最后打印的；若崩溃报告仍不能定位，再把它作为单项对照候选` : "如果每次都崩在同一位置，再二分排查 mods（先移出一半，看能否进主菜单）",
          getFact(e, "logHasLatestLog", false)
            ? "如果仍然复现，把完整的 latest.log、退出码和 hs_err（若有）一起反馈"
            : "如果仍然复现，把完整的启动日志、退出码和 hs_err（若有）一起反馈",
        ])
        : steps,
      notes: A([
        isWinAV ? "0xc0000005 是 Windows 原生访问违例，不是普通的 Java 异常；日志可能来不及写出崩溃栈，要以 hs_err 和崩溃报告为准" : "",
        e.exitAfterStop ? "日志里已经正常关服，所以这不是模组或游戏崩溃；退出码只是进程结束方式，不代表涉及模组出了问题" : "",
        !isWinAV && !e.exitAfterStop ? "退出码和日志最后一行都不能单独确认根因" : "",
        !isWinAV && e.exitModJar ? "只说明“最后输出的是它”，不等于已确认就是它导致退出；单项对照结果也只能作为线索" : "",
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

  if (e.type === "auth_unavailable") {
    return {
      fault: "Minecraft 认证服务发现失败，服务当前不可用",
      evidence: A([
        e.authError ? `日志出现 ${e.authError}` : "日志报告 Services are unavailable",
        e.authService ? `；服务发现地址：${e.authService}` : "",
        "；这不是 HTTP 401，日志没有报告账号凭据被拒绝",
      ]).join(""),
      steps: [
        "检查网络、DNS 和代理设置，确认 Minecraft 认证服务当前可访问",
        "等待服务恢复后重启游戏；不要仅因这条警告重新下载全部模组",
        "若单人或离线游戏随后仍能正常运行，这项后台服务失败不构成最终崩溃根因",
      ],
      notes: ["服务发现超时或服务不可用不能等同于账号凭据 401；日志没有提供 401 状态码"],
    };
  }

  if (e.type === "auth_warning") {
    return {
      fault: "Realms 后台认证失败（令牌解析错误）",
      evidence: e.authHas401
        ? "Could not authorize you against Realms server；Failed to parse into SignedJWT；同一日志另有明确的 HTTP 401 未授权响应"
        : "Could not authorize you against Realms server；Failed to parse into SignedJWT；日志没有给出 HTTP 401 状态码",
      steps: [
        "退出启动器账号后重新登录，刷新账号令牌",
        "核对设备系统时间、DNS 与代理，然后重新打开 Realms 好友列表",
        "若单人游戏正常，可暂时只玩单人；再次失败时保留完整日志并核对皮肤站或认证服务状态",
      ],
      notes: [e.authHas401
        ? "这是启动后的认证功能警告，不是已证实的游戏崩溃根因；401 与令牌解析失败是同一认证链中的不同证据，应分别保留"
        : "这是启动后的认证功能警告，不是已证实的游戏崩溃根因；不能把令牌解析失败改写成 HTTP 401"],
    };
  }

  if (e.type === "auth_401") {
    // 保留 path=/player/attributes 这类相对接口路径，但不把启动参数里的本地 Java 可执行文件当接口。
    const rawAuthPath = String(e.authPath || "").trim();
    const localRuntimePath = /(?:^|\/)(?:jre|jdk|java|bin)(?:\/|$)|\.(?:exe|jar|so)$/i.test(rawAuthPath);
    const authEndpoint = !localRuntimePath && (/^https?:\/\//i.test(rawAuthPath) || /^\/[\w.-]+(?:\/[\w.~!$&'()*+,;=:@%?-]+)*\/?$/.test(rawAuthPath)) ? rawAuthPath : "";
    return {
      fault: "账号认证失败（HTTP 401）",
      evidence: A([
        e.authError ? `日志出现 ${e.authError}` : "日志出现 401 未授权",
        authEndpoint ? `，请求接口 ${authEndpoint}` : "",
        "（HTTP 401 未授权）",
        e.signedJwt ? "；Realms 随后报 Failed to parse into SignedJWT" : "",
      ]).join(""),
      steps: [
        "退出启动器账号后重新登录，刷新正版令牌",
        "外置登录（皮肤站 / 第三方登录）检查皮肤站是否可访问、令牌是否过期",
        "刷新后仍 401，就换启动器内置账号登录，确认令牌不是被其它设备挤掉",
        "核对设备系统时间、DNS 和代理；认证请求返回 401 时不要只重启游戏",
      ],
      notes: [
        e.launchState === "normal"
          ? "启动状态正常，但认证请求仍返回 401；Realms、皮肤和联网功能可能不可用。只玩单人/局域网可暂时忽略，联网功能仍需重新登录，不能当成完全无故障"
          : "认证请求返回 401，但日志未确认游戏已正常启动；先按账号与认证服务排查，不能据此断言只是可忽略的警告",
      ],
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

  if (e.type === "linkage" && e.libraryConflict === 'oshi') {
    return {
      fault: 'OSHI 与 Minecraft 的系统报告接口不兼容',
      evidence: e.finalEvidence?.raw || 'oshi.util.tuples.Pair does not implement java.util.Collection',
      steps: [
        '核对 Minecraft 与 OSHI 的版本配套，优先更新启动器或整合包提供的 OSHI 库',
        '备份后回退最近替换的 OSHI/Minecraft 运行库，不要混用不同版本的 jar',
        '保留 SystemReport 与 oshi-core 调用栈反馈整合包维护者；401 认证错误应另行处理',
      ],
      notes: ['二进制接口不匹配发生在系统报告/崩溃报告初始化，不是账号认证失败'],
    };
  }

  if (e.type === "api_mismatch") {
    if (e.apiDep === 'sodium' && e.apiCaller === 'iris' && /^net\.caffeinemc\.mods\.sodium\./.test(e.apiClass || '')) {
      return {
        fault: "Iris 调用了当前环境缺失的 Sodium API",
        evidence: A([
          e.finalEvidence?.raw || `ClassNotFoundException: ${e.apiClass}`,
          `；调用帧位于 Iris 的 ${e.apiHost || 'SystemReport'}${e.apiMethod ? `.${e.apiMethod}` : ''}，缺失类属于 Sodium，但模组列表没有可提供该类的 Sodium 构建`,
        ]).join(""),
        steps: [
          "安装或更新与当前 Minecraft、加载器和 Iris 配套的 Sodium；确认其包含 net.caffeinemc.mods.sodium.api.vertex.serializer.VertexSerializer",
          "如果已装 Sodium，先核对 Iris 所需的 Sodium 版本并更新两者，避免只更新其中一方",
          "Iris 的变换调用帧不是 Sodium 本体；不要把它归因为 NeoForge 缺类，也不要把 net 当成需要安装的模组",
          "日志没有证明应删除世界存档；该失败发生在运行时的系统信息收集路径",
        ],
        notes: ["缺类命名空间明确属于 Sodium；Iris 是已确认调用方，NeoForge 不是该 API 的提供方"],
      };
    }
    if (e.apiCaller && e.apiCaller === e.apiDep) {
      return {
        fault: `${e.apiDep} 的自身兼容类在最终启动链中缺失`,
        evidence: e.finalEvidence?.raw || `ClassNotFoundException: ${e.apiClass}`,
        steps: [
          `重新下载或更新 ${e.apiDep} 与当前 Minecraft、加载器匹配的完整构建，确认 jar 中包含 ${e.apiClass}`,
          `备份后临时移出 ${e.apiDep} 验证，排除旧版残留或多个版本同时安装`,
          "不要把被变换的 minecraft Main 当成缺类提供方，也不要通过重装游戏核心来补这个模组类",
        ],
        notes: ["缺失类位于该模组自身命名空间；Main.main 只是兼容层变换后的外层调用帧"],
      };
    }
    return {
      fault: e.fabricApiComponentOnly ? `${e.apiCaller} 所需的 Fabric API 类无法加载` : e.apiDepUnknown ? `${e.apiCaller} 引用的 API 类无法加载` : `${e.apiCaller} 与 ${e.apiDep} 的 API 不兼容`,
      evidence: A([
        e.apiClasses && e.apiClasses.length > 1
          ? `${e.apiCallers.join("、")} 分别引用了当前运行环境无法加载的 API 类：${e.apiClasses.join("、")}`
          : `${e.apiCaller} 的 ${e.apiHost || "兼容层"}${e.apiMethod ? `.${e.apiMethod}` : ""} 引用了 ${e.apiDepInferred ? "Fabric 网络 API" : e.apiDep} 的 API 类 ${e.apiClass}`,
        e.apiDepUnknown
          ? `，当前运行环境无法加载该类；日志没有证明该类由 NeoForge 提供`
          : `，日志记录该 API 类加载失败`,
        e.fabricApiComponentOnly
          ? `；日志只列出 Forgified Fabric API 的组成模块 ${e.fabricApiListedDep || e.apiDep}${e.apiDepVersion ? ` ${e.apiDepVersion}` : ""}，不能把它当作完整 Fabric API 版本，也不能仅凭此断言缺失类所属模块的版本不匹配`
          : "",
      ]).join(""),
      steps: A([
        e.fabricApiComponentOnly
          ? `安装或更新与当前 NeoForge、Minecraft 配套的 Forgified Fabric API，并核对 ${e.apiCaller} 发布页要求的 API 版本`
          : e.apiDepUnknown
            ? `核对 ${e.apiCaller} 发布页要求的 API 提供方，安装或更新 ${e.apiClass} 所属的模组；日志没有证明 NeoForge 或 Minecraft 提供这个类`
            : `把 ${e.apiCaller} 和 ${e.apiDep} 更新到互相匹配的版本，${e.apiCaller} 的兼容层通常只认特定 ${e.apiDep} 版本`,
        e.apiDepUnknown
          ? `按 ${e.apiClass} 的包命名空间查找提供方，不要通过升级 NeoForge 来尝试补类；同时核对 ${e.apiCaller} 的兼容构建`
          : `在 ${e.apiCaller} 的发布页核对对 ${e.apiDep} 的版本要求；选择同时支持当前 Minecraft、模组加载器和该依赖版本的文件`,
        `不需要该兼容功能时可以临时移除 ${e.apiCaller} 验证；不要删除无关的加载器文件`,
      ]),
      notes: ["这是兼容代码引用了运行环境中无法加载的 API 类，不是缺 Java 库或内存问题"],
    };
  }

  if (e.type === "illegal_access") {
    const caller = e.modId || e.caller || e.illegalAccessClass || "报错模组";
    const owner = e.illegalAccessOwner || e.missingClass || "目标类所属组件";
    const other = e.illegalAccessOther || owner;
    const method = e.missingMethod || e.illegalAccessMethod || "相关方法";
    return {
      fault: `${caller} 访问 ${other} 的方式不兼容（IllegalAccessError）`,
      evidence: A([
        `IllegalAccessError：${e.illegalAccessClass || caller} 无法按当前声明访问 ${other} 的${method}`,
        e.illegalAccessClass ? `；直接调用类 ${e.illegalAccessClass}` : "",
        e.illegalAccessDetail ? `；${e.illegalAccessDetail}` : "",
        "；这是方法或字段的访问权限 / API 声明不匹配，日志没有证明目标类缺失",
      ]).join(""),
      steps: [
        `先更新 ${caller}，并核对它与 ${other} 的发布页兼容说明，选择明确互相支持的构建`,
        `若更新后仍复现，备份并临时移出 ${caller} 做单项对照；不要删除 ${other} 本体或游戏核心文件`,
        "保留 IllegalAccessError 的完整方法签名和调用栈，反馈给这两个组件的维护者",
      ],
      notes: ["调用帧中的类加载器只说明加载环境，不能当作模组归属；应按异常点名的调用类与目标类核对版本"],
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
        `${e.missingClassError || "ClassNotFoundException"}：找不到 ${e.missingClass || "加载器启动入口"}；这是加载器自己的入口类，不是涉及模组的前置依赖`,
        e.loaderModuleMissing
          ? `；启动参数里模块路径指向了 ${e.loaderModuleJar || e.loaderModuleMissing}，但 JVM 报 Unknown module: ${e.loaderModuleMissing}，模块未被 JVM 识别`
          : "",
        e.loaderJre ? `；实例使用的是 FCL 自带的 ${e.loaderJre}` : "",
        e.exitCode ? `；进程以退出码 ${e.exitCode} 结束` : "",
      ]).join(""),
      steps: A([
        `在启动器中校验或重新安装当前实例的 ${e.loaderName || "当前加载器"} 版本及其 libraries 文件${e.loaderModuleJar ? `（重点核对 libraries/cpw/mods/bootstraplauncher/ 下的 ${e.loaderModuleJar} 完整性、模块描述与启动参数中的模块路径）` : ""}`,
        "确认 Minecraft 版本、加载器版本和实例目录来自同一次安装，没有混用其他实例的版本文件",
        "如果重新安装后仍缺类，删除该实例损坏的加载器安装并由启动器重新生成；不要把加载器 jar 放进 mods",
        "保留完整启动日志和加载器版本号，以便区分启动器下载失败与实例文件损坏",
      ]),
      notes: [
        getFact(e, "logHasKnot", false)
          ? "缺失的是加载器自己的启动入口类，说明游戏本体或启动器安装不完整"
          : "缺的是加载器自己的启动入口类，说明游戏本体或启动器安装不完整，不是模组前置",
      ],
    };
  }
  if (e.type === "mapping_missing_class") {
    return {
      fault: `${e.mappingMod || "入口模组"} 的映射与游戏版本不匹配（缺少 ${e.missingClass}）`,
      evidence: `Could not execute entrypoint stage 'client' due to errors, provided by '${e.mappingMod || "涉及模组"}' at '${e.mappingEntry || "入口类"}'；Caused by: NoClassDefFoundError: ${e.missingClass}`,
      steps: [
        `把 ${e.mappingMod || "该模组"} 更新到明确支持当前 Minecraft 和加载器的构建，不要只补一个同名类`,
        "核对模组发布页的映射/重映射要求，使用与当前游戏版本对应的完整 jar",
        "早期 isxander 可选目标探测警告不是最终根因，不需要据此安装 isxander",
        "仍失败时用完整入口异常和模组版本向作者反馈，确认该版本是否支持当前游戏",
      ],
      notes: ["最终入口异常缺少映射后的游戏类，不是普通的可选前置探测失败"],
    };
  }

  if (e.type === "mod_construct_failed") {
    const mods = e.constructMods || [];
    return {
      fault: `${mods.map((x) => x.id).join("、")} 在模组构造阶段发生字节码转换失败`,
      evidence: `Failed to complete lifecycle event CONSTRUCT；${mods.map((x) => `Failed to create mod instance. ModID: ${x.id}, class ${x.className}`).join("；")}；对应异常栈为 IllegalArgumentException → org.objectweb.asm.ClassReader.<init>`,
      steps: [
        `重新下载与当前 Minecraft / Forge 配套的 ${mods.map((x) => x.id).join("、")} 完整 jar，排除残缺包、错误游戏版本或被重复打包的构建`,
        "核对实例 Java 与这些模组发布要求一致；若刚换过 Java，先换回该整合包要求的运行时再试",
        `若仍停在同一个 ClassReader 栈，分别暂时移出 ${mods.map((x) => x.id).join("、")} 做对照，确认是哪一个构建无法转换`,
        ...(e.constructPackWarning ? ["资源包缺少 pack_format 等警告需另行处理，但不能替代这里的模组构造失败"] : []),
      ],
      notes: ["失败发生在 Forge 构造模组实例的字节码转换阶段，不是 TOML 键名、引号或配置文件语法问题"],
    };
  }

  if (e.type === "dependency_version_parse") {
    const jars = e.incompatibleJars || [];
    return {
      fault: `${e.versionOwnerJar || "模组"} 的依赖版本元数据无效，加载器排序模组时崩溃`,
      evidence: A([
        e.versionOwnerJar ? `最终崩溃：ComparableVersion.parseVersion 空指针；Mod List 中 ${e.versionOwnerJar} 的版本为 null` : "最终崩溃：ComparableVersion.parseVersion 空指针",
        e.dependencyJar ? `；日志同时报告 ${e.dependencyJar} 的 Unable to parse dependency string` : "",
        e.asmParseFailure ? "；ASM ClassReader 也报告 Invalid class file" : "",
        jars.length ? `；实例还包含其它加载器构建 ${jars.join("、")}` : "",
      ]).join(""),
      steps: A([
        jars.length ? `移出与当前 Minecraft/${loadersLabel(e)} 不匹配的构建 ${jars.join("、")}，换用当前游戏版本对应的 ${loadersLabel(e)} 构建` : "核对 mods 中的加载器与 Minecraft 版本，移出其它加载器构建",
        e.versionOwnerJar ? `修复或更换 ${e.versionOwnerJar}，修正 jar 内无法解析的依赖声明并核对当前 ${loadersLabel(e)} 环境后重新解析` : "修复无法解析的依赖声明后重新解析",
        "不要删除或重新下载异常类名；应处理实际 jar 与其元数据",
        e.asmParseFailure ? "同时用与当前 Java/Forge 匹配的构建排除 class 版本不兼容，不要只把扫描警告当作 jar 损坏" : "",
      ]),
    };
  }

  if (e.type === "kotlin_linkage") {
    return {
      fault: `${e.modId || "入口模组"} 的 Kotlin 字节码与当前 Kotlin 运行时不兼容`,
      evidence: `Could not execute entrypoint stage 'client', provided by '${e.modId || "入口模组"}'；Caused by: NoSuchMethodError: 'java.lang.Object[] kotlin.jvm.internal.CallableReference.getBoundContextArguments()'`,
      steps: [
        `核对 ${e.modId || "该模组"} 与 Fabric Language Kotlin 的版本组合，优先更换发布页明确配套的构建，避免混用不同 Kotlin 标准库`,
        `备份后临时移出 ${e.modId || "该模组"} 验证启动；若其它模组也调用同一缺失方法，需成套调整 Kotlin 运行时而非只移除一个附属模组`,
        "日志里的 Sodium 等可选类加载警告另行核对，但不能取代这次 Kotlin 链接错误修复",
        "仍失败时保留最终入口异常栈、Kotlin 与 Fabric Loader 版本反馈维护者",
      ],
    };
  }

  if (e.type === "model_version_unsupported") {
    return {
      fault: `${e.modName || e.modId || "模组"} 无法加载模型资源 ${e.modelFile}（geometry JSON 版本不受支持）`,
      evidence: `GeckoLibException: ${e.modelFile}: Error loading model file；Caused by: IllegalArgumentException: Unsupported geometry json version. Supported versions: ${e.modelSupportedVersion}`,
      steps: [
        `更新 ${e.modName || e.modId || "GeckoLib"} 到支持该 geometry JSON 版本的构建，或把 ${e.modelFile} 换成当前版本支持的模型资源`,
        `核对模型资源所属模组与 GeckoLib 的版本是否配套；不要只修改 JSON 版本号来绕过格式校验`,
        `备份后临时移出模型资源所属模组做单项对照；早期声音库或 JNA/libc 警告不是这次模型加载失败的原因`,
        "仍失败时保留完整模型资源、GeckoLib 版本和最终异常栈反馈维护者",
      ],
    };
  }

  if (e.type === "render_mod_incompatible") {
    const offender = e.runtimeMod || e.renderCompatClass || "渲染模组";
    const required = e.renderCompatRequiredMod || "目标渲染模组";
    return {
      fault: `${offender} 的渲染类未实现 ${required} 要求的接口，导致渲染崩溃`,
      evidence: e.renderCompatMessage,
      steps: [
        `把 ${offender} 和 ${required} 更新到互相兼容、且匹配当前 Minecraft 的构建；问题类是 ${e.renderCompatClass}，缺少接口 ${e.renderCompatInterface}`,
        `若暂时没有兼容构建，备份后临时移出 ${offender} 或 ${required} 其中一方做单项对照，不要同时保留当前冲突组合`,
        "修复后重新进入世界验证粒子与渲染路径；仍失败时保留最终崩溃报告和完整模组清单反馈维护者",
      ],
    };
  }

  if (e.type === "jvm_agent_incompatible") {
    return {
      fault: "Java 代理（Cacio）与当前 JDK 内部 API 不兼容",
      evidence: `${e.finalEvidence?.raw || `ClassNotFoundException: ${e.jvmAgentClass || "sun/java2d/SurfaceManagerFactory"}`}；调用方为 Cacio CTCJavaAgent，发生在 -javaagent 的 premain 阶段`,
      steps: [
        "更新启动器及其 Cacio/AWT 兼容组件到明确支持当前 Java 运行时的版本",
        "备份启动参数后，移除日志中不兼容的 Cacio -javaagent 做对照；若启动器自动管理该参数，应关闭对应 Cacio 兼容功能而不是手动改游戏模组",
        "核对启动器附带的 Java、Cacio agent 与共享库是否成套；不要从其它 JDK 单独复制内部类",
        "保留 premain 完整异常栈和启动器版本反馈维护者",
      ],
      notes: ["缺失的是 JDK 内部类，不是游戏模组前置；不能靠补一个 jar 或删除业务模组修复"],
    };
  }

  if (e.type === "missing_class" || e.mixinAttachMissing) {
    if (e.guiFactoryMod) {
      return {
        fault: `${e.guiFactoryMod} 的 GUI 工厂类缺失，客户端启动被阻塞`,
        evidence: `A critical error occurred instantiating the gui factory for mod ${e.guiFactoryMod}；ClassNotFoundException: ${e.missingClass}`,
        steps: [
          `重新下载或更新 ${e.guiFactoryMod} 与当前 Minecraft、加载器匹配的完整 jar，确认包含 ${e.missingClass}`,
          `备份后临时移出 ${e.guiFactoryMod} 做对照，排除旧版文件残留或只更新了部分文件`,
          "后续 LaunchClassLoader 的 NPE 是同类加载失败包装；早期 ASM module-info 警告不能替代这个 GUI 工厂错误",
        ],
        notes: ["这是 GUI 工厂创建阻塞，不是已进世界后的运行时崩溃；日志后面的本地服务器登录不代表客户端已启动"],
      };
    }
    if (/^org\.lwjgl\.sdl\.SDL(?:Platform)?$/i.test(e.missingClass || "")) {
      return {
        fault: "LWJGL 的 SDL 接口在当前运行时不完整",
        evidence: e.finalEvidence?.raw || `ClassNotFoundException: ${e.missingClass}`,
        steps: [
          "更新启动器及其 LWJGL 运行时，确保 lwjgl-sdl 与当前 Minecraft、Java 和渲染后端配套",
          "清理启动器中该版本的 LWJGL/natives 缓存后让启动器重新下载完整运行库",
          "不要通过删除业务模组或单独补一个同名 jar 修复；这是窗口后端运行库缺类",
        ],
        notes: ["最终报告点名 SDL/SDLPlatform 缺类；应修复 LWJGL 窗口后端，早期其它缺类不能覆盖这个最终原因"],
      };
    }
    if (/^(?:org\.objectweb\.asm|com\.google\.common|java\.|jdk\.)/i.test(e.missingCallerClass || "") && /^(?:NoClassDefFoundError|ClassNotFoundException)$/.test(e.finalEvidence?.exception || "")) {
      return {
        fault: `最终类加载缺少 ${e.missingClass}，深层 ASM 异常不是独立模组根因`,
        evidence: e.finalEvidence.raw,
        steps: [
          `核对 Xaero 系列构建是否完整且互相配套，确认运行时能找到 ${e.missingClass.replace(/^L/, "")}`,
          "备份后重新下载同一版本的 WorldMap、Minimap 及所需库，校验 jar 完整性，避免只补一个同名文件",
          "用测试副本复验启动；日志未证明具体哪个 jar 缺失时，不要仅凭 objectweb.asm 包名安装模组",
        ],
        notes: ["主链是 NoClassDefFoundError → ClassNotFoundException；objectweb.asm 是公共 ASM 库，不是模组归属"],
      };
    }
    if (e.finalOwnClassMod) {
      return {
        fault: `${e.finalOwnClassMod} 的自身类在最终启动链中缺失`,
        evidence: `${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}；最终调用链定位到 ${e.finalOwnClassMod}${e.finalOwnClassJar ? `（${e.finalOwnClassJar}）` : ""}`,
        steps: [
          `重新下载或更新 ${e.finalOwnClassMod} 与当前 Minecraft、加载器匹配的完整构建，确认它自身包含 ${e.missingClass}`,
          `备份后临时移出 ${e.finalOwnClassMod} 验证启动，排除多个版本 jar 同时残留`,
          "日志前面的其它前置缺失要单独核对，但不能取代这次最终缺类修复",
          "仍失败时保留最终异常栈和完整模组清单反馈维护者",
        ],
        notes: ["最终实时缺类优先于更早的前置校验记录；不能据早期缺前置断言两者都是本次并发致命原因"],
      };
    }
    if (e.mixinAttachMissing) {
      const targetMod = e.missingClassOwner || e.missingMod || e.missingClass.match(/\.mods\.([\w-]+)\./i)?.[1] || "";
      return {
        fault: `${e.modId || "Mixin 所属模组"} 的 Mixin attach 缺类（${targetMod ? `${targetMod} 的 ` : ""}${e.missingClass.split(".").pop()}）`,
        evidence: `MixinPreProcessorException: Attach error for ${e.mixinConfig}:${e.mixinName} from mod ${e.modId}；最终 Caused by: ClassNotFoundException: ${e.missingClass}`,
        steps: [
          `核对 ${e.modId || "该兼容补丁"} 与它注入的模组版本；日志中的 Mixin 引用了不存在的 ${e.missingClass}`,
          `把 ${e.modId || "该补丁"} 更新到与当前 ${targetMod || "目标组件"} 版本配套的构建，或临时移出它验证启动`,
          "若它本应依赖被注入模组，成套安装相互兼容的版本；不要只修改 Mixin 配置名",
          "保留最终 attach 异常和完整模组清单反馈维护者",
        ],
        notes: ["早期另一模组的 remappable @Shadow 错误不是这次最终终止启动的根因；修复对象应以最终 attach 缺类为准"],
      };
    }
    if (e.runtimeMissingMod) {
      return {
        fault: `${e.runtimeMissingMod} 运行时缺少 Kotlin 标准库类（${e.missingClass}）`,
        evidence: `Encountered an unexpected exception；NoClassDefFoundError: ${e.missingClass}；真实调用帧 ${e.missingCallerClass}；Caused by: ClassNotFoundException: ${e.missingClass.replace(/\//g, ".")}`,
        steps: [
          `核对 ${e.runtimeMissingMod} 与整合包要求的 Kotlin 标准库版本，重新安装或修复配套的 Kotlin 运行库，不要只换一个同名 jar`,
          `把 ${e.runtimeMissingMod} 换成与当前 Minecraft、加载器和 Kotlin 组合兼容的完整构建`,
          e.runtimeMissingInWorld ? "重新进入世界验证" : "重新启动并验证服务器",
          `若仍缺同一个类，保留这段服务器异常栈和整合包版本清单反馈给维护者`,
        ],
        notes: [e.runtimeMissingInWorld
          ? "玩家已进入世界，随后服务器实时抛错；缺类调用方来自真实栈，不是根据 Suspected Mods 猜测"
          : "缺类调用方来自真实异常栈，不是根据 Suspected Mods 猜测"],
      };
    }
    if (e.missingClassChain) {
      const caller = e.missingCallerClass || e.missingCallerMod || "调用方";
      return {
        fault: `${caller.split(".").slice(0, 3).join(".")} 加载补丁类失败，深层原因是 LLibrary 类缺失`,
        evidence: A([
          `NoClassDefFoundError: ${e.missingClass}`,
          `；直接调用方：${caller}`,
          `；Caused by: ${e.missingClassChain}`,
        ]).join(""),
        steps: [
          "核对 Ice and Fire 与 LLibrary 的发布兼容组合，确认两者都支持当前 Minecraft 和加载器",
          "重新下载 Ice and Fire 的完整 jar，排除缺少自身补丁类的残缺包",
          "安装或更新与 Ice and Fire 配套的 LLibrary；不要只补深层类而忽略直接调用方",
          "主线程重启动已经失败，不要把它当成可忽略的后台警告",
        ],
        notes: ["直接缺类调用方属于 Ice and Fire，最深 Caused by 才指向 LLibrary；两段证据不能互相替代"],
      };
    }
    if (e.missingCallerMod === "fwa" && /entityculling/i.test(e.missingCallerClass || "") && /entityculling/i.test(e.missingClass || "")) {
      const provider = (e.missingClass || "").split(".").find((part) => /entityculling|distanthorizons|sodium|iris|oculus|embeddium|mtr|library|lib/i.test(part)) || "对应 API 提供方";
      return {
        fault: `${e.missingCallerMod} 调用 ${provider} 的 API 时缺类`,
        evidence: `${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}；真实调用帧 ${e.missingCallerClass} 属于 ${e.missingCallerMod}`,
        steps: [
          `核对 ${e.missingCallerMod} 与 ${provider} 的发布兼容组合，更新或换成支持当前 Minecraft 和加载器的配套构建`,
          `备份后临时移出 ${e.missingCallerMod} 做对照，确认最终缺类是否消失`,
          `若 ${provider} 已安装，重新下载完整 jar 并核对版本；日志只能证明运行时找不到该类，不能单凭类名断言它未安装`,
          "仍复现时保留最终 FormattedException、Caused by 和完整模组列表反馈维护者",
        ],
        notes: ["最终缺类来自真实调用帧；早期 401 等后台认证错误不是这次启动失败的原因"],
      };
    }
    const aliasDeps = (e.depIssues || []).filter((x) => x.missing && x.aliasId);
    if (aliasDeps.length) {
      return {
        fault: `CustomSkinLoader 自身类缺失；${aliasDeps[0].modId} 的前置实际使用不同 ID 安装`,
        evidence: A([
          `日志原文：${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
          e.missingCallerClass ? `；缺类调用方 ${e.missingCallerClass}` : "",
          ...aliasDeps.map((x) => `；${x.modId} 要求 ${x.id}，但模组列表中已安装的是 ${x.aliasId} ${x.aliasVersion || ""}`),
          e.secondaryModIncompatibilities?.length ? `；另有独立冲突：${e.secondaryModIncompatibilities.map((x) => `${x.a} 与 ${x.b} ${x.actual}（要求 ${x.range}）`).join("；")}` : "",
        ]).join(""),
        steps: [
          "先重新下载 CustomSkinLoader 对应 Minecraft 与加载器的完整构建，确认缺失类不是残缺包造成",
          ...aliasDeps.map((x) => `核对 ${x.modId} 与 ${x.aliasId} 的发布说明；日志要求 ID ${x.id}，已安装 ID 为 ${x.aliasId}${x.aliasVersion ? ` ${x.aliasVersion}` : ""}，选择明确兼容当前版本的一套，不要仅凭名称判断缺失`),
          ...e.secondaryModIncompatibilities.map((x) => `另按日志要求把 ${x.b} 从 ${x.actual} 调整到 ${x.range} 允许的兼容版本，或改用与当前 ${x.b} 兼容的 ${x.a}；这是独立于缺类的冲突`),
          "每项分别验证；若仍有 IFakeIResourceManager 缺类，向 CustomSkinLoader 维护者反馈完整异常栈",
        ],
        notes: ["缺类与依赖 ID/版本冲突是两项独立问题，修复其中一项不代表另一项已解决"],
      };
    }
    if (e.mcPkgOnlyInError && e.missingCallerMod && /^net\.minecraft\./.test(e.missingClass || "")) {
      const caller = e.missingCallerMod;
      const callerBuild = (e.renderMods || []).find((x) => new RegExp(`^${caller}(?:[\\s_-]|$)`, "i").test(x)) || "";
      return {
        fault: `${caller}${callerBuild ? `（${callerBuild}）` : ""}的构建与当前 Minecraft 映射不兼容，加载原版类 ${e.missingClass.split(".").pop()} 失败`,
        evidence: `${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}；真实调用帧 ${e.missingCallerClass || caller} 属于 ${caller}；异常只缺 net.minecraft 类，不能据此断定客户端 jar 损坏`,
        steps: [
          `备份并移出当前 ${caller}，换用明确支持 Minecraft ${e.mcVersion || e.gameVersion || "当前版本"} 及当前加载器的构建`,
          "核对构建文件名中的 Minecraft 版本与实例实际版本，不要混用 1.20.4 等其它版本专用 jar",
          `替换后复验；若不用 ${caller} 仍缺同一个类，再校验游戏本体和 mappings`,
        ],
        notes: ["归属来自异常中的真实调用帧；版本不匹配是优先排查项，但日志没有证明客户端本体必然完好或损坏"],
      };
    }
    if (/^net\.minecraft\./.test(e.missingClass || "")) {
      // 转换器已加载只说明它参与了类处理，不能单独证明它导致原版类缺失。
      if (e.classTransformers && e.classTransformers.length) {
        const transformers = e.classTransformers.filter((x) => x.name && !/^Minecraft$/i.test(x.name));
        const names = Array.from(new Set(transformers.map((x) => x.name))).join("、") || "类转换器";
        const mcVer = (e.mcVersion || e.gameVersion || "").trim()
          || ((e.launchVersionArg || "").match(/\d+\.\d+(?:\.\d+)?/) || [""])[0];
        return {
          fault: `原版类 ${e.missingClass.split(".").pop()} 在类加载/转换器链中找不到`,
          evidence: A([
            `ClassNotFoundException：${e.missingClass}`,
            e.missingCallerClass ? `；缺类调用帧：${e.missingCallerClass}` : "",
            `；日志显示已加载类转换器：${names}，但这不能单独证明其中某一个就是根因`,
            e.missingCount > 1 ? `；同样的找不到原版类共 ${e.missingCount} 处` : "",
            e.mcVersion ? `（实例 Minecraft ${e.mcVersion}）` : "",
          ]).join(""),
          steps: A([
            "先核对游戏 jar、mappings、classpath 与当前加载器版本是否成套，排除客户端文件不完整或版本混装",
            mcVer ? `核对类转换器与 Minecraft ${mcVer} 及当前加载器的兼容组合；可暂时移出最近新增的转换器做单项对照测试` : "核对类转换器与当前 Minecraft 及加载器的兼容组合；可暂时移出最近新增的转换器做单项对照测试",
            `当前日志点名的转换器包括 ${names}；一次只对照其中一个，不能把它们全部当作已证实根因`,
            "若不用转换器仍缺同一个类，再在启动器里重新下载/校验游戏版本并重建运行库",
          ]),
          notes: [
            "已加载转换器与缺类同时出现不等于因果；现有证据不能断言客户端 jar 完好，也不能断言某个转换器必然损坏",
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
        [/^com\.llamalad7\.mixinextras(?:\.|$)/i, { name: "MixinExtras", id: "mixinextras" }],
        [/^mezz\.jei(?:\.|$)/i, { name: "Just Enough Items（JEI）", id: "jei" }],
        [/^dev\.emi\.emi/i, { name: "EMI", id: "emi" }],
        [/^me\.shedaniel\.rei(?:\.|$)/i, { name: "Roughly Enough Items（REI）", id: "rei" }],
        [/^appeng\./i, { name: "Applied Energistics 2", id: "ae2" }],
        [/^top\.theillusivec4\.curios/i, { name: "Curios API", id: "curios" }],
        [/^com\.blakebr0\.mysticalagriculture/i, { name: "Mystical Agriculture", id: "mysticalagriculture" }],
        [/^com\.github\.tartaricacid\.touhoulittlemaid(?:\.|$)/i, { name: "Touhou Little Maid", id: "touhoulittlemaid" }],
        [/^twilightforest(?:\.|$)/i, { name: "Twilight Forest（暮色森林）", id: "twilightforest" }],
        [/^org\.ladysnake\.satin(?:\.|$)/i, { name: "Satin", id: "satin" }],
        [/^net\.fabricmc\.fabric\.api\.networking(?:\.|$)/i, { name: "Fabric API", id: "fabric-api" }],
      ];
      const known = KNOWN_DEP.find(([re]) => re.test(String(e.missingClass || "")));
      const depLabel = known ? known[1].name : (pkg ? `${pkg} 包所属的模组` : "它依赖的模组");
      const shortCls = String(e.missingClass || "").split(".").pop();
      const ownerIssues = Array.isArray(e.mcOwnerIssues) ? e.mcOwnerIssues : [];
      const multiOwner = ownerIssues.length > 1;
      return {
        fault: known
          ? `模组 ${owner} 缺少前置 ${depLabel}（缺 ${shortCls}）`
          : `模组 ${owner} 缺少它依赖的类（${e.missingClass}）`,
        evidence: A([
          `日志原文：${e.mcOwnerLine || `Failed to register automatic subscribers. ModID: ${owner}`}`,
          e.mcOwnerFailure ? `；崩溃报告 Failure message: ${e.mcOwnerFailure}` : "",
          multiOwner ? `；加载失败报告还记录了其它模组：${ownerIssues.slice(1).map((x) => `${x.id} 缺 ${x.className}`).join("；")}` : "",
          e.missingCallerClass ? `；崩溃时调用它的是 ${e.missingCallerClass}` : "",
          `；${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
          e.mcPkgOnlyInError
            ? `；日志的模组列表和 jar 名里都没有 ${known ? `${depLabel}${known ? `（id ${known[1].id}）` : ""}` : `提供 ${pkg} 包的 jar`}，说明那个前置没有装`
            : "",
        ]).join(""),
        steps: A([
          multiOwner
            ? `先把 ${ownerIssues.map((x) => x.jar || x.id).join("、")} 移出 mods，确认游戏能启动，再逐个加回定位`
            : e.mcOwnerJar
              ? `先把 ${e.mcOwnerJar} 移出 mods，确认游戏能启动，排除这个报错模组`
              : `先把 ${owner} 移出 mods，确认游戏能启动`,
          multiOwner
            ? ownerIssues.map((x) => `${x.id} 用到了 ${x.className}：补齐提供这个类的依赖，版本要和 ${x.id} 及当前 Minecraft / 加载器一致`).join("；")
            : known
            ? `在发布页下载 ${depLabel}（${known[1].id}），版本要支持当前 Minecraft 和加载器（${loadersLabel(e)}），放进 mods 后再把 ${owner} 放回来`
            : (pkg && e.mcPkgOnlyInError
              ? `${owner} 依赖提供 ${pkg} 包的模组（日志的模组列表里没有它）：装上与当前 Minecraft 和加载器匹配的版本，再把 ${owner} 放回来`
              : `${owner} 用到了 ${e.missingClass}，把它依赖的模组一起装上，版本要和 ${owner} 对得上`),
          `${owner} 和它依赖的模组要同一批版本：升级其中一个就两个一起核对，不要只换其中一个`,
          "只删存档、改内存或换 Java 都没用，这是缺类导致的启动失败",
        ]),
        notes: [
          e.mcOwnerLine && /Failed to create mod instance/i.test(e.mcOwnerLine)
            ? "这类报错发生在创建模组实例时，此时游戏还没进主菜单"
            : "这类报错发生在注册事件监听时（AutomaticEventSubscriber），此时游戏还没进主菜单",
          e.mcOwnerJar ? `崩溃报告里的 Mod File 是 ${e.mcOwnerJar}：先排除这个 jar，再核对它引用的类由哪个依赖提供` : "",
        ].filter(Boolean),
      };
    }
    if (e.ownModIncomplete && e.missingCallerMod) {
      const who = e.missingCallerMod;
      const jar = e.missingCallerJar || who;
      const loadingBlockers = Array.from(new Map((e.secondaryDepIssues || [])
        .filter((x) => !x.missing && x.id && x.range && x.actual)
        .map((x) => [`${x.id}|${x.range}|${x.actual}`, x])).values());
      const languageBlockers = e.languageNeed ? [e.languageNeed] : [];
      const blockerText = loadingBlockers.map((x) => `${x.modId || "模组"} 需要 ${x.id} ${formatRange(x.range)}，实际 ${x.actual}`);
      if (languageBlockers.length) {
        const lang = languageBlockers[0];
        blockerText.push(`Forge 语言提供器 ${lang.provider} 当前为 ${lang.actual || "日志所见版本"}，至少需要 ${lang.minimum}${lang.requester ? `（${lang.requester} 要求）` : ""}`);
      }
      return {
        fault: `模组 ${who} 的自身类无法加载（${e.missingClass.split(".").pop()}），jar 完整性尚未证实`,
        evidence: A([
          `日志原文：${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
          e.modTableErrored ? `；崩溃报告模组表中 ${who} 的状态为 E（Errored）` : "",
          e.missingCallerClass ? `，调用方为 ${e.missingCallerClass}` : "",
          `；对应文件 ${jar}`,
          blockerText.length ? `；早期另有独立加载阻塞：${blockerText.join("；")}` : "",
        ]).join(""),
        steps: [
          `先移出 ${jar}，确认游戏能进入主菜单，排除这个失败模组`,
          `重新下载 ${who} 对应 Minecraft 和加载器的完整构建，核对是否误放了旧版、残缺包或依赖包`,
          "放回后仍缺同类时，保留完整崩溃报告并向模组作者反馈缺失类名",
          ...loadingBlockers.map((x) => `另修独立加载阻塞：把 ${x.id} 调整到 ${formatRange(x.range)}（日志实际 ${x.actual}），再验证 CustomSkinLoader 缺类是否仍存在`),
          ...languageBlockers.map((x) => `另修独立加载阻塞：把 Forge 升级到提供 ${x.provider} ${x.minimum} 或更高版本的构建${x.actual ? `（当前 ${x.actual}）` : ""}；javafml 不是可单独安装的模组前置`),
          e.deps && e.deps.length
            ? `另外日志还列出前置缺失：${e.deps.map((d) => `${d.id}（${d.modId} 需要${d.range ? ` ${formatRange(d.range)}` : ""}）`).join("、")}；这是独立的加载阻塞项，也要安装到匹配版本`
            : (blockerText.length ? "上条加载阻塞必须与缺类分别验证，不能只修其中一项" : "日志没有指出其它前置缺失，不要仅凭无关库文件名去补模组"),
        ],
        notes: [
          "缺类发生在该模组自身注册/加载阶段；ClassNotFound/NoClassDef 本身不能证明 jar 损坏，更新或重下是兼容性验证步骤",
          loadingBlockers.length ? "最终缺类与早期加载器版本阻塞同时存在，不能只修其中一项，也不能把后者当成缺类的根因" : "",
          e.deps && e.deps.length ? "最终缺类与前置缺失同时存在，不能只修其中一项" : "",
          languageBlockers.length ? "最终缺类与 Forge 语言版本阻塞同时存在，不能只修其中一项，也不能把语言版本阻塞当成缺类的根因" : "",
        ].filter(Boolean),
      };
    }
    // 缺类的包段和调用方的模组包段相同（如 org.mtr.* 调 org.mtr.libraries.*）：
    // 是该模组自己的 jar 不完整 / 版本对不上，不是少装了别人的前置
    const sameOwner = e.missingCallerPkg && e.missingClass && e.missingCallerPkg === e.missingClass.split(".").slice(0, 2).join(".");
    if (sameOwner) {
      const who = e.missingCallerMod || e.missingCallerPkg;
      return {
        fault: `${who} 的自身类无法加载（${e.missingClass.split(".").pop()}），不是已证明的 jar 损坏`,
        evidence: A([
          `日志原文：${e.missingClassError || "ClassNotFoundException"}: ${e.missingClass}`,
          e.missingCallerClass ? `；崩溃时调用它的是 ${e.missingCallerClass}` : "",
          e.missingCallerMod ? `，属于 ${e.missingCallerMod}` : "",
          "；缺类和调用方属于同一个模组，日志没有证明它在另一个前置中",
        ]).join(""),
        steps: A([
          e.missingCallerMod ? `先把 ${e.missingCallerMod} 从 mods 移出去再启动，确认游戏能进主菜单（先排除它）` : `先把 ${who} 从 mods 移出去再启动，确认游戏能进主菜单`,
          e.missingCallerMod ? `再重新下载一份 ${e.missingCallerMod}，确认下载的是对应 Minecraft 版本和加载器（${loadersLabel(e)}）的构建` : `再重新下载一份 ${who}，确认下载的是对应 Minecraft 版本和加载器（${loadersLabel(e)}）的构建`,
          "放回去后如果还缺这个类，就带上完整日志和 jar 文件名反馈给模组作者",
          "先核对该模组发布页的类路径与构建说明；日志没有证明它在另一个前置中，不要盲目补装其它模组",
        ]),
        notes: [
          "日志没有指出其它前置；缺类与调用方属于同一模组，但仅凭该异常还不能证明 jar 文件损坏",
        ],
      };
    }
    if (e.depMismatch) {
      const d = e.depMismatch;
      return {
        fault: `${d.callerMod} 与已安装的 ${d.providerMod} 不兼容（缺少 ${e.missingClass.split(".").pop()}）`,
        evidence: A([
          `${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}`,
          `；调用帧来自 ${d.callerJar}`,
          `；随后进入 ${d.providerJar} 的类，但该类在当前构建中不存在`,
          e.suggestedDeps?.length ? `；日志中的 ${e.suggestedDeps.join("、")} 等建议依赖不是这个异常缺少的类` : "",
        ]).join(""),
        steps: A([
          `重新下载与当前 Minecraft、加载器匹配的 ${d.providerMod}（${d.providerJar}），确认 ${e.missingClass} 所在构建完整`,
          `同时核对 ${d.callerMod} 与 ${d.providerMod} 的发布页兼容组合；版本不配套时一起升级或换回配套构建`,
          `若没有兼容组合，临时移出 ${d.callerMod} 对照测试；不要通过安装日志里的建议依赖来替代这项修复`,
        ]),
        notes: ["缺类发生在两个真实 jar 的调用链之间，提供方已经安装，优先检查版本匹配和 jar 完整性"],
      };
    }
    if (e.mcInstalledDep && e.missingCallerMod) {
      const caller = e.missingCallerMod;
      const dep = e.mcInstalledDep;
      const shortCls = String(e.missingClass || "").split(".").pop();
      if (/^mtr$/i.test(dep) && /^mtr\./i.test(e.missingClass || "")) {
        const callerLabel = e.missingCallerName ? `${caller}（${e.missingCallerName}）` : caller;
        return {
          fault: `${callerLabel} 与已安装的 MTR ${e.mcInstalledVersion || ""} 不兼容，缺少 ${shortCls}`,
          evidence: `${e.missingClassError || "NoClassDefFoundError"}: ${e.missingClass}；最终入口调用帧 ${e.missingCallerClass} 属于 ${caller}；崩溃报告列出 MTR ${e.mcInstalledVersion || "未知版本"}，但不包含该类`,
          steps: [
            `把 ${caller} 换成明确支持 MTR ${e.mcInstalledVersion || "当前版本"} 的构建；若发布页只有 MTR3 适配版，应配套使用 MTR3，而不是直接混用 MTR4 测试版`,
            `核对 ${caller} 与 MTR 的支持列表，选择同一 Minecraft 和加载器下的兼容组合；升级其中一个后另一个也要重新核对`,
            `临时移出 ${caller} 或 MTR 做对照，确认启动失败由这组组合引起`,
            "早期 MTR3 目标类不在、MTR4 目标类已放行的兼容性日志只是线索，最终入口缺类才是本次启动失败",
          ],
          notes: ["MTR4 的包名变为 org.mtr，但本日志缺失的是旧 mtr 包类；不能以安装了新版 MTR 为由断言调用方一定兼容"],
        };
      }
      const KNOWN_DEP = [
        [/^com\.llamalad7\.mixinextras(?:\.|$)/i, { name: "MixinExtras", id: "mixinextras" }],
        [/^mezz\.jei(?:\.|$)/i, { name: "Just Enough Items（JEI）", id: "jei" }],
        [/^dev\.emi\.emi/i, { name: "EMI", id: "emi" }],
        [/^me\.shedaniel\.rei(?:\.|$)/i, { name: "Roughly Enough Items（REI）", id: "rei" }],
        [/^appeng\./i, { name: "Applied Energistics 2", id: "ae2" }],
        [/^top\.theillusivec4\.curios/i, { name: "Curios API", id: "curios" }],
        [/^com\.blakebr0\.mysticalagriculture/i, { name: "Mystical Agriculture", id: "mysticalagriculture" }],
        [/^com\.github\.tartaricacid\.touhoulittlemaid(?:\.|$)/i, { name: "Touhou Little Maid", id: "touhoulittlemaid" }],
        [/^twilightforest(?:\.|$)/i, { name: "Twilight Forest（暮色森林）", id: "twilightforest" }],
        [/^org\.ladysnake\.satin(?:\.|$)/i, { name: "Satin", id: "satin" }],
        [/^net\.fabricmc\.fabric\.api\.networking(?:\.|$)/i, { name: "Fabric API", id: "fabric-api" }],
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
            /onServerTick|server tick/i.test(e.missingCallerClass || "")
              ? "这类崩溃发生在进入世界后的服务端 tick 回调，和存档内容无关，删存档没有用"
              : "这类崩溃发生在启动阶段，和存档内容无关，删存档没有用",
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
    if (/^net\.fabricmc\.fabric\.api\.networking\./i.test(e.missingClass || "")) {
      const caller = e.missingCallerMod || "调用方模组";
      const shortCls = String(e.missingClass || "").split(".").pop();
      return {
        fault: `${caller} 需要的 Fabric API 类在运行时不可用（缺 ${shortCls}）`,
        evidence: `${e.missingClassError || "NoClassDefFoundError"}：${e.missingClass}${e.missingCallerClass ? `；调用帧 ${e.missingCallerClass} 属于 ${caller}` : ""}；这个类属于 Fabric API，不是“net 包所属模组”`,
        steps: [
          `核对是否已安装 Fabric API，并换成支持当前 Minecraft ${e.mcVersion || e.gameVersion || "版本"} 和 Fabric Loader 的构建`,
          `按 ${caller} 发布页核对它要求的 Fabric API 版本；两者需要配套，不要只更新其中一个`,
          `若已安装匹配的 Fabric API，重新下载 ${caller} 的完整 jar，并检查是否混入其它加载器或游戏版本的构建`,
          `只想先恢复启动时，可备份后临时移出 ${caller}；装好兼容组合后再放回验证`,
        ],
        notes: ["日志能确认运行时找不到 Fabric API 的类，但不能仅凭这一点断言 Fabric API 未安装、版本太高或调用方 jar 损坏；应按安装状态与发布页兼容范围逐项核对"],
      };
    }
    // 缺类的包段在日志里完全找不到对应模组（模组列表 / jar 名 / from mod）：
    // 就是少装了一个前置；此时有调用方的话，直接点名“谁引用了它”
    if (e.mcPkgOnlyInError && e.mcPkgSeg && e.missingCallerMod) {
      const caller = e.missingCallerMod;
      const shortCls = String(e.missingClass || "").split(".").pop();
      // 包名不是模组名：已知的“类所在包 → 模组”映射，映射不到就只说包
      const KNOWN_DEP = [
        [/^com\.llamalad7\.mixinextras(?:\.|$)/i, { name: "MixinExtras", id: "mixinextras" }],
        [/^mezz\.jei(?:\.|$)/i, { name: "Just Enough Items（JEI）", id: "jei" }],
        [/^dev\.emi\.emi/i, { name: "EMI", id: "emi" }],
        [/^me\.shedaniel\.rei(?:\.|$)/i, { name: "Roughly Enough Items（REI）", id: "rei" }],
        [/^appeng\./i, { name: "Applied Energistics 2", id: "ae2" }],
        [/^top\.theillusivec4\.curios/i, { name: "Curios API", id: "curios" }],
        [/^com\.blakebr0\.mysticalagriculture/i, { name: "Mystical Agriculture", id: "mysticalagriculture" }],
        [/^com\.github\.tartaricacid\.touhoulittlemaid(?:\.|$)/i, { name: "Touhou Little Maid", id: "touhoulittlemaid" }],
        [/^twilightforest(?:\.|$)/i, { name: "Twilight Forest（暮色森林）", id: "twilightforest" }],
        [/^org\.ladysnake\.satin(?:\.|$)/i, { name: "Satin", id: "satin" }],
        [/^net\.fabricmc\.fabric\.api\.networking(?:\.|$)/i, { name: "Fabric API", id: "fabric-api" }],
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
          /onServerTick|server tick/i.test(e.missingCallerClass || "")
            ? "这类崩溃发生在进入世界后的服务端 tick 回调，和存档内容无关，删存档没有用"
            : "这类崩溃发生在启动阶段，和存档内容无关，删存档没有用",
        ]),
        notes: [
          `缺的是 ${depLabel} 提供的东西，不是 ${caller} 自己的 jar 坏了`,
          /onServerTick|server tick/i.test(e.missingCallerClass || "")
            ? "这个缺类在服务端 tick 回调中触发，是进入世界后崩溃，不是启动阶段缺前置"
            : "",
        ].filter(Boolean),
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
        e.missingCallerMod
          ? `先核对 ${e.missingCallerMod} 的完整依赖与构建：它引用了 ${e.missingClass}，但日志没有确认这个类由哪个模组提供`
          : "查看异常栈中调用该类的模组，结合完整类名和模组列表确认类的来源；不要仅凭包名猜提供方",
        "若加载器明确提示缺少前置，按提示安装支持当前游戏和加载器的版本",
        "重新下载调用方模组的完整 JAR，并核对其依赖版本；仍缺类时向作者反馈完整类名与崩溃栈",
      ]),
    };
  }

  if (e.type === "resource_data_error") {
    return {
      fault: "资源加载阶段的数据文件解析失败，随后进程异常退出",
      evidence: A([e.dataResource || "资源文件加载失败", e.dataError || "", "；日志没有给出完整的最终崩溃报告，不能仅凭这条解析错误断定唯一根因"]).join("；"),
      steps: A([
        e.dataResource ? `先定位日志点名的 ${e.dataResource}，检查它所属模组或数据包的 JSON 是否完整、必填字段和格式是否符合当前游戏版本` : "先定位日志最后一条资源解析错误，检查对应 JSON 的必填字段和格式",
        "若该文件来自第三方资源包或数据包，暂时移出它后重试；若来自模组 jar，更新该模组到支持当前 Minecraft 的构建",
        "修正资源后仍以同一退出码结束，再补充完整启动日志或崩溃报告，确认是否还有独立故障",
      ]),
      notes: ["解析错误本身已被日志记录，但日志没有证明它就是最终退出原因；不要只改实例名或删除游戏本体"],
    };
  }

  if (e.type === "data_parse_general" && e.dexAdditionRaw) {
    return {
      fault: "图鉴数据添加失败（引用的 sub-dex 不存在）",
      evidence: e.dexAdditionRaw,
      steps: [
        "更新图鉴及其数据扩展到互相配套的版本，确保被引用的 sub-dex 已包含在数据包中",
        "若刚替换过数据包或整合包，清理旧版数据扩展后重新启动",
        "在测试副本中临时停用最近添加的图鉴扩展复测，确认是哪一项引用了不存在的 sub-dex",
      ],
      notes: ["游戏已继续运行，失败的是图鉴数据添加功能；不能据此断言整个游戏无法启动"],
    };
  }

  if (e.type === "entrypoint_abort") {
    return {
      fault: `${e.entrypointMod || "入口模组"} 在启动入口主动抛出异常，拒绝继续加载`,
      evidence: e.entrypointRaw || "EntrypointException；Caused by: java.lang.Throwable",
      steps: [
        `先更新 ${e.entrypointMod || "该入口模组"} 到支持当前 Minecraft、加载器与 Java 的构建，再重新启动`,
        "若更新提示来自模组自身的版本检查，按该模组发布页选择匹配构建；不要只修改版本号或删除报错类",
        "早期其它异常仍可能是独立阻塞，需在本项解决后重新核对完整日志",
      ],
      notes: ["这是入口异常树最末端的主动拒绝；早期 Mixin 或后台错误不能被写成这次入口拒绝的根因，也不能保证更新一定解决其它独立问题"],
    };
  }

  if (e.type === "platform_mapping_mismatch") {
    return {
      fault: `${e.mappingMod || "第三方模组"} 的构建/映射与当前加载器不兼容`,
      evidence: A([`缺少 ${e.missingClass || "net.minecraft 映射类"}，真实调用方为 ${e.missingCallerClass || e.mappingMod || "第三方入口类"}`, e.mappingJar ? `；加载了跨平台构建 ${e.mappingJar}` : ""]).join(""),
      steps: [
        `把 ${e.mappingMod || "该模组"}${e.mappingJar ? `（${e.mappingJar}）` : ""} 移出并换成当前加载器对应的正式构建，不要使用 Forge 专用 jar 或源码包`,
        "核对模组发布页标注的加载器、Minecraft 与映射类型，替换后只保留一份构建",
        "不要仅因缺少 net.minecraft 类就重下游戏核心；这里的真实调用方是第三方入口，日志没有证明客户端 jar 损坏",
      ],
      notes: ["缺少 Mojang 映射类与第三方构建同时出现，只能确认构建/加载器边界不匹配；具体映射来源仍需发布页核对"],
    };
  }

  if (e.type === "worldgen_npe") {
    return {
      fault: `${e.worldgenMod || "世界生成模组"} 在要素放置阶段发生空指针崩溃`,
      evidence: A([e.worldgenErrorRaw || "Description: Feature placement；NullPointerException", e.worldgenClass ? `；真实带模组标签的调用帧：${e.worldgenClass}` : ""]).join(""),
      steps: [
        `先更新 ${e.worldgenMod || "该世界生成模组"} 到支持当前 Minecraft 与数据包版本的构建；若刚更换世界生成或生物群系数据包，暂时恢复上一版做对照`,
        `用测试存档复现同一世界的生成，核对 ${e.worldgenClass || "日志中的放置调用帧"} 所依赖的要素、方块或实体是否完整`,
        "仍复现时保留世界生成调用栈向该模组作者反馈；不要先移除渲染器或光影，这条异常发生在世界生成阶段",
      ],
      notes: ["归属来自异常栈中真实模组标签；原版 PlacedFeature 等外层帧不能当成模组名，也不能据此断言具体存档数据已损坏"],
    };
  }

  if (e.type === "model_missing") {
    const res = e.modelResource || "日志点名的模型";
    const domain = res.includes(":") ? res.split(":")[0] : "";
    return {
      fault: `模型烘焙失败：找不到对应模型（${res}）`,
      evidence: A([e.modelErrorRaw || `Exception baking ${res}: ModelMissingException`, e.modelSuppressedCount ? `Suppressed additional ${e.modelSuppressedCount} model loading errors for domain ${e.modelSuppressedDomain}` : ""]).join("；"),
      steps: [
        `核对 ${res} 属于哪个模组${domain ? `（${domain}）` : ""}或资源包；先检查该资源是否存在、命名空间与路径是否正确`,
        "若由第三方资源包覆盖，暂时移出该资源包重试；若来自模组 jar，换成支持当前 Minecraft 的完整构建",
        "多个模型一起失败时，优先检查共同提供方是否缺失或版本错配；日志没有证明下载不完整，不要仅凭一条模型错误删除整个 jar",
      ],
      notes: ["ModelMissingException 是模型烘焙缺失，不等同于方块状态变体定义错误；资源加载可能已继续，是否阻塞启动需看最终状态"],
    };
  }

  if (e.type === "data_parse_general" && e.advancementId) {
    return {
      fault: `内置进度数据解析失败（${e.advancementId}）`,
      evidence: e.dataError || `Parsing error loading built-in advancement ${e.advancementId}`,
      steps: [
        `核对 ${e.advancementId} 对应的内置进度 JSON 是否被数据包或整合包覆盖；先恢复原版或该版本配套的数据`,
        '保留 JsonSyntaxException 原文与前后加载日志，反馈给修改该进度的数据包维护者',
        '这是数据内容解析问题，不是 TOML 配置或游戏启动失败；按日志后续状态决定是否需要立即处理',
      ],
      notes: ['built-in advancement 属于资源数据，不能套用配置文件加载失败方案'],
    };
  }

  if (e.type === "model_parse") {
    const loaders = (e.modelLoaders && e.modelLoaders.length) ? e.modelLoaders : (e.modelId ? [e.modelId] : []);
    if (e.modelResource) {
      const res = e.modelResource;
      const domain = e.modelReferrer || (res.includes(":") ? res.split(":")[0] : "");
      const missingFile = e.modelMissingVariant || /FileNotFoundException/i.test(e.modelError || "");
      return {
        fault: (missingFile ? `方块状态 / 模型文件缺失（${res}）` : `模型 JSON 解析失败（${res}）`) + (e.modelReferrer ? `（引用方 ${e.modelReferrer}）` : "") + (loaders.length ? `；另有 Model loader '${loaders[0]}' not found` : ""),
        evidence: A([
          e.modelVariant ? `Exception loading model for variant ${e.modelVariant}` : "",
          e.modelErrorRaw || (e.modelError ? e.modelError : ""),
          e.modelSuppressedCount ? `Suppressed additional ${e.modelSuppressedCount} model loading errors for domain ${e.modelSuppressedDomain}` : "",
          loaders.length ? loaders.map((x) => `Model loader '${x}' not found`).join("；") : "",
        ].filter(Boolean)).join("；") || `${res} 无法加载`,
        steps: A([
          `核对 ${res} 的引用方${domain ? `（${domain}）` : ""}或覆盖它的资源包，先更新提供方到支持当前 Minecraft 版本的构建`,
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
          getFact(e, "logHasPortingLib", false)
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

  if (e.type === "registry_unbound_structure") {
    const keys = e.unboundKeys || [];
    const registry = e.regObject || "报错注册表";
    const structureRegistry = /(?:^|[:/])worldgen\/structure$/i.test(registry);
    return {
      fault: `创建世界时${structureRegistry ? "结构注册表" : "注册表"}加载失败${e.regMod ? `（${e.regMod} 有未绑定值）` : ""}`,
      evidence: `IllegalStateException: Unbound values in registry ResourceKey[minecraft:root / ${registry}]${keys.length ? `：${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ` 等 ${keys.length} 项` : ""}` : ""}；随后 Failed to load registries`,
      steps: [
        `备份后更新 ${e.regMod || "日志中点名的数据包/模组"}，核对其 ${registry} 定义是否适配当前 Minecraft`,
        "检查该组件是否同时定义了注册项引用和注册项本体；缺少或改名的注册项需要成套修复",
        "用当前版本的全新测试世界验证，不要先删除已有世界",
        "整合包用户重新校验组件版本；仍失败时保留完整注册表错误段反馈维护者",
      ],
      notes: ["最终失败是注册表存在未绑定值；未绑定项所在的注册表类型以原文为准，不能预设为结构或生物群系"],
    };
  }

  if (e.type === "mixin_annotation_missing") {
    return {
      fault: `${e.modId || "Mixin 所属模组"} 的 ${e.mixinName || "Mixin 类"} 缺少 @Mixin 注解`,
      evidence: `${e.mixinConfig || "Mixin 配置"}:${e.mixinName || "目标 Mixin"} from mod ${e.modId || "未知模组"} FAILED during ${e.mixinStage || "PREPARE"}；${e.mixinDetail || "The mixin is missing an @Mixin annotation"}`,
      steps: [
        `备份并重新下载 ${e.modId || "该模组"}，确认 jar 完整且与当前 Minecraft、Mixin 配套`,
        `更新 ${e.modId || "该模组"} 到修复该 Mixin 注解问题的构建；没有兼容版本就暂时移出它`,
        "不要把目标 Mixin 的类名当作注入目标类，也不要通过修改其它模组来绕过 jar 内的注解错误",
        "仍失败时保留完整 MixinApplyError、InvalidMixinException 和模组版本反馈维护者",
      ],
      notes: ["PREPARE 阶段失败意味着该类没有有效 Mixin 注解，日志没有给出应注入的原版目标类"],
    };
  }

  if (e.type === "class_format_error") {
    const field = e.classFormatField || "";
    const attributedTransformer = /optifine/i.test(e.finalAttributedFrame || "") ? "OptiFine" : "";
    const transformer = e.transformLabel ? `（日志点名 ${e.transformLabel}）` : attributedTransformer ? `（日志点名 ${attributedTransformer}）` : "";
    return {
      fault: `类转换产生重复${field ? "字段" : "方法"}，导致 ${e.classFormatClass || "目标类"} 无法加载`,
      evidence: field
        ? `ClassFormatError: Duplicate field name "${field}" in class file ${e.classFormatClass || "目标类"}${e.finalAttributedFrame ? `；最终崩溃调用帧 ${e.finalAttributedFrame}` : ""}`
        : `ClassFormatError: Duplicate method name "${e.classFormatMethod || ""}" with signature "${e.classFormatSignature || ""}" in class file ${e.classFormatClass || "目标类"}${e.finalAttributedFrame ? `；最终崩溃调用帧 ${e.finalAttributedFrame}` : ""}`,
      steps: [
        `备份版本目录后，临时移出最近安装或更新的类转换 / 兼容补丁模组${transformer}，再启动确认 ClassFormatError 是否消失`,
        "只保留 Minecraft、加载器与验证所需的最小组件重启，逐个恢复其它模组定位触发方",
        "确认具体转换组件后，换用与当前 Minecraft、加载器明确兼容的构建；不要混用不同预览版或补丁组件",
        `仍复现时用测试副本逐个恢复其它模组，并保留完整崩溃报告与重复${field ? "字段" : "方法"}名称反馈维护者`,
      ],
      notes: [`直接失败是目标类出现重复${field ? "字段" : "方法"}定义；日志没有证明应通过重装 Java 或删除存档修复`],
    };
  }

  if (e.type === "mod_shader_init") {
    return {
      fault: `${e.modName || e.modId || "模组"} 创建自身顶点着色器时失败`,
      evidence: `RuntimeException: Error creating vertex shader: ${e.shaderResource || "模组着色器"}${e.shaderEntryFrame && e.shaderEntryFrame !== e.shaderCaller ? `；渲染入口 ${e.shaderEntryFrame}` : ""}${e.shaderCaller ? `；着色器加载调用 ${e.shaderCaller}` : ""}`,
      steps: [
        `备份后重新下载 ${e.modName || e.modId || "该模组"}，核对 ${e.shaderResource || "对应着色器资源"} 是否包含在完整 jar 中`,
        `更新或临时移出 ${e.modName || e.modId || "该模组"} 做对照，确认是否只有它触发该着色器初始化错误`,
        "用默认渲染器和关闭光影的测试配置复现，区分模组资源问题与当前图形后端不兼容",
        "仍失败时保留着色器资源名、完整调用栈和渲染器信息反馈模组维护者",
      ],
      notes: ["失败发生在模组自身的 ShaderLoader 初始化，不是 Minecraft 核心管线缺失，也不能据此断言整个图形后端损坏"],
    };
  }

  if (e.type === "launcher_dependency_missing") {
    return {
      fault: `启动器包装器无法加载 ${e.mainClass || "net.minecraft.launchwrapper.Launch"}`,
      evidence: `ClassNotFoundException: ${e.mainClass || "net.minecraft.launchwrapper.Launch"}；调用帧是 mio.Wrapper.main，说明包装器入口已执行，但它依赖的启动类未进入运行时 classpath`,
      steps: [
        "重新生成实例启动配置，确认版本 JSON、Forge 安装和启动器组件完整",
        "备份后更新或重新安装启动器，让包装器重新解析 LaunchWrapper 与实例 classpath",
        "用同版本测试实例对照；不要手动把其它版本的 launchwrapper jar 拼进当前实例",
        "仍失败时保留主类错误、完整 JVM 参数和启动器版本反馈启动器维护者",
      ],
      notes: ["缺失的是启动器包装器依赖，不是某个 mods 前置；也不能仅凭该类缺失断言 Minecraft 客户端 jar 损坏", "日志没有退出码或崩溃报告，只能确认包装器入口无法继续，最终进程状态未知"],
    };
  }

  if (e.type === "launcher_wrapper") {
    return {
      fault: `启动器主类 ${e.mainClass || "mio.Wrapper"} 无法加载，游戏尚未加载`,
      evidence: `ClassNotFoundException: ${e.mainClass || "mio.Wrapper"}；classpath 已包含 MioLaunchWrapper.jar，但 JVM 仍无法从该 jar 加载包装器入口`,
      steps: [
        "检查 FCL 安装目录与版本目录下的 plugins/MioLaunchWrapper.jar 是否完整，备份后更新或重新安装启动器",
        "重新生成实例的启动配置，确认主类参数与 MioLaunchWrapper 版本对应，不要手动沿用旧配置",
        "用测试实例重新启动；若仍失败，保留主类错误、classpath 和启动器版本反馈启动器维护者",
      ],
      notes: ["缺失的是启动器包装器入口，不是 Minecraft 本体类或模组前置；不要通过修改 mods 修复"],
    };
  }

  if (e.type === "window_size_oob") {
    return {
      fault: `窗口尺寸 ${e.windowWidth}x${e.windowHeight} 超过 Minecraft 帧缓冲上限 ${e.windowMax}`,
      evidence: A([
        `IllegalArgumentException: Window ${e.windowWidth}x${e.windowHeight} size out of bounds (max. size: ${e.windowMax})`,
        e.windowCallerFrame ? `；最终调用帧 ${e.windowCallerFrame}` : "",
        "；这是最终崩溃报告的直接异常，不是先前的认证或后台警告",
      ]).join(""),
      steps: [
        `先把启动器游戏窗口宽高降到 ${e.windowMax} 以下，并降低窗口化/全屏分辨率后重启`,
        e.windowCallerFrame ? `检查 ${e.windowCallerFrame} 所属组件是否与当前 Minecraft 配套，更新或暂时移出对应界面/渲染模组做对照` : "更新当前游戏版本的界面与渲染组件，并用测试副本做对照",
        "如果窗口分辨率正常仍复现，保留最终崩溃报告和完整调用栈反馈对应组件维护者",
      ],
      notes: ["窗口宽高超出上限是本次终止原因；早期 HTTP 401 等认证错误不能替代它"],
    };
  }

  if (e.type === "resource_pack_aioobe") {
    return {
      fault: `${e.resourcePackMod || "ModernFix"} 的资源包缓存索引越界，导致 Rendering overlay 崩溃`,
      evidence: A([
        "Caused by: java.lang.ArrayIndexOutOfBoundsException: Index 1 out of bounds for length 1",
        e.resourcePackFrame ? `；最终抛出帧 ${e.resourcePackFrame}` : "",
        "；调用链经过 PackResourcesCacheEngine 与 VeilResourceManager / PathPackResources",
      ]).join(""),
      steps: [
        `优先更新 ${e.resourcePackMod || "ModernFix"} 到与当前 Minecraft 配套的构建，或备份后暂时移出它做对照`,
        "核对 Veil、资源包和 ModernFix 是否来自同一游戏版本；只保留必要组合复现",
        "若更新 ModernFix 后仍失败，再单独测试资源包与 Veil，确认是否还有第二项冲突",
      ],
      notes: ["最终报告是资源包缓存数组越界；早期非终止的原生库加载错误不是这份崩溃报告的直接根因"],
    };
  }

  if (e.type === "server_tick_uoe") {
    return {
      fault: `${e.tickUoeMod || "模组"} 的世界 tick 回调 ${e.tickUoeFrame || ""} 触发 UnsupportedOperationException`,
      evidence: A([
        "Description: Exception in server tick loop；java.lang.UnsupportedOperationException",
        e.tickUoeThrower ? `；直接抛出点 ${e.tickUoeThrower}` : "",
        e.tickUoeFrame ? `；真实调用方 ${e.tickUoeFrame}` : "",
        "；后续 FORTIFY 与退出码是崩溃后的原生退出现象",
      ]).join(""),
      steps: [
        `优先更新或备份后暂时移出 ${e.tickUoeMod || "日志中的 tick 模组"}，并核对它与调用栈中的集合实现组件兼容`,
        "用测试副本复现同一世界 tick 场景，确认 UnsupportedOperationException 是否消失",
        "仍复现时保留服务端 tick 完整调用栈，向调用方与集合实现组件维护者反馈",
      ],
      notes: ["服务端 tick 直接异常是主因，不能只处理渲染器或后续原生退出码；集合抛出点也不等于真实调用方"],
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
    if (e.concurrentSoundEngine) {
      return {
        fault: "客户端停服时 SoundEngine 遍历声音表发生并发修改",
        evidence: A([
          "Unreported exception thrown!；java.util.ConcurrentModificationException",
          "；调用链是 SoundEngine.tick → SoundManager.tick → Minecraft.close，日志没有点名修改声音表的第三方模组",
          e.finalEvidence?.raw ? `；原文：${e.finalEvidence.raw}` : "",
        ]).join(""),
        steps: [
          "先确认这是执行停服后的关闭阶段异常，不是启动失败；保留日志并正常重启游戏",
          "用默认资源包对照，备份后更新最近修改音效、资源包或声音管理的模组",
          "若每次停服都复现，记录完整 SoundEngine 调用栈并反馈对应声音/资源组件维护者；不要仅凭 theseus 外层帧卸载启动器",
        ],
        notes: ["theseus 的 MinecraftLaunch.relaunch 只是最外层启动帧，不能作为并发修改根因；日志未证明具体模组修改了声音表"],
      };
    }
    if (e.concurrentShutdown) {
      return {
        fault: "客户端正常停服后的纹理清理发生并发修改（关闭阶段故障）",
        evidence: A([
          "Stopping! 之后出现 Shutdown failure! 与 java.util.ConcurrentModificationException",
          "；调用帧是 TextureManager.close → Minecraft.close，不是 theseus 启动器 relaunch",
          e.finalEvidence?.raw ? `；原文：${e.finalEvidence.raw}` : "",
        ]).join(""),
        steps: [
          "先确认游戏已正常启动并执行停服；这条关闭异常不等于启动崩溃，也不要按启动器故障移除 theseus",
          "备份后更新最近修改纹理、资源包或渲染兼容的模组，再用默认资源包对照关闭过程",
          "若只影响退出清理且无存档损坏，可先保留日志；反复出现时向对应渲染/资源模组维护者反馈 TextureManager.close 栈",
        ],
        notes: ["日志没有证明 theseus 导致并发修改；启动器帧只是外层 Main 调用链"],
      };
    }
    if (e.concurrentEntityEquipment) {
      return {
        fault: "实体 tick 比较装备 NBT 时集合被并发修改（ConcurrentModificationException）",
        evidence: A([
          "ReportedException: Ticking entity；Caused by: java.util.ConcurrentModificationException",
          e.concurrentEquipmentChain ? `；调用链 ${e.concurrentEquipmentChain}` : "",
          e.concurrentMod ? `；实体调用帧归属 ${e.concurrentMod}` : "",
        ]).join(""),
        steps: [
          "先备份存档，再复现触发实体 tick 的场景；这是运行中并发访问装备集合，不是日志截断",
          e.concurrentMod ? `优先更新 ${e.concurrentMod} 到与当前 Minecraft、加载器兼容的构建；用测试副本暂时移出它验证是否恢复` : "按调用链中的实体所属模组逐个更新或暂时移出验证",
          "检查是否同时运行多个改写实体装备、NBT 同步或 tick 的模组；只保留必要组合做二分对照",
          "不要根据早期 Iris 警告猜测原生崩溃，也不要无依据指定 TaCZ 是写入方；保留完整调用栈反馈给实体模组维护者",
        ],
        notes: ["最终根因是实体装备比较路径上的 CME；早期光影或后台警告不能替代这份实时异常"],
      };
    }
    if (e.concurrentLoaderRace) {
      const mods = (e.concurrentFailedMods || []).filter(Boolean);
      return {
        fault: "模组加载阶段失败：加载器处理类转换插件时发生并发修改（ConcurrentModificationException）",
        evidence: A([
          "Caused by: java.util.ConcurrentModificationException",
          "；栈帧在 cpw.mods.modlauncher.LaunchPluginHandler.computeLaunchPluginTransformerSet，只能作为加载阶段的早期线索，不能据此确认最终根因或承诺重试可恢复",
          mods.length ? `；同一时段有 ${mods.length} 个模组创建实例失败：${mods.join("、")}` : "",
          e.concurrentMod ? `；首个报错的是 ${e.concurrentMod}${e.concurrentVersion ? ` ${e.concurrentVersion}` : ""}` : "",
          "；应继续检查最终异常及加载器版本是否提供对应修复",
        ]).join(""),
        steps: A([
          "备份实例后重试一次并保留完整日志，确认是否仍在同一阶段复现",
          mods.length > 1
            ? `用测试副本按二分法将日志中失败的模组（${mods.slice(0, 4).join("、")} 等）对半移出，观察最终异常是否变化`
            : "用测试副本按二分法将最近添加的模组对半移出，观察最终异常是否变化",
          `核对 ${loadersLabel(e)} 与启动器的更新说明，安装明确修复该加载阶段异常的兼容版本`,
          "若仍复现，把最终异常栈和完整失败模组列表反馈给加载器维护者",
        ]),
        notes: ["多个模组同时失败与 LaunchPluginHandler 帧只是加载阶段线索；最终异常可能来自后续阶段，不能直接断言加载器竞态或某个模组损坏"],
      };
    }
    const owner = e.concurrentMod
      ? `；首个模组调用帧属于 ${e.concurrentMod}${e.concurrentVersion ? ` ${e.concurrentVersion}` : ""}`
      : e.concurrentJar ? `；首个非 Java / 加载器调用帧来自 ${e.concurrentJar}` : "";
    const caller = e.concurrentClass && e.concurrentMethod
      ? `（${e.concurrentClass}.${e.concurrentMethod}）`
      : e.concurrentCaller ? `（${e.concurrentCaller}）` : "";
    return {
      fault: e.concurrentMod ? `并发修改异常（调用栈指向 ${e.concurrentMod}）` : "并发修改异常（ConcurrentModificationException）",
      evidence: A(["ConcurrentModificationException：遍历集合时集合被修改", owner, caller, e.finalAttributedFrame && !e.concurrentMod && !e.concurrentJar ? `；最终实时调用帧 ${e.finalAttributedFrame}` : ""]).join(""),
      steps: A([
        e.concurrentMod ? `核对 ${e.concurrentMod} 与当前 Minecraft、加载器版本是否匹配，并更新到兼容版本` : e.concurrentJar ? `核对 ${e.concurrentJar} 是否与当前 Minecraft、加载器版本匹配` : "查看异常后的首个非 Java / 加载器调用帧，确认具体模组或组件",
        e.concurrentMod ? `在测试副本中暂时停用 ${e.concurrentMod} 验证；确认复现关系后再决定是否移除` : "在测试副本中按调用栈逐项验证，避免根据异常类型猜测声音或实体模组",
        "如果首个调用帧来自 Minecraft 或加载器，继续检查其后第一个模组帧，并保留完整崩溃报告",
        !e.concurrentMod && !e.concurrentJar ? "当前未确认单一业务模组归属；沿最终调用帧及 Mixin 配置核对相关模组，用备份实例逐项对照，不要仅凭异常类型点名声音或实体模组" : "",
      ]),
    };
  }

  if (e.type === "asm_parse") {
    const base = e.asmJar ? e.asmJar.split(/[\\/]/).pop() : "";
    const shown = e.file ? e.file.split(/[\\/]/).pop() : base;
    const asmMsg = e.asmErrorLine ? e.asmErrorLine.replace(/^java\.lang\.IllegalArgumentException\s*:?\s*/, "") : "";
    return {
      fault: e.asmRuntimeLibrary
        ? `启动器运行时 LWJGL 库无法解析 class 文件${shown ? `（${shown}）` : ""}`
        : shown ? `模组 jar 里有无法解析的 class 文件（${shown}）` : "模组 jar 里有无法解析的 class 文件",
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
        e.asmRuntimeLibrary
          ? `在启动器中修复或重新下载日志点名的 LWJGL 运行时组件${shown ? `（${shown}）` : ""}，不要把它当用户模组删除`
          : shown ? `删除并重新下载 ${shown}` : e.asmInvalidClass ? "日志没点名具体 jar：先移出最近新增或替换过的模组 jar，再重新下载怀疑的文件" : "找出日志里正在读取的 jar，删掉重新下载",
        "确认没有用压缩软件改过 jar 内部文件",
        "整合包用户重新校验文件完整性",
      ]),
      notes: A([
        e.asmEntry && /^META-INF\/versions\//.test(e.asmEntry)
          ? e.asmRuntimeLibrary
            ? "报错条目在运行时 LWJGL 的 META-INF/versions 下；应核对启动器自带的 ASM/Java 运行时兼容性，而不是删除业务模组或固定降级到某个 Minecraft 版本"
            : "报错条目在 META-INF/versions 下：说明这个 jar 是多版本 class 包，当前 ASM 运行时读不了它；应换用与加载器和 Java 匹配的构建"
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

  if (e.type === "invalid_path") {
    const owner = e.invalidPathMod || "";
    return {
      fault: e.invalidPathEncoded
        ? `全局资源包路径被 Theseus 编码包装${owner ? `，${owner} 将包装值直接交给文件 API` : ""}`
        : "启动时使用的文件路径包含非法字符",
      evidence: A([
        e.invalidPathRaw || e.invalidPathMessage || "java.nio.file.InvalidPathException: Illegal char",
        e.invalidPathJar ? `；涉及文件 ${e.invalidPathJar}` : "",
        e.invalidPathCaller ? `；真实调用类 ${e.invalidPathCaller}` : "",
        e.invalidPathEncoded ? "；__THESEUS_UTF8__: 是编码包装前缀，日志表明它未在文件路径解析前被还原" : "",
      ]).join(""),
      steps: A([
        e.invalidPathJar
          ? `先把 ${e.invalidPathJar} 临时移出 mods，确认能否继续扫描；重新放回时只使用字母、数字、点、横线和下划线重命名，并同步更新明确引用旧文件名的配置`
          : e.invalidPathEncoded
            ? `更新启动器和${owner || "日志中的全局资源包调用组件"}，检查这些组件是否把 __THESEUS_UTF8__: 包装值直接当成 Windows 路径使用`
            : "检查启动参数、游戏目录、Java 路径和实例名称，去掉路径中的控制字符或当前系统不允许的字符",
        e.invalidPathJar ? "这只规避当前文件名；若其它 jar 仍报同类 URI 错误，应反馈给加载器或启动器，检查 jar 路径到 URI 的转义处理" : "",
        e.invalidPathEncoded ? "临时清空或禁用全局资源包后重试；确认恢复后再逐项加回，找出写入编码路径的配置" : "",
        "不要通过删除客户端 jar 或修改 Java 核心文件处理；问题发生在路径解析前",
      ]),
      notes: [e.invalidPathEncoded ? "这是配置路径与 Theseus 编码处理不一致，不是用户实例名称非法，也不能据此断定 Java 运行时损坏" : e.invalidPathJar ? "异常来自 jar 路径到 URI 的转换，不等于 jar 内容损坏或缺少前置" : "InvalidPathException 已明确来自文件路径解析，不能据此判断 Java 运行时损坏或模组不兼容"],
    };
  }

  if (e.type === "reflection_access") {
    const opens = e.reflectionOpens || "日志点名的模块";
    const caller = e.reflectionCaller || "日志里的调用方";
    if (e.reflectionWarningOnly) {
      return {
        fault: `Legacy Connector 捕获 Java 模块访问失败（WARN，启动结果未知）`,
        evidence: e.reflectionRaw || "InaccessibleObjectException",
        steps: A([
          `更新日志里的调用方 ${caller} 所属组件，换成兼容 Java 17 模块访问限制的构建`,
          `若该组件必须使用旧式反射，核对兼容性后再为 ${opens} 添加打开该模块的 JVM 参数`,
          "修改启动参数前备份原参数；重新启动并确认是否出现最终崩溃或功能异常",
        ]),
        notes: ["Legacy Connector 已记录 transformers are not applied，日志没有最终崩溃报告或失败退出码；不能把它判成游戏已经崩溃，也不能据此安装不存在的前置"],
      };
    }
    return {
      fault: `JDK 强封装阻止 ${caller} 反射访问 ${opens}`,
      evidence: e.reflectionRaw || `InaccessibleObjectException: module ${opens} does not open it`,
      steps: A([
        `先更新日志里的调用方 ${caller} 所属组件，换成兼容当前 Java 模块访问限制的构建`,
        `如果确认该组件仍需要旧式反射，在核对兼容性后为 ${opens} 添加打开该模块的 JVM 参数`,
        "修改启动参数前备份原参数；若该组件提供了新的配置或替代实现，优先使用它",
      ]),
      notes: ["日志没有提供缺少前置模组的证据；这是反射访问被 JDK 拒绝，不是单纯的 JSON 内容错误"],
    };
  }

  if (e.type === "linkage") {
    if (e.memberOwner === 'voicechat' && e.memberTargetOwner === 'lwjgl') {
      return {
        fault: `${e.memberOwnerName || 'Simple Voice Chat'} 与当前 LWJGL/OpenAL 接口不配套`,
        evidence: A([e.memberVersion ? `${e.memberOwner} ${e.memberVersion}` : e.memberOwner, e.memberCallerFrame ? `；调用帧 ${e.memberCallerFrame}` : '', e.member ? `；${e.member}` : '']).join(''),
        steps: [
          `更新或回退 ${e.memberOwner} 到支持当前 Minecraft 随附 LWJGL/OpenAL 接口的构建`,
          "核对实例是否混用了其它版本的 LWJGL 或 natives，保持游戏运行库成套",
          "不要手动删除 LWJGL 文件；修复后重新进世界验证语音初始化",
        ],
        notes: ["voicechat 是实际调用方，缺失方法属于 LWJGL/OpenAL；两者接口不配套"],
      };
    }
    if (e.reflectionFieldWarning) {
      return {
        fault: `${e.hostClass || e.hostMod || "模组"} 初始化时查找字段 ${e.member || ""} 失败`,
        evidence: `${e.finalEvidence?.raw || `java.lang.NoSuchFieldException: ${e.member || "字段未给出"}`}${e.hostClass ? `；调用方 ${e.hostClass}` : ""}；日志没有证明因此崩溃`,
        steps: [
          `备份后核对 ${e.hostClass || e.hostMod || "该模组"} 与当前 Minecraft、Java 的兼容性；仍复现时暂时移出对应组件做对照`,
          "把这条初始化异常与后续是否出现崩溃报告分开记录；若游戏继续运行，它只证明该初始化功能失败",
          "不要仅凭字段名 parameters 就修改 Java 参数或其它模组版本；需由维护者核对该字段所属类的版本",
        ],
        notes: ["这是初始化过程中被打印的反射字段警告，不是 NoSuchFieldError，也没有证据表明它是进程退出根因"],
      };
    }
    if (e.linkKind === "IncompatibleClassChangeError" && e.iccKind === 'interface') {
      const who = e.linkageCallerMod || '直接调用帧所属模组';
      return {
        fault: `${who} 调用了不兼容的集合接口（IncompatibleClassChangeError）`,
        evidence: A([e.absRaw || 'java.lang.IncompatibleClassChangeError', `；调用帧 ${e.finalAttributedFrame || e.iccCallerClass || '日志中的调用栈'}`, `；${e.iccCallerClass || '出错类'} 没有实现请求的 ${e.iccInterface || '接口'}`]).join(''),
        steps: [
          `优先更新或回退 ${who}，核对它与当前 Minecraft、加载器及其渲染依赖是否配套`,
          '这类错误是运行时接口定义与调用方不匹配，不是 final 方法覆盖；按维护者提供的整套版本修复，不要改 JDK 集合类',
          '在测试副本中临时移出直接调用帧所属模组做对照；仍复现时保留完整栈和 jar 版本反馈维护者',
        ],
        notes: ['直接调用帧优先于崩溃报告外的 Suspected Mod 列表；该语义不能套用覆盖 final 方法的方案'],
      };
    }
    if (e.linkKind === "IncompatibleClassChangeError" && e.linkageCallerMod) {
      return {
        fault: `${e.linkageCallerMod} 的类覆盖了 ${e.iccTargetMod || "前置类"} 的 final 方法，初始化失败（IncompatibleClassChangeError）`,
        evidence: A([
          e.absRaw || "java.lang.IncompatibleClassChangeError",
          `；调用帧 ${e.finalAttributedFrame || e.absCallerClass || "日志中的调用栈"}`,
          `；覆盖方法的类属于 ${e.linkageCallerMod}，被覆盖的 ${e.iccTargetClass || "类"} 属于 ${e.iccTargetMod || "日志中的目标类"}`,
          e.downstreamNpe ? "；随后注册表对象缺失的 NPE 是这次类定义失败的下游表现" : "",
        ]).join(""),
        steps: [
          `先更新或回退 ${e.linkageCallerMod}${e.iccTargetMod ? `，并与 ${e.iccTargetMod} 使用同一批兼容构建` : " 到与当前 Minecraft、加载器匹配的构建"}`,
          `核对 ${e.iccCallerClass || "出错类"} 是否仍应覆盖 ${e.iccTargetClass || "目标方法"}；final 方法不能再被覆盖，需由整合包维护者同步修正两侧 API`,
          "先恢复类定义与注册，再检查后续的 Registry Object not present；不要只处理下游 NPE 或删除存档",
          e.downstreamNpe ? "修复后确认先前失败的注册项可正常创建；日志中其它独立 NPE 再单独排查" : "用测试副本复现同一初始化场景；仍失败时保留完整异常栈反馈给整合包维护者",
        ],
        notes: ["Suspected Mod 列表不能替代真实调用帧；后续注册项 NPE 不能证明注册表文件损坏"],
      };
    }
    if (e.linkKind === "AbstractMethodError" && e.absWorldgen) {
      const affected = e.absAffectedMods || [];
      return {
        fault: "世界生成代码调用了未实现的抽象方法，运行环境中的接口与调用方不兼容",
        evidence: A([
          e.absRaw || `AbstractMethodError: ${e.absOwner}.${e.absMethod}(${e.absDesc})`,
          e.absIface ? `；未实现的接口 ${e.absIface}` : "",
          affected.length ? `；崩溃栈标注的 Mixin 来自 ${affected.join("、")}，这些是待核对组件，不是单独的因果证明` : "",
        ]).join(""),
        steps: A([
          "优先核对世界生成涉及模组及其前置是否为同一批配套版本，尤其是日志栈中直接改写目标生成类的组件",
          affected.length ? `逐个更新或暂时移除日志栈点名的 ${affected.join("、")} 对照测试，确认是哪一组版本组合恢复抽象方法实现` : "逐个移除或更新直接改写世界生成类的模组，确认哪一组版本组合恢复抽象方法实现",
          "保留原版世界生成路径做对照；若只有新增区块触发，先用未修改的世界备份测试，避免把存档损坏误当成模组问题",
          "仅修改模组文件名或元数据版本号不能补回缺失的方法实现",
        ]),
        notes: ["AbstractMethodError 直接来自最终崩溃报告；Suspect Mod 列表只能作为排查顺序，不能证明其中某个模组单独是根因"],
      };
    }
    if (e.linkKind === "AbstractMethodError" && e.absOwner) {
      const who = e.hostMod || (e.absCallerClass ? e.absCallerClass.split(".").slice(0, 3).join(".") : "");
      const dep = e.absImpliedDep;
      const depName = dep ? dep : "";
      return {
        fault: A([
          `${who || "涉及模组"} 调用的 ${depName || "接口"} 方法在当前版本里是抽象的，模组与 ${depName || "被调用方"} 版本不兼容`,
        ]).join(""),
        evidence: A([
          e.absRaw
            ? (/^java\.lang\.AbstractMethodError:/.test(e.absRaw) ? e.absRaw : `java.lang.${e.absRaw}`)
            : `java.lang.AbstractMethodError: ${e.absOwner}.${e.absMethod}(${e.absDesc})`,
          e.absCallerClass ? `；抛出点 ${e.absCallerClass}` : "",
          depName ? `；日志加载列表中匹配到 ${depName}，它与方法所属接口同属一组兼容性线索` : "",
        ]).join(""),
        steps: A([
          depName
            ? `把 ${who || "该模组"} 换成支持当前 ${depName} 版本的构建；没有就把它换回 ${depName} 支持的旧版本`
            : `把 ${who || "该模组"} 更新到与当前环境配套的版本`,
          depName
            ? `两者版本必须成对：${depName} 更新后 ${who || "它"} 也要跟着更新，反之亦然`
            : "同时更新它依赖的前置，保持同一批版本",
          `不想折腾版本就先把 ${who || "该模组"} 移出 mods，确认游戏能进，再找兼容版本`,
          getFact(e, "logHasModsToml", false) ? "不要只改 jar 名或 mods.toml 里的版本号，AbstractMethodError 是编译时接口变了" : "不要只改 jar 名或元数据文件里的版本号，AbstractMethodError 是编译时接口变了",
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
          getFact(e, "logHasModsToml", false) ? "不要只改 jar 名或 mods.toml 里的版本号" : "不要只改 jar 名或元数据文件里的版本号",
        ]),
      };
    }
    if (e.hostMod && /^(forge|neoforge)$/i.test(e.hostMod) && e.worldEntered) {
      const hv = e.hostVer ? ` ${e.hostVer}` : "";
      return {
        fault: `进游戏后 ${e.hostMod}${hv} 的渲染接口与当前游戏不匹配`,
        evidence: `${e.linkKind}: ${e.member}；异常由 Render thread 在游戏内触发，不是启动期注册表扫描`,
        steps: A([
          `重新安装与当前 Minecraft 配套的 ${e.hostMod}${hv}，确认客户端与 universal jar 是同一构建`,
          /optifine/i.test(JSON.stringify(e.classTransformers || []))
            ? `核对该 ${e.hostMod} 构建是否支持日志里的 OptiFine；不兼容时先移出 OptiFine，或换成明确支持它的组合`
            : "核对最近更换的游戏、加载器与渲染补丁是否属于同一版本组合",
          "用备份实例进同一个世界复现，确认不是旧存档或界面操作造成的一次性异常",
        ]),
        notes: ["方法属于加载器自身的 GUI 渲染代码，不能按缺少普通模组前置处理"],
      };
    }
    if (e.hostMod && /^(forge|neoforge|fmlcore|minecraftforge|bootstraplauncher)$/i.test(e.hostMod)) {
      const memName = (e.member || "").replace(/\(.*/, "").split(".").pop();
      return {
        fault: `${e.hostMod === "fmlcore" ? "Forge 核心" : e.hostMod} 在加载器内部调用游戏方法失败${memName ? `（找不到 ${memName}）` : ""}，需核对游戏、映射与加载器构建组合`,
        evidence: A([
          `出现 ${e.linkKind || "NoSuchMethodError"}：${e.member || "未知成员"}`,
          `，调用方是加载器自己的 ${e.hostMod}`,
          e.hostClass ? `（${e.hostClass}）` : "",
          "，日志没有给出可独立核对的业务模组冲突方",
        ]).join(""),
        steps: A([
          `用启动器重新安装当前游戏版本对应的 ${e.hostMod}，不要手动拷 universal jar`,
          "核对该构建的游戏版本、映射与安装方式是否配套，备份后移除同实例其它版本的加载器文件",
          "记录完整异常和模组清单交给加载器维护者；若日志另有业务调用帧或 Mixin 配置，再优先核对对应模组",
          "用备份实例逐项对照最近的游戏、加载器与模组变更，不要仅凭首帧位于加载器就认定模组无责",
        ]),
        notes: [
          "当前只能确认加载器内部调用与运行时接口不匹配；映射、构建或模组改写均需进一步验证",
          getFact(e, "logHasModsToml", false) ? "不要只改 mods.toml 或重命名 jar，应核对实际构建与接口组合" : "不要只改配置文件或重命名 jar，应核对实际构建与接口组合",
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
        fault: A([`${tName} 参与类变换，当前原版方法 `, memName || "原版方法", " 在运行时找不到"]).join(""),
        evidence: A([
          `出现 ${e.linkKind || "NoSuchMethodError"}：${e.member || "未知成员"}`,
          `，最终调用方是原版 ${e.hostMod}${hv}`,
          e.hostClass ? `（${e.hostClass}）` : "",
          `；日志另有 ${tName}（${tFull}）的变换记录，但它只是兼容性线索，不是唯一归因证明`,
        ]).join(""),
        steps: A([
          `先核对 Minecraft、加载器与 ${tName} 的版本组合，并在测试副本中临时移出 ${tName} 对照验证`,
          `若移出后恢复，再换用与当前加载器版本匹配的 ${tName} 构建；若仍失败，继续检查游戏和加载器安装`,
          `没有证据证明 ${tName} 单独导致时，不要同时批量删除其它渲染或优化模组`,
          "用启动器重新安装或校验当前游戏版本，避免游戏核心与变换环境版本混杂",
          "不要以为是“minecraft 模组”版本不对：日志里的 minecraft 指的是游戏本体，不是模组",
        ]),
        notes: [
          `最终栈证明方法缺失，${tName} 的变换记录只提供排查方向，不能单独证明因果`,
          getFact(e, "logHasModsToml", false) ? "只改 jar 名或 mods.toml 里的版本号没有用" : "只改 jar 名或元数据文件里的版本号没有用",
        ],
      };
    }
    if (e.hostMod) {
      const hv = e.hostVer ? ` ${e.hostVer}` : "";
      const memberKind = /Field/i.test(e.linkKind || "") ? "字段" : "方法";
      return {
        fault: `模组 ${e.hostMod} 与当前环境不匹配`,
        evidence: A([
          `出现 ${e.linkKind || "NoSuchFieldError"}：${e.member || "未知成员"}`,
          `，调用方是 ${e.hostMod}${hv}`,
          e.hostLibraryJar ? `；日志同时加载了它的 API 库 ${e.hostLibraryJar}` : "",
          e.hostClass ? `（${e.hostClass}）` : "",
          `，当前环境里没有这个${memberKind}`,
        ]).join(""),
        steps: A([
          `把 ${e.hostMod} 更新到与当前游戏、加载器版本配套的构建`,
          e.hostLibraryJar ? `同时核对并配套更新 ${e.hostLibraryJar}，日志中的缺失成员来自这个 API 库；只升级 ${e.hostMod} 而保留旧库仍可能报同一个 ${e.linkKind || "链接错误"}` : "",
          e.hostClass && /<clinit>|lambda\$/.test(e.hostClass) ? `错误发生在 ${e.hostMod} 的静态初始化里，先更新它，不要动世界或存档` : "",
          `没有新版本就移除 ${e.hostMod}，或用它支持的旧版游戏/加载器开一个实例`,
          "同时检查它依赖的前置是否也更新到了同批版本",
        ]),
        notes: [
          `这是模组编译时用的${memberKind}在运行环境里被改名或删除，属于版本错位，不是 Java 版本太低`,
          getFact(e, "logHasModsToml", false) ? "只改 jar 文件名或 mods.toml 里的版本号没有用" : "只改 jar 文件名或元数据文件里的版本号没有用",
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
        : `出现 ${e.linkKind || "NoSuchMethodError / NoSuchFieldError"}`,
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
    if (e.oomContextMod) {
      return {
        fault: `${e.oomContextMod} 的模型/资源反序列化过程耗尽 Java 堆`,
        evidence: A([e.oomLine || e.finalEvidence?.raw || "OutOfMemoryError: Java heap space", e.oomCaller ? `；触发上下文 ${e.oomCaller}` : "", "；Gson 是分配现场，不是应移除的故障模组"]).join(""),
        steps: [
          `先更新或暂时移出 ${e.oomContextMod}，并用同一资源包/模型加载场景对照；异常由它的反序列化调用触发`,
          "检查自定义模型、枪包或资源包是否体积异常、循环引用或包含过多对象；备份后逐项移除最近添加的内容",
          "在设备仍有余量时适当提高 Java 堆上限，同时为原生库保留内存；不要通过删除 Gson 修复",
        ],
        notes: ["Gson 的 TypeToken/反射分配帧只是内存耗尽位置，不能据此把 Gson 点名为责任模组"],
      };
    }
    if (e.oomInitMod) {
      return {
        fault: `模组 ${e.oomInitMod} 初始化期间触发内存不足`,
        evidence: A([
          e.oomLine || "OutOfMemoryError",
          `；最终初始化失败模组 ${e.oomInitMod}`,
          e.oomCaller ? `；分配失败调用类 ${e.oomCaller}` : "",
          e.xmxMB ? `；当前 Java 堆上限 ${e.xmxMB}M` : "",
          "；JDK 内部分配帧不能单独证明该模组存在内存泄漏",
        ]).join(""),
        steps: A([
          e.xmxMB ? `检查最大内存设置（当前 ${e.xmxMB}M），在系统仍有余量时适当提高，并为原生库保留内存` : "检查最大内存设置，结合系统可用内存适当提高，并为原生库保留内存",
          `内存调整后仍在 ${e.oomInitMod} 初始化阶段复现时，在备份实例中暂时移出或更新该模组，确认是否恢复`,
          "同时检查整合包总内存占用，减少不用的模组和资源包；不要只更换 Java 或删除存档",
          "仍复现时保留完整 OOM 堆栈和初始化失败段反馈给整合包维护者",
        ]),
        notes: ["GC overhead limit exceeded 表示堆内存压力已影响运行；初始化模组是失败现场，不等于已证明泄漏源"],
      };
    }
    if (e.resourcePackOomRecovered) {
      return {
        fault: "资源包加载阶段 Java 堆耗尽，游戏移除资源包后停止；不是已确认的最终进程崩溃",
        evidence: A([
          "Caught error loading resourcepacks, removing all selected resourcepacks；",
          e.oomLine || "java.lang.OutOfMemoryError: Java heap space",
          "；随后日志出现 Stopping! 与退出码 1",
          e.xmxMB ? `；当前 Java 堆上限 ${e.xmxMB}M` : "",
        ]).join(""),
        steps: [
          "先备份整合包，暂时减少大型资源包或降低其分辨率后重试",
          e.xmxMB ? `在系统仍有余量时适当调整 Java 堆上限（当前 ${e.xmxMB}M），不要一次设置超过设备可承受值` : "结合设备可用内存调整 Java 堆上限，为系统和原生库保留余量",
          "分别验证保留当前模组、减少资源包后的组合，确认 OOM 是否只在资源加载阶段出现",
          "若移除资源包后仍在同一分配点失败，保留完整堆栈向整合包维护者反馈",
        ],
        notes: ["这份日志确认资源加载时发生堆 OOM，随后游戏执行停止流程；不能把它描述成存档损坏或某个模组的最终崩溃"],
      };
    }
    if (e.launcherConfigOom) {
      return {
        fault: "FCL 导入控制器配置时内存不足",
        evidence: A([
          e.oomLine || "OutOfMemoryError",
          e.launcherConfigClass ? `；分配调用链经过 ${e.launcherConfigClass}` : "",
          "；失败发生在 FCL 读取控制器配置时，不是 Minecraft 游戏进程堆耗尽，也不是 Android framework 类分配失败",
        ]).join(""),
        steps: [
          "备份控制器配置后，先导入更小、条目较少的控制器文件，确认是否是单次读取占用了过多内存",
          "检查配置中是否有异常庞大的列表、重复项或内嵌资源，必要时分批精简后再导入",
          "完全退出 FCL 并清理不需要的后台应用，释放运行内存后重试",
          "更新 FCL 到新版；仍复现时向启动器维护者反馈完整堆栈和控制器文件大小",
          "不要先调整游戏 -Xmx 或移除游戏模组：这次分配失败发生在启动器导入配置阶段",
        ],
        notes: ["日志指向 FCL 的 FileUtils.readText 配置读取路径，不能据此判定游戏内存不足或 Android framework OOM"],
      };
    }
    if (/^android\./i.test(e.oomAtClass || "")) {
      return {
        fault: "FCL 启动器自身内存不足（Android framework OOM）",
        evidence: A([
          e.oomLine || "OutOfMemoryError",
          e.oomAtClass ? `；分配失败发生在 Android 框架类 ${e.oomAtClass}` : "",
          "；这份日志是启动器崩溃栈，不是 Minecraft 游戏进程的堆耗尽",
        ]).join(""),
        steps: [
          "完全退出 FCL 和不需要的后台应用，释放内存后重新打开启动器",
          "更新 FCL 到新版；若稳定复现，向启动器维护者反馈这份 Android OOM 堆栈",
          "确认设备存储与运行内存充足，重启设备后再试",
          "不要先改游戏 -Xmx 或移除模组：报错发生在启动器自身的 Android 界面代码",
        ],
        notes: ["日志没有 Minecraft 启动过程或模组堆栈，不能据此判定游戏内存设置或模组有问题"],
      };
    }
    const cur = e.xmxMB ? `${e.xmxMB}M` : "";
    const at = e.oomAtClass ? `，崩溃点 ${e.oomAtClass.split(".").pop()}` : "";
    const oomMod = e.oomMod && !e.globalHeapPressure ? `；真实分配失败帧属于 ${e.oomMod}` : "";
    const oomCaller = e.oomCaller ? `；直接调用类 ${e.oomCaller}` : "";
    // 最终在聚合模型烘焙器中耗尽堆时，早期 blockstate 统计不是 OOM 主证据；字段仍保留供诊断。
    const bs = !String(e.oomAtClass || "").endsWith("WeightedBakedModel$Builder") && e.blockstateWarnCount
      ? `；压缩前统计共有 ${e.blockstateWarnCount} 条 blockstate 定义加载警告${Number.isInteger(e.blockstateMissingModelWarnCount) ? `，其中 ${e.blockstateMissingModelWarnCount} 条为 missing model` : ""}（例如 ${e.blockstateWarnExample || "方块状态文件"}）`
      : "";
    // 证据必须用日志原文里的那一行 OOM，不能一律写成 “Java heap space”
    const oomLine = e.oomLine || "OutOfMemoryError";
    const heapConfirmed = /Java heap space|GC overhead limit exceeded|Requested array size exceeds VM limit|堆空间|堆内存/i.test(oomLine);
    const unknownKind = !heapConfirmed && !/^(?:android\.)/i.test(e.oomAtClass || "");
    if (e.oomUnresolved && e.oomCaller) {
      return {
        fault: `${e.oomMod || "模组"} 的后台贴图加载线程发生 OutOfMemoryError，日志未记录最终进程状态`,
        evidence: A([oomLine, `；真实调用帧 ${e.oomCaller}`, e.oomMod ? `；调用方属于 ${e.oomMod}` : "", "；日志在后台线程异常后结束，没有崩溃报告或退出码"]).join(""),
        steps: [
          `检查 ${e.oomMod || "该模组"} 的车辆贴图数量与分辨率，降低材质分辨率并减少同时加载的贴图`,
          "关闭不需要的后台应用，结合设备可用内存检查启动器内存设置；不要直接断言只是 Java 堆上限过低",
          `用备份实例更新或暂时移出 ${e.oomMod || "该模组"} 做对照，观察同一加载线程是否继续 OOM`,
          "继续复现时保留完整线程异常栈和退出前日志，确认游戏是否实际退出",
        ],
        notes: ["已确认后台线程发生 OOM；日志截断，不能断言进程已崩溃，也不能把 LWJGL MemoryUtil 当成本次 OOM 的模组归属"],
      };
    }
    const thr = e.oomThreads && e.oomThreads.length
      ? `（报错线程：${e.oomThreads.slice(0, 4).join("、")}${e.oomThreads.length > 4 ? " 等" : ""}）`
      : "";
    if (e.bufferOom) {
      return {
        fault: `渲染缓冲区扩容失败（${e.oomMod ? `调用方 ${e.oomMod}` : "具体模组未确认"}）`,
        evidence: A([oomLine, thr, at, oomMod, oomCaller, "；失败点是 BufferBuilder/MemoryTracker 的缓冲区扩容，不是普通 JSON 或存档解析"]).join(""),
        steps: [
          "先更新或暂时移出最终业务分配帧所属的模组，核对它与当前 Minecraft、加载器及渲染优化的兼容性",
          "在备份实例中降低渲染距离、画质和实体负载，确认是否只在大量实体同时渲染时触发缓冲区扩容",
          "结合设备余量调整内存并为原生渲染库保留空间；不要仅凭 DFU、client 或原版 MemoryTracker 帧删除这些库",
        ],
        notes: ["缓冲区扩容失败已经明确；调用链中的序列化库或原版分配帧不能单独证明其为实现根因"],
      };
    }
    if (unknownKind) {
      return {
        fault: "Java 虚拟机报告内存不足（OutOfMemoryError，具体类型未标明）",
        evidence: A([oomLine, thr, at, e.oomDuring ? `（阶段：${e.oomDuring}）` : "", oomMod, oomCaller, "；日志没有标明具体的内存类型，不能断定是 Java 堆耗尽"]).join(""),
        steps: [
          "先保留完整堆栈并确认分配失败的位置，区分 Java 堆、原生内存或线程/元空间不足",
          e.oomDuring ? `本次报错发生在${e.oomDuring}阶段：先复现该阶段的操作并保留完整日志，再判断是哪一部分申请内存失败` : "",
          "不要仅凭这条 OOM 直接增大堆；先按完整堆栈确认内存类型，再结合设备可用内存决定是否调整",
          "关闭不需要的后台应用并释放内存，观察是否仍在同一位置复现",
          e.oomCaller ? `检查真实调用类 ${e.oomCaller}${e.oomMod ? `（${e.oomMod}）` : ""} 所属模组的版本与渲染路径；用发布页的兼容构建对照测试，仍复现再在备份实例中暂时移出它` : "若堆栈指向某个模组，更新或临时移出该模组对照测试；不要无依据点名或移除模组",
        ],
        notes: ["无明确内存类型的 OutOfMemoryError 只证明 JVM 申请内存失败，不能单独证明游戏堆已耗尽"],
      };
    }
    if (e.globalHeapPressure) {
      return {
        fault: "Java 堆被全局耗尽，多个无关线程相继内存不足",
        evidence: A([oomLine, thr, e.oomDuring ? `（最终阶段：${e.oomDuring}）` : "", "；多个线程先后 OOM，早期后台调用帧不能单独证明某个模组是根因"]).join(""),
        steps: [
          "检查启动器最大内存和系统可用内存，避免把设备运行内存占满",
          "减少大型整合包里不用的模组，降低渲染距离、画质和实体/区块负载",
          "用备份实例逐组移出模组对照内存增长；早期后台线程所属模组只能作为测试候选，不能直接认定唯一根因",
          "仍快速耗尽时保留完整日志和堆使用趋势，分析内存泄漏或异常增长",
        ],
      };
    }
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
        oomMod,
      ]).join(""),
      steps: A([
        cur
          ? `检查启动器的最大内存设置（当前 ${cur}），在系统仍有可用内存的前提下适当提高`
          : "在启动器中检查最大内存设置，结合系统可用内存适当提高，为系统和原生库保留余量",
        e.oomMod
          ? `暂时更新或移出 ${e.oomMod} 对照测试，日志已直接定位到它的内存分配代码；不要先把它归因为普通渲染警告`
          : "逐个移出最近新增且占用大量资源的模组，确认是否仍复现",
        e.oomThreads && e.oomThreads.some((x) => /ResourceReload|Worker/i.test(x))
          ? "日志里的报错线程包含资源重载 / 后台工作线程：先适当提高整合包内存，再进游戏试"
          : "",
        "移除大型整合包里不用的模组，降低渲染距离和画质",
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
          : `重新下载 ${e.modId || "该模组"} 的完整 jar，替换现在这份（多半是下载不全或被解压工具改过）`,
        e.modId ? `更新 ${e.modId} 到与当前游戏版本配套的构建` : "更新该模组到与当前游戏版本配套的构建",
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
        mod ? `${mod} 的注入改动来不及生效` : "涉及模组的注入改动来不及生效",
        targetShort ? `（它要改的是 ${targetShort}）` : "",
      ]).join(""),
      evidence: A([
        `Critical problem: ${e.mixinConfig || ""}${e.mixinName ? `:${e.mixinName}` : ""}`,
        mod ? ` from mod ${mod}` : "",
        target ? ` target ${target} was loaded too early` : " was loaded too early",
        e.mixinJar ? `；报错模组 jar：${e.mixinJar}` : "",
        others.length ? `；同批还有 ${others.join("、")} 也是这个原因` : "",
        e.concurrentLoaderRace ? "；随后 Thread-0 的 ConcurrentModificationException 是失败处理期间的次要异常" : "",
      ]).join(""),
      steps: A([
        mod
          ? `更新 ${mod} 到支持当前 Minecraft 的构建，或备份后暂时移出它做对照；同时核对目标组件与加载器 / Mixin 版本`
          : "把报错的那几个模组更新到支持当前 Minecraft 的构建，或用测试副本逐个移出做对照",
        others.length
          ? `日志里 ${[mod, ...others].filter(Boolean).join("、")} 都报了这个错，优先升级这几个；实在不行先只留其中一个启动`
          : mod
            ? `如果 ${mod} 已经是最新版，就临时把它移出 mods 文件夹启动，确认问题消失后再找替代品`
            : "如果这些模组已经是最新版，就逐个移出 mods 文件夹试，找出是哪一个",
        "顺便把启动器里别的“兼容补丁 / 注入类”模组也更新到同一批版本，版本混用最容易出现这种加载顺序冲突",
        "不要按缺前置处理：日志里没有 which is missing，问题在模组之间谁先加载",
      ]),
      notes: [
        "这不是缺前置模组，也不是存档坏了；是模组之间加载顺序不兼容，更新或移出后仍需按同一日志验证",
      ],
    };
  }

  if (e.type === "mixin_plugin_abstract") {
    const who = e.absPluginMod || "该模组";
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
        getFact(e, "logHasModsToml", false) ? "不要只改 jar 名或 mods.toml 里的版本号，加载阶段的问题不在配置里" : "不要只改 jar 名或元数据文件里的版本号，加载阶段的问题不在配置里",
      ]),
      notes: [
        "这是模组自身针对旧版 Mixin API 编译导致的加载期不兼容，不是缺前置模组，也不是内存或 Java 版本问题",
      ],
    };
  }

  if (e.type === "mixin_remappable_shadow") {
    const recovered = e.warningOnly || e.launchState === 'normal';
    return {
      fault: `Mixin 的 @Shadow 重映射配置错误${e.modId ? `（${e.modId}）` : ""}`,
      evidence: A([
        e.modId ? `${e.modId} 的 ${e.mixinName || "Mixin"} 被报为 Found a remappable @Shadow annotation` : "Mixin 被报为 Found a remappable @Shadow annotation",
        e.remappableShadow ? `，涉及方法 ${e.remappableShadow}` : "",
        e.mixinConfig ? `；配置 ${e.mixinConfig}` : "",
        recovered ? "；同次运行仍完成启动并正常停服，这是兼容性警告，不是启动终止原因" : "；InvalidMixinException 在配置校验阶段直接终止启动",
      ]).join(""),
      steps: A([
        e.modId ? `更新或核对 ${e.modId} 的 ${e.mixinName || "Mixin"} 与当前 Mixin、Minecraft 版本是否配套` : "更新或核对日志中这个 Mixin 所属模组与当前环境是否配套",
        recovered ? "无需为这条警告删除模组或重装游戏；若另有崩溃，按最终实质异常单独处理" : "若确认它阻断启动，再备份后暂时移出该模组做对照",
      ]),
      notes: [recovered ? "同次运行已正常启动并停服，不能把这条 Mixin 警告描述成终止启动的根因" : "前面 target ... was not found 的 Mixin 警告不是这次致命错误，不要逐个删除那些兼容模组"],
    };
  }

  if (e.type === "mixin") {
    if (e.mixinOwnerUnknown) {
      return {
        fault: "Mixin 配置注入失败，但日志未给出可确认的模组 ID",
        evidence: A([
          `${e.mixinConfig || "未识别配置"}:${e.mixinName || "未识别类"} 在 APPLY 阶段失败`,
          e.mixinLoadingPlugin ? `加载插件为 ${e.mixinLoadingPlugin}` : "",
          e.finalEvidence?.raw || "",
        ]).join("；"),
        steps: [
          `核对 ${e.mixinConfig || "该 Mixin 配置"} 来自哪个 jar${e.mixinLoadingPlugin ? `，并检查加载插件 ${e.mixinLoadingPlugin} 所属组件` : ""}`,
          "更新该配置与加载插件的提供方到互相配套、且支持当前 Minecraft 的构建；日志中的 unknown-owner 不是模组 ID，不能据此下载或更新模组",
          "在测试副本中临时移出该配置/插件所属 jar 对照，确认是否由它触发 PRIVATE @Overwrite 可见性错误",
          "保留完整 InvalidMixinException、配置名和加载插件名反馈给对应整合包维护者",
        ],
        notes: ["unknown-owner 只是 Mixin 元数据占位；这里没有把配置名或加载插件伪装成已确认模组 ID"],
      };
    }
    const priorityMerge = String(e.finalEvidence?.raw || '').match(/with priority\s+(\d+)\s+cannot inject[\s\S]*?merged by\s+([\w.$]+)\s+with priority\s+(\d+)/i);
    if (priorityMerge) {
      const mergedBy = priorityMerge[2];
      const merger = /net\.caffeinemc\.mods\.lithium\./i.test(mergedBy) ? 'lithium（LevelMixin）' : mergedBy.split('.').pop();
      return {
        fault: `Mixin 同优先级注入合并冲突（${e.modId || "涉及模组"} 与 ${merger}，priority ${priorityMerge[1]}）`,
        evidence: e.finalEvidence.raw,
        steps: [
          `更新 ${e.modId || "涉及模组"} 和 ${merger} 到互相兼容、且支持当前 Minecraft 的构建；两者都以 priority ${priorityMerge[1]} 修改同一 Level.getBlockState 注入点`,
          `没有兼容更新时，在备份实例中临时移出 ${e.modId || "涉及模组"} 或 ${merger} 做单项对照，确认是哪一方未适配当前目标方法`,
          "不要手改 jar 里的 priority 或目标方法名绕过；这只能掩盖版本不兼容，并可能破坏世界生成逻辑",
          "保留完整 InvalidInjectionException 与 Mixin 配置信息反馈维护者",
        ],
        notes: ["日志明确给出同优先级 merged by 冲突；不是普通目标方法缺失，也不能仅归责给生成 handler 所在类"],
      };
    }
    if (e.mixinLvtOpcode != null) {
      return {
        fault: `${e.modId || '模组'} 的 Mixin ${e.mixinName || ''} 局部变量表与目标类不兼容（opcode ${e.mixinLvtOpcode}）`,
        evidence: A([e.finalEvidence?.raw || '', e.mixinCallback ? `；回调 ${e.mixinCallback}` : '', e.mixinExpected ? `；Expected ${e.mixinExpected}` : '', e.mixinFound ? `；Found ${e.mixinFound}` : '']).join(''),
        steps: [
          `更新或回退 ${e.modId || '该模组'} 到与当前目标类字节码配套的构建，修正 ${e.mixinName || '该 Mixin'} 的 handler 签名`,
          `核对回调 ${e.mixinCallback || '对应方法'} 的局部变量类型；Expected 与 Found 的 Iterator/ObjectListIterator 差异不能靠改目标类或删除 Mixin 配置绕过`,
          "保留包含 opcode、Expected、Found 和 Available 的完整注入错误反馈维护者",
        ],
        notes: ["这是 Mixin LVT 类型不匹配，不是普通缺类或目标方法不存在"],
      };
    }
    if (/The specified mixin\s+'([\w.$]+)'\s+was not found/i.test(e.finalEvidence?.raw || '')) {
      const missing = e.finalEvidence.raw.match(/The specified mixin\s+'([\w.$]+)'/i)?.[1] || e.mixinName || '日志点名的 Mixin';
      return {
        fault: `Mixin 配置引用的 ${missing} 类不存在，注入准备失败`,
        evidence: e.finalEvidence.raw,
        steps: [
          "核对该 Mixin 配置与对应模组 jar 是否来自同一完整构建，补回缺失的类或重新安装配套版本",
          "按日志中的完整类名检查包路径与大小写；不要根据配置文件名猜模组，也不要改装名依赖",
          "备份后只保留相关模组复验，并保留完整 Mixin 配置和异常栈反馈维护者",
        ],
        notes: ["缺失的是配置点名的 Mixin 类，不是普通 Java 前置；日志未给出可靠业务模组归属"],
      };
    }
    if (e.handlerStaticMismatch) {
      return {
        fault: `${e.modId || '该模组'} 的 Mixin ${e.mixinName || ''} handler 声明为 static，但目标方法不是 static`,
        evidence: A([e.finalEvidence?.raw || e.mixinDetail || 'static modifier of handler method does not match target', e.mixinConfig ? `；配置 ${e.mixinConfig}` : '', e.targetClass ? `；目标 ${e.targetClass}` : '']).join(''),
        steps: [
          `让 ${e.modId || '该模组'} 的维护者修正 ${e.mixinName || '该 Mixin'} 的 handler 修饰符${e.handlerMethod ? `（${e.handlerMethod}）` : ''}，使其与目标方法的 static 声明一致`,
          `核对 ${e.targetClass || '目标类'} 对应版本的接口；不要通过修改目标模组来强行迁就错误的 Mixin 签名`,
          `更新到维护者提供的配套构建；临时移出 ${e.modId || '该模组'} 可作对照，并保留完整 Mixin 配置与堆栈`,
        ],
        notes: ['这是 handler 修饰符不匹配，不是目标成员缺失，也不是 final 方法覆盖；修复对象是 Mixin handler 签名'],
      };
    }
    if (e.companionPlugin) {
      return {
        fault: `${e.modId || "模组"} 的 Mixin companion 插件未能加载`,
        evidence: `Error loading companion plugin class [${e.companionPlugin}] for ${e.mixinConfig}`,
        steps: [
          `重新安装或修复 ${e.modId || "该模组"}，确认 ${e.companionPlugin} 与 ${e.mixinConfig} 位于同一套构建`,
          "更新该模组到与当前 Mixin、Minecraft 和加载器配套的版本",
          "备份后临时移出该模组复验；日志未证明缺少普通前置时，不要改装名依赖",
        ],
        notes: ["这是 Mixin 插件加载生命周期错误，不是 Modrinth 普通依赖缺失；游戏是否退出以最终进程状态为准"],
      };
    }
    if (e.mixinCancellation) {
      return {
        fault: `${e.modId || "涉及模组"} 注册着色器时触发 Mixin 回调取消异常`,
        evidence: A([
          e.shaderResource ? `Invalid ${e.shaderResource}` : "ShaderInstance 初始化失败",
          `；${e.mixinCancellation}`,
          e.mixinConfig ? `；调用链标注 ${e.mixinConfig}` : "",
          `；真实注册调用方为 ${e.modId || "日志中的模组"}`,
        ]).join(""),
        steps: [
          `更新 ${e.modId || "注册该着色器的模组"} 与日志点名的光影/Mixin 组件到互相配套的构建`,
          "核对同一 Minecraft 版本下日志点名的光影与 Mixin 组件是否混装；不要仅凭 Mixin 标注删除无关模组",
          `在测试副本中临时停用 ${e.modId || "该模组"} 的着色器注册复测，保留 ${e.shaderResource || "着色器资源"} 与完整栈反馈维护者`,
        ],
        notes: ["证据同时包含着色器注册调用方和 Mixin 回调冲突；不能把它说成普通 GLSL 编译失败或显卡驱动损坏"],
      };
    }
    if (e.mixinResourceInvalid) {
      return {
        fault: `${e.modId || "模组"} 的 Mixin 配置无法读取`,
        evidence: `The specified resource '${e.mixinConfig}' was invalid or could not be read`,
        steps: [
          `重新下载或修复 ${e.modId || "该模组"} 的完整 JAR，确认 ${e.mixinConfig} 存在且 JSON 可读`,
          `更新 ${e.modId || "该模组"} 到与当前 Mixin、Minecraft 和加载器配套的构建，不要跨版本复制单个配置`,
          `备份后临时移出该模组对照；仍失败时保留配置读取异常和完整栈反馈维护者`,
        ],
        notes: ["失败点是 Mixin 配置资源读取，不是普通配方 JSON 或 Java 内存问题；后面的 ExitTrappedException 只是退出包装"],
      };
    }
    if (e.mixinVersionRequired) {
      return {
        fault: `${e.modId || "Mixin 配置"} 需要更高版本的 Mixin 子系统`,
        evidence: `${e.mixinDetail}${e.mixinVersionActual ? `；当前 Mixin 子系统为 ${e.mixinVersionActual}` : ""}${e.mixinConfigFrame ? `；配置由 ${e.mixinConfigFrame} 加载${e.mixinJar ? `（${e.mixinJar.replace(/:\\?$/, "")}）` : ""}` : ""}`,
        steps: [
          `把 ${e.modId || "该模组"} 换成与当前 Minecraft / LiteLoader / Forge 配套的构建，或安装能提供 Mixin ${e.mixinVersionRequired} 的兼容版本`,
          "不要只修改 jar 里的版本号；Mixin 子系统、加载器和模组必须作为同一套兼容环境",
          `更新后仍报 ${e.mixinConfig || "同一 Mixin 配置"}，暂时移出 ${e.modId || "该模组"} 对照测试，保留完整日志反馈给作者`,
        ],
        notes: ["这是 Mixin 配置版本校验失败，不是磁盘权限或内存不足；后面的 ExitTrappedException 只是失败退出包装"],
      };
    }
    if (e.mixinWarningOnly) {
      const who = e.modId || e.mixinName || "报错 Mixin 配置";
      return {
        fault: `${who} 的 Mixin 注入失败（WARN，未导致进程崩溃）`,
        evidence: A([
          `WARN: Mixin apply failed${e.mixinConfig ? ` ${e.mixinConfig}` : ""}${e.mixinName ? `:${e.mixinName}` : ""}`,
          e.targetClass ? ` -> ${e.targetClass}` : "",
          e.mixinException ? `：${e.mixinException}` : "",
          "；日志没有最终崩溃报告、致命 Mixin 包装或失败退出码",
        ]).join(""),
        steps: [
          `把 ${who} 更新到与当前 Minecraft、加载器和目标组件配套的构建，确认修复日志点名的 Mixin 注入目标`,
          `若没有兼容构建，先在测试副本中临时移出 ${who} 对照验证，避免同时批量删除其它模组`,
          "重新启动后检查是否仍出现同一 WARN，并确认游戏功能是否受该 Mixin 缺失影响",
        ],
        notes: ["这是加载器记录的 WARN 级注入失败；日志不能证明它单独终止了游戏，也不应把被注入的目标组件写成根因"],
      };
    }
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
          return {
            fault: `Mixin 无法取得${kind}类 ${e.missingMetaClass} 的类元数据`,
            evidence: A([
              `${e.modId ? `${e.modId} 的 ` : ""}${e.mixinName || "Mixin"} 引用了${kind}类 ${e.missingMetaClass}`,
              e.targetClass ? `（转换目标 ${e.targetClass}）` : "",
              `，但加载该${kind}类时先抛出 ${cause}`,
              `，Mixin 随后报 ClassMetadataNotFoundException: ${e.missingMetaClass}`,
            ]).join(""),
            steps: A([
              `先按日志中的 ${cause} 核对${kind}类的加载失败；确认游戏与加载器文件完整、版本和映射互相匹配`,
              "更新引用该类的 Mixin 到支持当前 Minecraft 和加载器的构建；不要手工修改类元数据或混用开发环境映射",
              "若仍未恢复，在测试副本中暂时移出最近更新的 Coremod / Mixin 兼容补丁做对照，并保留完整加载栈",
            ]),
            notes: [`证据只证明 Mixin 读取${kind}类元数据失败；不能仅凭这条异常断言某个转换器改坏了类，也不能直接断定游戏本体未安装`],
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
      if (e.metaInstalled && !e.modId && !e.mixinName) {
        return {
          fault: `Mixin 引用的类无法加载（${e.missingMetaClass}）`,
          evidence: A([
            `ClassMetadataNotFoundException: ${e.missingMetaClass}`,
            e.metaClassCause ? `；加载该类时先抛出 ${e.metaClassCause}` : "",
            e.metaJar ? `；日志列表已有 ${e.metaJar}` : "",
            e.targetClass ? `；转换目标 ${e.targetClass}` : "",
            "；MixinPreProcessorStandard.transformField，日志未给出失败 Mixin 配置/类名",
          ]).join(""),
          steps: [
            `核对 ${e.metaJar || "对应组件"} 是否完整并包含 ${e.missingMetaClass}，确认 core/startup 组件同版本`,
            `重新下载或校验 ${e.metaJar || "对应组件"}；类可能已移动或构建不配套，不能仅凭包段断言未安装`,
            "从完整日志寻找 Mixing <Mixin> from <config> into <target> 或 Mixin apply failed，确定真正引用方后再更新或移除",
            "定位引用方后，用与当前游戏及目标库配套的构建重新验证",
          ],
          notes: ["提供组件已在列表中；类加载失败不等于模组未安装，也不能按缺 Java、内存或渲染器处理"],
        };
      }
      const owner = e.metaMissingMod;
      const who = e.modId
        ? `${e.modId} 的 ${e.mixinName || "Mixin"}`
        : e.triggerMod
          ? `加载 ${e.triggerMod} 相关类时应用的 Mixin`
          : "日志里的 Mixin";
      const similar = e.metaSimilar && e.metaSimilar.length ? e.metaSimilar.join(" / ") : "";
      return {
        fault: `Mixin 引用类的元数据加载失败${owner ? `（涉及 ${owner}）` : ""}`,
        evidence: A([
          `${who} 引用了 ${e.missingMetaClass}`,
          owner ? `（类路径指向 ${owner}）` : "",
          "；最终致命链为 MixinTransformerError → ClassMetadataNotFoundException",
          e.mixinConfig ? `；失败配置 ${e.mixinConfig}` : "",
          e.mixinJar ? `，报错 Mixin 所在 jar：${e.mixinJar}` : "",
          e.targetClass ? `，转换目标 ${e.targetClass}` : "",
          owner
            ? e.metaInstalled
              ? `；日志里已装 ${owner}${e.metaJar ? `（${e.metaJar}）` : ""}，但当前构建未成功提供该类，需核对引用方与 ${owner} 的版本`
              : similar
                ? `；日志里只看到名字相近的 ${similar}，没有发现 ${owner} 本体`
                : `；日志里没有发现 ${owner} 本体，可能是没装或版本不对`
            : "",
          e.mixinName ? `；日志中的 ${e.mixinName} 只是内部类名线索，不能当作模组名；早期 target not found 警告也不能替代最终元数据异常` : "",
        ]).join(""),
        steps: A([
          owner
            ? e.metaInstalled
              ? `先定位提供该类 / 字段引用的 Mixin 模组，核对它与已装 ${owner} 的版本；不要仅凭包名断言 ${owner} 没有这个类`
              : `先确认 ${owner} 装没装：没装就补装与当前游戏版本对应的 ${owner}${similar ? `（不是 ${similar}）` : ""}，装了就看版本是否匹配`
            : `按日志里的包名 ${e.missingMetaClass.split(".").slice(0, -1).join(".")} 找对应组件，先补装或更新它`,
          e.metaInstalled
            ? `在发布页核对 ${owner} 与引用方 Mixin 的配套构建；不确定时分别更新，仍报错再临时移出引用方做对照`
            : e.modId
              ? `确定还要保留 ${e.modId} 就补装能提供 ${e.missingMetaClass.split(".").pop()} 的 ${owner} 版本；不需要就去掉引用它的模组`
              : `确定还要保留引用它的模组就补装能提供 ${e.missingMetaClass.split(".").pop()} 的 ${owner} 版本；不需要就去掉引用它的模组`,
          e.modId
            ? `日志点名 ${e.modId}${e.mixinName ? ` 的内部 Mixin 类 ${e.mixinName}` : ""}，先处理引用方模组再启动`
            : "从完整日志定位提供最终元数据引用的 Mixin 模组，更新到与当前模组列表配套的构建；不要只处理早期 WARN",
        ]),
        notes: ["这是 Mixin 元数据引用失败，不是 Java 版本问题；内部 Mixin 类名不是模组名，早期可选目标警告与最终致命链要分开判断"],
      };
    }
    if (e.interfaceMixin) {
      return {
        fault: `Mixin 接口里有非 public 方法${e.modId ? `（${e.modId}）` : ""}`,
        evidence: `${e.modId || "涉及模组"} 的 ${e.mixinName || "Mixin"} 是 Interface mixin，里面含有非 public 方法（Interface mixin contains a non-public method），预校验阶段直接失败`,
        steps: A([
          `把 ${e.modId || "该模组"} 更新到修复了该 Mixin 的版本`,
          `没有更新就移除 ${e.modId || "该模组"}`,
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
      steps.push(e.mixinJar
        ? `先更新或移除调用方 ${e.mixinJar}`
        : e.modId
          ? `先更新或移除调用方 ${e.modId}`
          : "日志没有确认具体调用方：先更新或重新安装与当前加载器配套的 MixinExtras，不要只按早期 @Mixin target 警告移除模组");
      steps.push(e.mixinExtrasJar ? `MixinExtras 由加载器内置（${e.mixinExtrasJar}）：升级/重新安装加载器到配套版本，不要单独添加 JAR 文件` : "升级或重新安装加载器，让内置 MixinExtras 与当前版本配套");
      steps.push("不要只移除 fabric-api；外层 MixinTransformerError 只是包装");
    } else if (e.conflictMixin) {
      const simple = e.conflictMixin.split(".").pop();
      const pkg = e.conflictMixin.includes(".")
        ? e.conflictMixin.split(".").slice(0, -1).join(".")
        : "";
      steps.push(`把 ${e.modId || "该模组"} 更新到支持当前 Minecraft 的构建`);
      steps.push(
        e.mergedConflictMod
          ? `同时更新 ${e.mergedConflictMod}，或临时禁用 ${e.modId || "该模组"} 与 ${e.mergedConflictMod} 中任一方的碰撞 Mixin 对照测试；两者都改 ${e.targetClass || "同一个类"} 的 ${e.mergedTargetMethod || "同一注入点"}`
          : `再找提供 ${simple} 的模组（看包名 ${pkg || "和同段堆栈的 jar"}，两者改的是 ${e.targetClass || "同一个类"}），把它也更新到同一 MC 版本`
      );
      steps.push(`两边都最新仍冲突，就移除兼容补丁 ${e.modId || "该模组"}，保留它依赖的核心模组本体`);
    } else if (e.initClass && !e.modId) {
      steps.push(`先移除最近安装或更新的渲染 / 优化类模组：它们往 ${e.initFrame || e.initClass} 这类启动早期类里注入 Mixin`);
      steps.push("把最近更新过的渲染 / 优化类模组更新到与当前游戏版本一致的构建");
      steps.push("还定位不到就把模组对半移除，用二分法缩小到具体 jar");
      steps.push(`确认没有把需要前置的优化扩展模组装进 ${e.initFrame && /Tesselator/.test(e.initFrame) ? "缺前置" : "不匹配"}的实例`);
    } else if (e.shadowStaticMismatch) {
      steps.push(`${e.modId || "该模组"} 的 ${e.mixinName || "Mixin"} 把 @Shadow 字段 ${e.accessorField || e.missingMethod || "目标字段"} 声明为 STATIC，但目标类中的同名字段不是静态的；这是修饰符不匹配，不是字段不存在`);
      steps.push(`把 ${e.modId || "该模组"} 更新到支持当前 Minecraft ${e.mcVersion || e.gameVersion || "版本"} 的构建；修改映射或删字段不能替代版本兼容修复`);
    } else if (e.mixinTargetVanilla && e.missingMethod) {
      const gameTarget = e.mixinTargetVersion || e.mcVersion || e.gameVersion || "当前 Minecraft";
      steps.push(`${e.modId || "该模组"} 的 ${e.mixinName || "Mixin"} 在 Minecraft 核心类 ${e.targetClass || "目标类"} 中找不到 ${shortSig(e.missingMethod)}，${e.shadowKind === "field" ? "字段映射" : "方法签名"}与 ${gameTarget} 不匹配`);
      steps.push(`把 ${e.modId || "该模组"} 更新到明确支持 Minecraft ${gameTarget} 和当前加载器的构建`);
      steps.push(`没有兼容构建时暂时移除 ${e.modId || "该模组"}；不要单独降级或删除 Minecraft 游戏核心 jar`);
    } else if (e.missingMethod) {
      const sig = shortSig(e.missingMethod);
      steps.push(
        A([
          `${e.modId || "该模组"} 的 ${e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 里找不到 ${sig}（方法签名对不上）`,
          e.mixinTargetJar ? `；被注入的是 ${e.mixinTargetJar}，它的这个 API 变了` : "",
          "，属于兼容补丁和目标类所在模组版本错位",
        ]).join("")
      );
      steps.push(
        e.mixinTargetJar
          ? `把 ${e.modId || "该模组"} 更新到支持 ${e.mixinTargetJar} 当前版本的构建；实在没有更新，就先把 ${e.mixinTargetJar} 降回 ${e.modId || "该模组"} 支持的版本`
          : `更新 ${e.modId || "该模组"} 到与当前目标类所在模组版本匹配的版本`
      );
      steps.push(`两者仍不配套就移除 ${e.modId || "该模组"}（兼容补丁），保留目标类所在模组本体`);
    } else if (e.injectConflictKind && e.redirectMod) {
      const cm2 = e.injectConflictMod || e.modId || "该模组";
      const rm2 = e.redirectMod;
      steps.push(`${cm2} 和 ${rm2} 都想改游戏里同一段代码，${rm2} 先占了位置，${cm2} 的改动被丢掉，随后${e.failedMod ? ` ${e.failedMod} ` : ""}出现失败；这两个模组一般不能同时用`);
      steps.push(`先试试删掉 ${cm2} 再启动（日志里是它被跳过的一方）；如果必须留着 ${cm2}，那就改成删掉 ${rm2}`);
      steps.push(`两个都想留的话，去发布页看看有没有互相适配的新版本，更新后还冲突就只能留一个`);
    } else if (e.injectionFailed) {
      steps.push(`先把 ${e.modId || "该模组"} 更新到适配当前游戏版本的构建${e.scannedZero ? "，并确认零注入点不等于目标类缺失" : ""}`);
      if (e.failedMod) steps.push(`没有更新就移除 ${e.modId || "该模组"}，不要删 ${e.failedMod} 本体`);
      else if (e.scannedZero) steps.push(`更新 ${e.modId || "注入方"}，并在日志中核对 Scanned 0 target(s)${refmapLabel(e) ? ` 与 refmap ${refmapLabel(e)} 的使用情况` : ""}；仍失败再暂时移除`);
      else steps.push(`没有更新就移除 ${e.modId || "该模组"}，先保证能启动`);
    } else if (e.injectKindByMethod && e.injectorMethod) {
      const cm3 = e.injectKindByMethod;
      steps.push(
        e.scannedZero
          ? `更新 ${cm3}，并核对其 ${e.injectorMethod} 注入点与 Scanned 0 target(s)${refmapLabel(e) ? `、refmap ${refmapLabel(e)}` : ""} 是否对应当前构建`
          : `更新 ${cm3}，并核对其 ${e.injectorMethod} 注入点的目标与常量位置`
      );
      steps.push(`先把 ${cm3} 更新到当前 Minecraft 版本的最新构建，别用其它版本的 jar`);
      steps.push(`还在同一处报错，就把同样修改这个界面的模组一起更新；仍旧冲突就二选一移除 ${cm3}`);
      steps.push("先保留被注入的目标类所在模组，核对修改同一界面的模组及兼容补丁的版本");
    } else if (e.accessorField) {
      const tgt = (e.accessorTarget || "").split(".").pop();
      const ak = /METHOD|INVOKER/i.test(e.accessorKind || "") ? "方法" : "字段";
      steps.push(`${e.modId || "该模组"} 的 ${e.mixinName || "Mixin"} 要找${ak} ${e.accessorMember || e.accessorField}${tgt ? `（${tgt}）` : ""}，目标类里没有，属于访问器与目标版本不匹配`);
      steps.push(`核对 ${e.modId || "该模组"} 的发布说明，选择支持当前 Minecraft、加载器及目标类所在模组 API 的版本`);
      steps.push(`没有对应更新就移除 ${e.modId || "该模组"}`);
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
      const mixinMod = e.modId || "该模组";
      const mixinTarget = e.targetClass && !/^(?:json|APPLY)$/i.test(e.targetClass) ? e.targetClass : "";
      steps.push(`先把 ${mixinMod} 更新到与当前 Minecraft 版本配套的构建；需修复 ${e.mixinName || "Mixin"}${mixinTarget ? `（目标 ${mixinTarget}）` : ""}的${kind}`);
      steps.push(`没有兼容更新就备份并暂时移除 ${mixinMod}${mixinTarget ? `，或换回支持 ${mixinTarget} 当前版本的旧构建` : ""}，再启动验证`);
      steps.push("更新后重新触发原操作验证；若仍失败，保留完整注入堆栈和 refmap 信息反馈维护者");
    } else if (e.redirectMod && (!e.modId || e.redirectMod === e.modId || e.redirectSource === e.modId)) {
      steps.push(`日志里 ${e.modId || "该模组"} 和 ${e.redirectMod} 都在重定向同一个方法，后加载的注入失败`);
      steps.push(`把 ${e.modId || "该模组"} 或 ${e.redirectMod} 更新到互相兼容的版本`);
      steps.push(`二选一：不需要 ${e.modId || "该模组"} 就移除它，或移除 ${e.redirectMod}`);
    } else if (e.redirectMod) {
      steps.push(`把 ${e.modId || "该模组"} 更新到当前游戏版本；日志里另有它和 ${e.redirectMod} 的重定向冲突，但不一定是本次崩因`);
      steps.push(`更新后仍失败，再把 ${e.modId || "该模组"} 和 ${e.redirectMod} 二选一移除`);
      steps.push(`确认所有模组都是同一 Minecraft 版本`);
    } else if (e.scannedZero) {
      steps.push(`把 ${e.modId || "该模组"} 换成支持当前 Minecraft 版本的构建`);
      steps.push(`没有对应版本就移除 ${e.modId || "该模组"}，不要靠删其它模组硬凑`);
    } else if (e.classTransformers && e.classTransformers.length) {
      const tName = e.classTransformers[0].name || "类转换器";
      steps.push(`实例装了 ${tName}：先移除 ${tName} 再试，它会改写原版类，和很多模组的 Mixin 冲突`);
      steps.push(`不想删 ${tName} 就移除 ${e.modId || "该模组"}，或换成兼容版本`);
      steps.push("确认所有模组都是同一 Minecraft 版本");
    } else {
      steps.push(e.modId ? `先更新 ${e.modId} 到支持当前 Minecraft 的构建` : "看堆栈里的 TRANSFORMER/<模组>@ 或 Mixin 配置文件名，先更新那个模组");
      steps.push(e.mixinDetail || /could not find any targets|No candidates were found/i.test(e.mixinException || "")
        ? `核对 ${e.mixinName || "失败 Mixin"} 的注入点是否仍存在于 ${e.targetClass || "目标类"}；目标类已更新时，${e.modId || "该模组"} 需要同步更新`
        : `若更新 ${e.modId || "该模组"} 后仍在 ${e.targetClass || "目标类"} 注入失败，再核对日志中其它同时改写该类的模组`);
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
      fault: e.shadowStaticMismatch
        ? `${e.modId || "涉及模组"} 的 @Shadow 字段修饰符与目标类不匹配`
        : e.conflictMixin && e.mergedConflictMod
        ? `Mixin 注入冲突（${e.modId || "涉及模组"} 与 ${e.mergedConflictMod}）`
        : e.missingMethod && e.shadowKind
        ? `Mixin 的 @Shadow ${e.shadowKind} ${e.missingMethod} 与目标类不匹配${e.modId ? `（${e.modId}）` : ""}`
        : e.castMixinExtras
          ? `MixinExtras 类型不匹配（转换 ${e.targetClass || "目标类"} 失败）`
        : e.initClass && !e.modId
          ? `Mixin 注入失败（初始化 ${e.initClass.split(".").pop()} 时）`
        : e.injectConflictKind && e.redirectMod
          ? `Mixin 注入冲突（${e.injectConflictMod || e.modId || "涉及模组"} 与 ${e.redirectMod} 改同一处）`
        : e.injectKindByMethod && e.injectorMethod
          ? `Mixin ${e.injectorKind || "注入"}没有命中（${e.injectKindByMethod} 的 ${e.injectorMethod}）`
        : e.accessorField
          ? `Mixin 的 ${/METHOD|INVOKER/i.test(e.accessorKind || "") ? "@Invoker 找不到方法" : "@Accessor 找不到字段"} ${e.accessorMember || e.accessorField}${e.targetClass || e.accessorTarget ? `（${e.targetClass || e.accessorTarget}）` : ""}${e.modId ? `（${e.modId}）` : ""}`
        : e.injectionFailed && !e.missingMethod
          ? (e.failedMod ? `模组 ${e.failedMod} 初始化失败（${e.modId || "涉及模组"} 的 Mixin 注入不进去）` : `Mixin 注入失败（${e.modId || "涉及模组"} 的 ${e.mixinName || "Mixin"}）`)
        : e.mixinTargetVanilla && e.missingMethod
          ? `${e.modId || "涉及模组"} 与 Minecraft ${e.mixinTargetVersion || e.mcVersion || e.gameVersion || "当前版本"} 不兼容（${e.targetClass ? `${e.targetClass} 的` : "核心方法 "}${shortSig(e.missingMethod)} 不存在）`
        : e.missingMethod && e.mixinException
          ? `兼容补丁 ${e.modId || "涉及模组"} 注入失败（在${e.mixinTargetJar ? ` ${e.mixinTargetJar}` : e.targetClass ? ` ${e.targetClass.split(".").pop()}` : "目标类所在模组"} 里找不到方法 ${shortSig(e.missingMethod)}）`
        : e.mixinMissingRefClass && e.modId
          ? `兼容补丁 ${e.modId} 与 ${modIdFromClass(e.mixinMissingRefClass)} 版本不匹配`
        : e.modId ? `Mixin 注入失败（${e.modId}）` : "Mixin 注入失败",
      evidence: e.shadowStaticMismatch
        ? `${e.finalEvidence?.raw || e.mixinDetail || "@Shadow STATIC modifier does not match"}；目标类中同名字段存在，不匹配的是 STATIC 修饰符`
        : e.invalidDescriptor && e.mixinDetail && /Expected\b/.test(e.mixinDetail) && /\bfound\b/.test(e.mixinDetail)
        ? A([
            `${e.modId || "涉及模组"} 的 ${e.mixinConfig || e.mixinName || "Mixin"}${e.targetClass ? `（目标 ${e.targetClass}）` : ""} 注入失败`,
            `：${e.mixinDetail}${e.mixinException ? `（${e.mixinException}）` : ""}`,
          ]).join("")
        : e.modifyArgMethod
        ? `${e.modId || "涉及模组"} 的 ${e.mixinConfig || "Mixin"} 中 ${e.modifyArgOwner}.${e.modifyArgMethod} 的 @ModifyArg 指定第 ${e.modifyArgIndex} 个参数为 ${e.modifyArgExpectedType}，但该位置实际是 ${e.modifyArgActualType}；完整参数列表：(${e.modifyArgActual})`
        : e.missingMethod && e.shadowKind
        ? `${e.modId || "涉及模组"} 的 ${e.mixinName || "Mixin"} 的 @Shadow ${e.shadowKind} ${e.missingMethod} 在 ${e.targetClass || "目标类"} 里不存在`
        : e.castMixinExtras
          ? `${e.mixinJar || e.modId || "涉及模组"} 预转换 ${e.targetClass || "目标类"} 时，MixinExtras${e.mixinExtrasVer ? ` ${e.mixinExtrasVer}` : ""} 的 FactoryRedirectWrapperMixinTransformer 抛出 ${e.fromClass} cannot be cast to ${e.toClass}`
        : e.initClass && !e.modId
          ? `${e.initClass} 的静态初始化触发 Mixin 转换并抛出 MixinTransformerError${e.mixinDetail ? `（${e.mixinDetail}）` : ""}${e.initFrame ? `；栈顶是 ${e.initFrame} 的静态初始化，日志没有给出具体冲突的 Mixin` : "；日志没有给出具体冲突的 Mixin"}`
        : e.injectConflictKind && e.redirectMod
          ? A([
              `${e.injectConflictMod || e.modId || "涉及模组"} 的 ${e.injectConflictMixin || e.mixinName || "Mixin"}${e.injectorMethod ? `（${e.injectorMethod}）` : ""} 与 ${e.redirectMod} 的 ${e.redirectMixin || "Mixin"} 同时修改同一个注入点`,
              `，日志显示 @${e.injectConflictKind} conflict. Skipping ${e.injectConflictMod ? `${e.injectConflictMod}.mixins.json:${e.injectConflictMixin}` : ""}${e.injectConflictPriority ? ` with priority ${e.injectConflictPriority}` : ""}, already redirected by ${e.redirectMod}${e.redirectPriority ? `（priority ${e.redirectPriority}）` : ""}`,
              `，随后 ${e.injectorMethod || "该注入"} 的 injection check 0/1 失败`,
              e.failedMod ? `，最终 Failed to create mod instance. ModID: ${e.failedMod}` : "",
            ]).join("")
        : e.injectKindByMethod && e.injectorMethod
          ? A([
              `Critical injection failure: ${e.injectorKind || "Injector"} ${e.injectorMethod}${e.injectorSig || ""} in ${e.injectKindByMethod}.mixins.json:${e.injectMixinByMethod || "Mixin"}`,
              ` failed injection check, (${e.injectionSucceeded || "0"}/${e.injectionTotal || (e.scannedCount != null ? e.scannedCount : 1)}) succeeded. Scanned ${e.scannedCount != null ? e.scannedCount : 1} target(s)${e.scannedZero ? refmapLabel(e) ? `，并使用 refmap ${refmapLabel(e)}` : "" : ""}`,
            ]).join("")
        : e.accessorField
          ? (() => {
              const ak = /METHOD|INVOKER/i.test(e.accessorKind || "") ? "方法" : "字段";
              const ann = ak === "方法" ? "@Invoker" : "@Accessor";
              return A([
                `${e.modId || "涉及模组"} 的 ${e.mixinName || e.mixinConfig || "Mixin"}${e.accessorMethod ? ` 用 ${ann} 方法 ${e.accessorMethod}` : ` 的 ${ann}`} 想${ak === "方法" ? "找方法" : "取字段"} ${e.accessorField}`,
                e.accessorTarget ? `，但 ${e.accessorTarget} 里没有这个${ak}（No candidates were found matching）` : `，但目标类里没有这个${ak}（No candidates were found matching）`,
                e.accessorDetail ? `；日志要求 ${e.accessorDetail}` : "",
                "，属于访问器与目标类版本不匹配",
              ]).join("");
            })()
        : e.injectionFailed && !e.missingMethod
          ? (/Critical injection failure/i.test(e.mixinDetail || "")
              ? A([
                  `${e.modId || "涉及模组"} 的 ${e.mixinConfig || "Mixin"} 中 ${e.mixinName || "Mixin"}`,
                  e.mixinCallback ? ` 的 ${e.mixinCallback}` : "",
                  ` 注入失败：${e.mixinDetail}`,
                  e.targetClass ? `；目标类 ${e.targetClass}` : "",
                ]).join("")
              : A([
                  `${e.modId || "涉及模组"} 的 ${e.mixinName || "Mixin"}`,
                  e.mixinCallback ? ` 回调 ${e.mixinCallback}` : "",
                  ` 注入失败（failed injection check, ${e.injectionSucceeded || "0"}/${e.injectionTotal || (e.scannedCount != null ? e.scannedCount : 1)} succeeded）`,
                  e.targetClass ? `，目标是 ${e.targetClass}` : "",
                  e.scannedZero ? `，日志显示 Scanned 0 target(s)${refmapLabel(e) ? `，并使用 refmap ${refmapLabel(e)}` : ""}` : "",
                  e.failedMod ? `，最终 Failed to create mod instance. ModID: ${e.failedMod}` : "",
                  e.classTransformers && e.classTransformers.length ? `；实例同时装了 ${e.classTransformers[0].name}，日志未证明它导致本次注入失败` : "",
                ]).join(""))
        : e.mixinMissingRefClass
          ? A([
              `${e.modId || "涉及模组"} 的 ${e.mixinConfig || e.mixinName || "Mixin"}（${e.mixinName || "Mixin"}${e.mixinCallback ? `，注入点 ${e.mixinCallback}` : ""}）` ,
              " 预检查时找不到它引用的类 ",
              e.mixinMissingRefClass,
              `（ClassNotFoundException，日志原文：MixinPreProcessorException: Attach error for ${e.mixinConfig || ""}${e.mixinName ? `:${e.mixinName}` : ""}${e.modId ? ` from mod ${e.modId}` : ""}）`,
              `，说明 ${e.modId || "该补丁"} 是按旧版本 ${modIdFromClass(e.mixinMissingRefClass)} 写的，这个类在已安装的新版本里已经不存在`,
            ]).join("")
        : e.mixinException
          ? (e.missingMethod && e.targetClass
              ? `${e.modId || "涉及模组"} 的 ${e.mixinName || e.mixinConfig || "Mixin"} 在目标类 ${e.targetClass} 里找不到匹配 '${e.missingMethod}' 的目标（could not find any targets matching）${e.mixinTargetJar ? `；日志中的 ${e.mixinTargetJar} 是游戏核心 jar，不是第三方模组` : ""}`
              : e.conflictMixin
                ? A([
                    `${e.modId || "涉及模组"} 的 ${e.mixinConfig || e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 注入失败：${e.mixinException}`,
                    e.mergedByRaw ? `，日志原文：${e.mergedByRaw}` : `，日志显示目标被 ${e.conflictMixin} 改过（merged by）`,
                  ]).join("")
                : `${e.modId || "涉及模组"} 的 ${e.mixinConfig || e.mixinName || "Mixin"}${e.targetClass ? ` 在 ${e.targetClass}` : ""} 注入失败：${e.mixinException}${e.mixinStage ? `（Mixin ${e.mixinStage} 阶段）` : ""}${e.mixinDetail ? `（${e.mixinDetail}）` : ""}${e.fatalMixinNpeFrame ? `；插件调用帧 ${e.fatalMixinNpeFrame}` : ""}`)
        : e.redirectMod && (!e.modId || e.redirectMod === e.modId || e.redirectSource === e.modId)
          ? `${e.modId || "涉及模组"} 与 ${e.redirectMod} 同时修改${e.targetClass ? ` ${e.targetClass}` : "同一个类"}，${e.modId || "该模组"} 的注入失败`
        : e.conflictMixin
          ? `${e.modId || "涉及模组"} 的 Mixin 与 ${e.conflictMixin} 在 ${e.targetClass || "同一个类"} 上冲突`
        : e.missingMethod
          ? `${e.modId || "涉及模组"} 的 ${e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 里找不到 ${e.shadowKind ? `@Shadow ${e.shadowKind} ` : ""}${e.missingMethod}`
          : e.scannedZero
            ? `${e.modId || "涉及模组"} 的 ${e.mixinName || "Mixin"} 没有找到匹配的注入点（Scanned 0 target(s)）${e.targetClass ? `，目标类 ${e.targetClass} 已进入 Mixin 处理` : ""}`
            : e.modId
                ? `模组 ${e.modId} 的 ${e.mixinName || "Mixin"} 注入失败${e.targetClass ? `（目标 ${e.targetClass}）` : ""}${e.classTransformers && e.classTransformers.length ? `，实例同时装了 ${e.classTransformers[0].name}` : ""}`
                : e.mixinName
                  ? `注入点来自 ${e.mixinName}${e.targetClass ? `（目标 ${e.targetClass}）` : ""}，入口异常只是外层包装`
                  : getFact(e, "logHasInvalidMixin", false) ? "出现 Mixin apply failed / InvalidMixinException" : "出现 Mixin apply failed 等注入失败信息",
      steps: A(steps),
      notes: e.warningOnly
        ? ["后台执行器记录了这次 Mixin 失败，后续加载仍在继续；日志没有记录崩溃报告或失败退出码，不能断言客户端进程已经崩溃"]
        : e.injectConflictKind && e.redirectMod
        ? A([
            `真正致命的是 ${e.injectConflictMod || e.modId || "涉及模组"} 与 ${e.redirectMod} 的 @${e.injectConflictKind} 冲突（${e.injectConflictMod || e.modId || "涉及模组"} 被跳过、注入检查失败），不是 Java/内存问题`,
            e.failedMod ? `日志里 “Failed to create mod instance. ModID: ${e.failedMod}” 是上游冲突后的连带失败，不应据此替换根因或单独归因于 ${e.failedMod}；先解决上述注入冲突` : "",
            "不要删被注入的核心模组本体；先二选一移除冲突的兼容模组",
          ])
        : e.mixinNpe
        ? [
            `这是 ${e.modId || "该模组"} 的 Mixin 插件调用加载器 API 时失败：ModList.get() 返回 null，不能通过删除其它模组或修改存档解决`,
            "更新或移除日志点名的注入方；不要把目标类所在模组当成根因",
          ]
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
        : e.nonFatalCompanion
          ? [
              "日志明确说明 Crash Assistant 启动失败不影响主游戏进程；它不是最终 Mixin 崩溃根因",
            ]
          : undefined,
    };
  }

  if (e.type === "shader_registration_mixin") {
    const mod = e.modId || "该模组";
    return {
      fault: `${mod} 的着色器注册 Mixin 回调失败（并非着色器源码编译 / 链接错误）`,
      evidence: A([
        e.shaderResource ? `${e.shaderResource} 注册失败` : "模组着色器注册失败",
        e.shaderRegistrationDetail ? `：${e.shaderRegistrationDetail}` : "",
        e.shaderCallback || e.shaderFrame ? `；取消回调栈：${e.shaderCallback || e.shaderFrame}` : "",
        "；CancellationException 来自 Mixin 回调取消机制，日志没有给出 GLSL 编译或链接错误",
      ]).join(""),
      steps: [
        `先把 ${mod} 更新到支持当前 Minecraft、加载器和渲染模组组合的构建；没有兼容更新就备份并临时移出它`,
        `保留 ${e.shaderResource || "着色器资源"}、${e.shaderRegistrationDetail || "not cancellable"} 及完整 CancellationException 取消回调栈，反馈给 ${mod} 维护者`,
        `更新后重新注册或重新进入游戏验证；若曾替换同名 shader，同时恢复默认资源包做对照`,
      ],
      notes: ["根因线索是着色器注册路径上的 Mixin 取消回调；不能把它描述成着色器源码编译失败或链接失败，也不要先改 GLSL 语法"],
    };
  }

  if (e.type === "mod_integration_error") {
    const mod = e.modId || "该模组";
    const integration = /cloth-config/i.test(e.integrationDetail || "") ? "cloth-config" : "日志点名的集成组件";
    return {
      fault: `${mod} 的可选集成组件未加载`,
      evidence: `${mod}：${e.integrationDetail || "集成组件未加载"}${e.auth401Warning ? "；同篇日志的账号认证 HTTP 401 是独立问题，不能覆盖这次模组初始化失败" : ""}`,
      steps: [
        `更新 ${mod} 及${integration}的兼容组合，使两者支持同一 Minecraft 与加载器版本`,
        `若没有兼容组合，备份后临时移出 ${mod} 再启动，确认是否能绕过该集成失败`,
        e.auth401Warning ? "账号认证 401 另行重新登录检查；它与本次集成错误分开处理" : `重新启动后确认不再出现 ${e.integrationDetail || "该集成错误"}，并保留完整初始化堆栈`,
      ],
      notes: [`${integration} 未加载是当前集成线索；401 独立存在，不应把重登当作模组集成失败的替代修复`],
    };
  }

  if (e.type === "shader_precision_missing") {
    const mod = e.precisionMod || "该模组";
    return {
      fault: /Language version/i.test(e.precisionDetail || "") ? `${mod} 的着色器语言版本不被当前编译器支持（${e.precisionResource || "对应着色器"}）` : `${mod} 的着色器资源需要当前后端不支持的精度声明（${e.precisionResource || "对应着色器"}）`,
      evidence: `${e.precisionResource || "着色器资源"} 报精度限定符缺失${e.precisionDetail ? `：${e.precisionDetail}` : ""}；这是着色器资源与图形后端能力不匹配，不是空指针异常`,
      steps: [
        `先更新 ${mod} 到支持当前 Minecraft 与渲染器的构建，并重新启动验证`,
        "在测试副本中更新启动器与系统图形驱动，或换用支持该精度声明的渲染器做对照",
        "若仍复现，用默认资源包和关闭光影的配置确认是否由该资源触发，并保留资源名与完整错误反馈维护者",
      ],
      notes: ["不要套用可选取值或空指针修复方案；日志未证明精度问题由模组文件损坏导致"],
    };
  }

  if (e.type === "shader") {
    if (e.warningOnly) {
      return {
        fault: "着色器编译失败，但渲染器已回退并继续运行",
        evidence: A([
          e.finalEvidence?.raw || e.shaderCompile || e.shaderRaw || "着色器编译失败",
          /using normal pipeline|disabling shaders/i.test(`${e.finalEvidence?.raw || ""} ${e.shaderRaw || ""}`) ? "；日志明确说明已回退到正常管线或关闭光影" : "",
        ]).join(""),
        steps: [
          "本次无需以移除模组作为必要修复；先保留日志并观察是否重复出现",
          "若再次影响游戏，再核对着色器提供方与渲染器/GPU 驱动版本，优先更新到兼容构建",
          "问题持续时可在测试副本中关闭对应着色器功能做对照，不要直接删除存档",
        ],
        notes: ["这是已捕获并恢复的运行时警告，不是进程崩溃；早期认证或网络问题不能替代这条渲染证据"],
      };
    }
    if (e.shaderReload) {
      return {
        fault: `最终渲染阶段着色器重载失败${e.shaderMod ? `（Mixin 来源 ${e.shaderMod}）` : ""}`,
        evidence: A([
          e.finalEvidence?.raw || "java.lang.RuntimeException: could not reload shaders",
          e.shaderMixinConfig ? `；最终调用链标注 ${e.shaderMixinConfig}` : "",
          e.finalEvidence?.raw ? "" : "；日志没有给出具体 GLSL 行号，不能据此断言某个渲染模组单独损坏",
        ]).join(""),
        steps: [
          "先关闭光影/着色器包并恢复默认资源包，确认是否能绕过这次重载失败",
          "检查系统更新和渲染器兼容性，可换用设备支持的渲染器做对照测试",
          "核对光影包是否支持当前 Minecraft 和渲染模组版本；仍复现时保留最终渲染异常栈反馈对应光影或渲染组件维护者",
        ],
        notes: [
          e.warningOnly ? "游戏仍继续运行，这是已捕获的着色器重载警告；早期认证/网络警告不能替代这条更晚的渲染证据" : e.authCompanion ? "最终 shader reload 崩溃压过早期 HTTP 401；认证错误不是这次退出的直接原因，不应作为首要修复" : "最终渲染阶段的 shader reload 是本次崩溃现场，早期警告不能替代它",
          "Mixin 标注只说明代码改写位置，不能单独证明该 Mixin 所属模组就是根因",
        ],
      };
    }
    if (e.shaderLink) {
      if (/asyncparticles/i.test(`${e.shaderMod || ""} ${e.shaderCaller || ""} ${e.finalAttributedFrame || ""}`)) {
        const mod = e.shaderMod || "AsyncParticles";
        const versionMismatch = /shader version mismatch/i.test(e.shaderLink);
        return {
          fault: `AsyncParticles 的 GPU 粒子着色器${versionMismatch ? "版本不匹配" : "链接失败"}（${mod}；GLSL 程序链接失败）`,
          evidence: A([
            `Link error: ${e.shaderLink}`,
            e.shaderClass ? `；失败在 ${e.shaderClass}` : "",
            e.shaderCaller ? `；调用链 ${e.shaderCaller}` : "",
            e.shaderJar ? `（${e.shaderJar}）` : "",
            "，发生在 AsyncParticles 自带的粒子着色器链接阶段",
          ]).join(""),
          steps: [
            "先在 AsyncParticles 配置中关闭 GPU 粒子加速，确认是否改用 CPU 路径后不再崩溃",
            `把 ${mod} 更新到与当前 Minecraft、Forge 和渲染器兼容的构建；没有对应构建就暂时移出它验证`,
            "核对当前渲染器/图形后端与该 AsyncParticles GPU 加速功能的兼容性，可切换图形后端做对照",
            "仍复现时保留完整着色器链接堆栈，向 AsyncParticles 维护者反馈当前游戏、加载器和渲染器版本",
          ],
          notes: [
            `直接错误是 AsyncParticles 自带 GPU 粒子着色器${versionMismatch ? "版本不匹配" : "链接失败"}，不是缺前置或存档损坏`,
            "这份日志没有证明 Sodium、Iris 或其它模组是根因，不应把升级它们或批量移除其它模组作为首要修复",
          ],
        };
      }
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
        notes: [getFact(e, "logHasFabricApi", false) ? "这不是缺前置模组，移除 fabric-api 无效" : "这不是缺前置模组，移除其它模组无效"],
      };
    }
    if (e.shaderCompile) {
      const mod = e.shaderMod || "";
      const diagnostics = String(e.shaderError || "").split(/\r?\n/).filter((line) => /ERROR:/.test(line)).slice(0, 3);
      const invalidVersion = /Invalid shader version number|Profile .* is not available|Language version/i.test(e.shaderError || "");
      const languageMismatch = String(e.shaderError || '').match(/Language version\s+'([^']+)'\s+unknown,[^\n]*only supports up to version\s+'([^']+)'/i);
      return {
        fault: languageMismatch
          ? `${mod || "该模组"} 的着色器要求 GLSL ${languageMismatch[1]}，当前编译器只支持到 ${languageMismatch[2]}`
          : `${invalidVersion ? "着色器版本/核心配置不被当前驱动接受" : "模组着色器编译失败"}${mod ? `（${mod}）` : ""}`,
        evidence: A([
          e.shaderCompile,
          ...diagnostics,
          e.shaderClass ? `，失败在 ${e.shaderClass}` : "",
          e.shaderJar ? `（${e.shaderJar}）` : "",
          languageMismatch ? `；错误明确来自 GLSL ${languageMismatch[1]} 与 ${languageMismatch[2]} 的语言版本不兼容，后续 uint / 变量报错是连带诊断` : "；这是模组着色器初始化时的真实编译诊断，不是缺前置",
        ]).join(""),
        steps: A([
          mod ? `核对 ${mod} 的发布说明，换用支持当前渲染后端/GPU 驱动编译能力的构建；不要只修改 shader 文件强行降版本` : "核对提供该着色器的模组或资源包与当前渲染后端是否配套",
          languageMismatch ? "在测试副本中切换渲染器或图形后端做对照，确认哪套编译器支持该 GLSL 版本；更新驱动只能作为辅助检查" : "核对 GPU 驱动与当前渲染后端是否支持该着色器阶段",
          "恢复默认资源包并关闭光影后复测，排除覆盖同名 shader 的资源包",
          "仍失败时保留完整 Shader compilation log 反馈模组或渲染组件维护者",
        ]),
        notes: [languageMismatch
          ? `直接原因是 GLSL ${languageMismatch[1]} 不被仅支持到 ${languageMismatch[2]} 的编译器接受，不是普通缺前置或图片帧尺寸问题`
          : getFact(e, "logHasFabricApi", false) ? "这不是缺前置模组，移除 fabric-api 无效" : "这不是缺前置模组，移除其它模组无效"],
      };
    }
    if (e.shaderId || e.shaderFile) {
      const mod = e.shaderMod || (e.shaderId ? e.shaderId.split(":")[0] : "");
      return {
        fault: `${/cancellable|cancellation/i.test(e.shaderError || "") ? "模组着色器注册失败" : "模组着色器编译失败"}${mod ? `（${mod}）` : ""}`,
        evidence: A([
          e.shaderFile || (e.shaderId ? `Invalid ${e.shaderId}` : ""),
          e.shaderStage ? `：${e.shaderStage} program 注册失败` : "：着色器注册或加载失败",
          e.shaderError ? `，${e.shaderError}` : "",
          mod ? `（模组 ${mod}）` : "",
        ]).join(""),
        steps: A([
          mod ? `把模组 ${mod} 更新到支持当前 Minecraft、渲染与 Mixin 实现的构建；没有更新就暂时移除` : "更新或暂时移除提供该着色器的模组",
          "移除后确认能进游戏，再向作者反馈这份着色器错误",
          "资源包/光影包替换了同名 shader 时，也先换回默认包",
          "不要先删存档，这是启动时的着色器加载问题",
        ]),
        notes: [/cancellable|cancellation/i.test(e.shaderError || "")
          ? "直接异常指向着色器注册时的 Mixin 回调，不是缺前置或显卡驱动损坏"
          : "错误发生在模组着色器加载阶段，改视频设置通常无效"],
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

  if (e.type === "vulkan_descriptor_allocation_failed") {
    return {
      fault: "Vulkan descriptor set 分配失败",
      evidence: A([e.finalEvidence?.raw || "Failed to allocate descriptor set from new pool", e.vulkanFrame ? `；${e.vulkanFrame}` : ""].filter(Boolean)).join(''),
      steps: [
        "保留完整 descriptor set 分配失败栈与驱动版本，在测试副本中切回 OpenGL 验证是否为 Vulkan 后端专属",
        "更新或校正 Vulkan 驱动及 renderpearl/Vulkan 兼容组件，核对当前游戏版本的支持情况",
        "降低渲染距离、光影或 OIT 负载做对照，确认高负载下是否更易触发",
        "日志没有点名责任模组，不要按注册表加载失败或战利品表问题修复",
      ],
      notes: [`失败帧 ${e.vulkanFrame || "VulkanCommandEncoder.allocateDescriptorSet"}；只证明 Vulkan 分配阶段失败`],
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
    if (e.oomNativeBuffer) {
      return {
        fault: `原生顶点缓冲区扩容失败${e.oomMod ? `（${e.oomMod}）` : ""}${e.oomUnresolved ? "，未记录最终进程状态" : ""}`,
        evidence: A([
          e.nativeAllocRaw || "OutOfMemoryError",
          e.oomCaller ? `；分配调用类 ${e.oomCaller}` : "",
          e.oomMod ? `；对应模组 ${e.oomMod}` : "",
          "；栈经过 LWJGL MemoryUtil 的缓冲区重新分配，日志没有给出 Java heap space，不能按 Java 堆耗尽处理",
        ]).join(""),
        steps: [
          "关闭不需要的后台应用并记录系统可用内存，再重新进入世界复测",
          "降低渲染距离并暂时关闭光影做对照，减少同时构建的区块与顶点数据量",
          e.oomMod ? `核对 ${e.oomMod} 与 Minecraft、LWJGL 的兼容构建；仍复现时在备份实例中单独更新它` : "核对渲染模组与 Minecraft、LWJGL 的兼容构建",
          "保留完整 OOM 调用栈反馈渲染模组维护者；不要仅凭这条错误直接增大 -Xmx",
        ],
        notes: [A([
          e.nativeAllocKind ? `失败类型是 ${e.nativeAllocKind}` : "失败发生在原生缓冲区重新分配路径",
          e.totalMB != null && e.freeMB != null ? `；日志记录物理内存 ${e.totalMB}M，空闲 ${e.freeMB}M` : "；日志没有给出物理内存总量",
          "；没有 Java heap space 证据",
        ]).join("")],
      };
    }
    const xmx = e.xmxMB ? `-Xmx${e.xmxMB}M` : "";
    // 机器总内存的 50% 是给 Java 堆的上限建议，四舍五入到 256M；
    // 这个值必须比当前 -Xmx 明显更小，否则“调小到 X”等于没减
    const memWhere = e.mobile
      ? "在 FCL「设置 → 游戏内存」里改"
      : "在启动器的实例设置 / JVM 参数里改 -Xmx";
    return {
      fault: xmx && e.totalMB
        ? (e.freeMB
            ? `内存不够用：电脑总内存 ${e.totalMB}M，给 Java 分了 ${e.xmxMB}M，原生内存分配失败时系统只剩 ${e.freeMB}M 空闲`
            : `内存不够用：给 Java 分了 ${e.xmxMB}M，但系统无法再分配`)
        : e.nativeAllocRaw
          ? "原生内存分配失败（物理内存是否不足未确认）"
          : "内存不够用（Java 向系统申请内存失败）",
      evidence: A([
        e.nativeAllocRaw || (e.allocBytes
          ? `Native memory allocation failed to allocate ${e.allocBytes} bytes`
          : "Java 向系统申请内存失败"),
        e.oomPurpose && !e.nativeAllocRaw?.includes(e.oomPurpose) ? `（${e.oomPurpose}）` : "",
        e.totalMB && e.freeMB
          ? `；Memory: system-wide physical ${e.totalMB}M (${e.freeMB}M free)`
          : "",
        xmx ? `；启动参数设了 ${xmx}` : "",
      ]).join(""),
      steps: A([
        e.totalMB && e.freeMB
          ? xmx
            ? `把最大内存从 ${e.xmxMB}M 调小（${memWhere}），别超过电脑总内存的一半，给系统和游戏的原生库留出余量`
            : "把最大内存（-Xmx）调小，一般别超过电脑总内存的一半，给系统和游戏的原生库留空间"
          : "先关闭不需要的后台程序并记录系统可用内存；不要仅凭这次原生分配失败断定物理内存不足",
        xmx
          ? `把浏览器、其它游戏、视频软件关掉，给系统空出内存（当前 -Xmx${e.xmxMB}M${e.freeMB ? `，分配失败时系统只剩 ${e.freeMB}M 空闲` : ""}）`
          : "启动前把浏览器、其它游戏、视频软件关掉，给系统空出内存",
        e.totalMB && e.freeMB ? "内存还是不够，就换更小的整合包，或减少模组数量、降低渲染距离" : "若系统仍有余量，结合 hs_err 检查进程地址空间或特定库是否持续分配/泄漏",
        "改完重启游戏再试；仍失败时结合 hs_err 的线程栈排查持续分配原生内存的模组或库",
      ]),
      notes: [
        e.totalMB && e.freeMB
          ? "日志给出了系统和 JVM 内存信息，但原生 mmap 分配已经失败；不能据此排除原生内存分配过量或地址空间不足"
          : "日志没有给出物理内存总量或可用量，不能仅凭这次原生分配失败断定物理内存不足，也不能排除进程地址空间或特定库泄漏",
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
        ...(/xaero/i.test(`${(e.conflictMods || []).join(" ")} ${e.mixinConfig || ""}`)
          ? ["Xaero 的普通版和 Fair-Play 版可能共用同名 Mixin 配置，请核对本次冲突的两个 jar"] : []),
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
        "该模组多半只支持特定 Minecraft 版本或它的世界生成配置与当前版本不配套，更新到对应当前版本的构建再装回去",
        "没有更新就暂时不用它，或者开一个不用它的新世界；已有存档的区块生成仍会触发同一个错误",
        "崩溃发生在生成新区块时，不是内存不够也不是显卡问题，不要删存档",
      ]),
      notes: [
        "日志前面若有 mixin @Shadow / 注入失败的 WARN，那只是启动期的警告，不是这次退出的原因",
      ],
    };
  }

  if (e.type === "mod_sort_failed") {
    return {
      fault: "Forge 模组依赖排序失败，检测到循环依赖",
      evidence: `日志在最终异常栈出现前以 Mod Sorting failed. Detected Cycles: ${e.sortCycleEvidence || "依赖环"} 结束${e.sortCycleCount ? `，可辨识 ${e.sortCycleCount} 组循环` : ""}`,
      steps: [
        "先修复日志点名的循环依赖组合：更新或回退其中一方，使依赖关系不再成环",
        "若日志没有给出完整环路径，备份 mods 后对半移出模组定位，恢复到没有循环依赖的组合",
        "重新启动并保留完整日志；仍失败时把 Detected Cycles 原文和完整模组清单反馈给整合包维护者",
        "不要只按模组对象的哈希值删除文件；哈希不是模组 ID，不能据此识别具体 jar",
      ],
      notes: ["排序失败和依赖环是日志已证明的加载阻塞；日志随后截断，不能断言是某个具体模组先抛异常"],
    };
  }

  if (e.type === "mod_registration_failed") {
    const rows = e.loadingErrors || [];
    return {
      fault: rows.length ? `模组加载失败：${rows.map((x) => x.mod).join("、")} 在注册阶段发生状态冲突` : "模组注册阶段发生状态冲突",
      evidence: rows.length
        ? rows.map((x) => `- ${x.mod} has failed to load correctly；${x.errorType}: ${x.message}`).join("\n")
        : "Kilt: Failed to load NeoForge mods!；ModLoadingException: Loading errors encountered",
      steps: rows.flatMap((x) => /Registry is already frozen/i.test(x.message)
        ? [`更新 ${x.mod} 或与它配套的 Kilt/NeoForge 兼容层，避免在注册表已冻结后继续注册内容`, `临时移出 ${x.mod} 验证是否恢复启动，确认这个注册时序冲突的归属`]
        : /GameOptions has already been initialised/i.test(x.message)
          ? [`更新 ${x.mod} 或配套兼容层，避免重复初始化 GameOptions`, `临时移出 ${x.mod} 验证；不要删除游戏存档或重装 Minecraft 本体`]
          : [`核对 ${x.mod} 与 Kilt、NeoForge 和其余模组的版本，更新到相互兼容的构建`])
        .concat([
          "保留这段最终 ModLoadingException 和完整模组清单反馈整合包维护者",
          "后台账号 401 或网络异常不是这次模组注册失败的原因，不要只执行重新登录",
        ]),
      notes: ["最终失败发生在模组构造/注册阶段；早期错误不能覆盖这里的两条最终失败记录"],
    };
  }

  if (e.type === "registry_parse_fail") {
    const items = e.regParseItems || [];
    const groups = e.regParsePacks?.length ? e.regParsePacks : Array.from(new Set(items.map((it) => it.pack.split(/[\\/]/).pop()))).map((pack) => ({ pack, count: items.filter((it) => it.pack.split(/[\\/]/).pop() === pack).length, examples: [] }));
    const packs = groups.length ? groups.map((g) => g.pack) : [];
    const genericLoaderPack = packs.length === 1 && /^(?:fabric|forge|neoforge|minecraft)$/i.test(packs[0]);
    const namespaces = Array.from(new Set(items.map((it) => String(it.resource || "").split(":")[0]).filter(Boolean)));
    const owners = genericLoaderPack ? namespaces : packs;
    // fabric/forge 只是加载器内置包名，不是注册表数据的业务归属；优先展示资源命名空间。
    const reg = genericLoaderPack ? "" : e.regParseRegistry;
    const packLabel = genericLoaderPack ? namespaces.join("、") : packs.join("、");
    return {
      fault: A([
        "注册表数据文件解析失败",
        owners.length ? `（${owners.join("、")}）` : "",
        reg ? `：${reg}` : "",
      ]).join(""),
      evidence: A([
        "崩溃报告是 Failed to load registries due to above errors；日志里注册表加载阶段报：",
        groups.map((g) => `\n- ${genericLoaderPack ? packLabel : g.pack}：${g.count} 个文件解析失败${g.examples?.length ? `，例如 ${g.examples.join("、")}` : ""}`).join(""),
      ]).join(""),
      steps: A([
        packs.length
          ? `把 ${packLabel} 更新到支持当前 Minecraft 版本的完整构建（这些数据文件在当前游戏版本里解析失败，不能只修最先报错的一个包或文件）`
          : "把日志里 Failed to parse 点名的那个模组更新到支持当前 Minecraft 版本的构建",
        groups.length > 1 ? "若某个包已经是最新版，在测试副本中仅临时移出该包验证，确认它是否与其它数据包存在覆盖或版本配套问题" : "若已经是最新版，检查是否有其它数据包覆盖了日志点名的注册表文件（resourcepacks / datapacks），移除冲突数据包再试",
        `全部涉及 ${packLabel} 的配套版本后重新启动；仍失败时按数据包分别保留 Failed to parse 原文反馈维护者`,
        "不要只删崩溃报告：崩溃报告只是汇总，原因在日志里各数据包的 Failed to parse 行",
      ]),
      notes: [
        "这是模组自带的数据文件在当前游戏版本里解析不了，不是 Java 或内存问题",
        e.regParseAlsoModInstance
          ? "前面那条 Failed to create mod instance 的模组实例创建失败是另一件事，但这次真正让游戏退出的是注册表加载失败"
          : "",
      ].filter(Boolean),
    };
  }

  if (e.type === "model_layer_missing") {
    const owner = e.modId || "涉及模组";
    return {
      fault: `${owner} 的模型层定义缺失（${e.modelLayer}）`,
      evidence: A([
        `IllegalArgumentException: No model for layer ${e.modelLayer}`,
        `；渲染时创建模型层失败，调用栈定位到 ${e.finalAttributedFrame || owner}`,
        e.modelLayerOwner === owner ? `；模型层/注入配置指向 ${owner}` : "",
        e.mixinConfig ? `；真实注入帧 ${e.mixinConfig}${e.modelLayerMixin ? `:${e.modelLayerMixin}` : ""}` : "",
      ]).join(""),
      steps: [
        `先更新或重装 ${owner} 的完整构建，确认它与当前 Minecraft 版本匹配且资源文件发布齐全`,
        `临时移出 ${owner} 对照测试，再逐个加回最近新增的皮肤或玩家模型资源包，确认缺失模型层是否随它消失`,
        `检查资源包是否覆盖或裁掉了 ${e.modelLayer} 对应模型；修正后恢复 ${owner} 再验证`,
        "仍然失败时保留完整日志和模组版本反馈给作者，不需要删除存档",
      ],
      notes: [
        "这是最终渲染异常中的模型定义缺失，早期文件锁或资源加载警告不是这次退出原因",
        e.modelLayerPriorSsl ? "日志前面的 SSLHandshakeException 是早期联网噪声，没有造成这次模型层崩溃" : "",
      ].filter(Boolean),
    };
  }

  if (e.type === "language_key_missing") {
    return {
      fault: `${e.modId || "carpet 扩展"} 注册规则时缺少语言键 ${e.languageKey}`,
      evidence: `NullPointerException: No language key provided for ${e.languageKey}；调用栈在 ${e.finalAttributedFrame || "扩展入口"}`,
      steps: [
        `更新 ${e.modId || "报错扩展"} 到完整构建，确认语言文件和规则定义一同发布`,
        `检查是否有旧版扩展残留或同名规则重复注册，备份后只保留一个匹配版本`,
        `暂时移除 ${e.modId || "报错扩展"} 验证 carpet 本体能否继续启动，再反馈缺失语言键`,
      ],
      notes: ["这是规则注册时缺少本地化键，不是 carpet 或 JEI 缺少前置；早期 Mixin target 警告只是线索"],
    };
  }

  if (e.type === "gpu_oom") {
    return {
      fault: `渲染缓冲区显存分配失败${e.gpuCaller ? `（${e.modId || "渲染模组"}）` : ""}`,
      evidence: A([
        e.finalEvidence?.raw || e.gpuAllocation || "OpenGL debug message: GL_OUT_OF_MEMORY error generated. Failed to allocate memory for buffer data.",
        e.gpuCaller ? `；分配调用帧 ${e.gpuCaller}` : "",
        "；这是最终崩溃报告的直接异常，早期渲染警告不能替代它",
      ]).join(""),
      steps: [
        "先关闭光影并降低渲染距离、画质和实体密度，释放显存后再进入同一个世界测试",
        "更新显卡驱动，确认其它占用显存的程序已关闭",
        e.modId === "sodium" ? "对照更新 Sodium 到与当前 Minecraft 匹配的构建；仍然复现再暂时移出它，验证是否为分配策略与驱动的组合问题" : "逐个移出最近新增的渲染、材质或光影模组，观察是否仍出现同一显存错误",
        "早期已捕获或已降级的渲染警告不是这次最终崩溃，先处理显存分配失败",
      ],
      notes: ["这是 GPU 缓冲区显存分配失败，不是 Java 堆 OOM；不要先删除存档或补装前置，也不要删除 Minecraft 客户端 jar"],
    };
  }

  if (e.type === "registry_object_missing") {
    if (e.registryLifecycle) {
      return {
        fault: `模组生命周期校验失败，注册项 ${e.regObject} 在属性注册表校验时不存在`,
        evidence: A([
          `Registry Object not present: ${e.regObject}`,
          "；最终栈为 Forge RegistryObject.get → LivingEntity → DefaultAttributes → GameData$AttributeCallbacks.onValidate",
          e.priorShaderFailure ? `；此前 owo 着色器初始化失败：${e.priorShaderFailure}` : "",
          e.lifecycleFailure ? "；日志明确 Failed to complete lifecycle event CONSTRUCT" : "",
        ]).join(""),
        steps: [
          e.priorShaderFailure ? "先单独检查日志点名的着色器初始化失败；它不是注册项不存在或同名数据包问题的证据" : "先检查该注册项是否由已安装组件正常注册，并确认没有混用不同 Minecraft/Forge 版本的模组",
          "核对 Forge、Minecraft 和近期更新模组的版本组合，修复 CONSTRUCT 生命周期失败后重新校验注册表",
          "若仍报同一属性缺失，保留完整崩溃报告并向 Forge/相关整合包维护者反馈；不要按命名空间 forge 去安装同名前置",
        ],
        notes: ["forge 是原版/Forge 命名空间，不是模组 ID；最终注册表校验栈没有 owo-lib 帧，不能把两个阶段的异常拼成同一归属"],
      };
    }
    const ns = String(e.regObject || "").split(":")[0];
    const refMod = e.regMod || "";
    return {
      fault: A([
        refMod && ns && refMod === ns && !e.regInGame
          ? `${refMod} 自己在初始化时读取了缺失的注册项 ${e.regObject}`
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
          ? `；${refMod} 在自身初始化事件里读取这个注册项，但注册表里没有它；日志没有给出具体缺失的前置名称`
          : "",
        e.regClass ? `，代码位置 ${e.regClass}` : "",
      ]).join(""),
      steps: A([
        e.regInGame
          ? ns
            ? `这个条目在 ${ns} 命名空间下：先确认提供它的模组（${ns}）已安装、本体和数据包/资源完整，没有被替换成不完整的版本`
            : `这个条目由 ${refMod || "它自己的模组"} 提供：先确认实例里的数据包/资源完整，没有被替换成不完整的版本`
          : refMod && ns && refMod === ns
            ? `先重新下载一份 ${refMod} 的完整发布构建，确认 jar 没有残缺`
            : ns
              ? `看 ${e.regObject} 冒号前的命名空间 ${ns} 是哪个模组（mods 文件夹里对应它的 jar），确认它已安装且没被启动器禁用`
              : "先确认提供这个物品/方块的模组已安装，并且没有在启动器里被禁用",
        e.regInGame
          ? `把 ${refMod || "用到它的模组"} 和提供 ${ns || "该物品"} 的模组都更新到与当前 Minecraft 版本配套的构建；版本对不上时它会去取一个已不存在的条目`
          : refMod && ns && refMod === ns
            ? `把 ${refMod} 换成完整的发布版；仍缺同一个注册项时，再逐个移出最近新增的附属模组对照测试`
            : refMod
              ? `把 ${refMod} 和提供 ${ns || "该物品"} 的模组都更新到支持当前 Minecraft 版本的最新版；版本不配套时会缺东西`
              : `把提供 ${ns || "该物品"} 的模组和用到它的模组都更新到同一批兼容版本`,
        e.regInGame
          ? `确认提供 ${ns || "该条目"} 的模组/数据包确实定义了这个条目（数据包/资源没装全、或者换了不完整的数据包都会缺）`
          : refMod && ns && refMod === ns ? "重新启动确认该注册项能正常获取；仍失败时保留完整日志并向模组作者反馈" : "更新后再启动一次；仍报同一个注册项，就逐个移出最近新增的附属模组对照排查",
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
          : "在存档副本或新世界复现，按崩溃栈首个非原版帧和世界生成特征定位涉及模组 / 数据包",
        "如果来源不明确，逐个停用最近添加的世界生成模组和数据包测试；确认正常后再逐个加回",
        "若只在某一区域复现，先绕开该区域，并把完整崩溃报告提供给涉及模组或数据包作者",
      ]),
      notes: ["这是世界生成期间的方块状态错误；同一日志里的更新检查 JSON 警告不一定与崩溃有关"],
    };
  }

  if (e.type === "concurrent_world") {
    return {
      fault: "世界 tick 期间集合被并发修改（ConcurrentModificationException）",
      evidence: A([
        e.worldCause,
        e.worldFrame ? `；相关调用帧 ${e.worldFrame}` : "",
        e.worldFrames?.length ? `；调用链 ${e.worldFrames.slice(0, 5).join(" → ")}` : "",
        "；Suspected Mods 未给出可确认的第三方模组归属",
      ]).join(""),
      steps: [
        "先备份存档，用出问题前的模组组合打开副本，确认是否仍触发同一个调用链",
        "检查最近新增或更新的世界生成、区块加载、服务端 tick 类模组，用二分法逐个加回对照",
        "没有第三方模组帧时不要直接删除世界或点名模组；保留完整崩溃报告和加载器版本",
        "若多个模组同时改写同一区块加载状态，只保留必要模组测试，避免并发修改同一集合",
      ],
      notes: ["根因位于世界 tick 的集合遍历，不是战利品表未就绪；不要先重装加载器或删除世界"],
    };
  }

  if (e.type === "chunk_generation_crash") {
    return {
      fault: `服务器区块生成/加载失败（${e.chunkCauseKind || "异常"}）`,
      evidence: A([
        "Exception chunk generation/loading",
        e.chunkCauseClass ? `；Caused by: ${e.chunkCauseClass}${e.chunkCauseDetail ? `: ${e.chunkCauseDetail}` : ""}` : "",
        e.chunkCaller ? `；真实调用帧 ${e.chunkCaller}` : "",
        "；随后停止服务器时的空指针是清理阶段的连带异常，不是首个致命原因",
      ]).join(""),
      steps: A([
        e.chunkCaller ? `先核对 ${e.chunkCaller} 所属组件与区块生成/加载集成是否配套，更新到互相支持的构建` : "保留完整区块生成/加载调用栈，更新参与该阶段的模组到互相支持的构建",
        e.chunkCauseDetail ? `针对 “${e.chunkCauseDetail}” 检查相关集成是否完成初始化；临时移出新增的区块或世界生成模组做对照测试` : "临时移出新增的区块或世界生成模组做对照测试",
        "用备份世界复现并保留新日志；不要只处理停止服务器时出现的次级空指针",
      ]),
      notes: ["页面保留真实 IllegalState 原因；没有把停止阶段的 NPE 当成服务器崩溃根因"],
    };
  }

  if (e.type === "ticking_world" && e.npeWorldTick) {
    return {
      fault: "世界 tick 的 LevelTicks 迭代 fastutil 映射时发生空指针",
      evidence: A(["Exception ticking world", e.finalEvidence?.raw || "", e.npeWorldFrame ? `；${e.npeWorldFrame}` : "", "；fastutil LongArrayList → Long2LongOpenHashMap → LevelTicks → ServerLevel"].filter(Boolean)).join(''),
      steps: [
        "备份世界后用副本复现，核对同批更新的世界 tick、区块或实体相关模组",
        "检查 Connector 与 Mixin 组合是否改变目标类行为，但不要仅凭调用帧直接点名 Connector 或 fastutil",
        "Suspected Mods: NONE 时保留完整栈反馈维护者；不要通过更新渲染器或光影修复世界 tick 空指针",
      ],
      notes: ["日志只证明 LevelTicks 内部 wrapped 为空，未确认具体责任模组"],
    };
  }

  if (e.type === "ticking_world") {
    // 只有日志里真的出现 LootModifierManager 时，才按“加载器未就绪”来讲
    const lootMgr = /LootModifierManager/i.test(e.worldCause || "");
    const loader = e.loaderName || "";
    const biomeCase = !lootMgr && (e.worldBiome || /shouldFreeze|tickPrecipitation/i.test(e.worldCause || ""));
    const propertyCase = /Cannot get property[\s\S]*does not exist in Block/i.test(e.worldCause || "");
    const owner = e.finalAttributedMod || e.worldMod || "";
    return {
      fault: propertyCase
        ? `世界 tick 读取不存在的方块属性${owner ? `（${owner}）` : ""}`
        : lootMgr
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
        e.finalAttributedFrame ? `；最终异常首个真实调用帧 ${e.finalAttributedFrame}${e.finalAttributedMod ? `（${e.finalAttributedMod}）` : ""}` : "",
        lootMgr ? "，此时资源还没完成一次加载，Forge 的 LootModifierManager 不可用" : "",
        biomeCase ? "，发生在区块 tick 的降水/结冰判断里（pos 为 null）" : "",
      ]).join(""),
      steps: A([
        lootMgr
          ? "先重启游戏，进世界后等资源重载完全结束，不要一进去就连挖方块或放水"
          : biomeCase
            ? "先备份存档；这是进世界后区块 tick 在降水/结冰判断里崩，不是启动阶段的问题"
            : "先备份存档，再看崩溃报告里 Caused by 的第一行和栈顶",
        propertyCase && owner
          ? `更新 ${owner} 到支持当前 Minecraft 的构建；日志中的首个模组调用帧直接读取了不存在的方块属性，不要先重装加载器`
          : e.worldMod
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
      notes: propertyCase && owner
        ? [`异常点名 ${owner} 的真实调用帧；Minecraft 的 minecraft:fire 方块没有日志所述的 spawner 属性，先核对模组与游戏版本，不要删除原版方块或重装加载器`]
        : lootMgr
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
    if (e.modId === 'lithium' || /lithium/i.test(e.finalAttributedFrame || '')) {
      return {
        fault: "Lithium 注入的方块实体 tick 包装器状态为空，漏斗 tick 触发空指针",
        evidence: e.finalEvidence?.raw,
        steps: [
          "先更新或暂时移出 Lithium，并用同一存档复测休眠漏斗 tick；直接失败点是它的 TickingBlockEntityWrapper",
          "同时核对 Carpet 及修改漏斗 tick 的模组是否与当前 Lithium 兼容，避免只清理漏斗而不检查注入链",
          "需要临时规避时先备份存档，再移除问题漏斗或相关自动化方块；这不能替代修复 Lithium 组合",
        ],
        notes: ["漏斗是触发场景，不是已证实的唯一根因；最终帧明确经过 Lithium 注入代码"],
      };
    }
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
    const crashMod = e.tickMod || modId || "";
    const vanilla = crashMod === "minecraft";
    const le = e.tickLinkError;
    if (e.tickRootCause) {
      return {
        fault: `${type || "实体"} 的 NPC 自动换弹调用触发 ${e.tickRootCause.split(":")[0]}`,
        evidence: A([
          e.tickRootCause,
          type ? `；崩溃实体为 ${type}${e.coords ? `，坐标 ${e.coords}` : ""}` : "",
          e.tickReloadMods?.length ? `；换弹调用链涉及 ${e.tickReloadMods.join("、")}` : "",
          e.finalAttributedFrame ? `；最终异常调用帧 ${e.finalAttributedFrame}` : "",
        ]).join(""),
        steps: A([
          "先备份存档，记录触发自动换弹的 NPC、枪械与弹药配置",
          e.tickReloadMods?.length ? `核对 ${e.tickReloadMods.join(" 与 ")} 的版本兼容性，重点检查 NPC 自动换弹向 Lua 传入的布尔参数是否缺失或为 nil` : "检查 NPC 自动换弹脚本传入 Lua 的布尔参数是否缺失或为 nil",
          "用测试副本暂时停用 NPC 自动开火/换弹行为验证；定位后再清理该坐标实体，不能只删除实体而忽略接口参数问题",
          "没有修复版本时暂时移出自动换弹集成，并向涉及模组维护者提供 LuaError 与完整调用链",
        ]),
        notes: ["这是实体 tick 过程中自动换弹路径的 Lua 参数错误；早期 PhysX、模型或 GeckoLib 警告不是本次最终异常"],
      };
    }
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
      : e.tickErrorKind ? `：${e.tickErrorKind}` : "";
    const linkEvidence = le
      ? A([
          `；${le.type}: ${le.message}`,
          le.callerClass ? `；栈顶调用方是 ${le.callerClass}.${le.callerMethod || ""}${le.callerJar ? `（${le.callerJar}）` : ""}` : "",
          memberRef ? `，调用的成员 ${memberRef}${le.targetJar ? ` 在 ${le.targetJar}` : ""}` : "",
        ]).join("")
      : "";
    if (e.tickErrorKind === "ConcurrentModificationException" && !le) {
      return {
        fault: `${type || "实体"} tick 时发生并发修改；实体类型本身不能确定责任模组`,
        evidence: A([e.finalEvidence?.raw || "java.util.ConcurrentModificationException", e.finalAttributedFrame ? `；最终异常帧 ${e.finalAttributedFrame}` : "", e.tickMod ? `；调用链候选 ${e.tickMod}` : ""].filter(Boolean)).join(""),
        steps: A([
          "先备份存档，保留完整 tick 异常栈",
          e.tickMod ? `核对调用链中的 ${e.tickMod} 及同栈模组是否改写了实体目标、AI 或集合遍历，优先更新到兼容构建` : "按崩溃栈中的业务调用帧逐个核对改写实体目标、AI 或集合遍历的模组",
          "在测试副本中逐个停用候选模组复验，不要仅凭 minecraft:wither_skeleton 等实体 ID 删除模组或清理实体",
          "若最小组合仍复现，向整合包维护者提供完整调用栈；当前日志不足以确定单一根因模组",
        ]),
        notes: ["ConcurrentModificationException 表示遍历期间集合被修改；实体 ID 和坐标只描述触发场景，不证明实体损坏"],
      };
    }
    return {
      fault: `${baseFault}${linkFault}`,
      evidence: A([
        type
          ? A([
            `${type}${e.coords ? ` 在 ${e.coords} ` : ""}每 tick 抛异常`,
            e.tickErrorKind ? `：${e.tickErrorKind}${e.tickErrorMsg ? `: ${e.tickErrorMsg}` : ""}` : e.npe ? `：${e.npe}` : "",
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
              ? `崩溃调用来自模组 ${crashMod}，反复出现就更新或暂时移除该模组`
              : `确认是哪个模组添加的${isBlock ? "方块实体" : "实体"}，更新或暂时移除该模组`,
        le
          ? `同时把 ${targetRef}${le.targetJar ? `（${le.targetJar}）` : ""} 换成提供 ${memberRef} 的版本，或把 ${callerRef} 换成适配当前 ${targetRef} 的构建；只更新崩溃调用方 ${crashMod || type} 通常不够`
          : e.tickJar
            ? `崩溃帧落在 ${e.tickJar}，先更新该模组；没有修复版就暂时移除`
            : vanilla
              ? `原版${isBlock ? "方块实体" : "实体"}反复 tick 崩溃时，先在存档里清理它，不要替换 minecraft 本体`
              : crashMod
                ? ""
                : `${isBlock ? "该方块" : "该实体"}反复 tick 崩溃时，更新或暂时移除对应模组`,
        le
          ? `如果暂时不想折腾版本，就先移除 ${callerRef} 测一次，或按崩溃报告坐标清掉这只实体`
          : vanilla
            ? ""
            : `如果是移除模组后才出现，先装回该模组清理${isBlock ? "该方块" : "该实体"}，再移除`,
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
      fault: "LWJGL 原生库初始化失败（liblwjgl.so 无法定位）",
      evidence: e.finalEvidence?.raw || (e.lwjgl
        ? `日志里 LWJGL 是 ${e.lwjgl}，本地库 liblwjgl.so 无法定位`
        : "本地库 liblwjgl.so 无法定位；SDLPlatform 同时缺失"),
      steps: [
        "核对当前启动器、Minecraft 版本与 LWJGL/natives 是否配套，更新到兼容构建",
        "让启动器重新下载并校验 LWJGL 和 natives，不要手动复制其他版本的运行库",
        "仍失败时重建实例的 libraries，并保留完整原生库加载日志",
      ],
      notes: ["不要手动复制 libraries 里的 LWJGL，也不要混用不同启动器的运行库"],
    };
  }

  if (e.type === "fabric_version_mismatch") {
    const parsedIssues = unresolvedDeps(e.dependencyIssues || []);
    // 成对互斥只出现在 conflicts 摘要时，也要作为完整约束进入方案；保留 breaks 方向与实际安装版本。
    for (const c of e.conflicts || []) {
      if (c.kind === "dep" || parsedIssues.some((x) => x.requester === c.aId && x.target === c.bId && x.relation === "breaks")) continue;
      parsedIssues.push({ requester: c.aId, requesterName: c.a, target: c.bId, targetName: c.b,
        range: c.range || "*", actual: c.installed || "", relation: "breaks" });
    }
    const modIssues = parsedIssues.filter((x) => !/^(?:minecraft|java)$/i.test(x.target));
    const mcIssues = parsedIssues.filter((x) => /^minecraft$/i.test(x.target));
    const javaReqs = (e.javaReqs || []).filter((r) => r.range || r.actual);
    const replacements = e.badMods || [];
    const explicitFixRows = Array.isArray(e.fixReplace) ? e.fixReplace : e.fixReplace ? [e.fixReplace] : [];
    const selfFix = explicitFixRows.find((x) => x.from && String(x.from).split(/[、,]/).map(cleanVersion).includes(cleanVersion(x.want))
      && modIssues.some((issue) => issue.relation === "breaks"));
    const contradiction = explicitFixRows.map((row) => {
      for (const peer of row.peers || []) {
        const candidate = peer.version || peer.range;
        const direct = [...(e.mcMismatch || []), ...modIssues].find((issue) => issue.requester === row.id && issue.target === peer.id)
          || [...(e.mcMismatch || []), ...modIssues].find((issue) => issue.id === row.id && peer.id === 'minecraft');
        if (row.placeholder && direct && candidate
          && (rangePosition(direct.range, candidate) === 'out'
            || (peer.id === 'minecraft' && (candidate.match(/\d+(?:\.\d+)*/)?.[0] !== String(direct.range).match(/\d+(?:\.\d+)*/)?.[0])))) {
          return { row, peer, direct };
        }
      }
      return null;
    }).find(Boolean);
    const contradictoryFix = contradiction?.row;
    if (contradictoryFix) {
      const direct = contradiction.direct;
      const fixedPeer = contradiction.peer;
      const actual = direct.actual || e.actual || '当前版本';
      return {
        fault: `加载器 Fix 的联合约束无解：${contradictoryFix.name || contradictoryFix.id} 的原要求与替换目标冲突`,
        evidence: A([
          `${contradictoryFix.name || contradictoryFix.id} 当前安装 ${cleanVersion(contradictoryFix.from)}，原要求 ${fixedPeer.id} ${direct.range || '（未识别）'}，当前安装是 ${cleanVersion(actual)}`,
          `Fix 的“任意版本”替换同时要求 ${fixedPeer.id} ${fixedPeer.range || fixedPeer.version || '（未识别）'}；这条附加约束与 ${contradictoryFix.id} 原要求矛盾，不能同时满足`,
          ...explicitFixRows.filter((row) => row.id !== contradictoryFix.id).map((row) => `同一 Fix 还要求替换 ${row.name || row.id}，不能只执行其中一条后期待整套解析通过`),
        ]).join('；'),
        steps: [
          `不要直接执行这份自相矛盾的 Fix；${contradictoryFix.name || contradictoryFix.id} 的原要求与 Fix 配套约束矛盾，先确定唯一的 ${fixedPeer.id} 目标版本，当前为 ${cleanVersion(actual)}`,
          `若改用 Fix 指定的 ${fixedPeer.id} ${fixedPeer.range || fixedPeer.version || '目标版本'}，必须同时更换 ${contradictoryFix.name || contradictoryFix.id} 为满足原要求的构建，不能保留原版本`,
          `若保留 ${contradictoryFix.name || contradictoryFix.id} 对 ${fixedPeer.id} 的 ${direct.range || '原要求'}，必须成套更换其它不兼容模组、前置和游戏版本`,
          '其它“任意版本”替换行也带有完整 peers 约束；选定路线后逐条满足，不能把“任意版本”理解成无需检查依赖',
        ],
        notes: ['这里只说明日志约束互相矛盾，没有编造可同时满足全部条件的版本号；加载器给出的 Fix 不是已验证可用的修复'],
      };
    }
    if (javaReqs.length) {
      const javaNeed = (r) => String(r.range || "").replace(/^\[|\]$/g, "").split(",")[0].trim().replace(/^>=\s*/, "至少 ");
      const conflictIds = Array.from(new Set((e.conflicts || []).flatMap((x) => [x.aId, x.bId]).filter(Boolean)));
      const allConflictIds = Array.from(new Set([...conflictIds, ...modIssues.flatMap((x) => [x.requester, x.target])]));
      return {
        fault: `当前 Java 版本不满足模组要求${allConflictIds.length ? `，同时还有模组版本冲突（${allConflictIds.join("、")}）` : ""}`,
        evidence: A([
          ...javaReqs.map((r) => `${r.id} 需要 Java ${javaNeed(r)}，当前是 ${cleanVersion(r.actual)}`),
          ...modIssues.map((x) => x.relation === "breaks"
            ? `${x.requesterName || x.requester} 通过 breaks 声明排除 ${x.targetName || x.target} 的 ${visibleRequirement(x.range)}，当前安装 ${visibleVersion(x.actual)}`
            : `${x.requesterName || x.requester} 需要 ${x.targetName || x.target} 的 ${x.range}，当前安装 ${x.actual}`),
          ...(e.conflicts || []).map((x) => `${x.a || x.aId}（${x.aId}）与 ${x.b || x.bId}（${x.bId}）不兼容，已安装 ${cleanVersion(x.bId === "java" ? x.installed : (x.installed || x.bMax || ""))}`),
          ...explicitFixRows.filter((x) => x.fixRange).map((x) => `日志 Fix 建议 ${x.name || x.id} 使用 ${x.fixRange}`),
        ]).join("；"),
        steps: A([
          `先在启动器中把 Java 切换到满足 ${javaReqs.map((r) => `${r.id} 的 Java ${javaNeed(r)}`).join("、")} 的运行时；仅调整模组版本不能绕过这条环境要求`,
          ...explicitFixRows.filter((x) => x.fixRange).map((x) => `再把 ${x.name || x.id} 从 ${cleanVersion(x.from)} 替换为满足 ${x.fixRange} 的构建`),
          ...conflictIds.map((id) => `核对 ${id} 与日志点名的互斥模组；更新到兼容构建或临时移出冲突方，不要只修改 Java 后保留原冲突组合`),
          ...modIssues.filter((x) => x.relation === "breaks" && !explicitFixRows.some((fix) => fix.id === x.target || fix.id === x.requester))
            .map((x) => `更新或临时移出 ${x.requesterName || x.requester}、${x.targetName || x.target} 中的一方，解除已声明的互斥；不能只改 Java`),
          ...(e.fixRemove || []).map((x) => `按日志 Fix 移除 ${x.id}${x.version ? ` ${x.version}` : ""}`),
          "全部调整后重新启动，让加载器重新解析依赖；自动 Fix 未给出具体版本时，按发布页选择满足全部约束的构建",
        ]),
        notes: ["Java 环境要求与模组依赖冲突是同一份日志中的独立阻塞项，必须一起处理；日志的自动 Fix 只是可能的求解结果"],
      };
    }
    if (modIssues.length && selfFix) {
      const conflict = modIssues.find((x) => x.relation === "breaks");
      const selfFixFrom = Array.from(new Set(String(selfFix.from).split(/[、,]/).map(cleanVersion))).join("、");
      return {
        fault: `加载器建议同版本替换，但 ${selfFix.name || selfFix.id} 的互斥约束仍未解决${mcIssues.length ? "，且 Minecraft 版本要求也未满足" : ""}`,
        evidence: A([
          ...modIssues.map((x) => x.relation === "breaks"
            ? `${x.requesterName || x.requester} 通过 breaks 声明排除 ${x.targetName || x.target} 的 ${visibleRequirement(x.range)}，当前安装 ${visibleVersion(x.actual)}`
            : `${x.requesterName || x.requester}${x.requesterVersion ? ` ${x.requesterVersion}` : ""} 需要 ${x.targetName || x.target} 的 ${x.range}，当前安装 ${x.actual}`),
          ...mcIssues.map((x) => `${x.requesterName || x.requester} 需要 Minecraft ${x.range}，当前安装 ${x.actual}`),
          `日志 Fix 却建议把 ${selfFix.name || selfFix.id} 从 ${selfFixFrom} 替换为同版本 ${cleanVersion(selfFix.want)}`,
        ]).join("；"),
        steps: A([
          `选择其它兼容构建，避免按原样重复安装 ${selfFix.name || selfFix.id} ${cleanVersion(selfFix.want)}；同版本替换不会改变已声明的互斥关系`,
          conflict ? `在测试副本中更新 ${conflict.targetName || conflict.target} 或 ${conflict.requesterName || conflict.requester}，选择明确同时满足当前 Minecraft、加载器和彼此约束的构建；日志没有给出可推导的精确目标版本` : "更换冲突双方中至少一方到明确兼容的构建",
          conflict ? `若没有兼容构建，先暂时移出 ${conflict.requesterName || conflict.requester} 或 ${conflict.targetName || conflict.target} 做对照，不要继续保留已确认冲突的组合` : "没有兼容组合时，暂时移出一方做对照",
          ...mcIssues.map((x) => `同时把 ${x.requesterName || x.requester} 换成支持 Minecraft ${x.actual} 的构建；若坚持使用 Minecraft ${x.range}，则必须另建对应实例并成套更换游戏、加载器、模组与前置`),
          "保留这段 Fix 与完整依赖关系反馈给加载器或整合包维护者，确认求解结果是否异常",
        ]),
        notes: ["同版本替换不能解决版本声明中的 breaks/requires 冲突；Minecraft 约束与模组互斥必须同时满足，这里不编造正确版本号"],
      };
    }
    if (modIssues.length && ((e.fixRemove || []).length || explicitFixRows.length)) {
      const fixPeerTargets = new Map();
      return {
        fault: `模组依赖与互斥约束同时冲突（${Array.from(new Set(modIssues.flatMap((x) => [x.requester, x.target]))).join("、")}），加载器给出了一组 Fix`,
        evidence: A([
          ...modIssues.map((x) => x.relation === "breaks"
            ? `${x.requesterName || x.requester}（${x.requester}）声明与 ${x.targetName || x.target}（${x.target}）的 ${x.range}不兼容，当前安装 ${x.target} 是 ${x.actual}`
            : `${x.requesterName || x.requester}（${x.requester}）${x.requesterVersion ? ` ${x.requesterVersion}` : ""} 需要 ${x.targetName || x.target}（${x.target}）的 ${x.range}，当前安装 ${x.target} ${x.actual}`),
          ...explicitFixRows.map((x) => `Fix 建议把 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from)} 替换为 ${x.fixRange || x.want}${(x.peers || []).length ? `；同时约束 ${x.peers.map((peer) => `${peer.id}${peer.version || peer.range ? ` ${peer.version || peer.range}` : ''}`).join('、')}` : ''}`),
          ...(e.fixRemove || []).map((x) => `Fix 要求移除 ${x.id}${x.version ? ` ${x.version}` : ""}`),
          ...mcIssues.map((x) => `${x.requesterName || x.requester} 独立要求 Minecraft ${naturalRequirement(x.range)}，当前为 ${visibleVersion(x.actual)}；这项约束不由模组互斥 Fix 自动解决`),
        ]).join("；"),
        steps: A([
          ...mcIssues.map((x) => `单独处理 Minecraft 版本约束：把 ${x.requesterName || x.requester} 换成支持当前 Minecraft ${visibleVersion(x.actual)} 的构建，或另建符合 ${naturalRequirement(x.range)} 的实例`),
          ...explicitFixRows.flatMap((x) => {
            const peers = modIssues.filter((issue) => issue.relation === "breaks" && (issue.requester === x.id || issue.target === x.id));
            const currentStillExcluded = peers.some((issue) => rangePosition(issue.range, issue.actual) === "in")
              && !!x.fixRange && rangePosition(x.fixRange, x.from) === "in";
            const peerNames = Array.from(new Set(peers.map((issue) => issue.requester === x.id ? issue.targetName || issue.target : issue.requesterName || issue.requester)));
            const want = String(x.want || "").replace(/^换成\s*/, "").replace(/^与这一模组兼容的\s*/, "").trim();
            const target = x.fixRange ? `满足 ${x.fixRange} 的构建`
              : want && !/任意|^\d+$|^any version that is compatible with/i.test(want) ? `${want} 构建`
                : "与日志全部约束兼容的构建";
            const peerLabels = Array.from(new Set(peers.map((issue) => `${issue.requester === x.id ? issue.targetName || issue.target : issue.requesterName || issue.requester}（${issue.requester === x.id ? issue.target : issue.requester}）`)));
            const main = `按 Fix 将 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from)} 替换为${target}${peers.length ? `；保留 ${peerLabels.join("、")} 当前 ${peers[0]?.actual || "版本"}，不要无依据地同步降级对端` : ''}${currentStillExcluded ? `；但该 Fix 区间仍包含原构建 ${cleanVersion(x.from)}，不能证明已解除对 ${peerNames.join("、")} 的排除，必须选不再声明这项排除的其它构建；或把被排除的 ${peerNames.join("、")} 升到日志排除范围 ${peers.map((issue) => issue.range).join("、")} 之外的具体构建` : ""}`;
            const peerSteps = (x.peers || []).filter((peer) => !explicitFixRows.some((fix) => fix.id === peer.id) && !fixPeerTargets.has(peer.id)).map((peer) => {
              fixPeerTargets.set(peer.id, peer.version || peer.range || '');
              const installed = modIssues.find((issue) => issue.target === peer.id)?.actual || '';
              return `同一 Fix 还要求 ${peer.id} 使用 ${peer.version || peer.range || '满足全部约束的构建'}${installed ? `（当前 ${installed}）` : ''}；这是替换方案的配套条件，不能只更换主动替换的模组`;
            });
            return [main, ...peerSteps];
          }),
          ...modIssues.filter((x) => x.relation === "breaks" && !explicitFixRows.some((fix) => fix.id === x.target || fix.id === x.requester))
            .map((x) => `另外解除 ${x.requesterName || x.requester} 与 ${x.targetName || x.target} 的互斥：更新其中一方或临时移出一方；自动 Fix 未指定具体版本时，按发布页选择同时满足全部约束的构建`),
          ...(e.fixRemove || []).map((x) => `按日志 Fix 建议移除 ${x.id}${x.version ? ` ${x.version}` : ""}，不要遗漏这项配套移除`),
          "这些依赖、互斥和 Fix 属于同一套求解结果，必须一起执行；替换文件而不是修改 jar 内的版本声明",
          "重新启动让 Fabric 完整解析依赖；若仍失败，保留完整依赖树核对是否还有其它约束",
        ]),
        notes: ["日志中的版本约束与 Fix 要整体处理，不能只解决其中一条依赖或只删除一个冲突组件"],
      };
    }
    if ((e.fixRemove || []).length) {
      return {
        fault: `模组与当前 Minecraft 版本不匹配，加载器 Fix 还要求移除配套组件`,
        evidence: A([
          ...replacements.map((x) => `${x.name || x.id} ${x.version || ""} 需要 Minecraft ${formatRange(x.range)}，当前为 ${cleanVersion(x.actual)}`),
          ...(e.fixRemove || []).map((x) => `；Fix 要求移除 ${x.id}${x.version ? ` ${x.version}` : ""}`),
        ]).join("；"),
        steps: A([
          ...replacements.map((x) => `把 ${x.name || x.id} 换成支持 Minecraft ${cleanVersion(x.actual)} 和当前加载器的构建，或暂时移出该模组`),
          ...(e.fixRemove || []).map((x) => `按加载器 Fix 移除 ${x.id}${x.version ? ` ${x.version}` : ""}，不要只处理版本替换项而遗漏它`),
          "按同一套 Minecraft 版本重新配套其余模组，再启动让 Fabric 完整解析依赖",
        ]),
        notes: ["Fix 中的移除项与版本替换项属于同一套求解结果，必须一起处理"],
      };
    }
    // 只有单一模组前置路线已由 Fix 明确求解时，才直接执行替换；成对冲突和 Minecraft 约束仍需保留完整路线。
    const explicitFixes = Array.isArray(e.fixReplace) ? e.fixReplace : e.fixReplace ? [e.fixReplace] : [];
    const hasMcConstraint = (e.dependencyIssues || []).some((x) => /^(?:minecraft|java)$/i.test(x.target));
    const explicitFix = !e.pairConflict && !hasMcConstraint
      ? explicitFixes.find((x) => (!Array.isArray(x.peers) || x.peers.length <= 1) && modIssues.some((issue) => issue.target === x.id))
      : null;
    const singleTargetPair = modIssues.length === 2
      && new Set(modIssues.flatMap((x) => [x.requester, x.target])).size === 2
      && modIssues.every((x) => modIssues.some((y) => y !== x && y.requester === x.target && y.target === x.requester))
      && modIssues.some((x) => x.relation === "requires")
      && modIssues.some((x) => x.relation === "breaks");
    const directFix = modIssues.length <= 2 ? (explicitFix || (!e.pairConflict && !hasMcConstraint && singleTargetPair
      ? modIssues.find((x) => x.relation === "requires" && x.replacementVersion)
      : null)) : null;
    if (directFix) {
      const targetId = directFix.id || directFix.target;
      const targetName = directFix.name || directFix.targetName || targetId;
      const requester = directFix.peerId || modIssues.find((x) => x.target === targetId)?.requester || "";
      const requesterName = directFix.peers?.[0]?.id || requester;
      const requesterVersion = directFix.peers?.[0]?.version || modIssues.find((x) => x.target === requester)?.actual || "";
      const current = directFix.from || directFix.version || modIssues.find((x) => x.target === targetId)?.actual || "当前版本";
      const issueRange = modIssues.find((x) => x.target === targetId && x.relation === "requires")?.range || "";
      const xRange = issueRange.match(/^(\d+)\.(\d+)\.x$/);
      const normalizedFixRange = xRange ? `[${xRange[1]}.${xRange[2]}-,${xRange[1]}.${Number(xRange[2]) + 1}-)` : "";
      const want = directFix.fixRange || directFix.want || normalizedFixRange || String(directFix.replacementVersion || "").replace(/^.*?任意\s*/, "").trim();
      const targetText = want ? `满足 ${want} 的 ${targetName} 构建` : `与 ${requesterName || "当前依赖方"} 兼容的 ${targetName} 构建`;
      return {
        fault: `${targetName} ${cleanVersion(current)} 与 ${requesterName || "依赖方"} 的版本要求不兼容`,
        evidence: A([
          modIssues.map((x) => x.relation === "breaks"
            ? `${x.requesterName || x.requester} 通过 breaks 声明排除 ${x.targetName || x.target} 的 ${visibleRequirement(x.range)}，当前安装 ${visibleVersion(x.actual)}`
            : `${x.requesterName || x.requester}${x.requesterVersion ? ` ${x.requesterVersion}` : ""} 需要 ${x.targetName || x.target} 的 ${x.range}，当前安装 ${x.actual}`).join("；"),
          directFix.want || directFix.newRange ? `；日志 Fix 指定替换目标：${directFix.want || directFix.newRange}` : "",
        ]).join(""),
        steps: A([
          `按日志 Fix：把 ${targetName}（${targetId}）从 ${cleanVersion(current)} 替换为${targetText}`,
          requesterName ? `保留当前 ${requesterName}${requesterVersion ? ` ${cleanVersion(requesterVersion)}` : ""}，只替换日志点名的 ${targetName}；不要同时升级 ${requesterName} 或其它无关模组` : `只替换日志点名的 ${targetName}，不要批量升级其它模组`,
          "替换文件而不是修改 jar 内的版本声明，并确认新文件仍支持当前 Minecraft 与加载器",
          "重新启动，让 Fabric 按整套依赖重新解析；若仍失败，再核对新构建是否同时满足日志中的全部约束",
        ]),
        notes: ["这是日志求解器明确给出的替代方案，应作为一组版本替换执行，不能只改文件名或只处理其中一条依赖"],
      };
    }
    if (modIssues.length && replacements.some((x) => /^minecraft$/i.test(x.id)) || modIssues.length && (e.dependencyIssues || []).some((x) => /^minecraft$/i.test(x.target)) && replacements.length) {
      return {
        fault: `Fabric 依赖不匹配：${modIssues.map((x) => `${x.requester} 需要 ${x.target} ${x.range}`).join("；")}；同时存在 Minecraft 版本约束`,
        evidence: modIssues.map((x) => `日志原文：${x.requesterName || x.requester} ${x.requesterVersion || ""} 需要 ${x.targetName || x.target} 的 ${x.range}，已安装 ${x.actual}`).join("；")
          + (replacements.length ? `；另有 ${replacements.map((x) => `${x.name || x.id} ${x.version || ""} 要求 Minecraft ${x.range}，当前 ${x.actual}`).join("；")}` : "")
          + ((e.fixRemove || []).length ? `；加载器 Fix 还要求移除 ${e.fixRemove.map((x) => `${x.id}${x.version ? ` ${x.version}` : ""}`).join("、")}` : ""),
        steps: [
          ...(e.fixRemove || []).map((x) => `按加载器 Fix 移除 ${x.id}${x.version ? ` ${x.version}` : ""}；这是依赖求解的一部分，不要遗漏`),
          ...modIssues.map((x) => {
            if (x.replacementVersion) return `把 ${x.targetName || x.target} 从 ${x.actual} 替换为 ${x.replacementVersion}，与 ${x.requesterName || x.requester} ${x.requesterVersion || ""} 配套；不能继续保留当前版本同时满足该前置`;
            return `把 ${x.targetName || x.target} 调整到满足 ${x.requester} 要求的 ${x.range}，或换成与当前 ${x.actual} 兼容的 ${x.requester} 构建`;
          }),
          ...replacements.map((x) => `另处理 Minecraft 约束：${x.name || x.id} ${x.version || ""} 要求 ${x.range}，当前为 ${x.actual}；选择兼容当前实例的模组版本，或另建符合要求的实例`),
          "这是两条独立路线：先确定保留哪套游戏版本与模组组合，不要只修一项后又把另一项改回冲突版本",
          "全部调整后重新启动，让 Fabric 重新解析依赖；若仍失败，保留完整依赖树核对",
        ],
        notes: ["同一条日志中的模组前置冲突与 Minecraft 版本冲突都必须处理，不能只列其中一项"],
      };
    }
    if (e.fixReplace && !Array.isArray(e.fixReplace) && e.pairConflict) {
      const fix = e.fixReplace;
      const pair = e.pairConflict;
      const otherMc = (e.badMods || []).length ? "；日志同时还列出了其它模组的 Minecraft 版本不匹配项" : "";
      return {
        fault: `${fix.name} 与 ${pair.bName} ${cleanVersion(pair.installed)} 不兼容`,
        evidence: `${fix.name} (${fix.id}) ${cleanVersion(fix.from)} 与 ${pair.bName} (${pair.bId}) 的 ${pair.range}不兼容，当前安装的是 ${cleanVersion(pair.installed)}${otherMc}`,
        steps: A([
          `把 ${fix.name}（${fix.id}）从 ${cleanVersion(fix.from)} 换成 ${fix.want} 的版本${fix.peers && fix.peers.length ? `，并核对与 ${fix.peers.map((x) => `${x.id} ${cleanVersion(x.version)}`).join("、")} 配套` : ""}`,
          `如果 ${pair.bName} 不能升级，改选日志确认与当前 ${cleanVersion(pair.installed)} 兼容的 ${fix.name} 构建`,
          "只替换日志点名的该模组，不要盲目升级整套整合包",
          "重新启动后让 Fabric 重新解析依赖；若仍列出其它 Minecraft 版本不匹配项，再逐项换到当前实例支持的构建",
        ]),
      };
    }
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
      const name = String(m.name || "").trim().replace(/\s+\d+(?:\.\d+)*\s+(?:implementation|compileOnly|runtimeOnly|api)(?:\s+[\w.+-]+)?$/i, "").trim();
      return name && name.length <= 80 && !/[\r\n]|\b(?:implementation|compileOnly|runtimeOnly|api)\s+\d/i.test(name)
        ? name : m.id || "该模组";
    };
    const list = Array.from(new Set(mods.map(displayName).filter(Boolean))).join("、");
    const stepList = list.includes("'")
      ? (Array.from(new Set(mods.map((m) => m.id).filter(Boolean))).join("、") || list)
      : list;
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
      const fixRows = Array.isArray(e.fixReplace) ? e.fixReplace : e.fixReplace ? [e.fixReplace] : [];
      const primaryFix = fixRows[0];
      const fixPeers = primaryFix && primaryFix.peers && primaryFix.peers.length
        ? primaryFix.peers.map((x) => `${x.id} ${cleanVersion(x.version)}`).join("、")
        : (primaryFix && primaryFix.peerId ? `${primaryFix.peerId} ${cleanVersion(primaryFix.peerVersion)}` : "");
      const extraRequires = (e.dependencyIssues || []).filter((x) => x.relation === "requires"
        && !e.conflicts.some((c) => (c.aId === x.requester && c.bId === x.target) || (c.bId === x.requester && c.aId === x.target)));
      for (const x of extraRequires) {
        lines.push(`${x.requesterName || x.requester} 需要 ${x.targetName || x.target} 的 ${x.range}，已安装 ${x.actual}`);
      }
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
          hubId && primaryFix
            ? `按日志给的方案：把 ${primaryFix.name || primaryFix.id}（${primaryFix.id}）换到 ${primaryFix.fixRange || primaryFix.want} 的版本${primaryFix.peers && primaryFix.peers.length ? `，这样能和 ${primaryFix.peers.map((x) => `${x.id} ${cleanVersion(x.version)}`).join("、")} 一起用` : ""}（现在是 ${cleanVersion(primaryFix.from)}）`
            : hubId
              ? `二选一：把 ${hubPartners.join("、")} 更新到能和 ${hubName || hubId} 一起用的新版本，或者把 ${hubName || hubId} 换回 ${hubPartners.join("、")} 支持的那一版`
              : primaryFix
                ? `按日志给的方案：把 ${primaryFix.name || primaryFix.id}（${primaryFix.id}）${cleanVersion(primaryFix.from)} 换成 ${primaryFix.fixRange || primaryFix.want} 版本的，换完就能和 ${fixPeers || "当前已安装的其它模组"} 一起用`
                : `把 ${names.join(" / ")} 调到互相兼容的版本`,
          ...fixRows.slice(1).map((x) => `日志 Fix 还要求把 ${x.name || x.id}（${x.id}）从 ${cleanVersion(x.from)} 替换为 ${x.fixRange || x.want}；这一项也要一起处理`),
          primaryFix
            ? `如果不想动 ${primaryFix.name || primaryFix.id}：那就把 ${fixPeers || hubPartners.join("、") || "冲突的对端模组"} 更新到不再被它拒绝的新版本`
            : hubId
              ? `把 ${hubPartners.join("、")} 更新到不再与 ${hubName || hubId} 当前版本冲突的新版`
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
        fault: `模组与当前 Minecraft 版本不匹配（${e.modId || "涉及模组"}）`,
        evidence: `${e.modId || "模组"} 加载时找不到 ${e.missingClass}，通常是模组装了别的 Minecraft 版本`,
        steps: A([
          `把 ${e.modId || "该模组"} 换成与当前 Minecraft 版本一致的构建`,
          "若没有兼容版本，可暂时移出该模组或另建匹配的游戏实例",
          getFact(e, "logHasModsToml", false) ? "不要通过改名或修改 mods.toml 中的版本声明绕过检查" : "不要通过改名或修改配置文件中的版本声明绕过检查",
        ]),
      };
    }
    return {
      fault: "模组支持的游戏版本与当前实例不匹配（依赖要求与实例不符）",
      evidence: range
        ? mods.map((m) => `${displayName(m)}${m.id && String(m.id).toLowerCase() !== displayName(m).toLowerCase() ? ` (${m.id})` : ""} 要求 Minecraft ${formatRange(m.range)}，当前是 ${m.actual || e.actualMc}`).join("；")
        : `${list} 与当前 Minecraft 版本不匹配`,
      steps: A([
        `在 ${stepList} 的发布页选择支持 Minecraft ${e.actualMc} 和当前加载器的版本，替换原文件`,
        "没有兼容版本时，暂时移除对应模组或另建匹配的游戏实例",
        "需要保留这些模组时，另建同时满足上述版本要求的 Minecraft 实例",
        e.pairConflict
          ? `另外 ${e.pairConflict.aName} 与 ${e.pairConflict.bName} ${cleanVersion(e.pairConflict.installed)} 也不兼容，换 ${e.pairConflict.aName} 的其它版本，或更新 ${e.pairConflict.bName}`
          : "",
        "修改完成后重新启动游戏，Fabric 会重新解析依赖",
      ]),
    };
  }

  if (e.type === "save_registry_missing") {
    const registry = e.saveRegistry || "缺失的注册项";
    const item = e.saveItem || "受影响物品";
    return {
      fault: `保存实体 NBT 失败：${registry} 不在当前注册表中`,
      evidence: A([
        e.saveDesc || "Saving entity NBT",
        e.saveItem ? `；正在保存 ${e.saveItem}` : "",
        e.saveRegistry ? `；物品数据引用 ${e.saveRegistry}` : "",
        e.saveRegistryDetail ? `；${e.saveRegistryDetail}` : "",
      ]).join(""),
      steps: [
        "先关闭游戏并完整备份存档，后续清理只在备份副本上进行",
        item === "受影响物品"
          ? `在存档副本中定位带有 ${registry} 的受影响物品，移除该物品或清除对应附魔/注册项引用`
          : `在存档副本中定位持有 ${registry} 的 ${item}，移除该物品或清除对应附魔/注册项引用`,
        "若无法安全定位，使用支持当前存档版本的 NBT 编辑器检查实体背包和容器，不要直接删除整份世界",
        "换回仍能注册该附魔 / 注册项的兼容游戏或整合包版本，再加载清理后的存档副本验证",
        "验证能正常保存和退出后，再决定是否替换正式存档；保留清理前的备份",
      ],
      notes: [
        "直接失败发生在保存实体 NBT 时，不是 Patchouli 配置警告或普通资源模型缺失",
        "这份日志没有确认某个具体模组是根因，修复应针对带该附魔的物品数据或兼容版本组合",
      ],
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

  if (e.type === "provider_internal_cast" || (e.type === "class_cast" && e.providerCastRaw)) {
      return {
        fault: `加密提供器内部类型不兼容${e.providerClass ? `（${e.providerClass}）` : ""}`,
        evidence: `${e.providerCastRaw || `InternalError: cannot create instance of ${e.providerClass}`}`,
        steps: [
          "核对实例 Java 与 Forge 版本，优先使用该 Minecraft 版本要求的 Java 运行时",
          "检查是否混用了不同版本的加密/安全库或旧版兼容模组，移除重复和来源不明的安全库 jar",
          "更新 Forge 与涉及模组到配套版本，再重新生成服务端密钥并启动验证",
          "若原版整合包仍复现，保留完整服务端日志和安装的 Java、Forge、安全库版本反馈给整合包作者",
        ],
        notes: [`最终 InternalError 是 ${e.providerClass ? "日志所示提供器" : "加密提供器"}内部转换失败；背景网络或停服异常不是根因，日志也不能确认具体模组归属`],
      };
  }

  if (e.type === "class_cast") {
    if (/mixinextras/i.test(e.finalAttributedFrame || e.castFrame || e.finalEvidence?.raw || "")) {
      return {
        fault: "MixinExtras 在预处理 Mixin 注解时发生类型转换失败",
        evidence: e.finalEvidence?.raw,
        steps: [
          "先更新 MixinExtras 到与当前 Mixin、加载器及 Minecraft 配套的构建；直接失败帧是它的 FactoryRedirectWrapperMixinTransformer",
          "同时核对加载器是否混装了不同版本的 Mixin/MixinExtras，避免桌面包与 Android 包混用",
          "若更新后仍复现，反馈完整的 ClassCastException 与 mixinextras.neoforge 帧；NeoForge 外层加载帧不能单独证明它是根因",
        ],
        notes: ["失败发生在 MixinExtras 处理 ASM AnnotationNode 的转换阶段，不是缺少业务模组前置"],
      };
    }
    const shortType = (s) => String(s || "").split(".").pop();
    const from = shortType(e.fromClass);
    const to = shortType(e.toClass);
    if (e.castMod) {
      const modVer = e.castModVer ? ` ${e.castModVer}` : "";
      const rawTarget = e.castTarget || "";
      if (rawTarget && rawTarget.toLowerCase() === String(e.castMod).toLowerCase()) {
        return {
          fault: `${e.castMod} 内部类型转换失败（${from} 无法当成 ${to}）`,
          evidence: A([
            `ClassCastException: class ${e.fromClass} cannot be cast to class ${e.toClass}`,
            e.castFrame ? `；报错栈帧 ${e.castFrame}` : "",
            "；被转换的类和调用方属于同一个模组，日志没有给出第二个不兼容模组",
          ]).join(""),
          steps: [
            `先更新或回退 ${e.castMod}${modVer} 到与当前 Minecraft、加载器匹配的完整构建`,
            `核对 ${e.castMod} 的兼容/集成组件是否与本体同版本，避免只替换其中一个 jar`,
            `仍然复现就暂时移除 ${e.castMod}，用测试实例确认它是否为唯一致因`,
            "不要把同一个模组的不同类之间的转换失败误写成两个模组互相冲突",
          ],
          notes: ["这是模组内部对象类型使用不一致；没有真实第二个模组归属时，不应编造兼容补丁关系"],
        };
      }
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
            `检查同时安装的渲染/方块实体涉及模组是否与 ${e.castMod} 版本配套，日志在渲染区块阶段触发时优先更新这些模组`,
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
          "仍报同样错误就删掉该模组，用副本实例验证游戏能否正常进世界",
          "不要去改模组 jar 里的类或版本号，混入失效改配置也救不回来",
        ]),
        notes: [
          "这是模组自身的混入（mixin）没加载成功，不是 Java、内存或显卡问题",
          "游戏在进世界后触发 tick 事件时崩溃，日志后面其它报错多半是连带",
        ],
      };
    }
    const vanillaCast = /^(?:net\.minecraft|com\.mojang|java\.)/.test(e.fromClass || "")
      && /^(?:net\.minecraft|com\.mojang|java\.)/.test(e.toClass || "");
    if (vanillaCast) {
      return {
        fault: `原版界面代码发生类型转换失败（${from} → ${to}）`,
        evidence: `ClassCastException: ${e.fromClass} cannot be cast to ${e.toClass}；最终报告的调用栈没有给出模组帧，不能仅凭异常类型断定某个模组不兼容`,
        steps: [
          "在测试副本中只保留原版界面复现，确认是否由容器、界面或物品栏涉及模组触发",
          "逐个移除最近更新、会修改该界面或容器槽位的模组；若移除后不再崩，再更新或回退被确认的模组",
          "如果原版环境也能复现，核对游戏客户端与启动器文件是否完整、是否混用了不同版本的 jar",
        ],
        notes: ["日志只能确认原版界面收到了不符合预期的对象类型；缺少模组调用帧时，不应把某个模组写成已确认根因"],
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

  if (e.type === "mappings_namespace_mismatch") {
    return {
      fault: `当前运行时未加载请求的 ${e.targetNamespace || "目标"} 映射命名空间`,
      evidence: e.finalEvidence?.raw || `Requested target namespace ${e.targetNamespace || ""} not loaded`,
      steps: [
        "核对启动器的 Minecraft 版本与映射配置，清理错误或过期的映射缓存后重新生成",
        "确认实例使用的加载器支持当前映射流程；不要同时保留多套互相冲突的映射参数",
        "日志给出的 official 参数只是跳过映射的兜底，不应在模组实例中直接使用；恢复正确映射后再验证",
      ],
      notes: ["证据只证明目标命名空间未加载，不能据此断定 architectury 或其它模组版本不配套"],
    };
  }

  if (e.type === "classtweaker_namespace") {
    const mod = e.ctModName ? `${e.ctModName}（${e.ctMod}）` : e.ctMod || "涉及模组";
    return {
      fault: `classTweaker 文件的命名空间与当前运行时映射不一致（读取 ${e.ctMod || "涉及模组"}）`,
      evidence: A([
        `ClassTweakerFormatException: line ${e.ctLine || "1"}: Namespace (${e.ctNamespace || "intermediary"}) does not match current runtime namespace (${e.ctRuntimeNamespace || "official"})`,
        `，读取 ${mod} 的 classTweaker 文件时失败`,
        e.ctModVersion ? `；该模组是 ${e.ctModVersion}${e.ctJar ? `（${e.ctJar}）` : ""}` : e.ctJar ? `；该模组的 jar 是 ${e.ctJar}` : "",
        e.mcVersion ? `，当前游戏是 Minecraft ${e.mcVersion}` : "",
      ]).join(""),
      steps: A([
        "先核对启动器的映射配置与游戏版本是否一致，清理错误的映射缓存后让启动器重新生成",
        "不要仅因这条异常就删除 classTweaker 文件或强行切到 official；没有映射时模组转换可能无法工作",
        `若映射配置正确仍失败，再更新 ${e.ctMod || "报错模组"} 到明确支持当前 Minecraft、加载器和映射的构建，并核对同系列模组版本`,
        "保留完整加载日志，向启动器或模组维护者说明文件命名空间、运行时命名空间及 Minecraft 版本",
      ]),
      notes: ["证据证明命名空间不一致，但不能单凭它断定 architectury 或其它某个模组版本不配套，也不是 Java 或内存问题"],
    };
  }

  if (e.type === "mixin_compat_java") {
    const guess = `Java ${e.compatLevel}`;
    if (e.modGameMismatch) {
      const mm = e.modGameMismatch;
      return {
        fault: `${e.modId || "模组"} 的构建面向 Minecraft ${mm.modGame}，与当前实例 ${mm.gameVersion} 不匹配`,
        evidence: `${e.modId || "模组"} ${mm.modVersion || ""} 请求 Mixin JAVA_${e.compatLevel}，当前 JRE/ASM 无法启用；模组版本同时标明 mc${mm.modGame}，而实例为 ${mm.gameVersion}`,
        steps: [
          `备份后移除面向 Minecraft ${mm.modGame} 的 ${e.modId || "该模组"}，安装明确支持当前 Minecraft ${mm.gameVersion} 的构建`,
          "不要只升级整套运行时来掩盖游戏版本错配；先保证模组与实例版本一致",
          "若已安装匹配构建仍复现，再核对 Loader / Mixin 内置 ASM 是否支持该模组请求的兼容级别",
        ],
        notes: [`JAVA_${e.compatLevel} 是 Mixin 兼容级别，不是类文件版本 ${e.compatLevel}；这里的直接证据是模组构建与 Minecraft 版本不一致`],
      };
    }
    return {
      fault: `Mixin 兼容级别 JAVA_${e.compatLevel} 无法启用（当前 Java / ASM 太旧）`,
      evidence: `IllegalArgumentException: The requested compatibility level JAVA_${e.compatLevel} could not be set；Level is not supported by the active JRE or ASM version（当前 Java ${e.javaVersion}、ASM ${e.asmVersion}）`,
      steps: A([
        `先更新加载器 / Mixin，核对它们内置的 ASM 是否支持 JAVA_${e.compatLevel} 兼容级别`,
        `若当前 Java ${e.javaVersion || "运行时"} 不支持该级别，再换成 ${guess} 或游戏支持的运行时`,
        `同步更新 ${e.modId || e.mixinConfig || "日志中的 Mixin 配置"}，避免旧版模组继续请求当前运行时不支持的兼容级别`,
        "不支持换 Java 的设备就退回支持当前 Java 的游戏版本",
      ]),
      notes: [
        `JAVA_${e.compatLevel} 是 Mixin 的兼容级别，不是类文件版本 ${e.compatLevel}`,
        "这里既可能是 JRE 太旧，也可能是 Loader / Mixin 内置 ASM 太旧；不能仅凭级别数字断言某个 jar 损坏",
      ],
    };
  }

  if (e.type === "java_too_new") {
    const javaFor = (v) => (v >= 49 ? v - 44 : null);
    const need = javaFor(e.classMajor);
    const target = e.mixinTarget ? `Mixin 转换 ${e.mixinTarget} 失败` : "Mixin 转换失败";
    const mc = String(e.mcVersion || "");
    const requiredJava = /^1\.20(?:\.|$)/.test(mc) ? "17" : e.requiredJava || "该游戏要求的";
    return {
      fault: e.mixinTarget ? `Java 版本过高（Mixin / ASM 读不懂 class file ${e.classMajor}）` : `Java 运行时或加载器不支持 class file ${e.classMajor}`,
      evidence: A([
        `${target}：Unsupported class file major version ${e.classMajor}`,
        need ? `；class file ${e.classMajor} 对应 Java ${need}，当前 Mixin 的 ASM 版本还不支持` : "",
        e.javaVersion ? `（日志里 Java 版本为 ${e.javaVersion}）` : "",
      ]).join(""),
      steps: A([
        `${e.javaVersion ? `日志里当前 Java 是 ${e.javaVersion}，` : ""}在启动器里把该实例换成 Java ${requiredJava}${mc ? `（当前 Minecraft ${mc}）` : ""}，不要继续用日志里的新 Java`,
        "不要为了这套旧加载器强行升级 Forge 去追新 Java；先恢复它支持的 Java 运行时",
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
      fault: need ? `Java 版本过低（需要 Java ${need}）${e.classModName ? `：${e.classModName}${e.classModId ? ` (${e.classModId})` : ""} 无法加载` : ""}` : "Java 版本过低",
      evidence: need
        ? `${e.classOwner ? `加载 ${e.classOwner} 时，` : ""}游戏/模组用 Java ${need} 编译${reqTxt}，当前 Java ${cur || "版本太低"} 只支持到 class file ${e.currentClass}`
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
        getFact(e, "logHasMobileGlues", false)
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
      fault: `Fabric Renderer API 的渲染插件尚未注册就被取用${iris ? `（日志同时加载了 ${iris}${irisVer}）` : ""}`,
      evidence: A([
        `java.lang.UnsupportedOperationException: ${e.pluginMessage || "Attempted to retrieve active rendering plug-in before one was registered."}`,
        `；调用链是 RendererManager.getRenderer → Renderer.get${call}`,
        `；日志里相关版本：${api}${apiVer}${iris ? `、${iris}${irisVer}` : ""}`,
      ]).join(""),
      steps: A([
        `先检查 ${api}${apiVer} 是否随当前 Fabric API 完整安装，并确认渲染插件初始化早于方块渲染调用`,
        iris
          ? `日志同时加载了 ${iris}${irisVer}；更新或临时移出它做单项对照，验证是否只有该组合复现，但不能仅凭加载记录认定它导致插件未注册`
          : "临时移出最近安装的渲染 / 光影模组做对照，验证是否只有该组合复现",
        `确认 ${api}${apiVer} 与当前 Minecraft 和加载器版本匹配：重新下载完整 jar 覆盖旧文件，别只换其中一个渲染模组`,
        "日志里若还有其它渲染优化 / 光影模组，把它们更新到同一批兼容版本；不确定就全部移出，再一个个加回定位",
        `如果仍然崩溃，附完整日志和崩溃报告，重点说明 ${api}${iris ? ` 与 ${iris}` : ""} 的版本组合`,
      ]),
      notes: [
        "直接失败是取用渲染插件时尚未注册；日志没有证明具体版本冲突或模组加载顺序错误",
      ],
    };
  }

  if (e.type === "stack_overflow") {
    const cyc = e.soCycle && e.soCycle.length ? e.soCycle.join(" ↔ ") : "";
    const msg = e.soMessage ? `：${e.soMessage}` : "";
    const raw = e.soRaw || "java.lang.StackOverflowError";
    const tossingCycle = /ServerPlayer\.drop/.test(cyc) && /ForgeHooks\.onPlayerTossEvent/.test(cyc);
    const coreOnly = !!e.soOnlyCore && !e.soMod;
    return {
      fault: tossingCycle ? "丢弃物品时 ServerPlayer.drop 与 ForgeHooks.onPlayerTossEvent 无限递归，导致栈溢出" : "栈溢出（StackOverflowError）",
      evidence: A([
        `日志出现 ${raw}${msg}`,
        cyc ? `；调用栈反复在 ${cyc} 之间递归，直到栈空间耗尽` : e.soTop ? `；栈顶是 ${e.soTop}` : "",
        coreOnly ? `；崩溃报告仅列出 ${e.soCoreVersions || "Minecraft 与加载器"}，没有第三方模组` : e.soMod ? `；递归栈里点名的模组：${e.soMod}` : "",
        e.soCoremod ? `；前面还有 coremod ${e.soCoremod} 的转换报错` : "",
      ]).join(""),
      steps: A([
        coreOnly
          ? "在干净测试副本中复现丢弃物品，确认递归栈可稳定重现；本日志没有第三方模组可供移除或二分"
          : tossingCycle
          ? "先移出最近新增的物品/实体事件监听或 Drop 事件涉及模组，用备份实例二分对照；更新涉及 ServerPlayer.drop 的兼容补丁后再验证丢弃物品"
          : e.soMod
          ? `先更新或移除日志栈里的 ${e.soMod}，重启再试`
          : cyc
            ? `把 mods 里的模组先移出一半再启动，用二分法找出引发无限递归的模组：堆栈反复卡在 ${cyc}，常见是模组的 Mixin/coremod 把这段原版逻辑改成了无限递归`
            : "把 mods 里的模组先移出一半再启动，用二分法找出引发无限递归的模组",
        coreOnly
          ? `升级或重装与当前 Minecraft 匹配的加载器构建${e.soCoreUpdateTarget ? `；日志的版本检查给出目标 ${e.soCoreUpdateTarget}，可作为核对线索` : ""}，不要混用不同游戏版本的加载器`
          : e.soCoremod
          ? `日志前面有 coremod ${e.soCoremod} 的转换报错：确认 ${loadersLabel(e)} 与 Minecraft 版本匹配，并移除最近加入的 coremod`
          : "确认所有模组的 Minecraft 版本与加载器一致，移除旧版 Mixin/coremod 兼容补丁",
        coreOnly
          ? `升级后仍复现同一递归，向 Minecraft/加载器维护者反馈 ${cyc || e.soTop || "完整递归栈"} 和崩溃报告`
          : cyc
          ? `仍报 ${cyc} 递归就校验并重装当前游戏版本与 ${loadersLabel(e)}，再逐个把模组加回`
          : "仍报栈溢出就校验并重装当前游戏版本与加载器，再逐个把模组加回",
      ]),
      notes: ["栈溢出不是内存不足，调大 -Xmx 解决不了"],
    };
  }

  if (e.type === "gl_framebuffer" || e.type === "gl_framebuffer_attachment") {
    const callerFacts = A([
      e.glFrames?.length ? `真实调用链：${e.glFrames.join(" → ")}` : "",
      e.glParticipants?.length ? `；调用帧中的 Mixin 参与方：${e.glParticipants.join("、")}（参与不等同于责任归属）` : "",
      e.fbSuspectedNone ? "；崩溃报告为 Suspected Mods: NONE" : "",
    ]).join("");
    if (e.glFbIncomplete) {
      const r = String(e.renderer || "").toLowerCase();
      const hint = e.rendererHint || "";
      const isMG = e.mobileGlues || /mobileglues|sfpew/i.test(hint);
      const isKW = /krypton|\bkw\b/.test(r) || /krypton/i.test(hint);
      const other = isMG ? "Krypton Wrapper（KW）" : isKW ? "MobileGlues（MG）" : "另一个渲染器（KW / MG / Zink）";
      return {
        fault: e.glMod
          ? `${e.glMod} 创建自定义渲染目标时帧缓冲附件不完整（GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT）`
          : "原版渲染目标初始化时帧缓冲附件不完整（GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT）",
        evidence: A([
          e.glRaw || e.glFbRaw || "GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT",
          e.fbDesc ? `，崩溃阶段是 Description: ${e.fbDesc}` : "",
          e.backendApi ? `；渲染后端：${e.backendApi}` : "",
          e.fbGlDebug && e.fbGlDebug.length ? `；同一时段 GL 还报了：${e.fbGlDebug.join(" / ")}` : "",
          callerFacts,
          e.fbCallerVanilla && !e.glMod ? "；最终失败帧是原版 RenderTarget，不能据此断言某个业务模组主动调用" : "",
        ]).join(""),
        steps: A([
          `先把渲染器换成${other}再启动：FCL 里长按实例的“启动”，在渲染器里改选`,
          e.glMod ? `更新 ${e.glMod} 到与当前 Minecraft 和渲染器匹配的版本；若调用链经过 Ponder/Catnip，则核对 Ponder 与其 Catnip 依赖是否同套构建` : "先核对启动器、游戏客户端与渲染器版本是否配套；Suspected Mods: NONE 时不要凭 Mixin 标注点名移除模组",
          e.backendApi ? "如果换过渲染器还报同样的错，到启动器的渲染器设置里关掉它的扩展/自定义后端，让 Backend API 恢复成默认的 GL 路径" : "如果换过渲染器还报同样的错，到启动器的渲染器设置里关掉扩展项",
          "在测试副本中暂时关闭光影，并把渲染距离降到 8 区块做对照；这些设置用于缩小触发条件，不能证明显存不足",
          e.glMod ? `不需要 ${e.glMod} 的话，移除它` : "仍崩溃时保留完整日志、Backend API 和 GL 调试输出反馈渲染器维护者",
        ]),
        notes: [
          e.glMod ? "调用链已确认该模组参与自定义渲染目标创建；但附件组合为何被拒绝仍需结合渲染器验证" : "GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT 只证明帧缓冲附件组合未被接受；不能据此断言显存不足、模组责任或某种 GL 格式非法",
        ],
      };
    }
    const r = String(e.renderer || "").toLowerCase();
    const first = /krypton/.test(r)
      ? (getFact(e, "logHasMobileGlues", false)
        ? "把渲染器从 Krypton 换成 MobileGlues（MG），重启后再试"
        : "把渲染器从 Krypton 换成另一个渲染器，重启后再试")
      : "换一个渲染器后重试";
    const glRaw = e.glRaw || e.glFbRaw || "GL_FRAMEBUFFER_UNSUPPORTED";
    return {
      fault: e.glMod ? `${e.glMod} 请求的帧缓冲不被当前渲染器支持（GL_FRAMEBUFFER_UNSUPPORTED）` : "帧缓冲不被当前渲染器支持（GL_FRAMEBUFFER_UNSUPPORTED）",
      evidence: A([
        glRaw,
        e.glMod ? `；真实调用方 ${e.glMod}` : "；最终调用帧位于原版 RenderTarget 路径",
        callerFacts,
      ]).join(""),
      steps: A([
        first,
        e.glMod ? `更新 ${e.glMod} 到与当前 Minecraft 和渲染器匹配的版本` : "先按原版渲染初始化路径核对启动器、游戏客户端与渲染器版本是否配套；Suspected Mods: NONE 时不要把 Mixin 参与方当成已确认责任模组",
        e.glMod && e.glFrames?.some((f) => /CustomRenderTarget|UIRenderHelper/.test(f)) ? "同时检查该 UI 框架及同版本依赖的自定义渲染目标路径；调用链已由真实栈确认，不要把它淡化为无关的原版初始化" : "",
        e.glMod ? `不需要 ${e.glMod} 的话，移除它` : "仍崩溃时保留完整日志和渲染器版本反馈维护者",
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
        getFact(e, "logHasMobileGlues", false)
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
    vulkan: ["在启动器里把图形后端切到 OpenGL", "关闭光影和 Vulkan 涉及模组再启动", "桌面端更新显卡驱动；手机端更新系统版本，不能单独换 GPU 驱动"],
    gpudevicelossexception: ["保留 VK_ERROR_DEVICE_LOST 与 VulkanGpuSurface.present 完整调用栈", "核对 AMD Vulkan 驱动与图形运行时的版本和完整性", "关闭光影、降低渲染距离做对照；日志没有证明切到 OpenGL 能修复"],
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
      getFact(e, "logHasModsToml", false) ? "前置已装就核对版本区间，别只改 mods.toml" : "前置已装就核对版本区间，别只改配置文件",
      "不需要依赖它的模组就移除，别留着半套依赖",
    ],
    "hs-err-access-violation": [
      "看 Problematic frame 里的 dll/so 属于哪个模组，先更新或移除它",
      "检查 Java 版本与架构（32/64 位、arm64/x86_64）是否和实例一致",
      getFact(e, "logHasLatestLog", false)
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

  if (id === "process-exit" && !getFact(e, "logHasCrashReports", false) && !getFact(e, "logHasLatestLog", false)) {
    return {
      fault: e.loaderGuiError ? `加载器报告模组不兼容（${e.loaderGuiError}）` : "游戏进程异常退出，日志未记录最终 Java 异常",
      evidence: e.loaderGuiError
        ? `FabricGuiEntry.displayError：${e.loaderGuiError}；日志没有给出具体冲突模组或异常栈`
        : "日志没有记录足以确认根因的最终 Java 异常栈",
      steps: [
        "重新导出完整启动日志，保留退出前的错误、加载器提示和退出状态",
        "核对退出前是否手动停止游戏或由启动器结束进程",
        "若日志仍没有具体冲突项，附完整日志向整合包维护者反馈，不要仅凭退出码点名模组",
      ],
      notes: [e.loaderGuiError ? "null 表示加载器界面未提供具体冲突详情，不能据此判断是哪一个模组" : "当前日志没有证明存在 latest.log 或 crash-reports 文件"],
    };
  }

  if (id === "mod-loading-failed" || /Forge \/ NeoForge/.test(String(fault.title || ""))) {
    const loader = e.loaderName || "模组加载器";
    return {
      fault: `${loader} 模组加载失败（依赖缺失或版本不匹配）`,
      evidence: e.finalEvidence?.raw
        ? `${e.finalEvidence.raw}${e.modJar ? `；对应文件 ${e.modJar}` : ""}`
        : e.modJar ? `模组加载失败，日志点名文件 ${e.modJar}` : "日志没有给出更具体的模组名或异常；先看同篇日志里的 Failure message 或 Caused by",
      steps: [
        "打开完整崩溃报告，搜 Failure message、Missing or unsupported、Caused by 三段",
        "按日志点名的模组先更新或移除；缺前置就补前置，别先删一大批",
        "确认所有模组对应同一个 Minecraft 版本，Forge 与 Fabric 模组不能混装",
        getFact(e, "logHasCrashReports", false)
          ? (getFact(e, "logHasLatestLog", false)
            ? "仍看不出就附完整 latest.log / crash-report，不要只发最后几行"
            : "仍看不出就附完整启动日志 / crash-report，不要只发最后几行")
          : (getFact(e, "logHasLatestLog", false)
            ? "仍看不出就附完整 latest.log，不要只发最后几行"
            : "仍看不出就附完整启动日志，不要只发最后几行"),
      ],
    };
  }

  if (fallback) {
    return {
      fault: fault.title,
      evidence: e.finalEvidence?.raw || summarizeEvidence(id, e.evidence) || fault.title,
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
    evidence: e.finalEvidence?.raw || summarizeEvidence(id, e.evidence) || "日志没有提供更具体的异常信息",
    steps: [
      "查看崩溃报告中的异常栈，沿 Caused by 查找底层异常及涉及模组",
      "结合异常发生前的日志，对照对应错误页排查",
      getFact(e, "logHasLatestLog", false)
        ? "若日志不完整，请重新导出 latest.log 和同一时间的崩溃报告"
        : "若日志不完整，请重新导出完整启动日志和同一时间的崩溃报告",
    ],
  };
}

const safeSolutionText = (value) => String(value == null ? '' : value)
  .replace(/\uFFFD/g, '（乱码）')
  .replace(/\*\*\.\*\*\.\*\*\.\*\*/g, '版本号已遮挡（已脱敏）')
  .replace(/日志里被遮挡的版本/g, '版本号已遮挡（已脱敏）')
  .replace(/c\{MINECRAFT_USERNAME\}/g, '玩家')
  .replace(/jar（\s*）/g, '目标 jar')
  .replace(/^Link error:\s*Link error:\s*/i, 'Link error: ')
  .replace(/[；;]\s*$/, '');

/** 步骤只留动作：以“不要/别”开头的提醒和“无效/没意义”类结论统一进注意事项 */
export function buildSolution(fault, entities) {
  let sol = buildSolutionRaw(fault, entities);
  if (!sol) return sol;
  const e = entities || {};
  if (e.dupMods?.length && e.type !== 'mismatched_mods') {
    const ids = Array.from(new Set(e.dupMods.map((row) => row.id).filter(Boolean)));
    sol = { ...sol,
      evidence: A([sol.evidence, ids.length ? `另有重复模组记录：${ids.join("、")}，因果尚未确定` : "另有重复模组记录，因果尚未确定"]).join("；"),
      notes: [...(sol.notes || []), "重复模组是独立问题，不能仅凭它认定最终崩溃由该模组引起；先核对并只保留匹配版本"],
    };
  }
  if (e.secondaryIssues?.length) {
    const secondaryText = e.secondaryIssues.map((issue) => `第 ${issue.lineNo} 行 ${issue.raw || issue.exception || "独立异常"}`).join("；");
    sol = { ...sol,
      evidence: A([sol.evidence, `另有独立现场，因果尚未确定：${secondaryText}`]).join("；"),
      steps: [...(sol.steps || []), "另有独立异常现场，因果尚未确定；先分别验证主问题与这些记录，不要把它们强行归为同一原因"],
    };
  }
  if (e.netBindError && !/BindException|Permission denied/.test(String(sol.evidence || ""))) {
    const extra = `${sol.evidence ? "；" : ""}日志还出现 ${e.netBindError}（本地端口 / 联网权限被系统拒绝）`;
    sol = { ...sol, evidence: `${sol.evidence || ""}${extra}`.replace(/^；/, "") };
  }
  if (e.type === "mixin" && e.invalidDescriptor && e.mixinDetail && /Expected\b/.test(e.mixinDetail) && /\bfound\b/.test(e.mixinDetail)
    && !String(sol.evidence || "").includes(e.mixinDetail)) {
    sol = { ...sol, evidence: `${sol.evidence || "Mixin 注入失败"}；${e.mixinDetail}` };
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
  const notes = [...(sol.notes || [])];
  if (String(sol.fault || "").trim() && !notes.some((n) => String(n || "").trim())) {
    notes.push("按上述步骤修复后重新启动验证；若仍复现，保留完整日志和最终异常栈反馈对应维护者");
  }
  const cleaned = {
    ...sol,
    fault: safeSolutionText(sol.fault),
    evidence: safeSolutionText(sol.evidence),
    steps: steps.map(safeSolutionText).filter(Boolean),
    notes: A([...notes, ...moved]).map(safeSolutionText).filter(Boolean),
  };
  if (!cleaned.notes.length && cleaned.fault) cleaned.notes.push('按上述步骤修复后重新启动验证；若仍复现，保留完整日志和最终异常栈反馈对应维护者');
  return cleaned;
}
