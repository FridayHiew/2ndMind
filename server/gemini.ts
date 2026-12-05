import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import { getStoredSystemSettings, updateSystemSettings } from './systemSettings.ts';

const isAiStudioPreviewEnv = (process.env.APP_URL || '').includes('.run.app');

export let FREE_TEXT_VISION_MODEL =
  process.env.GEMINI_MODEL ||
  (isAiStudioPreviewEnv ? 'gemini-3.1-flash-lite' : 'gemini-3.8-flash');
export const FREE_EMBEDDING_MODEL =
  process.env.GEMINI_EMBEDDING_MODEL ||
  (isAiStudioPreviewEnv ? 'gemini-embedding-2' : 'gemini-embedding-001');

const FALLBACK_TEXT_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
];

const FALLBACK_AUDIO_MODELS = [
  'gemini-3.5-transcribe',
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
];

let cachedClient: GoogleGenAI | null = null;
let cachedGeminiApiKey = '';

function partHasInlineBinary(part: unknown): boolean {
  if (!part || typeof part !== 'object') return false;
  const p = part as Record<string, unknown>;
  if (p.inlineData && typeof p.inlineData === 'object') {
    const inlineObj = p.inlineData as Record<string, unknown>;
    if (typeof inlineObj.data === 'string' && inlineObj.data.length > 0) {
      return true;
    }
  }
  if (p.fileData && typeof p.fileData === 'object') {
    const fileObj = p.fileData as Record<string, unknown>;
    if (typeof fileObj.fileUri === 'string' && fileObj.fileUri.length > 0) {
      return true;
    }
  }
  return false;
}

function partHasAudioBinary(part: unknown): boolean {
  if (!part || typeof part !== 'object') return false;
  const p = part as Record<string, unknown>;
  if (p.inlineData && typeof p.inlineData === 'object') {
    const inlineObj = p.inlineData as Record<string, unknown>;
    const mime = typeof inlineObj.mimeType === 'string' ? inlineObj.mimeType.toLowerCase() : '';
    if (mime.startsWith('audio/') && typeof inlineObj.data === 'string' && inlineObj.data.length > 0) {
      return true;
    }
  }
  return false;
}

function contentsContainInlineBinary(contents: unknown): boolean {
  if (!contents || typeof contents === 'string') return false;
  if (Array.isArray(contents)) {
    return contents.some((item) => contentsContainInlineBinary(item));
  }
  if (typeof contents === 'object') {
    const obj = contents as Record<string, unknown>;
    if (partHasInlineBinary(obj)) return true;
    if (Array.isArray(obj.parts)) {
      return obj.parts.some((p) => partHasInlineBinary(p));
    }
  }
  return false;
}

function contentsContainAudioBinary(contents: unknown): boolean {
  if (!contents || typeof contents === 'string') return false;
  if (Array.isArray(contents)) {
    return contents.some((item) => contentsContainAudioBinary(item));
  }
  if (typeof contents === 'object') {
    const obj = contents as Record<string, unknown>;
    if (partHasAudioBinary(obj)) return true;
    if (Array.isArray(obj.parts)) {
      return obj.parts.some((p) => partHasAudioBinary(p));
    }
  }
  return false;
}

function extractSystemInstructionText(sys: unknown): string {
  if (!sys) return '';
  if (typeof sys === 'string') return sys.trim();
  if (Array.isArray(sys)) {
    return sys.map((s) => extractSystemInstructionText(s)).filter(Boolean).join('\n');
  }
  if (typeof sys === 'object') {
    const obj = sys as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text.trim();
    if (Array.isArray(obj.parts)) {
      return obj.parts
        .map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string'
          ? String((p as { text: string }).text).trim()
          : ''))
        .filter(Boolean)
        .join('\n');
    }
  }
  return '';
}

function convertGeminiSchemaToJsonHint(schema: unknown): string {
  if (!schema || typeof schema !== 'object') {
    return '\nIMPORTANT: You MUST respond with ONLY a valid JSON object (no markdown code fences, no extra commentary).';
  }
  const obj = schema as Record<string, unknown>;
  const isArraySchema = String(obj.type || '').toUpperCase().includes('ARRAY');
  if (isArraySchema) {
    return `\nIMPORTANT: You MUST respond with ONLY a valid JSON object of the form {"items": [...]} where "items" matches this array schema (no markdown code fences, no extra commentary):\n${JSON.stringify(
      schema
    )}`;
  }
  return `\nIMPORTANT: You MUST respond with ONLY a valid JSON object matching this schema (no markdown code fences, no extra commentary):\n${JSON.stringify(
    schema
  )}`;
}

interface OpenAiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

function convertGeminiContentsToOpenAiMessages(
  contents: GenerateContentParameters['contents'],
  systemInstruction?: string
): OpenAiChatMessage[] {
  const messages: OpenAiChatMessage[] = [];
  if (systemInstruction && systemInstruction.trim()) {
    messages.push({ role: 'system', content: systemInstruction.trim() });
  }

  if (typeof contents === 'string') {
    messages.push({ role: 'user', content: contents });
    return messages;
  }

  const contentList: Content[] = Array.isArray(contents)
    ? (contents as Content[])
    : [contents as Content];

  let callCounter = 1;
  let lastToolCallIdsByName: Record<string, string[]> = {};

  for (const item of contentList) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item === 'string') {
      messages.push({ role: 'user', content: item });
      continue;
    }
    const role = item.role === 'model' ? 'assistant' : 'user';
    const parts = Array.isArray(item.parts) ? item.parts : [];

    const textParts: string[] = [];
    const fnCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    const fnResponses: Array<{ id?: string; name: string; response: unknown }> = [];

    for (const p of parts) {
      if (!p || typeof p !== 'object') continue;
      if (typeof p.text === 'string' && p.text.trim()) {
        textParts.push(p.text);
      }
      if (p.functionCall && p.functionCall.name) {
        const callId = p.functionCall.id || `call_${callCounter++}_${p.functionCall.name}`;
        fnCalls.push({
          id: callId,
          name: p.functionCall.name,
          args: (p.functionCall.args as Record<string, unknown>) || {},
        });
      }
      if (p.functionResponse && p.functionResponse.name) {
        fnResponses.push({
          id: p.functionResponse.id,
          name: p.functionResponse.name,
          response: p.functionResponse.response,
        });
      }
    }

    if (fnCalls.length > 0) {
      lastToolCallIdsByName = {};
      for (const fc of fnCalls) {
        if (!lastToolCallIdsByName[fc.name]) lastToolCallIdsByName[fc.name] = [];
        lastToolCallIdsByName[fc.name].push(fc.id);
      }
      messages.push({
        role: 'assistant',
        content: textParts.join('\n') || null,
        tool_calls: fnCalls.map((fc) => ({
          id: fc.id,
          type: 'function',
          function: {
            name: fc.name,
            arguments: JSON.stringify(fc.args || {}),
          },
        })),
      });
    } else if (fnResponses.length > 0) {
      for (const fr of fnResponses) {
        const matchedId =
          fr.id ||
          (lastToolCallIdsByName[fr.name] && lastToolCallIdsByName[fr.name].shift()) ||
          `call_resp_${fr.name}`;
        messages.push({
          role: 'tool',
          tool_call_id: matchedId,
          content: JSON.stringify(fr.response ?? { ok: true }),
        });
      }
    } else if (textParts.length > 0) {
      messages.push({
        role,
        content: textParts.join('\n'),
      });
    }
  }

  return messages;
}

function convertGeminiTypeToJsonSchemaType(t: unknown): string {
  const s = String(t || 'STRING').toUpperCase();
  if (s.includes('OBJECT')) return 'object';
  if (s.includes('ARRAY')) return 'array';
  if (s.includes('BOOLEAN')) return 'boolean';
  if (s.includes('NUMBER') || s.includes('INTEGER')) return 'number';
  return 'string';
}

function convertGeminiSchemaToOpenAiParameters(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} };
  }
  const obj = schema as Record<string, unknown>;
  const type = convertGeminiTypeToJsonSchemaType(obj.type);
  const result: Record<string, unknown> = { type };
  if (typeof obj.description === 'string') {
    result.description = obj.description;
  }
  if (obj.properties && typeof obj.properties === 'object') {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
      props[k] = convertGeminiSchemaToOpenAiParameters(v);
    }
    result.properties = props;
  } else if (type === 'object') {
    result.properties = {};
  }
  if (obj.items) {
    result.items = convertGeminiSchemaToOpenAiParameters(obj.items);
  }
  if (Array.isArray(obj.required)) {
    result.required = obj.required;
  }
  return result;
}

async function callOpenAiCompatibleProvider(
  params: GenerateContentParameters,
  providerOverride?: 'deepseek' | 'openai_compatible' | 'local_llm'
): Promise<GenerateContentResponse> {
  const settings = getStoredSystemSettings();
  const activeProvider = providerOverride || settings.aiProvider;
  let baseUrl = 'https://api.deepseek.com/v1';
  let model = 'deepseek-chat';
  let apiKey = '';

  if (activeProvider === 'deepseek') {
    baseUrl = (settings.deepseekBaseUrl || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
    model = settings.deepseekModel || 'deepseek-chat';
    apiKey = (settings.deepseekApiKey || process.env.DEEPSEEK_API_KEY || '').trim();
    if (!apiKey) {
      throw new Error('DeepSeek API Key 尚未配置，请在 Settings 页面填写 DeepSeek API Key。');
    }
  } else if (activeProvider === 'local_llm') {
    baseUrl = (settings.localLlmBaseUrl || 'http://127.0.0.1:11434/v1').replace(/\/+$/, '');
    model = settings.localLlmModel || 'qwen2.5:14b';
    apiKey = (settings.localLlmApiKey || 'ollama').trim();
  } else {
    baseUrl = (settings.openaiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    model = settings.openaiModel || 'gpt-4o-mini';
    apiKey = (settings.openaiApiKey || process.env.OPENAI_API_KEY || '').trim();
    if (!apiKey) {
      throw new Error('OpenAI Compatible API Key 尚未配置，请在 Settings 页面填写。');
    }
  }

  const rawSys = extractSystemInstructionText(params.config?.systemInstruction);
  const expectsJson = params.config?.responseMimeType === 'application/json';
  const jsonHint = expectsJson
    ? convertGeminiSchemaToJsonHint(params.config?.responseSchema)
    : '';

  const messages = convertGeminiContentsToOpenAiMessages(
    params.contents,
    `${rawSys}${jsonHint}`.trim()
  );

  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: 0.3,
  };

  if (expectsJson) {
    body.response_format = { type: 'json_object' };
  }

  // Convert Gemini functionDeclarations to OpenAI tools
  const toolGroups = params.config?.tools as
    | Array<{ functionDeclarations?: FunctionDeclaration[] }>
    | undefined;
  const fnDecls: FunctionDeclaration[] = [];
  if (Array.isArray(toolGroups)) {
    for (const tg of toolGroups) {
      if (Array.isArray(tg?.functionDeclarations)) {
        fnDecls.push(...tg.functionDeclarations);
      }
    }
  }
  if (fnDecls.length > 0) {
    body.tools = fnDecls.map((fd) => ({
      type: 'function',
      function: {
        name: fd.name,
        description: fd.description || '',
        parameters: convertGeminiSchemaToOpenAiParameters(fd.parameters),
      },
    }));
  }

  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : `${baseUrl}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    // If local LLM or reasoning model doesn't support response_format or tools, retry gracefully
    if (resp.status === 400 && (body.response_format || body.tools)) {
      delete body.response_format;
      if (errText.toLowerCase().includes('tool') || errText.toLowerCase().includes('function')) {
        delete body.tools;
      }
      const retryResp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90_000),
      });
      if (retryResp.ok) {
        const retryData = (await retryResp.json()) as Record<string, unknown>;
        return buildGeminiResponseFromOpenAi(retryData, expectsJson);
      }
    }
    throw new Error(
      `[${activeProvider} API Error ${resp.status}]: ${errText.slice(0, 300)}`
    );
  }

  const data = (await resp.json()) as Record<string, unknown>;
  return buildGeminiResponseFromOpenAi(data, expectsJson);
}

function buildGeminiResponseFromOpenAi(
  data: Record<string, unknown>,
  expectsJson: boolean
): GenerateContentResponse {
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const firstChoice = (choices[0] || {}) as Record<string, unknown>;
  const message = (firstChoice.message || {}) as Record<string, unknown>;
  let text = typeof message.content === 'string' ? message.content.trim() : '';

  // Strip <think>...</think> reasoning tags produced by deepseek-r1 / reasoner / local qwq models
  if (text.includes('</think>')) {
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  }
  if (expectsJson) {
    if (text.startsWith('```')) {
      text = text
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();
    } else if (!text.startsWith('{') && !text.startsWith('[')) {
      const jsonBlockMatch = text.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
      if (jsonBlockMatch) {
        text = jsonBlockMatch[1].trim();
      }
    }
  }

  const rawToolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const functionCalls: FunctionCall[] = [];
  const candidateParts: Part[] = [];

  if (text) {
    candidateParts.push({ text });
  }

  for (const tc of rawToolCalls) {
    if (!tc || typeof tc !== 'object') continue;
    const tcObj = tc as Record<string, unknown>;
    const fnObj = (tcObj.function || {}) as Record<string, unknown>;
    const name = typeof fnObj.name === 'string' ? fnObj.name : '';
    if (!name) continue;
    let parsedArgs: Record<string, unknown> = {};
    if (typeof fnObj.arguments === 'string' && fnObj.arguments.trim()) {
      try {
        parsedArgs = JSON.parse(fnObj.arguments) as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
    }
    const fc: FunctionCall = {
      id: typeof tcObj.id === 'string' ? tcObj.id : undefined,
      name,
      args: parsedArgs,
    };
    functionCalls.push(fc);
    candidateParts.push({ functionCall: fc });
  }

  return {
    text,
    functionCalls: functionCalls.length > 0 ? functionCalls : undefined,
    candidates: [
      {
        content: {
          role: 'model',
          parts: candidateParts,
        },
      },
    ],
  } as unknown as GenerateContentResponse;
}

function getAiClient(): GoogleGenAI {
  const settings = getStoredSystemSettings();
  if (settings.geminiModel && settings.geminiModel !== FREE_TEXT_VISION_MODEL) {
    FREE_TEXT_VISION_MODEL = settings.geminiModel;
  }

  const apiKey = (settings.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();

  if (!cachedClient || cachedGeminiApiKey !== apiKey) {
    cachedGeminiApiKey = apiKey;
    const client = isAiStudioPreviewEnv
      ? new GoogleGenAI({
          apiKey: apiKey || 'placeholder-key',
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        })
      : new GoogleGenAI({ apiKey: apiKey || 'placeholder-key' });

    const origGenerateContent = client.models.generateContent.bind(client.models);
    client.models.generateContent = (async (params: Parameters<typeof origGenerateContent>[0]) => {
      const currentSettings = getStoredSystemSettings();
      const provider = currentSettings.aiProvider || 'gemini';
      const isMultimodal = contentsContainInlineBinary(params.contents);
      const liveKey = (currentSettings.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
      const liveHasValidGeminiKey = Boolean(liveKey && liveKey !== 'MY_GEMINI_API_KEY');

      // Route to DeepSeek / Local LLM / OpenAI-compatible when configured (unless multimodal fallback to Gemini applies)
      if (provider !== 'gemini') {
        if (isMultimodal) {
          if (!currentSettings.multimodalFallbackToGemini) {
            throw new Error(
              `当前选中的 AI 引擎 (${provider}) 不支持直接识别语音、图片或 PDF。请在 Settings 页面开启「语音/图片自动使用 Gemini 多模态辅助识别」。`
            );
          }
          if (!liveHasValidGeminiKey) {
            throw new Error(
              `当前选中的 AI 引擎 (${provider}) 需要 Gemini 辅助识别语音/图片/PDF，请在 Settings 页面配置有效的 GEMINI_API_KEY。`
            );
          }
          console.log(
            `[AI Router] Using Gemini multimodal fallback for audio/image/PDF extraction while primary provider is "${provider}".`
          );
        } else {
          return await callOpenAiCompatibleProvider(params);
        }
      }

      if (!liveHasValidGeminiKey) {
        throw new Error(
          'GEMINI_API_KEY 尚未配置，请在 Settings 页面或 .env 文件中设置。'
        );
      }

      const isAudio = contentsContainAudioBinary(params.contents);
      const requestedModel =
        typeof params.model === 'string' && params.model.trim()
          ? params.model.trim()
          : '';
      const targetModel =
        requestedModel === 'gemini-3.5-transcribe'
          ? 'gemini-3.5-transcribe'
          : currentSettings.geminiModel || FREE_TEXT_VISION_MODEL;
      try {
        return await origGenerateContent({
          ...params,
          model: targetModel,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isModelNotFound =
          msg.includes('404') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('no longer available') ||
          msg.includes('not found') ||
          msg.includes('not supported');
        const isTransientOverload =
          msg.includes('503') ||
          msg.includes('UNAVAILABLE') ||
          msg.toLowerCase().includes('high demand') ||
          msg.toLowerCase().includes('overloaded') ||
          msg.includes('429') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('500') ||
          msg.includes('502') ||
          msg.includes('504') ||
          msg.includes('INTERNAL');

        if (!isModelNotFound && !isTransientOverload) {
          throw err;
        }

        // If transient 503/high demand, pause 400ms and retry targetModel once before failing over
        if (isTransientOverload && !isModelNotFound) {
          await new Promise((r) => setTimeout(r, 400));
          try {
            return await origGenerateContent({
              ...params,
              model: targetModel,
            });
          } catch {
            // Proceed to multi-model failover below
          }
        }

        const suggestedMatch = msg.match(/use\s+models\/([a-zA-Z0-9._-]+)/i);
        const suggestedModel = suggestedMatch?.[1];
        const basePool = isAudio ? FALLBACK_AUDIO_MODELS : FALLBACK_TEXT_MODELS;
        const candidates = Array.from(
          new Set(
            [suggestedModel, ...basePool].filter(
              (m): m is string => Boolean(m) && m !== targetModel
            )
          )
        );

        let lastErr: unknown = err;
        for (const candidate of candidates) {
          try {
            console.warn(
              `[Gemini] Model "${targetModel}" returned ${
                isModelNotFound ? '404/NOT_FOUND' : '503/High-Demand'
              }. Failing over to "${candidate}"...`
            );
            const res = await origGenerateContent({
              ...params,
              model: candidate,
            });
            if (isModelNotFound && candidate !== 'gemini-3.5-transcribe') {
              FREE_TEXT_VISION_MODEL = candidate;
              updateSystemSettings({ geminiModel: candidate });
              console.log(`[Gemini] Permanently switched active model to "${candidate}".`);
            } else {
              console.log(
                `[Gemini] Successfully fulfilled request via failover model "${candidate}".`
              );
            }
            return res;
          } catch (fallbackErr) {
            lastErr = fallbackErr;
            await new Promise((r) => setTimeout(r, 250));
          }
        }

        // If all Gemini models experienced 503/429 on a non-multimodal request and DeepSeek/OpenAI key is configured, fail over to it
        if (!isMultimodal) {
          const hasDeepseek = Boolean(
            (currentSettings.deepseekApiKey || process.env.DEEPSEEK_API_KEY || '').trim()
          );
          const hasOpenai = Boolean(
            (currentSettings.openaiApiKey || process.env.OPENAI_API_KEY || '').trim()
          );
          const backupProviders: Array<'deepseek' | 'openai_compatible'> = [];
          if (hasDeepseek) backupProviders.push('deepseek');
          if (hasOpenai) backupProviders.push('openai_compatible');
          for (const backup of backupProviders) {
            try {
              console.warn(
                `[AI Router] All Gemini models returned 503/429; using configured ${backup} backup provider.`
              );
              return await callOpenAiCompatibleProvider(params, backup);
            } catch {
              // ignore backup failure and try next or throw lastErr
            }
          }
        }

        throw lastErr;
      }
    }) as typeof client.models.generateContent;

    cachedClient = client;
  }
  return cachedClient;
}

export function syncActiveGeminiModelFromSettings(): string {
  const s = getStoredSystemSettings();
  if (s.geminiModel && s.geminiModel.trim()) {
    FREE_TEXT_VISION_MODEL = s.geminiModel.trim();
  }
  return FREE_TEXT_VISION_MODEL;
}

export async function testActiveAiConnection(): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  reply: string;
  latencyMs: number;
}> {
  const start = Date.now();
  const s = getStoredSystemSettings();
  syncActiveGeminiModelFromSettings();
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: FREE_TEXT_VISION_MODEL,
    contents: '请用一句话简短回复：“AI 连接测试成功！”并报出你当前的模型身份。',
  });
  const latencyMs = Date.now() - start;
  const activeModel =
    s.aiProvider === 'deepseek'
      ? s.deepseekModel
      : s.aiProvider === 'local_llm'
      ? s.localLlmModel
      : s.aiProvider === 'openai_compatible'
      ? s.openaiModel
      : FREE_TEXT_VISION_MODEL;

  return {
    ok: true,
    provider: s.aiProvider || 'gemini',
    model: activeModel,
    reply: (response.text || '').trim() || 'OK',
    latencyMs,
  };
}

export interface NoteAttachmentRef {
  id: string;
  fileName: string;
  fileType: 'image' | 'pdf' | 'word' | 'ppt' | 'text' | 'md';
  mimeType: string;
  sizeBytes: number;
  source: 'web' | 'telegram';
  uploadedAt: number;
}

export interface RetrievedSource {
  index: number;
  noteId: string;
  noteTitle: string;
  collection: string;
  excerpt: string;
  score: number;
  attachments?: NoteAttachmentRef[];
}

export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

// --- Malaysia Time (UTC+8, Asia/Kuala_Lumpur) Utilities ---

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;
const WEEKDAYS_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface MalaysiaDateTime {
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:mm (24h)
  hour: number;
  minute: number;
  totalMinutes: number;
  weekdayIndex: number; // 0=Sun..6=Sat
  weekdayCn: string;
  weekdayEn: string;
  isoDisplay: string;
}

export function getMalaysiaDateTime(nowMs = Date.now()): MalaysiaDateTime {
  const myt = new Date(nowMs + MYT_OFFSET_MS);
  const year = myt.getUTCFullYear();
  const month = String(myt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(myt.getUTCDate()).padStart(2, '0');
  const hour = myt.getUTCHours();
  const minute = myt.getUTCMinutes();
  const weekdayIndex = myt.getUTCDay();

  const dateStr = `${year}-${month}-${day}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const weekdayCn = WEEKDAYS_CN[weekdayIndex];
  const weekdayEn = WEEKDAYS_EN[weekdayIndex];

  return {
    dateStr,
    timeStr,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    weekdayIndex,
    weekdayCn,
    weekdayEn,
    isoDisplay: `${dateStr} (${weekdayCn} / ${weekdayEn}) ${timeStr} MYT (UTC+8)`,
  };
}

export function getTomorrowMalaysiaDate(nowMs = Date.now()): MalaysiaDateTime {
  return getMalaysiaDateTime(nowMs + 24 * 60 * 60 * 1000);
}

export function addMinutesInMalaysiaTime(
  minutesToAdd: number,
  nowMs = Date.now()
): { targetMs: number; dateStr: string; timeStr: string } {
  const clamped = Math.max(1, Math.min(24 * 60, Math.round(minutesToAdd)));
  const targetMs = nowMs + clamped * 60 * 1000;
  const myt = getMalaysiaDateTime(targetMs);
  return {
    targetMs,
    dateStr: myt.dateStr,
    timeStr: myt.timeStr,
  };
}

export function getWeekdayLabelForDateStr(dateStr: string): string {
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const d = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0)
  );
  return WEEKDAYS_CN[d.getUTCDay()] || '';
}

export function subtractFiveMinutes(timeStr: string): string {
  const match = timeStr.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return timeStr;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const total = (h * 60 + m - 5 + 24 * 60) % (24 * 60);
  const rh = Math.floor(total / 60);
  const rm = total % 60;
  return `${String(rh).padStart(2, '0')}:${String(rm).padStart(2, '0')}`;
}

function buildUpcomingCalendarReference(nowMs = Date.now()): string {
  const lines: string[] = [];
  for (let offset = 0; offset < 14; offset++) {
    const dt = getMalaysiaDateTime(nowMs + offset * 24 * 60 * 60 * 1000);
    const rel =
      offset === 0
        ? '今天 (Today)'
        : offset === 1
        ? '明天 (Tomorrow)'
        : offset === 2
        ? '后天 (Day after tomorrow)'
        : `+${offset}天`;
    lines.push(`- ${dt.dateStr}: ${dt.weekdayCn} (${dt.weekdayEn}) [${rel}]`);
  }
  return lines.join('\n');
}

// --- Snooze Intent Detection & Parsing ---

export function looksLikeSnoozeIntent(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (/^\/snooze\b/i.test(clean)) return true;

  // Natural language patterns like "我还在忙，要多5分钟再提醒一次", "再过10分钟提醒我", "延后5分钟", "推迟15分钟"
  const snoozeRegex =
    /(?:多|再|过|等|延后|推迟|延迟)\s*(?:\d+|半|[一二三四五六七八九十两]+)\s*(?:分钟|分|小时|钟头|min|mins|minutes)\s*(?:后)?\s*(?:再)?(?:提醒|叫我|通知)?|(?:还在忙.*(?:再提醒|等下提醒))|\bsnooze\b/i;
  return snoozeRegex.test(clean);
}

function parseChineseNumberToken(token: string): number | null {
  const trimmed = token.trim();
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  const map: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
    十五: 15,
    二十: 20,
    三十: 30,
    四十五: 45,
  };
  return map[trimmed] ?? null;
}

export function parseSnoozeRequest(rawText: string): {
  minutes: number;
  targetQuery: string;
} {
  let working = rawText.replace(/^\/snooze\b/i, '').trim();
  let minutes = 5;

  if (/半\s*(?:小时|钟头)/.test(working)) {
    minutes = 30;
    working = working.replace(/半\s*(?:小时|钟头)/, ' ').trim();
  } else {
    const hrMatch = working.match(/(\d+|[一二两三四五])\s*(?:个)?(?:小时|钟头|hr|hours?)/i);
    const minMatch = working.match(
      /(\d+|[一二两三四五六七八九十]+)\s*(?:分钟|分|m|min|mins|minutes?)/i
    );
    if (hrMatch) {
      const n = parseChineseNumberToken(hrMatch[1]) || 1;
      minutes = n * 60;
      working = working.replace(hrMatch[0], ' ').trim();
    } else if (minMatch) {
      const n = parseChineseNumberToken(minMatch[1]) || 5;
      minutes = n;
      working = working.replace(minMatch[0], ' ').trim();
    } else {
      // Check trailing or standalone number in `/snooze 1 10` or `/snooze 10`
      const parts = working.split(/\s+/).filter(Boolean);
      if (parts.length >= 2 && /^\d+$/.test(parts[parts.length - 1])) {
        minutes = Number.parseInt(parts[parts.length - 1], 10);
        working = parts.slice(0, -1).join(' ');
      } else if (parts.length === 1 && /^\d+$/.test(parts[0])) {
        const val = Number.parseInt(parts[0], 10);
        // If user types `/snooze 5` or `/snooze 15` treat >= 5 as minutes, or 1..3 as task index with default 5m
        if (val >= 5) {
          minutes = val;
          working = '';
        }
      }
    }
  }

  // Clean filler phrases so any remaining keyword can match a specific task title (e.g. "吃饭")
  const targetQuery = working
    .replace(
      /(我还在忙|还在忙|现在忙|要多|再过|多|再|等下|延后|推迟|延迟|后|再提醒一次|提醒一次|再提醒我|提醒我|吧|呢|了|，|,|\.|。)/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  return {
    minutes: Math.max(1, Math.min(720, minutes)),
    targetQuery,
  };
}

// --- Schedule Configuration Intent Detection & Parsing (Today Digest & Tomorrow Preview) ---

export function looksLikeScheduleConfigIntent(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (/^\/(schedule|digesttime|settime)\b/i.test(clean)) return true;

  const hasTargetConcept =
    /(今日待办|今日代办|今天的待办|今天的代办|每日提醒|定点提醒|明日待办|明日代办|明天的待办|明天的代办|明天要做什么)/i.test(
      clean
    );
  const hasChangeOrTime =
    /(修改|改|设|设置|调|换成|变成|每天|今晚|晚上|早上|中午|下午|\d{1,2}\s*(?:点|:|：))/i.test(
      clean
    );

  return hasTargetConcept && hasChangeOrTime;
}

function extract24hTimesFromSegment(segment: string): string[] {
  const results: string[] = [];
  const regex =
    /(早上|上午|中午|下午|晚上|今晚|夜里|凌晨)?\s*(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2}|半)?\s*(?:分)?/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(segment)) !== null) {
    const period = match[1] || '';
    let h = Number.parseInt(match[2], 10);
    const minRaw = match[3] || '0';
    const m = minRaw === '半' ? 30 : Number.parseInt(minRaw, 10) || 0;

    if (period === '下午' || period === '晚上' || period === '今晚' || period === '夜里') {
      if (h < 12) h += 12;
    } else if (period === '中午' && h < 11) {
      h += 12;
    }
    if (h >= 0 && h < 24 && m >= 0 && m < 60) {
      const formatted = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      if (!results.includes(formatted)) {
        results.push(formatted);
      }
    }
  }
  return results;
}

export async function parseScheduleConfigFromText(
  rawText: string,
  forceConfig = false
): Promise<{
  isScheduleUpdate: boolean;
  todayDigestTimes?: string[];
  tomorrowDigestTime?: string;
}> {
  const trimmed = rawText.trim();
  if (!trimmed) return { isScheduleUpdate: false };

  // Handle explicit `/schedule today 08:30 12:30` or `/schedule tomorrow 22:00`
  if (/^\/(schedule|digesttime|settime)\b/i.test(trimmed)) {
    const arg = trimmed.replace(/^\/(schedule|digesttime|settime)\b/i, '').trim();
    if (!arg) {
      return { isScheduleUpdate: false };
    }
    const lower = arg.toLowerCase();
    if (lower.startsWith('today') || lower.startsWith('今日')) {
      const rest = arg.replace(/^(today|今日(?:待办|代办)?)\s*/i, '');
      const times = extract24hTimesFromSegment(rest);
      if (times.length > 0) {
        return { isScheduleUpdate: true, todayDigestTimes: times.sort() };
      }
    }
    if (lower.startsWith('tomorrow') || lower.startsWith('明日')) {
      const rest = arg.replace(/^(tomorrow|明日(?:待办|代办)?)\s*/i, '');
      const times = extract24hTimesFromSegment(rest);
      if (times.length > 0) {
        return { isScheduleUpdate: true, tomorrowDigestTime: times[0] };
      }
    }
  }

  // Try Gemini 3.1 Flash Lite structured extraction first
  try {
    const ai = getAiClient();
    const response = await withRetry(() =>
      ai.models.generateContent({
        model: FREE_TEXT_VISION_MODEL,
        contents: `Determine if the user is configuring/changing their daily reminder digest notification schedule times:
1. "Today Digest Times" (今日待办/今日代办提醒时间): What time(s) each day the system sends a summary of today's tasks (e.g. default 08:00 and 12:00).
2. "Tomorrow Preview Time" (明日待办/明日代办/今晚提醒明天要做什么的时间): What time each evening/day the system sends a preview of tomorrow's tasks (e.g. "今晚10点提醒明天要做什么" -> "22:00").

Rules:
- Convert all times to 24-hour "HH:mm" format (e.g., "早上8点半" -> "08:30", "中午12点" -> "12:00", "下午1点" -> "13:00", "晚上10点" / "今晚10点" -> "22:00").
- If the user is only changing Today Digest Times, set updateToday=true, todayTimes=["HH:mm", ...], and updateTomorrow=false.
- If the user is only changing Tomorrow Preview Time, set updateTomorrow=true, tomorrowTime="HH:mm", and updateToday=false.
- If the user is changing both in the same message, set both updateToday=true and updateTomorrow=true.
- IMPORTANT: If the user is simply adding a one-off task reminder (like "提醒我明天10点开会"), set isScheduleConfig=false! Only set isScheduleConfig=true when they are configuring the daily digest times for 今日待办/代办 or 明日待办/代办/提醒明天要做什么.

ForceConfig: ${forceConfig ? 'true' : 'false'}
User Message: ${trimmed}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isScheduleConfig: { type: Type.BOOLEAN },
              updateToday: { type: Type.BOOLEAN },
              todayTimes: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              updateTomorrow: { type: Type.BOOLEAN },
              tomorrowTime: { type: Type.STRING },
            },
            required: [
              'isScheduleConfig',
              'updateToday',
              'todayTimes',
              'updateTomorrow',
              'tomorrowTime',
            ],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text || '{}').trim()) as {
      isScheduleConfig?: boolean;
      updateToday?: boolean;
      todayTimes?: string[];
      updateTomorrow?: boolean;
      tomorrowTime?: string;
    };

    if (!parsed.isScheduleConfig && !forceConfig) {
      return { isScheduleUpdate: false };
    }

    const validTime = (t: string) => /^\d{2}:\d{2}$/.test(t.trim());
    const todayDigestTimes =
      parsed.updateToday && Array.isArray(parsed.todayTimes)
        ? parsed.todayTimes.map((t) => t.trim()).filter(validTime).sort()
        : undefined;
    const tomorrowDigestTime =
      parsed.updateTomorrow &&
      typeof parsed.tomorrowTime === 'string' &&
      validTime(parsed.tomorrowTime)
        ? parsed.tomorrowTime.trim()
        : undefined;

    if (
      (todayDigestTimes && todayDigestTimes.length > 0) ||
      tomorrowDigestTime
    ) {
      return {
        isScheduleUpdate: true,
        todayDigestTimes:
          todayDigestTimes && todayDigestTimes.length > 0 ? todayDigestTimes : undefined,
        tomorrowDigestTime,
      };
    }
  } catch (err) {
    console.warn('Schedule config parser fallback:', err instanceof Error ? err.message : err);
  }

  // Deterministic fallback
  const hasTomorrow = /(明日待办|明日代办|明天的待办|明天的代办|明天要做什么)/i.test(trimmed);
  const hasToday = /(今日待办|今日代办|今天的待办|今天的代办)/i.test(trimmed);
  const extracted = extract24hTimesFromSegment(trimmed);

  if (extracted.length === 0) {
    return { isScheduleUpdate: false };
  }

  if (hasTomorrow && !hasToday) {
    // If user said "10点提醒明日代办" without "早上", 10点 for tomorrow preview usually means 22:00
    let tm = extracted[0];
    if (tm === '10:00' && /晚|夜|明日|明天/.test(trimmed) && !/早|上午/.test(trimmed)) {
      tm = '22:00';
    }
    return { isScheduleUpdate: true, tomorrowDigestTime: tm };
  }

  if (hasToday && !hasTomorrow) {
    return { isScheduleUpdate: true, todayDigestTimes: extracted.sort() };
  }

  return {
    isScheduleUpdate: true,
    todayDigestTimes: extracted.sort(),
  };
}

export type ReminderRecurrence = 'none' | 'daily' | 'weekly' | 'monthly';

export interface ParsedReminderTask {
  title: string;
  dueDate: string; // YYYY-MM-DD in Malaysia Time
  dueTime: string | null; // HH:mm in 24-hour format or null for all-day
  recurrence: ReminderRecurrence;
  phoneCall: boolean; // true when user requests a phone call / urgent call reminder
  matchedExplicitDate?: boolean;
}

const EN_MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function parseChineseDayOrMonthNumber(raw: string): number | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number.parseInt(s, 10);
  const digitMap: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    初一: 1,
    初二: 2,
    初三: 3,
    初四: 4,
    初五: 5,
    初六: 6,
    初七: 7,
    初八: 8,
    初九: 9,
    初十: 10,
  };
  if (digitMap[s] !== undefined) return digitMap[s];
  if (s === '十') return 10;
  if (s === '二十' || s === '廿') return 20;
  if (s === '三十' || s === '卅') return 30;
  if (s.startsWith('十') && s.length === 2 && digitMap[s[1]] !== undefined) {
    return 10 + digitMap[s[1]];
  }
  if ((s.startsWith('二十') || s.startsWith('廿')) && digitMap[s[s.length - 1]] !== undefined) {
    return 20 + digitMap[s[s.length - 1]];
  }
  if ((s.startsWith('三十') || s.startsWith('卅')) && digitMap[s[s.length - 1]] !== undefined) {
    return 30 + digitMap[s[s.length - 1]];
  }
  return null;
}

function buildValidIsoDate(
  month: number,
  day: number,
  nowMyt: MalaysiaDateTime,
  explicitYear?: number
): string | null {
  if (!Number.isFinite(month) || !Number.isFinite(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const [curY, curM, curD] = nowMyt.dateStr.split('-').map((n) => Number.parseInt(n, 10));
  let targetY = explicitYear && explicitYear >= 2020 && explicitYear <= 2100 ? explicitYear : curY;
  if (!explicitYear) {
    if (month < curM || (month === curM && day < curD)) {
      targetY = curY + 1;
    }
  }
  const maxDayInMonth = new Date(Date.UTC(targetY, month, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInMonth);
  return `${targetY}-${String(month).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

function buildRelativeMonthDayIsoDate(
  monthOffset: number,
  day: number,
  nowMyt: MalaysiaDateTime,
  autoAdvanceIfPastInCurrentMonth: boolean
): string | null {
  if (!Number.isFinite(day) || day < 1 || day > 31) return null;
  const [curY, curM, curD] = nowMyt.dateStr.split('-').map((n) => Number.parseInt(n, 10));
  let effOffset = monthOffset;
  if (effOffset === 0 && autoAdvanceIfPastInCurrentMonth && day < curD) {
    effOffset = 1;
  }
  let targetY = curY;
  let targetM = curM + effOffset;
  while (targetM > 12) {
    targetM -= 12;
    targetY += 1;
  }
  const maxDayInMonth = new Date(Date.UTC(targetY, targetM, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInMonth);
  return `${targetY}-${String(targetM).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

const DATE_CONNECTOR_PREFIX =
  '(?:(?:，|,|\\s)*(?:的)?(?:日期是|日期为|日期定在|日期设在|日期改到|日期改去|日期改为|日期改成|日期在|日期[:：]|日期|时间是|时间为|时间定在|定在|设在|改到|改去|改为|改成|安排在|在|于|\\bon\\b|\\bdate\\s+is\\b|\\bdate[:：])\\s*)?';

export function extractNaturalDateFromText(
  rawText: string,
  nowMs = Date.now()
): { dueDate: string | null; remainingText: string; matchedDate: boolean } {
  const nowMyt = getMalaysiaDateTime(nowMs);
  const [curY, curM] = nowMyt.dateStr.split('-').map((n) => Number.parseInt(n, 10));
  let text = rawText;

  // 1. Explicit YYYY-MM-DD / YYYY/M/D / YYYY.M.D / YYYY年M月D号/日
  const ymdRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}(20\\d{2})\\s*(?:[-/.年])\\s*(\\d{1,2})\\s*(?:[-/.月])\\s*(\\d{1,2})\\s*(?:号|日)?`,
    'i'
  );
  const ymdMatch = text.match(ymdRegex);
  if (ymdMatch) {
    const y = Number.parseInt(ymdMatch[1], 10);
    const m = Number.parseInt(ymdMatch[2], 10);
    const d = Number.parseInt(ymdMatch[3], 10);
    const iso = buildValidIsoDate(m, d, nowMyt, y);
    if (iso) {
      return {
        dueDate: iso,
        remainingText: text.replace(ymdMatch[0], ' ').trim(),
        matchedDate: true,
      };
    }
  }

  // 2. Explicit DD/MM/YYYY or DD-MM-YYYY
  const dmyYearRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}\\b(\\d{1,2})[\\/-](\\d{1,2})[\\/-](20\\d{2})\\b`,
    'i'
  );
  const dmyYearMatch = text.match(dmyYearRegex);
  if (dmyYearMatch) {
    const a = Number.parseInt(dmyYearMatch[1], 10);
    const b = Number.parseInt(dmyYearMatch[2], 10);
    const y = Number.parseInt(dmyYearMatch[3], 10);
    const m = a > 12 ? b : b > 12 ? a : b; // Malaysia convention DD/MM/YYYY
    const d = a > 12 ? a : b > 12 ? b : a;
    const iso = buildValidIsoDate(m, d, nowMyt, y);
    if (iso) {
      return {
        dueDate: iso,
        remainingText: text.replace(dmyYearMatch[0], ' ').trim(),
        matchedDate: true,
      };
    }
  }

  // 3. Chinese Month + Day: "12月9号", "12月19日", "十二月九号", "日期是 12月9号", "12月19"
  const cnMonthDayRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}(\\d{1,2}|十[一二]|[一二三四五六七八九十])\\s*月\\s*(\\d{1,2}|三十[一]?|二十[一二三四五六七八九]?|廿[一二三四五六七八九]?|十[一二三四五六七八九]?|初[一二三四五六七八九十]|[一二三四五六七八九])(?:\\s*(?:号|日)|(?=$|\\s|[，,。；;！!？?]))`,
    'i'
  );
  const cnMonthDayMatch = text.match(cnMonthDayRegex);
  if (cnMonthDayMatch) {
    const m = parseChineseDayOrMonthNumber(cnMonthDayMatch[1]);
    const d = parseChineseDayOrMonthNumber(cnMonthDayMatch[2]);
    if (m !== null && d !== null) {
      const iso = buildValidIsoDate(m, d, nowMyt);
      if (iso) {
        return {
          dueDate: iso,
          remainingText: text.replace(cnMonthDayMatch[0], ' ').trim(),
          matchedDate: true,
        };
      }
    }
  }

  // 4. Relative Chinese Month + Day: "这个月19号", "本月9日", "下个月15号", "下月5日"
  const relMonthDayRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}(这个月|本月|下个月|下月)\\s*(\\d{1,2}|三十[一]?|二十[一二三四五六七八九]?|廿[一二三四五六七八九]?|十[一二三四五六七八九]?|初[一二三四五六七八九十]|[一二三四五六七八九])\\s*(?:号|日)`,
    'i'
  );
  const relMonthDayMatch = text.match(relMonthDayRegex);
  if (relMonthDayMatch) {
    const isNextMonth = /下/.test(relMonthDayMatch[1]);
    const d = parseChineseDayOrMonthNumber(relMonthDayMatch[2]);
    if (d !== null) {
      const iso = buildRelativeMonthDayIsoDate(isNextMonth ? 1 : 0, d, nowMyt, false);
      if (iso) {
        return {
          dueDate: iso,
          remainingText: text.replace(relMonthDayMatch[0], ' ').trim(),
          matchedDate: true,
        };
      }
    }
  }

  // 5. English Month + Day ("Dec 9", "Dec 19th", "December 19, 2026", "19 Dec", "19th December")
  const enMonthNames =
    'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
  const enMdRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}\\b(${enMonthNames})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(20\\d{2}))?\\b`,
    'i'
  );
  const enMdMatch = text.match(enMdRegex);
  if (enMdMatch) {
    const m = EN_MONTH_MAP[enMdMatch[1].toLowerCase().slice(0, 3)];
    const d = Number.parseInt(enMdMatch[2], 10);
    const y = enMdMatch[3] ? Number.parseInt(enMdMatch[3], 10) : undefined;
    if (m && d) {
      const iso = buildValidIsoDate(m, d, nowMyt, y);
      if (iso) {
        return {
          dueDate: iso,
          remainingText: text.replace(enMdMatch[0], ' ').trim(),
          matchedDate: true,
        };
      }
    }
  }

  const enDmRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${enMonthNames})\\.?(?:,?\\s*(20\\d{2}))?\\b`,
    'i'
  );
  const enDmMatch = text.match(enDmRegex);
  if (enDmMatch) {
    const d = Number.parseInt(enDmMatch[1], 10);
    const m = EN_MONTH_MAP[enDmMatch[2].toLowerCase().slice(0, 3)];
    const y = enDmMatch[3] ? Number.parseInt(enDmMatch[3], 10) : undefined;
    if (m && d) {
      const iso = buildValidIsoDate(m, d, nowMyt, y);
      if (iso) {
        return {
          dueDate: iso,
          remainingText: text.replace(enDmMatch[0], ' ').trim(),
          matchedDate: true,
        };
      }
    }
  }

  // 6. Standalone Chinese Day of Month: "19号", "9号", "19日", "日期是19号" (not preceded by 每/月/第/#)
  const standaloneDayRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}(?<![\\d月每第#\\-a-zA-Z])(\\d{1,2}|三十[一]?|二十[一二三四五六七八九]?|廿[一二三四五六七八九]?|十[一二三四五六七八九]?|初[一二三四五六七八九十]|[一二三四五六七八九])\\s*(?:号|日)(?![\\d月])`,
    'i'
  );
  const standaloneDayMatch = text.match(standaloneDayRegex);
  if (standaloneDayMatch) {
    const d = parseChineseDayOrMonthNumber(standaloneDayMatch[1]);
    if (d !== null && d >= 1 && d <= 31) {
      const iso = buildRelativeMonthDayIsoDate(0, d, nowMyt, true);
      if (iso) {
        return {
          dueDate: iso,
          remainingText: text.replace(standaloneDayMatch[0], ' ').trim(),
          matchedDate: true,
        };
      }
    }
  }

  // 7. Slash Date M/D or D/M ("12/9", "12/19", "19/12")
  const slashDateRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}(?<![#\\d\\-/])\\b(\\d{1,2})\\/(\\d{1,2})\\b(?![\\/\\-]\\d)`,
    'i'
  );
  const slashMatch = text.match(slashDateRegex);
  if (slashMatch) {
    const a = Number.parseInt(slashMatch[1], 10);
    const b = Number.parseInt(slashMatch[2], 10);
    let m = a;
    let d = b;
    if (a > 12 && b <= 12) {
      d = a;
      m = b;
    } else if (b > 12 && a <= 12) {
      m = a;
      d = b;
    } else if (b === curM && a !== curM) {
      d = a;
      m = b;
    }
    const iso = buildValidIsoDate(m, d, nowMyt);
    if (iso) {
      return {
        dueDate: iso,
        remainingText: text.replace(slashMatch[0], ' ').trim(),
        matchedDate: true,
      };
    }
  }

  // 8. Relative Day Offset: "3天后", "五天之后", "in 3 days"
  const daysLaterCnMatch = text.match(
    new RegExp(
      `${DATE_CONNECTOR_PREFIX}(\\d{1,2}|[一二两三四五六七八九十]+)\\s*天(?:后|之后|以后)`,
      'i'
    )
  );
  if (daysLaterCnMatch) {
    const n = parseChineseDayOrMonthNumber(daysLaterCnMatch[1]);
    if (n !== null && n >= 1 && n <= 365) {
      return {
        dueDate: getMalaysiaDateTime(nowMs + n * 86400000).dateStr,
        remainingText: text.replace(daysLaterCnMatch[0], ' ').trim(),
        matchedDate: true,
      };
    }
  }

  const daysLaterEnMatch = text.match(/\bin\s+(\d{1,2})\s+days?\b/i);
  if (daysLaterEnMatch) {
    const n = Number.parseInt(daysLaterEnMatch[1], 10);
    if (n >= 1 && n <= 365) {
      return {
        dueDate: getMalaysiaDateTime(nowMs + n * 86400000).dateStr,
        remainingText: text.replace(daysLaterEnMatch[0], ' ').trim(),
        matchedDate: true,
      };
    }
  }

  // 9. Relative Today / Tomorrow / Day-after-tomorrow
  const dahoutianMatch = text.match(new RegExp(`${DATE_CONNECTOR_PREFIX}大后天`, 'i'));
  if (dahoutianMatch) {
    return {
      dueDate: getMalaysiaDateTime(nowMs + 3 * 86400000).dateStr,
      remainingText: text.replace(dahoutianMatch[0], ' ').trim(),
      matchedDate: true,
    };
  }

  const houtianMatch = text.match(new RegExp(`${DATE_CONNECTOR_PREFIX}后天`, 'i'));
  if (houtianMatch) {
    return {
      dueDate: getMalaysiaDateTime(nowMs + 2 * 86400000).dateStr,
      remainingText: text.replace(houtianMatch[0], ' ').trim(),
      matchedDate: true,
    };
  }

  const tomorrowMatch = text.match(
    new RegExp(`${DATE_CONNECTOR_PREFIX}(?:明天|明日|明早|明晚|\\btomorrow\\b)`, 'i')
  );
  if (tomorrowMatch) {
    const rawMatched = tomorrowMatch[0];
    // Preserve 早/晚 if user said 明早8点 or 明晚7点 so time parser still sees 早上/晚上 context
    const replacement = /明早/.test(rawMatched)
      ? ' 早上 '
      : /明晚/.test(rawMatched)
      ? ' 晚上 '
      : ' ';
    return {
      dueDate: getMalaysiaDateTime(nowMs + 86400000).dateStr,
      remainingText: text.replace(rawMatched, replacement).trim(),
      matchedDate: true,
    };
  }

  const todayMatch = text.match(
    new RegExp(`${DATE_CONNECTOR_PREFIX}(?:今天|今日|今晚|\\btoday\\b|\\btonight\\b)`, 'i')
  );
  if (todayMatch) {
    const rawMatched = todayMatch[0];
    const replacement = /今晚|\btonight\b/i.test(rawMatched) ? ' 晚上 ' : ' ';
    return {
      dueDate: nowMyt.dateStr,
      remainingText: text.replace(rawMatched, replacement).trim(),
      matchedDate: true,
    };
  }

  // 10. Chinese & English Weekdays: "这个星期三", "下周五", "礼拜六", "next Friday"
  const wkRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}(这个|本|下个|下)?(?:星期|周|礼拜)([1-7一二三四五六日天])`,
    'i'
  );
  const wkMatch = text.match(wkRegex);
  if (wkMatch) {
    const prefix = wkMatch[1] || '';
    const token = wkMatch[2];
    const map: Record<string, number> = {
      '1': 1,
      一: 1,
      '2': 2,
      二: 2,
      '3': 3,
      三: 3,
      '4': 4,
      四: 4,
      '5': 5,
      五: 5,
      '6': 6,
      六: 6,
      '7': 0,
      日: 0,
      天: 0,
    };
    const targetWk = map[token];
    if (targetWk !== undefined) {
      let diff = (targetWk - nowMyt.weekdayIndex + 7) % 7;
      if ((prefix === '下' || prefix === '下个') && diff < 7) {
        diff += 7;
      }
      return {
        dueDate: getMalaysiaDateTime(nowMs + diff * 86400000).dateStr,
        remainingText: text.replace(wkMatch[0], ' ').trim(),
        matchedDate: true,
      };
    }
  }

  const enWkRegex = new RegExp(
    `${DATE_CONNECTOR_PREFIX}\\b(this|next)?\\s*(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b`,
    'i'
  );
  const enWkMatch = text.match(enWkRegex);
  if (enWkMatch) {
    const prefix = (enWkMatch[1] || '').toLowerCase();
    const wkName = enWkMatch[2].toLowerCase();
    const enWkMap: Record<string, number> = {
      sunday: 0,
      monday: 1,
      tuesday: 2,
      wednesday: 3,
      thursday: 4,
      friday: 5,
      saturday: 6,
    };
    const targetWk = enWkMap[wkName];
    if (targetWk !== undefined) {
      let diff = (targetWk - nowMyt.weekdayIndex + 7) % 7;
      if (prefix === 'next' && diff < 7) {
        diff += 7;
      } else if (!prefix && diff === 0) {
        diff = 7;
      }
      return {
        dueDate: getMalaysiaDateTime(nowMs + diff * 86400000).dateStr,
        remainingText: text.replace(enWkMatch[0], ' ').trim(),
        matchedDate: true,
      };
    }
  }

  return {
    dueDate: null,
    remainingText: text,
    matchedDate: false,
  };
}

function normalizeIsoDateCandidate(
  rawDate: string | undefined | null,
  nowMs = Date.now()
): string | null {
  const s = (rawDate || '').trim();
  if (!s) return null;
  const isoMatch = s.match(/^(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (isoMatch) {
    const nowMyt = getMalaysiaDateTime(nowMs);
    return buildValidIsoDate(
      Number.parseInt(isoMatch[2], 10),
      Number.parseInt(isoMatch[3], 10),
      nowMyt,
      Number.parseInt(isoMatch[1], 10)
    );
  }
  const extracted = extractNaturalDateFromText(s, nowMs);
  return extracted.matchedDate ? extracted.dueDate : null;
}

export function cleanReminderTitle(rawTitle: string, nowMs = Date.now()): string {
  // Also strip any residual date phrase that may have been left inside rawTitle by an LLM
  const dateStripped = extractNaturalDateFromText(rawTitle, nowMs).remainingText;

  return dateStripped
    .replace(/^\/(remind|reminder|todo)\b\s*/i, '')
    .replace(
      /(?:，|,|\s)*(?:记得|要|请|帮我)?(?:打电话给我|打电话提醒我|打电话提醒|打电话|打给我|电话提醒|语音电话提醒|\bcall\s+me\b)/gi,
      ' '
    )
    .replace(
      /^(?:请|帮我|麻烦|我要|想要|想)?\s*(?:紧急提醒我|紧急提醒|提醒我|提醒|添加提醒|新增提醒|创建提醒|加个提醒|加一个提醒|设个提醒|设置提醒|设定提醒|添加日程|新增日程|添加待办|新增待办|添加代办|新增代办|添加|新增|创建|加入|加个|加一个|记录一下|记录|记一下|记下|备注|安排|记得|别忘了|待办|代办|add\s+a?\s*reminder\s+(?:to|for)|add\s+reminder|add|remind\s+me\s+(?:to|on|at)|remind\s+me|set\s+a?\s*reminder\s+(?:for|to)|set\s+reminder)\s*[:：，,\-]?\s*/i,
      ''
    )
    .replace(
      /(?:，|,|。|；|;|\s)*(?:的)?(?:日期是|日期为|日期定在|日期设在|日期在|日期[:：]?|时间是|时间为|时间定在|时间在|时间[:：]?|定在|设在|改在|改到|改去|在|于|\bon\b|\bat\b|\bdate\s+is\b|\bdate[:：]?|\btime\s+is\b)\s*$/i,
      ''
    )
    .replace(
      /^(?:的)?(?:日期是|日期为|日期[:：]?|时间是|时间为|时间[:：]?|定在|设在|要做|去做|去|做|需要|要|是|为|在|于|，|,|。|；|;|:|：|\-|—|\s)+/i,
      ''
    )
    .replace(/[，,。；;、:：\-—\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fast heuristic check to see if a natural-language chat message might be a reminder request
 * rather than a knowledge base Q&A query.
 */
export function looksLikeReminderIntent(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (/^\/(remind|reminder|todo)\b/i.test(clean)) return true;

  // Chinese & English natural reminder triggers (including 添加/新增 + 日期)
  const triggerRegex =
    /(提醒我|提醒|记得|别忘了|待办|代办|安排|添加提醒|新增提醒|添加日程|新增日程|remind\s+me|set\s+a?\s*reminder|don't\s+forget\s+to)/i;
  if (triggerRegex.test(clean)) return true;

  // Explicit "添加/新增/记录 ... 日期是/12月9号/19号"
  if (
    /^(?:请|帮我|麻烦)?(?:添加|新增|创建|加入|加个|加一个|记录|记一下)\s+.+/i.test(clean) &&
    extractNaturalDateFromText(clean).matchedDate
  ) {
    return true;
  }

  // Recurring patterns like "每天早上9点吃药", "每个星期三下午3点开周会", "每个月1号交房租"
  const recurringActionRegex =
    /(?:每天|每日|每周|每星期|每礼拜|每个星期|每个周|每个礼拜|每月|每个月).*(?:要做|做|去|开会|交|完成|准备|吃|喝|打卡|复盘|提醒)/i;
  if (recurringActionRegex.test(clean)) return true;

  // Date/weekday + time or action patterns like "明天12点吃饭", "今天下午3点开会", "这个星期3要做A", "12月9号婚礼"
  const scheduleActionRegex =
    /(?:今天|今日|明天|明日|后天|大后天|今晚|明早|明晚|\d{1,2}\s*月\s*\d{1,2}\s*(?:号|日)|(?:这个|本|下个|下)?(?:星期|周|礼拜)[1-7一二三四五六日天]).*(?:\d{1,2}\s*(?:点|:|：)|[012]\d[0-5]\d|要做|做|去|开会|交|完成|准备|吃|看|买|拿|发|打|见|婚礼|生日|聚餐|面试|看医生|wedding|meeting|flight)/i;
  if (scheduleActionRegex.test(clean)) return true;

  // Compact 4-digit time or explicit time at start of short message: "1230吃饭", "下午3点开会"
  const timeTaskRegex =
    /^(?:早上|上午|中午|下午|晚上|凌晨)?\s*(?:\d{1,2}\s*(?:点|:|：)\s*(?:\d{1,2}|半)?|[012]\d[0-5]\d)\s*\S+/i;
  if (timeTaskRegex.test(clean) && !/[？?]/.test(clean)) return true;

  return false;
}

function normalizeRecurrence(raw?: string | null): ReminderRecurrence {
  const val = (raw || '').trim().toLowerCase();
  if (val === 'daily' || val === 'weekly' || val === 'monthly') {
    return val;
  }
  return 'none';
}

function detectPhoneCallKeyword(text: string): boolean {
  return /(打电话给我|打电话提醒|打给我|电话提醒|电话呼叫|语音电话|紧急提醒|紧急|\bcall\s+me\b|\bphone\s+call\b|\burgent\b)/i.test(
    text
  );
}

/**
 * Fallback deterministic parser when Gemini API is unavailable or for simple expressions.
 */
function fallbackParseReminder(
  rawText: string,
  nowMs = Date.now()
): ParsedReminderTask {
  const nowMyt = getMalaysiaDateTime(nowMs);
  const phoneCall = detectPhoneCallKeyword(rawText);
  let text = rawText
    .replace(/^\/(remind|reminder|todo)\b/i, '')
    .replace(
      /(?:，|,|\s)*(?:记得|要|请|帮我)?(?:打电话给我|打电话提醒我|打电话提醒|打电话|打给我|电话提醒|语音电话提醒|\bcall\s+me\b)/gi,
      ' '
    )
    .replace(
      /^(?:请|帮我|麻烦|我要|想要|想)?\s*(?:紧急提醒我|紧急提醒|提醒我|提醒|添加提醒|新增提醒|创建提醒|加个提醒|加一个提醒|设个提醒|设置提醒|设定提醒|添加日程|新增日程|添加待办|新增待办|添加代办|新增代办|添加|新增|创建|加入|加个|加一个|记录一下|记录|记一下|记下|备注|安排|记得|别忘了)\s*/i,
      ''
    )
    .trim();

  let targetDate = nowMyt.dateStr;
  let recurrence: ReminderRecurrence = 'none';
  let matchedExplicitDate = false;

  // Detect recurrence patterns first
  const monthlyDayMatch = text.match(
    /每(?:个)?月\s*(\d{1,2}|三十[一]?|二十[一二三四五六七八九]?|十[一二三四五六七八九]?|[一二三四五六七八九])\s*(?:号|日)?/
  );
  const weeklyDayMatch = text.match(/每(?:个)?(?:星期|周|礼拜)([1-7一二三四五六日天])/);

  if (monthlyDayMatch) {
    recurrence = 'monthly';
    const parsedDay = parseChineseDayOrMonthNumber(monthlyDayMatch[1]) || 1;
    const dayNum = Math.max(1, Math.min(31, parsedDay));
    const iso = buildRelativeMonthDayIsoDate(0, dayNum, nowMyt, true);
    if (iso) targetDate = iso;
    matchedExplicitDate = true;
    text = text.replace(monthlyDayMatch[0], ' ').trim();
  } else if (/每月|每个月|\b(?:every\s+month|monthly)\b/i.test(text)) {
    recurrence = 'monthly';
    text = text.replace(/每月|每个月|\b(?:every\s+month|monthly)\b/i, ' ').trim();
  } else if (weeklyDayMatch) {
    recurrence = 'weekly';
    const token = weeklyDayMatch[1];
    const map: Record<string, number> = {
      '1': 1,
      一: 1,
      '2': 2,
      二: 2,
      '3': 3,
      三: 3,
      '4': 4,
      四: 4,
      '5': 5,
      五: 5,
      '6': 6,
      六: 6,
      '7': 0,
      日: 0,
      天: 0,
    };
    const targetWk = map[token];
    if (targetWk !== undefined) {
      const diff = (targetWk - nowMyt.weekdayIndex + 7) % 7;
      targetDate = getMalaysiaDateTime(nowMs + diff * 86400000).dateStr;
      matchedExplicitDate = true;
    }
    text = text.replace(weeklyDayMatch[0], ' ').trim();
  } else if (/每周|每星期|每礼拜|每个周|每个星期|每个礼拜|\b(?:every\s+week|weekly)\b/i.test(text)) {
    recurrence = 'weekly';
    text = text
      .replace(/每周|每星期|每礼拜|每个周|每个星期|每个礼拜|\b(?:every\s+week|weekly)\b/i, ' ')
      .trim();
  } else if (/每天|每日|\b(?:every\s+day|daily)\b/i.test(text)) {
    recurrence = 'daily';
    text = text.replace(/每天|每日|\b(?:every\s+day|daily)\b/i, ' ').trim();
  }

  // Extract explicit or relative calendar date ("12月9号", "12月19号", "19号", "Dec 19", "明天", "这个星期五", etc.)
  const dateExtraction = extractNaturalDateFromText(text, nowMs);
  if (dateExtraction.matchedDate && dateExtraction.dueDate) {
    targetDate = dateExtraction.dueDate;
    text = dateExtraction.remainingText;
    matchedExplicitDate = true;
  }

  let dueTime: string | null = null;
  const cnTimeMatch = text.match(
    /(早上|上午|中午|下午|晚上|凌晨)?\s*(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2}|半)?\s*(?:分)?/
  );
  const enTimeMatch = text.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i);

  // Also support compact 4-digit time like "1230吃饭" or "1430开会"
  const compactTimeMatch =
    !cnTimeMatch && !enTimeMatch ? text.match(/\b([01]\d|2[0-3])([0-5]\d)\b/) : null;

  if (cnTimeMatch) {
    const period = cnTimeMatch[1] || '';
    let h = Number.parseInt(cnTimeMatch[2], 10);
    const minToken = cnTimeMatch[3] || '0';
    const m = minToken === '半' ? 30 : Number.parseInt(minToken, 10) || 0;

    if (period === '下午' || period === '晚上') {
      if (h < 12) h += 12;
    } else if (period === '中午' && h < 11) {
      h += 12;
    } else if (
      !period &&
      h >= 1 &&
      h <= 6 &&
      !cnTimeMatch[0].includes(':') &&
      !cnTimeMatch[0].includes('：') &&
      !cnTimeMatch[2].startsWith('0')
    ) {
      h += 12;
    }
    if (h >= 0 && h < 24 && m >= 0 && m < 60) {
      dueTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      text = text.replace(cnTimeMatch[0], ' ').trim();
    }
  } else if (enTimeMatch) {
    let h = Number.parseInt(enTimeMatch[1], 10);
    const m = Number.parseInt(enTimeMatch[2] || '0', 10);
    const ampm = enTimeMatch[3].toLowerCase();
    if (ampm === 'pm' && h < 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    if (h >= 0 && h < 24 && m >= 0 && m < 60) {
      dueTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      text = text.replace(enTimeMatch[0], ' ').trim();
    }
  } else if (compactTimeMatch) {
    dueTime = `${compactTimeMatch[1]}:${compactTimeMatch[2]}`;
    text = text.replace(compactTimeMatch[0], ' ').trim();
  }

  const cleanTitle = cleanReminderTitle(text, nowMs) || cleanReminderTitle(rawText, nowMs) || rawText.trim();

  return {
    title: cleanTitle.slice(0, 200),
    dueDate: targetDate,
    dueTime,
    recurrence,
    phoneCall,
    matchedExplicitDate,
  };
}

export async function parseReminderFromText(
  rawText: string,
  forceReminder: boolean,
  nowMs = Date.now()
): Promise<{ isReminder: boolean; tasks: ParsedReminderTask[] }> {
  const trimmed = rawText.trim();
  if (!trimmed) return { isReminder: false, tasks: [] };

  const cleanedText = trimmed.replace(/^\/(remind|reminder|todo)\b/i, '').trim();
  if (!cleanedText) return { isReminder: forceReminder, tasks: [] };

  const mytNow = getMalaysiaDateTime(nowMs);
  const calendarRef = buildUpcomingCalendarReference(nowMs);
  const fallbackTask = fallbackParseReminder(cleanedText, nowMs);

  try {
    const ai = getAiClient();
    const response = await withRetry(() =>
      ai.models.generateContent({
        model: FREE_TEXT_VISION_MODEL,
        contents: `Analyze the user's message and extract reminder task(s) if the user is asking to set a reminder or schedule a task.

Current Malaysia Time (UTC+8): ${mytNow.isoDisplay}
Upcoming 14-Day Calendar in Malaysia Time:
${calendarRef}
Deterministic Pre-Parsed Date Hint: ${
          fallbackTask.matchedExplicitDate
            ? `${fallbackTask.dueDate} (extracted from message)`
            : 'none'
        }

Rules:
1. If ForceReminder is true, you MUST treat the message as a reminder request and extract at least 1 task.
2. If ForceReminder is false, set isReminder=true ONLY if the user is asking to be reminded of a task/todo/schedule (e.g. "添加 chun Yew wedding 日期是 12月9号", "添加 chun Yew wedding 日期是 12月19号", "提醒我这个星期3要做A", "星期4 3点提醒做B", "1230吃饭", "每天早上9点提醒我吃药", "每个星期三下午3点开周会", "每个月1号交房租", "remind me tomorrow at 4pm to call client"). If the user is asking an informational question about their notes, set isReminder=false and tasks=[].
3. Resolve BOTH explicit calendar dates ("12月9号" -> "${mytNow.dateStr.slice(0, 4)}-12-09", "12月19号" -> "${mytNow.dateStr.slice(0, 4)}-12-19", "19号" -> 19th of current/upcoming month, "Dec 19", "19/12") AND relative dates ("今天", "明天", "这个星期3", "星期4", "周三", "每个星期三", "每个月1号") into exact "YYYY-MM-DD" strings (zero-padded month and day). NEVER default to today's date when the user specified another date like "12月9号" or "19号"!
4. If the user specifies a particular time (e.g., "3点", "下午3点", "15:00", "1230", "9:30am"), output dueTime in 24-hour "HH:mm" format (e.g. "1230" -> "12:30", "3点" -> "15:00").
5. If no specific time of day is mentioned (e.g., "添加 chun Yew wedding 日期是 12月9号"), set dueTime to "" (empty string).
6. Set recurrence:
   - "daily" if the user says "每天", "每日", "every day", "daily"
   - "weekly" if the user says "每周", "每个星期X", "每礼拜X", "every week", "weekly"
   - "monthly" if the user says "每月", "每个月X号", "every month", "monthly"
   - "none" for one-time reminders.
7. Set phoneCall=true ONLY if the user explicitly asks for a phone call or marks the task as urgent (e.g., "打电话给我", "打电话提醒", "打给我", "电话提醒", "紧急提醒", "紧急", "call me", "urgent"). Otherwise set phoneCall=false.
8. Clean the task title so it contains ONLY the core event/task itself (e.g. "chun Yew wedding", "做A", "吃饭", "吃药", "开周会"), completely removing command verbs like "添加", "新增", "提醒我", date connectors like "日期是", "时间是", "在", the date/time expression itself ("12月9号", "12月19号", "19号"), and "打电话给我".

ForceReminder: ${forceReminder ? 'true' : 'false'}
User Message: ${cleanedText}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isReminder: {
                type: Type.BOOLEAN,
              },
              tasks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    dueDate: { type: Type.STRING },
                    dueTime: { type: Type.STRING },
                    recurrence: { type: Type.STRING },
                    phoneCall: { type: Type.BOOLEAN },
                  },
                  required: ['title', 'dueDate', 'dueTime', 'recurrence', 'phoneCall'],
                },
              },
            },
            required: ['isReminder', 'tasks'],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text || '{}').trim()) as {
      isReminder?: boolean;
      tasks?: Array<{
        title?: string;
        dueDate?: string;
        dueTime?: string | null;
        recurrence?: string | null;
        phoneCall?: boolean;
      }>;
    };

    const isReminder = forceReminder || Boolean(parsed.isReminder);
    if (!isReminder) {
      return { isReminder: false, tasks: [] };
    }

    const rawTaskArray = Array.isArray(parsed.tasks) ? parsed.tasks : [];
    const validTasks: ParsedReminderTask[] = [];
    for (const item of rawTaskArray) {
      const cleanedItemTitle = cleanReminderTitle(item.title || '', nowMs);
      const title = (cleanedItemTitle || fallbackTask.title || '').slice(0, 200);

      let dueDate = normalizeIsoDateCandidate(item.dueDate, nowMs) || fallbackTask.dueDate;
      // If single-task reminder and deterministic parser found an explicit non-today date, override if AI mistakenly returned today
      if (
        rawTaskArray.length === 1 &&
        fallbackTask.matchedExplicitDate &&
        fallbackTask.dueDate !== mytNow.dateStr &&
        dueDate === mytNow.dateStr
      ) {
        dueDate = fallbackTask.dueDate;
      }

      const rawTime = typeof item.dueTime === 'string' ? item.dueTime.trim() : '';
      let dueTime: string | null = null;
      if (/^\d{1,2}:\d{2}$/.test(rawTime)) {
        const [hh, mm] = rawTime.split(':').map((n) => Number.parseInt(n, 10));
        if (hh >= 0 && hh < 24 && mm >= 0 && mm < 60) {
          dueTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        }
      } else if (rawTaskArray.length === 1 && fallbackTask.dueTime) {
        dueTime = fallbackTask.dueTime;
      }

      const parsedRecurrence = normalizeRecurrence(item.recurrence);
      const recurrence = parsedRecurrence !== 'none' ? parsedRecurrence : fallbackTask.recurrence;
      const phoneCall = Boolean(item.phoneCall) || fallbackTask.phoneCall;
      if (title) {
        validTasks.push({ title, dueDate, dueTime, recurrence, phoneCall });
      }
    }

    if (validTasks.length === 0 && isReminder) {
      validTasks.push(fallbackTask);
    }

    return { isReminder: true, tasks: validTasks };
  } catch (err) {
    console.warn(
      'Gemini reminder parser fell back to deterministic parser:',
      err instanceof Error ? err.message : err
    );
    return {
      isReminder: true,
      tasks: [fallbackTask],
    };
  }
}

export interface ExistingReminderSnapshot {
  title: string;
  dueDate: string;
  dueTime: string | null;
  recurrence: ReminderRecurrence;
}

export interface ParsedReminderEditResult {
  title: string;
  dueDate: string;
  dueTime: string | null;
  recurrence: ReminderRecurrence;
}

function fallbackParseReminderEdit(
  existing: ExistingReminderSnapshot,
  rawEditText: string,
  nowMs = Date.now()
): ParsedReminderEditResult {
  const nowMyt = getMalaysiaDateTime(nowMs);
  let text = rawEditText
    .replace(/^\/(edit|modify|update|change)\b/i, '')
    .replace(
      /^(?:把)?(?:时间|日期|内容|标题|提醒|任务|待办)?\s*(?:修改为|修改成|改为|改成|调到|调成|换成|变成|设为|设成|改去|改到|改)\s*/i,
      ''
    )
    .trim();

  let dueDate = existing.dueDate;
  let dueTime: string | null = existing.dueTime;
  let recurrence: ReminderRecurrence = existing.recurrence;
  let clearToAllDay = false;

  if (/(?:改为|改成|设为)?(?:全天|取消时间|不限时间|all[\s-]*day)/i.test(text)) {
    clearToAllDay = true;
    dueTime = null;
    text = text.replace(/(?:改为|改成|设为)?(?:全天|取消时间|不限时间|all[\s-]*day)/gi, ' ').trim();
  }

  if (/(?:不重复|取消重复|单次|仅一次|\bno\s+repeat\b|\bonce\b)/i.test(text)) {
    recurrence = 'none';
    text = text.replace(/(?:不重复|取消重复|单次|仅一次|\bno\s+repeat\b|\bonce\b)/gi, ' ').trim();
  } else {
    const monthlyDayMatch = text.match(
      /每(?:个)?月\s*(\d{1,2}|三十[一]?|二十[一二三四五六七八九]?|十[一二三四五六七八九]?|[一二三四五六七八九])\s*(?:号|日)?/
    );
    const weeklyDayMatch = text.match(/每(?:个)?(?:星期|周|礼拜)([1-7一二三四五六日天])/);

    if (monthlyDayMatch) {
      recurrence = 'monthly';
      const parsedDay = parseChineseDayOrMonthNumber(monthlyDayMatch[1]) || 1;
      const dayNum = Math.max(1, Math.min(31, parsedDay));
      const iso = buildRelativeMonthDayIsoDate(0, dayNum, nowMyt, true);
      if (iso) dueDate = iso;
      text = text.replace(monthlyDayMatch[0], ' ').trim();
    } else if (/每月|每个月|\b(?:every\s+month|monthly)\b/i.test(text)) {
      recurrence = 'monthly';
      text = text.replace(/每月|每个月|\b(?:every\s+month|monthly)\b/i, ' ').trim();
    } else if (weeklyDayMatch) {
      recurrence = 'weekly';
      const token = weeklyDayMatch[1];
      const map: Record<string, number> = {
        '1': 1,
        一: 1,
        '2': 2,
        二: 2,
        '3': 3,
        三: 3,
        '4': 4,
        四: 4,
        '5': 5,
        五: 5,
        '6': 6,
        六: 6,
        '7': 0,
        日: 0,
        天: 0,
      };
      const targetWk = map[token];
      if (targetWk !== undefined) {
        const diff = (targetWk - nowMyt.weekdayIndex + 7) % 7;
        dueDate = getMalaysiaDateTime(nowMs + diff * 86400000).dateStr;
      }
      text = text.replace(weeklyDayMatch[0], ' ').trim();
    } else if (/每周|每星期|每礼拜|每个周|每个星期|每个礼拜|\b(?:every\s+week|weekly)\b/i.test(text)) {
      recurrence = 'weekly';
      text = text
        .replace(/每周|每星期|每礼拜|每个周|每个星期|每个礼拜|\b(?:every\s+week|weekly)\b/i, ' ')
        .trim();
    } else if (/每天|每日|\b(?:every\s+day|daily)\b/i.test(text)) {
      recurrence = 'daily';
      text = text.replace(/每天|每日|\b(?:every\s+day|daily)\b/i, ' ').trim();
    }
  }

  // Date detection (only overwrite existing.dueDate if a date expression is present)
  const dateExtraction = extractNaturalDateFromText(text, nowMs);
  if (dateExtraction.matchedDate && dateExtraction.dueDate) {
    dueDate = dateExtraction.dueDate;
    text = dateExtraction.remainingText;
  }

  // Time detection (only overwrite existing.dueTime if a time expression is present or clearToAllDay)
  if (!clearToAllDay) {
    const cnTimeMatch = text.match(
      /(早上|上午|中午|下午|晚上|凌晨)?\s*(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2}|半)?\s*(?:分)?/
    );
    const enTimeMatch = text.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i);
    const compactTimeMatch =
      !cnTimeMatch && !enTimeMatch ? text.match(/\b([01]\d|2[0-3])([0-5]\d)\b/) : null;

    if (cnTimeMatch) {
      const period = cnTimeMatch[1] || '';
      let h = Number.parseInt(cnTimeMatch[2], 10);
      const minToken = cnTimeMatch[3] || '0';
      const m = minToken === '半' ? 30 : Number.parseInt(minToken, 10) || 0;

      if (period === '下午' || period === '晚上') {
        if (h < 12) h += 12;
      } else if (period === '中午' && h < 11) {
        h += 12;
      } else if (
        !period &&
        h >= 1 &&
        h <= 6 &&
        !cnTimeMatch[0].includes(':') &&
        !cnTimeMatch[0].includes('：') &&
        !cnTimeMatch[2].startsWith('0')
      ) {
        h += 12;
      }
      if (h >= 0 && h < 24 && m >= 0 && m < 60) {
        dueTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
        text = text.replace(cnTimeMatch[0], ' ').trim();
      }
    } else if (enTimeMatch) {
      let h = Number.parseInt(enTimeMatch[1], 10);
      const m = Number.parseInt(enTimeMatch[2] || '0', 10);
      const ampm = enTimeMatch[3].toLowerCase();
      if (ampm === 'pm' && h < 12) h += 12;
      if (ampm === 'am' && h === 12) h = 0;
      if (h >= 0 && h < 24 && m >= 0 && m < 60) {
        dueTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
        text = text.replace(enTimeMatch[0], ' ').trim();
      }
    } else if (compactTimeMatch) {
      dueTime = `${compactTimeMatch[1]}:${compactTimeMatch[2]}`;
      text = text.replace(compactTimeMatch[0], ' ').trim();
    }
  }

  const remainingTitle = cleanReminderTitle(
    text.replace(
      /^(?:把)?(?:时间|日期|内容|标题|提醒|任务|待办)?\s*(?:修改为|修改成|改为|改成|调到|调成|换成|变成|设为|设成|改去|改到|改|要做|去|做|提醒我|提醒|记得|要|，|,|:|：|\s)+/i,
      ''
    ),
    nowMs
  );

  const finalTitle = remainingTitle ? remainingTitle.slice(0, 200) : existing.title;

  return {
    title: finalTitle,
    dueDate,
    dueTime,
    recurrence,
  };
}

export async function parseReminderEditFromText(
  existing: ExistingReminderSnapshot,
  rawEditText: string,
  nowMs = Date.now()
): Promise<ParsedReminderEditResult> {
  const trimmed = rawEditText.trim();
  const fallbackResult = fallbackParseReminderEdit(existing, trimmed, nowMs);
  if (!trimmed) return fallbackResult;

  const mytNow = getMalaysiaDateTime(nowMs);
  const calendarRef = buildUpcomingCalendarReference(nowMs);
  const explicitDateInEdit = extractNaturalDateFromText(trimmed, nowMs);

  try {
    const ai = getAiClient();
    const response = await withRetry(() =>
      ai.models.generateContent({
        model: FREE_TEXT_VISION_MODEL,
        contents: `You are updating an existing reminder task based on the user's edit instruction.

Current Malaysia Time (UTC+8): ${mytNow.isoDisplay}
Upcoming 14-Day Calendar in Malaysia Time:
${calendarRef}
Deterministic Date Hint from Edit Instruction: ${
          explicitDateInEdit.matchedDate && explicitDateInEdit.dueDate
            ? explicitDateInEdit.dueDate
            : 'none'
        }

Existing Reminder:
- title: ${JSON.stringify(existing.title)}
- dueDate: ${JSON.stringify(existing.dueDate)}
- dueTime: ${JSON.stringify(existing.dueTime || '')}
- recurrence: ${JSON.stringify(existing.recurrence)}

User Edit Instruction: ${trimmed}

Rules:
1. Only modify the fields that the user's edit instruction intends to change. Keep unchanged fields identical to the Existing Reminder!
   - Example A: If the user says "14:30" or "下午3点", keep existing title, dueDate, and recurrence, and only change dueTime to "14:30" or "15:00".
   - Example B: If the user says "明天", "这个星期五", "12月19号", "19号", or "Dec 19", keep existing title, dueTime, and recurrence, and only change dueDate (e.g. "12月19号" or "19号" -> "${mytNow.dateStr.slice(0, 4)}-12-19").
   - Example C: If the user says "12月19号 15:00" or "明天 15:00", keep existing title and recurrence, and update both dueDate and dueTime.
   - Example D: If the user says "去银行办卡" (a new task description with no date/time mentioned), keep existing dueDate, dueTime, and recurrence, and change title to "去银行办卡".
   - Example E: If the user says "明天晚上7点吃火锅", update dueDate to tomorrow, dueTime to "19:00", and title to "吃火锅".
   - Example F: If the user says "全天" or "取消时间", set dueTime to "" (empty string for all-day).
2. Output dueDate in "YYYY-MM-DD" format, dueTime in 24-hour "HH:mm" format (or "" for all-day), recurrence as one of "none", "daily", "weekly", "monthly", and clean title without date/time prefixes.`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              dueDate: { type: Type.STRING },
              dueTime: { type: Type.STRING },
              recurrence: { type: Type.STRING },
            },
            required: ['title', 'dueDate', 'dueTime', 'recurrence'],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text || '{}').trim()) as {
      title?: string;
      dueDate?: string;
      dueTime?: string | null;
      recurrence?: string | null;
    };

    const cleanedAiTitle = cleanReminderTitle(parsed.title || '', nowMs);
    const title = (cleanedAiTitle || fallbackResult.title || existing.title).slice(0, 200);
    let dueDate = normalizeIsoDateCandidate(parsed.dueDate, nowMs) || fallbackResult.dueDate;
    if (
      explicitDateInEdit.matchedDate &&
      explicitDateInEdit.dueDate &&
      dueDate === existing.dueDate &&
      explicitDateInEdit.dueDate !== existing.dueDate
    ) {
      dueDate = explicitDateInEdit.dueDate;
    }

    let dueTime: string | null = fallbackResult.dueTime;
    if (typeof parsed.dueTime === 'string') {
      const rawTime = parsed.dueTime.trim();
      if (rawTime === '') {
        dueTime = null;
      } else if (/^\d{1,2}:\d{2}$/.test(rawTime)) {
        const [hh, mm] = rawTime.split(':').map((n) => Number.parseInt(n, 10));
        if (hh >= 0 && hh < 24 && mm >= 0 && mm < 60) {
          dueTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        }
      }
    }

    const recurrence =
      parsed.recurrence === 'none' ||
      parsed.recurrence === 'daily' ||
      parsed.recurrence === 'weekly' ||
      parsed.recurrence === 'monthly'
        ? parsed.recurrence
        : fallbackResult.recurrence;

    return {
      title,
      dueDate,
      dueTime,
      recurrence,
    };
  } catch (err) {
    console.warn(
      'Gemini reminder edit parser fell back to deterministic parser:',
      err instanceof Error ? err.message : err
    );
    return fallbackResult;
  }
}


async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryable =
        msg.includes('429') ||
        msg.includes('503') ||
        msg.includes('500') ||
        msg.includes('UNAVAILABLE');
      if (!isRetryable || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, attempt - 1)));
    }
  }
  throw lastError;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const settings = getStoredSystemSettings();
  const apiKey = (settings.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return texts.map(() => []);
  }
  const ai = getAiClient();
  const batchSize = 16;
  const allVectors: number[][] = [];
  const candidateModels = Array.from(
    new Set([
      settings.geminiEmbeddingModel || FREE_EMBEDDING_MODEL,
      'gemini-embedding-001',
      'text-embedding-004',
    ])
  );

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    let embeddings: Array<{ values?: number[] }> | undefined;

    for (const modelName of candidateModels) {
      try {
        const result = await withRetry(() =>
          ai.models.embedContent({
            model: modelName,
            contents: batch,
          })
        );
        embeddings = result.embeddings || [];
        break;
      } catch (err) {
        console.warn(
          `[Gemini Embedding] Model "${modelName}" failed (${
            err instanceof Error ? err.message : String(err)
          }), trying fallback...`
        );
      }
    }

    for (let j = 0; j < batch.length; j++) {
      const values = embeddings?.[j]?.values;
      if (!values || values.length === 0) {
        allVectors.push([]);
      } else {
        allVectors.push(normalizeVector(values));
      }
    }
  }

  return allVectors;
}

export function normalizeVector(vec: number[]): number[] {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) {
    norm += vec[i] * vec[i];
  }
  const mag = Math.sqrt(norm);
  if (mag === 0) return vec;
  return vec.map((v) => v / mag);
}

export async function extractImageKnowledge(
  buffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<string> {
  const ai = getAiClient();
  const base64Data = buffer.toString('base64');

  const response: GenerateContentResponse = await withRetry(() =>
    ai.models.generateContent({
      model: FREE_TEXT_VISION_MODEL,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: base64Data,
            },
          },
          {
            text: `Extract all knowledge from this uploaded image ("${fileName}") for a searchable personal knowledge base.
1. If the image contains any visible text, slides, receipts, tables, handwriting, or code, transcribe it accurately in Markdown.
2. Provide a concise visual summary of key objects, diagrams, charts, or takeaways shown in the image.
Keep the output clean, well-structured Markdown without conversational filler.`,
          },
        ],
      },
    })
  );

  return (response.text || '').trim() || `*(Uploaded image: ${fileName})*`;
}

export async function extractPdfKnowledge(
  buffer: Buffer,
  fileName: string
): Promise<string> {
  const ai = getAiClient();
  const base64Data = buffer.toString('base64');

  const response: GenerateContentResponse = await withRetry(() =>
    ai.models.generateContent({
      model: FREE_TEXT_VISION_MODEL,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: base64Data,
            },
          },
          {
            text: `Extract and structure all key content from this uploaded PDF document ("${fileName}") for a searchable personal knowledge base.
1. Preserve the logical section headings, bullet points, tables, figures, numbers, dates, and key definitions in clean Markdown.
2. Include an executive summary at the top followed by detailed extracted sections so the user can later search specific facts or ask questions about this PDF.
Keep the output clean, well-structured Markdown without conversational filler.`,
          },
        ],
      },
    })
  );

  return (response.text || '').trim() || `*(Uploaded PDF document: ${fileName})*`;
}

function isBlockedPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.startsWith('fe80:') ||
    h.startsWith('fc00:') ||
    h.startsWith('fd00:')
  ) {
    return true;
  }

  const ipv4Match = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

function stripHtmlToReadableText(html: string): { title: string; bodyText: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitleMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  const rawTitle = (ogTitleMatch?.[1] || titleMatch?.[1] || '')
    .replace(/\s+/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();

  const descMatch =
    html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i);
  const metaDesc = (descMatch?.[1] || '').trim();

  const cleaned = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(?:p|div|section|article|li|h[1-6]|br|tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const combined = [metaDesc ? `Description: ${metaDesc}` : '', cleaned]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 35000);

  return {
    title: rawTitle,
    bodyText: combined,
  };
}

export async function fetchAndSummarizeWebUrl(
  rawUrl: string
): Promise<{ url: string; title: string; markdownContent: string }> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format. Please provide a full http:// or https:// link.');
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  if (isBlockedPrivateOrLocalHost(parsedUrl.hostname)) {
    throw new Error('Cannot clip local or private network URLs.');
  }

  const normalizedUrl = parsedUrl.toString();

  const resp = await fetch(normalizedUrl, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(10000),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (compatible; KnowledgeBotWebClipper/1.0; +https://aistudio.google.com)',
      Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
    },
  });

  if (!resp.ok) {
    throw new Error(`Failed to fetch URL (HTTP ${resp.status}).`);
  }

  // Re-check final redirected hostname against SSRF blocklist
  if (resp.url) {
    try {
      const finalUrl = new URL(resp.url);
      if (isBlockedPrivateOrLocalHost(finalUrl.hostname)) {
        throw new Error('Redirected to a blocked private or local network address.');
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes('Redirected')) throw e;
    }
  }

  const rawText = (await resp.text()).slice(0, 250000);
  const { title: htmlTitle, bodyText } = stripHtmlToReadableText(rawText);
  const fallbackTitle =
    htmlTitle || `${parsedUrl.hostname}${parsedUrl.pathname !== '/' ? parsedUrl.pathname : ''}`;

  if (!bodyText || bodyText.length < 30) {
    return {
      url: normalizedUrl,
      title: fallbackTitle.slice(0, 160),
      markdownContent: `> 🔗 **Source URL:** [${normalizedUrl}](${normalizedUrl})\n\n*(Page contained minimal readable text)*`,
    };
  }

  try {
    const ai = getAiClient();
    const aiResp = await withRetry(() =>
      ai.models.generateContent({
        model: FREE_TEXT_VISION_MODEL,
        contents: `You are clipping a web article into a personal Markdown knowledge base.
Source URL: ${normalizedUrl}
Detected Page Title: ${fallbackTitle}

Extracted Webpage Text:
${bodyText.slice(0, 25000)}

Instructions:
1. Extract a clean, concise title for the article on the FIRST line prefixed with "TITLE: ".
2. Below that, produce well-structured Markdown notes in the same primary language as the article (or bilingual Chinese/English if helpful):
   - **核心摘要 (TL;DR Summary)**: 2-4 sentences summarizing what this page is about.
   - **关键要点 (Key Takeaways & Facts)**: Bullet points of important facts, numbers, steps, or arguments.
   - **详细笔记 (Detailed Notes)**: Structured sections preserving key details for future search.
Do not add conversational filler.`,
      })
    );

    const out = (aiResp.text || '').trim();
    const lines = out.split('\n');
    let finalTitle = fallbackTitle;
    let bodyMarkdown = out;

    if (lines[0]?.startsWith('TITLE:')) {
      const candidate = lines[0].replace(/^TITLE:\s*/i, '').trim();
      if (candidate) finalTitle = candidate;
      bodyMarkdown = lines.slice(1).join('\n').trim();
    }

    const headerBlock = `> 🔗 **来源链接 (Clipped URL):** [${normalizedUrl}](${normalizedUrl})\n> 📅 **收藏时间:** ${getMalaysiaDateTime().isoDisplay}\n\n`;
    return {
      url: normalizedUrl,
      title: finalTitle.slice(0, 160),
      markdownContent: `${headerBlock}${bodyMarkdown || bodyText.slice(0, 8000)}`,
    };
  } catch {
    const headerBlock = `> 🔗 **来源链接 (Clipped URL):** [${normalizedUrl}](${normalizedUrl})\n> 📅 **收藏时间:** ${getMalaysiaDateTime().isoDisplay}\n\n`;
    return {
      url: normalizedUrl,
      title: fallbackTitle.slice(0, 160),
      markdownContent: `${headerBlock}${bodyText.slice(0, 12000)}`,
    };
  }
}

function normalizeAudioMimeType(rawMime: string, filePath = ''): string {
  const lower = (rawMime || '').toLowerCase().trim();
  if (lower.includes('ogg') || lower.includes('opus') || filePath.endsWith('.oga') || filePath.endsWith('.ogg')) {
    return 'audio/ogg';
  }
  if (lower.includes('mp3') || lower.includes('mpeg') || filePath.endsWith('.mp3')) {
    return 'audio/mp3';
  }
  if (lower.includes('wav') || filePath.endsWith('.wav')) {
    return 'audio/wav';
  }
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac') || filePath.endsWith('.m4a')) {
    return 'audio/mp4';
  }
  if (lower.includes('webm') || filePath.endsWith('.webm')) {
    return 'audio/webm';
  }
  return 'audio/ogg';
}

export async function transcribeVoiceAudioBuffer(
  buffer: Buffer,
  mimeType = 'audio/ogg',
  filePath = ''
): Promise<string> {
  const ai = getAiClient();
  const normalizedMimeType = normalizeAudioMimeType(mimeType, filePath);
  const base64Data = buffer.toString('base64');

  try {
    const response: GenerateContentResponse = await withRetry(() =>
      ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: normalizedMimeType,
                data: base64Data,
              },
            },
            {
              text: `Transcribe this Telegram voice message accurately into text.
- The speaker may use Mandarin Chinese (including Malaysian Mandarin phrasing), English, Cantonese, Malay, or mixed Chinese-English code-switching (e.g., "提醒我今天12点半吃饭", "添加 chun Yew wedding 日期是 12月19号", "我还在忙，要多5分钟再提醒一次", "收到", "今晚10点提醒我明日代办", "记笔记 Work 分类 明天开会重点").
- Output ONLY the exact transcribed text spoken by the user. Do NOT wrap in quotes, do NOT add explanations, and do NOT answer the request yourself.`,
            },
          ],
        },
      })
    );

    return (response.text || '').trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim();
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (/503|UNAVAILABLE|high demand|overloaded|429|RESOURCE_EXHAUSTED/i.test(rawMsg)) {
      throw new Error('当前 Google 语音模型高峰繁忙 (503)，系统已尝试多模型自动切换但仍繁忙，请稍等几秒再重发语音或直接发送文字。');
    }
    throw new Error(rawMsg.replace(/^\s*\{[\s\S]*?"message"\s*:\s*"([^"]+)"[\s\S]*\}\s*$/, '$1'));
  }
}

export async function generateGroundedAnswer(params: {
  question: string;
  sources: RetrievedSource[];
  history?: ConversationTurn[];
  strictGrounding: boolean;
  channel: 'web' | 'telegram';
}): Promise<{ answer: string; usedCitationIndices: number[]; model: string }> {
  const ai = getAiClient();
  const { question, sources, history = [], strictGrounding, channel } = params;

  const contextBlock =
    sources.length > 0
      ? sources
          .map((s) => {
            const attachmentLine =
              s.attachments && s.attachments.length > 0
                ? `\nAttached Files: ${s.attachments.map((a) => `${a.fileName} (${a.fileType.toUpperCase()})`).join(', ')}`
                : '';
            return `[${s.index}] Title: "${s.noteTitle}" (Collection: ${s.collection})${attachmentLine}\n${s.excerpt}`;
          })
          .join('\n\n---\n\n')
      : '(No matching notes were found in the user’s knowledge base.)';

  const historyBlock =
    history.length > 0
      ? history
          .slice(-6)
          .map(
            (turn) =>
              `${turn.role === 'user' ? 'User' : 'KnowledgeBot'}: ${turn.content.slice(0, 800)}`
          )
          .join('\n')
      : '';

  const channelGuidance =
    channel === 'telegram'
      ? 'Format the answer cleanly for Telegram mobile reading: be concise, scannable, use short paragraphs or simple dashes for bullet points, avoid markdown tables, and stay under 1,600 characters.'
      : 'Format the answer in clean, well-structured Markdown with short paragraphs, bullet points when helpful, and clear synthesis.';

  const groundingGuidance = strictGrounding
    ? 'STRICT GROUNDING MODE: Answer ONLY using information explicitly present in the provided knowledge base sources below. If the sources do not contain the answer, clearly state that your saved notes do not cover this topic yet and suggest what note the user could add. Never invent facts outside the sources.'
    : 'HYBRID MODE: Prioritize the provided knowledge base sources and cite them with [1], [2], etc. If the saved notes only partially answer the question or do not cover it, you may supplement with general knowledge, clearly distinguishing what came from the user’s notes versus general knowledge.';

  const systemInstruction = [
    'You are KnowledgeBot, a personal research and knowledge assistant helping the user recall and synthesize their own saved markdown notes and uploaded documents/images.',
    groundingGuidance,
    'CITATION RULES: Whenever you state a fact, figure, quote, or idea drawn from a source below, immediately append its citation marker in square brackets like [1] or [2] (use separate brackets like [1][2] if multiple apply). Only cite indices that exist in the provided sources. Do not invent citation numbers and do not append a bibliography section at the end—citations are displayed separately.',
    channelGuidance,
  ].join('\n\n');

  const promptParts: string[] = [];
  promptParts.push(`=== RETRIEVED KNOWLEDGE BASE SOURCES ===\n${contextBlock}`);
  if (historyBlock) {
    promptParts.push(`=== RECENT CONVERSATION ===\n${historyBlock}`);
  }
  promptParts.push(`=== CURRENT QUESTION ===\n${question}`);

  const response = await withRetry(() =>
    ai.models.generateContent({
      model: FREE_TEXT_VISION_MODEL,
      contents: promptParts.join('\n\n'),
      config: {
        systemInstruction,
      },
    })
  );

  const answer =
    (response.text || '').trim() || 'I could not generate an answer right now. Please try again.';

  const citedSet = new Set<number>();
  const regex = /\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(answer)) !== null) {
    const idx = Number.parseInt(match[1], 10);
    if (sources.some((s) => s.index === idx)) {
      citedSet.add(idx);
    }
  }

  const activeSettings = getStoredSystemSettings();
  const activeModelName =
    activeSettings.aiProvider === 'deepseek'
      ? activeSettings.deepseekModel || 'deepseek-chat'
      : activeSettings.aiProvider === 'local_llm'
      ? activeSettings.localLlmModel || 'local-llm'
      : activeSettings.aiProvider === 'openai_compatible'
      ? activeSettings.openaiModel || 'gpt-4o-mini'
      : activeSettings.geminiModel || FREE_TEXT_VISION_MODEL;

  return {
    answer,
    usedCitationIndices: Array.from(citedSet).sort((a, b) => a - b),
    model: activeModelName,
  };
}

// ============================================================================
// Work Project To-Do Natural Language Parser (Optional Deadline + Multi-Task)
// ============================================================================

export interface ParsedProjectTaskItem {
  projectName: string;
  title: string;
  dueDate: string | null; // YYYY-MM-DD or null for pure list item
  dueTime: string | null; // HH:mm or null
}

export interface ExistingProjectTaskSnapshot {
  projectName: string;
  title: string;
  dueDate: string | null;
  dueTime: string | null;
}

function parseSingleProjectSegmentDeterministic(
  segment: string,
  existingProjects: Array<{ projectNumber: number; name: string }>,
  lastProjectName: string,
  nowMs: number
): ParsedProjectTaskItem | null {
  let text = segment
    .replace(/^\/(todo|ptodo|padd|project|task)\b/i, '')
    .trim();
  if (!text) return null;

  const nowMyt = getMalaysiaDateTime(nowMs);

  // 1. Identify project name from prefix
  let projectName = '';

  // Check if starts with #1 or Project 1
  const numPrefixMatch = text.match(/^(?:#|project\s*|项目\s*)(\d+)\s*[:：\-—·\s]+(.+)$/i);
  if (numPrefixMatch) {
    const pNum = Number.parseInt(numPrefixMatch[1], 10);
    const found = existingProjects.find((p) => p.projectNumber === pNum);
    projectName = found ? found.name : `Project-${pNum}`;
    text = numPrefixMatch[2].trim();
  }

  // Check if starts with an existing project name (case-insensitive)
  if (!projectName && existingProjects.length > 0) {
    const sorted = [...existingProjects].sort((a, b) => b.name.length - a.name.length);
    for (const p of sorted) {
      const escaped = p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`^${escaped}(?:\\s+|[:：\\-—·]|(?=[\\u4e00-\\u9fa5]))(.*)$`, 'i');
      const m = text.match(regex);
      if (m && m[1] && m[1].trim()) {
        projectName = p.name;
        text = m[1].trim();
        break;
      }
    }
  }

  // Check if starts with [ProjectName] or "ProjectName: task" or "b2c 查看..." (ASCII token before CJK or space)
  if (!projectName) {
    const bracketMatch = text.match(/^\[([^\]]{1,40})\]\s*(.+)$/);
    const colonMatch = text.match(/^([a-zA-Z0-9_\-\u4e00-\u9fa5]{1,24})\s*[:：]\s*(.+)$/);
    const asciiLeadMatch = text.match(/^([a-zA-Z][a-zA-Z0-9_\-]{1,24})\s+(.+)$/);
    const cjkLeadSpaceMatch = text.match(/^([\u4e00-\u9fa5a-zA-Z0-9_\-]{2,12})\s+(.{3,})$/);

    if (bracketMatch) {
      projectName = bracketMatch[1].trim();
      text = bracketMatch[2].trim();
    } else if (colonMatch) {
      projectName = colonMatch[1].trim();
      text = colonMatch[2].trim();
    } else if (asciiLeadMatch) {
      projectName = asciiLeadMatch[1].trim();
      text = asciiLeadMatch[2].trim();
    } else if (cjkLeadSpaceMatch && !/^(今天|明天|后天|下周|这个|提醒|查看|检查|修复|处理|跟进|准备|完成)/.test(cjkLeadSpaceMatch[1])) {
      projectName = cjkLeadSpaceMatch[1].trim();
      text = cjkLeadSpaceMatch[2].trim();
    }
  }

  if (!projectName) {
    projectName = lastProjectName || (existingProjects[0]?.name ?? 'General');
  }

  // 2. Extract optional date & time ( ONLY when explicitly mentioned! Otherwise dueDate = null, dueTime = null )
  const naturalDateResult = extractNaturalDateFromText(text, nowMs);
  let dueDate: string | null = naturalDateResult.dueDate;
  let dueTime: string | null = null;
  if (naturalDateResult.dueDate) {
    text = naturalDateResult.remainingText;
  }

  // Time detection
  const cnTimeMatch = text.match(
    /(早上|上午|中午|下午|晚上|凌晨)?\s*(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2}|半)?\s*(?:分)?/
  );
  const enTimeMatch = text.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i);

  if (cnTimeMatch) {
    const period = cnTimeMatch[1] || '';
    let h = Number.parseInt(cnTimeMatch[2], 10);
    const minToken = cnTimeMatch[3] || '0';
    const m = minToken === '半' ? 30 : Number.parseInt(minToken, 10) || 0;

    if (period === '下午' || period === '晚上') {
      if (h < 12) h += 12;
    } else if (period === '中午' && h < 11) {
      h += 12;
    } else if (
      !period &&
      h >= 1 &&
      h <= 6 &&
      !cnTimeMatch[0].includes(':') &&
      !cnTimeMatch[0].includes('：') &&
      !cnTimeMatch[2].startsWith('0')
    ) {
      h += 12;
    }
    if (h >= 0 && h < 24 && m >= 0 && m < 60) {
      dueTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      text = text.replace(cnTimeMatch[0], ' ').trim();
    }
  } else if (enTimeMatch) {
    let h = Number.parseInt(enTimeMatch[1], 10);
    const m = Number.parseInt(enTimeMatch[2] || '0', 10);
    const ampm = enTimeMatch[3].toLowerCase();
    if (ampm === 'pm' && h < 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    if (h >= 0 && h < 24 && m >= 0 && m < 60) {
      dueTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      text = text.replace(enTimeMatch[0], ' ').trim();
    }
  }

  // If user specified a time (e.g. "14:00") without a date, default dueDate to today (or tomorrow if already passed)
  if (dueTime && !dueDate) {
    const [hh, mm] = dueTime.split(':').map((n) => Number.parseInt(n, 10));
    const targetMins = hh * 60 + mm;
    if (targetMins <= nowMyt.totalMinutes) {
      dueDate = getMalaysiaDateTime(nowMs + 86400000).dateStr;
    } else {
      dueDate = nowMyt.dateStr;
    }
  }

  const cleanTitle = cleanReminderTitle(text);

  if (!cleanTitle) return null;

  return {
    projectName: projectName.slice(0, 60),
    title: cleanTitle.slice(0, 240),
    dueDate,
    dueTime,
  };
}

export function fallbackParseProjectTasks(
  rawText: string,
  existingProjectsInput: Array<{ projectNumber: number; name: string } | string> = [],
  nowMs = Date.now()
): ParsedProjectTaskItem[] {
  const existingProjects: Array<{ projectNumber: number; name: string }> =
    existingProjectsInput.map((p, idx) =>
      typeof p === 'string' ? { projectNumber: idx + 1, name: p } : p
    );
  const segments = rawText
    .split(/[。；;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const items: ParsedProjectTaskItem[] = [];
  let lastProjectName = '';

  for (const seg of segments) {
    const parsed = parseSingleProjectSegmentDeterministic(
      seg,
      existingProjects,
      lastProjectName,
      nowMs
    );
    if (parsed) {
      lastProjectName = parsed.projectName;
      items.push(parsed);
    }
  }

  return items;
}

export async function parseProjectTasksFromText(
  rawText: string,
  existingProjectsInput: Array<{ projectNumber: number; name: string } | string> = [],
  nowMs = Date.now()
): Promise<ParsedProjectTaskItem[]> {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const existingProjects: Array<{ projectNumber: number; name: string }> =
    existingProjectsInput.map((p, idx) =>
      typeof p === 'string' ? { projectNumber: idx + 1, name: p } : p
    );

  const deterministic = fallbackParseProjectTasks(trimmed, existingProjects, nowMs);
  const mytNow = getMalaysiaDateTime(nowMs);
  const calendarRef = buildUpcomingCalendarReference(nowMs);
  const existingProjectsDesc =
    existingProjects.length > 0
      ? existingProjects.map((p) => `#${p.projectNumber}: ${p.name}`).join(', ')
      : '(none yet)';

  try {
    const ai = getAiClient();
    const response = await withRetry(() =>
      ai.models.generateContent({
        model: FREE_TEXT_VISION_MODEL,
        contents: `Extract one or more work project To-Do items from the user's message.

Current Malaysia Time (UTC+8): ${mytNow.isoDisplay}
Upcoming 14-Day Calendar in Malaysia Time:
${calendarRef}

Existing Projects: ${existingProjectsDesc}

User Message: ${trimmed}

Rules:
1. A message may contain one or multiple project tasks separated by periods (。), semicolons, or newlines.
   Example Input: "b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。"
   Example Output:
   - Item 1: projectName="b2c", title="查看 themepark 问题", dueDate="", dueTime=""
   - Item 2: projectName="b2c", title="查看 comp room 问题", dueDate="<tomorrow YYYY-MM-DD>", dueTime="12:00"
2. Match existing project names case-insensitively when possible. If a new project name is mentioned at the start of a task (e.g. "b2c", "crm", "官网"), use that project name. If a follow-up clause omits the project name, inherit the project name from the previous clause.
3. CRITICAL DEADLINE RULE:
   - If a task does NOT mention any deadline date or time (like "b2c 查看 themepark 问题"), set dueDate to "" and dueTime to ""! Do NOT invent a dueDate for pure backlog to-do list items.
   - If a task mentions a date and time (like "明天12点", "12月9号 14:00", "19号下午3点"), set dueDate to "YYYY-MM-DD" and dueTime to "HH:mm" (24-hour).
   - If a task mentions ONLY a date without a specific time (like "明天", "12月9号", "19号"), set dueDate to "YYYY-MM-DD" and dueTime to "".
   - If a task mentions ONLY a time without a date (like "下午3点"), set dueDate to today "${mytNow.dateStr}" (or tomorrow if the time has already passed today) and dueTime to "15:00".
4. Clean the projectName and date/time expressions out of the task title so title only contains the actionable work description.`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                projectName: {
                  type: Type.STRING,
                  description: 'Project name such as b2c.',
                },
                title: {
                  type: Type.STRING,
                  description: 'Clean task title without project prefix or date/time.',
                },
                dueDate: {
                  type: Type.STRING,
                  description: 'YYYY-MM-DD in Malaysia Time, or empty string "" if no deadline date.',
                },
                dueTime: {
                  type: Type.STRING,
                  description: '24h HH:mm in Malaysia Time, or empty string "" if no deadline time.',
                },
              },
              required: ['projectName', 'title', 'dueDate', 'dueTime'],
            },
          },
        },
      })
    );

    const rawParsed = JSON.parse((response.text ?? '[]').trim()) as unknown;
    const parsed: Array<{
      projectName?: string;
      title?: string;
      dueDate?: string;
      dueTime?: string;
    }> = Array.isArray(rawParsed)
      ? rawParsed
      : rawParsed &&
        typeof rawParsed === 'object' &&
        Array.isArray((rawParsed as { items?: unknown[] }).items)
      ? ((rawParsed as { items: Array<Record<string, string>> }).items)
      : rawParsed &&
        typeof rawParsed === 'object' &&
        Array.isArray((rawParsed as { tasks?: unknown[] }).tasks)
      ? ((rawParsed as { tasks: Array<Record<string, string>> }).tasks)
      : [];

    if (!Array.isArray(parsed) || parsed.length === 0) {
      return deterministic;
    }

    const valid: ParsedProjectTaskItem[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      const exactFallbackItem = deterministic[i];
      const projectName = (
        item.projectName ||
        exactFallbackItem?.projectName ||
        deterministic[0]?.projectName ||
        'General'
      )
        .trim()
        .slice(0, 60);
      const rawItemTitle = (item.title || '').trim();
      const cleanedItemTitle = cleanReminderTitle(
        extractNaturalDateFromText(rawItemTitle, nowMs).remainingText
      );
      const title = (cleanedItemTitle || exactFallbackItem?.title || rawItemTitle)
        .trim()
        .slice(0, 240);
      if (!title) continue;

      const rawDate = (item.dueDate || '').trim();
      const rawTime = (item.dueTime || '').trim();

      let dueDate: string | null =
        normalizeIsoDateCandidate(rawDate, nowMs) || exactFallbackItem?.dueDate || null;
      let dueTime: string | null = /^\d{2}:\d{2}$/.test(rawTime)
        ? rawTime
        : exactFallbackItem?.dueTime || null;

      if (dueTime && !dueDate) {
        dueDate = exactFallbackItem?.dueDate || mytNow.dateStr;
      }

      valid.push({
        projectName,
        title,
        dueDate,
        dueTime,
      });
    }

    return valid.length > 0 ? valid : deterministic;
  } catch (err) {
    console.warn('Gemini project task parse fallback:', err instanceof Error ? err.message : err);
    return deterministic;
  }
}

export async function parseProjectTaskEditFromText(
  existing: ExistingProjectTaskSnapshot,
  rawEditText: string,
  _existingProjectsInput: Array<{ projectNumber: number; name: string } | string> | number = [],
  nowMs = Date.now()
): Promise<{
  projectName: string;
  title: string;
  dueDate: string | null;
  dueTime: string | null;
}> {
  const effectiveNowMs =
    typeof _existingProjectsInput === 'number' ? _existingProjectsInput : nowMs;
  const existingProjectNames = Array.isArray(_existingProjectsInput)
    ? _existingProjectsInput
        .map((p) => (typeof p === 'string' ? p.trim() : p.name.trim()))
        .filter(Boolean)
    : [];
  let trimmed = rawEditText.trim();
  if (!trimmed) {
    return {
      projectName: existing.projectName,
      title: existing.title,
      dueDate: existing.dueDate,
      dueTime: existing.dueTime,
    };
  }

  // Detect optional project reassignment ("移到 crm", "改到 b2c", "转到 官网", "项目: crm", etc.)
  let targetProjectName = existing.projectName;
  const moveMatch = trimmed.match(
    /(?:^|[\s，,;；])(?:移到|移动到|改到|转到|换到|放到|归入|改为项目|项目\s*[:：])\s*([^\s，,;；:：]+)(.*)$/i
  );
  if (moveMatch) {
    const candidateProj = moveMatch[1].trim().slice(0, 60);
    if (candidateProj) {
      const matchedExisting = existingProjectNames.find(
        (n) => n.toLowerCase() === candidateProj.toLowerCase()
      );
      targetProjectName = matchedExisting || candidateProj;
      const beforeMove = trimmed.slice(0, moveMatch.index ?? 0).trim();
      const afterMove = (moveMatch[2] || '').trim();
      trimmed = `${beforeMove} ${afterMove}`.replace(/^[，,;；\s]+|[，,;；\s]+$/g, '').trim();
    }
  } else {
    const prefixProj = existingProjectNames.find((name) => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`^${escaped}\\s*[:：]\\s*`, 'i').test(trimmed);
    });
    if (prefixProj) {
      targetProjectName = prefixProj;
      const escaped = prefixProj.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      trimmed = trimmed.replace(new RegExp(`^${escaped}\\s*[:：]\\s*`, 'i'), '').trim();
    }
  }

  if (!trimmed) {
    return {
      projectName: targetProjectName,
      title: existing.title,
      dueDate: existing.dueDate,
      dueTime: existing.dueTime,
    };
  }

  // Check if user wants to clear deadline altogether ("无截止", "取消截止", "取消时间", "清单", "backlog")
  if (
    /^(?:改为|改成|设为)?(?:无截止|取消截止|无期限|长期|清单|移除时间|取消时间|backlog|no\s*deadline|clear)$/i.test(
      trimmed
    )
  ) {
    return {
      projectName: targetProjectName,
      title: existing.title,
      dueDate: null,
      dueTime: null,
    };
  }

  const nowMyt = getMalaysiaDateTime(effectiveNowMs);
  const baseDate = existing.dueDate || nowMyt.dateStr;
  const singleEdit = await parseReminderEditFromText(
    {
      title: existing.title,
      dueDate: baseDate,
      dueTime: existing.dueTime,
      recurrence: 'none',
    },
    trimmed,
    effectiveNowMs
  );

  // Determine if the user's edit text actually mentioned a date or time when existing.dueDate was null
  const naturalDateCheck = extractNaturalDateFromText(trimmed, effectiveNowMs);
  const mentionsDateOrTime =
    Boolean(naturalDateCheck.dueDate) ||
    /\b20\d{2}-\d{2}-\d{2}\b|今天|今日|明天|明日|后天|大后天|星期|周|礼拜|\d{1,2}\s*(?:点|:|：)|\b\d{1,2}\s*(?:am|pm)\b/i.test(
      trimmed
    );

  const finalDueDate =
    existing.dueDate !== null || mentionsDateOrTime ? singleEdit.dueDate : null;
  const finalDueTime = finalDueDate !== null ? singleEdit.dueTime : null;

  return {
    projectName: targetProjectName,
    title: singleEdit.title,
    dueDate: finalDueDate,
    dueTime: finalDueTime,
  };
}

// ============================================================================
// Bot #4: Full-Freedom Conversational AI Agent with On-Demand DB Tools & Consent Gate
// ============================================================================

export interface AgentProposalInput {
  actionType:
    | 'create_note'
    | 'update_note'
    | 'delete_note'
    | 'create_project_task'
    | 'update_project_task'
    | 'complete_project_task'
    | 'delete_project_task'
    | 'create_reminder'
    | 'update_reminder'
    | 'complete_reminder'
    | 'delete_reminder';
  summary: string;
  payload: Record<string, unknown>;
}

export interface FreeChatAgentToolHandlers {
  onQueryNotes: (args: { query?: string; collection?: string }) => Promise<unknown>;
  onQueryWorkProjects: (args: {
    projectName?: string;
    includeCompleted?: boolean;
  }) => Promise<unknown>;
  onQueryPersonalReminders: (args: { dateFilter?: string }) => Promise<unknown>;
  onProposeAction: (
    proposal: AgentProposalInput
  ) => Promise<{ actionId: string; summary: string }>;
}

const AGENT_FUNCTION_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'query_knowledge_notes',
    description:
      'Search or list full note contents from the user PostgreSQL knowledge base (indexed_notes). Call this when you need to read the detailed full text of specific notes or search by keyword/collection.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description:
            'Optional keyword or topic to search for. Leave empty to list recent notes with full content.',
        },
        collection: {
          type: Type.STRING,
          description:
            'Optional collection filter (e.g. General, Research, Work, Reading Notes).',
        },
      },
    },
  },
  {
    name: 'query_work_projects',
    description:
      'Fetch the user work projects and work project To-Do items (work_projects & project_tasks) from the database. Call this when the user asks about their work projects (e.g., b2c), project tasks (#1-1, etc.), or work backlog.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        projectName: {
          type: Type.STRING,
          description: 'Optional project name or project number to filter by (e.g. "b2c" or "1").',
        },
        includeCompleted: {
          type: Type.BOOLEAN,
          description: 'Whether to also include completed tasks. Defaults to false.',
        },
      },
    },
  },
  {
    name: 'query_personal_reminders',
    description:
      'Fetch the user personal reminders/alarms from the database. Call this when the user asks about their personal schedule, today/tomorrow reminders, or alarms.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        dateFilter: {
          type: Type.STRING,
          description:
            'Optional filter: "today", "tomorrow", "all", or a specific date "YYYY-MM-DD".',
        },
      },
    },
  },
  {
    name: 'propose_save_note',
    description:
      'Propose saving a new note (or updating an existing note) to the database. IMPORTANT: This tool creates a pending confirmation request and waits for the user to approve before writing to the database.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Clear, concise title for the note.',
        },
        content: {
          type: Type.STRING,
          description: 'Full well-structured markdown/text content of the note.',
        },
        collection: {
          type: Type.STRING,
          description: 'Target collection (e.g. General, Work, Research, Reading Notes).',
        },
        tags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'List of relevant tags without #.',
        },
        noteId: {
          type: Type.STRING,
          description:
            'Optional existing noteId if updating an existing note.',
        },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'propose_delete_note',
    description:
      'Propose deleting an existing note from the knowledge base. Waits for user consent before deleting.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        noteId: {
          type: Type.STRING,
          description: 'Optional exact noteId to delete.',
        },
        queryOrTitle: {
          type: Type.STRING,
          description: 'Title or keyword of the note to delete.',
        },
      },
    },
  },
  {
    name: 'propose_create_project_task',
    description:
      'Propose adding a new Work Project To-Do task to a project in the database. Creates a pending confirmation request waiting for user consent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        projectName: {
          type: Type.STRING,
          description: 'Name of the work project (e.g. "b2c").',
        },
        title: {
          type: Type.STRING,
          description: 'Actionable task description.',
        },
        dueDate: {
          type: Type.STRING,
          description:
            'Optional due date in YYYY-MM-DD format (Malaysia Time). Omit if it is a general backlog item with no deadline.',
        },
        dueTime: {
          type: Type.STRING,
          description:
            'Optional 24-hour due time in HH:mm format (e.g. "12:00", "15:30"). Omit if no specific time.',
        },
      },
      required: ['projectName', 'title'],
    },
  },
  {
    name: 'propose_update_project_task',
    description:
      'Propose modifying an existing Work Project To-Do task (e.g., changing title, dueDate, or dueTime of #1-1). Waits for user consent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskCode: {
          type: Type.STRING,
          description: 'The task display code such as "1-1" or "2-3".',
        },
        title: {
          type: Type.STRING,
          description: 'Optional new task description.',
        },
        dueDate: {
          type: Type.STRING,
          description: 'Optional new due date in YYYY-MM-DD format.',
        },
        dueTime: {
          type: Type.STRING,
          description: 'Optional new 24-hour due time in HH:mm format.',
        },
        clearDeadline: {
          type: Type.BOOLEAN,
          description: 'Set to true if the user wants to remove the deadline.',
        },
      },
      required: ['taskCode'],
    },
  },
  {
    name: 'propose_complete_project_task',
    description:
      'Propose marking a Work Project To-Do task (e.g., "1-1") as completed in the database. Waits for user consent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskCode: {
          type: Type.STRING,
          description: 'The task display code such as "1-1" or "2-3".',
        },
      },
      required: ['taskCode'],
    },
  },
  {
    name: 'propose_delete_project_task',
    description:
      'Propose deleting/removing a Work Project To-Do task (e.g., "1-1") from the database. Waits for user consent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskCode: {
          type: Type.STRING,
          description: 'The task display code such as "1-1" or "2-3".',
        },
      },
      required: ['taskCode'],
    },
  },
  {
    name: 'propose_create_reminder',
    description:
      'Propose adding a personal schedule reminder/alarm to the database. Creates a pending confirmation request waiting for user consent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'What to remind the user about.',
        },
        dueDate: {
          type: Type.STRING,
          description: 'Due date in YYYY-MM-DD format (Malaysia Time).',
        },
        dueTime: {
          type: Type.STRING,
          description:
            'Optional 24-hour time in HH:mm format (e.g. "12:30"). Omit for all-day reminder.',
        },
        recurrence: {
          type: Type.STRING,
          description: 'Optional recurrence: "none", "daily", "weekly", or "monthly".',
        },
      },
      required: ['title', 'dueDate'],
    },
  },
  {
    name: 'propose_update_reminder',
    description:
      'Propose updating an existing personal reminder (title, dueDate, or dueTime). Waits for user consent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        queryOrNumber: {
          type: Type.STRING,
          description: 'Reminder number (e.g. "1") or title keyword of the reminder to update.',
        },
        title: {
          type: Type.STRING,
          description: 'Optional updated reminder title.',
        },
        dueDate: {
          type: Type.STRING,
          description: 'Optional updated due date in YYYY-MM-DD format.',
        },
        dueTime: {
          type: Type.STRING,
          description: 'Optional updated 24-hour time in HH:mm format.',
        },
      },
      required: ['queryOrNumber'],
    },
  },
  {
    name: 'propose_complete_reminder',
    description:
      'Propose marking a personal reminder as completed in the database. Waits for user consent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        queryOrNumber: {
          type: Type.STRING,
          description: 'Task number or title keyword of the reminder to complete.',
        },
      },
      required: ['queryOrNumber'],
    },
  },
  {
    name: 'propose_delete_reminder',
    description:
      'Propose deleting a personal reminder from the database. Waits for user consent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        queryOrNumber: {
          type: Type.STRING,
          description: 'Task number or title keyword of the reminder to delete.',
        },
      },
      required: ['queryOrNumber'],
    },
  },
];

export async function runFreeChatAgentTurn(params: {
  userMessage: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  existingPendingSummaries: string[];
  dbSnapshotContext?: string;
  handlers: FreeChatAgentToolHandlers;
}): Promise<{
  replyText: string;
  newlyProposed: Array<{ actionId: string; summary: string }>;
  dbReadsCount: number;
}> {
  const ai = getAiClient();
  const myt = getMalaysiaDateTime();
  const newlyProposed: Array<{ actionId: string; summary: string }> = [];
  let dbReadsCount = 0;

  const pendingContext =
    params.existingPendingSummaries.length > 0
      ? `\n当前待用户确认的数据库写入提案（尚未写入DB）：\n${params.existingPendingSummaries
          .map((s, idx) => `${idx + 1}. ${s}`)
          .join('\n')}\n`
      : '';

  const snapshotBlock = params.dbSnapshotContext
    ? `\n====================\n【用户实时数据库全景快照 (Live DB Overview & Relevant Notes)】\n${params.dbSnapshotContext}\n====================\n`
    : '';

  const systemInstruction = [
    `你是 KnowledgeBot 的第 4 号全能自由对话 AI 助手 (Agent Bot #4)。`,
    `当前马来西亚时间 (MYT UTC+8): ${myt.dateStr} (${myt.weekdayCn}) ${myt.timeStr}。明天是 ${getTomorrowMalaysiaDate().dateStr}。`,
    `你的核心能力与职责：`,
    `1. 自由对话与深度思考：你可以像正常 AI 一样和用户自由聊天、头脑风暴、分析业务方案、解答任何问题，不受任何死板指令限制。`,
    `2. 全局掌控用户的数据库：下方【用户实时数据库全景快照】已经为你同步了用户当前所有的工作 Project 待办 (#1-1 等)、个人日程提醒、以及知识库笔记目录与相关语义片段。你可以直接基于快照里的真实数据回答、分析、对比和讨论！如果你还需要查看某篇笔记的完整原文或更多细节，也可以随时调用 query_knowledge_notes / query_work_projects / query_personal_reminders 工具。`,
    `3. 写入/修改/删除数据库前必须先征得同意 (Consent Before DB Write)：`,
    `   - 绝对不要在用户刚随口聊一句时就擅自改动数据库。`,
    `   - 当用户要求新建、修改、完成或删除【知识库笔记】【工作项目待办】【个人日程提醒】，或者你们讨论成熟后用户表示想要保存/落库时，请调用对应的 propose_* 工具（如 propose_save_note、propose_delete_note、propose_create_project_task、propose_update_project_task、propose_complete_project_task、propose_delete_project_task、propose_create_reminder、propose_update_reminder、propose_complete_reminder、propose_delete_reminder）。`,
    `   - 调用 propose_* 工具会生成“待确认写入提案”并展示确认按钮；请在回复中清晰说明你准备写入/修改的内容，并提醒用户点击下方的 [✅ 确认存入 DB] 按钮或回复“确认/同意”即可正式落库。`,
    pendingContext,
    snapshotBlock,
  ].join('\n');

  // Build sanitized multi-turn conversation history where adjacent messages of the same role are merged
  const contents: Content[] = [];
  const pushTurn = (role: 'user' | 'model', text: string) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role && prev.parts && prev.parts.length > 0) {
      const lastPart = prev.parts[prev.parts.length - 1];
      if (lastPart && typeof lastPart.text === 'string') {
        lastPart.text = `${lastPart.text}\n\n${cleaned}`;
        return;
      }
    }
    contents.push({
      role,
      parts: [{ text: cleaned }],
    });
  };

  for (const h of params.history.slice(-14)) {
    pushTurn(h.role === 'assistant' ? 'model' : 'user', h.content);
  }
  pushTurn('user', params.userMessage);

  // Ensure the conversation starts with a 'user' turn for Gemini API strictness
  while (contents.length > 0 && contents[0].role !== 'user') {
    contents.shift();
  }
  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: params.userMessage || '你好' }] });
  }

  let finalReplyText = '';
  const collectedTextChunks: string[] = [];

  try {
    for (let round = 0; round < 4; round++) {
      const response: GenerateContentResponse = await withRetry(() =>
        ai.models.generateContent({
          model: FREE_TEXT_VISION_MODEL,
          contents,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: AGENT_FUNCTION_DECLARATIONS }],
          },
        })
      );

      const chunkText = (response.text || '').trim();
      if (chunkText) {
        collectedTextChunks.push(chunkText);
      }

      const functionCalls = response.functionCalls;
      if (!functionCalls || functionCalls.length === 0) {
        finalReplyText = chunkText || collectedTextChunks.join('\n\n').trim();
        break;
      }

      const candidateContent = response.candidates?.[0]?.content;
      if (candidateContent && candidateContent.parts && candidateContent.parts.length > 0) {
        contents.push(candidateContent);
      } else {
        contents.push({
          role: 'model',
          parts: functionCalls.map((fc) => ({ functionCall: fc })),
        });
      }

      const responseParts: Part[] = [];

      for (const fc of functionCalls) {
        const name = fc.name || '';
        const args = (fc.args || {}) as Record<string, unknown>;
        let toolResult: unknown = { ok: true };

        try {
          if (name === 'query_knowledge_notes') {
            dbReadsCount++;
            toolResult = await params.handlers.onQueryNotes({
              query: typeof args.query === 'string' ? args.query : undefined,
              collection: typeof args.collection === 'string' ? args.collection : undefined,
            });
          } else if (name === 'query_work_projects') {
            dbReadsCount++;
            toolResult = await params.handlers.onQueryWorkProjects({
              projectName:
                typeof args.projectName === 'string' ? args.projectName : undefined,
              includeCompleted: Boolean(args.includeCompleted),
            });
          } else if (name === 'query_personal_reminders') {
            dbReadsCount++;
            toolResult = await params.handlers.onQueryPersonalReminders({
              dateFilter:
                typeof args.dateFilter === 'string' ? args.dateFilter : undefined,
            });
          } else if (name === 'propose_save_note') {
            const title = typeof args.title === 'string' ? args.title.trim() : 'AI 整理笔记';
            const content = typeof args.content === 'string' ? args.content.trim() : '';
            const collection =
              typeof args.collection === 'string' && args.collection.trim()
                ? args.collection.trim()
                : 'General';
            const tags = Array.isArray(args.tags)
              ? args.tags.map((t) => String(t).trim()).filter(Boolean)
              : ['agent-note'];
            const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';

            const actionType = noteId ? 'update_note' : 'create_note';
            const summary = noteId
              ? `更新笔记《${title}》 [分类: ${collection}]`
              : `新建笔记《${title}》 [分类: ${collection}] (${content.slice(0, 60)}${
                  content.length > 60 ? '...' : ''
                })`;

            const queued = await params.handlers.onProposeAction({
              actionType,
              summary,
              payload: { noteId, title, content, collection, tags },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
              message:
                'Proposal saved to agent_pending_actions table. Inform the user clearly and ask them to confirm before it is written to the database.',
            };
          } else if (name === 'propose_delete_note') {
            const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
            const queryOrTitle =
              typeof args.queryOrTitle === 'string' ? args.queryOrTitle.trim() : noteId;
            const summary = `删除知识库笔记：${queryOrTitle || noteId}`;
            const queued = await params.handlers.onProposeAction({
              actionType: 'delete_note',
              summary,
              payload: { noteId, queryOrTitle },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
            };
          } else if (name === 'propose_create_project_task') {
            const projectName =
              typeof args.projectName === 'string' && args.projectName.trim()
                ? args.projectName.trim()
                : 'General';
            const title = typeof args.title === 'string' ? args.title.trim() : '';
            const dueDate =
              typeof args.dueDate === 'string' && args.dueDate.trim()
                ? args.dueDate.trim()
                : null;
            const dueTime =
              typeof args.dueTime === 'string' && args.dueTime.trim()
                ? args.dueTime.trim()
                : null;
            const dlLabel = dueDate ? ` (截止: ${dueDate}${dueTime ? ' ' + dueTime : ''})` : '';
            const summary = `新增工作项目待办：[${projectName}] ${title}${dlLabel}`;

            const queued = await params.handlers.onProposeAction({
              actionType: 'create_project_task',
              summary,
              payload: { projectName, title, dueDate, dueTime },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
              message:
                'Proposal saved to agent_pending_actions table. Ask the user to confirm writing to the database.',
            };
          } else if (name === 'propose_update_project_task') {
            const taskCode = typeof args.taskCode === 'string' ? args.taskCode.trim() : '';
            const title =
              typeof args.title === 'string' && args.title.trim()
                ? args.title.trim()
                : undefined;
            const dueDate =
              typeof args.dueDate === 'string' && args.dueDate.trim()
                ? args.dueDate.trim()
                : undefined;
            const dueTime =
              typeof args.dueTime === 'string' && args.dueTime.trim()
                ? args.dueTime.trim()
                : undefined;
            const clearDeadline = Boolean(args.clearDeadline);
            const changeParts: string[] = [];
            if (title) changeParts.push(`内容改为「${title}」`);
            if (clearDeadline) changeParts.push(`清除截止时间`);
            else if (dueDate || dueTime)
              changeParts.push(`截止改为 ${dueDate || ''} ${dueTime || ''}`.trim());

            const summary = `修改工作项目待办 #${taskCode.replace(/^#/, '')}：${
              changeParts.join('，') || '更新属性'
            }`;
            const queued = await params.handlers.onProposeAction({
              actionType: 'update_project_task',
              summary,
              payload: { taskCode, title, dueDate, dueTime, clearDeadline },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
            };
          } else if (name === 'propose_complete_project_task') {
            const taskCode = typeof args.taskCode === 'string' ? args.taskCode.trim() : '';
            const summary = `标记工作项目待办完成：#${taskCode.replace(/^#/, '')}`;
            const queued = await params.handlers.onProposeAction({
              actionType: 'complete_project_task',
              summary,
              payload: { taskCode },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
            };
          } else if (name === 'propose_delete_project_task') {
            const taskCode = typeof args.taskCode === 'string' ? args.taskCode.trim() : '';
            const summary = `删除工作项目待办：#${taskCode.replace(/^#/, '')}`;
            const queued = await params.handlers.onProposeAction({
              actionType: 'delete_project_task',
              summary,
              payload: { taskCode },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
            };
          } else if (name === 'propose_create_reminder') {
            const title = typeof args.title === 'string' ? args.title.trim() : '';
            const dueDate =
              typeof args.dueDate === 'string' && args.dueDate.trim()
                ? args.dueDate.trim()
                : myt.dateStr;
            const dueTime =
              typeof args.dueTime === 'string' && args.dueTime.trim()
                ? args.dueTime.trim()
                : null;
            const recurrence =
              typeof args.recurrence === 'string' ? args.recurrence.trim() : 'none';
            const summary = `新增个人日程提醒：${title} — ${dueDate}${
              dueTime ? ' ' + dueTime : ' 全天'
            }`;

            const queued = await params.handlers.onProposeAction({
              actionType: 'create_reminder',
              summary,
              payload: { title, dueDate, dueTime, recurrence },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
              message:
                'Proposal saved to agent_pending_actions table. Ask the user to confirm writing to the database.',
            };
          } else if (name === 'propose_update_reminder') {
            const queryOrNumber =
              typeof args.queryOrNumber === 'string' ? args.queryOrNumber.trim() : '';
            const title =
              typeof args.title === 'string' && args.title.trim()
                ? args.title.trim()
                : undefined;
            const dueDate =
              typeof args.dueDate === 'string' && args.dueDate.trim()
                ? args.dueDate.trim()
                : undefined;
            const dueTime =
              typeof args.dueTime === 'string' && args.dueTime.trim()
                ? args.dueTime.trim()
                : undefined;
            const summary = `修改个人提醒「${queryOrNumber}」${
              title ? ` -> ${title}` : ''
            }${dueDate ? ` (${dueDate}${dueTime ? ' ' + dueTime : ''})` : ''}`;
            const queued = await params.handlers.onProposeAction({
              actionType: 'update_reminder',
              summary,
              payload: { queryOrNumber, title, dueDate, dueTime },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
            };
          } else if (name === 'propose_complete_reminder') {
            const queryOrNumber =
              typeof args.queryOrNumber === 'string' ? args.queryOrNumber.trim() : '';
            const summary = `标记个人提醒完成：${queryOrNumber}`;
            const queued = await params.handlers.onProposeAction({
              actionType: 'complete_reminder',
              summary,
              payload: { queryOrNumber },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
            };
          } else if (name === 'propose_delete_reminder') {
            const queryOrNumber =
              typeof args.queryOrNumber === 'string' ? args.queryOrNumber.trim() : '';
            const summary = `删除个人提醒：${queryOrNumber}`;
            const queued = await params.handlers.onProposeAction({
              actionType: 'delete_reminder',
              summary,
              payload: { queryOrNumber },
            });
            newlyProposed.push(queued);
            toolResult = {
              status: 'pending_user_consent',
              actionId: queued.actionId,
              summary: queued.summary,
            };
          }
        } catch (toolErr) {
          toolResult = {
            error: toolErr instanceof Error ? toolErr.message : String(toolErr),
          };
        }

        const fnResp: { id?: string; name: string; response: Record<string, unknown> } = {
          name,
          response: { result: toolResult },
        };
        if (fc.id) {
          fnResp.id = fc.id;
        }
        responseParts.push({
          functionResponse: fnResp,
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }

    // If tool loop finished without producing final text, run one synthesis turn without tools
    if (!finalReplyText) {
      const synthResponse: GenerateContentResponse = await withRetry(() =>
        ai.models.generateContent({
          model: FREE_TEXT_VISION_MODEL,
          contents,
          config: {
            systemInstruction,
          },
        })
      );
      finalReplyText = (synthResponse.text || '').trim();
    }
  } catch (err) {
    console.warn('[Agent Bot #4] Tool loop encountered error, falling back to direct synthesis:', err);
    try {
      const fallbackResponse: GenerateContentResponse = await withRetry(() =>
        ai.models.generateContent({
          model: FREE_TEXT_VISION_MODEL,
          contents: [{ role: 'user', parts: [{ text: params.userMessage || '你好' }] }],
          config: {
            systemInstruction,
          },
        })
      );
      finalReplyText = (fallbackResponse.text || '').trim();
    } catch (innerErr) {
      console.error('[Agent Bot #4] Fallback synthesis also failed:', innerErr);
    }
  }

  if (!finalReplyText) {
    finalReplyText =
      newlyProposed.length > 0
        ? `我已经为你准备好了 ${newlyProposed.length} 项数据库操作提案：\n${newlyProposed
            .map((p, i) => `${i + 1}. ${p.summary}`)
            .join('\n')}\n请确认是否正式写入数据库。`
        : '我已经结合你的数据库信息完成了分析，请问你希望怎么处理或调整？';
  }

  return {
    replyText: finalReplyText,
    newlyProposed,
    dbReadsCount,
  };
}
