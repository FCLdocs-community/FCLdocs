import fs from 'node:fs';
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import Page from './ErrorSearchPanel';
import { classifyLog } from './localModel';
import { loadClassifierWithCache } from './model/cache';
import { loadMatcher, loadPipeline } from './engineLoader';

vi.mock('./localModel', () => ({
  loadClassifier: vi.fn().mockResolvedValue({}),
  classifyLog: vi.fn().mockReturnValue({ results: [] }),
}));
vi.mock('./model/cache', () => ({
  loadClassifierWithCache: vi.fn().mockResolvedValue({}),
}));
vi.mock('./engineLoader', async () => {
  const matcher = await import('./matcher');
  const pipeline = await import('./searchPipeline');
  return {
    loadMatcher: vi.fn().mockResolvedValue(matcher),
    loadPipeline: vi.fn().mockResolvedValue(pipeline),
    loadSearchCore: vi.fn().mockResolvedValue({ matcher, pipeline }),
    resetSearchCoreCache: vi.fn(),
  };
});

const ENTRIES = [
  {
    id: 'java-version',
    title: 'Java 版本不兼容导致启动失败',
    category: 'java',
    url: '/error/x',
    fingerprints: ['java.lang.UnsupportedClassVersionError'],
    aliases: ['compiled by a more recent version'],
    keywords: [],
    exceptionClasses: ['UnsupportedClassVersionError'],
  },
];

describe('/error/search 页面', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadClassifierWithCache.mockResolvedValue({});
    classifyLog.mockReturnValue({ results: [] });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ entries: ENTRIES }),
    });
  });

  it('进入页面即后台静默准备模型，并预取规则/解决方案引擎', async () => {
    render(<Page />);
    await waitFor(() => expect(loadClassifierWithCache).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(loadMatcher).toHaveBeenCalledTimes(1), { timeout: 2000 });
    await waitFor(() => expect(loadPipeline).toHaveBeenCalledTimes(1), { timeout: 2000 });
    // 空输入时分析按钮仍禁用；模型/引擎已在后台准备
    expect(screen.getByRole('button', { name: '分析日志' })).toBeDisabled();
    expect(classifyLog).not.toHaveBeenCalled();
  });

  it('页面壳不静态引入 matcher/searchPipeline 等大诊断模块', () => {
    const panel = fs.readFileSync('src/components/errorSearch/ErrorSearchPanel.js', 'utf8');
    const loader = fs.readFileSync('src/components/errorSearch/engineLoader.js', 'utf8');
    expect(panel).not.toMatch(/from ['"]\.\/(?:matcher|searchPipeline|localModel)['"]/);
    expect(loader).toContain("import('./matcher.js')");
    expect(loader).toContain("import('./searchPipeline.js')");
  });

  it('诊断引擎尚未就绪时点击分析会等待后台加载，加载完成后自动出结果', async () => {
    const matcher = await import('./matcher');
    let resolveMatcher;
    const pendingMatcher = new Promise((resolve) => { resolveMatcher = resolve; });
    loadMatcher.mockReturnValue(pendingMatcher);
    try {
      render(<Page />);
      const ta = screen.getByLabelText('错误日志');
      fireEvent.change(ta, { target: { value: 'java.lang.UnsupportedClassVersionError: compiled by a more recent version' } });
      const btn = screen.getByRole('button', { name: '分析日志' });
      await waitFor(() => expect(btn).not.toBeDisabled());
      fireEvent.click(btn);
      expect(await screen.findByText(/分析引擎正在后台加载/)).toBeTruthy();
      await act(async () => { resolveMatcher(matcher); });
      await waitFor(() => expect(classifyLog).toHaveBeenCalled());
    } finally {
      loadMatcher.mockResolvedValue(matcher);
    }
  });

  it('规则结果先出：解决方案/模型 pipeline 未就绪时不阻塞页面', async () => {
    const matcher = await import('./matcher');
    const pipeline = await import('./searchPipeline');
    let resolvePipeline;
    const pendingPipeline = new Promise((resolve) => { resolvePipeline = resolve; });
    loadPipeline.mockReturnValue(pendingPipeline);
    try {
      render(<Page />);
      await waitFor(() => expect(loadMatcher).toHaveBeenCalled());
      const ta = screen.getByLabelText('错误日志');
      fireEvent.change(ta, { target: { value: 'java.lang.UnsupportedClassVersionError: compiled by a more recent version' } });
      const btn = screen.getByRole('button', { name: '分析日志' });
      await waitFor(() => expect(btn).not.toBeDisabled());
      fireEvent.click(btn);
      expect(await screen.findByRole('link', { name: /查看解决方案/ })).toBeTruthy();
      expect(screen.getByText(/正在准备本地模型分析/)).toBeTruthy();
      expect(classifyLog).not.toHaveBeenCalled();
      await act(async () => { resolvePipeline(pipeline); });
      await waitFor(() => expect(classifyLog).toHaveBeenCalled());
    } finally {
      loadPipeline.mockResolvedValue(pipeline);
      expect(matcher).toBeTruthy();
    }
  });

  it('粘贴日志后能匹配并给出解决方案链接', async () => {
    render(<Page />);
    await waitFor(() => expect(loadClassifierWithCache).toHaveBeenCalled());
    const ta = screen.getByLabelText('错误日志');
    await userEvent.type(
      ta,
      'java.lang.UnsupportedClassVersionError: compiled by a more recent version'
    );
    const btn = screen.getByRole('button', { name: '分析日志' });
    await waitFor(() => expect(btn).not.toBeDisabled());
    await userEvent.click(btn);
    await waitFor(() => expect(classifyLog).toHaveBeenCalled());

    const link = await screen.findByRole('link', { name: /查看解决方案/ });
    expect(link).toHaveAttribute('href', '/error/x');
    expect(screen.getByText('Java 版本不兼容导致启动失败')).toBeTruthy();
  });

  it('模型推理异常不会误报为模型仍在重试下载', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadPipeline.mockResolvedValue({
      analyzeLog: () => { throw new TypeError("Cannot read properties of undefined (reading 'anchorKind')"); },
    });
    try {
      render(<Page />);
      await waitFor(() => expect(loadClassifierWithCache).toHaveBeenCalled());
      const ta = screen.getByLabelText('错误日志');
      fireEvent.change(ta, { target: { value: 'java.lang.UnsupportedClassVersionError: compiled by a more recent version' } });
      const btn = screen.getByRole('button', { name: '分析日志' });
      await waitFor(() => expect(btn).not.toBeDisabled());
      fireEvent.click(btn);
      expect(await screen.findByRole('link', { name: /查看解决方案/ })).toBeTruthy();
      expect(await screen.findByText(/本地模型分析失败/)).toBeTruthy();
      expect(screen.queryByText(/模型尚未就绪/)).toBeNull();
    } finally {
      loadPipeline.mockResolvedValue(await import('./searchPipeline'));
      warnSpy.mockRestore();
    }
  });

  it('模型尚未就绪时点击分析：提示模型尚未就绪、规则结果仍可用，不调用模型推理', async () => {
    let resolveModel;
    const pending = new Promise((resolve) => { resolveModel = resolve; });
    loadClassifierWithCache.mockReturnValue(pending);
    render(<Page />);
    await waitFor(() => expect(loadClassifierWithCache).toHaveBeenCalled());
    const ta = screen.getByLabelText('错误日志');
    await userEvent.type(
      ta,
      'java.lang.UnsupportedClassVersionError: compiled by a more recent version'
    );
    const btn = screen.getByRole('button', { name: '分析日志' });
    await waitFor(() => expect(btn).not.toBeDisabled());
    await userEvent.click(btn);
    expect(await screen.findByText(/模型尚未就绪/)).toBeTruthy();
    expect(classifyLog).not.toHaveBeenCalled();
    expect(await screen.findByRole('link', { name: /查看解决方案/ })).toBeTruthy();

    // 后台下载完成后再点一次即可使用本地模型
    await act(async () => { resolveModel({}); });
    await waitFor(() => expect(loadClassifierWithCache).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(btn).not.toBeDisabled());
    await userEvent.click(btn);
    await waitFor(() => expect(classifyLog).toHaveBeenCalled());
  });

  it('模型后台下载失败：提示模型尚未就绪并等待自动重试', async () => {
    loadClassifierWithCache.mockRejectedValue(new Error('network'));
    render(<Page />);
    await waitFor(() => expect(loadClassifierWithCache).toHaveBeenCalledTimes(1));
    const ta = screen.getByLabelText('错误日志');
    await userEvent.type(
      ta,
      'java.lang.UnsupportedClassVersionError: compiled by a more recent version'
    );
    const btn = screen.getByRole('button', { name: '分析日志' });
    await waitFor(() => expect(btn).not.toBeDisabled());
    await userEvent.click(btn);
    expect(await screen.findByText(/模型尚未就绪/)).toBeTruthy();
    expect(screen.getByText(/等待自动重试/)).toBeTruthy();
    expect(classifyLog).not.toHaveBeenCalled();
  });

  it('后台下载失败后按退避间隔自动重试', async () => {
    vi.useFakeTimers();
    try {
      loadClassifierWithCache
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce({});
      render(<Page />);
      await act(async () => {});
      expect(loadClassifierWithCache).toHaveBeenCalledTimes(1);
      await act(async () => { vi.advanceTimersByTime(3000); });
      await act(async () => {});
      expect(loadClassifierWithCache).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('无关日志显示兜底，不强行匹配', async () => {
    render(<Page />);
    await waitFor(() => expect(loadClassifierWithCache).toHaveBeenCalled());
    const ta = screen.getByLabelText('错误日志');
    await userEvent.type(ta, 'the quick brown fox jumps over the lazy dog');
    const btn = screen.getByRole('button', { name: '分析日志' });
    await waitFor(() => expect(btn).not.toBeDisabled());
    await userEvent.click(btn);
    await waitFor(() => expect(classifyLog).toHaveBeenCalled());

    expect(await screen.findByText('暂未找到可靠匹配结果')).toBeTruthy();
  });

  it('模型-only 候选展示未校准参考分，不伪装成百分比匹配度', async () => {
    loadPipeline.mockResolvedValue({
      analyzeLog: () => ({
        top: { id: 'runtimeexception', title: '运行时异常', url: '/error/runtimeexception', severity: 'crash', max: 0.876, fromRule: false, provisional: true, needsConfirmation: true },
        causes: [
          { id: 'runtimeexception', title: '运行时异常', url: '/error/runtimeexception', max: 0.876 },
          { id: 'java-version', title: 'Java 版本不兼容', url: '/error/x', max: 0.512 },
        ],
        entities: { warningOnly: false },
        solution: { fault: '模型候选（仅供参考）', evidence: 'java.lang.RuntimeException', steps: ['核对崩溃报告'], notes: ['规则证据不足'] },
        launchState: 'unknown',
        evidenceChain: null,
        rootCause: { raw: 'java.lang.RuntimeException' },
      }),
    });
    try {
      render(<Page />);
      await waitFor(() => expect(loadClassifierWithCache).toHaveBeenCalled());
      const ta = screen.getByLabelText('错误日志');
      fireEvent.change(ta, { target: { value: 'java.lang.UnsupportedClassVersionError: compiled by a more recent version' } });
      const btn = screen.getByRole('button', { name: '分析日志' });
      await waitFor(() => expect(btn).not.toBeDisabled());
      fireEvent.click(btn);
      expect(await screen.findByText('模型参考分 0.876（未校准）')).toBeTruthy();
      expect(screen.queryByText(/匹配度\s*\d+%/)).toBeNull();
      expect(screen.getByText(/模型候选（仅供参考）/)).toBeTruthy();
      expect(screen.getByText(/参考分 0\.512（未校准）/)).toBeTruthy();
    } finally {
      loadPipeline.mockResolvedValue(await import('./searchPipeline'));
    }
  });

  it('空输入时搜索按钮禁用', async () => {
    render(<Page />);
    const btn = screen.getByRole('button', { name: '分析日志' });
    expect(btn).toBeDisabled();
    await act(async () => {});
  });
});
