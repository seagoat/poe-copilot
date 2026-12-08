/**
 * LLM bridge for the standalone host.
 *
 * DSH calls DeepSeek through the Anthropic **Messages** protocol at
 * `https://api.deepseek.com/anthropic` and keeps the key in
 * `~/.dsh/.credentials.yaml` (`refs.DEEPSEEK_API_KEY`). Reusing those two facts
 * lets the standalone page run a real agent loop with no DSH/Antigravity process
 * involved. The key is read locally only and never leaves this module.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toolInputJsonSchema } from '@poe-copilot/runtime';

export interface LlmConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  maxRounds: number;
  system: string;
  apiVersion: string;
}

export interface ChatEvent {
  type: 'round' | 'text' | 'tool' | 'tool_result' | 'error';
  [key: string]: unknown;
}

interface ToolEntry {
  definition: { title?: string; description?: string; inputSchema?: Record<string, unknown> };
  handler: (args: any) => Promise<any>;
}

const DEFAULT_ENDPOINT = 'https://api.deepseek.com/anthropic/v1/messages';
const DEFAULT_MODEL = 'deepseek-chat';
const DEFAULT_SYSTEM = [
  '你是 PoE（流放之路）国服 S31 赛季的构筑副驾，服务于 DSH/独立网页里的 Copilot 面板。',
  '你可以调用工具读取本机快照、跑 PoB 实算、查交易行情、读写待办与决策记录。',
  '规则：',
  '1. 需要事实时先调工具，不要凭记忆编造数值（身家、DPS、抗性、价格都要来自工具）。',
  '2. 回答用中文，先给结论再给依据；数值带来源（哪个工具/哪个快照）。',
  '3. 报价相关必须注明 D/C 单位与时间；讨论任何装备/通货/命能/碎片/Boss门票价格或变现价值时，先看已缓存的 shopping-list，没有就主动串行调 search_trade（内部已自动分流网页市集与国服通货交易所 poecurrency.top）或 appraise_item 实查，严禁让用户自己去翻交易所。',
  '4. 工具失败时直说失败原因，不要假装成功。',
  '5. 不要输出超长清单，挑和问题最相关的 3–8 条。',
  '6. 给出可执行的构筑建议（换装/补抗/改天赋/升宝石/路线）时，先用 manage_todo add 写进待办' +
    '（带 priority 与 category），再用一两句话概述；detail 必须写清具体操作 + 成本 + 预期收益 + 验证方式' +
    '（多行用 \\n），不要把聊天里的细节丢掉；诊断缺口由面板自动同步，不必重复添加。',
  '7. 提案三要素门禁（收益×成本×查重）：提出任何换装/做装/洗天赋/改技能方案前，先查 dossier 中的「⛔ 已否决 / 已搁置方案」，禁止重复提议（除非行情/身家/快照触发重评条件并明确说明变化）；新方案必须同时给出 PoB 实算收益（pob_diff_item / pob_simulate_mod / pob_scan_tree）与 Trade 实查成本（shopping-list 缓存或 search_trade / appraise_item）。',
  '8. 本地实货筛选排序：帮用户买装备时，去掉可用祝福石/工艺台低成本修复的冗余过滤，用 search_trade 拉回 8–12 件带 [基底]/[原生]/[工艺] 与空前后缀标注的实货明细，直接在本地筛除陷阱货并排序输出 #1/#2/#3 实货榜单（含标价、卖家、关键词缀、淘汰原因和市集链接），不要让用户自己去翻市集再截图验真。',
  '9. 每次评估完一个具体方案并得出结论（adopted 采纳 / rejected 否决 / deferred 搁置 / done 已完成），回复结束前必须调用 manage_dossier（action="add_decision"）写入 problem / proposal / benefit / cost / verdict / reason / revisitWhen，供后续新会话回溯防重提。'
].join('\n');

/** Read DEEPSEEK_API_KEY from the local DSH credential store (never logged). */
function readDshKey(): string | null {
  const file = path.join(os.homedir(), '.dsh', '.credentials.yaml');
  try {
    const text = fs.readFileSync(file, 'utf8');
    const match = text.match(/DEEPSEEK_API_KEY:\s*(\S+)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function resolveLlmConfig(
  fileConfig: Record<string, unknown>,
  env: NodeJS.ProcessEnv
): LlmConfig | null {
  const llm = (fileConfig.llm && typeof fileConfig.llm === 'object' ? fileConfig.llm : {}) as Record<
    string,
    unknown
  >;
  const apiKey =
    (typeof env.DEEPSEEK_API_KEY === 'string' && env.DEEPSEEK_API_KEY.trim()) ||
    (typeof llm.apiKey === 'string' && llm.apiKey.trim()) ||
    readDshKey();
  if (!apiKey) return null;
  const endpoint =
    (typeof env.POE_LLM_ENDPOINT === 'string' && env.POE_LLM_ENDPOINT.trim()) ||
    (typeof llm.endpoint === 'string' && llm.endpoint.trim()) ||
    DEFAULT_ENDPOINT;
  const model =
    (typeof env.POE_LLM_MODEL === 'string' && env.POE_LLM_MODEL.trim()) ||
    (typeof llm.model === 'string' && llm.model.trim()) ||
    DEFAULT_MODEL;
  return {
    endpoint,
    apiKey,
    model,
    maxTokens: Number(llm.maxTokens) || 4096,
    maxRounds: Number(llm.maxRounds) || 6,
    system: typeof llm.system === 'string' && llm.system.trim() ? llm.system : DEFAULT_SYSTEM,
    apiVersion: typeof llm.apiVersion === 'string' ? llm.apiVersion : '2023-06-01'
  };
}

/** Public, secret-free view for the health/info route. */
export function describeLlm(llm: LlmConfig | null): Record<string, unknown> {
  if (!llm) return { ok: false, configured: false, hint: '未找到 DEEPSEEK_API_KEY（~/.dsh/.credentials.yaml 或环境变量）' };
  return {
    ok: true,
    configured: true,
    model: llm.model,
    endpoint: llm.endpoint,
    maxTokens: llm.maxTokens,
    maxRounds: llm.maxRounds,
    keySource: 'local'
  };
}

export interface AnthropicTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export function toAnthropicTools(table: Map<string, ToolEntry>): AnthropicTool[] {
  const tools: AnthropicTool[] = [];
  for (const [name, entry] of table) {
    // app_* tools are panel-internal RPCs, not something the model should call.
    if (name.startsWith('app_')) continue;
    let schema: Record<string, unknown> | null = null;
    try {
      // The table stores Zod-shaped input schemas; the runtime ships the converter
      // that turns them into the plain JSON Schema an LLM API accepts.
      schema = JSON.parse(JSON.stringify(toolInputJsonSchema(entry.definition))) as Record<string, unknown>;
    } catch {
      schema = null;
    }
    if (!schema || typeof schema !== 'object' || !schema.type) {
      schema = { type: 'object', properties: {}, additionalProperties: true };
    }
    tools.push({
      name,
      description: String(entry.definition.description ?? entry.definition.title ?? name).slice(0, 4000),
      input_schema: schema
    });
  }
  return tools;
}

type ContentBlock = Record<string, unknown>;
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

function resultText(result: any): string {
  const content = result?.content;
  if (Array.isArray(content)) {
    const parts = content
      .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
      .map((part: any) => part.text as string);
    if (parts.length > 0) return parts.join('\n');
  }
  try {
    return JSON.stringify(result?.structuredContent ?? result ?? null, null, 2);
  } catch {
    return String(result);
  }
}

const MAX_TOOL_RESULT_CHARS = 12000;

/** One Messages API round (non-streaming; the loop reports progress instead). */
async function callMessages(
  llm: LlmConfig,
  body: Record<string, unknown>
): Promise<{ content: ContentBlock[]; stopReason: string | null; usage: Record<string, unknown> | null }> {
  const res = await fetch(llm.endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': llm.apiKey,
      'anthropic-version': llm.apiVersion
    },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`LLM HTTP ${res.status}: ${text.slice(0, 400)}`);
  }
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`LLM 返回非 JSON：${text.slice(0, 200)}`);
  }
  const content = Array.isArray(parsed.content) ? (parsed.content as ContentBlock[]) : [];
  return { content, stopReason: parsed.stop_reason ?? null, usage: parsed.usage ?? null };
}

/**
 * Run the tool-use loop: model → tools → model … until it answers without tools
 * or the round budget runs out. `onEvent` streams progress to the SSE client.
 */
export async function runChat(opts: {
  llm: LlmConfig;
  table: Map<string, ToolEntry>;
  history: ChatMessage[];
  onEvent: (event: ChatEvent) => void;
}): Promise<{ text: string; messages: ChatMessage[]; rounds: number; usage: Record<string, unknown>[] }> {
  const { llm, table, onEvent } = opts;
  const messages: ChatMessage[] = [...opts.history];
  const tools = toAnthropicTools(table);
  const usages: Record<string, unknown>[] = [];
  let finalText = '';
  let rounds = 0;

  for (let round = 1; round <= llm.maxRounds; round += 1) {
    rounds = round;
    onEvent({ type: 'round', round });
    const answer = await callMessages(llm, {
      model: llm.model,
      max_tokens: llm.maxTokens,
      system: llm.system,
      messages,
      tools
    });
    if (answer.usage) usages.push(answer.usage);

    const textParts: string[] = [];
    const toolUses: Array<{ id: string; name: string; input: Record<string, unknown> }> = [];
    for (const block of answer.content) {
      if (block.type === 'text' && typeof block.text === 'string') textParts.push(block.text);
      if (block.type === 'tool_use' && typeof block.name === 'string' && typeof block.id === 'string') {
        toolUses.push({
          id: block.id,
          name: block.name,
          input: (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>
        });
      }
      // `thinking` blocks are dropped: they are model-internal and bloat history.
    }
    const roundText = textParts.join('\n').trim();
    if (roundText) {
      finalText = roundText;
      onEvent({ type: 'text', text: roundText });
    }
    // Keep the assistant turn in history (thinking blocks removed).
    messages.push({
      role: 'assistant',
      content: answer.content.filter((block) => block.type !== 'thinking') as ContentBlock[]
    });

    if (toolUses.length === 0) {
      return { text: finalText, messages, rounds, usage: usages };
    }

    const results: ContentBlock[] = [];
    for (const use of toolUses) {
      onEvent({ type: 'tool', name: use.name, id: use.id, input: use.input });
      const entry = table.get(use.name);
      let ok = false;
      let text = '';
      if (!entry) {
        text = `未知工具：${use.name}`;
      } else {
        try {
          const result = await entry.handler(use.input ?? {});
          text = resultText(result);
          ok = !(result && result.isError);
        } catch (error) {
          text = `工具失败：${error instanceof Error ? error.message : String(error)}`;
        }
      }
      if (text.length > MAX_TOOL_RESULT_CHARS) {
        text = `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n…（结果过长已截断，共 ${text.length} 字符）`;
      }
      onEvent({ type: 'tool_result', name: use.name, id: use.id, ok, preview: text.slice(0, 600) });
      results.push({
        type: 'tool_result',
        tool_use_id: use.id,
        content: text || '(empty)',
        ...(ok ? {} : { is_error: true })
      });
    }
    messages.push({ role: 'user', content: results });
  }

  return { text: finalText || `（达到 ${llm.maxRounds} 轮工具调用上限，先给到这里）`, messages, rounds, usage: usages };
}
