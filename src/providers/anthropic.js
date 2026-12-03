// Claude (Anthropic Messages API) with streaming, tool use, images, PDFs and prompt caching.
import { readSSE, fetchRetry } from './sse.js';

export function anthropicProvider(cfg) {
  const base = cfg.baseUrl || 'https://api.anthropic.com';
  return {
    name: 'anthropic',
    supportsPdf: true,
    async stream({ system, messages, tools, model, maxTokens, signal, onText, onRetry }) {
      const body = {
        model: model || cfg.model,
        max_tokens: maxTokens || cfg.maxTokens,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages: withCache(messages.map(toWire)),
        stream: true,
      };
      if (tools?.length) body.tools = tools.map((t, i) => ({ name: t.name, description: t.description, input_schema: t.input_schema, ...(i === tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}) }));
      const res = await fetchRetry(base.replace(/\/v1$/, '') + '/v1/messages', {
        method: 'POST', signal,
        headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(body),
      }, { onRetry });
      const blocks = []; let stopReason = 'end_turn'; const usage = { input: 0, output: 0, cacheRead: 0 };
      for await (const { data } of readSSE(res, signal)) {
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        switch (ev.type) {
          case 'message_start': {
            const u = ev.message?.usage || {};
            usage.input = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
            usage.cacheRead = u.cache_read_input_tokens || 0;
            break;
          }
          case 'content_block_start': {
            const b = ev.content_block;
            if (b.type === 'text') blocks[ev.index] = { type: 'text', text: b.text || '' };
            else if (b.type === 'tool_use') blocks[ev.index] = { type: 'tool_use', id: b.id, name: b.name, input: {}, _json: '' };
            else blocks[ev.index] = { ...b };
            break;
          }
          case 'content_block_delta': {
            const b = blocks[ev.index]; const d = ev.delta;
            if (!b) break;
            if (d.type === 'text_delta') { b.text += d.text; onText?.(d.text); }
            else if (d.type === 'input_json_delta') b._json += d.partial_json;
            else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking;
            else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature;
            break;
          }
          case 'content_block_stop': {
            const b = blocks[ev.index];
            if (b?.type === 'tool_use') { try { b.input = b._json ? JSON.parse(b._json) : {}; } catch { b.input = { _raw: b._json }; } delete b._json; }
            break;
          }
          case 'message_delta':
            if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
            if (ev.usage?.output_tokens) usage.output = ev.usage.output_tokens;
            break;
          case 'error':
            throw new Error('Claude: ' + (ev.error?.message || data));
        }
      }
      return { content: blocks.filter(Boolean).filter(b => b.type !== 'text' || b.text), stopReason: stopReason === 'tool_use' ? 'tool_use' : stopReason, usage };
    },
  };
}

function toWire(m) {
  if (typeof m.content === 'string') return { role: m.role, content: m.content };
  return { role: m.role, content: m.content.map(blockToWire).filter(Boolean) };
}

function blockToWire(b) {
  switch (b.type) {
    case 'text': return b.text ? { type: 'text', text: b.text } : null;
    case 'image': return { type: 'image', source: { type: 'base64', media_type: b.media_type, data: b.data } };
    case 'pdf': return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b.data } };
    case 'tool_use': return { type: 'tool_use', id: b.id, name: b.name, input: b.input || {} };
    case 'tool_result': return {
      type: 'tool_result', tool_use_id: b.tool_use_id, is_error: !!b.is_error,
      content: typeof b.content === 'string' ? (b.content || '(empty)') : b.content.map(blockToWire).filter(Boolean),
    };
    case 'thinking': return b.signature ? { type: 'thinking', thinking: b.thinking || '', signature: b.signature } : null;
    default: return null;
  }
}

// cache the conversation prefix: mark the last block of the 2nd-to-last user message
function withCache(msgs) {
  let seen = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role !== 'user') continue;
    if (++seen === 2) {
      const m = msgs[i];
      if (typeof m.content === 'string') m.content = [{ type: 'text', text: m.content, cache_control: { type: 'ephemeral' } }];
      else if (m.content.length) m.content[m.content.length - 1] = { ...m.content[m.content.length - 1], cache_control: { type: 'ephemeral' } };
      break;
    }
  }
  return msgs;
}
