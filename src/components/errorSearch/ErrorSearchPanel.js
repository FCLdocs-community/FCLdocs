import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';
import { loadClassifierWithCache } from './model/cache';
import { loadMatcher, loadPipeline } from './engineLoader';
import { splitLogForDisplay } from './logChunks';
import styles from './error-search.module.css';

// 与 matcher.js 的 CONFIG.MAX_INPUT 保持一致；页面壳不静态引入 matcher chunk。
const MAX_INPUT = 200000;
const ENGINE_LOAD_TIMEOUT_MS = 15000;
const ENGINE_RETRY_DELAYS = [3000, 10000, 30000, 60000];

function waitForEngine(promise, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('analyzer load timeout')), timeoutMs);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (error) => { window.clearTimeout(timer); reject(error); },
    );
  });
}

const CATEGORY_LABELS = {
  java: 'Java 环境',
  mods: '模组',
  mixin: 'Mixin',
  native: '本地库',
  file: '启动 / 文件',
  launcher: '启动器与加载器',
  shader: '着色器',
  vulkan: 'Vulkan',
  opengl: 'OpenGL / GLFW',
  auth: '账号认证',
  network: '网络',
  download: '下载',
  world: '存档 / 世界',
  json: '资源 / JSON',
  access: '权限 / 磁盘',
  crash: '崩溃',
  memory: '内存',
  debug: '调试',
  '其他/未知': '其他',
};

const CONFIDENCE_LABEL = { high: '高', medium: '中' };

// 证据高亮：路径、类名、版本号、关键信号
const EVIDENCE_TOKEN = /((?:[A-Za-z]:\\|\/)[^\s，；、]+?\.(?:jar|zip|dll|so|dylib|toml|json|cfg|log)|(?:[A-Za-z_$][\w$]*\.)+[A-Za-z_$][\w$]*|\b\d+(?:\.\d+){1,4}(?:[-+][\w.]+)?\b|SIGSEGV|SIGILL|SIGABRT|session\.lock|fabric\.mod\.json|mods\.toml)/g;

function EvidenceText({ text }) {
  const parts = String(text || '').split(EVIDENCE_TOKEN);
  return parts.map((part, i) => (
    i % 2 === 1
      ? <mark key={i} className={styles.evidenceMark}>{part}</mark>
      : part
  ));
}
const SEVERITY_LABEL = { crash: '崩溃', blocking: '阻塞', degraded: '功能受限', warning: '警告', unknown: '未标注' };

function categoryLabel(c) {
  return CATEGORY_LABELS[c] || c || '未分类';
}

export default function ErrorSearchPanel() {
  const indexUrl = useBaseUrl('/error-index.json');
  const modelUrl = useBaseUrl('/models/log-cls');
  const quickTableUrl = useBaseUrl('/error/错误速查');
  const errorDocsUrl = useBaseUrl('/error/');
  const [entries, setEntries] = useState([]);
  const [indexState, setIndexState] = useState('loading'); // loading | ready | error
  const [indexError, setIndexError] = useState('');
  const [logChunks, setLogChunks] = useState(['']);
  const [activeChunk, setActiveChunk] = useState(0);
  const [fileName, setFileName] = useState('');
  const [fileReading, setFileReading] = useState(false);
  const [fileError, setFileError] = useState('');
  const [results, setResults] = useState([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [outcome, setOutcome] = useState('unknown');
  const [modelStatus, setModelStatus] = useState('idle'); // idle | loading | ready | error
  const [modelResult, setModelResult] = useState(null);
  const [modelPending, setModelPending] = useState(false);
  const [modelAnalysisError, setModelAnalysisError] = useState('');
  const [engineStatus, setEngineStatus] = useState('idle'); // idle | loading | ready | error
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const fileReadVersion = useRef(0);
  const searchVersion = useRef(0);
  const modelRef = useRef(null);
  const modelRetryTimerRef = useRef(null);
  const modelRetryCountRef = useRef(0);
  const modelLoadRef = useRef(null);
  const matcherRef = useRef(null);
  const pipelineRef = useRef(null);
  const engineRetryTimerRef = useRef(null);
  const engineRetryCountRef = useRef(0);

  // 进入页面即后台静默准备模型：先读同版本缓存，缺失/版本变化再下载并校验；
  // 下载失败记录状态并按退避间隔自动重试。
  useEffect(() => {
    let cancelled = false;
    const retryDelays = [3000, 10000, 30000, 60000];
    const scheduleRetry = () => {
      const delay = retryDelays[Math.min(modelRetryCountRef.current, retryDelays.length - 1)];
      modelRetryCountRef.current += 1;
      modelRetryTimerRef.current = window.setTimeout(() => {
        modelRetryTimerRef.current = null;
        if (!cancelled) load();
      }, delay);
    };
    const load = async () => {
      if (cancelled) return;
      if (modelRetryTimerRef.current) {
        window.clearTimeout(modelRetryTimerRef.current);
        modelRetryTimerRef.current = null;
      }
      setModelStatus('loading');
      try {
        const model = await loadClassifierWithCache(modelUrl);
        if (cancelled) return;
        modelRef.current = model;
        modelRetryCountRef.current = 0;
        setModelAnalysisError('');
        setModelStatus('ready');
      } catch (e) {
        if (cancelled) return;
        console.warn('local model unavailable', e);
        modelRef.current = null;
        setModelStatus('error');
        scheduleRetry();
      }
    };
    modelLoadRef.current = load;
    load();
    return () => {
      cancelled = true;
      searchVersion.current += 1;
      modelLoadRef.current = null;
      if (modelRetryTimerRef.current) {
        window.clearTimeout(modelRetryTimerRef.current);
        modelRetryTimerRef.current = null;
      }
    };
  }, [modelUrl]);

  // 规则匹配所需的小 matcher chunk 立即静默预取（不再等待空闲时段）。
  useEffect(() => {
    let cancelled = false;
    const loadMatcherPart = async () => {
      if (cancelled || matcherRef.current) return;
      setEngineStatus('loading');
      try {
        const matcher = await loadMatcher();
        if (cancelled) return;
        matcherRef.current = matcher;
        engineRetryCountRef.current = 0;
        setEngineStatus('ready');
      } catch (e) {
        if (cancelled) return;
        console.warn('diagnostic engine unavailable', e);
        setEngineStatus('error');
        const delay = ENGINE_RETRY_DELAYS[Math.min(engineRetryCountRef.current, ENGINE_RETRY_DELAYS.length - 1)];
        engineRetryCountRef.current += 1;
        engineRetryTimerRef.current = window.setTimeout(() => {
          engineRetryTimerRef.current = null;
          if (!cancelled) loadMatcherPart();
        }, delay);
      }
    };
    loadMatcherPart();
    return () => {
      cancelled = true;
      if (engineRetryTimerRef.current) {
        window.clearTimeout(engineRetryTimerRef.current);
        engineRetryTimerRef.current = null;
      }
    };
  }, []);

  // 大 searchPipeline chunk 在模型就绪/失败后再预取，避免和 30% 限速的模型下载争抢带宽。
  useEffect(() => {
    if (modelStatus === 'idle' || modelStatus === 'loading') return undefined;
    let cancelled = false;
    let timer = null;
    let attempt = 0;
    const loadPipelinePart = async () => {
      if (cancelled || pipelineRef.current) return;
      try {
        const pipeline = await loadPipeline();
        if (cancelled) return;
        pipelineRef.current = pipeline;
        attempt = 0;
      } catch (e) {
        if (cancelled) return;
        console.warn('diagnostic pipeline unavailable', e);
        const delay = ENGINE_RETRY_DELAYS[Math.min(attempt, ENGINE_RETRY_DELAYS.length - 1)];
        attempt += 1;
        timer = window.setTimeout(() => {
          timer = null;
          if (!cancelled) loadPipelinePart();
        }, delay);
      }
    };
    loadPipelinePart();
    return () => {
      cancelled = true;
      if (timer) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
  }, [modelStatus]);

  useEffect(() => {
    let cancelled = false;
    fetch(indexUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (cancelled) return;
        setEntries(Array.isArray(data.entries) ? data.entries : []);
        setIndexState('ready');
      })
      .catch((e) => {
        if (cancelled) return;
        setIndexState('error');
        setIndexError(String(e && e.message ? e.message : e));
      });
    return () => {
      cancelled = true;
    };
  }, [indexUrl]);

  const inputLength = useMemo(() => logChunks.reduce((sum, chunk) => sum + chunk.length, 0), [logChunks]);
  const hasInput = useMemo(() => logChunks.some((chunk) => chunk.trim().length > 0), [logChunks]);
  const tooLong = inputLength > MAX_INPUT;

  const resetResults = useCallback(() => {
    searchVersion.current += 1;
    setResults([]);
    setSearched(false);
    setBusy(false);
    setSearchError('');
    setOutcome('unknown');
    setModelResult(null);
    setModelPending(false);
    setModelAnalysisError('');
    if (modelRef.current) setModelStatus('ready');
  }, []);

  const updateChunk = useCallback((value) => {
    fileReadVersion.current += 1;
    setFileReading(false);
    setFileError('');
    resetResults();
    setLogChunks((previous) => [
      ...previous.slice(0, activeChunk),
      ...splitLogForDisplay(value),
      ...previous.slice(activeChunk + 1),
    ]);
  }, [activeChunk, resetResults]);

  const loadFile = useCallback(async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const version = ++fileReadVersion.current;
    setFileReading(true);
    setFileError('');
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '');
      if (version !== fileReadVersion.current) return;
      setLogChunks(splitLogForDisplay(text));
      setActiveChunk(0);
      setFileName(file.name);
      resetResults();
    } catch {
      if (version === fileReadVersion.current) setFileError('文件读取失败，请重新选择日志文件。');
    } finally {
      if (version === fileReadVersion.current) setFileReading(false);
    }
  }, [resetResults]);

  // 本地模型只消费后台静默准备好的实例；未就绪时不阻塞点击，由界面提示模型尚未就绪。
  const runModel = useCallback(
    (pipeline, text, version) => {
      const model = modelRef.current;
      if (!model) {
        if (version === searchVersion.current) setModelResult(null);
        return;
      }
      try {
        const analysis = pipeline.analyzeLog(model, text, entries);
        if (version !== searchVersion.current) return;
        setModelResult({
          top: analysis.top,
          causes: analysis.causes,
          entities: analysis.entities,
          solution: analysis.solution,
          candidates: analysis.causes.length,
          launchState: analysis.launchState,
          evidenceChain: analysis.evidenceChain,
          rootCause: analysis.rootCause,
        });
        setModelAnalysisError('');
        setModelStatus('ready');
      } catch (e) {
        if (version !== searchVersion.current) return;
        console.warn('local model analysis failed', e);
        // 模型推理异常不是下载失败，不能把 modelStatus 改成 error 误导为仍在重试下载。
        setModelResult(null);
        setModelAnalysisError('本地模型分析失败，已保留上方规则匹配结果；可稍后再次点击“分析日志”。');
      }
    },
    [entries]
  );

  // 规则结果先出；模型需要的大 pipeline chunk 尚未就绪时异步补齐，不阻塞规则结果。
  const scheduleModelRun = useCallback((text, version) => {
    const model = modelRef.current;
    if (!model) {
      if (version === searchVersion.current) setModelResult(null);
      return;
    }
    if (pipelineRef.current) {
      runModel(pipelineRef.current, text, version);
      return;
    }
    setModelPending(true);
    loadPipeline()
      .then((pipeline) => {
        if (version !== searchVersion.current) return;
        pipelineRef.current = pipeline;
        setModelPending(false);
        if (modelRef.current) runModel(pipeline, text, version);
      })
      .catch((e) => {
        if (version !== searchVersion.current) return;
        setModelPending(false);
        console.warn('local model pipeline unavailable', e);
        setModelResult(null);
        setModelAnalysisError('本地模型分析模块尚未就绪，请稍后重试；上方规则匹配结果仍然可用。');
      });
  }, [runModel]);

  const runSearch = useCallback(() => {
    if (indexState !== 'ready' || busy || fileReading) return;
    if (!hasInput) {
      resetResults();
      return;
    }
    const input = logChunks.join('');
    const version = ++searchVersion.current;
    setBusy(true);
    setModelResult(null);
    setModelPending(false);
    setModelAnalysisError('');
    // 让按钮/提示先渲染，再在下一帧执行匹配，避免长日志卡顿感
    window.setTimeout(async () => {
      if (version !== searchVersion.current) return;
      let matcher = matcherRef.current;
      if (!matcher) {
        setEngineStatus('loading');
        try {
          matcher = await waitForEngine(loadMatcher(), ENGINE_LOAD_TIMEOUT_MS);
          if (version !== searchVersion.current) return;
          matcherRef.current = matcher;
          engineRetryCountRef.current = 0;
          setEngineStatus('ready');
        } catch (e) {
          if (version !== searchVersion.current) return;
          console.warn('diagnostic engine unavailable', e);
          setEngineStatus('error');
          setResults([]);
          setSearched(true);
          setSearchError('分析引擎尚未就绪，请稍候重试');
          setBusy(false);
          return;
        }
      }
      const prepared = matcher.condenseLog(input, matcher.CONFIG.MAX_INPUT);
      try {
        const r = matcher.matchError(prepared, entries, { MAX_INPUT: matcher.CONFIG.MAX_INPUT });
        setResults(r);
        setSearched(true);
        setSearchError('');
        setOutcome(matcher.detectOutcome(input));
      } catch (e) {
        console.error('error-search failed', e);
        setResults([]);
        setSearched(true);
        setSearchError(String(e && e.message ? e.message : e));
      } finally {
        setBusy(false);
      }
      // 模型此前失败过：点击分析时立即再试一次，而不是只等后台计时器。
      if (!modelRef.current && modelStatus === 'error') {
        modelRetryCountRef.current = 0;
        modelLoadRef.current?.();
      }
      scheduleModelRun(prepared, version);
    }, 0);
  }, [logChunks, hasInput, busy, fileReading, entries, indexState, modelStatus, scheduleModelRun, resetResults]);

  const onKeyDown = useCallback(
    (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        runSearch();
      }
    },
    [runSearch]
  );

  const clearAll = useCallback(() => {
    fileReadVersion.current += 1;
    setLogChunks(['']);
    setActiveChunk(0);
    setFileName('');
    setFileReading(false);
    setFileError('');
    resetResults();
    if (textareaRef.current) textareaRef.current.focus();
  }, [resetResults]);

  const modelAlternatives = useMemo(() => {
    if (!modelResult) return [];
    // 已经定位到具体实体（缺前置、tick 崩溃、版本不符等）时，不再列泛化的模型猜测
    if (modelResult.entities.type || (modelResult.top && modelResult.top.fromRule)) return [];
    const out = [];
    const seen = new Set();
    const topId = modelResult.top && modelResult.top.id;
    // 只保留同时被精确规则命中的候选，避免把“日志里出现的 mixin/光影字样”当成二次故障
    const ruleSlugs = new Set(results.slice(0, 5).map((r) => r.entry.id.split('/').pop()));
    for (const c of (modelResult.causes || []).slice(1, 5)) {
      if (c.id === topId || seen.has(c.id)) continue;
      if (!ruleSlugs.has(c.id)) continue;
      seen.add(c.id);
      out.push({ id: c.id, title: c.title, url: c.url, p: c.max, source: '模型' });
    }
    const ruleTop = results[0];
    if (ruleTop) {
      const slug = ruleTop.entry.id.split('/').pop();
      if (slug !== topId && !seen.has(slug)) {
        seen.add(slug);
        out.push({
          id: slug,
          title: ruleTop.entry.title,
          url: ruleTop.entry.url,
          p: ruleTop.confidence === 'high' ? null : null,
          source: '规则',
        });
      }
    }
    return out.slice(0, 4);
  }, [modelResult, results]);

  const normalModel = !!(modelResult && modelResult.launchState === 'normal' && !modelResult.entities.warningOnly);

  const modelHidden =
    modelResult &&
    (normalModel ||
      modelResult.entities.incompleteForgeInstall === true ||
      (!modelResult.entities.type &&
        (!modelResult.top || !['crash', 'blocking'].includes(modelResult.top.severity))) ||
      (outcome === 'launched' &&
        modelResult.top &&
        ['crash', 'blocking'].includes(modelResult.top.severity)));

  const hint = useMemo(() => {
    if (tooLong) {
      return `日志过长（${inputLength} 字符），分析时会自动提取头尾和关键错误行参与匹配。`;
    }
    return `支持粘贴 Crash Report；有 hs_err 时粘贴开头部分即可（Problematic frame 在开头）。电脑上可 Ctrl/⌘ + Enter 快速分析。`;
  }, [inputLength, tooLong]);

  return (
    <div className={styles.page}>
        <div className={styles.container}>
          <header className={styles.hero}>
            <h1 className={styles.title}>日志搜索</h1>
            <p className={styles.subtitle}>粘贴错误日志，自动查找最接近的解决方案。</p>
          </header>

          <section className={styles.inputCard}>
            <label className={styles.label} htmlFor="error-log-input">
              错误日志
            </label>
            <textarea
              id="error-log-input"
              ref={textareaRef}
              className={styles.textarea}
              value={logChunks[activeChunk] || ''}
              onChange={(e) => updateChunk(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={`粘贴一行报错或整段 Crash Report，例如：\njava.lang.UnsupportedClassVersionError: ... has been compiled by a more recent version ...`}
              spellCheck={false}
              wrap="off"
              rows={10}
            />
            {logChunks.length > 1 && (
              <div className={styles.chunkControls} aria-label="日志分段浏览">
                <button type="button" className={styles.ghostBtn} disabled={activeChunk === 0}
                  onClick={() => setActiveChunk((page) => page - 1)}>上一段</button>
                <span aria-live="polite">第 {activeChunk + 1} / {logChunks.length} 段，分析时使用全部内容</span>
                <button type="button" className={styles.ghostBtn} disabled={activeChunk === logChunks.length - 1}
                  onClick={() => setActiveChunk((page) => page + 1)}>下一段</button>
              </div>
            )}
            <div className={styles.actions}>
              <div className={styles.inputHelp}>
                <span className={styles.hint}>{hint}</span>
                <div className={styles.uploadRow}>
                  <input ref={fileInputRef} type="file" hidden
                    accept=".log,.txt,.crash,.out,.err,text/plain" onChange={loadFile} />
                  <button type="button" className={styles.ghostBtn} onClick={() => fileInputRef.current?.click()}>
                    上传日志文件
                  </button>
                  <span className={styles.fileStatus} aria-live="polite">
                    {fileReading ? '正在读取文件…' : fileName ? `来源：${fileName}` : ''}
                  </span>
                </div>
                {fileError && <span className={styles.errorText} role="alert">{fileError}</span>}
              </div>
              <div className={styles.buttons}>
                <button type="button" className={styles.ghostBtn} onClick={clearAll}>
                  清空
                </button>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  onClick={runSearch}
                  disabled={indexState !== 'ready' || busy || fileReading || !hasInput}
                >
                  {busy ? '分析中…' : '分析日志'}
                </button>
              </div>
            </div>
            {indexState === 'loading' && <p className={styles.muted}>正在加载错误索引…</p>}
            {indexState === 'error' && (
              <p className={styles.errorText}>
                错误索引加载失败（{indexError}）。请刷新页面重试；仍失败就更新站点或稍后再试。
              </p>
            )}
            {indexState === 'ready' && entries.length === 0 && (
              <p className={styles.muted}>索引里还没有可检索的错误条目。</p>
            )}
            {busy && engineStatus !== 'ready' && (
              <p className={styles.muted}>分析引擎正在后台加载，完成后会自动开始分析…</p>
            )}
          </section>

          {searched && outcome === 'crashed' && (
            <div className={styles.outcomeBannerError}>
              日志包含崩溃报告或 Mod Loading has failed。已优先展示崩溃/阻塞级条目；401、OSHI、可选依赖等警告排在后面。
            </div>
          )}

          {searched && outcome === 'launched' && !(modelResult && normalModel) && (
            <div className={styles.outcomeBanner}>
              日志显示游戏已成功进入世界。下面的条目可能有启动过程中的警告；优先看“崩溃/阻塞”，标记为“警告”的通常可以忽略。
            </div>
          )}

          {searched && modelResult && normalModel && (
            <section className={styles.normalCard}>
              <div className={styles.modelHead}>
                <span className={styles.modelBadge}>规则命中</span>
                <h2 className={styles.modelTitle}>正常启动</h2>
              </div>
              <p className={styles.modelEvidence}>日志显示游戏已正常启动，没有发现崩溃或阻塞级错误。</p>
            </section>
          )}

          {searched && modelPending && (
            <p className={styles.modelMuted}>正在准备本地模型分析…</p>
          )}
          {searched && (modelStatus === 'loading' || modelStatus === 'idle') && (
            <p className={styles.modelMuted}>
              模型尚未就绪：本地模型正在后台静默下载，完成后再次点击“分析日志”即可使用；上方规则匹配结果仍然可用。
            </p>
          )}
          {searched && modelStatus === 'error' && (
            <p className={styles.modelMuted}>
              模型尚未就绪：本地模型仍在后台重试下载（失败后等待自动重试），完成后再次点击“分析日志”即可使用；上方规则匹配结果仍然可用。
            </p>
          )}
          {searched && modelAnalysisError && (
            <p className={styles.modelMuted}>{modelAnalysisError}</p>
          )}
          {searched &&
            modelStatus === 'ready' &&
            modelResult &&
            !modelHidden &&
            (modelResult.entities.type ||
              modelResult.entities.exitCode != null ||
              modelResult.entities.nativeCrash ||
              (modelResult.top && modelResult.top.max >= 0.35)) && (
            <section className={styles.modelCard}>
              <div className={styles.modelHead}>
                <span className={styles.modelBadge}>
                  {modelResult.top && (modelResult.top.fromRule || modelResult.entities.type) ? '规则命中' : '本地模型'}
                </span>
                <h2 className={styles.modelTitle}>{modelResult.solution.fault}</h2>
                {modelResult.top && (
                  <span className={styles.modelConfidence}>
                    {modelResult.top.fromRule || modelResult.entities.type
                      ? '规则定位'
                      : `匹配度 ${Math.min(100, Math.round(modelResult.top.max * 100))}%`}
                  </span>
                )}
                {modelResult.top && (
                  <span className={styles.badgeSeverity}>
                    级别：{SEVERITY_LABEL[modelResult.top.severity] || '未标注'}
                  </span>
                )}
              </div>
              <p className={styles.modelEvidence}>
                <EvidenceText text={modelResult.solution.evidence} />
              </p>
              {modelResult.evidenceChain && (
                <div className={styles.chainBox}>
                  <div className={styles.chainScene}>
                    <span className={styles.chainLabel}>现场还原</span>
                    {[
                      modelResult.evidenceChain.scene?.loader
                        ? `${modelResult.evidenceChain.scene.loader}${modelResult.evidenceChain.scene.loaderVersion ? ` ${modelResult.evidenceChain.scene.loaderVersion}` : ''}`
                        : '',
                      modelResult.evidenceChain.scene?.mcVersion ? `Minecraft ${modelResult.evidenceChain.scene.mcVersion}` : '',
                      modelResult.evidenceChain.scene?.javaVersion ? `Java ${modelResult.evidenceChain.scene.javaVersion}` : '',
                      modelResult.evidenceChain.scene?.renderer ? `渲染器 ${modelResult.evidenceChain.scene.renderer}` : '',
                      modelResult.evidenceChain.scene?.modCount ? `${modelResult.evidenceChain.scene.modCount} 个模组` : '',
                      modelResult.evidenceChain.scene?.exitCode != null ? `退出码 ${modelResult.evidenceChain.scene.exitCode}` : '',
                    ].filter(Boolean).join(' · ') || '已读取日志上下文'}
                  </div>
                  {modelResult.rootCause && modelResult.rootCause.raw && (
                    <div className={styles.chainRoot}>
                      <span className={styles.chainLabel}>主因证据</span>
                      {modelResult.rootCause.lineNo ? `第 ${modelResult.rootCause.lineNo} 行：` : ''}
                      {modelResult.rootCause.exception ? `${modelResult.rootCause.exception}：` : ''}
                      {modelResult.rootCause.raw}
                    </div>
                  )}
                  {modelResult.evidenceChain.keyNodes && modelResult.evidenceChain.keyNodes.length > 1 && (
                    <details className={styles.chainDetails}>
                      <summary>查看证据链（{modelResult.evidenceChain.keyNodes.length} 条关键证据）</summary>
                      <ol className={styles.chainList}>
                        {modelResult.evidenceChain.keyNodes.slice(0, 8).map((n) => (
                          <li key={n.id}>
                            {n.lineNo ? `第 ${n.lineNo} 行` : ''}
                            {n.kind ? ` · ${n.kind}` : ''}
                            {n.causeDepth ? ` · 因果层 ${n.causeDepth}` : ''}
                            {n.raw ? `：${n.raw}` : ''}
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                </div>
              )}
              <ol className={styles.modelSteps}>
                {modelResult.solution.steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
              {modelResult.solution.notes && modelResult.solution.notes.length > 0 && (
                <div className={styles.modelNotes}>
                  <span className={styles.modelNotesLabel}>注意事项</span>
                  <ul>
                    {modelResult.solution.notes.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}
              {modelResult.top && modelResult.top.url && (
                <a className={styles.solutionLink} href={modelResult.top.url}>
                  查看对应错误页 →
                </a>
              )}
              {modelAlternatives.length > 0 && (
                <div className={styles.modelAlt}>
                  <span className={styles.modelAltLabel}>同时检测到：</span>
                  <ul>
                    {modelAlternatives.map((a) => (
                      <li key={`${a.source}-${a.id}`}>
                        <a href={a.url}>{a.title}</a>
                        <span className={styles.modelAltMeta}>
                          {a.source}
                          {a.p != null && a.source === '模型' ? ` · ${Math.min(100, Math.round(a.p * 100))}%` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {modelAlternatives.length > 0 && (
                <p className={styles.modelNote}>
                  本地模型根据日志特征列出可能原因，可优先检查首项，并结合崩溃报告确认。下方提供日志特征匹配结果供参考。
                </p>
              )}
            </section>
          )}

          {searched && results.length > 0 && !(modelResult && normalModel) && (
            <section className={styles.results}>
              {results.map((r, i) => (
                <article className={styles.resultCard} key={r.entry.id || i}>
                  <div className={styles.resultHead}>
                    <span className={styles.rank}>{i + 1}</span>
                    <h2 className={styles.resultTitle}>{r.entry.title}</h2>
                    <span
                      className={
                        r.confidence === 'high' ? styles.badgeHigh : styles.badgeMedium
                      }
                    >
                      方案置信度：{CONFIDENCE_LABEL[r.confidence] || r.confidence}
                    </span>
                    <span className={styles.badgeSeverity}>
                      级别：
                      {outcome === 'launched' &&
                      (['warning', 'degraded'].includes(r.entry.severity) ||
                        r.reasons.some((x) => x.includes('可选类加载警告')))
                        ? '警告（可忽略）'
                        : SEVERITY_LABEL[r.entry.severity] || '未标注'}
                    </span>
                  </div>
                  <div className={styles.resultMeta}>
                    分类：{categoryLabel(r.entry.category)}
                  </div>
                  {r.reasons.length > 0 && (
                    <div className={styles.reasons}>
                      <span className={styles.reasonsLabel}>匹配依据：</span>
                      <ul>
                        {r.reasons.map((reason, idx) => (
                          <li key={idx}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <a className={styles.solutionLink} href={r.entry.url}>
                    查看解决方案 →
                  </a>
                </article>
              ))}
            </section>
          )}

          {searchError && (
            <p className={styles.errorText}>分析失败：{searchError}。请刷新页面后重试。</p>
          )}

          {searched && !searchError && results.length === 0 && !(modelResult && normalModel) && (
            <section className={styles.empty}>
              <h2>暂未找到可靠匹配结果</h2>
              <p>你可以尝试：</p>
              <ol>
                <li>粘贴更完整的错误日志（含异常类名与 <code>Caused by</code>）。</li>
                <li>
                  前往 <a href={quickTableUrl}>错误速查页面</a> 按特征查表。
                </li>
                <li>
                  查看 <a href={errorDocsUrl}>错误日志排查</a> 对应分类。
                </li>
              </ol>
            </section>
          )}

          <footer className={styles.privacy}>
            日志仅在浏览器本地处理，不会上传到任何服务器。
          </footer>
        </div>
    </div>
  );
}
