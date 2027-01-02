/**
 * 日志实体/版本/依赖解析共享工具。
 * 从 legacy solutions.js 拆分：只负责纯解析与格式化，不包含模板文案。
 */

import { RESOURCE_JSON_DATA_WARN_RE } from "../priority.js";

// 从类的全限定名取它所属的模组 id：跳过 com/net/org 等前缀和 client/common/core/mods 这类通用段，
// 取第一个像模组名的段（net.caffeinemc.mods.sodium.client.gui.X -> sodium）
export const modIdFromClass = (cls) => {
  const parts = String(cls || "").split(/[.$]/).filter(Boolean);
  const skip = new Set([
    "com", "net", "org", "io", "dev", "me", "cn", "top", "xyz", "moe", "github", "gitlab", "mc", "libraries",
    "client", "common", "core", "api", "mods", "util", "impl", "internal", "mixin", "mod", "addon",
    "forge", "fabric", "neoforge", "neoforged", "loader", "launch", "transform", "event", "events", "minecraft",
    "java", "javax", "jdk", "sun", "jna", "modrinth", "theseus",
    "world", "level", "entity", "block", "item", "gui", "screen", "network", "packet", "command", "data", "registry",
  ]);
  // “<前缀>.<作者>.mods.<模组>” 这类结构（net.caffeinemc.mods.sodium）：mods 之后才是模组名
  const modsAt = parts.indexOf("mods");
  if (modsAt >= 0) {
    const after = parts.slice(modsAt + 1).find((p2) => /^[a-z][a-z0-9_]*$/.test(p2) && !skip.has(p2));
    if (after) return after;
  }
  const hit = parts.find((p2, i) => i > 0 && /^[a-z][a-z0-9_]*$/.test(p2) && !skip.has(p2));
  return hit || (!skip.has(parts[0]) ? parts[0] : "");
};

// 去掉 Fabric semver 末尾的构建分隔符（0.30.3- -> 0.30.3）和多余括号
// 缺失前置去重：同一请求方、同一依赖、同一区间的行只保留一条
export function dedupeDeps(deps) {
  const map = new Map();
  for (const d of deps || []) {
    const key = `${d.id}|${d.modId || d.name || ""}|${String(d.range || "").trim()}|${d.actual || ""}`;
    const prev = map.get(key);
    if (prev) {
      if ((!prev.wrong || !prev.wrong.length) && d.wrong && d.wrong.length) prev.wrong = d.wrong;
      continue;
    }
    map.set(key, d);
  }
  return Array.from(map.values());
}

// 区间展示：中文区间原样展示；方括号/比较符交给 formatRange；无数字的“任意”显示为“任意版本”
export function rangeText(r) {
  const s = String(r == null ? "" : r).trim();
  if (!s || s === "*") return "任意版本";
  if (/任意|any/i.test(s) && !/\d/.test(s)) return "任意版本";
  if (/^[[(]/.test(s) || /^(>=|<=|>|<|=)/.test(s)) return formatRange(s);
  if (/\{MINECRAFT_(?:USERNAME|UUID)\}|\*/.test(s)) {
    return s
      .replace(/(?:\{MINECRAFT_(?:USERNAME|UUID)\}[\w.+-]*)+/g, "被遮挡的版本")
      .replace(/\*+(?:[\w.+-]*\*+)+/g, "被遮挡的版本");
  }
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
}

// 资源包/资源数据里单个文件读不出来（metadata / sounds.json / 模型 / 帧索引）只会跳过它，
// 游戏照常启动，不能因此判成配置文件解析失败
export function isNonFatalJsonWarning(text, index) {
  const s = String(text || '');
  const lineEnd = s.indexOf('\n', index);
  const line = s.slice(index, lineEnd < 0 ? s.length : lineEnd);
  // 任何“读取失败但已回退/忽略/使用默认值”的 JSON 警告都只是单个文件问题，不影响启动；
  // 注意要连同上一行（日志前缀行）一起看，因为 JsonSyntaxException 常是下一行。
  const lineStart = s.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  const prevEnd = lineStart - 1;
  const prevStart = s.lastIndexOf('\n', Math.max(0, prevEnd - 1)) + 1;
  const prevLine = prevEnd > 0 ? s.slice(Math.max(0, prevStart), Math.max(0, prevEnd)) : '';
  // 回退默认配置的声明也可能紧跟在异常行下一行（例如 “Using default configuration...”）
  const nextEnd = lineEnd >= 0 ? s.indexOf('\n', lineEnd + 1) : -1;
  const nextLine = lineEnd >= 0 ? s.slice(lineEnd + 1, nextEnd < 0 ? s.length : nextEnd) : '';
  const both = `${prevLine}\n${line}\n${nextLine}`;
  // 资源包/资源数据里单个文件读不出来只会跳过它，游戏照常启动（metadata / sounds.json / 模型 / 帧索引）
  if (RESOURCE_JSON_DATA_WARN_RE.test(both)) return true;
  if (/Failed to load (?:config|settings|options?)[^\n]{0,200}?,?\s*using (?:the )?defaults?/i.test(both)
    || /using (?:the )?default (?:config(?:uration)?|settings?|values?)/i.test(both)
    || /(?:falling back|fallback) to (?:the )?defaults?/i.test(both)
    || /(?:skipping|ignoring|ignored) (?:this )?(?:file|config|entry|datapack|resource)/i.test(both)
    // 实体/方块实体数据里存的 JSON（自定义名、NBT 里的 JSON 字符串）读不出来只会跳过该字段
    || /Failed to (?:parse|load) (?:entity custom name|block ?entity data|entity data|block entity)/i.test(both)) return true;
  // “Failed to load config ... using default!” 后面的整段异常链（含 Caused by、栈帧）也是同一个非致命块：
  // 在最近 200 行里找“回退默认值/跳过文件”的声明，遇到崩溃/配置加载致命标记就停
  {
    const before = s.slice(Math.max(0, index - 14000), index);
    const lines = before.split('\n');
    for (let i = lines.length - 2; i >= 0 && i >= lines.length - 200; i -= 1) {
      const l = lines[i];
      if (!l) continue;
      if (/---- Minecraft Crash Report ----|ConfigLoadingException|Crash report saved|A fatal error has been detected/i.test(l)) break;
      if (RESOURCE_JSON_DATA_WARN_RE.test(l)) return true;
      if (/using (?:the )?defaults?|using (?:the )?default (?:config(?:uration)?|settings?|values?)|falling back to (?:the )?defaults?|(?:skipping|ignoring|ignored) (?:this )?(?:file|config|entry)|Failed to (?:parse|load) (?:entity custom name|block ?entity data|entity data|block entity)/i.test(l)) return true;
    }
  }
  // 实体/方块实体 NBT 里的 JSON 字符串（自定义名、组件等）解析失败只会让该字段取默认值，
  // 不会让游戏退出：异常栈里出现实体/组件反序列化帧时，这个 JSON 异常是非致命的
  {
    const after = s.slice(index, index + 3000);
    if (/com\.google\.gson\.stream\.MalformedJsonException|com\.google\.gson\.JsonSyntaxException/.test(line)
      && /(?:class_1297|class_1299|class_2561|net\.minecraft\.world\.entity|net\.minecraft\.network\.chat\.Component|EntityType\.by|EntityUtils\.|createEntityFromNBT|SchematicPlacingUtils|BlockEntity)/i.test(after)) return true;
  }
  // KubeJS 等模组在 INFO 级别捕获打印的资源包 JSON 报错，只是跳过该文件，不影响启动
  if (/Generated(?:Client)?ResourcePack/i.test(line)) return true;
  // Worker 线程捕获打印（[STDERR] / INFO 里带 STDERR）的 JSON 报错：模组自己读资源文件失败并跳过，
  // 不是主线程抛出的致命异常
  if (/\[STDERR\]/.test(line) && /(?:JsonSyntaxException|MalformedJsonException)/i.test(line)) return true;
  // Caused by 行可能距离 “Failed to load model” 超过 1800 字符（栈帧很长），放宽到 5000，
  // 但遇到崩溃/配置加载异常标记就截断
  const before = s.slice(Math.max(0, index - 5000), index);
  const fatalAt = Math.max(
    before.lastIndexOf('---- Minecraft Crash Report ----'),
    before.lastIndexOf('ConfigLoadingException'),
    before.lastIndexOf('Crash report saved'),
  );
  const window = fatalAt >= 0 ? before.slice(fatalAt) : before;
  // authlib 用 ObjectMapper 查询玩家档案/皮肤时，服务器返回任意非 JSON 响应都会抛 JsonSyntaxException，
  // 只是登录资料拉取失败；长栈帧可能跨过 5000 字符窗口，这里单独看前后一段并确认调用链来自 authlib/档案查询
  const authCtx = s.slice(Math.max(0, index - 8000), index + 8000);
  const authlibNoise = /com\.mojang\.authlib\.minecraft\.client\.ObjectMapper\.readValue|MinecraftClientException:\s*Failed to read value/i.test(authCtx)
    && /(?:Yggdrasil|fetchProfile|ProfileResolver|fetchSkinTextures|UkuButtonRenderer|MinecraftClientException)/i.test(authCtx);
  return authlibNoise
    || /Skipped language file|Ignoring invalid|Failed to load (?:model|blockstate|item model|sound cues|animation)|Unable to decode loot conditions|Could not decode GlobalLootModifier|Failed to process update information|Parsing error loading recipe|Couldn't parse data file|\[NoN Animation\]|\[NoN setup\]|afw_animdefs|non_entity_profiles/i.test(window)
    || (/com\.mojang\.authlib[\s\S]{0,2400}?MinecraftClientException: Failed to read value (?:Bad Gateway|Service Unavailable|Gateway Timeout)/i.test(before)
      && /(?:SSLHandshakeException|HTTP_ERROR|status=5\d\d|Yggdrasil)/i.test(before));
}

// 中文 Fabric 日志里“需要 Minecraft ... 但已经安装了的版本 ... 不对”的行（与缺失前置是两类问题）
export function parseMcVersionMismatch(t) {
  const out = [];
  const seen = new Set();
  const re = /模组 '(.+?)' \(([\w.-]+)\)[^\n]{0,80}?需要 'Minecraft' \(minecraft\) 的 ([^\n，。]+?)，但已经安装了的版本 ([\w.+-]+) 不对/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    const row = { name: m[1], id: m[2], range: m[3].trim(), actual: m[4] };
    const key = `${row.id}@@${row.range}@@${row.actual}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
    if (out.length >= 5) break;
  }
  return out;
}

// Fabric 的 Fix 行：Fix: add [add:needsofnature 1.5.1+1.21.11 ([[1.5.1+1.21.11,∞)]), add:geckolib 5.4.5 ([[5.4.5,∞)])], remove [], replace []
// 版本区间里还有一层方括号，不能按第一个 ] 截断
export function parseFixAdd(t) {
  const line = t.match(/Fix:\s*add\s*\[([^\n]*?)\]\s*,\s*remove\b/i) || t.match(/Fix:\s*add\s*\[([^\n]*)\]\s*$/im);
  if (!line) return [];
  // Fix add 语法里“任意版本”会写成占位的 1；中文建议明确写“任意版本”时不要展示成版本号 1
  const anyIds = new Set();
  for (const m of t.matchAll(/安装\s+([\w.-]+)\s*[，,]\s*任意版本/g)) anyIds.add(m[1]);
  for (const m of t.matchAll(/depends\s+([\w.-]+)\s+@\s+\[\*\]/g)) anyIds.add(m[1]);
  return Array.from(line[1].matchAll(/add:([\w.-]+)\s+([^\s,()\]]+)/g)).map((x) => (
    anyIds.has(x[1]) && x[2] === "1" ? `${x[1]} 任意版本` : `${x[1]} ${x[2]}`
  ));
}

// Fabric Fix 里的替换项：replace [[sodium 0.8.15+mc1.21.11] -> add:sodium 0.8.12 ([...])]
// 以及中文提示“将 模组 'Sodium' (sodium) 0.8.15+mc1.21.11 替换为 0.8.4 版本、... 或 0.8.12 版本”
export function parseFixReplace(t, includeAny = false) {
  const out = [];
  const put = (id, from, want, name, fixRange) => {
    if (!id || !want) return;
    if (fixRange && !String(fixRange).trim().startsWith("[")) {
      const raw = String(fixRange).trim();
      const openLower = raw.startsWith("(");
      const inner = raw.replace(/^\[+/, "").replace(/\]+$/, "");
      fixRange = `[${inner}${openLower ? "" : "]"}`;
    }
    const hit = out.find((x) => x.id === id);
    if (hit) {
      if (name && !hit.name) hit.name = name;
      if (from && !hit.from) hit.from = from;
      if (want && !hit.want) hit.want = want;
      if (fixRange && !hit.fixRange) hit.fixRange = fixRange;
    } else {
      out.push({ id, name: name || "", from: from || "", want, ...(fixRange ? { fixRange } : {}) });
    }
  };
  // 一个 replace 组可以同时列出同一模组的多个 jar；不能只保留逗号后的最后一个版本。
  // 区间自身带圆括号（∞)），先拆分条目再剥离最外层，不能按第一个 ) 截断。
  const replaceLine = (t.match(/Fix:\s*[^\n]*?\breplace\s*\[([^\n]*)/i) || [])[1] || "";
  const entryStarts = Array.from(replaceLine.matchAll(/\[[^\]]+\]\s*->\s*add:/g));
  for (let i = 0; i < entryStarts.length; i++) {
    const entry = replaceLine.slice(entryStarts[i].index, i + 1 < entryStarts.length ? entryStarts[i + 1].index : undefined).replace(/,\s*$/, "");
    const m = entry.match(/^\[*([^\]]+)\]\s*->\s*add:([\w.-]+)\s+([^\s,()\]]+)(?:\s*\(([\s\S]*)\))?/);
    if (!m) continue;
    let fixRange = (m[4] || "").trim();
    if (fixRange) {
      if (fixRange.startsWith("(") && fixRange.endsWith(")")) fixRange = fixRange.slice(1, -1);
      fixRange = fixRange.replace(/^\[+/, "").replace(/\]+$/, "");
      // 加载器占位的“任意版本”没有可执行目标，不能冒充版本号 1。
      // 但替换条目本身仍须保留，供模板结合 Minecraft/Loader 等环境生成兼容构建建议。
      const parts = fixRange.split(",").map((x) => x.trim());
      const lower = parts[0] || "";
      const upper = parts[1] || "";
      if (!/\d/.test(lower)) fixRange = "";
      else if (/\uFFFD|^$/.test(upper)) fixRange = `${lower},)`;
      fixRange = fixRange ? `[${fixRange}${fixRange.endsWith(")") || fixRange.endsWith("]") ? "" : "]"}` : "";
    }
    const sourceIds = Array.from(m[1].matchAll(/([\w.-]+)\s+([\w.+-]+)/g)).filter((x) => x[1] === m[2]).map((x) => x[2]);
    const from = sourceIds.join("、");
    // 占位目标可能只给数字 1，实际要替换的是左侧原模组；不能生成不存在的“模组 1”。
    const placeholder = !/^[\w.-]+$/.test(m[2]) && /^\d+$/.test(m[3]);
    const targetId = m[2].replace(/^add:/i, '');
    const want = placeholder ? "任意版本" : m[3];
    put(targetId, from || m[1].trim(), want, "", fixRange);
    const row = out.find((x) => x.id === targetId);
    if (row && placeholder) {
      row.placeholder = true;
      row.anyVersion = !fixRange;
      if (fixRange) row.want = "满足加载器版本区间的构建";
    }
  }
  // 名称可含撇号（Vixter's / Xaero's）；只有后接 (id) 的单引号才是名称边界。
  for (const m of t.matchAll(/将\s*(?:模组\s*)?'((?:[^']|'(?!\s*\())+)'\s*\(([\w.-]+)\)\s*(\S+)\s*替换为\s*([^\n。！!]+)/g)) {
    const want = m[4].trim().replace(/[：:]\s*$/, "").replace(/\s*版本/g, "");
    const tail = t.slice(m.index + m[0].length);
    const next = tail.search(/^\s*(?:[-*]\s*)?将\s/m);
    const peers = Array.from(tail.slice(0, next < 0 ? undefined : next).matchAll(/^[ \t]*-[ \t]*([\w.-]+)(?:[ \t]*[，,]?[ \t]*(.+?))?[ \t]*$/gm)).map((x) => {
      const detail = (x[2] || "").trim();
      return /^[\w.+~-]+$/.test(detail) ? { id: x[1], version: detail } : { id: x[1], version: "", ...(detail ? { range: detail } : {}) };
    });
    const hit = out.find((x) => x.id === m[2]);
    if (hit) {
      hit.name = m[1] || hit.name;
      hit.from = m[3] || hit.from;
      if (peers.length) hit.peers = peers;
      // 机器可读的 Fix 是加载器选定的精确目标；自然语言只描述原约束的下限，不能把目标软化。
      if (!hit.want || hit.want === "1") hit.want = want;
      else if (hit.placeholder && !hit.fixRange) hit.want = "与日志全部约束兼容的构建";
      if (/与这一模组兼容的\s*任意(?:版本)?/.test(want)) { hit.placeholder = true; hit.anyVersion = !hit.fixRange; hit.want = "与这一模组兼容的任意版本"; }
    } else {
      const row = { id: m[2], name: m[1], from: m[3], want, ...(peers.length ? { peers } : {}) };
      out.push(row);
    }
  }
  // 英文 Fix：Replace mod 'Name' (id) from with any version that is compatible with:
  for (const m of t.matchAll(/Replace mod '((?:[^']|'(?!\s*\())+)' \(([\w.-]+)\)\s+(\S+)\s+with\s+([\s\S]*?)(?=\n\s*(?:-\s*)?Replace mod|\nUnmet dependency listing:|\n\s*at\s|$)/gi)) {
    const peers = Array.from(m[4].matchAll(/^[ \t]*-[ \t]*([\w.-]+)(?:[ \t]*[，,]?[ \t]*(.+?))?[ \t]*$/gm)).map((x) => {
      const detail = (x[2] || "").trim();
      return /^[\w.+~-]+$/.test(detail) ? { id: x[1], version: detail } : { id: x[1], version: "", ...(detail ? { range: detail } : {}) };
    });
    put(m[2], m[3], m[4].split("\n")[0].trim(), m[1]);
    const row = out.find((x) => x.id === m[2]);
    if (row) {
      row.from = m[3];
      if (peers.length) row.peers = peers;
    }
  }
  // 本地化正文损坏时，名称/说明可能不可读，但 Fix 子项的 ASCII id/version 仍能恢复对端真实版本。
  const fixStart = t.search(/\bFix:/);
  if (fixStart >= 0) {
    const rest = t.slice(fixStart);
    const end = rest.search(/\n\s*at\s|\nUnmet dependency listing:|\n更多信息/);
    const block = end >= 0 ? rest.slice(0, end) : rest;
    const asciiPeers = Array.from(block.matchAll(/^[ \t]*-[ \t]*([\w.-]+)(?:[ \t]*[，,]?[ \t]*([\w.+~-]+)(?:[ \t]*版本)?)?[ \t]*$/gm)).map((x) => ({ id: x[1], version: x[2] || "" }));
    // 已能从自然语言 Fix 正确关联 peers 时，不再把后续所有子项套给每一条 Fix。
    if (!out.some((row) => row.peers?.length)) {
      for (const row of out) {
        const peers = asciiPeers.filter((p) => p.id !== row.id && (p.id !== "minecraft" || p.version));
        if (peers.length) row.peers = peers;
      }
    }
  }
  // 自然语言 Fix 未写范围时，只能用该模组 breaks 对端的明确下限补全；机器 Fix 的
  // “任意版本”是整套 peers 约束，不能套用无关的历史冲突。
  for (const row of out) {
    if (!row.peers?.length || row.fixRange || !/任意/.test(row.want || "")) continue;
    for (const peer of row.peers) {
      const neg = Array.from(t.matchAll(new RegExp(`NEG_HARD_DEP\\s+${row.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+[^\\s{]+\\s*\\{breaks\\s+${peer.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+@\\s*\\[([^\\]]+)\\]`, "gi"))).pop();
      const lower = neg?.[1].match(/^([\w.+-]+)/)?.[1];
      if (lower && /\d/.test(lower)) { row.want = `${lower} 及以上`; row.minimum = lower; break; }
    }
  }
  return includeAny ? out : out.filter((x) => !(!x.fixRange && !x.peers?.length && (/^与这一模组兼容的\s*任意/.test(x.want) || x.want === "1")));
}

// 中文 Fabric 依赖版本不满足（非 Minecraft）：Voxy 需要 Sodium 的 0.8.4 版本...，但已经安装了的版本 0.8.15 不对
export function parseFabricDepMismatch(t) {
  const out = [];
  const seen = new Set();
  const re = /模组 '(.+?)' \(([\w.-]+)\)\s*(\S+)\s+需要\s+(?:模组\s*)?'([^']+)'\s*\(([\w.-]+)\)\s*的\s+([^\n，。]+?)，但已经安装了的版本\s+([\w.+-]+(?:\/[\w.+-]+)*)\s*不对/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    if (/^(?:minecraft|java)$/i.test(m[5])) continue;
    const row = {
      name: m[1], modId: m[2], version: m[3],
      depName: m[4], depId: m[5], range: m[6].trim(), actual: m[7],
    };
    const key = `${row.modId}@@${row.depId}@@${row.range}@@${row.actual}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
    if (out.length >= 6) break;
  }
  return out;
}

// Fabric 的 Reason 行才是完整约束表；中文正文会截断，且 “fabric” 是旧式伪包名，
// 不能当成可安装模组。按请求方/依赖/区间去重，并按环境、API、其它依赖分组。
export function parseDependencyConstraints(t) {
  const rows = [];
  const seen = new Set();
  let count = 0;
  let ignoredPseudoCount = 0;
  for (const m of String(t || "").matchAll(/\bHARD_DEP(?:_NO_CANDIDATE|_INCOMPATIBLE_PRESELECTED)?\s+([\w.-]+)\s+(\S+)\s*\{depends\s+([\w.-]+)\s+@\s+\[([^\]]*)\]/g)) {
    count++;
    if (/^fabric$/i.test(m[3])) { ignoredPseudoCount++; continue; }
    const key = `${m[1]}|${m[3]}|${m[4]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ id: m[3], modId: m[1], version: m[2], range: m[4] });
  }
  const groupOf = (id) => /^(?:minecraft|java|fabricloader|fabric_loader|forge|neoforge|quiltloader)$/i.test(id)
    ? "environment" : /(?:^|[-_])(?:api|fabricapi)(?:$|[-_])/i.test(id) ? "api" : "dependencies";
  const groups = { environment: [], api: [], dependencies: [] };
  for (const row of rows) groups[groupOf(row.id)].push(row);
  return { count, rows, groups, ignoredPseudoCount };
}

export function cleanVersion(v) {
  const s = String(v == null ? "" : v)
    .trim()
    .replace(/^(?:\[|\()\s*/, "")
    .replace(/\s*[\])]$/, "")
    .replace(/-+$/, "")
    .trim();
  // 日志里被脱敏的版本号（**.**.**.**+build.1744 或 {MINECRAFT_USERNAME}.6.2）不能当成真实版本展示
  if (/^\*[\w.+-]*$/.test(s) || /\*\*/.test(s) || /\{MINECRAFT_(?:USERNAME|UUID)\}/.test(s)) return "日志里被遮挡的版本";
  return s;
}

// 日志里声明的“实例启用了哪个类转换器”（OptiFineTweaker / XxxTransformationService / INST_<X>=1）：
// 转换器会改写原版类，名字一律从日志里抽，不写死
export function detectClassTransformers(t) {
  const s = String(t || "");
  const out = [];
  const add = (name, full) => {
    if (!name) return;
    if (out.some((x) => x.name.toLowerCase() === name.toLowerCase())) return;
    out.push({ name, full: full || name, service: full && full.includes(".") ? full : "", mod: "" });
  };
  // 1) 显式类名：foo.bar.OptifineTransformationService / optifine.OptiFineTweaker（包前缀可选）
  for (const m of s.matchAll(/(?<![\w$])((?:[a-z][\w$]*\.)*[A-Z][\w$]*?(?:TransformationService|Tweaker))\b/g)) {
    const full = m[1];
    if (/^(?:net\.minecraftforge|cpw\.mods|net\.fabricmc|org\.spongepowered)\./i.test(full)) continue;
    if (/^(?:TransformationService|Tweaker)$/.test(full)) continue;
    add(full.split(".").pop(), full);
  }
  // 2) --tweakClass, xxx.YyyTweaker
  for (const m of s.matchAll(/--tweakClass[,\s]+([\w.$]+)/g)) add(m[1].split(".").pop(), m[1]);
  // 3) 启动器环境变量 INST_<X>=1（加载器自身的标记不算转换器；前面可能有 “Env: ” 之类前缀）
  const nice = { OPTIFINE: "OptiFine" };
  for (const m of s.matchAll(/INST_([A-Z][A-Z0-9_]*)=1\b/g)) {
    const raw = m[1];
    if (/^(?:FORGE|NEOFORGE|FABRIC|QUILT|LITELOADER|MCP|FML|MC|JAVA|LWJGL)$/i.test(raw)) continue;
    add(nice[raw] || raw, nice[raw] || raw);
  }
  return out;
}

// 日志里模组列表（Forge 1.12/1.8.9 的 "\tUCHIJAA\tmodid{ver} [Name] (jar)"、
// NeoForge/Forge 的 "Mod List:  Name Version (modid)"、Fabric 的 " - modid ver"）抽成统一结构
let cachedModListInput = null;
let cachedModListRows = null;

export function parseModList(t) {
  const s = String(t || "");
  if (s === cachedModListInput && cachedModListRows) {
    return cachedModListRows.map((row) => ({ ...row }));
  }
  const out = [];
  const add = (id, name, ver, jar) => {
    // patched client 是启动器生成的原版工件，不是用户安装的模组。
    if (/^minecraft-client-patched(?:[-.]|$)/i.test(id || "") || /^minecraft-client-patched-/i.test(jar || "")) return;
    const k = `${id || ""}|${name || ""}`.toLowerCase();
    if (!k || out.some((x) => `${x.id}|${x.name}`.toLowerCase() === k)) return;
    out.push({ id: id || "", name: name || id || "", version: ver || "", jar: jar || "" });
  };
  // Forge 1.12/1.8.9：制表符分隔的模组表行
  for (const m of s.matchAll(/^\t+[A-Za-z0-9+/=]{2,}\t([\w-]+)\{([^}]*)\}\s*\[([^\]]*)\]\s*\(([^)]*)\)/gm)) {
    add(m[1], m[3], m[2], m[4]);
  }
  // NeoForge / Forge Mod List：\t\tName Version (modid)
  for (const m of s.matchAll(/^\t{2,}([^\t\n]+?)\s+(\d[^\s(]*)\s+\(([\w.-]+)\)\s*$/gm)) {
    add(m[3], m[1].trim(), m[2], "");
  }
  // Forge / NeoForge 发现阶段：jar | modid | version | FORGE/NEOFORGE
  for (const m of s.matchAll(/^\s*([^\s|]+\.jar)\s*\|\s*([\w.-]+)\s*\|\s*([\w.+~-]+)\s*\|\s*(?:FORGE|NEOFORGE|FABRIC)\s*$/gim)) {
    add(m[2], m[2], m[3], m[1]);
  }
  // 带时间戳/线程前缀的 Forge 状态表：| LCH | modid | version | jar | ...
  // 首列必须是状态码，不能把表头 State 或状态图例当模组。
  for (const m of s.matchAll(/^[^\n|]*\|\s*[A-Z]{2,6}\s*\|\s*([\w.-]+)\s*\|\s*([^|\n]+?)\s*\|\s*([^|\n]+?\.jar)\s*\|/gm)) {
    add(m[1], m[1], m[2].trim(), m[3].trim());
  }
  // Fabric： - modid 1.2.3；崩溃报告中的缩进表：modid: 展示名 版本
  for (const m of s.matchAll(/^\s*-\s+([\w.-]+)\s+(\d[\w.+-]*)\s*$/gm)) {
    add(m[1], m[1], m[2], "");
  }
  for (const m of s.matchAll(/^\s+([\w.-]+):\s+(.+?)\s+(\d[\w.+-]*)\s*$/gm)) {
    add(m[1], m[2].trim(), m[3], "");
  }
  // Forge / NeoForge 崩溃报告 Mod List：jar | Name | modid | version | DONE | Manifest: ...
  // 逐行按列解析，避免长缩进行触发正则回溯（旧正则在大日志上会放大成数秒耗时）。
  for (const line of s.split(/\r?\n/)) {
    if (!line.startsWith("\t") || !line.includes("|")) continue;
    const cols = line.split("|");
    if (cols.length < 5) continue;
    const jar = cols[0].replace(/^\t+/, "").trim();
    const name = cols[1].trim();
    const id = cols[2].trim();
    const version = cols[3].trim();
    const status = cols[4].trim();
    if (!jar || jar.includes("\t") || !name || !/^[\w.-]+$/.test(id)) continue;
    if (!/^(?:DONE|DISABLED|ERROR)$/.test(status)) continue;
    add(id, name, version, jar);
  }
  // Found mod file "xxx.jar"：文件名里可能带 mc 版本后缀（embeddium-0.3.31+mc1.20.1、oculus-mc1.20.1-1.8.0）
  for (const m of s.matchAll(/Found mod file\s+"?([^"\n]*?\.jar)"?/gi)) {
    const jar = m[1].split(/[\\/]/).pop();
    const base = jar.replace(/\.jar$/i, "");
    // 去掉末尾的 “-版本号” 段（-1.8.0 / -0.3.31+mc1.20.1），剩下的才是模组名
    let id = base.replace(/-(?:v?\d[\w.+-]*)(?:-(?:v?\d[\w.+-]*))*$/, "");
    id = id.replace(/[-_ ](?:mc)?\d[\d.]*$/i, "");
    // 版本号：文件名里第一段以数字开头的 “-xxx”
    const vm = base.match(/-(v?\d[\w.+-]*?)(?:-mc[\d.]+)?$/);
    add(id, id, vm ? vm[1].replace(/^v/, "") : "", jar);
  }
  cachedModListInput = s;
  cachedModListRows = out;
  return out.map((row) => ({ ...row }));
}

// 模组自己的类加载失败（NoClassDefFoundError / ClassNotFoundException）：
// 这类异常发生在启动早期时，说明那个模组的 jar 不完整 / 版本不对，而不是缺前置。
// 模组名一律从日志抽：优先用模组列表里能对上的 id，否则用类名里的包段。
export function detectBrokenModClass(t, mods) {
  const s = String(t || "");
  const skipPkg = /^(?:java|javax|jdk|sun|net\.minecraft|com\.mojang|net\.minecraftforge|net\.neoforged|cpw\.|net\.fabricmc|org\.spongepowered|org\.objectweb|io\.netty|com\.google|org\.apache|org\.slf4j|org\.lwjgl|oshi\.)/i;
  const rows = Array.isArray(mods) && mods.length ? mods : parseModList(s);
  const modIds = new Set(rows.map((r) => String(r.id || "").toLowerCase()).filter((x) => x.length >= 2));
  const generic = new Set(["com", "net", "org", "io", "dev", "me", "cn", "top", "xyz", "moe", "github", "client", "common", "core", "api", "mods", "util", "impl", "internal", "mixin", "mod", "addon", "loader", "launch", "relauncher", "booter", "fake", "itf", "mixins", "forge", "neoforge", "fabric", "fabricloader", "quilt", "minecraft"]);
  const loaderIds = new Set(["forge", "neoforge", "fabric", "fabricloader", "fabric_loader", "quilt", "minecraft", "fmlcore", "javafml", "lowcodefml", "mclib"]);
  const idOf = (cls) => {
    const segs = String(cls).split(".");
    // 必须是带包名的类（至少 3 段），避免把 "10"、"Object" 这种当成模组名
    if (segs.length < 3 || !/^[a-z][\w$]*$/.test(segs[0])) return null;
    // 先找跟模组列表对得上的段（customskinloader、geckolib …）；
    // 加载器自身的通用段（neoforge/forge/fabric）不能抢走具体模组的包段
    const hit = segs.find((x) => modIds.has(x.toLowerCase()) && !loaderIds.has(x.toLowerCase()));
    if (hit) return { id: hit.toLowerCase(), name: (rows.find((r) => String(r.id).toLowerCase() === hit.toLowerCase()) || {}).name || hit };
    // 模组列表里没有：取包段里最像模组名的那一段（长度最长、去掉 common/client/core 这类通用段）
    const cand = segs.slice(0, -1).filter((x) => x.length >= 3 && !generic.has(x.toLowerCase()));
    if (!cand.length) return null;
    const pick = cand.reduce((a, b) => (b.length > a.length ? b : a), cand[0]);
    return { id: pick.toLowerCase(), name: pick };
  };
  for (const m of s.matchAll(/(NoClassDefFoundError|ClassNotFoundException):\s*([\w$./]+(?:\$[\w$]+)*)/g)) {
    const cls = m[2].replace(/\//g, ".");
    if (skipPkg.test(cls)) continue;
    const info = idOf(cls);
    if (!info) continue;
    return { modId: info.id, modName: info.name, modClass: cls, errorType: m[1] };
  }
  return null;
}

// coremod 构造时缺的是另一个库命名空间的类（如 NEI 缺 CodeChickenLib 的 ASMInit），
// 不是 coremod 插件自身缺失，也不是名为 codechicken 的前置。
export function detectCoremodLibraryMismatch(t) {
  const s = String(t || "");
  const rows = parseModList(s);
  for (const m of s.matchAll(/(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w$./]+)/g)) {
    const missing = m[1].replace(/\//g, ".");
    if (!/\.lib\./i.test(missing)) continue;
    const before = s.slice(Math.max(0, m.index - 2200), m.index);
    // 必须是 coremod 插件构造链；普通模组注册阶段继承 Minecraft/<init> 的缺类不是运行库配套问题。
    if (!/FMLCorePlugin|CoreModManager|FMLModType|coremod|CorePlugin/i.test(before)) continue;
    const callers = Array.from(before.matchAll(/at\s+((?:[\w$]+\.)+[\w$]+)\.<init>\([^\n]*/g));
    const caller = callers.find((f) => /~\[[^\]\n]+\.jar/.test(f[0])) || callers.pop()
      || Array.from(s.matchAll(/at\s+((?:[\w$]+\.)+[\w$]+)\.<init>\([^\n]*~\[([^\]\n]+\.jar)/g))
        .find((f) => !/\.lib\./i.test(f[1]));
    if (!caller || /\.lib\./i.test(caller[1]) || /^(?:net\.minecraft|net\.minecraftforge|cpw\.|org\.spongepowered|java\.|jdk\.)/i.test(caller[1])) continue;
    const jar = caller[0].match(/~\[([^\]\n]+\.jar)/)?.[1]?.split("/").pop() || "";
    const row = rows.find((r) => r.jar === jar) || rows.find((r) => caller[1].toLowerCase().includes(`.${r.id.toLowerCase()}.`));
    const jarVersions = Array.from(jar.matchAll(/-(\d+(?:\.\d+)+)(?=-|\.jar|$)/g));
    const lastVersion = jarVersions.at(-1);
    const namedJar = lastVersion ? jar.slice(0, lastVersion.index).replace(/-\d+(?:\.\d+)+$/, "") : "";
    return {
      callerClass: caller[1], callerMod: row?.name || namedJar || (jar ? modFromJar(jar) : ""),
      callerVersion: row?.version || lastVersion?.[1] || "", callerJar: jar,
      missingClass: missing, missingClassError: m[0].split(":")[0],
      providerHint: /^codechicken\.lib\./i.test(missing) ? "CodeChickenLib" : "",
      providerInstalled: rows.some((r) => /^(?:codechickenlib|ccl)$/i.test(r.id)),
    };
  }
  return null;
}

// coremod 前置缺类：日志里出现“相关模组自己的类 NoClassDefFoundError / ClassNotFoundException”，
// 而且崩在 Forge/FML 的 coremod 加载阶段（栈里有 FMLCorePlugin / FMLModType / coremod 之类的帧）。
// 类名、模组名、版本都从日志里抽。
export function detectMissingCoremod(t) {
  const s = String(t || "");
  const rows = parseModList(s);
  const modIds = new Map();
  for (const r of rows) if (r.id) modIds.set(String(r.id).toLowerCase(), r);
  // 只认“coremod 加载 / Mixin 早期引导”阶段的缺类，别的阶段（正常游戏加载）由各自的分支处理
  const isCoremodPhase = /CoreModManager|FMLCorePlugin|coremod|MixinBootstrap|MixinBooter|IEarlyMixinLoader|MixinPlatformAgentFML|EarlyMixin/i.test(s);
  if (!isCoremodPhase) return null;
  const skip = /^(?:java|javax|jdk|sun|net\.minecraft|com\.mojang|net\.minecraftforge|net\.neoforged|cpw\.|net\.fabricmc|org\.spongepowered|org\.objectweb|io\.netty|com\.google|org\.apache|org\.slf4j|org\.lwjgl|oshi\.)/i;
  const generic = new Set(["dev", "com", "net", "org", "io", "me", "cn", "top", "xyz", "moe", "github", "client", "common", "core", "api", "mods", "util", "impl", "internal", "mixin", "mod", "addon", "loader", "launch", "relauncher", "booter", "fake", "itf", "mixins"]);
  const withOwner = (meta, classAt, classError) => {
    const esc = meta.cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pluginAt = s.search(new RegExp(`Coremod\\s+\\w+:\\s*Unable to class load the plugin\\s+${esc}`, "i"));
    const before = pluginAt >= 0 ? s.slice(0, pluginAt) : "";
    const ownerJar = Array.from(before.matchAll(/FMLCorePluginContainsFMLMod marker in\s+([^\s]+\.jar)/gi)).pop()?.[1] || "";
    const callerFrame = Array.from(s.slice(classAt).matchAll(/^\s*at\s+([\w.$]+)\.([\w$<>]+)\([^\n]*~\[([^\]\n]+\.jar)/gm))
      .find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|cpw\.|net\.fabricmc|org\.spongepowered|com\.modrinth\.theseus)\./.test(f[1]));
    const callerJar = callerFrame?.[3] ? callerFrame[3].replace(/^!/, "").split(/[!%:]/)[0].replace(/^![^/\\]*[\\/]/, "") : "";
    const effectiveJar = ownerJar || callerJar;
    const loadFrame = (s.slice(classAt).match(/^\s*at\s+([\w.$]+\.(?:loadCoreMod|discoverCoreMods))\(/m) || [])[1] || "";
    return { ...meta, mod: effectiveJar ? (modFromJar(effectiveJar) || meta.mod) : meta.mod, ownerJar: effectiveJar, callerClass: callerFrame ? `${callerFrame[1]}.${callerFrame[2]}` : "", declaredClassOwner: pluginAt >= 0, classError, loadFrame };
  };
  for (const m of s.matchAll(/(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w$./]+)/g)) {
    const cls = m[1].replace(/\//g, ".");
    const segs = cls.split(".");
    // 必须是带包名的类（至少 3 段），且第一段像个正常包名
    if (segs.length < 3 || !/^[a-z][\w$]*$/.test(segs[0])) continue;
    if (skip.test(cls)) continue;
    // 缺的这个类必须被 coremod 机制加载（Class.forName → CoreModManager.loadCoreMod / discoverCoreMods）
    const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const clsSlash = cls.replace(/\./g, "/");
    const escSlash = clsSlash.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const loaderRef = new RegExp(`(?:CoreModManager\\.(?:loadCoreMod|discoverCoreMods)|EarlyMixinLoader|MixinBootstrap|MixinBooterPlugin|ModDiscoverer)[\\s\\S]{0,1200}?(?:${escSlash}|${esc})`, "i").test(s)
      || new RegExp(`(?:${escSlash}|${esc})[\\s\\S]{0,600}?(?:CoreModManager\\.(?:loadCoreMod|discoverCoreMods)|MixinBooterPlugin|ModDiscoverer)`, "i").test(s)
      || new RegExp(`Coremod\\s+\\w+:\\s*Unable to class load the plugin\\s+(?:${escSlash}|${esc})`, "i").test(s);
    if (!loaderRef) continue;
    // 模组名：① 栈里出现过 TRANSFORMER/<模组>@<版本>/ 帧 → 用它
    const tf = new RegExp(`TRANSFORMER/([\\w.-]+)@([\\w.+-]+)/[^\\n]*\\n[\\s\\S]{0,4000}?(?:${escSlash}|${esc})`).exec(s)
      || new RegExp(`(?:${escSlash}|${esc})[\\s\\S]{0,2000}?TRANSFORMER/([\\w.-]+)@([\\w.+-]+)/`).exec(s);
    if (tf && tf[1] && !/^(?:minecraft|forge|neoforge)$/i.test(tf[1])) {
      return withOwner({ cls, mod: tf[1], version: tf[2] || "" }, m.index, m[0].startsWith("ClassNotFoundException") ? "ClassNotFoundException" : "NoClassDefFoundError");
    }
    // ② 模组列表里能对上的包段
    const idHit = segs.find((x) => modIds.has(x.toLowerCase()));
    if (idHit) {
      const row = modIds.get(idHit.toLowerCase());
      return withOwner({ cls, mod: (row && row.name) || idHit, version: (row && row.version) || "" }, m.index, m[0].startsWith("ClassNotFoundException") ? "ClassNotFoundException" : "NoClassDefFoundError");
    }
    // ③ 按包段猜：优先取最像模组名（最长）的非通用包段，包里全是通用段就用类名本身
    const cand = segs.slice(0, -1).filter((x) => x.length >= 3 && !generic.has(x.toLowerCase()));
    const pick = cand.length ? cand.reduce((a, b) => (b.length > a.length ? b : a), cand[0]) : segs[segs.length - 1].replace(/\$.*/, "");
    return withOwner({ cls, mod: pick, version: "" }, m.index, m[0].startsWith("ClassNotFoundException") ? "ClassNotFoundException" : "NoClassDefFoundError");
  }
  return null;
}

// 日志里声明的 Java 版本要求（加载器/实例清单里的 "requires Java N"、"Java 17 or above" 等）
export function detectRequiredJava(t) {
  const s = String(t || "");
  const hit = s.match(/(?:requires?|needs?|minimum(?:\s+java)?|java)\s*(?:version)?\s*[:=]?\s*(?:>=?\s*)?(\d{1,2})\s*(?:\+|or above|及以上|以上)/i)
    || s.match(/Java\s+(\d{1,2})\s*(?:\+|or (?:newer|above|higher)|及以上)/i)
    || s.match(/(?:需要|要求)\s*Java\s*(\d{1,2})/i);
  return hit ? Number(hit[1]) : null;
}

// 把 [1.20.1,1.21) / >=X <Y / X ~ Y 统一成“大于等于…、小于…”
export function formatRange(raw, preserveMavenSuffix = false) {
  // 结构化依赖区间可能使用 Maven 的 0.30.3- 版号；仅在该口径下保留末尾 '-'。
  const rangeVersion = (value) => {
    if (preserveMavenSuffix) {
      const text = String(value == null ? "" : value).trim();
      return /^\*[\w.+-]*$/.test(text) || /\*\*/.test(text) || /\{MINECRAFT_(?:USERNAME|UUID)\}/.test(text)
        ? "日志里被遮挡的版本" : text;
    }
    return cleanVersion(value);
  };
  let s = String(raw == null ? "" : raw).trim();
  if (!s || s === "*") return "";
  // “任意 0.9.x 版本”这种写法：任意只是前缀，真正的范围是 0.9.x
  if (/任意|any/i.test(s)) {
    const rest = s.replace(/^(?:任意|any(?:\s+version)?)\s*/i, "").replace(/\s*版本$/i, "").trim();
    if (!rest || rest === "*") return "任意版本";
    // 0.9.x / 1.2.x 这类通配：说清楚是“0.9.x 版本”
    if (/^[\d.]+[xX]$/.test(rest)) return `${rest.toLowerCase()} 版本`;
    s = rest;
  }
  const exact = s.match(/^=\s*([\w.+-]+)$/);
  if (exact) return `等于 ${rangeVersion(exact[1])}`;
  // Forge 可能把多个可接受版本写成离散集合，不能把集合边界误报成连续区间。
  const exactPairs = Array.from(s.matchAll(/\[\s*([^,()[\]]+)\s*,\s*([^,()[\]]+)\s*\]/g));
  if (exactPairs.length > 1 && exactPairs.every((m) => m[1].trim() === m[2].trim())
      && exactPairs.map((m) => m[0]).join("").replace(/[,\s]/g, "") === s.replace(/[,\s]/g, "")) {
    return exactPairs.map((m) => `等于 ${rangeVersion(m[1])}`).join(" 或");
  }
  const exactList = s.match(/^[\w.+-]+(?:\s*,\s*[\w.+-]+)+$/);
  if (exactList) return s.split(/\s*,\s*/).map((v) => `等于 ${rangeVersion(v)}`).join(" 或");
  const gteOpen = s.match(/^\[\s*([^,)]+?)\s*(?:,\s*\)|,\s*\])$/);
  if (gteOpen) return `大于等于 ${rangeVersion(gteOpen[1])}`;
  const gtOpen = s.match(/^\(\s*([^,)]+?)\s*,\s*\)$/);
  if (gtOpen) return `大于 ${rangeVersion(gtOpen[1])}`;
  const lteOpen = s.match(/^\(\s*,\s*([^)\]]+?)\s*\]$/);
  if (lteOpen) return `小于等于 ${rangeVersion(lteOpen[1])}`;
  const closed = s.match(/^(\[|\()\s*([^,]+?)\s*,\s*([^)]+?)\s*(\]|\))$/);
  if (closed) {
    const low = closed[1] === "[" ? "大于等于" : "大于";
    const high = closed[4] === "]" ? "小于等于" : "小于";
    return `${low} ${rangeVersion(closed[2])}、${high} ${rangeVersion(closed[3])}`;
  }
  const bare = s.replace(/^\[|\]$/g, "").trim();
  // 上传脱敏把版本替换成 **.**.**.**：仍要保留比较符，否则“大于等于某个版本”会丢成“任意版本”
  if (/\*/.test(bare)) {
    const op = (bare.match(/^(>=|<=|>|<|=)/) || [])[1] || "";
    const cn = /及以上|或更高/.test(bare) ? "大于等于 " : /及以下|或更低/.test(bare) ? "小于等于 " : "";
    const word = { ">=": "大于等于 ", "<=": "小于等于 ", ">": "大于 ", "<": "小于 ", "=": "等于 " }[op] || cn;
    return `${word}日志里被遮挡的版本`;
  }
  const gte = bare.match(/>=\s*([^\s,<]+)/);
  const lt = bare.match(/<\s*([^\s,>=]+)/);
  if (gte && lt) {
    return `大于等于 ${rangeVersion(gte[1])}、小于 ${rangeVersion(lt[1])}`;
  }
  const range = bare.match(/^(.+?)\s*~\s*(.+)$/);
  if (range) {
    return `大于等于 ${rangeVersion(range[1])}、小于 ${rangeVersion(range[2])}`;
  }
  return rangeVersion(s);
}

export function versionNums(v) {
  const m = String(v == null ? "" : v).match(/\d+(?:\.\d+)*/);
  return m ? m[0].split(".").map(Number) : null;
}

export function cmpVersion(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** 当前版本相对要求区间的位置：low / high / in / ""（未知） */
export function rangePosition(range, actual) {
  const cur = versionNums(actual);
  if (!cur) return "";
  const s = String(range == null ? "" : range).trim();
  if (/^(?:\*|任意(?:版本)?|any(?: version)?)$/i.test(s)) return "in";
  const wildcard = s.match(/^(\d+(?:\.\d+)*)\.[xX*]$/);
  if (wildcard) {
    const prefix = versionNums(wildcard[1]) || [];
    return cmpVersion(cur.slice(0, prefix.length), prefix) === 0 ? "in" : cmpVersion(cur.slice(0, prefix.length), prefix) < 0 ? "low" : "high";
  }
  const belowCn = s.match(/^([\w.+-]+)\s*(?:以下|及以下)(?:任意)?版本$/);
  const aboveCn = s.match(/^([\w.+-]+)\s*(?:及以上|或更高)(?:任意)?版本$/);
  if (belowCn) return cmpVersion(cur, versionNums(belowCn[1]) || []) <= 0 ? "in" : "high";
  if (aboveCn) return cmpVersion(cur, versionNums(aboveCn[1]) || []) >= 0 ? "in" : "low";
  const betweenCn = s.match(/^从\s*([\w.+-]+?)-?\s*[（(]含[）)]\s*到\s*([\w.+-]+?)-?\s*[（(]不含[）)]\s*(?:的)?任意版本$/);
  if (betweenCn) {
    if (cmpVersion(cur, versionNums(betweenCn[1]) || []) < 0) return "low";
    return cmpVersion(cur, versionNums(betweenCn[2]) || []) >= 0 ? "high" : "in";
  }
  const caret = s.match(/^\^\s*([\w.+-]+)/);
  if (caret) {
    const base = versionNums(caret[1]);
    if (!base || !base.length) return "";
    const hi = base.slice();
    hi[hi.length - 1] += 1;
    return cmpVersion(cur, base) < 0 ? "low" : cmpVersion(cur, hi) >= 0 ? "high" : "in";
  }
  const tilde = s.match(/^~\s*([\w.+-]+)/);
  if (tilde) {
    const base = versionNums(tilde[1]);
    if (!base || !base.length) return "";
    const hi = base.slice();
    hi[hi.length - 1] += 1;
    return cmpVersion(cur, base) < 0 ? "low" : cmpVersion(cur, hi) >= 0 ? "high" : "in";
  }
  const exactPairs = Array.from(s.matchAll(/\[\s*([^,()[\]]+)\s*,\s*([^,()[\]]+)\s*\]/g));
  const exactVersions = exactPairs.length > 1 && exactPairs.every((m) => m[1].trim() === m[2].trim())
    && exactPairs.map((m) => m[0]).join("").replace(/[,\s]/g, "") === s.replace(/[,\s]/g, "")
    ? exactPairs.map((m) => m[1].trim())
    : /^[\w.+-]+(?:\s*,\s*[\w.+-]+)+$/.test(s) ? s.split(/\s*,\s*/) : [];
  if (exactVersions.length) {
    if (exactVersions.some((v) => cmpVersion(cur, versionNums(v) || []) === 0)) return "in";
    const ordered = exactVersions.map((v) => versionNums(v) || []).sort(cmpVersion);
    return cmpVersion(cur, ordered[0]) < 0 ? "low" : cmpVersion(cur, ordered[ordered.length - 1]) > 0 ? "high" : "";
  }
  if (/^[\w.+-]+$/.test(s) && versionNums(s)) {
    const cmp = cmpVersion(cur, versionNums(s));
    return cmp === 0 ? "in" : cmp < 0 ? "low" : "high";
  }
  let lo = null;
  let hi = null;
  const closed = s.match(/^[[(]\s*([^,)\]]+?)\s*,\s*([^)\]]*?)\s*[\])]$/);
  if (closed) {
    lo = versionNums(closed[1]);
    hi = versionNums(closed[2]);
  } else {
    const gte = s.match(/>=\s*([^\s,<>[\]]+)/);
    const lt = s.match(/<\s*([^\s,<>[\]]+)/);
    if (gte) lo = versionNums(gte[1]);
    if (lt) hi = versionNums(lt[1]);
    if (!gte && !lt) {
      const eq = s.match(/^=\s*([\w.+-]+)$/);
      if (eq) {
        lo = versionNums(eq[1]);
        hi = lo;
      }
    }
  }
  if (lo && cmpVersion(cur, lo) < 0) return "low";
  if (hi && cmpVersion(cur, hi) > 0) return "high";
  if (lo || hi) return "in";
  return "";
}

export function modFromJar(name) {
  let s = String(name || "").replace(/\.jar.*$/i, "");
  s = s.replace(/-mc\d[\w.+-]*$/i, "");
  // 名字里的 -2-core / -3-core 这类分段（如 chapter-of-yuusha-3-core）不是版本号，不能截掉
  const segments = s.split("-");
  const lastSeg = segments[segments.length - 1];
  if (segments.length > 1 && lastSeg === "core") return s;
  s = s.replace(/(?:-\d[\w.+-]*)+$/g, "");
  s = s.replace(/-(?:forge|fabric|neoforge)$/i, "");
  return s || String(name || "").replace(/\.jar.*$/i, "");
}

// Forge/NeoForge 崩溃报告里的依赖失败块：
//   Failure message: Mod planetsplus requires ad_astra 1.15.19 or above, and below 1.16.6,
//       Currently, ad_astra is 1.15.5
// 也兼容 “Currently, create is not installed”、“requires create any” 和 “only supports jei 1.2 or above”。
export function parseForgeFailureMessages(text) {
  const rows = [];
  const re = /Failure message:\s*Mod\s+([\w.-]+)\s+(?:requires|only supports)\s+([\w.-]+)(?:\s+([^\n]*))?(?:\n\s*Currently,\s*([\w.-]+)\s+is\s+([^\n]+))?/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (rows.length >= 20) break;
    const mod = m[1];
    const dep = m[2];
    let spec = String(m[3] || "").replace(/[\s,，]+$/, "").trim();
    let actual = String(m[5] || "").replace(/[\s,，]+$/, "").trim();
    // Forge 的 Currently 有时与 Failure message 同一行，版本会被宽松的 spec 吃掉。
    const inline = spec.match(/^(.*?)\s*Currently,\s*([\w.-]+)\s+is\s+([\w.+-]+)$/i);
    if (inline) { spec = inline[1].replace(/[\s,，]+$/, "").trim(); actual = inline[3]; }
    const missing = !actual || /not installed|missing/i.test(actual);
    let range = "";
    if (spec && !/^any$/i.test(spec)) {
      // 版本段里可能带 Minecraft 前缀（1.20.1:4.8.2 or above），要一起保留
      const V = "[\\w.+:-]+";
      const band = spec.match(new RegExp(`^(${V})\\s+or above,\\s*and below\\s+(${V})$`, "i"));
      const above = spec.match(new RegExp(`^(${V})\\s+or above$`, "i"));
      const below = spec.match(new RegExp(`^(${V})\\s+or below$`, "i"));
      if (band) range = `[${band[1]},${band[2]})`;
      else if (above) range = `[${above[1]},)`;
      else if (below) range = `(,${below[1]}]`;
      else if (/^[\w.+:-]+$/.test(spec)) range = `=${spec}`;
      else range = spec;
    }
    const key = `${mod}\u0000${dep}\u0000${range}\u0000${actual}`;
    if (!rows.some((r) => r.key === key)) {
      const exact = !missing && /^\s*[\w.+-]+(?:\s*,\s*[\w.+-]+)+\s*$/.test(spec);
      rows.push({ key, mod, dep, range, actual, missing, exact });
    }
  }
  return rows;
}

// 上传脱敏会把版本替换成 **.**.**.**，尽量从 Forge 的英文原文里还原
export function recoverMaskedVersions(e, t) {
  if (/\*/.test(e.actual || "")) {
    const cy = t.match(/Currently,[^\n]*?\bis\b[^\d\n]{0,12}(\d[\w.+-]*)/i);
    if (cy) e.actual = cy[1].replace(/[.,;]+$/, "");
  }
  if (/\*/.test(e.expected || "")) {
    const oa = t.match(/only supports[\s\S]{0,120}?(\d[\w.+-]*)\s+or above/i);
    if (oa) e.expected = `[${oa[1]},)`;
    // Forge 的英文失败行常保留真实下限，只有上限被上传脱敏遮挡。
    const clean = t.replace(/§[0-9A-Za-z]|\uFFFD+[0-9A-Za-z]?/g, " ");
    if (e.target) {
      const target = String(e.target).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const required = clean.match(new RegExp(`requires\\s+${target}\\s+(\\d[\\w.+-]*)\\s+or above`, "i"));
      if (required) e.expected = `[${required[1]},)`;
    }
    const band = clean.match(/requires\s+[^\n]*?(\d[\w.+-]*)\s+or above,\s*and below\s+([\w.*+-]+)/i);
    if (band) e.expected = `[${band[1]},${band[2]})`;
  }
}

// 是否属于 Holy-GL4ES 渲染器原生崩溃（抽取与模板共用）
export function isHolyCrash(e) {
  const mod = String(e.nativeModule || "").split(/[\\/]/).pop();
  return mod
    ? /^libgl4es(?:_114)?\.so$/i.test(mod)
    : /^Holy-GL4ES$/i.test(e.renderer || "");
}
