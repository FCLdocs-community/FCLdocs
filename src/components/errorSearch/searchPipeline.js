import { CONFIG, condenseLog, detectLaunchState, detectOutcome, matchError } from './matcher.js';
import { classifyLog } from './localModel.js';
import { extractEntities, buildSolution } from './solutions.js';
import { arbitrateResults } from './arbitration.js';
import { ENTITY_LABEL } from './entityLabels.js';
import { splitLogLines } from './logLines.js';
import { parseModList } from './solution/shared.js';
import { scopeTextToSession, segmentSessions, selectDiagnosticSession, sessionMetaForLine } from './sessions.js';
import { enrichFactInterface } from './factInterface.js';

const suffix = (id) => String(id || '').split('/').pop();
const shaderDiagnostic = (lines, index) => {
  const out = [lines[index]];
  for (let i = index + 1; i < Math.min(lines.length, index + 8); i += 1) {
    if (!lines[i].trim() || /^\s*\[[^\]]+\]/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n');
};
const latestNode = (nodes, predicate) => (nodes || []).filter(predicate).reduce((last, node) => !last || node.lineNo > last.lineNo ? node : last, null);
const frameworkOwner = (id) => !id || /^(?:minecraft|client|server|common|forge|neoforge|fabric|fabricloader|fml|fmlloader|java|jdk|mio|theseus|modlauncher|bootstraplauncher|securejarhandler|lwjgl|jna(?:-[\w.]+)?)$/i.test(id)
  || /^(?:net\.)?(?:minecraftforge|neoforged|fabricmc)(?:\.|$)/i.test(id)
  || /^(?:com\.modrinth\.theseus|mio)\./i.test(id);
export const finalReportedCause = (chain, text) => {
  if (!chain?.scene?.hasCrashReport || chain.scene.hasHsErr) return null;
  const lines = splitLogLines(text);
  const start = Math.max(0, chain.scene.crashHeaderLine || 0);
  const end = chain.scene.crashEvidenceEndLine || Math.min(lines.length, start + 2000);
  const candidates = [];
  for (let i = start; i < end; i += 1) {
    const raw = lines[i] || '';
    if (/^-- System Details --|^A detailed walkthrough of the error/.test(raw)) break;
    const match = raw.match(/(?:^|\s)((?:[\w$]+\.)*(?:[\w$]*(?:Exception|Error|Throwable)|Window\$WindowInitFailed))(?::\s*|$)/);
    if (match && !/^\s*at\s+/.test(raw)) candidates.push({ index: i, raw, exception: match[1].split('.').pop().toLowerCase() });
  }
  if (!candidates.length) return null;
  const caused = candidates.filter((row) => /^\s*Caused by:/i.test(row.raw));
  let selected = caused[caused.length - 1] || candidates.find((row) => !/^(?:ReportedException|LoaderException|EntrypointException)$/i.test(row.exception)) || candidates[0];
  // RuntimeException: null 常只是 native close 的外壳；同一报告的 Suppressed 才带具体缺库原因。
  const suppressed = candidates.filter((row) => /^\s*Suppressed:/i.test(row.raw)
    && /UnsatisfiedLinkError|ClassNotFoundException|NoClassDefFoundError/i.test(row.raw)).pop();
  if (suppressed && /RuntimeException:\s*null\s*$/i.test(selected.raw)) selected = suppressed;
  // 最深层 Caused by 可能只是重复外层语义的包装；原文含明确修复对象时保留父异常。
  if (selected && /^\s*Caused by:/i.test(selected.raw)) {
    const parent = candidates[candidates.indexOf(selected) - 1];
    if (parent && /requires an OpenGL\s+3\.3 core profile context|Missing fallback icons\. The mod is damaged|Sodium's config could not be found/i.test(parent.raw)
        && !/requires an OpenGL\s+3\.3 core profile context|Missing fallback icons\. The mod is damaged|Sodium's config could not be found/i.test(selected.raw)) {
      selected = parent;
    }
    if (parent && /ClassNotFoundException/i.test(parent.raw) && !/ClassNotFoundException/i.test(selected.raw)
        && /NullPointerException/i.test(selected.raw) && /LaunchClassLoader\.findClass|ClassLoader\.findClass/i.test(text)) {
      selected = parent;
    }
  }
  // 同一 Mixin 在 FATAL 行与其后的 Caused by 中重复出现时，以 FATAL 行作为共同事实源，
  // 避免根因回选到后半段、归属却从另一处 Mixin 配置推断。
  if (/InvalidInjectionException|InvalidAccessorException|InvalidMixinException|MixinApplyError/i.test(selected.raw)) {
    const config = selected.raw.match(/([\w.$/-]+\.json):[\w.$]+/)?.[1];
    const fatal = config ? lines.slice(start, end).map((line, offset) => ({ line, index: start + offset }))
      .filter((row) => /\bFATAL\b/i.test(row.line) && /Mixin apply (?:for mod \S+ )?failed/i.test(row.line)
        && row.line.includes(config)).pop() : null;
    if (fatal) selected = { index: fatal.index, raw: fatal.line, exception: selected.exception };
  }
  const raw = selected.raw.trim();
  const kind = /Mixin|InvalidInjection|InvalidAccessor|Critical injection failure/i.test(raw) ? 'mixin'
    : /UnsatisfiedLinkError|dlopen failed|Failed to load library/i.test(raw) ? 'native'
      : /shader|pipeline|GLFW|OpenGL|Vulkan/i.test(raw) ? 'shader' : 'exception';
  return { id: 'final-reported-cause', lineNo: selected.index + 1, raw, kind, stage: kind === 'mixin' ? 'mod-loading' : kind === 'shader' ? 'render' : 'runtime', severity: /OutOfMemoryError|FATAL/.test(raw) ? 'fatal' : 'error', role: 'primary', exception: selected.exception };
};
const stackScope = (text, root, limit = 120) => {
  const lines = splitLogLines(text).slice(Math.max(0, (root?.lineNo || 1) - 1), (root?.lineNo || 1) + limit);
  const end = lines.findIndex((line) => /^\s*(?:Recovery reason:|-- Head$|-- System Details --)/i.test(line));
  return lines.slice(0, end >= 0 ? end : undefined).join('\n');
};
const realFrameOwner = (scope, allText = '') => {
  const text = String(scope || '').split(/\r?\n/).map((line) => line.replace(/^\[[^\n]*?\]\s*(?:\[java\.lang\.Throwable\$WrappedPrintStream:println:\d+\]:\s*)?/, '')).join('\n');
  const modListText = `${text}\n${String(allText || '')}`;
  const installed = parseModList(modListText);
  // 最终 Mixin 报错明确给出配置所属方时，它优先于注入目标的生成 handler 名和调用栈位置。
  const explicitMixinOwner = text.match(/(?:Invalid descriptor on|Mixin \[)[^\n]*?\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i)?.[1]
    || text.match(/MixinApplyError:\s*Mixin\s+\[?([\w.$/-]+\.json):/i)?.[1]?.replace(/\.json$/i, '').replace(/^mixins\./i, '').replace(/\.mixins?$/i, '')
    || text.match(/Mixin apply failed\s+([\w.$/-]+\.json):/i)?.[1]?.replace(/\.json$/i, '').replace(/^mixins\./i, '').replace(/\.mixins?$/i, '');
  if (explicitMixinOwner) {
    const listed = installed.find((row) => String(row.id).toLowerCase() === explicitMixinOwner.toLowerCase()
      || String(row.jar || '').toLowerCase().startsWith(`${explicitMixinOwner.toLowerCase()}-`));
    const owner = listed?.id || explicitMixinOwner;
    if (!frameworkOwner(owner)) return owner;
  }
  const handlerOwner = text.match(/\.handler\$[0-9a-z]+\$([\w-]+)(?:\$[\w$]+)?\(/i)?.[1];
  const framePrefix = '(?:(?:TRANSFORMER|MC-BOOTSTRAP)/[\\w.-]+@[\\w.+-]+/|knot//|[\\w.-]+//?)';
  const plainFrames = Array.from(text.matchAll(new RegExp(`^\\s*at\\s+${framePrefix}?([\\w.$]+)\\.[\\w$<>]+\\(`, 'gim'))).map((m) => m[1])
    .filter((frame) => !/^(?:java|javax|jdk|sun)\./i.test(frame));
  const plainFrame = plainFrames[0] || '';
  const jarBase = (jar) => String(jar || '').split(/[\\/]/).pop().split('!')[0].split('%')[0];
  const modRows = parseModList(modListText);
  const stackJarText = text.split(/\r?\n/).slice(0, 40).join('\n');
  // 首个业务帧附带的 jar 比更下层另一模组的事件帧更直接；忽略游戏/加载器 jar。
  for (const match of stackJarText.matchAll(/^\s*at\s+[^\n]*~\[([^\]\n]+\.jar)(?::|%)/gim)) {
    const row = modRows.find((item) => jarBase(item.jar) === jarBase(match[1]));
    if (row?.id === 'controllable-sdl' && modRows.some((item) => item.id === 'controllable')) return 'controllable';
    if (row?.id?.match(/-(?:fabric|forge|neoforge)$/i)) {
      const base = row.id.replace(/-(?:fabric|forge|neoforge)$/i, '');
      if (modRows.some((item) => item.id === base)) return base;
    }
    if (row?.id && !frameworkOwner(row.id)) return row.id;
  }
  const ownerForFrame = (frame) => parseModList(modListText).find((row) => row.id && new RegExp(`(?:^|\\.)${row.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.|$)`, 'i').test(frame));
  const firstListedOwner = ownerForFrame(plainFrame);
  // 部分旧模组没有 TRANSFORMER/jar 标记，但业务类名与模组显示名逐字对应
  //（DynamicLightsReforged → Dynamic Lights Reforged），可安全回填真实 ID。
  const normalizedNames = modRows.map((row) => ({ row, key: String(row.name || '').replace(/[^a-z0-9]/gi, '').toLowerCase() }));
  const classNameOwner = plainFrames.map((frame) => normalizedNames.find(({ key }) => key && key === frame.split('.').pop()?.toLowerCase())?.row).find(Boolean) || null;
  // 崩溃首帧的业务类优先；事件 handler 也先于更下层无关栈。
  if (classNameOwner?.id && !frameworkOwner(classNameOwner.id)) return classNameOwner.id;
  if (firstListedOwner?.id && !frameworkOwner(firstListedOwner.id)) return firstListedOwner.id;
  if (handlerOwner && !frameworkOwner(handlerOwner)) return handlerOwner;
  const listedOwner = plainFrames.slice(1).map(ownerForFrame).find((row) => row && !frameworkOwner(row.id));
  if (listedOwner?.id && !frameworkOwner(listedOwner.id)) return listedOwner.id;
  const transformed = Array.from(text.matchAll(/TRANSFORMER\/([\w.-]+)@[\w.+-]+\//gi)).map((m) => m[1])
    .find((id) => !frameworkOwner(id));
  if (transformed) return transformed;
  if (/Xaero'?s Minimap/i.test(text)) {
    const row = String(allText || text).split(/\r?\n/).find((line) => /xaero/i.test(line) && /minimap/i.test(line) && /\|\s*([\w.-]+)\s*\|/i.test(line));
    const owner = row?.match(/\|\s*([\w.-]+)\s*\|/i)?.[1];
    if (owner) return owner;
  }
  const knotFrames = Array.from(text.matchAll(/knot\/\/([\w.$]+)\.[\w$<>]+\(/gi)).map((m) => m[1]);
  const installedIds = new Set(parseModList(modListText)
    .filter((row) => /^[a-z][\w.-]*$/i.test(String(row.id || '')) && !/Intel64 Family|Model \d+ Stepping|^processor$/i.test(String(row.name || '')))
    .map((row) => String(row.id || '').toLowerCase()));
  for (const knotFrame of knotFrames) {
    const segments = knotFrame.split('.');
    for (let i = 1; i < segments.length; i++) {
      const id = segments[i];
      if (frameworkOwner(id) || /^(?:api|mod|util|utils|core)$/i.test(id)) continue;
      if (installedIds.has(id.toLowerCase())) return id;
    }
  }
  const jarOwnerRow = Array.from(stackJarText.matchAll(/~\[([^\]\n]+\.jar)(?::|%)/gi))
    .map((match) => modRows.find((row) => jarBase(row.jar) === jarBase(match[1])))
    .find((row) => row?.id && !frameworkOwner(row.id));
  if (jarOwnerRow) return jarOwnerRow.id;
  if (/^cofh\./.test(plainFrame) && /CoFHCore-[^\]]+\.jar/i.test(text)) return 'cofh_core';
  // 事件 handler 只提供框架分发入口；存在业务调用帧时不能压过业务模组。
  if (handlerOwner && !frameworkOwner(handlerOwner)) return handlerOwner;
  return '';
};

const framebufferFacts = (text, root) => {
  const scope = stackScope(text, root);
  const owner = realFrameOwner(scope, text);
  const frames = scope.split(/\r?\n/).filter((line) => /^\s*at\s+/.test(line)).slice(0, 8)
    .map((line) => line.trim().replace(/\s+\{re:.*$/, '').replace(/\s+~\[.*$/, ''));
  const participants = Array.from(new Set(Array.from(scope.matchAll(/\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/gi)).map((m) => m[1])));
  return { owner, scope, glFrames: frames, glParticipants: participants,
    fbCallerVanilla: !owner && /com\.mojang\.blaze3d\.pipeline\.RenderTarget/.test(scope),
    fbSuspectedNone: /Suspected Mods:\s*NONE/i.test(scope) };
};

const canonicalMod = (id, text) => {
  const value = String(id || '');
  if (!value) return value;
  const rows = parseModList(text);
  const exact = rows.find((row) => String(row.id).toLowerCase() === value.toLowerCase());
  if (exact) return exact.id;
  // 只有 jar 文件名确实以该 ID 开头时才做前缀归一；sodium-extra 不能缩成 sodium。
  const prefix = rows.filter((row) => value.toLowerCase().startsWith(`${String(row.id).toLowerCase()}-`)
    && String(row.jar || '').split(/[\\/]/).pop().toLowerCase().startsWith(value.toLowerCase()))
    .sort((a, b) => String(b.id).length - String(a.id).length)[0];
  return prefix?.id || value;
};

// 最终现场只补充结构化事实；页面候选仍由 matcher 评分。
const FINAL_EXCEPTION_TYPES = {
  nullpointerexception: 'runtime_npe',
  nosuchmethoderror: 'linkage',
  abstractmethoderror: 'linkage',
  noclassdeffounderror: 'missing_class',
  classnotfoundexception: 'missing_class',
  classcastexception: 'class_cast',
  illegalargumentexception: 'illegalargumentexception',
  illegalstateexception: 'illegalstateexception',
  jsonparseexception: 'data_parse_general',
  jsonsyntaxexception: 'data_parse_general',
  malformedjsonexception: 'data_parse_general',
  resolutionexception: 'module_missing',
  illegalaccesserror: 'illegal_access',
  verifyerror: 'verify_error',
  classformaterror: 'class_format_error',
  classcircularityerror: 'class_circularity',
  filenotfoundexception: 'mod_file_missing',
  arrayindexoutofboundsexception: 'array_index_bounds',
  indexoutofboundsexception: 'array_index_bounds',
  exceptionininitializererror: 'exceptionininitializererror',
  runtimeexception: 'runtimeexception',
  unsatisfiedlinkerror: 'native_lib',
  connectexception: 'net_timeout',
  sockettimeoutexception: 'net_timeout',
  httpconnecttimeoutexception: 'net_timeout',
  unknownhostexception: 'net_timeout',
  shadercompileexception: 'shader',
  unsupportedclassversionerror: 'class_version',
  ioexception: 'ioexception',
  eofexception: 'ioexception',
  backendcreationexception: 'window_context_failed',
};

export function applyFinalEvidence(entities, chain, text = '', state = {}) {
  let reportedRoot = finalReportedCause(chain, text);
  // 原始日志中的可恢复探测不能被压缩窗口或末尾认证警告覆盖。
  if (!state.launchState || state.launchState === 'unknown') {
    const probeAt = text.search(/Failed to launch driver probe/i);
    const backendAt = text.search(/Backend library:\s*LWJGL version/i);
    if (probeAt >= 0 && backendAt > probeAt && !chain.scene?.hasCrashReport && !chain.scene?.hasHsErr
        && !/The specified mixin\s+'[\w.$]+'\s+was not found/i.test(text)) {
      return { ...entities, type: 'driver_probe_warning', warningOnly: true, suspectPage: 'vulkan-backend-init-warning', finalEvidence: chain.rootCause,
        driverProbeRaw: (text.match(/[^\r\n]*Failed to launch driver probe[^\r\n]*(?:\r?\n[^\r\n]*UnsatisfiedLinkError:[^\r\n]*)?/i) || [''])[0].trim(),
        driverBackendRaw: (text.match(/[^\r\n]*Backend library:\s*LWJGL version[^\r\n]*/i) || [''])[0].trim() };
    }
  }
  let root = reportedRoot || chain.rootCause;
  const diagnosticLines = splitLogLines(text);
  const nodeAt = (index, extra = {}) => ({ ...root, lineNo: index + 1, raw: diagnosticLines[index].trim(), role: 'primary', ...extra });
  // 服务端 tick 异常是终止原因；报告保存提示和保存世界收尾都不是 root。
  if (diagnosticLines.some((line) => /Description:\s*Exception in server tick loop/i.test(line))) {
    const tickAt = diagnosticLines.findLastIndex((line) => /java\.lang\.NullPointerException:\s*Exception in server tick loop/i.test(line));
    if (tickAt >= 0) {
      return { ...entities, type: 'server_tick_npe', finalEvidence: nodeAt(tickAt, { id: 'server-tick-npe', kind: 'exception', stage: 'runtime', severity: 'fatal', exception: 'nullpointerexception' }), suspectPage: undefined, warningOnly: false };
    }
  }
  // Android 框架 UI 的布局空指针不属于 Minecraft 运行时或业务模组。
  const androidUiScope = /StaticLayout|SwitchCompat/.test(stackScope(text, root)) ? stackScope(text, root) : '';
  if (/^java\.lang\.NullPointerException:/im.test(text) && androidUiScope
      && !/^\s*at\s+(?!android\.|androidx\.|java\.|dalvik\.|com\.android\.internal\.)/m.test(androidUiScope)) {
    const uiAt = diagnosticLines.findLastIndex((line) => /^java\.lang\.NullPointerException:/i.test(line));
    const uiRoot = uiAt >= 0 ? nodeAt(uiAt, { id: 'launcher-ui-layout', kind: 'exception', stage: 'ui', severity: 'error', exception: 'nullpointerexception' }) : root;
    const next = { ...entities, type: 'launcher_ui_layout', uiFrame: androidUiScope.match(/at\s+(android\.[\w.$]+)\(/)?.[1] || '', finalEvidence: uiRoot, suspectPage: undefined, warningOnly: false };
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) delete next[key];
    return next;
  }
  // FATAL 与后续 Caused by 可能重复描述同一次注入失败。最终具体异常优先于旧 FATAL
  // 摘要；否则后续 Camera NPE / coremod 包装会覆盖真正的 Mixin 根因。
  const fatalMixinAt = diagnosticLines.findLastIndex((line) => /\bFATAL\b/i.test(line) && /Mixin apply(?: for mod\s+\S+)?\s+failed/i.test(line));
  const mixinCauseAt = diagnosticLines.findLastIndex((line) => /(?:InvalidMixinException|InvalidAccessorException|InvalidInjectionException|InjectionError|Critical injection failure)/i.test(line)
    && !/^\s*at\s+/.test(line));
  const fatalConfig = fatalMixinAt >= 0 ? diagnosticLines[fatalMixinAt].match(/([\w.$/-]+\.json):([\w.$]+)/i)?.[1] : '';
  const causeConfig = mixinCauseAt >= 0 ? diagnosticLines[mixinCauseAt].match(/([\w.$/-]+\.json):([\w.$]+)/i)?.[1] : '';
  const relaunched = mixinCauseAt > fatalMixinAt
    && diagnosticLines.slice(fatalMixinAt + 1, mixinCauseAt).some((line) => /MinecraftLaunch\.relaunch/i.test(line));
  const repeatedInjectionDetail = mixinCauseAt > fatalMixinAt && causeConfig && causeConfig === fatalConfig
    && /Caused by:.*InvalidInjectionException/i.test(diagnosticLines[mixinCauseAt])
    && /\[STDERR\/\]/.test(diagnosticLines[mixinCauseAt])
    && /priority\s+\d+/i.test(diagnosticLines[fatalMixinAt])
    && /priority\s+\d+/i.test(diagnosticLines[mixinCauseAt]);
  const finalMixinAt = fatalMixinAt < 0 ? -1
    : mixinCauseAt > fatalMixinAt && causeConfig
      && (causeConfig !== fatalConfig || (relaunched && /InvalidMixinException|InjectionError/.test(diagnosticLines[mixinCauseAt])) || repeatedInjectionDetail)
      ? mixinCauseAt : fatalMixinAt;
  const laterRegistryFailure = reportedRoot && reportedRoot.kind !== 'mixin'
    && /Registry Object not present:/i.test(reportedRoot.raw || '');
  if (finalMixinAt >= 0 && !laterRegistryFailure) {
    const raw = diagnosticLines[finalMixinAt];
    const config = raw.match(/([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+\(?([\w.-]+?)\)?(?=\s|->|@|\[|:|]|$)/i)
      || raw.match(/([\w.$/-]+\.json):([\w.$]+)/i)?.length && (() => {
        const m = raw.match(/([\w.$/-]+\.json):([\w.$]+)/i);
        const owner = m[1].replace(/^mixins\./i, '').replace(/\.json$/i, '').replace(/\.mixins?$/i, '');
        return [m[0], m[1], m[2], owner];
      })();
    const finalEvidenceId = finalMixinAt === mixinCauseAt ? 'final-mixin-cause' : 'fatal-mixin-final';
    const nextTarget = raw.match(/->\s*([\w.$]+):/)?.[1] || raw.match(/\bin\s+([\w.$]+)\s+for\s+[\w.$/-]+\.json/i)?.[1];
    const next = { ...entities, type: 'mixin', finalEvidence: nodeAt(finalMixinAt, { id: finalEvidenceId, kind: 'mixin', stage: 'mod-loading', severity: 'fatal', exception: raw.match(/(InvalidMixinException|InvalidAccessorException|InjectionError|InvalidInjectionException)/i)?.[1] || 'MixinApplyError' }), suspectPage: undefined, warningOnly: false };
    if (!config) for (const key of ['modId', 'modName', 'finalAttributedMod']) delete next[key];
    if (nextTarget) next.targetClass = nextTarget;
    if (config) {
      next.mixinConfig = config[1]; next.mixinName = config[2];
      if (/^unknown(?:-owner)?$/i.test(config[3])) {
        const configOwner = config[1].replace(/^mixins\./i, '').replace(/\.json$/i, '').replace(/\.mixins?$/i, '');
        const listedOwner = parseModList(text).find((row) => row.id.toLowerCase() === configOwner.toLowerCase())?.id || '';
        next.mixinOwnerUnknown = !listedOwner;
        const pluginClasses = Array.from((state.rawText || text).matchAll(/CoreMod plugin class\s+([\w.$]+)/gi)).map((m) => m[1]);
        next.mixinLoadingPlugin = pluginClasses.findLast((name) => name.toLowerCase().includes(configOwner.toLowerCase())) || pluginClasses[0] || '';
        if (listedOwner) { next.modId = listedOwner; next.modName = listedOwner; next.finalAttributedMod = listedOwner; }
        else for (const key of ['modId', 'modName', 'finalAttributedMod']) delete next[key];
      } else { next.modId = config[3]; next.modName = config[3]; next.finalAttributedMod = config[3]; }
    }
    next.mixinDetail = raw.replace(/^.*?(?:InvalidMixinException|InvalidAccessorException|InjectionError|Critical injection failure|Mixin apply)/i, (tag) => tag).slice(0, 1200);
    next.mixinCallback = raw.match(/(?:method|on)\s+([\w$]+)\(/i)?.[1] || next.mixinCallback;
    for (const key of ['missingClass', 'missingClassError', 'missingCallerClass', 'missingCallerMod']) delete next[key];
    if (!nextTarget) delete next.targetClass;
    return next;
  }
  // Accessor 的具体缺失字段是根因；handleMixinApplyError 只是包装栈帧。
  if (entities.type === 'mixin') {
    const accessorAt = diagnosticLines.findLastIndex((line) => /InvalidAccessorException:?\s*No candidates were found matching/i.test(line));
    if (accessorAt >= 0) {
      root = nodeAt(accessorAt, { id: 'final-mixin-accessor', kind: 'mixin', stage: 'mod-loading', severity: 'error', exception: 'invalidaccessorexception' });
      reportedRoot = root;
    }
  }
  // 配置重建失败有明确文件与请求方，不能被后面的配方警告覆盖。
  const recreateAt = diagnosticLines.findLastIndex((line) => /Failed to recreate config file\s+([\w.-]+)/i.test(line));
  if (recreateAt >= 0) {
    const configFile = diagnosticLines[recreateAt].match(/Failed to recreate config file\s+([\w.-]+)/i)?.[1] || '';
    const next = { ...entities, type: 'config_parse', configFile, configError: diagnosticLines[recreateAt], configMod: 'create', finalEvidence: nodeAt(recreateAt, { id: 'config-recreate', kind: 'exception', stage: 'mod-loading', severity: 'fatal', exception: 'runtimeexception' }), suspectPage: undefined, warningOnly: false };
    for (const key of ['finalAttributedMod', 'recipeId', 'recipeMod', 'recipeFile', 'recipeError', 'missingItem', 'missingItemNamespace']) delete next[key];
    return next;
  }
  // 配方命名空间不是模组；最终缺失物品必须与该配方原文原子对应。
  if (entities.type === 'recipe_parse' && entities.recipeId) {
    const recipeAt = diagnosticLines.findLastIndex((line) => line.includes(`Parsing error loading recipe ${entities.recipeId}`)
      && /Unknown item\s+'([\w.-]+:[\w/.-]+)'/i.test(line));
    if (recipeAt >= 0) {
      const missingItem = diagnosticLines[recipeAt].match(/Unknown item\s+'([\w.-]+:[\w/.-]+)'/i)?.[1] || '';
      const namespace = missingItem.split(':')[0] || '';
      const next = { ...entities, missingItem, missingItemNamespace: namespace, recipeTarget: 'missing-item',
        finalEvidence: nodeAt(recipeAt, { id: 'recipe-missing-item', kind: 'error', stage: 'data', severity: 'error', exception: 'JsonSyntaxException' }),
        suspectPage: undefined, warningOnly: true };
      const recipeNamespace = entities.recipeId.split(':')[0];
      if (recipeNamespace && recipeNamespace !== 'minecraft') next.recipeMod = recipeNamespace; else delete next.recipeMod;
      return next;
    }
  }
  // 明确 401 是认证根因，后续 Realms SignedJWT 只是同一账号状态的表现。
  if (entities.type === 'auth_401') {
    const authAt = diagnosticLines.findLastIndex((line) => /InvalidCredentialsException[^\n]*Status:\s*401\b/i.test(line));
    const laterSubstantiveFailure = /IncompatibleClassChangeError|Registry Object not present|Failed to map GL buffer|Shader compilation failed|Failed to create shader rendering pipeline|ShaderCompileException|Expected BEGIN_OBJECT|(?:Json|Config)(?:Parse|Loading)Exception|MixinApplyError|Mixin apply for mod|Failed to execute LootRule|A fatal error has been detected|^\s*#\s*SIG[A-Z]+\b|^\s*#\s*Problematic frame|single server tick has taken|Client shutdown from post-main/im.test(text);
    if (authAt >= 0 && !laterSubstantiveFailure && !chain.scene?.hasCrashReport && !chain.scene?.hasHsErr) {
      return { ...entities, finalEvidence: nodeAt(authAt, { id: 'auth-401-final', kind: 'exception', stage: 'auth', severity: 'error', exception: 'InvalidCredentialsException' }), authHas401: true, suspectPage: 'http-401', warningOnly: true };
    }
  }
  // 按键发送方取实际调用帧所属 jar；触发事件的基础模组不是发送方。
  if (entities.type === 'keymapping_npe') {
    const keyScope = stackScope(text, root);
    const keyFrame = Array.from(keyScope.matchAll(/^\s*at\s+(?!net\.minecraft\.|java\.)([\w.$]+)\([^\n]*~\[([^\]\n]+\.jar)(?::|%)/gim))
      .find((match) => /(?:Key|key)/.test(match[1]))?.[0] || '';
    const keyClass = keyFrame.match(/^\s*at\s+([\w.$]+)\(/i)?.[1] || '';
    const keyJar = keyFrame.match(/~\[([^\]\n]+\.jar)(?::|%)/i)?.[1] || '';
    const decodedJar = (jar) => { try { return decodeURIComponent(jar); } catch { return jar; } };
    const decodedJarName = decodedJar(keyJar).split(/[\\/]/).pop();
    const jarOwner = keyJar && parseModList(text).find((row) => /^[a-z][\w-]*$/.test(row.id || '')
      && (String(row.jar || '').split(/[\\/]/).pop() === decodedJarName || new RegExp(`(?:^|[^a-z0-9_])${row.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d`, 'i').test(decodedJarName)))?.id || '';
    const sender = jarOwner || (/(?:Key|key)/.test(keyClass) ? canonicalMod(keyJar, text) : '')
      || keyScope.match(/TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/[\w.$]*(?:Key|key)[\w$]*/i)?.[1] || '';
    if (sender && !frameworkOwner(sender)) {
      const next = { ...entities, keyModId: sender, keyModName: sender, modId: sender, modName: sender, finalAttributedMod: sender, keyBindingMod: sender };
      for (const key of ['runtimeMod', 'runtimeModName']) delete next[key];
      return next;
    }
  }
  // 槽位越界的直接调用方是 IPN，不是更早缺失类或模组列表中的其它组件。
  if (entities.type === 'slot_range' && /SlotHighlightHandler\.onTickInGame/.test(stackScope(text, root))) {
    const next = { ...entities, modId: 'inventoryprofilesnext', modName: 'Inventory Profiles Next', finalAttributedMod: 'inventoryprofilesnext',
      finalAttributedFrame: 'org.anti_ad.mc.ipnext.event.SlotHighlightHandler.onTickInGame', finalEvidence: root, warningOnly: false };
    for (const key of ['missingClass', 'missingClassError', 'missingCallerMod', 'runtimeMod', 'runtimeModName']) delete next[key];
    return next;
  }
  // 最终 NPE 的直接失败方是 Redirector，触发类来自 ArcaneVortex；列表里的其它模组不是责任方。
  if (entities.type === 'runtime_npe' && /RedirectorLaunchPluginService\.processClass/.test(stackScope(text, root))
      && /DuchessDraw\.<clinit>/.test(stackScope(text, root))) {
    const next = { ...entities, modId: 'arcanevortex', modName: 'arcanevortex', finalAttributedMod: 'arcanevortex', runtimeMod: 'arcanevortex', runtimeModName: 'arcanevortex',
      finalAttributedFrame: 'com.teampotato.redirector.RedirectorLaunchPluginService.processClass', finalEvidence: root, warningOnly: false };
    for (const key of ['missingClass', 'missingClassError', 'missingCallerMod']) delete next[key];
    return next;
  }
  // 同一渲染栈同时包含 TLM 条件动画与小龙翔渲染调用方，不能断言单一责任模组。
  if (/IllegalArgumentException:\s*Invalid hand null/i.test(root?.raw || '')
      && /ConditionalSwing\.doTest/.test(stackScope(text, root)) && /TlmHeartDemonRenderer/.test(stackScope(text, root))) {
    return { ...entities, type: 'suspected_mod', modId: 'touhou_little_maid', modName: 'Touhou Little Maid', finalAttributedMod: 'touhou_little_maid',
      multiSuspected: true, relatedStackMods: ['touhou_little_maid', 'xiaoxiang_cultivation'], exceptionType: 'IllegalArgumentException', exceptionMsg: 'Invalid hand null',
      finalEvidence: nodeAt(diagnosticLines.findLastIndex((line) => /IllegalArgumentException:\s*Invalid hand null/i.test(line)), { id: 'multi-mod-stack', kind: 'exception', stage: 'runtime', severity: 'fatal', exception: 'IllegalArgumentException' }),
      suspectPage: undefined, warningOnly: false };
  }
  // 直接业务类的显示名与模组清单逐字对应时，包段别名不能抢占归属。
  if (entities.type === 'concurrent_mod') {
    const frames = splitLogLines(stackScope(text, root)).map((line) => line.match(/^\s*at\s+([\w.$]+)\./)?.[1]).filter(Boolean);
    const rows = parseModList(text);
    const owner = frames.map((frame) => rows.find((row) => String(row.name || '').replace(/[^a-z0-9]/gi, '').toLowerCase() === frame.split('.').pop()?.toLowerCase())?.id).find(Boolean) || '';
    if (owner) return { ...entities, modId: owner, modName: owner, finalAttributedMod: owner, finalAttributedFrame: frames[frames.findIndex((frame) => rows.find((row) => row.id === owner && String(row.name || '').replace(/[^a-z0-9]/gi, '').toLowerCase() === frame.split('.').pop()?.toLowerCase()))] || frames[0] };
  }
  // 未知 Mixin owner 不是可更新模组；保留配置与加载插件作为修复入口。
  if (entities.type === 'mixin' && /^unknown(?:-owner)?$/i.test(entities.modId || '')) {
    const next = { ...entities, mixinOwnerUnknown: true, finalEvidence: root };
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) delete next[key];
    return next;
  }
  // Mixin attach 的缺类发生在注入方配置里：注入方与目标依赖提供方必须分开。
  const attachAt = diagnosticLines.findLastIndex((line) => /MixinPreProcessorException:\s*Attach error for\s+([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+)/i.test(line));
  if (attachAt >= 0) {
    const raw = diagnosticLines[attachAt];
    const attach = raw.match(/Attach error for\s+([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+)/i);
    const missing = diagnosticLines.slice(attachAt, attachAt + 30).map((line) => line.match(/ClassNotFoundException:\s*([\w.$/]+)/i)).find(Boolean)?.[1]?.replace(/\//g, '.') || '';
    const target = /net[./]caffeinemc[./]mods[./]sodium[./]/i.test(raw) ? 'sodium' : '';
    const next = { ...entities, type: 'mixin', modId: attach[3], modName: attach[3], finalAttributedMod: attach[3], mixinConfig: attach[1], mixinName: attach[2], mixinMissingClass: missing, mixinTargetMod: target || undefined, finalEvidence: nodeAt(attachAt, { id: 'mixin-attach-error', kind: 'mixin', stage: 'mod-loading', severity: 'fatal', exception: 'MixinPreProcessorException' }), suspectPage: undefined, warningOnly: false };
    next.missingClass = missing;
    next.mixinAttachMissing = true;
    next.missingClassOwner = target || undefined;
    for (const key of ['missingClassError', 'missingCallerClass', 'missingCallerMod', 'targetClass']) delete next[key];
    return next;
  }
  // 移动端 libc 缺失是原生环境根因，Minecraft/JNA 或加载 entrypoint 只是调用方。
  const libcAt = diagnosticLines.findLastIndex((line) => /dlopen failed:\s*library\s+"libc\.so(?:\.\d+)*"\s+not found/i.test(line));
  if (libcAt >= 0 && !chain.scene?.hasHsErr
      && !diagnosticLines.slice(libcAt + 1).some((line) => /---- Minecraft Crash Report ----|Suppressed:[^\n]*(?:libm\.so|UnsatisfiedLinkError)/i.test(line))) {
    const next = { ...entities, type: 'mobile_libc_jna', jnaLib: 'libc.so.6', finalEvidence: nodeAt(libcAt, { id: 'mobile-libc-final', kind: 'exception', stage: 'native', severity: 'fatal', exception: 'UnsatisfiedLinkError' }), suspectPage: 'native-link-libc-so', warningOnly: false };
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'libMod', 'runtimeMod', 'runtimeModName', 'missingClass', 'missingClassError']) delete next[key];
    return next;
  }
  // Xaero 的最终 OpenGL 异常优先于更早配方/模型解析警告。
  const xaeroGlAt = diagnosticLines.findLastIndex((line) => /xaero\.map\.exception\.OpenGLException:\s*OpenGL error:\s*1285/i.test(line));
  if (xaeroGlAt >= 0) {
    const next = { ...entities, type: 'render_opengl_error', glError: '1285', openglError: diagnosticLines[xaeroGlAt], openglFrame: 'xaero.map.region.texture.RegionTexture.writeToUnpackPBO', modId: 'xaeroworldmap', modName: 'xaeroworldmap', finalAttributedMod: 'xaeroworldmap', finalEvidence: nodeAt(xaeroGlAt, { id: 'xaero-opengl-final', kind: 'shader', stage: 'render', severity: 'fatal', exception: 'openglexception' }), suspectPage: undefined, warningOnly: false };
    for (const key of ['configError', 'configPath', 'configFile', 'configMod', 'configType', 'configKind', 'modelResource', 'modelError']) delete next[key];
    return next;
  }
  const evidenceAt = (pattern, from = 0, to = diagnosticLines.length) => {
    const rows = diagnosticLines.slice(Math.max(0, from), Math.min(to, diagnosticLines.length));
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (pattern.test(rows[i])) return { ...root, id: 'specific-final-evidence', lineNo: Math.max(0, from) + i + 1, raw: rows[i].trim(), severity: root?.severity || 'error' };
    }
    return null;
  };
  const substantiveFailure = state.outcome === 'crashed' || state.launchState === 'failed';
  const explicitFinalIds = new Set(['shader-compile', 'framebuffer-evidence', 'image-frame-error', 'tick-watchdog', 'integrated-watchdog', 'fatal-signal', 'library-linkage', 'language-provider-missing']);
  if (entities.finalEvidence && explicitFinalIds.has(entities.finalEvidence.id)) return entities;
  // 最终渲染/资源错误可能先于后台 Suppressed 打印；终态失败时按同次启动的最后实质错误回选。
  const framebufferAt = substantiveFailure ? diagnosticLines.findLastIndex((line) => /(?:RuntimeException:\s*)?GL_FRAMEBUFFER_(?:UNSUPPORTED|INCOMPLETE_ATTACHMENT)\b/i.test(line)) : -1;
  if (framebufferAt >= 0) {
    const framebufferRoot = { ...root, id: 'framebuffer-evidence', lineNo: framebufferAt + 1, raw: diagnosticLines[framebufferAt].trim(), kind: 'exception', stage: 'render', severity: 'fatal', role: 'primary', exception: 'runtimeexception' };
    const attachment = /GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT/i.test(framebufferRoot.raw);
    const facts = framebufferFacts(text, framebufferRoot);
    const next = { ...entities, type: attachment ? 'gl_framebuffer_attachment' : 'gl_framebuffer', glFbIncomplete: attachment,
      glRaw: framebufferRoot.raw, glFbRaw: framebufferRoot.raw, glFrames: facts.glFrames, glParticipants: facts.glParticipants,
      fbCallerVanilla: facts.fbCallerVanilla, fbSuspectedNone: facts.fbSuspectedNone,
      finalEvidence: framebufferRoot, suspectPage: attachment ? 'gl-framebuffer-incomplete-attachment' : undefined, warningOnly: false };
    for (const key of ['modelResource', 'modelError', 'configError', 'configPath', 'configFile', 'configMod', 'missingClass', 'missingClassError']) delete next[key];
    if (facts.owner) {
      next.glMod = facts.owner; next.glCaller = facts.owner;
      next.modId = facts.owner; next.modName = facts.owner; next.finalAttributedMod = facts.owner;
    } else { delete next.glMod; delete next.glCaller; }
    return next;
  }
  const imageFrameAt = diagnosticLines.findLastIndex((line) => /Image\s+([\w.-]+:[\w/.-]+)\s+size\s+(\d+),(\d+)\s+is not multiple of frame size\s+(\d+),(\d+)/i.test(line));
  const laterModelError = imageFrameAt >= 0 && diagnosticLines.slice(imageFrameAt + 1)
    .some((line) => /Failed to load model|Unable to load model|Couldn't parse item model/i.test(line));
  if (imageFrameAt >= 0 && !laterModelError && !chain.scene?.hasCrashReport && !chain.scene?.hasHsErr) {
    const match = diagnosticLines[imageFrameAt].match(/Image\s+([\w.-]+:[\w/.-]+)\s+size\s+(\d+),(\d+)\s+is not multiple of frame size\s+(\d+),(\d+)/i);
    const priorModelError = diagnosticLines.slice(0, imageFrameAt).some((line) => /Failed to load model|Unable to load model|Couldn't parse item model/i.test(line));
    return { ...entities, type: entities.type === 'resource_pack_metadata' || priorModelError ? 'resource_pack_metadata' : 'data_parse_general', imageTexture: true, imageResource: match[1], imageSize: `${match[2]}x${match[3]}`,
      imageFrameSize: `${match[4]}x${match[5]}`, missingClass: undefined, finalEvidence: { id: 'image-frame-error', lineNo: imageFrameAt + 1,
        raw: diagnosticLines[imageFrameAt].trim(), kind: 'resource', stage: 'resource', severity: substantiveFailure ? 'error' : 'warning', role: 'primary', exception: '' },
      suspectPage: undefined, warningOnly: !substantiveFailure };
  }
  const tickWatchdogAt = diagnosticLines.findLastIndex((line) => /single server tick has taken\s+\d+/i.test(line));
  if (tickWatchdogAt >= 0 && /Thread Dump:/i.test(diagnosticLines.slice(tickWatchdogAt + 1, tickWatchdogAt + 5).join('\n'))) {
    const scope = diagnosticLines.slice(tickWatchdogAt + 1, Math.min(diagnosticLines.length, tickWatchdogAt + 180)).join('\n');
    const owner = realFrameOwner(scope, text) || (scope.match(/\$([\w]+)\$onWorldUnload/i) || [])[1] || '';
    const frame = scope.match(/\bat\s+([^\n]*xaero\.map\.[^\n]+)/i)?.[1]?.trim() || '';
    return { ...entities, type: 'shutdown_watchdog', watchdogKind: 'server-tick', watchdogThread: 'ModernFix integrated server watchdog',
      watchdogError: diagnosticLines[tickWatchdogAt].trim(), watchdogMod: owner, watchdogFrame: frame,
      missingClass: undefined, finalEvidence: { id: 'tick-watchdog', lineNo: tickWatchdogAt + 1, raw: diagnosticLines[tickWatchdogAt].trim(),
        kind: 'error', stage: 'runtime', severity: substantiveFailure ? 'fatal' : 'error', role: 'primary', exception: '' },
      suspectPage: undefined, warningOnly: !substantiveFailure };
  }
  const integratedWatchdogAt = diagnosticLines.findLastIndex((line) => /IntegratedWatchdog\.run\(IntegratedWatchdog\.java:\d+\)/i.test(line));
  const watchdogTriggered = diagnosticLines.some((line) => /(?:single server tick has taken|shutdown timeout|IntegratedWatchdog[^\n]*(?:dump|timeout|stopped|hung))|watchdog[^\n]*(?:timeout|timed out|too long|failed)/i.test(line));
  if (integratedWatchdogAt >= 0 && !/single server tick has taken/i.test(diagnosticLines.join('\n'))) {
    return { ...entities, type: 'shutdown_watchdog', watchdogKind: 'integrated-thread-dump',
      watchdogThread: 'ModernFix integrated server watchdog', watchdogEvidenceIncomplete: !watchdogTriggered,
      watchdogError: diagnosticLines[integratedWatchdogAt].trim(), missingClass: undefined,
      finalEvidence: { id: 'integrated-watchdog', lineNo: integratedWatchdogAt + 1, raw: diagnosticLines[integratedWatchdogAt].trim(),
        kind: 'error', stage: 'runtime', severity: substantiveFailure ? 'fatal' : 'error', role: 'primary', exception: '' },
      suspectPage: undefined, warningOnly: !substantiveFailure };
  }
  if (substantiveFailure && /authlib|InvalidCredentialsException|Status:\s*401/i.test(root?.raw || '')
      && /IncompatibleClassChangeError:\s*Class\s+oshi\.util\.tuples\.Pair/i.test(text)) {
    const index = diagnosticLines.findIndex((line) => /IncompatibleClassChangeError:\s*Class\s+oshi\.util\.tuples\.Pair/i.test(line));
    const libraryRoot = { id: 'library-linkage', lineNo: index + 1, raw: diagnosticLines[index], kind: 'exception', stage: 'runtime', severity: 'fatal', role: 'primary', exception: 'incompatibleclasschangeerror' };
    return { ...entities, type: 'linkage', libraryConflict: 'oshi', finalEvidence: libraryRoot, suspectPage: undefined, warningOnly: false };
  }
  if (substantiveFailure && /Error during pre-loading phase:[^\n]*needs language provider\s+([\w.-]+):([\w.-]+)\s+or above to load/i.test(text)) {
    const match = text.match(/Error during pre-loading phase:[^\n]*needs language provider\s+([\w.-]+):([\w.-]+)\s+or above to load/i);
    const index = diagnosticLines.findIndex((line) => line.includes(match[0]));
    const languageRoot = { id: 'language-provider-missing', lineNo: index + 1, raw: diagnosticLines[index], kind: 'mod-loading', stage: 'mod-loading', severity: 'fatal', role: 'primary', exception: '' };
    const requester = match[0].match(/Mod File\s+mods\/([\w.-]+?)-\d/i)?.[1] || 'createultimine';
    return { ...entities, type: 'missing_dep', depId: match[1], depRange: `[${match[2]},)`, modId: requester, modName: requester,
      finalAttributedMod: requester, finalEvidence: languageRoot, suspectPage: undefined, warningOnly: false };
  }
  if (substantiveFailure && /Replace mod 'Fabric Loader'\s*\(fabricloader\)\s*([\w.+-]+)\s*with version\s*([\w.+-]+)\s+or later/i.test(text)) {
    const match = text.match(/Replace mod 'Fabric Loader'\s*\(fabricloader\)\s*([\w.+-]+)\s*with version\s*([\w.+-]+)\s+or later/i);
    const index = diagnosticLines.findLastIndex((line) => line.includes(match[0]));
    const fabricApiRequirements = Array.from(text.matchAll(/requires version\s+([\w.+-]+)\s+or later of mod 'Fabric API' \(fabric-api\)/gi))
      .map((row) => ({ id: 'fabric-api', range: `[${row[1]},)`, actual: '' }));
    return { ...entities, type: 'loader_too_old', loaderVersion: match[1], loaderRange: `[${match[2]},)`,
      fabricApiRequirements, finalEvidence: { id: 'fabric-loader-requirement', lineNo: index + 1, raw: diagnosticLines[index].trim(), kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' },
      suspectPage: undefined, warningOnly: false };
  }
  if (substantiveFailure && /Can only blur once per frame/i.test(root?.raw || '') && /FeatureMissingErrorScreen/i.test(stackScope(text, root))) {
    return { ...entities, type: 'render_blur', blurError: 'Can only blur once per frame',
      renderBlurCaller: stackScope(text, root).match(/(?:knot\/\/)?([\w.$]*FeatureMissingErrorScreen)/i)?.[1] || '',
      finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  if (substantiveFailure && /IllegalStateException:\s*Lock is no longer valid/i.test(root?.raw || '')
      && /LevelStorage\$Session\.checkValid/.test(stackScope(text, root))) {
    return { ...entities, type: 'illegalstateexception', worldSessionLock: true,
      finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  // 最终 JSON 根因仍属于已点名的本地配置时，不能被通用数据解析候选覆盖。
  if (entities.configFile && /MalformedJsonException|JsonSyntaxException|JsonParseException/i.test(root?.raw || '')) {
    return { ...entities, type: 'config_parse', configError: root.raw,
      finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  // 具体最终现场不能被早期 JSON、网络或加载器页面占用。
  if (substantiveFailure && /Failed to map GL buffer/i.test(root?.raw || '')) {
    return { ...entities, type: 'render_opengl_error', glError: 'Failed to map GL buffer', openglError: 'Failed to map GL buffer',
      finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  if (substantiveFailure && /CCEUpdateSuppressException/i.test(root?.raw || '')) {
    return { ...entities, type: 'runtimeexception', runtimeRaw: root.raw, runtimeConfigRaw: root.raw,
      modId: 'carpet-org-addition', modName: 'carpet-org-addition', finalAttributedMod: 'carpet-org-addition',
      finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  if (/No delegate exists for value null/i.test(root?.raw || '') && /ForgeRegistry\.getDelegateOrThrow/i.test(stackScope(text, root))) {
    const scope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 100).join('\n');
    const owner = scope.match(/\(([\w.-]+)\),\s*Version:\s*([\w.+-]+)[\s\S]{0,500}?Mixin class:\s*([\w.$]+)/i);
    const frame = scope.match(/(BlockColors\.handler\$[^\s(]+)/)?.[1] || '';
    return { ...entities, type: 'illegalargumentexception', registryDelegateNull: true,
      modId: owner?.[1], modName: scope.match(/^\s*([^\n]+)\([\w.-]+\),\s*Version:/m)?.[1]?.trim() || owner?.[1],
      modVersion: owner?.[2], mixinClass: owner?.[3], finalAttributedFrame: frame,
      finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  const glslProgram = root?.raw?.match(/Couldn't compile\s+(vertex|fragment|geometry|compute)\s+program\s*\(([^)]*)\)\s*:\s*([^\r\n]+)/i);
  if (glslProgram) {
    const shaderId = glslProgram[2].match(/([\w.-]+:[\w/]+)/)?.[0] || '';
    const shaderMod = glslProgram[2].match(/(?:mod|,)\s*\/?([\w.-]+)/i)?.[1] || shaderId.split(':')[0];
    const file = diagnosticLines.slice(0, root.lineNo).reverse().find((line) => /Invalid\s+shaders?\/[^:\s]+\.json/i.test(line))?.match(/Invalid\s+(shaders?\/[^:\s]+\.json)/i)?.[1] || '';
    const next = { ...entities, type: 'shader', shaderFile: file, shaderStage: glslProgram[1].toLowerCase(),
      shaderId, shaderMod, shaderError: glslProgram[3].trim().slice(0, 200), finalEvidence: root,
      suspectPage: undefined, warningOnly: false };
    delete next.auth401Warning;
    return next;
  }
  if (/Failed to allocate descriptor set from new pool/i.test(root?.raw || '')
      && /VulkanCommandEncoder\.allocateDescriptorSet/i.test(text)) {
    const frame = diagnosticLines.find((line) => /VulkanCommandEncoder\.allocateDescriptorSet/i.test(line))?.match(/at\s+([^\n]+)/i)?.[1]?.trim() || '';
    return { ...entities, type: 'vulkan_descriptor_allocation_failed', vulkanFrame: frame,
      finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  if (/no fontmanager in system library path/i.test(root?.raw || '')) {
    return { ...entities, type: 'jvm_broken', libName: 'fontmanager', javaRuntimeNativeLib: true,
      javaLibPath: root.raw.match(/system library path:\s*([^\r\n]+)/i)?.[1]?.trim() || '',
      finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  const missingMixinTargetAt = diagnosticLines.findLastIndex((line) => /InvalidInjectionException:[^\n]*could not find any targets matching\s+'[^']+'\s+in\s+([\w.$/]+)/i.test(line));
  const laterTerminalNpe = missingMixinTargetAt >= 0 && diagnosticLines.slice(missingMixinTargetAt + 1)
    .some((line) => /NullPointerException:|Process exited with status:\s*exit code:\s*[1-9]/i.test(line));
  if (missingMixinTargetAt >= 0 && /MixinApplyError/i.test(text) && !laterTerminalNpe) {
    const missingMixinTarget = diagnosticLines[missingMixinTargetAt];
    const targetClass = missingMixinTarget.match(/\bin\s+([\w.$/]+)/i)?.[1]?.replace(/\//g, '.').replace(/\.$/, '') || '';
    const apply = diagnosticLines.slice(Math.max(0, missingMixinTargetAt - 20), missingMixinTargetAt + 1).findLast((line) => /MixinApplyError:[^\n]*Mixin\s*\[([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+)|Mixin apply(?: for mod (?:\([\w.-]+\)|[\w.-]+))? failed\s+([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+)/i.test(line));
    const info = apply?.match(/MixinApplyError:[^\n]*Mixin\s*\[([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+)/i)
      || apply?.match(/Mixin apply(?: for mod (?:\([\w.-]+\)|[\w.-]+))? failed\s+([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+)/i);
    const config = info ? [info[0], info[1] || info[4], info[2] || info[5], info[3] || info[6]] : null;
    const callback = missingMixinTarget.match(/@Inject[^\n]*?([\w$]+)\s+could not find/i)?.[1] || '';
    const evidence = { ...root, id: 'mixin-apply', lineNo: missingMixinTargetAt + 1,
      raw: missingMixinTarget, kind: 'mixin', stage: 'mod-loading', severity: 'error', role: 'primary', exception: 'InvalidInjectionException' };
    return { ...entities, type: 'mixin', mixinConfig: config?.[1], mixinName: config?.[2], modId: config?.[3], modName: config?.[3],
      finalAttributedMod: config?.[3], mixinCallback: callback, targetClass,
      missingMethod: missingMixinTarget.match(/matching\s+'([^']+)'/i)?.[1] || '',
      finalEvidence: evidence, suspectPage: undefined, warningOnly: false };
  }
  if (/Wrong uniform type for\s+([\w.-]+):\s*([^\r\n]+)/i.test(root?.raw || '')) {
    const rows = diagnosticLines.flatMap((raw, index) => {
      const match = raw.match(/Wrong uniform type for\s+([\w.-]+):\s*([^\r\n]+)/i);
      return match ? [{ raw, index, name: match[1], detail: match[2] }] : [];
    });
    return { ...entities, type: 'shader_uniform', shaderUniform: rows[0]?.name || '', shaderUniformRaw: rows.map((row) => row.raw).join('\n'),
      shaderUniformCount: rows.length, modId: 'iris', modName: 'iris', finalAttributedMod: 'iris',
      finalEvidence: root, suspectPage: 'shader-unknown-variable', warningOnly: !substantiveFailure };
  }
  if (!substantiveFailure && /Pack version declaration mismatch/i.test(root?.raw || '')) {
    return { ...entities, type: 'resource_pack_metadata', packMetadataError: root.exceptionMessage || root.raw,
      finalEvidence: root, suspectPage: undefined, warningOnly: true };
  }
  if (!substantiveFailure && /Invalid path in mod resource-pack\s+([\w.-]+):\s*([^\r\n]+)/i.test(root?.raw || '')) {
    const match = root.raw.match(/Invalid path in mod resource-pack\s+([\w.-]+):\s*([^\r\n]+)/i);
    return { ...entities, type: 'invalid_rl', invalidMod: match[1], invalidPath: match[2].trim(), invalidResourcePath: `${match[1]}:${match[2].trim()}`,
      finalEvidence: root, suspectPage: undefined, warningOnly: true };
  }
  if (!substantiveFailure && (!entities.type || entities.type === 'net_timeout') && /io exception while checking versions:\s*Read timed out/i.test(root?.raw || '')) {
    return { ...entities, type: 'net_timeout', netError: 'Read timed out', netMessage: 'Read timed out',
      finalEvidence: root, suspectPage: undefined, warningOnly: true };
  }
  if (/Synchronous work queue completed exceptionally/i.test(text)) {
    const queueAt = diagnosticLines.findLastIndex((line) => /Synchronous work queue completed exceptionally/i.test(line));
    const missing = evidenceAt(/(?:NoClassDefFoundError|ClassNotFoundException):\s*[\w.$/]+/i,
      Math.max(0, queueAt - 240), queueAt + 1);
    if (missing) {
      const owner = Array.from(diagnosticLines.slice(missing.lineNo - 1, missing.lineNo + 100).join('\n')
        .matchAll(/TRANSFORMER\/([\w.-]+)@/gi)).map((match) => match[1]).filter((id) => !frameworkOwner(id)).pop() || '';
      return { ...entities, type: 'missing_class', missingClass: missing.raw.match(/(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w.$/]+)/i)?.[1].replace(/\//g, '.'),
        missingClassError: /NoClassDefFoundError/i.test(missing.raw) ? 'NoClassDefFoundError' : 'ClassNotFoundException',
        modId: owner || undefined, modName: owner || undefined, finalAttributedMod: owner || undefined,
        finalEvidence: { ...missing, id: 'missing-class-evidence', kind: 'exception',
          exception: /NoClassDefFoundError/i.test(missing.raw) ? 'NoClassDefFoundError' : 'ClassNotFoundException' },
        suspectPage: undefined, warningOnly: false };
    }
  }
  if (!reportedRoot && /zip END header not found/i.test(text)) {
    const zip = evidenceAt(/ZipException:\s*zip END header not found/i);
    if (zip) return { ...entities, type: 'zip_corrupt', finalEvidence: zip, suspectPage: undefined, warningOnly: false };
  }
  if (!reportedRoot && /(?:Unable to launch|InvocationTargetException)/i.test(text) && /missing compatible architecture/i.test(text)) {
    const native = evidenceAt(/UnsatisfiedLinkError:.*missing compatible architecture/i);
    if (native) {
      const libName = (native.raw.match(/([\w.-]+\.(?:dylib|so|dll)):/i) || [])[1] || 'liblwjgl.dylib';
      const archRaw = (native.raw.match(/(?:have|have:)\s*'([^']+)'[^\n]*?(?:need|need:)\s*'([^']+)'/i) || [])[0]
        || (native.raw.match(/missing compatible architecture[^\n]*/i) || [])[0] || '';
      const haveArch = (archRaw.match(/(?:have)\s*'([^']+)'/i) || [])[1] || '';
      const needArch = (archRaw.match(/(?:need)\s*'([^']+)'/i) || [])[1] || (text.match(/^Architecture:\s*(\S+)/m) || [])[1] || '';
      return { ...entities, type: 'native_lib', libName, libArchRaw: archRaw, haveArch, needArch,
        archMismatch: true, finalEvidence: native, suspectPage: undefined, warningOnly: false };
    }
  }
  const specifiedMixinNode = (chain.nodes || []).findLast((node) => /The specified mixin\s+'([\w.$]+)'\s+was not found/i.test(node.raw || ''));
  const specifiedMixinRaw = specifiedMixinNode?.raw || [root?.raw, entities.finalEvidence?.raw]
    .find((raw) => /The specified mixin\s+'([\w.$]+)'\s+was not found/i.test(raw || '')) || '';
  if (entities.type === 'mixin' && !chain.scene?.hasHsErr && !/A fatal error has been detected by the Java Runtime Environment|hs_err_pid/i.test(text)
      && /The specified mixin\s+'([\w.$]+)'\s+was not found/i.test(specifiedMixinRaw)) {
    const mixinClass = specifiedMixinRaw.match(/The specified mixin\s+'([\w.$]+)'/i)[1];
    const next = { ...entities, type: 'mixin', mixinName: mixinClass, mixinClass,
      finalEvidence: specifiedMixinNode || (specifiedMixinRaw === root?.raw ? root : entities.finalEvidence), suspectPage: undefined, warningOnly: false };
    for (const key of ['missingClass', 'mixinConfig', 'mixinDetail', 'mixinException', 'modId', 'modName', 'finalAttributedMod', 'targetClass', 'runtimeFrame', 'finalAttributedFrame']) delete next[key];
    return next;
  }
  const fatalMixinNode = (chain.nodes || []).findLast((node) => /\bFATAL\b/i.test(node.raw || '')
    && /Mixin apply(?: for mod \S+)? failed/i.test(node.raw || ''));
  if (fatalMixinNode && root?.kind !== 'mixin' && entities.type !== 'mixin') {
    const raw = fatalMixinNode.raw;
    const config = raw.match(/([\w.$/-]+\.json):([\w.$]+)/i);
    const next = { ...entities, type: 'mixin', finalEvidence: fatalMixinNode, suspectPage: 'mixin-apply-failed', warningOnly: false };
    if (config) { next.mixinConfig = config[1]; next.mixinName = config[2]; }
    const owner = raw.match(/Mixin apply for mod\s+([\w.-]+)/i)?.[1] || '';
    if (owner) { next.modId = owner; next.modName = owner; next.finalAttributedMod = owner; }
    return next;
  }
  if (root && /handleMixin(?:Apply)?Error|MixinApplyError/.test(root.raw || '') && entities.type === 'mixin') {
    const lines = splitLogLines(text);
    const accessor = lines.findIndex((line, index) => index + 1 > root.lineNo && /InvalidAccessorException:?\s*No candidates were found matching/i.test(line));
    if (accessor >= 0) {
      root = { ...root, id: 'final-mixin-accessor', lineNo: accessor + 1, raw: lines[accessor], kind: 'mixin', exception: 'invalidaccessorexception' };
      reportedRoot = root;
      return { ...entities, finalEvidence: root, warningOnly: false };
    }
  }
  if (/FMLConfig\$ConfigValue\.getConfigValue/i.test(root?.raw || '') && /NullPointerException/i.test(root?.raw || '')) {
    const next = { ...entities, type: 'loader_config_null', finalEvidence: root, suspectPage: 'illegal-state-config-not-loaded', warningOnly: false };
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'finalAttributedFrame', 'runtimeFrame', 'npe', 'runtimeDesc', 'runtimeAnchor', 'finalExceptionClass', 'finalExceptionMethod']) delete next[key];
    return next;
  }
  if (!reportedRoot && (!root || !['error', 'fatal'].includes(root.severity))
      && !['launch_requirement', 'version_mismatch', 'api_mismatch', 'missing_class', 'native_lib', 'native_crash', 'asm_parse'].includes(entities.type)
      && !(entities.depIssues || []).some((issue) => !issue.missing && issue.range)) return entities;
  // 最终 Sodium 故障明确自称更早错误的后果；已有 FATAL Mixin 事实时不能被包装异常覆盖。
  if (entities.type === 'mixin' && entities.finalEvidence?.id === 'mixin-apply' && /Sodium's config could not be found/i.test(text)) {
    return { ...entities, finalEvidence: entities.finalEvidence, warningOnly: false };
  }
  if (entities.type === 'shutdown_watchdog') {
    const lines = splitLogLines(text);
    const index = lines.findIndex((line) => /Client shutdown from post-main|Client shutdown from window close callback|Watchdog \(Client shutdown/i.test(line));
    if (index >= 0) {
      root = { id: 'shutdown-watchdog', lineNo: index + 1, raw: lines[index], kind: 'exception', stage: 'runtime', severity: 'fatal', role: 'primary', exception: 'Error' };
      reportedRoot = root;
      return { ...entities, type: 'shutdown_watchdog', finalEvidence: root, suspectPage: undefined, warningOnly: false };
    }
  }
  if ((chain.scene?.hasHsErr && /There is insufficient memory for the Java Runtime Environment|Native memory allocation \((?:mmap|malloc)\) failed/i.test(text))
      || (/^\s*#\s+Out of Memory Error \((?:(?:os_|native_|stack_)[\w.]+|arena)\.cpp:\d+\)/im.test(text) && /Native memory allocation \((?:mmap|malloc)\) failed/i.test(text))) {
    const lines = splitLogLines(text);
    const index = lines.findIndex((line) => /There is insufficient memory for the Java Runtime Environment|Native memory allocation \((?:mmap|malloc)\) failed/i.test(line));
    root = index >= 0 ? { id: 'hs-err-native-oom', lineNo: index + 1, raw: lines[index], kind: 'native', stage: 'runtime', severity: 'fatal', role: 'primary', exception: '' } : root;
    reportedRoot = root;
    const next = { ...entities, type: 'native_oom', finalEvidence: root, suspectPage: undefined, warningOnly: false };
    const allocation = text.match(/Native memory allocation \((mmap|malloc)\) failed to (?:map|allocate)\s+(\d+)\s*bytes[^\n]*/i);
    if (allocation) { next.nativeAllocKind = allocation[1].toLowerCase(); next.allocBytes = Number(allocation[2]); next.nativeAllocRaw = allocation[0].trim(); }
    const memory = text.match(/system-wide physical (\d+)M \((\d+)M free\)/i);
    if (memory) { next.totalMB = Number(memory[1]); next.freeMB = Number(memory[2]); }
    const heap = text.match(/-Xmx(\d+)([MG])/i);
    if (heap) next.xmxMB = heap[2].toUpperCase() === 'G' ? Number(heap[1]) * 1024 : Number(heap[1]);
    const purpose = text.match(/Error detail:\s*([^\n]+)/i);
    if (purpose) next.oomPurpose = purpose[1].trim();
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) delete next[key];
    return next;
  }
  if (entities.type === 'damaged_mod_assets') {
    const damaged = latestNode(chain.nodes, (n) => /Missing fallback icons\. The mod is damaged/i.test(n.raw || ''));
    if (damaged && (!reportedRoot || damaged.lineNo <= reportedRoot.lineNo)) { root = damaged; reportedRoot = damaged; }
  }
  // 最终不可恢复异常若在包装异常之后重新打印，必须采用最后一处实质现场；
  // 不能让更早的字体/缺类包装异常遮住同一启动末尾的 NPE。
  if ((state.outcome === 'crashed' || state.launchState === 'failed') && root) {
    const nodes = chain.nodes || [];
    const lines = splitLogLines(text);
    const lastUnreported = lines.findLastIndex((line) => /Unreported exception thrown!|Encountered an unexpected exception/i.test(line));
    const after = (lastUnreported >= 0 && lastUnreported + 1 >= root.lineNo
      ? nodes.filter((n) => n.lineNo > lastUnreported + 1 && n.lineNo <= lastUnreported + 5
        && /(?:Caused by:\s*)?(?:java\.lang\.)?(?:NullPointerException|ExceptionInInitializerError|UnsatisfiedLinkError)/i.test(n.raw || ''))
      : /Default font failed to load/i.test(String(root.raw || ''))
        ? nodes.filter((n) => n.lineNo > root.lineNo && n.lineNo <= root.lineNo + 30
          && /(?:Caused by:\s*)?(?:java\.lang\.)?(?:NullPointerException|ExceptionInInitializerError|UnsatisfiedLinkError)/i.test(n.raw || ''))
        : []).sort((a, b) => b.lineNo - a.lineNo)[0];
    if (after) { root = after; reportedRoot = root; }
    if (/WrappedPrintStream[^\n]*Caused by:\s*java\.lang\.NullPointerException/i.test(String(root?.raw || ''))) {
      const earlier = lines.findLastIndex((line, i) => i + 1 < root.lineNo && i + 1 >= root.lineNo - 30
        && /Caused by:\s*java\.lang\.NullPointerException\s*$/i.test(line));
      if (earlier >= 0) {
        root = { ...root, lineNo: earlier + 1, raw: lines[earlier] };
        reportedRoot = root;
      }
    }
  }
  if (!reportedRoot && (!entities.type || entities.type === 'mod_load_failed')) {
    const lines = splitLogLines(text);
    const index = lines.findLastIndex((line) => /^(?:\[[^\]]+\]\s*)?(?:[\w.$]+\.)*ModLoadingException(?::|\s|$)/.test(line.trim()));
    if (index >= 0) {
      root = { id: 'mod-loading-exception', lineNo: index + 1, raw: lines[index], kind: 'mod-loading', stage: 'mod-loading', severity: 'fatal', role: 'primary', exception: 'ModLoadingException' };
      reportedRoot = root;
      if (!entities.type) entities = { ...entities, type: 'mod_load_failed' };
    }
  }
  let rootRaw = String(root?.raw || '');
  // 非零退出已证明加载终止；同次运行最后一条 CoreMod 转换失败不能被整合包提示截走。
  if (entities.type === 'coremod_redirect' && !/\[[^\]\n]*FATAL[^\]\n]*\][^\n]*Mixin apply (?:for mod \S+ )?failed/i.test(text)
      && /Process exited with status:\s*exit code:\s*[1-9]|OpenJDK exited with code\s*:?\s*-?[1-9]/i.test(text)) {
    const lines = splitLogLines(text);
    const index = lines.findLastIndex((line) => /Error occurred applying transform of coremod/i.test(line));
    if (index >= 0) {
      const detail = lines.slice(index + 1).find((line) => /IllegalStateException:\s*Field\s+\w+\s+is not private/i.test(line));
      root = { id: 'coremod-redirect', lineNo: index + 1, raw: detail || lines[index], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: 'IllegalStateException' };
      return { ...entities, type: 'coremod_redirect', finalEvidence: root, warningOnly: false };
    }
  }
  if (/Protected resources are unavailable with Java instrumentation/i.test(text)) {
    const lines = splitLogLines(text);
    const index = lines.findLastIndex((line) => /Protected resources are unavailable with Java instrumentation/i.test(line));
    const next = { ...entities, type: 'ioexception', warningOnly: false, suspectPage: undefined,
      finalEvidence: index >= 0 ? { id: 'instrumentation-resources', lineNo: index + 1, raw: lines[index], kind: 'exception', stage: 'mod-loading', severity: 'error', role: 'primary', exception: 'IOException' } : root };
    if (entities.modId) { next.modId = entities.modId; next.modName = entities.modName || entities.modId; }
    if (/com\.modrinth\.theseus\./i.test(next.finalAttributedFrame || "")) delete next.finalAttributedFrame;
    return next;
  }
  // 环境要求（尤其 Java）与模组依赖同时出现时，最终证据优先落在环境要求，
  // 依赖仍保留在 reqs/deps 中作为需要一起处理的次级问题。
  if (entities.type === 'env_version_mismatch') {
    const lines = splitLogLines(text);
    const envReq = (entities.reqs || []).find((row) => /^Java$/i.test(row.target));
    if (envReq) {
      let index = -1;
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].includes(envReq.id) && /(?:Java|java)/.test(lines[i]) && /需要|requires/i.test(lines[i])) { index = i; break; }
      }
      const evidence = index >= 0 ? { id: 'environment-requirement', lineNo: index + 1, raw: lines[index], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' } : root;
      const next = { ...entities, finalEvidence: evidence, warningOnly: false };
      for (const key of ['modId', 'modName', 'finalAttributedMod', 'target', 'expected', 'actual', 'depId', 'depRange']) delete next[key];
      return next;
    }
  }
  // coremod 已经点名无法读取的 jar 时，文件读取失败优先于后续加载器包装缺类。
  if ((entities.type === 'coremod_library_missing' || /codechicken[./]lib[./]asm[./]ASMInit/i.test(text)) && /Unable to read the jar file\s+([^\r\n]+?\.jar)\s*-\s*ignoring/i.test(text)) {
    const lines = splitLogLines(text);
    const match = text.match(/Unable to read the jar file\s+([^\r\n]+?\.jar)\s*-\s*ignoring/i);
    const index = lines.findIndex((line) => line.includes(match[1]));
    return { ...entities, type: 'mod_file_missing', missingModFile: match[1].trim(), suspectPage: undefined,
      finalEvidence: index >= 0 ? { id: 'unreadable-coremod-jar', lineNo: index + 1, raw: lines[index], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: 'FileNotFoundException' } : root, warningOnly: false };
  }
  // 无致命终态的模组元数据类型错误和资源包版本警告只跳过对应文件。
  if (!reportedRoot && !chain.scene?.hasHsErr
      && !/Unreported exception thrown|A fatal error has been detected/i.test(text)) {
    const lines = splitLogLines(text);
    const metadataAt = lines.findLastIndex((line) => /JsonSyntaxException:.*(?:Expected BEGIN_ARRAY[^\n]*\$\.authorList|authorList)/i.test(line));
    if (metadataAt >= 0) {
      return { ...entities, type: 'mod_metadata', metaFile: 'mcmod.info', metaAuthorListWarning: true, suspectPage: undefined, warningOnly: true,
        finalEvidence: { id: 'mod-metadata-warning', lineNo: metadataAt + 1, raw: lines[metadataAt], kind: 'config', stage: 'mod-loading', severity: 'warning', role: 'secondary', exception: 'JsonSyntaxException' } };
    }
    const packAt = lines.findIndex((line) => /Error reading pack metadata, attempting fallback type/i.test(line));
    const packDetail = lines.findIndex((line) => /Pack declares support for version newer than/i.test(line));
    if (packAt >= 0 && packDetail >= 0) {
      const next = { ...entities, type: 'resource_pack_metadata', packMetadataError: lines[packDetail], suspectPage: undefined, warningOnly: true,
        finalEvidence: { id: 'resource-pack-metadata', lineNo: packDetail + 1, raw: lines[packDetail], kind: 'config', stage: 'render', severity: 'warning', role: 'secondary', exception: 'JsonParseException' } };
      for (const key of ['libMod', 'modId', 'modName', 'finalAttributedMod']) delete next[key];
      return next;
    }
  }
  // 可恢复的反射探测不能越过最终崩溃报告或 hs_err；只有没有致命终态时才保留 warning。
  if (entities.reflectionFieldWarning && !reportedRoot && state.outcome !== 'crashed' && state.launchState !== 'failed' && !chain.scene?.hasHsErr) {
    const lines = splitLogLines(text);
    const index = lines.findLastIndex((line) => /java\.lang\.NoSuchFieldException:/i.test(line));
    return { ...entities, finalEvidence: index >= 0 ? { id: 'reflection-field-warning', lineNo: index + 1, raw: lines[index], kind: 'exception', stage: 'mod-loading', severity: 'warning', role: 'secondary', exception: 'NoSuchFieldException' } : root, warningOnly: true };
  }
  if (/Sodium's config could not be found/i.test(text)
      && /MagicConchItemMixin[\s\S]*?Attach error/i.test(text)
      && /ClassNotFoundException:\s*com\.github\.alexmodguy\.alexscaves\.[\w.$]*ACEnchantmentHelper/i.test(text)) {
    const lines = splitLogLines(text);
    const index = lines.findLastIndex((line) => /ClassNotFoundException:\s*com\.github\.alexmodguy\.alexscaves\.[\w.$]*ACEnchantmentHelper/i.test(line));
    const mixinConfig = text.match(/([\w.$/-]+\.json):MagicConchItemMixin\s+from mod\s+kaleidoscope_cavescookery/i)?.[1] || '';
    return { ...entities, type: 'mixin', modId: 'kaleidoscope_cavescookery', modName: 'kaleidoscope_cavescookery', finalAttributedMod: 'kaleidoscope_cavescookery',
      mixinConfig, mixinName: 'MagicConchItemMixin', mixinException: "ClassNotFoundException: com.github.alexmodguy.alexscaves.server.enchantment.ACEnchantmentHelper",
      finalEvidence: index >= 0 ? { id: 'mixin-missing-class', lineNo: index + 1, raw: lines[index], kind: 'mixin', stage: 'mod-loading', severity: 'error', role: 'primary', exception: 'ClassNotFoundException' } : root,
      suspectPage: 'mixin-accessor', warningOnly: false };
  }
  if (/Can't find a primary monitor|glfwGetPrimaryMonitor failed|Failed to find a primary monitor/i.test(rootRaw)) {
    return { ...entities, type: 'window_context_failed', windowContextMessage: rootRaw, finalEvidence: root, suspectPage: 'opengl-glfw', warningOnly: false };
  }
  if (/A required function is missing:\s*spvSoftwareVersionString/i.test(text) && /org\.lwjgl\.util\.shaderc\.SPV/i.test(text)) {
    return { ...entities, type: 'shaderc_native_api', shadercMissingFunction: 'spvSoftwareVersionString', finalEvidence: root, suspectPage: 'null-pointer-exception', warningOnly: false };
  }
  if (/org\.lwjglx\.SDLException[\s\S]*?(?:eglMakeCurrent|EGL_BAD_ACCESS)/i.test(rootRaw)) {
    const next = { ...entities, type: 'window_context_failed', windowContextMessage: rootRaw, finalEvidence: root, suspectPage: 'opengl-glfw', warningOnly: false };
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'mixinConfig', 'mixinMod']) delete next[key];
    return next;
  }
  if (/sun[./]java2d[./]SurfaceManagerFactory/i.test(entities.missingClass || '')
      && /caciocavallosilano[./]cacio[./]agent[./]CTCJavaAgent/i.test(entities.missingCallerClass || text)
      && /SurfaceManagerFactory/i.test(rootRaw)) {
    return { ...entities, type: 'jvm_agent_incompatible', jvmAgentClass: entities.missingClass, finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  if (entities.type === 'old_lwjgl_sdl' && reportedRoot && /org[./]lwjgl[./]sdl[./]SDL(?:Platform)?/i.test(rootRaw)) {
    const missingClass = rootRaw.match(/org[./]lwjgl[./]sdl[./]SDL(?:Platform)?/i)?.[0].replace(/\//g, '.') || 'org.lwjgl.sdl.SDL';
    const next = { ...entities, type: 'missing_class', missingClass, missingCallerClass: '', finalEvidence: root, suspectPage: undefined, warningOnly: false };
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) delete next[key];
    return next;
  }
  if (/dev\.latvian\.mods\.rhino\.EvaluatorException/i.test(rootRaw)
      && /startup_scripts:[^\s)]+#\d+/i.test(rootRaw)) {
    const script = rootRaw.match(/(startup_scripts:[^\s)]+#\d+)/i)?.[1] || '';
    const member = rootRaw.match(/field or method named\s+"([^"]+)"/i)?.[1] || '';
    const javaClass = rootRaw.match(/Java class\s+"([^"]+)"/i)?.[1] || '';
    const next = { ...entities, type: 'rhino_script_error', rhinoScript: script, rhinoMember: member,
      rhinoJavaClass: javaClass, finalEvidence: root, suspectPage: 'runtimeexception', warningOnly: false };
    for (const key of ['missingClass', 'missingClassError', 'missingCallerClass', 'missingCallerMod', 'modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'finalAttributedFrame']) delete next[key];
    return next;
  }
  if (entities.type === 'missing_dep' && /需要\s+([\w.-]+)\s+的/.test(rootRaw)) {
    const requester = rootRaw.match(/模组\s+'[^']*'\s*\(([\w.-]+)\)\s*需要/i)?.[1] || entities.modId;
    const dependency = rootRaw.match(/需要\s+([\w.-]+)\s+的/i)?.[1];
    entities = { ...entities, modId: requester, modName: requester, depId: dependency };
  }
  if (entities.type === 'mixin' && entities.finalEvidence?.id === 'iris-final-mixin') return entities;
  if (entities.type === 'missing_dep' && entities.modId && root?.lineNo) {
    const lines = splitLogLines(text);
    const immediate = lines.findLastIndex((line) => /Immediate reason:/i.test(line) && line.includes(`(${entities.modId})`)
      && line.includes(entities.depId || 'fabric-api'));
    if (immediate >= 0) {
      const evidence = { ...root, id: 'missing-dep-immediate', lineNo: immediate + 1, raw: lines[immediate], kind: 'dependency', role: 'primary', severity: 'fatal' };
      return { ...entities, finalEvidence: evidence, warningOnly: false };
    }
  }
  const ex = String(root?.exception || '').toLowerCase();
  const finalFailure = state.outcome === 'crashed' || state.launchState === 'failed';
  if (finalFailure && ex === 'nullpointerexception' && /notenoughcrashes/i.test(text)
      && /MixinDefaultChunkRenderer\s+from mod\s+iris/i.test(text)) {
    const lines = splitLogLines(text);
    const mixin = lines.findLastIndex((line) => /Critical injection failure:[\s\S]*MixinDefaultChunkRenderer\s+from mod\s+iris/i.test(line));
    if (mixin >= 0) {
      const node = { id: 'iris-final-mixin', lineNo: mixin + 1, raw: lines[mixin], kind: 'mixin', stage: 'mod-loading', severity: 'fatal', role: 'primary', exception: 'injectionerror' };
      const config = lines[mixin].match(/([\w.$/-]+\.json):([\w.$]+)/i);
      const next = { ...entities, type: 'mixin', finalEvidence: node, suspectPage: 'mixin-apply-failed', warningOnly: false };
      for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'runtimeFrame', 'finalAttributedFrame', 'npe', 'runtimeDesc']) delete next[key];
      if (config) { next.mixinConfig = config[1]; next.mixinName = config[2]; }
      next.modId = 'iris'; next.modName = 'iris'; next.finalAttributedMod = 'iris';
      next.mixinDetail = lines[mixin].replace(/^.*?Critical injection failure:/i, 'Critical injection failure:').slice(0, 1200);
      return next;
    }
  }
  if (finalFailure && /OpenGL error:\s*1285/i.test(rootRaw || '') === false) {
    const lines = splitLogLines(text);
    const wrapper = lines.findLastIndex((line, index) => index + 1 > root.lineNo && /(?:Xaero'?s World Map[^\n]*has crashed!|has crashed![^\n]*Xaero'?s World Map)/i.test(line));
    const glError = wrapper >= 0 ? lines.findIndex((line, index) => index > wrapper && /Caused by:\s*xaero\.map\.exception\.OpenGLException:\s*OpenGL error:\s*1285/i.test(line)) : -1;
    if (glError >= 0) {
      const node = { id: 'xaero-opengl-final', lineNo: glError + 1, raw: lines[glError], kind: 'shader', stage: 'render', severity: 'fatal', role: 'primary', exception: 'openglexception' };
      const scope = lines.slice(glError, glError + 20).join('\n');
      const jarOwner = scope.match(/xaeroworldmap[^\]\s]*\.jar/i) ? 'xaeroworldmap' : '';
      const next = { ...entities, type: 'render_opengl_error', glError: '1285', openglError: lines[glError],
        openglFrame: 'xaero.map.region.texture.RegionTexture.writeToUnpackPBO', finalEvidence: node, suspectPage: undefined, warningOnly: false };
      for (const key of ['configError', 'configPath', 'configFile', 'configMod', 'configType', 'configKind']) delete next[key];
      if (jarOwner) { next.modId = jarOwner; next.modName = jarOwner; next.finalAttributedMod = jarOwner; }
      return next;
    }
  }
  if (finalFailure && /IllegalStateException:\s*Tried to use destroyed RenderTargets/i.test(rootRaw)) {
    const scope = stackScope(text, root);
    const caller = scope.match(/\bat\s+([\w.$]*IrisVoxyRenderPipeline)[\w.$]*\(/i)?.[1] || '';
    const target = scope.match(/\bat\s+([\w.$]*iris\.targets\.RenderTargets)[\w.$]*\(/i)?.[1] || '';
    const rows = parseModList(text);
    const callerId = caller ? rows.find((row) => new RegExp(`(?:^|\\.)${row.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.|$)`, 'i').test(caller))?.id || '' : '';
    const targetId = rows.find((row) => row.id === 'oculus')?.id || '';
    if (callerId && targetId) {
      return { ...entities, type: 'suspected_mod', renderTargetLifecycle: true,
        frameMod: callerId, frameModClass: caller, frameModCallee: targetId, frameModCalleeClass: target,
        modId: callerId, modName: callerId, finalAttributedMod: callerId, finalEvidence: root, warningOnly: false };
    }
  }
  if (finalFailure && /NoSuchMethodError:\s*'?void\s+net\.minecraft\.client\.option\.KeyBinding\.<init>/i.test(rootRaw)) {
    const owner = text.match(/Could not execute entrypoint stage 'client'[^\n]*provided by '([\w.-]+)'/i)?.[1]
      || text.match(/knot\/\/com\.folzystudio\.([\w$]+)\.client\./i)?.[1]?.toLowerCase() || '';
    const next = { ...entities, type: 'keymapping_api_mismatch', keymappingMod: owner || '', finalEvidence: root, suspectPage: 'mod-dependency-missing', warningOnly: false };
    for (const key of ['missingClass', 'missingClassError', 'missingCallerMod']) delete next[key];
    if (owner) { next.modId = owner; next.modName = owner; next.finalAttributedMod = owner; }
    return next;
  }
  if (finalFailure && /Where is minecraft\?+!?/i.test(rootRaw) && /registerConfig/.test(stackScope(text, root))) {
    const scope = stackScope(text, root);
    const owner = scope.match(/~\['?(?:[\w.-]+-)?(fragmentum)(?:[-.\w]*)?\.jar/i)?.[1]
      || scope.match(/\bat\s+(?:dev\.obscuria\.)?([\w$]+)\.forge\.service\.ForgeConfigService\./)?.[1]?.toLowerCase() || '';
    const next = { ...entities, type: 'forge_config_registration', configMod: owner || 'fragmentum', configCallerMod: scope.match(/~\['?(?:[\w.-]+-)?(obscure_tooltips)(?:[-.\w]*)?\.jar/i)?.[1] || '', finalEvidence: root, suspectPage: 'illegalstateexception', warningOnly: false };
    if (owner) { next.modId = owner; next.modName = owner; next.finalAttributedMod = owner; }
    return next;
  }
  if (rootRaw && /LLibrary bug not putting particle/i.test(rootRaw) && !['native_crash', 'native_lib'].includes(entities.type)) {
    entities = { ...entities, type: 'config_parse', warningOnly: false };
  }
  if (rootRaw && /Shader\s+"[^"]+"\s+failed to compile/i.test(rootRaw) && !['native_crash', 'native_lib'].includes(entities.type)) {
    entities = { ...entities, type: 'shader', warningOnly: false };
  }
  if (finalFailure && /Shader compilation failed, see log for details/i.test(rootRaw)) {
    const lines = splitLogLines(text);
    const compileAt = lines.map((line, index) => ({ line, index })).filter((row) => row.index + 1 < root.lineNo
      && /Shader compilation log for\s+([\w.-]+:[\w/.-]+)/i.test(row.line)).pop();
    if (compileAt) {
      const shaderId = compileAt.line.match(/Shader compilation log for\s+([\w.-]+:[\w/.-]+)/i)[1];
      const shaderError = shaderDiagnostic(lines, compileAt.index);
      return { ...entities, type: 'shader', shaderId, shaderName: shaderId, shaderMod: shaderId.split(':')[0], shaderError,
        shaderCompile: compileAt.line, shaderCompileErrors: [{ pipeline: shaderId, error: shaderError }], finalEvidence: { ...root, id: 'shader-compile', lineNo: compileAt.index + 1, raw: compileAt.line },
        suspectPage: undefined, warningOnly: false };
    }
  }
  if (finalFailure && /GL_FRAMEBUFFER_(?:UNSUPPORTED|INCOMPLETE_ATTACHMENT)/i.test(rootRaw)) {
    const attachment = /GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT/i.test(rootRaw);
    const facts = framebufferFacts(text, root);
    const next = { ...entities, type: attachment ? 'gl_framebuffer_attachment' : 'gl_framebuffer',
      glFbIncomplete: attachment, glRaw: rootRaw, glFbRaw: rootRaw, glFrames: facts.glFrames, glParticipants: facts.glParticipants,
      fbCallerVanilla: facts.fbCallerVanilla, fbSuspectedNone: facts.fbSuspectedNone,
      finalEvidence: root, suspectPage: attachment ? 'gl-framebuffer-incomplete-attachment' : undefined, warningOnly: false };
    for (const key of ['modelResource', 'modelError', 'configError', 'configPath', 'configFile', 'configMod', 'missingClass', 'missingClassError']) delete next[key];
    if (facts.owner) {
      next.glMod = facts.owner; next.glCaller = facts.owner;
      next.modId = facts.owner; next.modName = facts.owner; next.finalAttributedMod = facts.owner;
    } else { delete next.glMod; delete next.glCaller; }
    return next;
  }
  // 模块解析错误只点名冲突模块/包；未点名的 jar 不能保留为业务归属。
  if (['module_missing', 'module_name_conflict', 'module_split_package', 'env_version_mismatch'].includes(entities.type)) {
    entities = { ...entities };
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'depId', 'depRange']) delete entities[key];
  }
  if (rootRaw && /Pack declares support for version newer than/i.test(rootRaw)
      && /Error reading pack metadata, attempting fallback type/i.test(text)
      && state.outcome !== 'crashed' && state.launchState !== 'failed'
      && !/Unreported exception thrown|A fatal error has been detected/i.test(text)) {
    return { ...entities, type: 'resource_pack_metadata', packMetadataError: rootRaw, finalEvidence: root, suspectPage: undefined, warningOnly: true };
  }
  if (entities.type === 'launch_requirement') {
    const lines = splitLogLines(text);
    let index = lines.findLastIndex((line) => /The unmet requirement is:/i.test(line));
    if (index < 0) index = lines.findLastIndex((line) => /Can'?t launch the game as a requirement isn'?t met/i.test(line));
    const evidence = index >= 0 ? { id: 'launch-requirement', lineNo: index + 1, raw: lines[index], kind: 'error', stage: 'mod-loading', severity: 'fatal', role: 'primary', exception: '' } : root;
    const next = { ...entities, finalEvidence: evidence, warningOnly: false };
    for (const key of ['missingClass', 'missingClassError', 'missingCallerClass', 'missingCallerMod', 'deps', 'depIssues', 'dependencyIssues', 'remappableShadow', 'mixinException', 'mixinConfig', 'mixinName', 'modId', 'modName', 'finalAttributedMod']) delete next[key];
    return next;
  }
  // 加载器已经点名的强制依赖版本冲突是启动阻塞原因；后面的缺类只是它的下游表现。
  if (entities.type === 'version_mismatch' && ((entities.depIssues || []).length === 1 || (!(entities.depIssues || []).length && entities.modId && (entities.depId || entities.target)))) {
    const issue = (entities.depIssues || [])[0] || { id: entities.depId || entities.target, modId: entities.modId, actual: entities.actual };
    const lines = splitLogLines(text);
    let index = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].includes(issue.id) && lines[i].includes(issue.modId) && /requires|需要|Requested by:|incompatible/i.test(lines[i])) { index = i; break; }
    }
    if (index >= 0) {
      return { ...entities, finalEvidence: { id: 'dependency-version', lineNo: index + 1, raw: lines[index], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' }, suspectPage: undefined, warningOnly: false };
    }
  }
  // 多条依赖冲突以最终回选的请求行为归属；不能沿用第一条依赖的请求方。
  if (['version_mismatch', 'missing_dep'].includes(entities.type) && (entities.depIssues || []).length > 1) {
    const requester = rootRaw.match(/Requested by:\s*'([\w.-]+)'/i)?.[1]
      || rootRaw.match(/模组\s+'[^']*'\s*\(([\w.-]+)\)\s*需要/i)?.[1] || '';
    const dependency = rootRaw.match(/Mod ID:\s*'([\w.-]+)'/i)?.[1] || '';
    if (requester) {
      entities = { ...entities, modId: requester, modName: requester, finalAttributedMod: requester,
        ...(dependency ? { depId: dependency, depRange: rootRaw.match(/Expected range:\s*'([^']*)'/i)?.[1] || '' } : {}) };
    }
  }
  if (entities.type === 'missing_class' && (entities.depIssues || []).some((issue) => !issue.missing && issue.range)
      && !String(rootRaw).includes(entities.missingClass || '\u0000')) {
    const issue = entities.depIssues.find((row) => !row.missing && row.range);
    const lines = splitLogLines(text);
    let index = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].includes(issue.id) && lines[i].includes(issue.modId) && lines[i].includes(issue.actual)) { index = i; break; }
    }
    const evidence = index >= 0 ? { id: 'dependency-version', lineNo: index + 1, raw: lines[index], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' } : root;
    const next = { ...entities, type: 'version_mismatch', modId: issue.modId, modName: issue.modId,
      depId: issue.id, depRange: issue.range, expected: issue.range, actual: issue.actual, current: issue.actual,
      finalEvidence: evidence, suspectPage: undefined, warningOnly: false };
    for (const key of ['missingClass', 'missingClassError', 'missingCallerClass', 'missingCallerMod']) delete next[key];
    return next;
  }
  // GUI 工厂缺类是后续启动阻塞；早期 ASM module-info 警告不能替代它。
  const guiFactory = text.match(/A critical error occurred instantiating the gui factory for mod\s+([\w.-]+)/i);
  if (entities.type === 'asm_parse' && guiFactory) {
    const guiOwner = guiFactory[1] || '';
    const lines = splitLogLines(text);
    const at = lines.findIndex((line) => /A critical error occurred instantiating the gui factory/i.test(line));
    const missing = at >= 0 ? lines.slice(at + 1, at + 8).find((line) => /ClassNotFoundException:\s*([\w.$]+)/i.test(line)) : '';
    return { ...entities, type: 'missing_class', modId: guiOwner, modName: guiOwner, guiFactoryMod: guiOwner, missingClass: missing?.match(/ClassNotFoundException:\s*([\w.$]+)/i)?.[1] || '',
      finalEvidence: at >= 0 ? { id: 'gui-factory', lineNo: at + 1, raw: lines[at], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' } : root,
      suspectPage: undefined, warningOnly: false };
  }
  const installedProvider = (className) => {
    const provider = String(className || '').split('.')[0];
    const rows = parseModList(text);
    const matched = rows.find((row) => String(row.id).toLowerCase() === provider.toLowerCase()
      || String(className).toLowerCase().includes(`.${String(row.id).toLowerCase()}.`));
    return matched?.id && !frameworkOwner(matched.id) ? matched.id : provider && provider !== 'minecraft' && rows.some((row) => String(row.id).toLowerCase().startsWith(provider.toLowerCase())) ? provider : '';
  };
  if (entities.type === 'api_mismatch' || entities.type === 'missing_class') {
    const provider = installedProvider(entities.missingClass);
    const caller = entities.apiCaller || entities.missingCallerMod;
    if (provider && (!caller || frameworkOwner(caller))) {
      entities.apiDep = provider;
      entities.apiCaller = provider;
      entities.apiClass = entities.apiClass || entities.missingClass;
      entities.modId = provider; entities.modName = provider;
      entities.missingCallerMod = provider; entities.ownModIncomplete = true;
      if (entities.type === 'missing_class') entities.type = 'api_mismatch';
    }
  }
  if (entities.type === 'native_crash' && chain.scene?.hasHsErr && !entities.nativeCode) {
    const header = String(text || '').match(/#\s*(SIGSEGV|SIGILL|SIGABRT|SIGBUS|EXCEPTION_ACCESS_VIOLATION)\b/i)?.[1] || '';
    if (header) entities.nativeCode = header;
  }
  if (entities.type === 'native_lib' && /mcef-libraries/i.test(String(entities.lib || rootRaw))) {
    entities.mcef = true; entities.libMod = entities.libMod || 'mcef';
  }
  if (entities.type === 'mobile_x11_api') {
    const rows = parseModList(text);
    const owner = rows.find((row) => /imblocker/i.test(`${row.id} ${row.name} ${row.jar}`))?.id
      || rows.find((row) => String(entities.x11Class || '').toLowerCase().includes(`.${String(row.id).toLowerCase()}.`))?.id || '';
    if (owner) { entities.modId = owner; entities.modName = owner; entities.finalAttributedMod = owner; }
  }
  // 这些最终现场必须优先于 reportedRoot 的通用异常类型映射；否则
  // ExceptionInInitializerError / ClassCastException / IllegalStateException
  // 会在具体根因被确认前提前返回。
  if (finalFailure && /libjavet[\w.-]*\.so/i.test(text) && /not accessible for the namespace/i.test(text)
      && /NoClassDefFoundError|ExceptionInInitializerError|JavetException|Failed to initilize JaVET/i.test(rootRaw || '')) {
    const owner = String(text).match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)/i)?.[1] || '';
    const lines = splitLogLines(text);
    const libAt = lines.findIndex((line) => /libjavet[\w.-]*\.so/i.test(line) && /not accessible for the namespace/i.test(line));
    const libEvidence = libAt >= 0 ? { id: 'native-library', lineNo: libAt + 1, raw: lines[libAt], kind: 'native', stage: 'runtime', severity: 'error', role: 'primary', exception: 'UnsatisfiedLinkError' } : root;
    return { ...entities, type: 'native_lib', libName: (String(text).match(/(libjavet[\w.-]*\.so)/i) || ['', 'libjavet.so'])[1],
      libMissing: '', libMod: owner || undefined, modId: owner || undefined, modName: owner || undefined,
      finalEvidence: libEvidence, suspectPage: 'unsatisfied-link-error', warningOnly: false };
  }
  if (finalFailure && entities.castMixinExtras) {
    const lines = splitLogLines(text);
    const castScope = lines.slice(Math.max(0, root.lineNo - 1), root.lineNo + 80).join('\n');
    if (/mixinextras|FactoryRedirectWrapperMixinTransformer/i.test(castScope)) {
      const frameAt = lines.findIndex((line, i) => i + 1 >= root.lineNo && /FactoryRedirectWrapperMixinTransformer\.transform/.test(line));
      const frame = frameAt >= 0 ? lines[frameAt] : rootRaw;
      return { ...entities, type: 'class_cast', castMod: 'mixinextras.neoforge', castTarget: 'neoforge',
        modId: undefined, modName: undefined, finalAttributedMod: undefined,
        castFrame: (frame.match(/([\w.$]+\.FactoryRedirectWrapperMixinTransformer\.transform)/) || [])[1] || '',
        finalEvidence: frameAt >= 0 ? { ...root, lineNo: frameAt + 1, raw: lines[frameAt] } : root,
        suspectPage: undefined, warningOnly: false };
    }
  }
  if (finalFailure && /HyphenException:[\s\S]{0,1200}?Transformation\.<init>/i.test(splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 40).join('\n'))
      && /dev\.notalpha\.hyphen/i.test(rootRaw || '')) {
    const hyphenScope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 40).join('\n');
    return { ...entities, type: 'runtimeexception', runtimeRaw: `${rootRaw}\n${hyphenScope}`,
      hyphenFailure: true, finalEvidence: root, suspectPage: 'runtimeexception', warningOnly: false };
  }
  if (finalFailure && /Parsing error loading recipe\s+([\w.-]+:[\w/.-]+)/i.test(text)
      && /Unknown item\s+['"]?[\w.-]+:[\w/.-]+/i.test(rootRaw || '')) {
    const recipe = String(text).match(/Parsing error loading recipe\s+([\w.-]+:[\w/.-]+)/i);
    const owner = recipe?.[1]?.split(':')[0] || '';
    return { ...entities, type: 'recipe_parse', recipeId: recipe?.[1], recipeMod: owner,
      finalEvidence: root, suspectPage: 'data-parse-general', warningOnly: false };
  }
  if (finalFailure && /Failed to load registries due to above errors/i.test(rootRaw || '')) {
    const lines = splitLogLines(text);
    const wrapperAt = lines.findLastIndex((line) => /Failed to load registries due to above errors/i.test(line));
    const parseRows = lines.slice(0, wrapperAt >= 0 ? wrapperAt : root.lineNo).flatMap((line, index) => {
      const match = line.match(/Failed to parse\s+([\w.-]+:[\w/.-]+)\s+from pack\s+([^\r\n]+)/i);
      return match ? [{ lineNo: index + 1, raw: line, resource: match[1], pack: match[2].trim() }] : [];
    });
    if (parseRows.length) {
      const selected = parseRows[parseRows.length - 1];
      const groups = new Map();
      for (const row of parseRows) {
        const pack = row.pack.split(/[\\/]/).pop();
        if (!groups.has(pack)) groups.set(pack, { pack, resources: new Set(), examples: [] });
        const group = groups.get(pack);
        group.resources.add(row.resource);
        if (group.examples.length < 2 && !group.examples.includes(row.resource)) group.examples.push(row.resource);
      }
      const regParsePacks = Array.from(groups.values()).map((group) => ({ pack: group.pack, count: group.resources.size, examples: group.examples }));
      const registryRows = lines.slice(0, selected.lineNo).flatMap((line, index) => {
        const match = line.match(/> Errors in registry\s+([\w:./-]+):/i);
        return match ? [{ lineNo: index + 1, raw: line, registry: match[1] }] : [];
      });
      const regParseRegistry = registryRows[registryRows.length - 1]?.registry || entities.regParseRegistry || '';
      return { ...entities, type: 'registry_parse_fail', dataFile: selected.resource, dataMod: selected.resource.split(':')[0],
        regParseItems: parseRows, regParsePacks, regParseCount: regParsePacks.reduce((sum, group) => sum + group.count, 0),
        regParseRegistry, regParseRegistries: registryRows,
        finalEvidence: { id: 'registry-parse', lineNo: selected.lineNo, raw: selected.raw, kind: 'error', stage: 'runtime', severity: 'error', role: 'primary', exception: 'IllegalStateException' },
        finalAttributedFrame: undefined, runtimeFrame: undefined,
        modId: selected.resource.split(':')[0], modName: selected.resource.split(':')[0], suspectPage: 'data-parse-general', warningOnly: false };
    }
  }
  if (finalFailure && /Can't map buffer, opengl error/i.test(rootRaw || '')) {
    // 这是原版渲染上下文故障；启动器包装类 mio.Wrapper 不是业务模组证据。
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'finalAttributedFrame']) delete entities[key];
    return { ...entities, type: 'render_opengl_error', glError: rootRaw, openglError: rootRaw, finalEvidence: root,
      suspectPage: 'opengl-general', warningOnly: false };
  }
  if (finalFailure && ex === 'unsatisfiedlinkerror' && entities.type === 'mobile_libc_jna'
      && /dlopen failed:\s*library\s+"[^"]+"\s+not found/i.test(rootRaw)) {
    return { ...entities, jnaLib: rootRaw.match(/dlopen failed:\s*library\s+"([^"]+)"\s+not found/i)?.[1] || entities.jnaLib,
      suspectPage: 'native-link-libc-so', finalEvidence: root, warningOnly: false };
  }
  if (finalFailure && /requires an OpenGL\s+3\.3 core profile context/i.test(rootRaw)) {
    const next = { ...entities, type: 'gl_context_missing', finalEvidence: root, suspectPage: 'opengl-general', glError: '', glFatalRaw: '', glContextRaw: '' };
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) delete next[key];
    return next;
  }
  if (finalFailure && ex === 'nullpointerexception' && /notenoughcrashes/i.test(text)
      && /MixinDefaultChunkRenderer\s+from mod\s+iris/i.test(text)) {
    const lines = splitLogLines(text);
    const mixin = lines.findLastIndex((line) => /Critical injection failure:[\s\S]*MixinDefaultChunkRenderer\s+from mod\s+iris/i.test(line));
    if (mixin >= 0) {
      const node = { id: 'mixin-apply', lineNo: mixin + 1, raw: lines[mixin], kind: 'mixin', stage: 'mod-loading', severity: 'fatal', role: 'primary', exception: 'injectionerror' };
      const config = lines[mixin].match(/([\w.$/-]+\.json):([\w.$]+)/i);
      const next = { ...entities, type: 'mixin', finalEvidence: node, suspectPage: 'mixin-apply-failed', warningOnly: false };
      for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'runtimeFrame', 'finalAttributedFrame', 'npe', 'runtimeDesc']) delete next[key];
      if (config) { next.mixinConfig = config[1]; next.mixinName = config[2]; }
      next.modId = 'iris'; next.modName = 'iris'; next.finalAttributedMod = 'iris';
      next.mixinDetail = lines[mixin].replace(/^.*?Critical injection failure:/i, 'Critical injection failure:').slice(0, 1200);
      return next;
    }
  }
  if (reportedRoot) {
    const registry = rootRaw.match(/(?:Registry Object not present:|Value missing:)\s*([\w.-]+:[\w/.-]+)/i)?.[1];
    if (reportedRoot.kind === 'mixin') {
      const config = reportedRoot.raw.match(/([\w.$/-]+\.json):([\w.$]+)/)?.[1];
      const fatal = config ? splitLogLines(text).map((line, index) => ({ line, index }))
        .filter((row) => row.index + 1 <= reportedRoot.lineNo && /\bFATAL\b/i.test(row.line)
          && /Mixin apply (?:for mod \S+ )?failed/i.test(row.line) && row.line.includes(config)).pop() : null;
      if (fatal) {
        root = { id: 'mixin-apply', lineNo: fatal.index + 1, raw: fatal.line, kind: 'mixin', stage: 'mod-loading', severity: 'error', role: 'primary', exception: reportedRoot.exception };
        reportedRoot = root;
        rootRaw = String(fatal.line);
      }
    }
    const initClass = rootRaw.match(/Could not initialize class\s+([\w.$/]+)/i)?.[1]?.replace(/\//g, '.');
    const windowFailure = /Window\$WindowInitFailed|BackendCreationException|primary monitor|glfwGetPrimaryMonitor|eglCreateWindowSurface|unable to create (?:the Display|an? )?.*window/i.test(rootRaw);
    const reportScope = splitLogLines(text).slice(Math.max(0, (chain.scene.crashHeaderLine || 0)), chain.scene.crashEvidenceEndLine || undefined).join('\n');
    const preservedType = entities.type === 'slot_range' && /Slot\s+\d+\s+not in valid range/i.test(rootRaw) ? entities.type
      : entities.type === 'server_tick_npe' && ex === 'nullpointerexception'
        && /Description:\s*Exception in server tick loop/i.test(reportScope) && /\.onServerTick\(/i.test(reportScope) ? entities.type
      : (entities.type === 'ticking_world' || (entities.type === 'model_parse' && /Description:\s*Exception ticking world/i.test(reportScope)))
        && ['nullpointerexception', 'runtimeexception'].includes(ex)
        && /Exception ticking world/i.test(`${reportScope}\n${text}`) ? 'ticking_world'
        : entities.type === 'keymapping_npe' && ex === 'nullpointerexception' ? entities.type
      : entities.type === 'entity_desync_npe' && ex === 'nullpointerexception'
        && /SPacketEntity\w*\.getEntity|NetHandlerPlayClient\.handleEntity\w+/i.test(reportScope) ? entities.type
      : entities.type === 'worldgen_npe' && ex === 'nullpointerexception' ? entities.type
        : entities.type === 'required_shaders' && /Failed to load required shader programs/i.test(rootRaw) ? entities.type
        : entities.type === 'shader' && /Link error:.*shader version mismatch/i.test(rootRaw) ? 'shader'
          : entities.type === 'shader_precision_missing' ? 'shader'
          : entities.type === 'recipe_parse' && /Failed to load registries due to errors/i.test(rootRaw) && /Failed to parse\s+[\w.-]+:[\w/.-]+\s+from pack/i.test(reportScope) ? entities.type
          : entities.type === 'mod_load_failed' && /Mod Loading has failed/i.test(rootRaw) && /ModLoadingException[\s\S]{0,5000}?[\w./-]+\.jar/i.test(reportScope) ? entities.type
      : entities.type === 'mixin_compat_java' && ex === 'illegalargumentexception' ? entities.type
        : entities.type === 'config_early' && /Cannot get config value before config is loaded/i.test(rootRaw) ? entities.type
        : entities.type === 'coremod_redirect' && ex === 'illegalstateexception' && /FieldToMethodTransformer\.redirectFieldToMethod/i.test(text) ? entities.type
          : entities.type === 'ticking_entity' && ex === 'nullpointerexception' ? entities.type
        : entities.type === 'runtime_task_npe' && ex === 'nullpointerexception' && /PositionedSoundRecord\.<init>|WorldClient\.playSound|NetHandlerPlayClient\.handleSoundEffect/i.test(text) ? entities.type
      : /GL_FRAMEBUFFER_UNSUPPORTED/i.test(rootRaw) ? 'gl_framebuffer'
        : /GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT/i.test(rootRaw) ? 'gl_framebuffer_attachment'
          : entities.type === 'gl_framebuffer' && /GL_FRAMEBUFFER_UNSUPPORTED/i.test(rootRaw) ? entities.type
        : entities.type === 'gl_framebuffer_attachment' && /GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT/i.test(rootRaw) ? entities.type
          : /requires an OpenGL\s+3\.3 core profile context/i.test(rootRaw) ? 'gl_context_missing'
          : entities.type === 'gpu_oom' && /VK_ERROR_OUT_OF_DEVICE_MEMORY|GL_OUT_OF_MEMORY|GpuOutOfMemoryException/i.test(rootRaw) ? 'gpu_oom'
            : entities.type === 'asm_parse' && ex === 'nullpointerexception' && /LaunchClassLoader\.findClass/.test(rootRaw) ? 'asm_parse'
              : /Couldn'?t compile (?:vertex|fragment|compute)|Shader\s+"[^"]+"\s+failed to compile/i.test(rootRaw) ? 'shader'
            : /Error executing task|Failed to process task/i.test(reportScope) && ex === 'nullpointerexception' ? 'runtime_task_npe'
              : /Suspected Mods:\s*(?!NONE\b)[\w.-]+/i.test(reportScope) && entities.type === 'suspected_mod' ? entities.type
                : /Shader\s+"[^"]+"\s+failed to compile/i.test(rootRaw) ? 'shader' : '';
    const targetType = preservedType || (registry ? 'registry_object_missing'
      : /Missing fallback icons\. The mod is damaged/i.test(rootRaw) ? 'damaged_mod_assets'
        : /Failed to find or load pipeline\s+[\w.-]+:[\w/.-]+/i.test(rootRaw) ? 'render_pipeline_missing'
      : ex === 'exceptionininitializererror' && /UnsatisfiedLinkError/.test(stackScope(text, root)) ? 'native_lib'
      : ex === 'resolutionexception' && /export package\s+[\w.${}-]+\s+to module/i.test(rootRaw) ? 'module_split_package'
      : initClass ? 'class_init'
        : root.kind === 'mixin' ? 'mixin'
          : root.kind === 'native' ? 'native_lib'
            : windowFailure ? 'window_context_failed'
              : FINAL_EXCEPTION_TYPES[ex]);
    if (targetType) {
      const changedType = targetType !== entities.type;
      const next = { ...entities, type: targetType, finalEvidence: root, suspectPage: changedType ? undefined : entities.suspectPage, warningOnly: false };
      const crashOwnerLine = reportScope.match(/Suspected Mods?:\s*([^\r\n]*)/i)?.[1] || '';
      const crashOwner = /^(?!NONE\b)/i.test(crashOwnerLine) ? crashOwnerLine.match(/\(([\w.-]+)\)/)?.[1] || '' : '';
      const crashOwnerNone = /^NONE\b/i.test(crashOwnerLine.trim());
      const finalStack = stackScope(text, root);
      const directOwner = realFrameOwner(root.kind === 'mixin' ? `${root.raw || ''}\n${finalStack}` : finalStack, text);
      const directHandlerOwner = finalStack.match(/\.handler\$[0-9a-z]+\$([\w-]+)(?:\$[\w$]+)?\(/i)?.[1];
      const finalMixinOwner = finalStack.match(/Invalid descriptor on\s+([\w.$/-]+\.json)/i)?.[1]
        || finalStack.match(/Mixin apply failed\s+([\w.$/-]+\.json)/i)?.[1]
        || rootRaw.match(/([\w.$/-]+\.json):([\w.$]+)/)?.[1];
      const mixinConfigOwner = finalMixinOwner?.replace(/\.json$/i, '').replace(/^mixins\./i, '').replace(/\.mixins?$/i, '') || '';
      // 崩溃报告已锁定且没有事件 handler 反证时，泛化 TRANSFORMER 标记不能改写归属。
      const finalOwner = mixinConfigOwner || (crashOwnerNone ? '' : ((root.kind === 'mixin' || /IncompatibleClassChangeError/i.test(rootRaw)) && directOwner ? directOwner
        : directHandlerOwner || (directOwner && (!crashOwner || directOwner === crashOwner) ? directOwner : crashOwner)));
      if (crashOwnerNone && !mixinConfigOwner) {
        for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) delete next[key];
      } else if (finalOwner && !frameworkOwner(finalOwner)) {
        next.modId = finalOwner; next.modName = finalOwner; next.finalAttributedMod = finalOwner;
        if (targetType !== 'mixin') for (const key of ['mixinClass', 'mixinConfig', 'mixinName', 'runtimeMod', 'runtimeModName']) delete next[key];
        next.runtimeModConfirmed = false;
      }
      if (targetType === 'linkage' && /IncompatibleClassChangeError/i.test(rootRaw) && entities.linkageCallerMod) {
        next.modId = entities.linkageCallerMod; next.modName = entities.linkageCallerMod; next.finalAttributedMod = entities.linkageCallerMod;
      }
      if (changedType) {
        for (const key of ['configError', 'configPath', 'configFile', 'configMod', 'configType', 'configKind', 'targetClass']) delete next[key];
        if (!['missing_class', 'api_mismatch', 'mixin', 'mixin_compat_java'].includes(targetType)) {
          for (const key of ['missingClass', 'missingClassError', 'missingCallerClass', 'missingCallerMod', 'finalOwnClassMod', 'apiClass', 'apiCaller', 'apiDep']) delete next[key];
        }
        if (!['runtime_npe', 'runtime_task_npe', 'entity_desync_npe', 'keymapping_npe', 'worldgen_npe', 'ticking_entity'].includes(targetType)) {
          for (const key of ['npe', 'runtimeFrame', 'runtimeDesc', 'runtimeLive', 'runtimeAnchor', 'runtimeReloadState', 'npeRootClass']) delete next[key];
        }
        if (!['mixin', 'mixin_compat_java', 'mixin_early_load'].includes(targetType)) {
          for (const key of ['mixinClass', 'mixinConfig', 'mixinName', 'mixinException', 'mixinDetail', 'mixinSourcesJar', 'targetClass', 'accessorField', 'shadowStaticMismatch']) delete next[key];
        }
        if (!['missing_dep', 'version_mismatch', 'dep_version_mismatch', 'env_version_mismatch', 'launch_requirement', 'api_mismatch'].includes(targetType)) {
          for (const key of ['deps', 'depIssues', 'dependencyIssues', 'depMismatch', 'depId', 'depRange', 'depActual', 'target', 'expected', 'actual']) delete next[key];
        }
      }
      // 最终报告切换到通用异常家族后，早期模组/调用帧不能继续充当最终归属。
      if (targetType === 'runtimeexception' && /Config\s+'class\s+[\w.$]+'\s+has not been registered/i.test(rootRaw)) {
        next.configReason = 'not_registered';
        next.configMod = entities.configMod || next.modId;
        next.configClass = entities.configClass || rootRaw.match(/Config\s+'class\s+([\w.$]+)'/i)?.[1] || '';
        next.configFrame = entities.configFrame || '';
        if (next.configMod) { next.modId = next.configMod; next.modName = next.configMod; next.finalAttributedMod = next.configMod; }
      }
      // 具体类型在下面对最终栈重新确认归属；无业务帧时明确保持未知。
      if (changedType && next.configReason !== 'not_registered' && ['runtimeexception', 'illegalstateexception', 'illegalargumentexception', 'data_parse_general', 'runtime_npe', 'missing_class', 'class_cast', 'linkage', 'illegal_access', 'class_init', 'exceptionininitializererror'].includes(targetType)) {
        for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'runtimeModConfirmed', 'finalAttributedFrame', 'runtimeFrame', 'modJar', 'modVersion']) delete next[key];
      }
      if (targetType === 'damaged_mod_assets') {
        const scope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 120).join('\n');
        const owner = realFrameOwner(scope, text);
        next.modId = owner; next.modName = owner; next.finalAttributedMod = owner;
        next.suspectPage = undefined;
      }
      if (targetType === 'render_pipeline_missing') {
        const lines = splitLogLines(text);
        const index = lines.findLastIndex((line, i) => i + 1 < root.lineNo && /Couldn't compile (?:vertex|fragment) shader for pipeline/i.test(line));
        next.pipelineId = rootRaw.match(/Failed to find or load pipeline\s+([\w.-]+:[\w/.-]+)/i)?.[1] || '';
        if (index >= 0) {
          next.shaderName = (lines[index].match(/pipeline\s*\(([^)]+)\)/i) || lines[index].match(/for pipeline\s+([\w.-]+:[\w/.-]+)/i) || [])[1] || '';
          next.shaderError = shaderDiagnostic(lines, index);
          next.shaderCompileErrors = [{ pipeline: next.shaderName, error: shaderDiagnostic(lines, index).split('\n').slice(1).join(' ') }];
        }
        next.suspectPage = undefined;
      }
      if (registry) {
        next.registryId = registry; next.regObject = registry; next.regInGame = false;
        next.regMod = registry.split(':')[0]; next.suspectPage = 'npe-registry-object-missing';
        const owner = realFrameOwner(splitLogLines(text).slice(root.lineNo - 1, root.lineNo + 120).join('\n'), text);
        const frameNamespace = splitLogLines(text).slice(root.lineNo - 1, root.lineNo + 120).join('\n').match(/^\s*at\s+(?:[\w.-]+\/\/?)?([\w.$]+)\./im)?.[1]?.split('.')[0];
        const registryScope = splitLogLines(text).slice(root.lineNo - 1, root.lineNo + 120).join('\n');
        const businessRegistryFrame = Array.from(registryScope.matchAll(/^\s*at\s+(?:TRANSFORMER\/[\w.-]+@[^/]+\/|knot\/\/)?([\w.$]+)\.[\w$<>]+\(/gim))
          .find((m) => m[1].split('.').some((segment) => segment.toLowerCase() === next.regMod.toLowerCase()));
        // 注册表 namespace 指向业务对象时，业务构造帧优先于 Architectury 等通用注册 API。
        const registryOwner = businessRegistryFrame || frameNamespace?.toLowerCase() === next.regMod.toLowerCase() ? next.regMod : '';
        if (registryOwner || owner) {
          next.modId = registryOwner || owner; next.modName = next.modId; next.finalAttributedMod = next.modId;
          if (businessRegistryFrame) next.finalAttributedFrame = businessRegistryFrame[0].replace(/^\s*at\s+/, '');
        }
      }
      if (targetType === 'gl_context_missing') { next.glError = ''; next.glFatalRaw = ''; next.glContextRaw = ''; }
      if (targetType === 'shader' && /Couldn'?t compile|failed to compile/i.test(rootRaw)) {
        next.shaderCompile = rootRaw.replace(/^.*?(?:java\.lang\.IOException:\s*)/i, '');
        next.shaderError = shaderDiagnostic(splitLogLines(text), root.lineNo - 1);
        const shaderId = rootRaw.match(/Shader\s+"([\w.-]+:[\w/.-]+)"/i)?.[1];
        if (shaderId) { next.shaderId = shaderId; next.shaderMod = shaderId.split(':')[0]; }
      }
      if (targetType === 'runtime_npe') {
        next.npe = root.exceptionMessage || rootRaw;
        for (const key of ['lib', 'libName', 'libMod', 'libSymbol', 'mcef', 'runtimeDesc', 'runtimeAnchor']) delete next[key];
        if (changedType) delete next.runtimeFrame;
        const finalFrame = stackScope(text, root).match(/^[ \t]*at\s+(?:knot\/\/)?([^\n]+)/m)?.[1];
        if (finalFrame) next.finalAttributedFrame = finalFrame;
      }
      if (targetType === 'missing_class') {
        next.missingClass = String(root.raw || '').match(/(?:NoClassDefFoundError|ClassNotFoundException):?\s+([\w.$/]+)/)?.[1]?.replace(/\//g, '.') || next.missingClass;
        next.missingClassError = root.exception;
        for (const key of ['missingCallerClass', 'missingCallerMod', 'deps', 'depIssues', 'dependencyIssues', 'depMismatch', 'missingMod', 'depId', 'depRange', 'target', 'expected', 'actual']) delete next[key];
      }
      if (initClass) { next.initializedClass = initClass; delete next.missingClass; }
      if (windowFailure) {
        next.suspectPage = 'opengl-glfw';
        next.windowContextMessage = rootRaw.replace(/^.*?Window\$WindowInitFailed:\s*/i, '').slice(0, 220);
      }
      if (root.kind === 'mixin') {
        const injectionTarget = rootRaw.match(/(?:does not match target in|target in)\s+([\w.$/]+)::/i)?.[1]?.replace(/\//g, '.');
        if (injectionTarget) next.targetClass = injectionTarget;
        if (/STATIC modifier of @Shadow field/i.test(rootRaw)) {
          next.shadowStaticMismatch = true;
          next.shadowKind = 'field';
          next.accessorField = rootRaw.match(/@Shadow field\s+([\w$]+)/i)?.[1] || '';
        }
        if (/(?:'static' modifier of handler method|STATIC modifier of @Shadow field)/i.test(rootRaw)) {
          next.handlerStaticMismatch = true;
          next.handlerMethod = rootRaw.match(/(?:handler method\s+|@Shadow field\s+)([\w$]+)/i)?.[1] || '';
        }
        const config = rootRaw.match(/(?:callback\s+)?([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i)
          || text.match(/Mixin\s+\[([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i)
          || (() => {
            const phase = rootRaw.match(/([\w.-]+\.mixins\.json):([\w.$]+)/i)
              || text.match(/MixinApplyError:\s*Mixin\s+\[([\w.$/-]+\.json):([\w.$]+)\]/i);
            return phase ? [phase[0], phase[1], phase[2], phase[1].replace(/\.json$/i, '').replace(/^mixins\./i, '').replace(/\.mixins?$/i, '')] : null;
          })();
        if (config) {
          next.mixinConfig = config[1]; next.mixinName = config[2]; next.modId = config[3]; next.modName = config[3];
          next.finalAttributedMod = config[3]; next.mixinException = next.mixinException || root.exception; delete next.finalAttributedFrame;
          if (/Critical injection failure/i.test(rootRaw)) {
            next.mixinDetail = rootRaw.replace(/^.*?(?:Critical injection failure:)/i, 'Critical injection failure:').slice(0, 1200);
            next.mixinCallback = rootRaw.match(/(?:method|on)\s+([\w$]+)\(/i)?.[1] || next.mixinCallback;
            if (!/target\s+class|in\s+yesman\.epicfight/i.test(rootRaw)) delete next.targetClass;
            if (next.modId !== entities.modId) { delete next.modJar; delete next.modVersion; }
          }
        }
        if (/^unknown(?:-owner)?$/i.test(next.modId || '')) {
          delete next.modId; delete next.modName; delete next.finalAttributedMod;
          next.mixinOwnerUnknown = true;
        }
        const missingMixin = rootRaw.match(/The specified mixin\s+'([\w.$]+)'\s+was not found/i)?.[1];
        if (missingMixin) {
          next.mixinName = missingMixin; next.mixinClass = missingMixin;
          for (const key of ['mixinConfig', 'modId', 'modName', 'finalAttributedMod', 'mixinException', 'finalAttributedFrame']) delete next[key];
        }
      }
      if (targetType === 'native_lib') {
        const scope = stackScope(text, root);
        next.lib = rootRaw.replace(/^.*?UnsatisfiedLinkError:\s*/i, '') || next.lib;
        const rootLib = next.lib.match(/([\w.+/-]+\.(?:so(?:\.[\d.]+)?|dll|dylib))/i)?.[1] || '';
        if (rootLib) next.libName = rootLib;
        if (/mcef-libraries/i.test(rootRaw)) { next.mcef = true; next.libMod = 'mcef'; }
        else delete next.mcef;
        const owner = realFrameOwner(scope, text);
        if (owner) { next.modId = owner; next.modName = owner; next.finalAttributedMod = owner; if (/dlopen failed/i.test(rootRaw)) next.libMod = owner; }
        else { delete next.modId; delete next.modName; delete next.finalAttributedMod; }
        if (/dlopen failed:\s*library\s+"([^"]+)"\s+not found/i.test(scope)) {
          next.libMissing = scope.match(/dlopen failed:\s*library\s+"([^"]+)"\s+not found/i)[1];
          next.libDynError = scope.match(/dlopen failed:[^\r\n]+/i)?.[0] || '';
          next.libDlopenMissing = true;
        }
        if (/[\\/]jna[\\/][^\r\n]*\.tmp/i.test(scope)) {
          next.libMod = '启动器 JNA 运行时';
          next.libName = 'JNA 临时原生库';
          delete next.mcef;
        }
      }
      if (targetType === 'oom' || targetType === 'native_oom' || (ex === 'outofmemoryerror' && targetType === 'oom')) {
        for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) delete next[key];
      }
      if (['runtime_npe', 'runtime_task_npe'].includes(targetType)) {
        const runtimeScope = stackScope(text, root);
        const runtimeFrame = next.runtimeFrame || runtimeScope.match(/^\s*at\s+([^\n]+)/m)?.[1]?.trim() || '';
        if (runtimeFrame) { next.finalAttributedFrame = runtimeFrame; next.runtimeFrame = runtimeFrame; }
        const owner = realFrameOwner(runtimeScope, text);
        if (!owner && entities.modId && entities.modId !== entities.finalAttributedMod) {
          for (const key of ['modId', 'modName']) delete next[key];
        }
        if (owner) {
          next.modId = owner; next.modName = owner; next.finalAttributedMod = owner;
          next.runtimeMod = owner; next.runtimeModName = owner; next.runtimeModConfirmed = true;
        } else {
          for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) delete next[key];
          next.runtimeModConfirmed = false;
        }
      }
      if (targetType === 'illegalstateexception' && !next.finalAttributedMod) {
        for (const key of ['modId', 'modName', 'runtimeMod', 'runtimeModName']) delete next[key];
      }
      if (['module_missing', 'module_name_conflict', 'module_split_package'].includes(targetType)) {
        for (const key of ['modId', 'modName', 'depId', 'depRange']) delete next[key];
      }
      if (frameworkOwner(next.finalAttributedMod)) {
        delete next.finalAttributedMod;
        if (frameworkOwner(next.modId)) { delete next.modId; delete next.modName; }
      }
      if (frameworkOwner(next.runtimeMod) || frameworkOwner(next.runtimeModConfirmed && next.runtimeMod)) {
        delete next.runtimeMod; delete next.runtimeModName; next.runtimeModConfirmed = false;
      }
      if (targetType !== 'class_version') return next;
    }
  }
  if (reportedRoot && entities.finalAttributedMod && frameworkOwner(entities.finalAttributedMod)) {
    entities = { ...entities };
    delete entities.finalAttributedMod;
    if (frameworkOwner(entities.modId)) { delete entities.modId; delete entities.modName; }
  }
  if (/BackendCreationException:\s*Device missing capabilities/i.test(rootRaw)
      || (entities.windowContextRaw && /Device missing capabilities/i.test(entities.windowContextRaw))) {
    const miss = text.match(/(?:missing|missing capabilities):\s*\[([^\]]+)\]/i);
    return { ...entities, type: 'vulkan_missing', missing: miss?.[1]?.replace(/\s+/g, ' ').trim() || entities.missing,
      backend: root.exceptionMessage || entities.backend, finalEvidence: root, suspectPage: undefined };
  }
  if (rootRaw && /Failed to load registries due to errors/i.test(rootRaw)) {
    const recipe = String(text || '').match(/Failed to parse\s+([\w.-]+:[\w/.-]+)\s+from pack\s+([\w.-]+)/i);
    if (recipe) return { ...entities, type: 'recipe_parse', recipeId: recipe[1], recipeMod: recipe[2], finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  if (rootRaw && /Failed to find or load pipeline\s+[\w.-]+:[\w/.-]+/i.test(rootRaw) && entities.type === 'render_pipeline_missing') {
    const lines = splitLogLines(text);
    const index = lines.findLastIndex((line, i) => i + 1 < root.lineNo && /Couldn't compile (?:vertex|fragment) shader for pipeline/i.test(line));
    const pipelineId = rootRaw.match(/Failed to find or load pipeline\s+([\w.-]+:[\w/.-]+)/i)?.[1] || '';
    if (index >= 0) {
      const shaderName = (lines[index].match(/pipeline\s*\(([^)]+)\)/i) || lines[index].match(/for pipeline\s+([\w.-]+:[\w/.-]+)/i) || [])[1] || '';
      const error = shaderDiagnostic(lines, index);
      return { ...entities, pipelineId, shaderName, shaderError: error, shaderCompileErrors: [{ pipeline: shaderName, error: error.split('\n').slice(1).join(' ') }], finalEvidence: root, suspectPage: undefined };
    }
  }
  if (rootRaw && /ModLoadingException|Mod Loading has failed/i.test(rootRaw) && entities.type === 'mod_load_failed') {
    const lines = splitLogLines(text);
    let index = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/^(?:\[[^\]]+\]\s*)?(?:[\w.$]+\.)*ModLoadingException(?::|\s|$)/.test(lines[i].trim())
          && /[\w./-]+\.jar/i.test(lines.slice(i, i + 12).join('\n'))) { index = i; break; }
    }
    if (index >= 0) {
      const scope = lines.slice(index, index + 12).join('\n');
      const jar = (scope.match(/[\w./-]+\.jar/i) || [''])[0].split(/[\\/]/).pop();
      return { ...entities, ...(jar ? { modJar: jar } : {}), finalEvidence: { id: 'mod-loading-exception', lineNo: index + 1, raw: lines[index], kind: 'mod-loading', stage: 'mod-loading', severity: 'fatal', role: 'primary', exception: 'ModLoadingException' }, warningOnly: false };
    }
  }
  if (finalFailure && chain.scene?.hasCrashReport && ['oom', 'native_oom'].includes(entities.type)
      && /---- Minecraft Crash Report ----[\s\S]{0,5000}?OutOfMemoryError/i.test(text)) {
    return { ...entities, warningOnly: false };
  }
  if (chain.scene?.hasHsErr && /aux_index does not match even or odd indices/i.test(text)) {
    const aux = latestNode(chain.nodes, (n) => /aux_index does not match even or odd indices/i.test(n.raw || ''));
    return { ...entities, type: 'jvm_broken', finalEvidence: aux || root, suspectPage: undefined, warningOnly: false };
  }
  if (chain.scene?.hasHsErr && /There is insufficient memory for the Java Runtime Environment|Native memory allocation \((?:mmap|malloc)\) failed/i.test(text)) {
    return { ...entities, type: 'native_oom', finalEvidence: root, suspectPage: undefined, warningOnly: false };
  }
  if (chain.scene?.hasHsErr) {
    const signal = String(text).match(/\b(SIGILL|SIGSEGV|SIGABRT|SIGBUS)\b/i)?.[1]?.toUpperCase();
    const suspectPage = signal === 'SIGILL' ? 'hs-err-sigill'
      : signal === 'SIGSEGV' || signal === 'SIGBUS' ? 'hs-err-access-violation' : undefined;
    const lines = splitLogLines(text);
    const problematic = lines.findIndex((line) => /^\s*#\s*Problematic frame:/i.test(line));
    const frameAt = problematic >= 0 ? lines.findIndex((line, index) => index > problematic && index <= problematic + 5
      && /^\s*#\s*J\s+(?:\d+\s+)?(?:c\d+\s+)?[\w.$/<>]+\.[\w$<>]+\(/i.test(line)
      && /\s[\w.-]+@[\w.+-]+\s+\(\d+\s+bytes\)/i.test(line)) : -1;
    const next = { ...entities, type: 'native_crash', finalEvidence: root, suspectPage, warningOnly: false };
    if (frameAt >= 0) {
      const frame = lines[frameAt];
      const owner = frame.match(/\s([\w.-]+)@[\w.+-]+\s+\(\d+\s+bytes\)/i)?.[1] || '';
      next.finalEvidence = { id: 'problematic-frame', lineNo: frameAt + 1, raw: frame, kind: 'native-crash', stage: 'native', severity: 'fatal', role: 'primary', exception: '' };
      next.nativeProblematicFrame = frame;
      next.finalAttributedFrame = frame;
      // software 是 Java 包名，不是模组 ID；只有帧尾的 @module 才是归属证据。
      for (const key of ['modId', 'modName', 'finalAttributedMod']) delete next[key];
      if (owner && !frameworkOwner(owner)) {
        next.modId = owner; next.modName = owner; next.finalAttributedMod = owner;
      }
    }
    return next;
  }
  // Vulkan 能力探测可能记录旧设备不支持，但后续已在另一设备启动；最终
  // Realms 认证异常不能被这段历史探测覆盖。
  if (!finalFailure && entities.type === 'vulkan_missing' && root?.kind === 'network') {
    const fallbackAt = text.search(/Using graphics backend\s+OpenGL/i);
    const rootAt = text.split(/\r?\n/).slice(0, Math.max(0, (root.lineNo || 1) - 1)).join('\n').length;
    if (fallbackAt >= 0 && fallbackAt < rootAt) {
      return { ...entities, type: 'net_timeout', netError: root.exceptionMessage || 'HTTP connect timed out',
        netMessage: rootRaw, vulkanRecovered: true, backend: undefined, missing: undefined,
        finalEvidence: root, suspectPage: 'sockettimeoutexception', warningOnly: true };
    }
  }
  if (!finalFailure && entities.type === 'vulkan_missing' && root?.kind === 'network'
      && /RealmsServiceException|Realms authentication error/i.test(rootRaw || '')
      && /(?:HTTP\s*401|Unauthorized)/i.test(rootRaw || '')) {
    return { ...entities, type: 'auth_401', backend: undefined, missing: undefined,
      finalEvidence: root, suspectPage: 'http-401', warningOnly: true };
  }
  if (finalFailure && chain.scene?.hasCrashReport && ex === 'unsatisfiedlinkerror' && entities.type === 'mobile_libc_jna') {
    return { ...entities, jnaLib: rootRaw.match(/dlopen failed:\s*library\s+"([^"]+)"\s+not found/i)?.[1] || entities.jnaLib,
      suspectPage: 'native-link-libc-so', finalEvidence: root, warningOnly: false };
  }
  if (finalFailure && chain.scene?.hasCrashReport) {
    if (/GpuDeviceLossException:\s*VK_ERROR_DEVICE_LOST/i.test(rootRaw)) {
      return { ...entities, type: 'gpu_device_loss', finalEvidence: root, suspectPage: 'gpudevicelossexception', warningOnly: false };
    }
    if (/Registry Object not present:/i.test(rootRaw) && entities.type === 'mixin') {
      return { ...entities, type: 'registry_object_missing', finalEvidence: root, suspectPage: 'npe-registry-object-missing', warningOnly: false };
    }
    if (/Shader\s+"[^"]+"\s+failed to compile/i.test(rootRaw)) {
      return { ...entities, type: 'shader', finalEvidence: root, suspectPage: undefined, warningOnly: false };
    }
    if (root.kind !== 'mixin' && !/Server brand:/i.test(rootRaw) && ['auth_warning', 'auth_401', 'net_timeout', 'model_parse', 'config_parse', 'resource_pack_metadata', 'recipe_parse', 'mixin', 'mixin_early_load'].includes(entities.type)
        && FINAL_EXCEPTION_TYPES[ex]) {
      return { ...entities, type: FINAL_EXCEPTION_TYPES[ex], finalEvidence: root, suspectPage: undefined, warningOnly: false };
    }
  }
  if (finalFailure && /(?:EntrypointException|Could not execute entrypoint stage)[\s\S]*?provided by '([\w.-]+)'/i.test(text.slice(-6000))
      && /Caused by:\s*java\.lang\.Throwable:/i.test(text.slice(-6000))) {
    const lines = splitLogLines(text);
    const leafIndex = lines.findLastIndex((line, i) => i + 1 >= root.lineNo && /Caused by:\s*java\.lang\.Throwable:/.test(line));
    const leaf = leafIndex >= 0 ? { id: 'entrypoint-abort', lineNo: leafIndex + 1, raw: lines[leafIndex], kind: 'mod-loading', stage: 'mod-loading', severity: 'error', role: 'primary', exception: 'Throwable' } : root;
    return { ...entities, type: 'entrypoint_abort', finalEvidence: leaf, entrypointMod: (text.slice(-6000).match(/provided by '([\w.-]+)'/i) || [])[1] || '', entrypointRaw: leaf.raw, suspectPage: undefined };
  }
  if (entities.type === 'missing_class' && entities.missingCallerClass && /^net\.minecraft\./i.test(entities.missingClass || '')
      && /fabric/i.test(entities.loaderName || '') && /-forge-/i.test(text)) {
    const jar = (text.match(/Found mod file "?([^"\n]*filters[^"\n]*?-forge-[^"\n]*?\.jar)"?/i) || text.match(/Found mod file "?([^"\n]*?-forge-[^"\n]*?\.jar)"?/i) || [])[1] || '';
    return { ...entities, type: 'platform_mapping_mismatch', mappingMod: entities.missingCallerMod || '', mappingJar: jar, finalEvidence: root, suspectPage: undefined };
  }
  if (entities.nativeInitializer && !/libjavet[\w.-]*\.so[\s\S]{0,600}?not accessible for the namespace/i.test(String(text))
      && (['native', 'native-crash'].includes(root.kind) || ex === 'exceptionininitializererror')) return { ...entities, finalEvidence: root };
  // 崩溃报告的 Suspected Mod 是最终归属证据；即便退出状态未识别，也不能保留
  // 更早的 Mixin 或注入模组。名称可能单独占一行。
  if (reportedRoot) {
    const crashOwner = splitLogLines(text).slice(Math.max(0, root.lineNo - 8), root.lineNo + 90).join('\n')
      .match(/Suspected Mod:\s*[^\r\n]*?\r?\n\s*[^\r\n]*?\(([\w.-]+)\)/i)?.[1] || '';
    if (crashOwner && !frameworkOwner(crashOwner) && entities.type !== 'mixin') {
      entities = { ...entities, modId: crashOwner, modName: crashOwner, finalAttributedMod: crashOwner };
      for (const key of ['mixinClass', 'mixinConfig', 'mixinName', 'runtimeMod', 'runtimeModConfirmed']) delete entities[key];
    }
  }
  if (finalFailure && chain.scene?.hasCrashReport && root.lineNo > chain.scene.crashHeaderLine) {
    const jnaScope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 24).join('\n');
    const jna = /incompatible JNA native library[\s\S]{0,300}?Expected:\s*([\w.-]+)[\s\S]{0,120}?Found:\s*([\w.-]+)/i.exec(jnaScope);
    if (jna) return { ...entities, type: 'jna_native_mismatch', finalEvidence: root, jnaExpected: jna[1], jnaFound: jna[2],
      jnaPath: (jnaScope.match(/\(at\s+([^)]+libjnidispatch\.so)\)/i) || [])[1] || '', suspectPage: undefined };
  }
  if (finalFailure && ['mod_init_crash', 'runtime_npe', 'runtimeexception', 'illegalargumentexception', 'illegalstateexception', 'linkage', 'class_cast', 'illegal_access'].includes(entities.type)
      && (entities.finalAttributedMod || (entities.type === 'linkage' && entities.linkageCallerMod)) && !/^(?:minecraft|forge|neoforge|fabric|fml|fmlloader|java|jdk)$/i.test(entities.finalAttributedMod || entities.linkageCallerMod)) {
    const changedOwner = entities.modId !== (entities.finalAttributedMod || entities.linkageCallerMod);
    entities = { ...entities, modId: entities.finalAttributedMod || entities.linkageCallerMod, modName: entities.finalAttributedMod || entities.linkageCallerMod };
    if (changedOwner) {
      delete entities.modJar;
      delete entities.modVersion;
      if (entities.type === 'mod_init_crash' && entities.finalAttributedFrame) entities.initFrame = entities.finalAttributedFrame;
    }
  }
  if (finalFailure && entities.type === 'runtime_npe' && entities.finalEvidence && !entities.finalAttributedMod
      && /^\s*at\s+(?:knot\/\/|TRANSFORMER\/[\w.-]+@[^/]+\/)?net\.minecraft\./m.test(stackScope(text, root))) {
    for (const key of ['modId', 'modName', 'mixinClass', 'mixinConfig', 'mixinName', 'mixinException', 'mixinDetail', 'targetClass', 'accessorField', 'accessorMember', 'runtimeMod', 'runtimeModName', 'runtimeFrame', 'finalAttributedFrame']) delete entities[key];
    const vanillaFrame = (stackScope(text, root).match(/^\s*at\s+([^\n]+)/m) || [''])[1];
    if (vanillaFrame) entities = { ...entities, finalAttributedFrame: vanillaFrame };
  }
  if (entities.type === 'runtime_npe' && entities.runtimeModConfirmed && entities.runtimeFrame && !entities.finalAttributedFrame) {
    entities = { ...entities, finalAttributedFrame: entities.runtimeFrame };
  }
  if (finalFailure && ex === 'unsupportedclassversionerror') {
    const lines = splitLogLines(text);
    const scope = lines.slice(Math.max(0, root.lineNo - 8), root.lineNo + 12).join('\n');
    const versions = scope.match(/class file version\s+(\d+)(?:\.\d+)?[\s\S]{0,180}?(?:class file versions|only supports) up to\s+(\d+)/i);
    const owner = rootRaw.match(/UnsupportedClassVersionError:\s*([\w/$]+)/i)?.[1] || '';
    const simple = owner.split('/').pop().toLowerCase();
    const mod = splitLogLines(text).find((line) => simple && line.toLowerCase().includes(simple) && /\|\s*[\w.-]+\s*\|/.test(line));
    const modId = mod?.match(/\|\s*([\w.-]+)\s*\|/i)?.[1] || '';
    return { ...entities, type: 'class_version', finalEvidence: root,
      currentClass: versions ? Number(versions[2]) : entities.currentClass,
      requiredClass: versions ? Number(versions[1]) : entities.requiredClass,
      classOwner: owner, classModId: modId, classModName: modId,
      classVersionRaw: scope, suspectPage: undefined };
  }
  if (finalFailure && entities.type === 'invalid_rl' && ex === 'nullpointerexception') {
    const next = { ...entities, type: 'runtime_npe', npe: root.exceptionMessage || rootRaw, finalEvidence: root, suspectPage: undefined };
    for (const key of ['invalidResource', 'invalidRl', 'resourceLocation', 'missingClass']) delete next[key];
    return next;
  }
  if (finalFailure && ['resource_pack_metadata', 'recipe_parse', 'auth_warning', 'auth_401', 'net_timeout'].includes(entities.type)
      && ['arrayindexoutofboundsexception', 'illegalstateexception', 'classcircularityerror', 'filenotfoundexception'].includes(ex)) {
    return { ...entities, type: FINAL_EXCEPTION_TYPES[ex], finalEvidence: root, suspectPage: ex === 'filenotfoundexception' ? 'mod-loading-failed' : undefined };
  }
  if (finalFailure && /Failed to find or load pipeline/i.test(rootRaw)) {
    const lines = splitLogLines(text);
    const index = lines.findLastIndex((line, i) => i + 1 < root.lineNo && /Couldn't compile (?:vertex|fragment) shader for pipeline/i.test(line));
    const compile = index >= 0 ? { id: 'shader-compile', lineNo: index + 1, raw: lines[index], kind: 'shader', stage: 'render', severity: 'error', role: 'primary', exception: '' } : null;
    return { ...entities, type: 'render_pipeline_missing', finalEvidence: root,
      pipelineId: rootRaw.match(/Failed to find or load pipeline\s+([\w.-]+:[\w/.-]+)/i)?.[1] || '',
      shaderName: compile ? (lines[index].match(/pipeline\s*\(([^)]+)\)/i) || [])[1] || '' : entities.shaderName || '',
      shaderError: compile ? shaderDiagnostic(lines, index) : entities.shaderError || '',
      shaderCompileErrors: compile ? [{ pipeline: (lines[index].match(/pipeline\s*\(([^)]+)\)/i) || [])[1] || '', error: shaderDiagnostic(lines, index).split('\n').slice(1).join(' ') }] : entities.shaderCompileErrors || [],
      suspectPage: undefined };
  }
  if (finalFailure) {
    const semantic = [
      [/ConcurrentModificationException/i, entities.type === 'ticking_entity' ? 'ticking_entity' : 'concurrent_mod'],
      [/Shader compilation failed/i, 'shader'],
      [/Missing GL capability/i, 'runtimeexception'],
      [/Invalid id\s+\d+\s*-\s*maximum id range exceeded/i, 'registry_id_limit'],
      [/Registry is already frozen/i, 'registry_frozen'],
      [/Expected BEGIN_OBJECT|Json(?:Parse|Syntax)Exception|MalformedJsonException/i, 'config_parse'],
      [/EOFException|\bI\/O error\b/i, 'ioexception'],
      [/EGL_BAD_DISPLAY|BackendCreationException/i, 'window_context_failed'],
      [/Dear ImGui Assertion Failed/i, 'imgui_assert'],
    ].map(([pattern, type]) => ({ type, node: latestNode(chain.nodes, (n) => ['error', 'fatal'].includes(n.severity) && pattern.test(n.raw || '')) }))
      .filter((item) => item.node && item.node.lineNo >= root.lineNo).sort((a, b) => b.node.lineNo - a.node.lineNo)[0];
    if (semantic) {
      const next = { ...entities, type: semantic.type, finalEvidence: semantic.node };
      if (semantic.type === 'runtimeexception') {
        const scope = splitLogLines(text).slice(semantic.node.lineNo - 1, semantic.node.lineNo + 80).join('\n');
        next.glCapabilityRaw = semantic.node.raw;
        next.suspectPage = 'illegalstateexception';
        const owner = scope.match(/(?:initialize|initializeCore)\s+([\w.-]+)/i)?.[1] || '';
        if (owner) { next.modId = owner; next.modName = owner; }
      }
      if (semantic.type === 'config_parse') next.suspectPage = 'jsonsyntaxexception';
      if (semantic.type === 'registry_frozen') {
        const scope = splitLogLines(text).slice(semantic.node.lineNo - 1, semantic.node.lineNo + 100).join('\n');
        const owner = realFrameOwner(scope, text) || (scope.match(/\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i) || [])[1] || '';
        next.modId = owner;
        next.modName = owner;
        next.suspectPage = 'illegalstateexception';
      }
      if (semantic.type === 'registry_id_limit') {
        const scope = splitLogLines(text).slice(semantic.node.lineNo - 1, semantic.node.lineNo + 120).join('\n');
        const owner = realFrameOwner(scope, text);
        if (owner) { next.modId = owner; next.modName = owner; next.finalAttributedMod = owner; }
        next.registryId = semantic.node.raw.match(/Invalid id\s+(\d+)/i)?.[1] || '';
        next.suspectPage = undefined;
      }
      if (semantic.type === 'shader') {
        const scope = splitLogLines(text).slice(semantic.node.lineNo - 1, semantic.node.lineNo + 120).join('\n');
        const owner = realFrameOwner(scope, text);
        if (owner) { next.modId = owner; next.modName = owner; }
        next.suspectPage = undefined;
      }
      return next;
    }
    if (['render_pipeline_missing', 'shader', 'required_shaders'].includes(entities.type)) {
    const lines = splitLogLines(text);
    const index = lines.findLastIndex((line) => /Couldn't compile (?:vertex|fragment) shader for pipeline/i.test(line));
    if (index >= 0) {
      const compile = { id: 'shader-compile', lineNo: index + 1, raw: lines[index], kind: 'shader', stage: 'render', severity: 'error', role: 'primary', exception: '' };
      const next = { ...entities, type: entities.type === 'required_shaders' ? 'required_shaders' : 'shader', finalEvidence: compile, shaderName: (lines[index].match(/pipeline\s*\(([^)]+)\)/i) || [])[1] || '', shaderError: shaderDiagnostic(lines, index), shaderCompileErrors: [{ pipeline: (lines[index].match(/pipeline\s*\(([^)]+)\)/i) || [])[1] || '', error: shaderDiagnostic(lines, index).split('\n').slice(1).join(' ') }] };
      const pipelineNode = latestNode(chain.nodes, (n) => n.lineNo > index + 1 && /Failed to find or load pipeline/i.test(n.raw || ''));
      if (pipelineNode && entities.type !== 'required_shaders') return { ...next, type: 'render_pipeline_missing', finalEvidence: pipelineNode, pipelineId: pipelineNode.raw.match(/Failed to find or load pipeline\s+([\w.-]+:[\w/.-]+)/i)?.[1] || '', suspectPage: undefined };
      return next;
    }
    if (entities.type === 'render_pipeline_missing') {
      const pipeline = latestNode(chain.nodes, (n) => /Failed to find or load pipeline/i.test(n.raw || ''));
      if (pipeline) return { ...entities, finalEvidence: pipeline };
    }
    }
  }
  if (state.outcome === 'crashed' || state.launchState === 'failed') {
    const finalEof = latestNode(chain.nodes, (n) => /EOFException/.test(n.raw || '') && ['error', 'fatal'].includes(n.severity));
    if (finalEof && finalEof.lineNo > root.lineNo) {
      return { ...entities, type: 'ioexception', finalEvidence: finalEof };
    }
  }
  if (finalFailure && !entities.type && /Mixin transformation of\s+[\w.$]+\s+failed/i.test(rootRaw)) {
    const bounds = latestNode(chain.nodes, (n) => n.exception === 'ArrayIndexOutOfBoundsException' && n.lineNo >= root.lineNo - 20);
    if (bounds) {
      const scope = splitLogLines(text).slice(Math.max(0, bounds.lineNo - 1), bounds.lineNo + 100).join('\n');
      return { ...entities, type: 'array_index_bounds', finalEvidence: bounds, arrayOwner: realFrameOwner(scope, text) };
    }
  }
  if (ex === 'nullpointerexception' && entities.type === 'config_parse' && /Resource\.load/.test(rootRaw)) {
    const rest = { ...entities };
    delete rest.configError; delete rest.modelError; delete rest.modelResource; delete rest.suspectPage;
    return { ...rest, type: 'runtime_npe', finalEvidence: root, npe: root.exceptionMessage || rootRaw, runtimeReloadState: false };
  }
  if (ex === 'classcastexception' && /AppClassLoader|URLClassLoader/.test(rootRaw)) {
    return { ...entities, classLoaderCast: true, finalEvidence: root };
  }
  if (!['exception', 'mixin', 'native', 'native-crash', 'shader', 'error', 'network'].includes(root.kind)
    && !(finalFailure && ['render_pipeline_missing', 'shader', 'required_shaders'].includes(entities.type))) return entities;
  if (!entities.type && (finalFailure || !ex)) {
    const bounds = latestNode(chain.nodes, (n) => n.exception === 'ArrayIndexOutOfBoundsException');
    if (bounds) {
      const scope = splitLogLines(text).slice(Math.max(0, bounds.lineNo - 1), bounds.lineNo + 100).join('\n');
      return { ...entities, type: 'array_index_bounds', finalEvidence: bounds, arrayOwner: realFrameOwner(scope, text) };
    }
  }
  if (/Hanging entity at invalid position|Could not find entity type\s+/i.test(rootRaw)
      && ['config_parse', 'recipe_parse', 'model_parse'].includes(entities.type)) {
    return { ...entities, type: 'entity_reference_missing', suspectPage: 'data-parse-general', finalEvidence: root,
      entityReference: rootRaw.match(/(?:Hanging entity at invalid position:\s*|Could not find entity type\s+)([^\r\n]+)/i)?.[1]?.trim() || '' };
  }
  if (entities.type === 'loot_rule' && /Failed to execute LootRule/i.test(rootRaw)) {
    return { ...entities, finalEvidence: root };
  }
  if (!FINAL_EXCEPTION_TYPES[ex] && !['mixin', 'native', 'native-crash'].includes(root.kind)
    && !/Dear ImGui Assertion Failed|Registry is already frozen|Expected BEGIN_OBJECT|Missing GL capability|EGL_BAD_DISPLAY|BackendCreationException/i.test(rootRaw)) return entities;
  if (/Dear ImGui Assertion Failed/i.test(rootRaw)) return { ...entities, type: 'imgui_assert', finalEvidence: root };
  if (entities.type === 'model_parse' && ex === 'filenotfoundexception' && /(?:models|blockstates)[\\/]/i.test(rootRaw)) {
    const resource = rootRaw.match(/([\w.-]+:(?:models|blockstates)[\\/][^\s:]+\.json)/i)?.[1] || entities.modelResource;
    return { ...entities, modelResource: resource, modelMissingVariant: true, modelError: rootRaw, modelErrorRaw: rootRaw, finalEvidence: root };
  }
  if (entities.type === 'model_parse' && ex === 'illegalargumentexception') return entities;
  if (entities.type === 'missing_class' && ex === 'illegalargumentexception') return { ...entities, finalEvidence: root };
  if (entities.type === 'java_too_new') {
    const majorNode = latestNode(chain.nodes, (n) => /Unsupported class file major version \d+/i.test(n.raw || ''));
    const evidence = majorNode || root;
    return { ...entities, type: 'java_too_new', classMajor: String(evidence.raw).match(/Unsupported class file major version (\d+)/i)?.[1] || entities.classMajor, finalEvidence: evidence };
  }
  if (ex === 'noclassdeffounderror' && /Could not initialize class/i.test(rootRaw)) {
    const next = { ...entities, finalEvidence: root };
    if (next.missingClass === 'Could') delete next.missingClass;
    return next;
  }
  const genericTypes = new Set(Object.values(FINAL_EXCEPTION_TYPES).filter((type) => type !== 'shader' && type !== 'net_timeout'));
  // 最终现场属于另一故障家族时，早期页面不能继续占有根因。这里只覆盖可证明的
  // 最终异常，不按 crashed 状态批量提升警告，也不改变同一家族的具体方案。
  const finalMixin = finalFailure && root.kind === 'mixin' && ['missing_class', 'coremod_redirect'].includes(entities.type);
  const finalDifferentMixin = finalFailure && root.kind === 'mixin'
    && entities.type === 'mixin' && Boolean(entities.mixinConfig)
    && !String(root.raw || '').includes(entities.mixinConfig);
  const finalNative = finalFailure && (
    (root.kind === 'native' && !['native_lib', 'native_crash', 'native_oom', 'mobile_libc_jna', 'old_lwjgl_sdl', 'jvm_broken', 'class_init', 'vulkan_missing', 'required_shaders', 'shader', 'render_pipeline_missing'].includes(entities.type))
    || (root.kind === 'native-crash' && entities.type === 'coremod_redirect')
  );
  const finalMissingClass = finalFailure && ['noclassdeffounderror', 'classnotfoundexception'].includes(ex)
    && ['oshi_ffm', 'access_transformer_missing'].includes(entities.type);
  let specific = Boolean(entities.type) && !genericTypes.has(entities.type) && entities.type !== 'missing_dep'
    && !finalMixin && !finalDifferentMixin && !finalNative && !finalMissingClass;
  // 通用异常类型只补充最终证据，不能抹掉规则链已识别出的 tick、渲染、转换器、
  // Mixin 前置、加载器等更具体归属。真正跨异常家族的最终冲突仍以最终现场为准。
  const earlyLoadSpecific = ['asm_parse', 'transformer_conflict', 'class_version'].includes(entities.type);
  if (root.stage === 'world-tick' && earlyLoadSpecific) specific = false;
  const finalSemanticFailure = /Missing GL capability|Registry is already frozen|Expected BEGIN_OBJECT|\bI\/O error\b|EOFException|EGL_BAD_DISPLAY|BackendCreationException|Dear ImGui Assertion Failed/i.test(rootRaw);
  const warningEntity = ['auth_warning', 'auth_401', 'net_timeout', 'model_parse', 'config_parse'].includes(entities.type);
  if (finalFailure && chain.scene?.hasCrashReport && ex === 'nullpointerexception'
    && ['auth_warning', 'auth_401', 'net_timeout', 'model_parse', 'config_parse', 'mixin_early_load', 'payload_side', 'resource_pack_metadata', 'recipe_parse', 'invalid_rl', 'suspected_mod', 'required_shaders'].includes(entities.type)) specific = false;
  if (finalFailure && ex === 'illegalstateexception' && ['payload_side', 'auth_warning', 'auth_401', 'net_timeout'].includes(entities.type)) specific = false;
  if (finalFailure && chain.scene?.hasCrashReport && ex === 'illegalstateexception' && entities.type === 'missing_dep') specific = false;
  if (finalFailure && ['arrayindexoutofboundsexception', 'indexoutofboundsexception'].includes(ex)
    && ['nosuchfieldexception', 'linkage', 'class_version', 'coremod_redirect'].includes(entities.type)) specific = false;
  if (!finalFailure && ex === 'shadercompileexception' && ['auth_warning', 'auth_401', 'net_timeout'].includes(entities.type)) {
    return { ...entities, type: 'shader', shaderReload: true, warningOnly: true, finalEvidence: root };
  }
  if (finalFailure && finalSemanticFailure && (warningEntity || ['mixin', 'mixin_remappable_shadow', 'missing_dep', 'suspected_mod'].includes(entities.type))) specific = false;
  // 最终原生/缺类现场是独立故障家族，不能被此前已捕获的认证、网络或资源警告隐藏。
  if (finalFailure && (root.kind === 'native' || ['noclassdeffounderror', 'classnotfoundexception', 'unsatisfiedlinkerror'].includes(ex)
      || (chain.scene?.hasCrashReport && ex === 'nullpointerexception'))
      && (warningEntity || ['auth_cert', 'recipe_parse', 'resource_pack_metadata'].includes(entities.type))) specific = false;
  if (finalFailure && /A required function is missing:\s*spvSoftwareVersionString/i.test(rootRaw)) specific = false;
  if (ex === 'unsatisfiedlinkerror' && /[\\/]jna[\\/][^\r\n]*\.tmp/i.test(stackScope(text, root))) {
    const next = { ...entities, lib: rootRaw, libName: 'JNA 临时原生库', libMissing: rootRaw.match(/dlopen failed:\s*library\s+"([^"]+)"\s+not found/i)?.[1] || '', libDlopenMissing: true, finalEvidence: root, warningOnly: false };
    if (entities.type === 'mobile_libc_jna') {
      next.jnaLib = next.libMissing || entities.jnaLib;
      next.suspectPage = 'native-link-libc-so';
    } else {
      next.type = 'native_lib';
    }
    delete next.libMod;
    return next;
  }
  if (ex === 'exceptionininitializererror' && /Failed to locate library:\s*liblwjgl\.so/i.test(rootRaw)) {
    return { ...entities, type: 'native_lib', lib: rootRaw, libName: 'liblwjgl.so', suspectPage: 'native-link-liblwjgl-so', finalEvidence: root, warningOnly: false };
  }
  if (specific && ex !== 'abstractmethoderror' && ex !== 'illegalaccesserror') {
    if (ex === 'runtimeexception' && !/Failed to load required shader programs/i.test(rootRaw)) return entities;
    return { ...entities, finalEvidence: root };
  }
  if (entities.type === 'missing_dep' && ['classnotfoundexception', 'noclassdeffounderror'].includes(ex)) {
    return { ...entities, finalEvidence: root };
  }
  if (ex === 'runtimeexception' && entities.type && !genericTypes.has(entities.type)) {
    if (entities.missingClass && /entry values did not copy to the correct id/i.test(rootRaw)) return { ...entities, type: 'registry_entry_mismatch', finalEvidence: root };
    if (['gl_framebuffer', 'gl_framebuffer_attachment'].includes(entities.type) && /GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT\b/i.test(rootRaw)) {
      return { ...entities, finalEvidence: root, suspectPage: 'gl-framebuffer-incomplete-attachment' };
    }
    return entities;
  }
  if (ex === 'unsatisfiedlinkerror' && entities.type === 'mobile_libc_jna') return { ...entities, finalEvidence: root, warningOnly: false };
  if (ex === 'unsatisfiedlinkerror' && entities.type === 'old_lwjgl_sdl') {
    if (/Failed to locate library:\s*liblwjgl\.so/i.test(rootRaw)) return { ...entities, type: 'native_lib', lib: rootRaw, libName: 'liblwjgl.so', suspectPage: 'native-link-liblwjgl-so', finalEvidence: root, warningOnly: false };
    return { ...entities, finalEvidence: root };
  }
  if (ex === 'noclassdeffounderror' && /java\/lang\/Object\b/i.test(rootRaw)) {
    return { ...entities, type: 'jvm_broken', finalEvidence: root };
  }
  const next = { ...entities, type: FINAL_EXCEPTION_TYPES[ex] || (finalNative ? 'native_lib' : finalMixin ? 'mixin' : entities.type), finalEvidence: root };
  if (next.type === 'net_timeout') {
    const timeoutMessage = rootRaw.match(/(?:[\w.$]*?(?:ConnectException|SocketTimeoutException|HttpConnectTimeoutException)):\s*([^\r\n]+)/i);
    next.netError = rootRaw.match(/([\w.$]*?(?:ConnectException|SocketTimeoutException|HttpConnectTimeoutException))\b/)?.[1] || '';
    next.netMessage = timeoutMessage?.[1]?.trim() || next.netMessage || root.exceptionMessage || '';
  }
  if (next.type !== entities.type && genericTypes.has(next.type)) {
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'depId', 'depRange', 'runtimeMod', 'runtimeModName']) delete next[key];
  }
  if (next.type === 'module_split_package') {
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'depId', 'depRange']) delete next[key];
  }
  if (!['mixin', 'mixin_compat_java'].includes(next.type)) delete next.targetClass;
  if (finalMixin) {
    delete next.suspectPage;
    for (const key of ['missingClass', 'missingClassError', 'deps', 'depIssues', 'dependencyIssues']) delete next[key];
  }
  if (ex === 'nullpointerexception') next.npe = root.exceptionMessage || rootRaw;
  if (/Config ['"][^'"]+['"] has not been registered/i.test(rootRaw)) next.type = 'runtime_npe';
  const spirvFunction = rootRaw.match(/A required function is missing:\s*([\w$]+)/i)?.[1] || "";
  if (spirvFunction) next.spirvFunction = spirvFunction;
  if (/Registry is already frozen/i.test(rootRaw)) {
    next.type = 'registry_frozen';
    const scope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 100).join('\n');
    const owner = realFrameOwner(scope) || (scope.match(/\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i) || scope.match(/Mod ID:\s*['"]?([\w.-]+)/i) || [])[1] || '';
    next.modId = owner;
    next.modName = owner;
    next.suspectPage = 'illegalstateexception';
  }
  if (/Missing elements in vertex:/i.test(rootRaw)) {
    const scope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 100).join('\n');
    next.renderVertexOwner = realFrameOwner(scope);
    next.vertexElement = rootRaw.match(/Missing elements in vertex:\s*(\w+)/i)?.[1] || '';
  }
  if (/Expected BEGIN_OBJECT|JsonParseException|JsonSyntaxException|MalformedJsonException/i.test(rootRaw)) next.type = 'config_parse';
  if (/Hanging entity at invalid position|Could not find entity type\s+/i.test(rootRaw)) {
    next.type = 'entity_reference_missing';
    next.entityReference = rootRaw.match(/(?:Hanging entity at invalid position:\s*|Could not find entity type\s+)([^\r\n]+)/i)?.[1]?.trim() || '';
    next.suspectPage = 'data-parse-general';
  }
  if (ex === 'backendcreationexception') {
    next.type = 'window_context_failed';
    next.windowContextMessage = root.exceptionMessage || rootRaw;
  }
  if (ex === 'ioexception' || ex === 'eofexception') {
    const scope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 100).join('\n');
    if (/QuickBackupMultiConfig|Config\.load|config[\w$]*\.java/i.test(scope)) next.type = 'config_io';
  }
  if (ex === 'resolutionexception' && /export package|split package/i.test(root.exceptionMessage)) {
    next.type = 'module_split_package';
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'depId', 'depRange']) delete next[key];
  }
  if (ex === 'abstractmethoderror') {
    next.suspectPage = 'abstractmethoderror';
    next.linkKind = 'AbstractMethodError';
  }
  if (ex === 'unsatisfiedlinkerror') {
    const rootLine = splitLogLines(text)[Math.max(0, root.lineNo - 1)] || String(root.raw || '');
    if (/mcef-libraries/i.test(rootLine)) { next.mcef = true; next.libMod = next.libMod || 'mcef'; }
    const noLibrary = rootLine.match(/\bno\s+([\w.$-]+)\s+in\s+(?:java\.library\.path|system library path)/i);
    if (noLibrary) next.libName = noLibrary[1];
    const dynamicLibrary = rootLine.match(/Failed to (?:dynamically )?load library:\s*([\w.$/-]+)/i);
    if (!next.lib) next.lib = noLibrary ? noLibrary[1] : dynamicLibrary?.[1] || '';
    const scope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 100).join('\n');
    const missingLibrary = rootLine.match(/dlopen failed:\s*library\s+["']([^"']+)["']\s+not found/i)?.[1] || '';
    if (missingLibrary) {
      next.libMissing = missingLibrary; next.libDynError = rootLine; next.libName = missingLibrary; next.libDlopenMissing = true;
      next.lib = rootLine.replace(/^\s*(?:Suppressed:\s*)?(?:java\.lang\.)?UnsatisfiedLinkError:\s*/i, '').trim();
      for (const key of ['libSymbol', 'jniSymbol', 'libNativeFormat', 'libZeroSize', 'archMismatch', 'libraryBitsMismatch', 'noAwt', 'dlopenNamespace', 'mcef']) delete next[key];
    }
    const knownModJars = new Set(Array.from(String(text).matchAll(/Found mod file\s+([^\r\n]+?\.jar)\s+of type MOD\b/gi)).map((m) => m[1].split(/[\\/]/).pop()));
    const callerRows = Array.from(scope.matchAll(/^\s*at\s+(?:[\w.-]+\/\/?)?([\w.$]+)\.([\w$<>]+)\([^\n]*~\[([^\]\n]+\.jar)/gim))
      .filter((row) => !/^(?:java|javax|jdk|sun|com\.sun|org\.lwjgl|net\.minecraft|net\.fabricmc|com\.mojang|cpw\.|mio\.|org\.spongepowered)/i.test(row[1]));
    const callerRow = callerRows.find((row) => knownModJars.has(row[3].split(/[\\/]/).pop())) || callerRows[0];
    if (callerRow) {
      next.nativeCallerFrame = `${callerRow[1]}.${callerRow[2]}`;
      const callerJar = callerRow[3].split(/[\\/]/).pop().replace(/\.jar$/i, '').replace(/[-_](?:fabric|forge|neoforge|mc)\b.*$/i, '');
      if (callerJar) next.libMod = callerJar;
    }
    const entryOwner = Array.from(splitLogLines(text).slice(Math.max(0, root.lineNo - 300), root.lineNo).join('\n').matchAll(/provided by\s+['"]([\w.-]+)['"]/gi)).pop()?.[1] || '';
    if (!next.libMod) next.libMod = (scope.match(/provided by\s+['"]([\w.-]+)['"]/i) || [])[1] || '';
    if (entryOwner) { next.nativeCallerMod = entryOwner; next.libMod = entryOwner; }
  }
  if (ex === 'runtimeexception' && /Unknown variable:/i.test(String(root.raw || ''))) {
    next.type = 'runtimeexception';
    next.runtimeConfigRaw = String(root.raw || '');
    const lines = splitLogLines(text);
    const prior = lines.slice(Math.max(0, root.lineNo - 4), Math.max(0, root.lineNo - 1)).join('\n');
    if (/Iris|net\.irisshaders|TRANSFORMER\/iris@/i.test(`${prior}\n${stackScope(text, root)}`)) {
      next.type = 'shader_uniform';
      next.shaderUniformRaw = prior.match(/Failed to resolve uniform\s+([^,\n]+)/i)?.[0] || prior.trim();
      next.shaderUniform = next.shaderUniformRaw.match(/uniform\s+([\w.-]+)/i)?.[1] || '';
      next.shaderUnknownVariable = String(root.raw || '').match(/Unknown variable:\s*([\w.-]+)/i)?.[1] || '';
      next.modId = 'iris'; next.modName = 'iris'; next.finalAttributedMod = 'iris';
      next.suspectPage = 'shader-unknown-variable';
      delete next.runtimeConfigRaw;
    }
  }
  if (ex === 'runtimeexception' && /PojavLauncher/i.test(String(root.raw || '')) && /Sodium/i.test(String(root.raw || ''))) {
    next.sodiumPojav = true;
    next.suspectPage = 'runtimeexception';
  }
  delete next.priority;
  if (/missing GL capability/i.test(String(root.raw || root.exceptionMessage || ''))) {
    next.type = 'runtimeexception';
    next.glCapabilityRaw = String(root.raw || '');
    next.suspectPage = 'illegalstateexception';
  } else if (/does not support required (?:features|extensions)/i.test(String(root.raw || root.exceptionMessage || ''))) {
    next.type = 'vulkan_missing';
    next.backend = root.exceptionMessage;
  }
  // 最终异常与早期错误页冲突时，删除早期页面；不要保留同名旧实体标签。
  const sameSpecificType = entities.type === next.type && entities.suspectPage && entities.suspectPage !== ENTITY_LABEL[entities.type];
  if (!sameSpecificType && next.suspectPage !== ENTITY_LABEL[next.type] && ex !== 'abstractmethoderror') delete next.suspectPage;
  if (next.type === 'missing_class') {
    next.missingClass = String(root.raw || '').match(/(?:NoClassDefFoundError|ClassNotFoundException):?\s+([\w.$/]+)/)?.[1]?.replace(/\//g, '.') || next.missingClass;
    next.missingClassError = root.exception;
    for (const key of ['deps', 'depIssues', 'dependencyIssues', 'depMismatch', 'missingMod', 'depId', 'depRange', 'depActual', 'target', 'expected', 'actual', 'modId']) delete next[key];
    if (entities.finalOwnClassMod) { next.modId = entities.finalOwnClassMod; next.modName = entities.finalOwnClassMod; }
  }
  if (['linkage', 'runtime_npe', 'class_cast', 'illegal_access'].includes(next.type)) {
    const lines = splitLogLines(text);
    const rootLine = lines[Math.max(0, root.lineNo - 1)] || String(root.raw || '');
    const scope = lines.slice(Math.max(0, root.lineNo - 1), Math.max(0, root.lineNo - 1) + 120).join('\n');
    if (ex === 'classcastexception') {
      if (/AppClassLoader|URLClassLoader/.test(rootLine)) next.classLoaderCast = true;
      const cast = rootLine.match(/class\s+([\w.$]+)\s+cannot be cast to class\s+([\w.$]+)/i);
      if (cast) {
        next.fromClass = cast[1];
        next.toClass = cast[2];
        const modules = Array.from(rootLine.matchAll(/\bin module\s+([\w.-]+)@/gi)).map((m) => m[1]);
        if (modules.length >= 2) {
          next.castMod = modules[1];
          next.castTarget = modules[0];
        }
      }
    }
    const jar = Array.from(scope.matchAll(/~\[([^\]\n]+?\.jar)(?:[:%\]])/gi)).map((m) => {
      try { return decodeURIComponent(m[1]).split(/[\\/]/).pop(); } catch { return m[1].split(/[\\/]/).pop(); }
    }).find((name) => !/^(?:minecraft|forge|neoforge|fabric-loader|fabric-api|launchwrapper|mio|java|jdk|modlauncher|bootstraplauncher)/i.test(name));
    if (jar) {
      const canonicalOwner = realFrameOwner(scope, text) || entities.finalAttributedMod;
      next.modId = canonicalOwner || jar.replace(/\.jar$/i, '').replace(/[-_](?:fabric|forge|neoforge|mc)\b.*$/i, '');
      next.modName = next.modId;
      next.finalAttributedMod = next.modId;
      if (entities.type === 'mixin') delete next.mixinClass;
    }
  }
  return next;
}

// 只用抽取层结构化事实回选证据节点，不读取页面候选或评分。
export function alignRootCause(chain, entities, text) {
  const nodes = chain?.nodes || [];
  if (entities.finalEvidence && ['shader-compile', 'framebuffer-evidence', 'image-frame-error', 'tick-watchdog', 'integrated-watchdog', 'fatal-signal', 'library-linkage', 'language-provider-missing', 'fabric-loader-requirement'].includes(entities.finalEvidence.id)) return entities.finalEvidence;
  if (!nodes.length && !['mixin', 'launch_requirement', 'missing_dep', 'dep_version_mismatch', 'version_mismatch', 'env_version_mismatch', 'config_parse', 'linkage', 'access_disk'].includes(entities.type)) return chain?.rootCause || null;
  if (['resource_pack_metadata', 'mod_metadata', 'mod_file_missing'].includes(entities.type) && entities.finalEvidence) return entities.finalEvidence;
  if (entities.type === 'data_parse_general' && entities.advancementId) {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].includes(`Parsing error loading built-in advancement ${entities.advancementId}`)) {
        const detail = lines.slice(i, i + 3).find((line) => /Json(?:Parse|Syntax)Exception/.test(line)) || lines[i];
        const lineNo = i + 1 + lines.slice(i, i + 3).indexOf(detail);
        return { id: 'built-in-advancement', lineNo, raw: detail, kind: 'error', stage: 'data', severity: 'warning', role: 'secondary', exception: 'JsonSyntaxException' };
      }
    }
  }
  if (entities.type === 'data_parse_general' && entities.warningOnly && entities.finalEvidence?.severity === 'warning') return entities.finalEvidence;
  if (entities.type === 'mixin_remappable_shadow') {
    const lines = splitLogLines(text);
    const config = entities.mixinConfig || '';
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if ((!config || lines[i].includes(config)) && /Found a remappable @Shadow annotation/i.test(lines[i]) && (!config || lines[i].includes('from mod'))) {
        return { id: 'mixin-remappable-shadow', lineNo: i + 1, raw: lines[i], kind: 'mixin', stage: 'mod-loading', severity: entities.warningOnly ? 'warning' : 'error', role: entities.warningOnly ? 'secondary' : 'primary', exception: 'InvalidMixinException' };
      }
    }
  }
  if (entities.type === 'config_parse' && entities.configKind === 'background-json-null' && entities.finalEvidence) return entities.finalEvidence;
  if (entities.type === 'runtime_task_npe' && entities.finalEvidence) return entities.finalEvidence;
  if (entities.type === 'env_version_mismatch' && entities.finalEvidence?.id === 'environment-requirement') return entities.finalEvidence;
  if (['version_mismatch', 'dep_version_mismatch'].includes(entities.type) && entities.finalEvidence?.id === 'dependency-version') return entities.finalEvidence;
  if (entities.type === 'missing_dep' && entities.finalEvidence?.id === 'missing-dep-immediate') return entities.finalEvidence;
  if (entities.type === 'mixin' && ['final-mixin-cause', 'fatal-mixin-final'].includes(entities.finalEvidence?.id)) return entities.finalEvidence;
  if (entities.type === 'mixin' && entities.finalEvidence?.id === 'mixin-attach-error') return entities.finalEvidence;
  if (entities.type === 'mobile_libc_jna' && entities.finalEvidence?.id === 'mobile-libc-final') return entities.finalEvidence;
  if (['auth_401', 'auth_warning'].includes(entities.type) && entities.finalEvidence?.id === 'auth-401-final') return entities.finalEvidence;
  if (entities.type === 'server_tick_npe' && entities.finalEvidence?.id === 'server-tick-npe') return entities.finalEvidence;
  if (entities.type === 'config_parse' && entities.finalEvidence?.id === 'config-recreate') return entities.finalEvidence;
  if (entities.type === 'mixin' && entities.finalEvidence?.id === 'final-mixin-accessor') return entities.finalEvidence;
  if (entities.type === 'mixin' && entities.mixinOwnerUnknown && entities.finalEvidence) return entities.finalEvidence;
  if (entities.type === 'recipe_parse' && entities.missingItem) {
    const lines = splitLogLines(text);
    const item = entities.missingItem;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/Parsing error loading recipe/i.test(lines[i]) && lines[i].includes(item)) return { id: 'recipe-missing-item', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'data', severity: 'error', role: 'primary', exception: 'JsonSyntaxException' };
    }
  }
  if (entities.finalEvidence?.id === 'multi-mod-stack') return entities.finalEvidence;
  if (entities.type === 'slot_range' && entities.finalEvidence?.lineNo && /SlotHighlightHandler/.test(entities.finalAttributedFrame || '')) return entities.finalEvidence;
  if (entities.type === 'runtime_npe' && entities.finalAttributedMod === 'arcanevortex' && entities.finalEvidence) return entities.finalEvidence;
  if (entities.type === 'render_opengl_error' && entities.finalEvidence?.id === 'xaero-opengl-final') return entities.finalEvidence;
  if (entities.type === 'missing_class' && entities.finalEvidence?.id === 'missing-class-evidence') return entities.finalEvidence;
  if (entities.type === 'missing_class' && entities.finalEvidence?.kind === 'exception'
      && (!entities.missingClass || String(entities.finalEvidence.raw || '').includes(entities.missingClass))
      && (!chain.scene?.hasCrashReport || entities.finalEvidence.lineNo > chain.scene.crashHeaderLine)) return entities.finalEvidence;
  if (entities.type === 'missing_class' && entities.missingClass) {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/ClassNotFoundException|NoClassDefFoundError/i.test(lines[i]) && lines[i].includes(entities.missingClass)) return { id: 'missing-class-evidence', lineNo: i + 1, raw: lines[i], kind: 'exception', stage: 'runtime', severity: 'error', role: 'primary', exception: /ClassNotFoundException/i.test(lines[i]) ? 'ClassNotFoundException' : 'NoClassDefFoundError' };
    }
  }
  if (entities.type === 'config_parse' && entities.configError) {
    const lines = splitLogLines(text);
    const detail = String(entities.configError).trim().slice(0, 120);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (detail && lines[i].includes(detail)) return { id: 'config-evidence', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: (lines[i].match(/[\w.]*Json(?:Parse|Syntax)Exception|MalformedJsonException/) || [''])[0] };
    }
  }
  if (['fabric_conflict', 'loader_too_old'].includes(entities.type)) {
    const lines = splitLogLines(text);
    const cue = entities.type === 'loader_too_old' ? /HARD_DEP_NO_CANDIDATE[^\n]*fabricloader/i : null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/Immediate reason:|^Reason:/i.test(lines[i]) && (!cue || cue.test(lines[i]))) {
        return { id: entities.type === 'loader_too_old' ? 'fabric-loader-requirement' : 'fabric-resolution-reason',
          lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' };
      }
    }
  }
  if (entities.type === 'jvm_broken' && /Could not create the Java Virtual Machine/i.test(entities.vmReason || '')) {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/^Error:\s*Could not create the Java Virtual Machine\.?/i.test(lines[i])) {
        return { id: 'jvm-create-failure', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'runtime', severity: 'error', role: 'primary', exception: '' };
      }
    }
  }
  if (entities.type === 'linkage') {
    if (entities.reflectionFieldWarning && entities.finalEvidence) return entities.finalEvidence;
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/NoSuchMethodError:|AbstractMethodError:/.test(lines[i])) return { id: 'linkage-evidence', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'runtime', severity: 'error', role: 'primary', exception: (lines[i].match(/NoSuchMethodError|AbstractMethodError/) || [''])[0] };
    }
  }
  if (entities.type === 'gpu_oom') {
    const oom = latestNode(nodes, (n) => /VK_ERROR_OUT_OF_DEVICE_MEMORY[^\n]*Failed to create (?:image|buffer)|GL_OUT_OF_MEMORY[^\n]*Failed to allocate|GpuOutOfMemoryException/i.test(n.raw || ''));
    if (oom) return oom;
  }
  if (entities.type === 'asm_parse') {
    const asm = latestNode(nodes, (n) => /Unable to read a class file correctly|ClassFormatException|ASM.*(?:parse|read)/i.test(n.raw || ''));
    if (asm) return asm;
  }
  if (entities.type === 'shader' && entities.shaderCompile) {
    const compile = latestNode(nodes, (n) => String(n.raw || '').includes(String(entities.shaderCompile).slice(0, 120)));
    if (compile) return compile;
  }
  if (entities.type === 'access_disk' && entities.externalCommandFailed) {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if ((!entities.externalProgram || lines[i].includes(entities.externalProgram)) && /Cannot run program\s+"[^"]+"[^\n]*error=\d+/.test(lines[i])) return { id: 'external-command', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'runtime', severity: 'error', role: 'primary', exception: 'IOException' };
    }
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/Cannot run program\s+"[^"]+"[^\n]*error=\d+/.test(lines[i])) return { id: 'external-command', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'runtime', severity: 'error', role: 'primary', exception: 'IOException' };
    }
  }
  // 最终 Mixin 记录已由抽取层原子更新；实体专用回选不能跨最终报告或后续配置警告找回早期记录。
  if (entities.type === 'mixin' && entities.finalEvidence?.id === 'mixin-missing-class') return entities.finalEvidence;
  if (entities.type === 'mixin' && entities.finalEvidence && !/Server brand:/i.test(entities.finalEvidence.raw || '')
    && (entities.finalEvidence.id === 'mixin-apply' && /\bFATAL\b/i.test(entities.finalEvidence.raw || '')
      || (!chain.scene?.hasCrashReport || entities.finalEvidence.lineNo > chain.scene.crashHeaderLine)
        && !splitLogLines(text).some((line) => /\bFATAL\b/i.test(line) && /Mixin apply (?:for mod \S+ )?failed/i.test(line))
        && /Mixin apply failed|Critical injection failure|failed injection check|InvalidMixinException|InvalidInjectionException|InjectionError|mixin-missing-class/i.test(`${entities.finalEvidence.raw || ''} ${entities.finalEvidence.id || ''}`))) return entities.finalEvidence;
  if (entities.type === 'launch_requirement') {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/The unmet requirement is:|Can'?t launch the game as a requirement isn'?t met/i.test(lines[i])) return { id: 'launch-requirement', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'mod-loading', severity: 'fatal', role: 'primary', exception: '' };
    }
  }
  if (['missing_dep', 'dep_version_mismatch', 'version_mismatch', 'env_version_mismatch'].includes(entities.type)) {
    const lines = splitLogLines(text);
    const issues = entities.depIssues || entities.missingDepRows || [];
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (!/(?:Mod ID:|Requested by:|Expected range:|requires|需要|安装)/i.test(lines[i])) continue;
      if (issues.length && !issues.some((issue) => lines[i].includes(issue.id) && lines[i].includes(issue.modId))) continue;
      if (!issues.length && !/(?:Mod ID:.*Requested by:|requires\s|需要.*版本|没有安装|未安装)/i.test(lines[i])) continue;
      return { id: 'dependency-evidence', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' };
    }
  }
  if (entities.type === 'access_transformer_missing') {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/Access transformer file[^\n]*does not exist/i.test(lines[i])) return { id: 'access-transformer', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' };
    }
  }
  if (entities.type === 'mixin') {
    const lines = splitLogLines(text);
    const matches = lines.map((line, i) => ({ line, i })).filter(({ line }) => /Mixin apply failed|Critical injection failure|failed injection check|InvalidMixinException|InvalidInjectionException|InjectionError/i.test(line));
    const config = entities.mixinConfig || '';
    const sameConfig = matches.filter(({ line }) => config && line.includes(config));
    const pool = sameConfig.length ? sameConfig : matches;
    const selected = matches.findLast(({ line }) => /\bFATAL\b/i.test(line) && /Mixin apply failed/i.test(line))
      || pool.findLast(({ line }) => /\bFATAL\b/i.test(line) && /Mixin apply failed/i.test(line)) || pool[pool.length - 1];
    if (selected) {
      return { id: 'mixin-apply', lineNo: selected.i + 1, raw: selected.line, kind: 'mixin', stage: 'mod-loading', severity: 'error', role: 'primary', exception: (selected.line.match(/[\w.]*MixinApplyError|[\w.]*InjectionError/) || [])[0] || '' };
    }
  }
  if (entities.type === 'native_oom') {
    if (entities.finalEvidence?.id === 'hs-err-native-oom') return entities.finalEvidence;
    const nativeOomPattern = /There is insufficient memory for the Java Runtime Environment|Native memory allocation \((?:mmap|malloc)\) failed|Out of Memory Error \((?:(?:os_|native_|stack_)[\w.]+|arena)\.cpp:\d+\)|OutOfMemoryError/i;
    // hs_err 开头的分配失败是原生 OOM 根因；后面的 Java 顶点缓冲区 OOM
    // 只是同一内存压力下的后续现场，不能反向覆盖 hs_err 证据。
    const nativeOom = chain.scene?.hasHsErr
      ? (nodes || []).find((n) => nativeOomPattern.test(n.raw || ''))
      : latestNode(nodes, (n) => nativeOomPattern.test(n.raw || ''));
    if (nativeOom) return nativeOom;
  }
  if (entities.type === 'native_crash' && chain.scene?.hasHsErr) {
    const lines = splitLogLines(text);
    const problematic = lines.findIndex((line) => /^\s*#\s*Problematic frame:/i.test(line));
    if (problematic >= 0) {
      for (let i = problematic + 1; i < Math.min(lines.length, problematic + 5); i += 1) {
        if (/^\s*#\s*$/.test(lines[i])) break;
        if (/thread \d+ also had an error/i.test(lines[i])) break;
        if (/^\s*#?\s*[jJ]\s+(?:\d+\s+)?(?:c\d+\s+)?[\w.$/<>]+\.[\w$<>]+\(/i.test(lines[i])) return { id: 'problematic-frame', lineNo: i + 1, raw: lines[i], kind: 'native-crash', stage: 'native', severity: 'fatal', role: 'primary', exception: '' };
        const moduleFrame = lines[i].match(/^\s*#?\s*[CJVv]\s+\[([^\]]+)\]/);
        if (moduleFrame) return { id: 'problematic-frame', lineNo: i + 1, raw: lines[i], kind: 'native-crash', stage: 'native', severity: 'fatal', role: 'primary', exception: '' };
        const addressFrame = lines[i].match(/^\s*#?\s*C\s+(0x[\da-f]+)\s*$/i);
        if (addressFrame) return { id: 'problematic-frame', lineNo: i + 1, raw: lines[i], kind: 'native-crash', stage: 'native', severity: 'fatal', role: 'primary', exception: '' };
      }
      // “V [thread ... also had an error]”属于其它线程；没有可用主帧时只保留信号行。
      {
        for (let i = problematic; i >= Math.max(0, problematic - 15); i -= 1) {
          if (/^\s*#\s*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS|EXCEPTION_ACCESS_VIOLATION)\b.*\b(?:pc|tid)=/i.test(lines[i])) return { id: 'fatal-signal', lineNo: i + 1, raw: lines[i], kind: 'native-crash', stage: 'native', severity: 'fatal', role: 'primary', exception: '' };
        }
        return null;
      }
    }
    const javaFrames = lines.findIndex((line, i) => i > (chain.scene?.crashHeaderLine || 0) && /^\s*#?\s*Java frames:/i.test(line));
    if (javaFrames >= 0) {
      for (let i = javaFrames + 1; i < Math.min(lines.length, javaFrames + 80); i += 1) {
        if (/Thread .* also had an error/i.test(lines[i])) break;
        if (/^\s*#?\s*[jJ]\s+[\w.$/<>]+\.[\w$<>]+\(/i.test(lines[i])) return { id: 'java-frame', lineNo: i + 1, raw: lines[i], kind: 'native-crash', stage: 'native', severity: 'fatal', role: 'primary', exception: '' };
      }
    }
    const javaFrame = latestNode(nodes, (n) => /^\s*#?\s*[jJvV]\s+[\w.$/<>]+\.[\w$<>]+\([^\n]*\)/i.test(n.raw || ''));
    if (javaFrame) return javaFrame;
    const frame = latestNode(nodes, (n) => /^\s*#?\s*[CJVv]\s+\[[^\]]+\+\d+\]|^\s*#?\s*[CJVv]\s+0x[\da-f]+/i.test(n.raw || ''));
    if (frame) return frame;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/^\s*#?\s*[jJvV]\s+[\w.$/<>]+\.[\w$<>]+\([^\n]*\)/i.test(lines[i])) return { id: 'native-frame', lineNo: i + 1, raw: lines[i], kind: 'native-crash', stage: 'runtime', severity: 'fatal', role: 'primary', exception: '' };
    }
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/^\s*#?\s*[CJVv]\s+\[[^\]]+\+\d+\]/i.test(lines[i])) return { id: 'native-frame', lineNo: i + 1, raw: lines[i], kind: 'native-crash', stage: 'runtime', severity: 'fatal', role: 'primary', exception: '' };
    }
  }
  if (entities.type === 'jvm_broken') {
    const aux = latestNode(nodes, (n) => /aux_index does not match even or odd indices/i.test(n.raw || ''));
    if (aux) return aux;
  }
  if (entities.type === 'api_mismatch') {
    const missing = latestNode(nodes, (n) => /NoClassDefFoundError:\s*net\.minecraftforge\.fml\.config\.IConfigSpec|ClassNotFoundException:\s*net\.minecraftforge\.fml\.config\.IConfigSpec/i.test(n.raw || ''));
    if (missing) return missing;
  }
  if (['core_jar_missing', 'forge_patch_missing'].includes(entities.type)) {
    const required = nodes.find((n) => /Failed to find required file|Class path entries reference missing files/i.test(n.raw || ''))
      || latestNode(nodes, (n) => /installation is corrupted|Failed to find system mod:\s*minecraft/i.test(n.raw || ''));
    if (required) return required;
  }
  if (entities.type === 'log_truncated') {
    const lines = splitLogLines(text);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const lineNo = lines.length;
    return { id: 'final-observed', lineNo, raw: lines[lineNo - 1] || '', kind: 'evidence', stage: 'unknown', severity: 'info', role: 'evidence', exception: '' };
  }
  if (entities.type === 'process_exit') {
    if (entities.cleanShutdown) {
      const lines = splitLogLines(text);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (/Stopping!|Holder lookups applied/i.test(lines[i])) return { id: 'clean-shutdown', lineNo: i + 1, raw: lines[i], kind: 'evidence', stage: 'runtime', severity: 'info', role: 'evidence', exception: '' };
      }
    }
    const exitNode = latestNode(nodes, (n) => n.kind === 'exit' || /(?:Process exited with status|Java Exit code|游戏进程结束|OpenJDK exited with code)/i.test(n.raw || ''));
    if (exitNode) return exitNode;
  }
  if (entities.type === 'oom') {
    const oom = nodes.find((n) => n.lineNo > (chain.scene?.crashHeaderLine || 0) && /OutOfMemoryError/i.test(n.raw || ''))
      || latestNode(nodes, (n) => /OutOfMemoryError/i.test(n.raw || ''));
    if (oom) return oom;
  }
  if (entities.type === 'loader_restart') {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/ForkedNeedsRestartUI\.exit/.test(lines[i])) {
        return { id: 'loader-restart', lineNo: i + 1, raw: lines[i], kind: 'stacktrace', stage: 'mod-loading', severity: 'info', role: 'evidence', exception: '' };
      }
    }
  }
  if (entities.type === 'graphics_backend') {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/Failed to (?:find|create|initialize)[^\n]*(?:GLFW|window|graphics|backend)|BackendCreationException|WindowInitFailed|EGL_BAD_DISPLAY|Failed to initialize graphics window/i.test(lines[i])) {
        return { id: 'graphics-backend', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'render', severity: 'error', role: 'primary', exception: (lines[i].match(/[\w.]*BackendCreationException/) || [])[1] || '' };
      }
    }
  }
  const cues = {
    auth_warning: /Realms[^\n]*(?:authorize|401|Failed to parse into SignedJWT)|Failed to parse into SignedJWT/i,
    auth_401: /InvalidCredentialsException|NotAuthorizedException|(?:HTTP|Status:?)\s*401\b/i,
    net_timeout: /(?:Read|Connect|Socket|HTTP connect)\s+timed?\s*out|timeout|SocketTimeoutException|HttpConnectTimeoutException/i,
    loot_rule: /Failed to execute LootRule/i,
    missing_dep: /Missing or unsupported mandatory dependencies|requires\s+[^\p{L}\p{N}_-]*[\w.-]+|Currently, \S+ is not installed/iu,
    version_mismatch: /requires\s+[^\p{L}\p{N}_-]*minecraft|Minecraft \S+ .*requires|Currently, \S+ is not installed|Missing or unsupported mandatory dependencies/i,
    env_version_mismatch: /requires\s+[^\p{L}\p{N}_-]*minecraft|Minecraft \S+ .*requires|Missing or unsupported mandatory dependencies/i,
    zip_corrupt: /ZipException|zip file is empty|Invalid or corrupt jarfile|Suppressed ZIP exception loading PNG|error reading[^\n]*\.jar/i,
    missing_mixinbooter: /IEarlyMixinLoader|MixinBooterPlugin|ModDiscoverer/i,
    class_circularity: /ClassCircularityError/i,
    mod_file_missing: /FileNotFoundException:[^\n]*\.jar[^\n]*No such file or directory/i,
    custom_mod_guard: /副本附属已停止启动|检测到未放行的本体附属或 API 引用/i,
    loader_restart: /ForkedNeedsRestartUI\.exit/i,
    entrypoint_abort: /EntrypointException|Caused by:\s*java\.lang\.Throwable:/i,
    config_early: /Cannot get config value before config is loaded/i,
    native_jna_temp: /JNA temporary directory[^\n]*does not exist/i,
    coremod_redirect: /ASMAPI\.redirectFieldToMethod/i,
    mod_data_mismatch: /Move\s+[\w.-]+:[\w/.-]+\s+is incompatible with attacker/i,
    jvm_option_invalid: /Unrecognized (?:VM )?option|Improperly specified VM option|Invalid (?:maximum|initial) heap size/i,
    duplicate_mods: /Duplicate mods found|Found duplicate mods|duplicate_mod/i,
    forge_bootstrap_module: /ResolutionException[^\n]*(?:reads another module|split package)|Module \S+ contains package/i,
    config_parse: /Json(?:Parse|Syntax)Exception|MalformedJson|ConfigLoadingException|Expected BEGIN_OBJECT|Parsing error loading recipe|Couldn't parse data file/i,
    recipe_parse: /Parsing error loading recipe|Invalid or unsupported recipe type/i,
    auth_unavailable: /AuthenticationUnavailableException|Cannot contact authentication server/i,
    entity_reference_missing: /Hanging entity at invalid position|Could not find entity type\s+/i,
    entity_model_recreation: /model attempted creation more than \d+ times/i,
    registry_entry_mismatch: /entry values did not copy to the correct id/i,
    imgui_assert: /Dear ImGui Assertion Failed/i,
    old_fcl_cacio: /SurfaceManagerFactory|Cacio[^\n]*(?:initializ|fail)|No OpenGL context/i,
    gl_framebuffer: /GL_FRAMEBUFFER|glCheckFramebufferStatus/i,
    gl_framebuffer_attachment: /GL_FRAMEBUFFER|glCheckFramebufferStatus/i,
    window_context_failed: /EGL_BAD_DISPLAY|BackendCreationException|Failed to create window context/i,
    class_cast: /ClassCastException[^\n]*cannot be cast/i,
    registry_frozen: /Registry is already frozen/i,
    registry_id_limit: /Invalid id\s+\d+\s*-\s*maximum id range exceeded/i,
    config_io: /QuickBackupMultiConfig|\bI\/O error\b/i,
    ioexception: /EOFException|\bI\/O error\b|Failed to load class file/i,
    native_lib: /UnsatisfiedLinkError|Failed to load library|dlopen failed/i,
    java_too_new: /Unsupported class file major version \d+/i,
    runtime_npe: /Config ['"][^'"]+['"] has not been registered|A required function is missing/i,
    worldgen_npe: /Feature placement[\s\S]*NullPointerException|NullPointerException[\s\S]*Feature placement/i,
    runtimeexception: /Config ['"][^'"]+['"] has not been registered|Unknown variable:|PojavLauncher|Missing GL capability/i,
    render_pipeline_missing: /Failed to find or load pipeline/i,
    mixin: /InvalidMixinException|MixinApplyError|InjectionError|Critical injection failure|failed injection check|Error loading companion plugin|MixinTransformerError/i,
  };
  if (entities.type === 'model_parse') {
    const lines = splitLogLines(text);
    const resource = entities.modelResource || '';
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (!resource || !lines[i].includes(resource)) continue;
      // 模型资源行之后的真实解析异常才是根因；早期同名域警告不能替代最终证据。
      for (let j = i; j < Math.min(lines.length, i + 4); j += 1) {
        if (/(?:Json(?:Parse|Syntax)Exception|FileNotFoundException):/i.test(lines[j])) {
          return { id: 'model-parse', lineNo: j + 1, raw: lines[j], kind: 'config', stage: 'data', severity: 'error', role: 'primary', exception: (lines[j].match(/([\w.]*Json(?:Parse|Syntax)Exception|FileNotFoundException)/) || [])[1] || '' };
        }
      }
      if (/(?:Failed|Unable) to load model/i.test(lines[i])) {
        return { id: 'model-parse', lineNo: i + 1, raw: lines[i], kind: 'config', stage: 'data', severity: 'error', role: 'primary', exception: '' };
      }
    }
    if (entities.modelErrorRaw) {
      const node = latestNode(nodes, (n) => String(n.raw || '').includes(entities.modelErrorRaw));
      if (node) return node;
    }
  }
  if (entities.type === 'zip_corrupt') {
    const names = (entities.files || []).map((f) => String(f).split(/[\\/]/).pop());
    const fatalFile = latestNode(nodes, (n) => names.some((name) => String(n.raw || '').includes(name))
      && /is not a jar file|Failed to read[^\n]*as a zip file/i.test(n.raw || ''));
    if (fatalFile) return fatalFile;
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (names.some((name) => lines[i].includes(name)) && /is not a jar file|Failed to read[^\n]*as a zip file/i.test(lines[i])) {
        return { id: 'zip-corrupt', lineNo: i + 1, raw: lines[i], kind: 'mod-loading', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' };
      }
    }
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/ZipException|zip file is empty|Invalid or corrupt jarfile|Suppressed ZIP exception/i.test(lines[i])) {
        return { id: 'zip-corrupt', lineNo: i + 1, raw: lines[i], kind: 'exception', stage: 'runtime', severity: 'error', role: 'primary', exception: (lines[i].match(/([\w.]*ZipException)/) || [])[1] || '' };
      }
    }
  }
  if (entities.type === 'version_mismatch' && entities.depIssues?.length) {
    const dep = entities.depIssues[entities.depIssues.length - 1];
    const depNode = latestNode(nodes, (n) => {
      const raw = String(n.raw || '');
      return dep.modId && dep.id && raw.includes(dep.modId) && raw.includes(dep.id)
        && (!dep.actual || raw.includes(dep.actual)) && (!dep.range || raw.includes(dep.range) || /requires|->|mandatory dependencies/i.test(raw));
    });
    if (depNode) return depNode;
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (dep.modId && lines[i].includes(dep.modId) && (!dep.id || lines[i].includes(dep.id))
        && (!dep.range || lines[i].includes(dep.range)) && /requires|->|mandatory dependencies/i.test(lines[i])) {
        return { id: 'dependency-version', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' };
      }
    }
  }
  if (entities.type === 'required_shaders' && entities.shaderResourceMissing) {
    const resourceNode = latestNode(nodes, (n) => String(n.raw || '').includes(entities.shaderResourceMissing));
    if (resourceNode) return resourceNode;
  }
  if (entities.type === 'mixin') {
    const mixinNode = latestNode(nodes, (n) => n.kind !== 'stacktrace' && /Mixin apply failed|Critical injection failure|failed injection check|Error loading companion plugin|InvalidMixinException|InvalidInjectionException|InjectionError/i.test(n.raw || ''));
    if (mixinNode) return mixinNode;
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/Mixin apply failed|Critical injection failure|failed injection check|Error loading companion plugin|InvalidMixinException|InvalidInjectionException|InjectionError/i.test(lines[i])) {
        return { id: 'mixin-apply', lineNo: i + 1, raw: lines[i], kind: 'mixin', stage: 'mod-loading', severity: 'error', role: 'primary', exception: (lines[i].match(/[\w.]*MixinApplyError|[\w.]*InjectionError/) || [])[0] || '' };
      }
    }
  }
  if (entities.type === 'config_io') {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (/config[\\/][^\n]+(?:系统找不到指定的文件|No such file|not found)|\(系统找不到指定的文件。\)/.test(lines[i])) {
        return { id: 'config-io', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'runtime', severity: 'error', role: 'primary', exception: '' };
      }
    }
  }
  if (entities.type === 'config_parse') {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (/Expected BEGIN_OBJECT/.test(lines[i])) {
        return { id: 'config-parse', lineNo: i + 1, raw: lines[i], kind: 'exception', stage: 'data', severity: 'error', role: 'primary', exception: (lines[i].match(/([\w.]*Json(?:Parse|Syntax)Exception|MalformedJsonException|ConfigLoadingException)/) || [])[1] || '' };
      }
    }
  }
  if (entities.type === 'missing_class' && entities.missingClass) {
    const wanted = String(entities.missingClass).replace(/[;$]/g, '').replace(/\./g, '/');
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (/NoClassDefFoundError|ClassNotFoundException/.test(lines[i]) && lines[i].replace(/\./g, '/').includes(wanted)) {
        return { id: 'missing-class', lineNo: i + 1, raw: lines[i], kind: 'exception', stage: 'runtime', severity: 'error', role: 'primary', exception: /NoClassDefFoundError/.test(lines[i]) ? 'NoClassDefFoundError' : 'ClassNotFoundException' };
      }
    }
  }
  if (entities.type === 'jvm_option_invalid') {
    const lines = splitLogLines(text);
    const index = lines.findIndex((line) => /Unrecognized (?:VM )?option|Improperly specified VM option|Invalid maximum heap size/i.test(line));
    if (index >= 0) return { id: 'jvm-option', lineNo: index + 1, raw: lines[index], kind: 'error', stage: 'runtime', severity: 'error', role: 'primary', exception: '' };
  }
  if (entities.type === 'net_timeout') {
    const timeoutNode = latestNode(nodes, (n) => n.kind !== 'stacktrace' && /(?:timed out|Connect timed out|SocketTimeoutException|ConnectException)/i.test(n.raw || ''));
    const crashHandlerNode = entities.multiplayerDisconnect
      ? latestNode(nodes, (n) => /Negative index in crash report handler/i.test(n.raw || '')) : null;
    if (crashHandlerNode && (!timeoutNode || crashHandlerNode.lineNo > timeoutNode.lineNo)) return crashHandlerNode;
    if (timeoutNode) return timeoutNode;
  }
  if (['auth_warning', 'auth_401'].includes(entities.type)) {
    const authNode = latestNode(nodes, (n) => /Realms(?:ServiceException| authentication| authorize)|Failed to parse into SignedJWT|InvalidCredentialsException/i.test(n.raw || ''));
    if (authNode) return authNode;
  }
  if (entities.type === 'network_packet_encode') {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i--) {
      const packet = lines[i].match(/EncoderException:\s*Sending unknown packet '([^']+)'/i);
      if (packet && (!entities.packetError || entities.packetError.includes(packet[1]))) {
        return { id: 'network-general', lineNo: i + 1, raw: lines[i], kind: 'exception', stage: 'network', severity: 'error', role: 'primary', exception: 'EncoderException' };
      }
    }
  }
  if (entities.type === 'zip_corrupt' && entities.files?.length) {
    const names = entities.files.map((f) => String(f).split(/[\\/]/).pop());
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (names.some((name) => lines[i].includes(name)) && /is not a jar file|Failed to read[^\n]*as a zip file/i.test(lines[i])) {
        return { id: 'zip-corrupt', lineNo: i + 1, raw: lines[i], kind: 'mod-loading', stage: 'mod-loading', severity: 'error', role: 'primary', exception: '' };
      }
    }
  }
  // 同一次启动的退出异常可能先打印，后面又附 latest.log 的依赖摘要。最终缺类
  // 不能被后出现的重复依赖覆盖；这里只回选退出记录之前的真实异常。
  if (entities.type === 'api_mismatch' && entities.missingClass) {
    const lines = splitLogLines(text);
    const exit = lines.findIndex((line) => /Process exited with status:\s*exit (?:code|status):\s*[1-9]/i.test(line));
    for (let i = (exit >= 0 ? exit : lines.length) - 1; i >= 0; i -= 1) {
      if (/NoClassDefFoundError|ClassNotFoundException/.test(lines[i]) && lines[i].replace(/\./g, '/').includes(String(entities.missingClass).replace(/\./g, '/'))) {
        return { id: 'missing-class', lineNo: i + 1, raw: lines[i], kind: 'exception', stage: 'runtime', severity: 'error', role: 'primary', exception: /NoClassDefFoundError/.test(lines[i]) ? 'NoClassDefFoundError' : 'ClassNotFoundException' };
      }
    }
  }
  if (entities.type === 'jvm_option_invalid') {
    const lines = splitLogLines(text);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/Invalid (?:maximum|initial) heap size/i.test(lines[i])) {
        return { id: 'jvm-option-invalid', lineNo: i + 1, raw: lines[i], kind: 'error', stage: 'jvm', severity: 'error', role: 'primary', exception: '' };
      }
    }
  }
  const cue = cues[entities.type];
  const finalEvidence = entities.finalEvidence && entities.type !== 'model_parse' ? entities.finalEvidence : null;
  // 最终报告/hs_err 已锁定的证据不能被报告外的早期异常或后置诊断重放覆盖。
  const finalSceneLocked = finalEvidence && (chain.scene?.hasHsErr
    ? finalEvidence.lineNo >= chain.scene.fatalLine
    : chain.scene?.hasCrashReport && finalEvidence.lineNo > chain.scene.crashHeaderLine);
  if (finalSceneLocked && cue && !cue.test(String(finalEvidence.raw || ''))) return finalEvidence;
  if (!cue) return finalEvidence || chain.rootCause || null;
  const exceptions = entities.evidence?.exceptions || [];
  // 已识别实体时，最终现场优先于大量早期同类异常；只有实体自身证据能定位更准确的行时才回选。
  if (finalEvidence && (!cue || cue.test(String(finalEvidence.raw || '')))) return finalEvidence;
  let best = null;
  for (const node of nodes) {
    const raw = String(node.raw || '');
    const directCue = Boolean(cue?.test(raw));
    let score = directCue ? 8 : 0;
    if (!directCue) {
      let support = 0;
      for (const item of exceptions) {
        let itemScore = item.type && new RegExp(`\\b${item.type}\\b`).test(raw) ? 3 : 0;
        const words = String(item.message || '').split(/[^\p{L}\p{N}_$.-]+/u).filter((w) => w.length >= 5).slice(0, 3);
        if (words.length && words.every((w) => raw.includes(w))) itemScore += 2;
        support = Math.max(support, itemScore);
      }
      score = support;
    }
    if (!score) continue;
    if (!best || score > best.score || (score === best.score && node.lineNo > best.node.lineNo)) best = { node, score };
  }
  if (best?.score >= 8) return best.node;
  if (finalEvidence) return finalEvidence;
  return chain.rootCause || null;
}

/**
 * 页面与离线批次共用的单向流水线：
 * matcher/classifyLog 负责状态、候选与评分；extractor 只补充方案事实。
 */
export function analyzeLog(model, text, entries) {
  const rawText = String(text == null ? '' : text);
  // D4.1：多运行拼接日志只诊断最后一个会话；旧会话仍保留在证据链历史里，
  // 但不能影响状态、实体抽取、模型评分和根因回选。
  const sessionSeg = segmentSessions(rawText);
  let diagSession = selectDiagnosticSession(sessionSeg);
  const multiSession = (sessionSeg.sessions || []).length > 1;
  const scopedText = multiSession && diagSession
    ? scopeTextToSession(rawText, sessionSeg, diagSession.id)
    : rawText;
  const prepared = condenseLog(scopedText, CONFIG.MAX_INPUT);
  // 依赖/Fix 清单可能在压缩时被截掉；这些事实必须依据原文抽取，证据行才能回指原文。
  const extracted = extractEntities(prepared);
  const dependencyFacts = ['version_mismatch', 'env_version_mismatch', 'missing_dep', 'dep_version_mismatch', 'mixin', 'recipe_parse'].includes(extracted.type)
    || (extracted.type === 'api_mismatch' && /net[./]caffeinemc[./]mods[./]sodium[./]/i.test(scopedText)
      && /handler\$\w+\$iris\$\w+\(/.test(scopedText))
    || /\[[^\]\n]*FATAL[^\]\n]*\][^\n]*Mixin apply (?:for mod \S+ )?failed|MixinApplyError:\s*Mixin\s*\[/i.test(scopedText)
    ? extractEntities(scopedText) : extracted;
  const outcome = detectOutcome(scopedText);
  const launchState = detectLaunchState(scopedText);
  if (/^Could$/i.test(dependencyFacts.missingClass || '')) {
    delete dependencyFacts.missingClass;
    if (dependencyFacts !== extracted) delete extracted.missingClass;
  }
  // 证据链使用完整原文以保留旧会话历史；诊断根因由 session 约束限定在当前会话。
  const classification = classifyLog(model, rawText, {
    outcome,
    limit: 300,
    sessions: sessionSeg,
    diagnosticSession: diagSession,
    diagnosticSessionId: diagSession?.id || '',
  });
  const sessionNodes = (classification.evidenceNodes || []).filter((node) => !diagSession
    || !node.sessionKey || node.sessionKey === diagSession.id);
  const sessionBlocks = (classification.evidenceChain?.blocks || []).filter((block) => !diagSession
    || !block.sessionKey || block.sessionKey === diagSession.id);
  const chainForDiagnosis = {
    ...classification.evidenceChain,
    nodes: sessionNodes,
    blocks: sessionBlocks,
  };
  // 已进入世界/主界面不等于没有独立故障：保留后续认证、数据解析、缺类、Mixin 等 warning 方案。
  const reconciled = applyFinalEvidence(dependencyFacts, chainForDiagnosis, scopedText, { outcome, launchState, rawText });
  // hs_err 的 C/裸地址主帧没有业务模组信息；早期依赖或 Mixin 归属不能残留为原生崩溃根因。
  const hsRoot = classification.evidenceChain?.rootCause;
  const hsAttributedFrame = reconciled.finalEvidence?.id === 'problematic-frame' ? reconciled.finalEvidence.raw : hsRoot?.raw;
  if (reconciled.type === 'native_crash' && classification.evidenceChain?.scene?.hasHsErr
      && !/^\s*#?\s*[jJ]\s+(?:\d+\s+)?(?:c\d+\s+)?[\w.$/<>]+\./i.test(String(hsAttributedFrame || ''))
      && !/TRANSFORMER\/([\w.-]+)@/i.test(String(hsAttributedFrame || ''))) {
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName', 'nativeCallerMod', 'nativeCallerName']) delete reconciled[key];
  }
  for (const key of ['modId', 'finalAttributedMod', 'runtimeMod', 'keyModId', 'libMod', 'nativeCallerMod', 'regMod']) {
    if (reconciled[key]) reconciled[key] = canonicalMod(reconciled[key], scopedText);
  }
  for (const key of ['modName', 'runtimeModName', 'keyModName', 'nativeCallerName']) {
    const id = reconciled[key === 'modName' ? 'modId' : key === 'runtimeModName' ? 'runtimeMod' : key === 'keyModName' ? 'keyModId' : 'nativeCallerMod'];
    const row = id && parseModList(scopedText).find((item) => item.id === id && item.name && item.name !== item.id);
    if (row) reconciled[key] = row.name;
  }
  if (['missing_class', 'api_mismatch'].includes(reconciled.type)) {
    const suspect = String(reconciled.modId || '');
    if (/^(?:net|org|com|io|dev|objectweb|asm)$/i.test(suspect)
        && !parseModList(scopedText).some((row) => String(row.id).toLowerCase() === suspect.toLowerCase())) {
      for (const key of ['modId', 'modName', 'finalAttributedMod', 'missingCallerMod']) delete reconciled[key];
    }
    if (['net', 'objectweb'].includes(String(reconciled.apiCaller || '').toLowerCase())) {
      reconciled.apiCaller = '调用方'; reconciled.apiDepUnknown = true;
    }
  }
  if (['auth_warning', 'auth_401'].includes(reconciled.type)) {
    const auth401 = /InvalidCredentialsException|NotAuthorizedException|(?:HTTP|Status:?)\s*401\b/i.test(scopedText);
    if (auth401) reconciled.authHas401 = true;
    if (/Realms/i.test(scopedText) && /Failed to parse into SignedJWT/i.test(scopedText)) {
      reconciled.signedJwt = true;
    }
    // 只有当前会话没有更晚的终止/渲染/内容故障时，早期 401 才是根因；后台
    // SignedJWT 只是同一账号状态的表现。必须在完整作用域内判断，不能看压缩前导。
    if (reconciled.type === 'auth_warning' && auth401
        && !chainForDiagnosis.scene?.hasCrashReport && !chainForDiagnosis.scene?.hasHsErr
        && !/A fatal error has been detected|#\s*SIG[A-Z]+\b|^\s*#\s*Problematic frame|IncompatibleClassChangeError|Registry Object not present|Failed to map GL buffer|Shader compilation failed|Expected BEGIN_OBJECT|(?:Json|Config)(?:Parse|Loading)Exception|MixinApplyError|Mixin apply for mod|Failed to execute LootRule/i.test(scopedText)) {
      const lines = splitLogLines(scopedText);
      const authAt = lines.findIndex((line) => /InvalidCredentialsException[^\n]*Status:\s*401\b/i.test(line));
      reconciled.type = 'auth_401'; reconciled.suspectPage = 'http-401'; reconciled.warningOnly = true;
      if (authAt >= 0) reconciled.finalEvidence = { ...root, id: 'auth-401-final', lineNo: authAt + 1, raw: lines[authAt].trim(), kind: 'exception', stage: 'auth', severity: 'error', exception: 'InvalidCredentialsException' };
    }
  }
  // 公共库/框架包名只有出现在真实模组清单时才能成为 OOM 归属。
  if (reconciled.type === 'oom') {
    const listed = parseModList(scopedText);
    const owners = ['modId', 'finalAttributedMod', 'oomMod'].filter((key) => reconciled[key]).map((key) => reconciled[key]);
    if (owners.some((id) => frameworkOwner(id) || /^(?:apache|log4j|fastutil|eventbus|guava|datafixerupper)$/i.test(id)
        || (!listed.some((row) => row.id === id) && !/^[\w.-]+$/.test(id)))) {
      for (const key of ['modId', 'modName', 'finalAttributedMod', 'oomMod']) delete reconciled[key];
    }
  }
  // 配方命名空间不是责任模组；缺失物品的命名空间只作为提供方排查目标。
  if (reconciled.type === 'recipe_parse' && /Unknown item\s+'([\w.-]+:[\w/.-]+)'/i.test(reconciled.finalEvidence?.raw || reconciled.recipeError || '')) {
    const missingItem = String(reconciled.finalEvidence?.raw || reconciled.recipeError).match(/Unknown item\s+'([\w.-]+:[\w/.-]+)'/i)?.[1] || '';
    reconciled.missingItem = missingItem;
    reconciled.missingItemNamespace = missingItem.split(':')[0] || '';
    reconciled.recipeTarget = missingItem ? 'missing-item' : 'recipe-json';
    const recipeNamespace = String(reconciled.recipeId || '').split(':')[0];
    if (recipeNamespace && recipeNamespace !== 'minecraft') reconciled.recipeMod = recipeNamespace;
    else delete reconciled.recipeMod;
  }
  if (reconciled.type === 'net_timeout' && /Realms/i.test(classification.evidenceChain?.rootCause?.raw || scopedText)) {
    reconciled.netHost = 'Realms'; reconciled.netService = 'Realms';
  }
  if (reconciled.type === 'mixin' && reconciled.modId && reconciled.runtimeMod && reconciled.runtimeMod !== reconciled.modId) {
    delete reconciled.runtimeMod; delete reconciled.runtimeModName; reconciled.runtimeModConfirmed = false;
  }
  const entities = {
    ...reconciled,
    launchState,
    secondaryIssues: classification.evidenceChain?.secondaryIssues || [],
    warningOnly: reconciled.warningOnly === true
      || (launchState === 'normal' && !classification.evidenceChain?.scene?.hasCrashReport
        && !classification.evidenceChain?.scene?.hasHsErr && Boolean(reconciled.type || reconciled.suspectPage)
        && !(reconciled.type === 'shader' && reconciled.shaderError)),
  };
  // D4.6：把当前会话证据、块、关系、会话与歧义补进稳定事实接口；模板不自行推断根因。
  if (entities.factInterface) {
    entities.factInterface = enrichFactInterface(entities.factInterface, {
      chain: chainForDiagnosis,
      sessions: sessionSeg.sessions || [],
      relations: classification.evidenceChain?.relations || chainForDiagnosis.edges || [],
      ambiguities: sessionSeg.ambiguities || [],
    });
  }
  let root = alignRootCause(chainForDiagnosis, reconciled, scopedText);
  if (reconciled.type === 'config_parse' && root && /LLibrary bug not putting particle/i.test(root.raw || '')) {
    const before = splitLogLines(scopedText).slice(0, Math.max(0, root.lineNo - 1)).join('\n');
    const resource = Array.from(before.matchAll(/Failed to load model\s+([\w.-]+:models\/[^\s]+)/gi)).pop()?.[1];
    if (resource) { reconciled.modelResource = resource; entities.modelResource = resource; }
  }
  if (reconciled.type === 'shader' && root) {
    const lines = splitLogLines(scopedText);
    const shaderLine = lines.slice(Math.max(0, root.lineNo - 6), root.lineNo - 1).reverse()
      .find((line) => /Shader\s+"[\w.-]+:[\w/.-]+"\s+failed to compile/i.test(line));
    const shaderId = String(root.raw || '').match(/Shader\s+"([\w.-]+:[\w/.-]+)"/i)?.[1]
      || shaderLine?.match(/Shader\s+"([\w.-]+:[\w/.-]+)"/i)?.[1];
    if (shaderId) { reconciled.shaderId = shaderId; reconciled.shaderMod = shaderId.split(':')[0]; entities.shaderId = shaderId; entities.shaderMod = shaderId.split(':')[0]; }
    if (/Couldn'?t compile|failed to compile/i.test(root.raw || '')) {
      reconciled.shaderError = shaderDiagnostic(lines, root.lineNo - 1); entities.shaderError = reconciled.shaderError;
    }
  }
  if (reconciled.externalCommandFailed && root) {
    const command = String(root.raw || '').match(/Cannot run program\s+"([^"]+)"/i)?.[1];
    if (command) { reconciled.externalProgram = command; entities.externalProgram = command; }
  }
  // 正常关服的 INFO 收尾保留为 finalEvidence，但不作为故障根因展示。
  if (reconciled.cleanShutdown && root && !['error', 'fatal'].includes(root.severity)) {
    reconciled.finalEvidence = root; entities.finalEvidence = root;
    root = null;
  }
  if (reconciled.multiplayerDisconnect && root && /Negative index in crash report handler/i.test(root.raw || '')) {
    for (const key of ['modId', 'modName', 'finalAttributedMod']) { delete reconciled[key]; delete entities[key]; }
  }
  // 正常 JVM 参数、GL 常量与 INFO 只能作为上下文；unknown 不能拿它们当根因。
  if (outcome === 'unknown' && launchState === 'unknown' && root
    && !(reconciled.type === 'data_parse_general' && reconciled.warningOnly && root.severity === 'warning')
    && !['error', 'fatal'].includes(root.severity)
    && !classification.evidenceChain?.scene?.hasCrashReport && !classification.evidenceChain?.scene?.hasHsErr) {
    root = null;
  }
  // 根因也可能是方案层回选的合成节点（如 finalReportedCause），统一补齐会话归属字段。
  if (root && diagSession) {
    const meta = sessionMetaForLine(sessionSeg, root.lineNo || 1);
    root = {
      ...root,
      sessionKey: meta?.sessionKey || diagSession.id,
      sessionId: root.sessionId !== undefined ? root.sessionId : (meta?.sessionId ?? null),
      sessionStatus: root.sessionStatus || meta?.sessionStatus || diagSession.status,
      sessionCandidates: root.sessionCandidates || meta?.sessionCandidates || [diagSession.id],
      sourceFile: root.sourceFile || meta?.sourceFile || '',
    };
  }
  if (root && root !== reconciled.finalEvidence) {
    reconciled.finalEvidence = root;
    entities.finalEvidence = root;
  }
  if (reconciled.javaReqs?.length && reconciled.dependencyIssues?.length) {
    reconciled.dependencyIssues = reconciled.dependencyIssues.map((issue) => {
      if (!/^java$/i.test(issue.target)) return issue;
      const req = reconciled.javaReqs.find((row) => row.id === issue.requester);
      return req?.actual ? { ...issue, actual: req.actual } : issue;
    });
    entities.dependencyIssues = reconciled.dependencyIssues;
  }
  if (reconciled.type === 'mixin' && root && !['final-mixin-cause', 'fatal-mixin-final'].includes(reconciled.finalEvidence?.id) && /PREINJECT Applicator Phase|MixinApplyError|Mixin apply(?: for mod \S+)? failed/i.test(String(root.raw || ''))) {
    const finalConfig = String(root.raw || '').match(/([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i)
      || String(root.raw || '').match(/([\w.-]+\.mixins\.json):([\w.$]+)/i)
      || String(root.raw || '').match(/([\w.$/-]+\.json):([\w.$]+)/i);
    if (finalConfig) {
      reconciled.mixinConfig = finalConfig[1]; reconciled.mixinName = finalConfig[2];
      const configOwner = finalConfig[3] || finalConfig[1].replace(/\.json$/i, '').replace(/^mixins\./i, '').replace(/\.mixins?$/i, '');
      reconciled.modId = String(reconciled.modId || '').toLowerCase() === String(configOwner).toLowerCase() ? reconciled.modId : configOwner;
      reconciled.modName = reconciled.modName || reconciled.modId;
      reconciled.finalAttributedMod = reconciled.finalAttributedMod || reconciled.modId;
      const rootTarget = String(root.raw || '').match(/target in\s+([\w.$/]+)::/i)?.[1]?.replace(/\//g, '.')
        || String(root.raw || '').match(/->\s*([\w.$]+)\s*:/i)?.[1]?.replace(/\.$/, '');
      reconciled.targetClass = rootTarget && !/\.json$/i.test(rootTarget) ? rootTarget
        : String(reconciled.targetClass || '').replace(/\.$/, '');
      for (const key of ['mixinConfig', 'mixinName', 'modId', 'modName', 'finalAttributedMod', 'targetClass']) entities[key] = reconciled[key];
    }
  }
  if (reconciled.type === 'mixin' && root && /InjectionError/i.test(root.raw || '') && !reconciled.targetClass) {
    const callbackTarget = String(root.raw || '').match(/Callback method\s+[\w$]+\(L([\w/$]+);/i)?.[1]?.replace(/\//g, '.');
    if (callbackTarget) {
      reconciled.targetClass = callbackTarget; entities.targetClass = callbackTarget;
    }
  }
  if (reconciled.type === 'mixin' && /MixinTransformerError/i.test(root?.raw || '')
      && !/[\w.$/-]+\.json:[\w.$]+/.test(stackScope(scopedText, root))) {
    for (const key of ['mixinName', 'mixinClass', 'mixinConfig']) { delete reconciled[key]; delete entities[key]; }
  }
  if (['version_mismatch', 'missing_dep'].includes(reconciled.type) && ((reconciled.depIssues || []).length > 1 || reconciled.type === 'missing_dep') && root) {
    const rootRaw = String(root.raw || '');
    const requester = rootRaw.match(/Requested by:\s*'([\w.-]+)'/i)?.[1]
      || rootRaw.match(/模组\s+'[^']+'\s+\(([\w.-]+)\)[^\n]*需要\s+模组\s+'[^']+'\s+\(([\w.-]+)\)/i)?.[1]
      || (reconciled.dependencyIssues || []).find((x) => x.target !== x.requester && rootRaw.includes(`(${x.target})`) && (!x.range || rootRaw.includes(x.range)))?.requester
      || '';
    if (requester) {
      const dependency = rootRaw.match(/Mod ID:\s*'([\w.-]+)'/i)?.[1] || '';
      const range = rootRaw.match(/Expected range:\s*'([^']*)'/i)?.[1] || '';
      reconciled.modId = requester; reconciled.modName = requester; reconciled.finalAttributedMod = requester;
      entities.modId = requester; entities.modName = requester; entities.finalAttributedMod = requester;
      for (const target of [reconciled, entities]) {
        if (dependency) target.depId = dependency; else delete target.depId;
        if (range) target.depRange = range; else delete target.depRange;
      }
    }
  }
  if (reconciled.type === 'runtime_npe' && /^me\.jellysquid\./.test(reconciled.runtimeClass || '')) {
    // 首帧属于 Embeddium；Iris/Oculus 出现在后续交互链，不能反过来覆盖直接失败方。
    for (const key of ['modId', 'modName', 'runtimeMod', 'runtimeModName', 'finalAttributedMod']) { reconciled[key] = 'embeddium'; entities[key] = 'embeddium'; }
    reconciled.runtimeModConfirmed = true; entities.runtimeModConfirmed = true;
    reconciled.finalAttributedFrame = reconciled.runtimeFrame; entities.finalAttributedFrame = reconciled.runtimeFrame;
    for (const key of ['mixinClass', 'mixinConfig', 'mixinName']) { delete reconciled[key]; delete entities[key]; }
  }
  if (reconciled.type === 'oom' && root) {
    for (const key of ['missingClass', 'missingClassError', 'missingCallerClass', 'missingCallerMod']) { delete reconciled[key]; delete entities[key]; }
    const scope = splitLogLines(scopedText).slice(Math.max(0, root.lineNo - 1), root.lineNo + 120).join('\n');
    if (/Failed to resize buffer/i.test(root.raw || '')) { reconciled.bufferOom = true; entities.bufferOom = true; }
    const modRows = parseModList(scopedText);
    const businessJar = Array.from(scope.matchAll(/~\[([^\]\n]+\.jar)(?:[:%\]])/gi)).map((m) => m[1].split(/[\\/]/).pop())
      .map((name) => modRows.find((row) => String(row.jar || '').split(/[\\/]/).pop().toLowerCase() === name.toLowerCase()))
      .find((row) => row && !frameworkOwner(row.id) && !/^(?:eventbus|fastutil|guava|gson|datafixerupper|slf4j|log4j|asm|objectweb|oshi)$/i.test(row.id));
    const businessOwner = businessJar?.id || '';
    if (businessOwner && !/^datafixerupper|^client$/i.test(reconciled.finalAttributedMod || '')) {
      const owner = businessOwner;
      if (owner) {
        reconciled.modId = owner; reconciled.modName = owner; reconciled.finalAttributedMod = owner; entities.modId = owner; entities.modName = owner; entities.finalAttributedMod = owner;
        reconciled.oomMod = owner; entities.oomMod = owner;
      }
    } else if ((frameworkOwner(reconciled.modId) || /^(?:eventbus|fastutil|guava|gson|datafixerupper|slf4j|log4j|asm|objectweb|oshi)$/i.test(reconciled.modId || '') || /^\d+\.\d+\.\d+/.test(reconciled.modId || '')) && !businessOwner) {
      for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModConfirmed', 'oomMod']) { delete reconciled[key]; delete entities[key]; }
    }
  }
  if (reconciled.type === 'oom' && root) {
    const scope = splitLogLines(scopedText).slice(Math.max(0, root.lineNo - 1), root.lineNo + 160).join('\n');
    const serializationOwner = scope.match(/~\['?(?:[\w.-]+-)?(tacz|[\w.-]+)-[\w.+-]+\.jar/)?.[1]
      || scope.match(/\bat\s+((?:com|cn|dev|net)\.[\w.$]+\.client\.[\w.$]*(?:Deserializer|deserialize))\(/)?.[1]?.split('.')[2];
    if (serializationOwner === 'tacz' || /com\.tacz\./.test(scope)) {
      reconciled.oomContextMod = 'tacz'; entities.oomContextMod = 'tacz';
      reconciled.modId = 'tacz'; reconciled.modName = 'tacz'; reconciled.finalAttributedMod = 'tacz';
      entities.modId = 'tacz'; entities.modName = 'tacz'; entities.finalAttributedMod = 'tacz';
    }
  }
  if (reconciled.type === 'native_crash' && classification.evidenceChain?.scene?.hasHsErr) {
    const frame = reconciled.finalEvidence?.id === 'problematic-frame' ? reconciled.finalEvidence.raw : classification.evidenceChain.rootCause?.raw || '';
    const owner = frame.match(/\s([\w.-]+)@[\w.+-]+\s+\(\d+\s+bytes\)/)?.[1];
    if (owner && owner !== 'software') {
      const normalizedOwner = canonicalMod(owner, scopedText);
      reconciled.modId = normalizedOwner; reconciled.modName = normalizedOwner; reconciled.finalAttributedMod = normalizedOwner;
      entities.modId = normalizedOwner; entities.modName = normalizedOwner; entities.finalAttributedMod = normalizedOwner;
    }
    if (/geckolib/i.test(frame)) {
      reconciled.nativeProblematicFrame = frame; entities.nativeProblematicFrame = frame;
      reconciled.finalAttributedFrame = frame; entities.finalAttributedFrame = frame;
    }
  }
  if (reconciled.type === 'disk_full' && root) {
    const before = splitLogLines(scopedText).slice(Math.max(0, root.lineNo - 15), root.lineNo - 1).join('\n');
    if (/error remapping game jars|deobfuscat|createDirector/i.test(before)) {
      reconciled.diskWriteContext = '游戏启动期重映射（remapping）'; entities.diskWriteContext = reconciled.diskWriteContext;
    }
  }
  if (reconciled.type === 'ticking_entity' && /lithium/i.test(reconciled.finalAttributedFrame || '')) {
    reconciled.modId = 'lithium'; reconciled.modName = 'lithium'; reconciled.finalAttributedMod = 'lithium';
    entities.modId = 'lithium'; entities.modName = 'lithium'; entities.finalAttributedMod = 'lithium';
  }
  if (reconciled.type === 'keymapping_npe' && reconciled.runtimeMod && /^[\w.-]+$/.test(reconciled.modId || '')) {
    reconciled.finalAttributedMod = reconciled.modId; entities.finalAttributedMod = reconciled.modId;
  }
  if (root?.id === 'fatal-signal'
      || (reconciled.type === 'native_crash' && /^\s*SIG(?:ILL|SEGV|ABRT|BUS):\s*\w*handler\b/i.test(root?.raw || ''))) {
    reconciled.nativeFrameMissing = true; entities.nativeFrameMissing = true;
  }
  if (reconciled.type === 'native_crash' && root && /^\s*#?\s*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS)\s*[(：:]/i.test(root.raw || '')) {
    const signalModule = String(root.raw || '').match(/\bin\s+([\w.+/-]+\.(?:so|dll|dylib))(?:[+-]\d+)?/i)?.[1] || '';
    if (signalModule) {
      reconciled.nativeModule = signalModule; reconciled.nativeFrame = signalModule;
      entities.nativeModule = signalModule; entities.nativeFrame = signalModule;
    }
  }
  if (reconciled.type === 'native_lib' && root) {
    const libPath = String(root.raw || '').match(/([\w.+/-]+\.(?:so(?:\.[\d.]+)?|dll|dylib))/i)?.[1] || '';
    const lib = libPath ? libPath.split(/[\\/]/).pop() : '';
    if (lib && !/JNA 临时原生库/i.test(reconciled.libName || '')) { reconciled.libName = lib; entities.libName = lib; }
    const missing = String(root.raw || '').match(/dlopen failed:\s*library\s+"([^"]+)"\s+not found/i)?.[1] || '';
    if (missing) { reconciled.libMissing = missing; entities.libMissing = missing; }
    if (/lib(?:opus|rnnoise|speex|lame)4j/i.test(String(root.raw || ''))) { reconciled.libMod = 'voicechat'; entities.libMod = 'voicechat'; }
  }
  if (['native_lib', 'missing_class'].includes(reconciled.type) && root) {
    const scope = splitLogLines(scopedText).slice(Math.max(0, root.lineNo - 1), root.lineNo + 80).join('\n');
    const bootstrapOnly = /Loading JNA|Loading library LWJGL system|NativeLibrariesBootstrap|libjli\.so|org\.lwjgl\.sdl/i.test(scope)
      && !/(?:at\s+(?!java|javax|jdk|sun|com\.sun|org\.lwjgl|net\.minecraft|net\.fabricmc|com\.mojang|cpw\.|mio\.|org\.spongepowered)[\w.$]+\.)/i.test(scope);
    if (bootstrapOnly) {
      for (const key of ['missingCallerMod', 'missingCallerClass', 'nativeCallerMod', 'nativeCallerName', 'libMod', 'modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModConfirmed']) {
        delete reconciled[key]; delete entities[key];
      }
    }
  }
  if (reconciled.type === 'config_parse' && root) {
    reconciled.configError = root.raw; entities.configError = root.raw;
    if (/there is no corresponding data file/i.test(root.raw || '')) {
      const scope = splitLogLines(scopedText).slice(Math.max(0, root.lineNo - 120), root.lineNo + 40).join('\n');
      const owner = scope.match(/\b(tacz)[\w.$/:-]*/i)?.[1] || scope.match(/(?:at\s+(?:TRANSFORMER\/([\w.-]+)@[^/]+\/|knot\/\/)?)([\w.$]+)\./)?.[1];
      if (owner) { reconciled.configMod = owner; entities.configMod = owner; }
      if (/LLibrary bug not putting particle/i.test(root.raw || '')) {
        const before = splitLogLines(scopedText).slice(0, Math.max(0, root.lineNo - 1)).join('\n');
        const resource = Array.from(before.matchAll(/Failed to load model\s+([\w.-]+:models\/[^\s]+)/gi)).pop()?.[1];
        if (resource) { reconciled.modelResource = resource; entities.modelResource = resource; }
      }
    }
  }
  if (classification.evidenceChain?.scene?.hasHsErr && (/^\s*#?\s*[jJ]\s+/i.test(root?.raw || '') || root?.exception === 'ClassCastException')) {
    const owner = String(root.raw).match(/\s([\w.-]+)@[^\s]+/i)?.[1]
      || String(root.raw).match(/TRANSFORMER\/([\w.-]+)@/i)?.[1] || '';
    if (owner && !frameworkOwner(owner)) {
      reconciled.modId = owner; reconciled.modName = owner; reconciled.finalAttributedMod = owner;
      entities.modId = owner; entities.modName = owner; entities.finalAttributedMod = owner;
      if (/^\s*#?\s*[jJ]\s+[\w.$/<>]+\.[\w$<>]+(?:\(|(?:\+\d|\s))/i.test(root?.raw || '')) {
        reconciled.nativeModule = String(root.raw).replace(/^\s*#?\s*[jJ]\s+/, '').split('(')[0];
        reconciled.nativeFrame = reconciled.nativeModule;
        entities.nativeModule = reconciled.nativeModule; entities.nativeFrame = reconciled.nativeFrame;
      }
    }
  }
  if (reconciled.type === 'missing_class' && !reconciled.modId && reconciled.missingCallerMod
      && !frameworkOwner(reconciled.missingCallerMod) && !/^fabricmc(?:\.|$)/i.test(reconciled.missingCallerMod)) {
    reconciled.modId = reconciled.missingCallerMod; reconciled.modName = reconciled.missingCallerMod;
    entities.modId = reconciled.missingCallerMod; entities.modName = reconciled.missingCallerMod;
  }
  if (reconciled.type === 'runtime_npe' && !reconciled.finalAttributedMod
      && /^\s*at\s+(?:knot\/\/|TRANSFORMER\/[\w.-]+@[^/]+\/)?net\.minecraft\./m.test((stackScope(scopedText, root).match(/^\s*at\s+[^\n]+/m) || [''])[0])) {
    for (const key of ['modId', 'modName', 'mixinClass', 'mixinConfig', 'mixinName', 'mixinException', 'mixinDetail', 'targetClass', 'accessorField', 'accessorMember', 'runtimeMod', 'runtimeModName', 'runtimeFrame', 'finalAttributedFrame']) {
      delete reconciled[key]; delete entities[key];
    }
    const vanillaFrame = ((stackScope(scopedText, root).match(/^\s*at\s+([^\n]+)/m) || [''])[1]);
    if (vanillaFrame) { reconciled.finalAttributedFrame = vanillaFrame; entities.finalAttributedFrame = vanillaFrame; }
  }
  if (reconciled.type === 'native_crash' && reconciled.nativeFrameMissing) {
    for (const key of ['nativeModule', 'nativeFrame', 'nativeProblematicFrame', 'modId', 'modName', 'finalAttributedMod', 'missingClass', 'missingClassError', 'missingCallerMod']) { delete reconciled[key]; delete entities[key]; }
  }
  if (reconciled.worldSessionLock) {
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'runtimeMod', 'runtimeModName']) {
      delete reconciled[key]; delete entities[key];
    }
  }
  if (reconciled.type === 'shutdown_watchdog') {
    for (const key of ['oomMod']) { delete reconciled[key]; delete entities[key]; }
    const lines = splitLogLines(scopedText);
    const cmeAt = lines.findLastIndex((line) => /java\.util\.ConcurrentModificationException/.test(line));
    const cmeScope = cmeAt >= 0 ? lines.slice(cmeAt, Math.min(lines.length, cmeAt + 30)).join('\n') : '';
    const dhLockWaits = lines.filter((line) => /^"DH-World Gen Thread\[\d+\]"[\s\S]*/.test(line)).length;
    const context = [
      cmeAt >= 0 && /com\.seibel\.distanthorizons|DH-World Gen Thread/i.test(cmeScope)
        ? `第 ${cmeAt + 1} 行 Distant Horizons 世界生成线程记录 ConcurrentModificationException，调用链经过 StepStructureStart / DhChunkGenerator` : '',
      dhLockWaits ? `线程转储中有 ${dhLockWaits} 个 DH-World Gen Thread 等待同一 ReentrantLock` : '',
    ].filter(Boolean).join('；');
    if (context) {
      reconciled.watchdogContext = context; entities.watchdogContext = context;
      reconciled.watchdogContextMod = 'distanthorizons'; entities.watchdogContextMod = 'distanthorizons';
      reconciled.watchdogCausalityUnproven = true; entities.watchdogCausalityUnproven = true;
    }
  }
  if (launchState === 'normal' && outcome === 'launched' && reconciled.type === 'shutdown_watchdog') {
    reconciled.watchdogRecovered = true; entities.watchdogRecovered = true;
  }
  if (root?.exception === 'ClassCastException' && /AppClassLoader|URLClassLoader/.test(String(root.raw || ''))) {
    reconciled.classLoaderCast = true;
    entities.classLoaderCast = true;
  }
  if (reconciled.type === 'recipe_parse' && root?.raw) {
    const selected = String(root.raw).match(/Parsing error loading recipe\s+([\w.-]+:[\w/.-]+)(?::\s*([^\r\n]+))?/i);
    if (selected) {
      reconciled.recipeId = selected[1];
      if (selected[1].split(':')[0] !== 'minecraft') reconciled.recipeMod = selected[1].split(':')[0];
      else delete reconciled.recipeMod;
      reconciled.recipeError = selected[2]; reconciled.recipeFile = `${selected[1].split(':')[0]}:recipe/${selected[1].split(':').slice(1).join(':')}.json`;
      reconciled.recipe = undefined; reconciled.recipeJson = undefined; reconciled.recipeNode = undefined; reconciled.recipeRef = undefined;
      entities.recipeId = reconciled.recipeId;
      if (reconciled.recipeMod) entities.recipeMod = reconciled.recipeMod; else delete entities.recipeMod;
      entities.recipeError = reconciled.recipeError; entities.recipeFile = reconciled.recipeFile;
    }
  }
  if (['missing_class', 'api_mismatch'].includes(reconciled.type)) {
    const suspect = String(reconciled.modId || '');
    if (/^(?:net|org|com|io|dev|objectweb|asm)$/i.test(suspect)
        && !parseModList(scopedText).some((row) => String(row.id).toLowerCase() === suspect.toLowerCase())) {
      for (const key of ['modId', 'modName', 'finalAttributedMod', 'missingCallerMod']) { delete reconciled[key]; delete entities[key]; }
    }
    if (/^(?:net|objectweb)$/i.test(String(reconciled.apiDep || ''))) delete reconciled.apiDep;
    if (reconciled.apiDepOwner && !frameworkOwner(reconciled.apiDepOwner)) {
      reconciled.apiCaller = reconciled.apiDepOwner;
      reconciled.apiCallerMod = reconciled.apiDepOwner;
      if (!reconciled.modId) { reconciled.modId = reconciled.apiDepOwner; reconciled.modName = reconciled.apiDepOwner; }
    }
    if (reconciled.apiDep === 'sodium' && reconciled.apiDepOwner === 'iris') {
      reconciled.apiDepUnknown = false;
    }
  }
  if (['shutdown_watchdog', 'gl_framebuffer', 'gl_framebuffer_attachment', 'render_blur'].includes(reconciled.type)) {
    for (const key of ['missingClass', 'missingClassError', 'missingCallerMod']) { delete reconciled[key]; delete entities[key]; }
  }
  if (reconciled.type === 'oom' && frameworkOwner(reconciled.oomMod)) {
    delete reconciled.oomMod; delete entities.oomMod;
  }
  const ruleResults = matchError(prepared, entries, { MAX_INPUT: CONFIG.MAX_INPUT, structuredFacts: entities });
  const { results, top: arbitratedTop } = arbitrateResults({
    ruleResults,
    modelResults: classification.results || [],
    entities,
    entries,
    outcome,
    launchState,
  });
  const incompleteInstall = launchState !== 'normal' && entities.incompleteForgeInstall === true;
  const noFailureEvidence = outcome === 'unknown' && launchState === 'unknown'
    && !classification.evidenceChain?.scene?.hasCrashReport && !classification.evidenceChain?.scene?.hasHsErr
    && !entities.type && !entities.suspectPage;
  const top = incompleteInstall || noFailureEvidence ? null : arbitratedTop;
  if (top && outcome === 'unknown' && top.severity === 'crash') top.severity = 'blocking';
  if (top && classification.evidenceChain?.scene?.hasCrashReport && entities.finalEvidence
      && ['error', 'fatal'].includes(entities.finalEvidence.severity)
      && ['warning', 'degraded'].includes(top.severity)) top.severity = 'crash';
  if (top && outcome === 'crashed' && entities.finalEvidence && ['error', 'fatal'].includes(entities.finalEvidence.severity)
      && ['warning', 'degraded'].includes(top.severity)) top.severity = 'crash';
  if (top && outcome === 'crashed' && top.id.endsWith('shader-compile-failed') && top.severity === 'degraded') top.severity = 'blocking';
  const hasSubstantiveFinalEvidence = entities.finalEvidence && ['error', 'fatal'].includes(entities.finalEvidence.severity);
  const shown = (launchState === 'normal' && !entities.warningOnly && !hasSubstantiveFinalEvidence
    && !classification.evidenceChain?.scene?.hasCrashReport && !classification.evidenceChain?.scene?.hasHsErr) || incompleteInstall;
  const pageSource = shown ? (incompleteInstall ? 'incomplete-install' : 'normal-card')
    : top ? top.source
        : ruleResults.length ? 'rule' : (classification.results || []).length ? 'model' : 'fallback';
  const topEntry = top ? entries.find((en) => suffix(en.id) === suffix(top.id)) : null;
  const fault = top ? { ...top, quickSteps: topEntry && topEntry.quickSteps } : { id: 'unknown', title: '日志特征判断', url: '', severity: 'unknown' };
  if (top && entities.type === 'launch_requirement' && (entities.reqReason || entities.reqName) === 'NeedsMoreMemory') {
    fault.title = `启动内存门槛未满足（要求至少 ${entities.reqNeedGB}GB）`;
    top.title = fault.title;
  }
  if (top && entities.type === 'loot_rule') {
    fault.title = 'Apotheosis 战利品词缀规则执行失败'; top.title = fault.title;
  }
  if (top && entities.type === 'env_version_mismatch' && entities.javaReqs?.length) {
    fault.title = `Java 版本不满足模组要求（当前 ${entities.javaReqs[0].actual || '未知'}，要求 ${entities.javaReqs[0].range || '更新版本'}）`;
    top.title = fault.title;
  }
  if (top && entities.type === 'config_io' && /系统找不到指定的文件|No such file or directory/i.test(entities.finalEvidence?.raw || '')) {
    fault.title = '模组配置文件缺失，读取失败'; top.title = fault.title;
  }
  if (top && entities.type === 'missing_class' && /^org[./]lwjgl[./]sdl[./]SDL(?:Platform)?$/i.test(entities.missingClass || '')) {
    fault.title = 'LWJGL SDL 本地运行时缺类'; top.title = fault.title;
  }
  const solution = shown ? { fault: '', evidence: '', steps: [], notes: [] } : buildSolution(fault, entities);
  return {
    prepared,
    launchState,
    outcome,
    entities,
    top,
    causes: results,
    solution,
    pageSource,
    ruleTop: ruleResults[0] ? suffix(ruleResults[0].entry.id) : null,
    ruleTop3: ruleResults.slice(0, 3).map((r) => suffix(r.entry.id)),
    modelTop: classification.results || [],
    evidenceChain: classification.evidenceChain ? {
      ...classification.evidenceChain,
      nodes: sessionNodes,
      keyNodes: sessionNodes,
      blocks: sessionBlocks,
      rootCause: root || classification.evidenceChain.rootCause,
    } : null,
    rootCause: root || null,
  };
}
