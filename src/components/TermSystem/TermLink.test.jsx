import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TermLink } from './index';

const MD = '# 标题\n\n**加粗** 正文\n\n<script>window.__xss=1</script>';

beforeEach(() => {
  global.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    text: async () => MD,
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TermLink 组件', () => {
  it('点击后打开弹窗并渲染术语内容', async () => {
    render(<TermLink path="term/测试" color="25c2a0">测试术语</TermLink>);
    fireEvent.click(screen.getByText('测试术语'));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
    expect(await screen.findByText('标题')).toBeInTheDocument();
  });

  it('渲染术语内容时清洗掉 script（无 XSS）', async () => {
    render(<TermLink path="term/测试" color="25c2a0">测试术语</TermLink>);
    fireEvent.click(screen.getByText('测试术语'));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(dialog.innerHTML).toContain('加粗');
    });
    expect(dialog.innerHTML).not.toContain('<script');
    expect(window.__xss).toBeUndefined();
  });

  it('请求的是 term/ 下的 .md 路径', async () => {
    render(<TermLink path="window:/term/存档#25c2a0" color="25c2a0">存档</TermLink>);
    fireEvent.click(screen.getByText('存档'));
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(global.fetch.mock.calls[0][0]).toBe('/term/存档.md');
  });

  it('加载失败时展示错误提示', async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found' }));
    render(<TermLink path="term/不存在" color="25c2a0">不存在</TermLink>);
    fireEvent.click(screen.getByText('不存在'));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.textContent).toContain('加载失败'));
  });
});
