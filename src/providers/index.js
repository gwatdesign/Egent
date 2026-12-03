import { anthropicProvider } from './anthropic.js';
import { openaiProvider } from './openai.js';
import { mockProvider } from './mock.js';

export function makeProvider(cfg) {
  if (cfg.provider === 'mock') return mockProvider(cfg);
  if (cfg.provider === 'anthropic' || cfg.provider === 'claude') return anthropicProvider(cfg);
  return openaiProvider(cfg); // openai, openrouter, deepseek, gemini, ollama, lmstudio …
}
