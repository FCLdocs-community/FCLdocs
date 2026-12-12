import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import Page from './ErrorSearchPanel';
import { classifyLog } from './localModel';

vi.mock('./localModel', () => ({
  loadClassifier: vi.fn().mockResolvedValue({}),
  classifyLog: vi.fn().mockReturnValue({ results: [] }),
}));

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
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ entries: ENTRIES }),
    });
  });

  it('粘贴日志后能匹配并给出解决方案链接', async () => {
    render(<Page />);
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

  it('无关日志显示兜底，不强行匹配', async () => {
    render(<Page />);
    const ta = screen.getByLabelText('错误日志');
    await userEvent.type(ta, 'the quick brown fox jumps over the lazy dog');
    const btn = screen.getByRole('button', { name: '分析日志' });
    await waitFor(() => expect(btn).not.toBeDisabled());
    await userEvent.click(btn);
    await waitFor(() => expect(classifyLog).toHaveBeenCalled());

    expect(await screen.findByText('暂未找到可靠匹配结果')).toBeTruthy();
  });

  it('空输入时搜索按钮禁用', async () => {
    render(<Page />);
    const btn = screen.getByRole('button', { name: '分析日志' });
    expect(btn).toBeDisabled();
    await act(async () => {});
  });
});
