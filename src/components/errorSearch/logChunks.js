// Bound the amount of text given to the textarea, even for a single very long line.
export const LOG_CHUNK_MAX_CHARS = 12000;
export const LOG_CHUNK_MAX_LINES = 80;

export function splitLogForDisplay(value) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n');
  if (!text) return [''];

  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + LOG_CHUNK_MAX_CHARS, text.length);
    let lines = 0;
    for (let i = start; i < end; i += 1) {
      if (text[i] === '\n' && ++lines >= LOG_CHUNK_MAX_LINES) {
        end = i + 1;
        break;
      }
    }
    // Keep a UTF-16 surrogate pair together when the character limit is reached.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) {
      end -= 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}
