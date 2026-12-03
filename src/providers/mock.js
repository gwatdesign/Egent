// A scripted fake model for tests: set cfg.mockScript to an array of turns.
// Each turn is either a string (final text) or { tools: [{ name, input }], text? }.
export function mockProvider(cfg) {
  let i = 0;
  return {
    name: 'mock',
    supportsPdf: true,
    calls: [],
    async stream({ messages, onText }) {
      this.calls.push(messages);
      const turn = (cfg.mockScript || [])[i++] ?? 'done';
      if (typeof turn === 'function') return turn(messages);
      if (typeof turn === 'string') { onText?.(turn); return { content: [{ type: 'text', text: turn }], stopReason: 'end_turn', usage: { input: 10, output: 5 } }; }
      const content = [];
      if (turn.text) { onText?.(turn.text); content.push({ type: 'text', text: turn.text }); }
      turn.tools.forEach((t, k) => content.push({ type: 'tool_use', id: `t${i}_${k}`, name: t.name, input: t.input }));
      return { content, stopReason: 'tool_use', usage: { input: 10, output: 5 } };
    },
  };
}
