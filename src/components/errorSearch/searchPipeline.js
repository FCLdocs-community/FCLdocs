import { CONFIG, condenseLog, detectLaunchState, detectOutcome, matchError } from './matcher.js';
import { classifyLog } from './localModel.js';
import { extractEntities, buildSolution } from './solutions.js';
import { arbitrateResults } from './arbitration.js';
import { ENTITY_LABEL } from './entityLabels.js';
import { splitLogLines } from './logLines.js';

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
const realFrameOwner = (scope, allText = '') => {
  const text = String(scope || '');
  const modListText = `${text}\n${String(allText || '')}`;
  const transformed = Array.from(text.matchAll(/TRANSFORMER\/([\w.-]+)@[\w.+-]+\//gi)).map((m) => m[1])
    .find((id) => !/^(?:minecraft|forge|neoforge|fabric|fml|fmlloader|java|jdk)$/i.test(id));
  if (transformed) return transformed;
  const jarOwner = (text.match(/~\[([\w.-]+)-[\w.+-]+\.jar:/i) || [])[1];
  if (jarOwner) return jarOwner;
  const knotFrame = text.match(/knot\/\/([\w.$]+)\.[\w$<>]+\(/i)?.[1] || '';
  const segments = knotFrame.split('.');
  for (let i = 1; i < segments.length; i++) {
    const id = segments[i];
    if (/^(?:minecraft|forge|neoforge|fabric|fml|fmlloader|java|jdk|client|server|common|api|mod|util|utils|core)$/i.test(id)) continue;
    if (new RegExp(`(?:Mod ID:\\s*|^\\s*-\\s*)${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`, 'im').test(modListText)) return id;
  }
  return '';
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
  shadercompileexception: 'shader',
  unsupportedclassversionerror: 'class_version',
  ioexception: 'ioexception',
  eofexception: 'ioexception',
  backendcreationexception: 'window_context_failed',
};

function applyFinalEvidence(entities, chain, text = '', state = {}) {
  if (!chain?.rootCause || !['error', 'fatal'].includes(chain.rootCause.severity)) return entities;
  // 原始日志中的可恢复探测不能被压缩窗口或末尾认证警告覆盖。
  if (!state.launchState || state.launchState === 'unknown') {
    const probeAt = text.search(/Failed to launch driver probe/i);
    const backendAt = text.search(/Backend library:\s*LWJGL version/i);
    if (probeAt >= 0 && backendAt > probeAt && !chain.scene?.hasCrashReport && !chain.scene?.hasHsErr) {
      return { ...entities, type: 'driver_probe_warning', warningOnly: true, suspectPage: 'vulkan-backend-init-warning', finalEvidence: chain.rootCause,
        driverProbeRaw: (text.match(/[^\r\n]*Failed to launch driver probe[^\r\n]*(?:\r?\n[^\r\n]*UnsatisfiedLinkError:[^\r\n]*)?/i) || [''])[0].trim(),
        driverBackendRaw: (text.match(/[^\r\n]*Backend library:\s*LWJGL version[^\r\n]*/i) || [''])[0].trim() };
    }
  }
  const root = chain.rootCause;
  const rootRaw = String(root.raw || '');
  const ex = String(root.exception || '').toLowerCase();
  const finalFailure = state.outcome === 'crashed' || state.launchState === 'failed';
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
  if (entities.nativeInitializer && (['native', 'native-crash'].includes(root.kind) || ex === 'exceptionininitializererror')) return { ...entities, finalEvidence: root };
  if (finalFailure && chain.scene?.hasCrashReport && root.lineNo > chain.scene.crashHeaderLine) {
    const jnaScope = splitLogLines(text).slice(Math.max(0, root.lineNo - 1), root.lineNo + 24).join('\n');
    const jna = /incompatible JNA native library[\s\S]{0,300}?Expected:\s*([\w.-]+)[\s\S]{0,120}?Found:\s*([\w.-]+)/i.exec(jnaScope);
    if (jna) return { ...entities, type: 'jna_native_mismatch', finalEvidence: root, jnaExpected: jna[1], jnaFound: jna[2],
      jnaPath: (jnaScope.match(/\(at\s+([^)]+libjnidispatch\.so)\)/i) || [])[1] || '', suspectPage: undefined };
  }
  if (finalFailure && ['mod_init_crash', 'runtime_npe', 'runtimeexception', 'illegalargumentexception', 'illegalstateexception', 'linkage', 'class_cast', 'illegal_access'].includes(entities.type)
    && entities.finalAttributedMod && !/^(?:minecraft|forge|neoforge|fabric|fml|fmlloader|java|jdk)$/i.test(entities.finalAttributedMod)) {
    const changedOwner = entities.modId !== entities.finalAttributedMod;
    entities = { ...entities, modId: entities.finalAttributedMod, modName: entities.finalAttributedMod };
    if (changedOwner) {
      delete entities.modJar;
      delete entities.modVersion;
      if (entities.type === 'mod_init_crash' && entities.finalAttributedFrame) entities.initFrame = entities.finalAttributedFrame;
    }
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
  if (finalFailure && /requires an OpenGL\s+3\.3 core profile context/i.test(rootRaw)) {
    return { ...entities, type: 'gl_context_missing', finalEvidence: root, suspectPage: 'opengl-general',
      glError: '', glFatalRaw: '', glContextRaw: '',
      modId: rootRaw.match(/([\w.-]+)\s+requires an OpenGL/i)?.[1] || '', modName: rootRaw.match(/([\w.-]+)\s+requires an OpenGL/i)?.[1] || '' };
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
        const owner = realFrameOwner(scope, text) || (scope.match(/\bfrom mod\s+([\w.-]+)/i) || [])[1] || '';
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
  if (!['exception', 'mixin', 'native', 'native-crash', 'shader', 'error'].includes(root.kind)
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
  const genericTypes = new Set(Object.values(FINAL_EXCEPTION_TYPES).filter((type) => type !== 'shader'));
  // 最终现场属于另一故障家族时，早期页面不能继续占有根因。这里只覆盖可证明的
  // 最终异常，不按 crashed 状态批量提升警告，也不改变同一家族的具体方案。
  const finalMixin = finalFailure && root.kind === 'mixin' && entities.type === 'missing_class';
  const finalDifferentMixin = finalFailure && chain.scene?.hasCrashReport && root.lineNo > chain.scene.crashHeaderLine
    && entities.type === 'mixin' && root.kind === 'mixin' && Boolean(entities.mixinConfig)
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
    && ['auth_warning', 'auth_401', 'net_timeout', 'model_parse', 'config_parse', 'mixin_early_load', 'payload_side', 'resource_pack_metadata', 'recipe_parse'].includes(entities.type)) specific = false;
  if (finalFailure && ex === 'illegalstateexception' && ['payload_side', 'auth_warning', 'auth_401', 'net_timeout'].includes(entities.type)) specific = false;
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
  if (ex === 'unsatisfiedlinkerror' && entities.type === 'old_lwjgl_sdl') return { ...entities, finalEvidence: root };
  if (ex === 'noclassdeffounderror' && /java\/lang\/Object\b/i.test(rootRaw)) {
    return { ...entities, type: 'jvm_broken', finalEvidence: root };
  }
  const next = { ...entities, type: FINAL_EXCEPTION_TYPES[ex] || (finalNative ? 'native_lib' : finalMixin ? 'mixin' : entities.type), finalEvidence: root };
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
    const owner = realFrameOwner(scope) || (scope.match(/\bfrom mod\s+([\w.-]+)/i) || scope.match(/Mod ID:\s*['"]?([\w.-]+)/i) || [])[1] || '';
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
  if (ex === 'resolutionexception' && /split package/i.test(root.exceptionMessage)) next.type = 'module_split_package';
  if (ex === 'abstractmethoderror') {
    next.suspectPage = 'abstractmethoderror';
    next.linkKind = 'AbstractMethodError';
  }
  if (ex === 'unsatisfiedlinkerror') {
    const rootLine = splitLogLines(text)[Math.max(0, root.lineNo - 1)] || String(root.raw || '');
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
      next.modId = jar.replace(/\.jar$/i, '').replace(/[-_](?:fabric|forge|neoforge|mc)\b.*$/i, '');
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
  if (!nodes.length) return chain?.rootCause || null;
  // 最终 Mixin 记录已由抽取层原子更新；实体专用回选不能跨最终报告找回早期配置。
  if (entities.type === 'mixin' && entities.finalEvidence && chain.scene?.hasCrashReport
    && entities.finalEvidence.lineNo > chain.scene.crashHeaderLine) return entities.finalEvidence;
  if (entities.type === 'log_truncated') {
    const lines = splitLogLines(text);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const lineNo = lines.length;
    return { id: 'final-observed', lineNo, raw: lines[lineNo - 1] || '', kind: 'evidence', stage: 'unknown', severity: 'info', role: 'evidence', exception: '' };
  }
  if (entities.type === 'process_exit') {
    const exitNode = latestNode(nodes, (n) => n.kind === 'exit' || /(?:Process exited with status|Java Exit code|游戏进程结束|OpenJDK exited with code)/i.test(n.raw || ''));
    if (exitNode) return exitNode;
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
    net_timeout: /Realms[^\n]*(?:timed out|timeout|ConnectException|SocketTimeoutException)|SocketTimeoutException|Connect timed out/i,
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
    jvm_option_invalid: /Unrecognized (?:VM )?option|Improperly specified VM option|Invalid maximum heap size/i,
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
    const lines = splitLogLines(text);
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
  }
  if (entities.type === 'required_shaders' && entities.shaderResourceMissing) {
    const resourceNode = latestNode(nodes, (n) => String(n.raw || '').includes(entities.shaderResourceMissing));
    if (resourceNode) return resourceNode;
  }
  if (entities.type === 'mixin') {
    const mixinNode = latestNode(nodes, (n) => n.kind !== 'stacktrace' && /Mixin apply failed|Critical injection failure|failed injection check|Error loading companion plugin|InvalidMixinException|InvalidInjectionException|InjectionError/i.test(n.raw || ''));
    if (mixinNode) return mixinNode;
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
  const prepared = condenseLog(text, CONFIG.MAX_INPUT);
  const outcome = detectOutcome(text);
  const launchState = detectLaunchState(text);
  // 证据链使用原文，保证 rootCause.lineNo/raw 可回溯；压缩文本只用于规则评分。
  const classification = classifyLog(model, String(text == null ? '' : text), { outcome, limit: 300 });
  const extracted = extractEntities(prepared);
  // 已进入世界/主界面不等于没有独立故障：保留后续认证、数据解析、缺类、Mixin 等 warning 方案。
  const reconciled = applyFinalEvidence(extracted, { ...classification.evidenceChain, nodes: classification.evidenceNodes }, String(text == null ? '' : text), { outcome, launchState });
  const entities = {
    ...reconciled,
    secondaryIssues: classification.evidenceChain?.secondaryIssues || [],
    warningOnly: reconciled.warningOnly === true
      || (launchState === 'normal' && Boolean(reconciled.type || reconciled.suspectPage)),
  };
  let root = alignRootCause({ ...classification.evidenceChain, nodes: classification.evidenceNodes }, reconciled, String(text == null ? '' : text));
  // 正常 JVM 参数、GL 常量与 INFO 只能作为上下文；unknown 不能拿它们当根因。
  if (outcome === 'unknown' && launchState === 'unknown' && root
    && !['error', 'fatal'].includes(root.severity)
    && !classification.evidenceChain?.scene?.hasCrashReport && !classification.evidenceChain?.scene?.hasHsErr) {
    root = null;
  }
  if (root && root !== reconciled.finalEvidence) {
    reconciled.finalEvidence = root;
    entities.finalEvidence = root;
  }
  if (root?.exception === 'ClassCastException' && /AppClassLoader|URLClassLoader/.test(String(root.raw || ''))) {
    reconciled.classLoaderCast = true;
    entities.classLoaderCast = true;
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
  if (top && outcome === 'crashed' && top.id.endsWith('shader-compile-failed') && top.severity === 'degraded') top.severity = 'blocking';
  const shown = (launchState === 'normal' && !entities.warningOnly) || incompleteInstall;
  const pageSource = shown ? (incompleteInstall ? 'incomplete-install' : 'normal-card')
    : top ? top.source
        : ruleResults.length ? 'rule' : (classification.results || []).length ? 'model' : 'fallback';
  const topEntry = top ? entries.find((en) => suffix(en.id) === suffix(top.id)) : null;
  const fault = top ? { ...top, quickSteps: topEntry && topEntry.quickSteps } : { id: 'unknown', title: '日志特征判断', url: '', severity: 'unknown' };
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
    evidenceChain: classification.evidenceChain || null,
    rootCause: root || null,
  };
}
