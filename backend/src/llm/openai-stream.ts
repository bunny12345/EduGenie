import { Readable } from 'stream';
import { recordModelUsage } from '../shared/request-performance';

export async function readOpenAiStream(
  body: Readable,
  model: string,
  onDelta: (text: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<string> {
  body.setEncoding('utf8');
  let buffer = '';
  let reply = '';
  let finished = false;
  for await (const chunk of body) {
    signal?.throwIfAborted();
    buffer += String(chunk);
    buffer = buffer.replace(/\r\n/g, '\n');
    if (buffer.length > 64 * 1024) throw new Error('Sam returned an invalid response stream. Please retry.');
    let boundary: number;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      signal?.throwIfAborted();
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = frame.split('\n').filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      if (data === '[DONE]') {
        if (!finished || !reply.trim()) throw new Error('Sam did not complete the reply. Please retry.');
        return reply.trim();
      }
      let event: unknown;
      try { event = JSON.parse(data); }
      catch { throw new Error('Sam returned an invalid response stream. Please retry.'); }
      if (!event || typeof event !== 'object' || 'error' in event ||
          !('choices' in event) || !Array.isArray(event.choices)) {
        throw new Error('Sam returned an invalid response stream. Please retry.');
      }
      if ('usage' in event && event.usage && typeof event.usage === 'object') recordModelUsage(model, event.usage);
      const choice: unknown = event.choices[0];
      if (choice === undefined) continue;
      if (!choice || typeof choice !== 'object') throw new Error('Sam returned an invalid response stream. Please retry.');
      if ('finish_reason' in choice && choice.finish_reason != null) {
        if (choice.finish_reason !== 'stop' && choice.finish_reason !== 'length') {
          throw new Error('Sam could not complete this reply. Please retry.');
        }
        finished = true;
      }
      if ('delta' in choice && choice.delta && typeof choice.delta === 'object' && 'content' in choice.delta) {
        const text = choice.delta.content;
        if (text != null && typeof text !== 'string') throw new Error('Sam returned an invalid response stream. Please retry.');
        if (typeof text === 'string' && text) {
          reply += text;
          await onDelta(text);
        }
      }
    }
  }
  signal?.throwIfAborted();
  throw new Error("Sam's reply was interrupted. Please retry.");
}
