/**
 * 对外日志行号只按 LF / CRLF 计数。
 * 部分导出日志含孤立 CR，它是行内控制字符，不能额外制造一行，
 * 否则异常声明会指向随后的栈帧，导致 raw 与 lineNo 不一致。
 */
export function splitLogLines(text) {
  return String(text == null ? '' : text).split(/\r\n|\n/);
}
