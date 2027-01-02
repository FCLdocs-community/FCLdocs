/**
 * 模型评估共享工具：可复现随机数、HDD bundle 读取、粗类别映射、模型加载。
 *
 * 数据约束（与仓库 AGENT.md 一致）：
 * - 禁止对机械盘 /home/HDD/logshare 执行遍历命令；只通过索引文件取样本，
 *   按绝对路径逐个读取 bundle 内文件。
 * - 评估必须复用生产推理实现（localModel.js / matcher.js），不得另写一套分类逻辑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const LOGCLASSIFY = '/home/xiaowei/logclassify';
export const FCLDOCS = '/home/xiaowei/FCLdocs';
export const HDD_ROOT = '/home/HDD/logshare/logshare-logs-20261212';
export const MODEL_ROOT = `${FCLDOCS}/static/models/log-cls`;

/** 固定种子可复现随机数（xorshift32），所有划分与抽样共用同一实现。 */
export function makeRng(seed) {
  let s = Number(seed) >>> 0;
  if (!s) s = 0x9e3779b9;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

export function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/**
 * 读取单个 bundle 的日志文本（总上限 2MB，逐文件按名过滤 log/crash）。
 * 只 stat/读取已知路径，不做目录遍历。debug.log 通常远大于其它文件，
 * 因此限制单文件预算并优先保留 hs_err/crash/latest，避免最终报告被截掉。
 */
export function readBundle(bundle, root = HDD_ROOT, maxTotal = 2 * 1024 * 1024) {
  const dir = path.join(root, bundle);
  const rank = (name) => /hs_err/i.test(name) ? 0 : /crash/i.test(name) ? 1
    : /latest/i.test(name) ? 2 : /(?:^|\W)(?:main|game)(?:\W|$)/i.test(name) ? 3
      : /debug/i.test(name) ? 5 : 4;
  const names = fs.readdirSync(dir).filter((fn) => /\.log$|crash/i.test(fn))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const out = [];
  let total = 0;
  const perFileCap = 512 * 1024;
  for (const fn of names) {
    const p = path.join(dir, fn);
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
    const cap = Math.min(st.size, perFileCap, Math.max(0, maxTotal - total));
    if (cap <= 0) break;
    const fd = fs.openSync(p, 'r');
    let text;
    if (st.size > cap) {
      const headCap = Math.floor(cap / 2);
      const tailCap = cap - headCap;
      const head = Buffer.alloc(headCap);
      const tail = Buffer.alloc(tailCap);
      fs.readSync(fd, head, 0, headCap, 0);
      fs.readSync(fd, tail, 0, tailCap, st.size - tailCap);
      text = `${head.toString('utf8')}\n[... bundle audit middle omitted ...]\n${tail.toString('utf8')}`;
    } else {
      const buf = Buffer.alloc(cap);
      fs.readSync(fd, buf, 0, cap, 0);
      text = buf.toString('utf8');
    }
    fs.closeSync(fd);
    out.push(text);
    total += cap;
  }
  return out.join('\n');
}

export function bundleExists(bundle, root = HDD_ROOT) {
  try { return fs.statSync(path.join(root, bundle)).isDirectory(); } catch { return false; }
}

/**
 * 模型标签 -> 粗参考类别（full_index.jsonl 的 21 类）映射。
 * 这是「弱参考标签」的对齐表，不是金标；两侧都来自规则/关键词体系。
 * 语义存在交叉的条目在 report 中单独列出（见 mappingAmbiguous 注释）。
 */
export const LABEL_TO_CATEGORY = {
  'abstractmethoderror': '模组不兼容',
  'access-disk': '权限/磁盘',
  'arithmeticexception': '运行时异常',
  'arrayindexoutofboundsexception': '运行时异常',
  'auth-cert': '账号认证',
  'auth-general': '账号认证',
  'chunk-nbt-read-error': '存档损坏',
  'class-transform-conflict': 'mixin',
  'classcastexception': '运行时异常',
  'classnotfound-bootstraplauncher': '启动/文件',
  'classnotfound-customskinloader': '模组不兼容',
  'classnotfound-vanilla-version': '启动/文件',
  'classnotfoundexception': '启动/文件',
  'classtweakerformatexception': '模组不兼容',
  'commandsyntaxexception': '运行时异常',
  'concurrentmodificationexception': '运行时异常',
  'configfiletypehandler-configloadingexception': '资源/数据错误',
  'connection-refused': '网络连接',
  'damaged-mod-assets': '模组不兼容',
  'data-parse-general': '资源/数据错误',
  'data-parse-item': '资源/数据错误',
  'data-parse-recipe': '资源/数据错误',
  'duplicate-asm-classes': '模组不兼容',
  'earlyloadingexception': '模组加载(FML/Forge)',
  'entity-desync-npe': '空指针(NPE)',
  'exit-code-137': 'crash日志',
  'exit-code-139': 'crash日志',
  'exit-code-6': 'crash日志',
  'exceptionininitializererror': '运行时异常',
  'fabric-entrypoint': '模组加载(FML/Forge)',
  'fabric-incompatible': '模组不兼容',
  'fabric-loader-not-initialized': '启动/文件',
  'fabric-loader-too-old': '启动/文件',
  'failed-to-apply-patch': '启动/文件',
  'fcl-launcher-crash': '启动/文件',
  'filenotfoundexception': '启动/文件',
  'findexception': '模组加载(FML/Forge)',
  'fml-exit-trapped': '启动/文件',
  'foodlist-foodlistnotfoundexception': '运行时异常',
  'forbric-loader': '模组加载(FML/Forge)',
  'forge-install-corrupted': '启动/文件',
  'gl-framebuffer-unsupported': 'OpenGL/GLFW',
  'glgeterror': 'OpenGL/GLFW',
  'gpu-out-of-memory': 'OpenGL/GLFW',
  'gpudevicelossexception': 'OpenGL/GLFW',
  'hs-err-access-violation': 'crash日志',
  'http-401': '账号认证',
  'id-already-registered': '模组不兼容',
  'illegal-state-config-not-loaded': '资源/数据错误',
  'illegal-state-multiple-servers': '启动/文件',
  'illegal-state-render-thread': 'OpenGL/GLFW',
  'illegalaccesserror': '模组不兼容',
  'illegalargumentexception': '运行时异常',
  'illegalstateexception': '运行时异常',
  'incompatibleclasschangeerror': '模组不兼容',
  'indexoutofboundsexception': '运行时异常',
  'invalid-module-name': '模组不兼容',
  'invalid-path-illegal-char': '资源/数据错误',
  'ioexception': '启动/文件',
  'java-path-not-found': '启动/文件',
  'java-runtime-broken': 'Java虚拟机',
  'jit-log': 'Java虚拟机',
  'jsonparseexception': '资源包/JSON',
  'jsonsyntaxexception': '资源包/JSON',
  'jvm-instrument-assert': 'Java虚拟机',
  'jvm-option-invalid': 'Java虚拟机',
  'kilt-hybrid-loader': '模组加载(FML/Forge)',
  'kotlin-adapter-missing': '模组不兼容',
  'kotlinnullpointerexception': '空指针(NPE)',
  'launcher-badtoken-window': '启动/文件',
  'launcher-game-not-found': '启动/文件',
  'launcher-launch-failed': '启动/文件',
  'launcher-sqlite-io': '启动/文件',
  'launcher-theme-appcompat': '启动/文件',
  'linkageerror': '模组不兼容',
  'loadexception': '模组加载(FML/Forge)',
  'log-truncated': '其他/未知',
  'manual-debug-crash': 'crash日志',
  'minecraftclienthttpexception': '网络连接',
  'mismatched-mod-list': '模组不兼容',
  'mixin-accessor': 'mixin',
  'mixin-apply-failed': 'mixin',
  'mixin-class-target-missing': 'mixin',
  'lwjgl-pixel-format': 'OpenGL/GLFW',
  'malformedjsonexception': '资源包/JSON',
  'mod-dependency-missing': '模组依赖',
  'mod-loading-failed': '模组加载(FML/Forge)',
  'modelblockdefinition-missingvariantexception': '资源/数据错误',
  'multipleargumentsforoptionexception': 'Java虚拟机',
  'native-link-d3dcompiler-47-dll': '本地库(native)',
  'native-link-libc-so': '本地库(native)',
  'native-link-libdbus-1-so': '本地库(native)',
  'native-link-liblwjgl-so': '本地库(native)',
  'native-link-libsdl3-so': '本地库(native)',
  'native-link-vulkan-1-dll': '本地库(native)',
  'network-dns': '网络连接',
  'network-general': '网络连接',
  'no-class-def-oshi': '本地库(native)',
  'no-class-def-sdl-lwjgl': '本地库(native)',
  'noclassdeffounderror': '启动/文件',
  'nosuchelementexception': '运行时异常',
  'nosuchfielderror': '模组不兼容',
  'nosuchfieldexception': '运行时异常',
  'nosuchfileexception': '启动/文件',
  'nosuchmethoderror': '模组不兼容',
  'notauthorizedexception': '账号认证',
  'npe-config': '空指针(NPE)',
  'npe-entity': '空指针(NPE)',
  'npe-language-manager': '空指针(NPE)',
  'npe-modlist-missing-mod': '空指针(NPE)',
  'npe-player-tick': '空指针(NPE)',
  'npe-registry-object-missing': '空指针(NPE)',
  'npe-render': '空指针(NPE)',
  'npe-world': '空指针(NPE)',
  'null-pointer-exception': '空指针(NPE)',
  'opengl-general': 'OpenGL/GLFW',
  'opengl-glfw': 'OpenGL/GLFW',
  'oshi-system-info-missing': '本地库(native)',
  'out-of-memory-heap': 'Java虚拟机',
  'out-of-memory-metaspace': 'Java虚拟机',
  'out-of-memory-native': 'Java虚拟机',
  'process-exit': 'crash日志',
  'provider-jar-not-found': '模组依赖',
  'quilt-loader-crash': '模组加载(FML/Forge)',
  'realmsserviceexception': '账号认证',
  'render-pipeline-missing': '着色器',
  'resolutionexception': '模组不兼容',
  'resource-location-invalid-char': '资源/数据错误',
  'runtimeexception': '运行时异常',
  'shader-compile-failed': '着色器',
  'shader-unknown-variable': '着色器',
  'sigsegv-sigabrt': 'crash日志',
  'sockettimeoutexception': '网络连接',
  'sodium-config-broken': '资源/数据错误',
  'stackoverflowerror-ticking': '运行时异常',
  'stitcher-texture-too-large': '资源/数据错误',
  'surfaceexception': 'OpenGL/GLFW',
  'ticking-entity': '运行时异常',
  'ticking-world': '运行时异常',
  'til-burningwave-init': '模组不兼容',
  'unionfilesystem-nosuchfileexception': '启动/文件',
  'unsatisfied-link-error': '本地库(native)',
  'unsupported-class-version': 'Java虚拟机',
  'unsupported-look-and-feel': '启动/文件',
  'unsupportedoperationexception': '运行时异常',
  'verifyerror': 'Java虚拟机',
  'vulkan': 'Vulkan',
  'vulkan-backend-init-warning': 'Vulkan',
  'vulkan-missing-feature': 'Vulkan',
  'vulkan-semaphore-timeout': 'Vulkan',
  'watchdog-shutdown': 'crash日志',
  'writingexception': '启动/文件',
  'zip-end-header': '模组不兼容',
  'holy-gl4es-native-crash': 'crash日志',
};

// 映射语义存在交叉、可能高估或低估一致率的条目，报告中需披露。
export const MAPPING_AMBIGUOUS = [
  'npe-render（渲染 NPE：空指针 vs OpenGL/GLFW 两侧都可能）',
  'ticking-entity / ticking-world（运行中 tick 崩溃：运行时异常 vs crash日志 两侧都可能）',
  'zip-end-header（坏 jar：模组不兼容 vs 启动/文件 两侧都可能）',
  'no-class-def-oshi（OSHI 系统信息探测：本地库 vs Java虚拟机 两侧都可能）',
  'fabric-loader-too-old（加载器过旧：启动/文件 vs 模组依赖 两侧都可能）',
];

/** 生产模型与生产错误索引的唯一加载入口；实验模型通过 modelRoot 隔离加载。 */
export async function loadProduction(modelRoot = MODEL_ROOT) {
  const { parseModel } = await import(`${FCLDOCS}/src/components/errorSearch/localModel.js`);
  const root = path.resolve(modelRoot);
  const meta = JSON.parse(fs.readFileSync(`${root}/meta.json`, 'utf8'));
  const bin = new Uint8Array(fs.readFileSync(`${root}/weights.bin`));
  const model = parseModel(meta, bin);
  const entries = JSON.parse(fs.readFileSync(`${FCLDOCS}/static/error-index.json`, 'utf8')).entries;
  return { model, meta, entries, modelRoot: root };
}

export function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
