// Any OpenAI-compatible Chat Completions API: OpenAI, OpenRouter, DeepSeek, Gemini, Groq, Ollama, LM Studio…
import { readSSE, fetchRetry } from './sse.js';

export function openaiProvider(cfg) {
  const base = cfg.baseUrl || 'https://api.openai.com/v1';
  return {
    name: 'openai',
    supportsPdf: false,
    async stream({ system, messages, tools, model, maxTokens, signal, onText, onRetry }) {
      const body = {
        model: model || cfg.model,
        messages: [{ role: 'system', content: system + (/qwen3/i.test(model || cfg.model) && cfg.think !== true ? '\n/no_think' : '') }, ...toWire(messages)],
        stream: true,
        max_tokens: maxTokens || cfg.maxTokens,
      };
      if (!/localhost|127\.0\.0\.1/.test(base)) body.stream_options = { include_usage: true };
      if (tools?.length) body.tools = tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
      const headers = { 'content-type': 'application/json' };
      if (cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey;
      if (/openrouter\.ai/.test(base)) { headers['HTTP-Referer'] = 'https://yasinkhodro.com'; headers['X-Title'] = 'Egent'; }
      const res = await fetchRetry(base + '/chat/completions', { method: 'POST', signal, headers, body: JSON.stringify(body) }, { onRetry });
      let text = ''; const calls = []; let finish = 'stop'; const usage = { input: 0, output: 0, cacheRead: 0 };
      for await (const { data } of readSSE(res, signal)) {
        if (data === '[DONE]') break;
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        if (ev.error) throw new Error('API: ' + (ev.error.message || data));
        if (ev.usage) { usage.input = ev.usage.prompt_tokens || 0; usage.output = ev.usage.completion_tokens || 0; usage.cacheRead = ev.usage.prompt_tokens_details?.cached_tokens || 0; }
        const ch = ev.choices?.[0]; if (!ch) continue;
        const d = ch.delta || {};
        if (d.content) { text += d.content; onText?.(d.content); }
        for (const tc of d.tool_calls || []) {
          const k = tc.index ?? calls.length;
          calls[k] ||= { id: '', name: '', args: '' };
          if (tc.id) calls[k].id = tc.id;
          if (tc.function?.name) calls[k].name += tc.function.name;
          if (tc.function?.arguments) calls[k].args += tc.function.arguments;
        }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
      const content = [];
      // some local models think out loud in <think> tags — keep it out of the answer
      text = text.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
      if (text) content.push({ type: 'text', text });
      for (const c of calls.filter(Boolean)) {
        let input = {}; try { input = c.args ? JSON.parse(c.args) : {}; } catch { input = { _raw: c.args }; }
        content.push({ type: 'tool_use', id: c.id || 'call_' + Math.random().toString(36).slice(2, 10), name: c.name, input });
      }
      const stopReason = content.some(b => b.type === 'tool_use') ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn';
      return { content, stopReason, usage };
    },
  };
}

function toWire(messages) {
  const out = [];
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    if (m.role === 'assistant') {
      const text = m.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
      const calls = m.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
      const o = { role: 'assistant', content: text || null };
      if (calls.length) o.tool_calls = calls;
      out.push(o);
      continue;
    }
    // user turn: tool results become `tool` messages; images inside results follow as a user message
    const extraParts = [];
    const userParts = [];
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        const blocks = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : b.content;
        const txt = blocks.filter(x => x.type === 'text').map(x => x.text).join('\n') || '(done)';
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? 'ERROR: ' : '') + txt });
        for (const x of blocks) if (x.type === 'image') extraParts.push(imgPart(x));
      } else if (b.type === 'text') userParts.push({ type: 'text', text: b.text });
      else if (b.type === 'image') userParts.push(imgPart(b));
      else if (b.type === 'pdf') userParts.push({ type: 'text', text: '[PDF attached — use read_file on its path to read the text]' });
    }
    if (extraParts.length) out.push({ role: 'user', content: [{ type: 'text', text: 'Images returned by the tool above:' }, ...extraParts] });
    if (userParts.length) out.push({ role: 'user', content: userParts.every(p => p.type === 'text') ? userParts.map(p => p.text).join('\n') : userParts });
  }
  return out;
}

const imgPart = b => ({ type: 'image_url', image_url: { url: `data:${b.media_type};base64,${b.data}` } });
