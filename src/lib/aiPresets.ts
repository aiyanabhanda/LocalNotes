import type { AiProvider } from '../types';

export interface AiProviderPreset {
  id: AiProvider;
  label: string;
  shortLabel: string;
  defaultName: string;
  baseUrl: string;
  defaultModel: string;
  modelHint: string;
  requiresFolderId?: boolean;
  requiresApiKey: boolean;
  showBaseUrlByDefault?: boolean;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    defaultName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    modelHint: 'Например: deepseek-chat (с инструментами), deepseek-reasoner',
    requiresApiKey: true,
  },
  {
    id: 'yandex',
    label: 'Yandex Cloud',
    shortLabel: 'Яндекс',
    defaultName: 'Яндекс',
    baseUrl: 'https://llm.api.cloud.yandex.net/v1',
    defaultModel: 'yandexgpt/latest',
    modelHint: 'Например: yandexgpt/latest, yandexgpt-lite/latest',
    requiresFolderId: true,
    requiresApiKey: true,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    shortLabel: 'Gemini',
    defaultName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    modelHint: 'Например: gemini-2.5-flash, gemini-2.5-pro',
    requiresApiKey: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    defaultName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat-v3-0324:free',
    modelHint: 'Например: deepseek/deepseek-chat-v3-0324:free, google/gemini-2.5-flash',
    requiresApiKey: true,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    defaultName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    modelHint: 'Например: gpt-4o-mini, gpt-4o, gpt-4.1-mini',
    requiresApiKey: true,
  },
  {
    id: 'custom',
    label: 'Свой API',
    shortLabel: 'Свой API',
    defaultName: 'Локальная модель',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2',
    modelHint: 'Любое имя модели (Ollama, LM Studio, vLLM или совместимый сервер)',
    requiresApiKey: false,
    showBaseUrlByDefault: true,
  },
];

export function getProviderPreset(provider: AiProvider): AiProviderPreset {
  return AI_PROVIDER_PRESETS.find((p) => p.id === provider) ?? AI_PROVIDER_PRESETS[0];
}
