/**
 * 剧本双视图（卡片流 ↔ Markdown 大纲 ↔ JSON 剧本包）前端双向编解码器。
 * 与后端 `backend/src/domain/script-package.ts` 口径保持完全一致，确保导入导出无缝互通。
 */

export interface StudioTriggerConditions {
  stages?: Array<'opening' | 'discovery' | 'clarification' | 'decision' | 'closing'>;
  minResolutionScore?: number;
  minPurchaseIntent?: number;
  requiresOrder?: boolean;
}

export interface StudioRound {
  seq: number;
  question: string;
  sourceType: 'core' | 'derived' | 'optional';
  keyPoints: string[];
  needTransfer?: boolean;
  stage?: 'presale' | 'aftersale';
  triggerConditions?: StudioTriggerConditions;
  /** 本轮红线禁答词（自动映射至 semanticGoals[].riskRules） */
  riskPhrases: string[];
  /** 保留原始扩展字段，避免丢弃已配置的复杂语义目标 */
  raw?: Record<string, any>;
}

export interface StudioScriptMeta {
  name: string;
  category: string;
  stage: 'presale' | 'aftersale';
  bgName?: string;
  bgDescription?: string;
  styleCode?: string;
  acceptedAnswer?: string;
}

function splitTags(raw: string): string[] {
  return String(raw || '')
    .split(/[，,、；;|]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function extractRiskPhrasesFromQuestion(q: any): string[] {
  if (Array.isArray(q?.riskPhrases)) {
    return q.riskPhrases.map((s: any) => String(s || '').trim()).filter(Boolean);
  }
  const list: string[] = [];
  for (const goal of q?.semanticGoals || []) {
    for (const rule of goal?.riskRules || []) {
      for (const word of rule?.matchAny || []) {
        const clean = String(word || '').trim();
        if (clean && !list.includes(clean)) list.push(clean);
      }
    }
  }
  return list;
}

export function questionSeqToStudioRounds(seq: any[], fallbackStage: 'presale' | 'aftersale' = 'presale'): StudioRound[] {
  return (seq || []).map((q, idx) => ({
    seq: idx + 1,
    question: String(q?.question || '').trim(),
    sourceType: q?.sourceType === 'derived' || q?.sourceType === 'optional' ? q.sourceType : 'core',
    keyPoints: Array.isArray(q?.keyPoints) && q.keyPoints.length
      ? q.keyPoints.map((k: any) => String(k || '').trim()).filter(Boolean)
      : ['有效回应'],
    needTransfer: !!q?.needTransfer,
    stage: q?.stage === 'aftersale' || q?.stage === 'presale' ? q.stage : fallbackStage,
    triggerConditions: q?.triggerConditions ? { ...q.triggerConditions } : undefined,
    riskPhrases: extractRiskPhrasesFromQuestion(q),
    raw: q,
  }));
}

export function studioRoundsToQuestionSeq(rounds: StudioRound[], fallbackStage: 'presale' | 'aftersale'): any[] {
  const usedGoalIds = new Set<string>();
  return (rounds || []).map((r, idx) => {
    const seq = idx + 1;
    const text = String(r.question || '').trim();
    const keyPoints = (r.keyPoints || []).map((k) => k.trim()).filter(Boolean);
    const normalizedKps = keyPoints.length ? keyPoints : ['有效回应'];
    const riskPhrases = (r.riskPhrases || []).map((k) => k.trim()).filter(Boolean);

    // 保留原有语义目标或根据红线词自动构建风控规则
    let semanticGoals = Array.isArray(r.raw?.semanticGoals) ? [...r.raw.semanticGoals] : undefined;
    if (riskPhrases.length) {
      const riskRule = {
        id: `risk-round-${seq}`,
        label: `红线禁答：${riskPhrases.slice(0, 2).join(' / ')}`,
        matchAny: riskPhrases,
        penalty: 15,
      };
      if (semanticGoals && semanticGoals.length) {
        const first = semanticGoals[0];
        const otherRules = (first.riskRules || []).filter((rule: any) => !String(rule?.id || '').startsWith('risk-round-'));
        semanticGoals[0] = { ...first, riskRules: [...otherRules, riskRule] };
      } else {
        semanticGoals = [
          {
            id: `custom-goal-${seq}`,
            name: `第 ${seq} 轮风控与要点`,
            requiredPoints: normalizedKps.map((kp, kpIdx) => ({
              id: `custom-point-${seq}-${kpIdx + 1}`,
              label: kp,
              matchMode: 'flexible',
              matchAny: [kp],
            })),
            riskRules: [riskRule],
          },
        ];
      }
    } else if (semanticGoals && semanticGoals.length) {
      // 用户清除了全部红线词时，清理自动创建的 risk-round-* 规则
      semanticGoals = semanticGoals
        .map((g: any) => ({
          ...g,
          riskRules: (g.riskRules || []).filter((rule: any) => !String(rule?.id || '').startsWith('risk-round-')),
        }))
        .filter((g: any) => !String(g.id || '').startsWith('custom-goal-') || (g.riskRules && g.riskRules.length > 0));
      if (!semanticGoals.length) semanticGoals = undefined;
    }

    if (semanticGoals?.length) {
      semanticGoals = semanticGoals.map((g: any, gIdx: number) => {
        let gid = String(g?.id || `goal-${seq}-${gIdx + 1}`);
        while (usedGoalIds.has(gid)) gid = `${gid}-r${seq}`;
        usedGoalIds.add(gid);
        return { ...g, id: gid };
      });
    }

    const triggerConditions =
      r.triggerConditions &&
      (r.triggerConditions.stages?.length ||
        r.triggerConditions.minResolutionScore !== undefined ||
        r.triggerConditions.minPurchaseIntent !== undefined ||
        r.triggerConditions.requiresOrder)
        ? r.triggerConditions
        : undefined;

    const base: Record<string, any> = {
      ...(r.raw || {}),
      seq,
      question: text,
      keyPoints: normalizedKps,
      sourceType: r.sourceType || 'core',
      stage: r.stage || fallbackStage,
      needTransfer: !!r.needTransfer,
    };
    if (base.baseQuestion !== undefined) base.baseQuestion = text;
    if (triggerConditions) base.triggerConditions = triggerConditions;
    else delete base.triggerConditions;
    if (r.sourceType !== 'core') base.requiresContext = true;
    else delete base.requiresContext;
    if (semanticGoals) base.semanticGoals = semanticGoals;
    else delete base.semanticGoals;
    return base;
  });
}

function sourceTypeLabel(sourceType: string): string {
  if (sourceType === 'derived') return '衍生追问';
  if (sourceType === 'optional') return '条件触发';
  return '核心';
}

function parseSourceType(raw?: string): 'core' | 'derived' | 'optional' {
  const text = String(raw || '').trim();
  if (/衍生|追问|derived/iu.test(text)) return 'derived';
  if (/条件|可选|optional/iu.test(text)) return 'optional';
  return 'core';
}

function formatTrigger(cond?: StudioTriggerConditions): string {
  if (!cond) return '';
  const parts: string[] = [];
  if (cond.stages?.length) parts.push(`阶段=${cond.stages.join('/')}`);
  if (cond.minResolutionScore !== undefined) parts.push(`解决度>=${cond.minResolutionScore}`);
  if (cond.minPurchaseIntent !== undefined) parts.push(`购买意愿>=${cond.minPurchaseIntent}`);
  if (cond.requiresOrder) parts.push('需订单');
  return parts.join('，');
}

function parseTrigger(raw: string): StudioTriggerConditions | undefined {
  const text = String(raw || '').trim();
  if (!text) return undefined;
  const cond: StudioTriggerConditions = {};
  const stageMatch = text.match(/阶段\s*[=：:]\s*([a-z,/]+)/iu);
  if (stageMatch) {
    const valid = ['opening', 'discovery', 'clarification', 'decision', 'closing'] as const;
    const stages = stageMatch[1]
      .split(/[,/]/u)
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is typeof valid[number] => (valid as readonly string[]).includes(s));
    if (stages.length) cond.stages = stages;
  }
  const resMatch = text.match(/解决度\s*(?:>=|≥|:|：)\s*(\d+)/u);
  if (resMatch) cond.minResolutionScore = Math.min(100, Math.max(0, Number(resMatch[1])));
  const intentMatch = text.match(/购买意愿\s*(?:>=|≥|:|：)\s*(\d+)/u);
  if (intentMatch) cond.minPurchaseIntent = Math.min(100, Math.max(0, Number(intentMatch[1])));
  if (/需订单|需要订单|requiresOrder/iu.test(text)) cond.requiresOrder = true;
  return Object.keys(cond).length ? cond : undefined;
}

export function serializeStudioToMarkdown(meta: StudioScriptMeta, rounds: StudioRound[]): string {
  const lines: string[] = [];
  lines.push(`# ${meta.name || '未命名剧本'}`);
  lines.push(`- 接待类型: ${meta.stage === 'aftersale' ? '售后' : '售前'}`);
  if (meta.category) lines.push(`- 剧本分类: ${meta.category}`);
  if (meta.bgName) lines.push(`- 买家背景: ${meta.bgName}`);
  if (meta.styleCode && meta.styleCode !== 'auto') lines.push(`- 沟通风格: ${meta.styleCode}`);
  if (meta.acceptedAnswer) lines.push(`- 接受方案: ${meta.acceptedAnswer}`);
  lines.push('');

  rounds.forEach((r, idx) => {
    lines.push(`## 第${idx + 1}轮 [${sourceTypeLabel(r.sourceType)}]`);
    lines.push(String(r.question || '').trim());
    const kps = (r.keyPoints || []).filter(Boolean);
    if (kps.length) lines.push(`- 要点: ${kps.join(', ')}`);
    if (r.needTransfer) lines.push('- 转接: 是');
    const trig = formatTrigger(r.triggerConditions);
    if (trig) lines.push(`- 触发条件: ${trig}`);
    if (r.riskPhrases?.length) lines.push(`- 雷区: ${r.riskPhrases.join(', ')}`);
    lines.push('');
  });

  return lines.join('\n').trim();
}

export function parseMarkdownToStudio(
  markdown: string,
  fallbackMeta: StudioScriptMeta,
): { meta: StudioScriptMeta; rounds: StudioRound[] } {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const meta: StudioScriptMeta = { ...fallbackMeta };
  const rounds: StudioRound[] = [];
  let current: StudioRound | null = null;

  const flush = () => {
    if (current && current.question.trim()) {
      rounds.push({
        ...current,
        seq: rounds.length + 1,
        question: current.question.trim(),
        keyPoints: current.keyPoints.length ? current.keyPoints : ['有效回应'],
      });
    }
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const h1 = line.match(/^#\s+(.+)$/u);
    if (h1 && !current) {
      meta.name = h1[1].trim();
      continue;
    }

    const h2 = line.match(/^#{2,3}\s*(?:第?\s*\d+\s*轮)?(?:\s*[\[【(（]([^\]】)）]+)[\]】)）])?\s*(.*)$/u);
    if (h2 && /^#{2,3}\s+/u.test(line)) {
      flush();
      current = {
        seq: rounds.length + 1,
        question: (h2[2] || '').trim(),
        sourceType: parseSourceType(h2[1]),
        keyPoints: [],
        needTransfer: false,
        stage: meta.stage,
        riskPhrases: [],
      };
      continue;
    }

    const kv = line.match(/^[-*]\s*([^：:]+)[：:]\s*(.*)$/u);
    if (kv) {
      const key = kv[1].trim();
      const val = kv[2].trim();
      if (!current) {
        if (/接待类型|阶段|stage/iu.test(key)) meta.stage = /售后|aftersale/iu.test(val) ? 'aftersale' : 'presale';
        else if (/剧本分类|分类|category/iu.test(key)) meta.category = val || '培训';
        else if (/买家背景|背景/iu.test(key)) meta.bgName = val;
        else if (/沟通风格|风格/iu.test(key)) meta.styleCode = val;
        else if (/接受方案/iu.test(key)) meta.acceptedAnswer = val;
      } else {
        if (/要点|必答|keyPoints/iu.test(key)) current.keyPoints = splitTags(val);
        else if (/转接|needTransfer/iu.test(key)) current.needTransfer = /^(?:是|true|yes|1|需要)$/iu.test(val);
        else if (/触发条件|trigger/iu.test(key)) current.triggerConditions = parseTrigger(val);
        else if (/雷区|红线|禁答|risk/iu.test(key)) current.riskPhrases = splitTags(val);
        else if (/类型|sourceType/iu.test(key)) current.sourceType = parseSourceType(val);
      }
      continue;
    }

    const numbered = line.match(/^\d+[.、)）]\s*(.+)$/u);
    if (numbered && !current) {
      rounds.push({
        seq: rounds.length + 1,
        question: numbered[1].trim(),
        sourceType: 'core',
        keyPoints: ['有效回应'],
        needTransfer: false,
        stage: meta.stage,
        riskPhrases: [],
      });
      continue;
    }

    if (current) {
      current.question = current.question ? `${current.question}\n${line}` : line;
    }
  }
  flush();

  return { meta, rounds };
}

export function serializeStudioToJson(meta: StudioScriptMeta, rounds: StudioRound[]): string {
  return JSON.stringify(
    {
      version: '1.0',
      name: meta.name,
      category: meta.category,
      stage: meta.stage,
      ...(meta.bgName ? { bgName: meta.bgName } : {}),
      ...(meta.styleCode && meta.styleCode !== 'auto' ? { styleCode: meta.styleCode } : {}),
      ...(meta.acceptedAnswer ? { acceptedAnswer: meta.acceptedAnswer } : {}),
      rounds: rounds.map((r, idx) => ({
        seq: idx + 1,
        question: r.question,
        sourceType: r.sourceType,
        keyPoints: r.keyPoints.length ? r.keyPoints : ['有效回应'],
        ...(r.needTransfer ? { needTransfer: true } : {}),
        ...(r.triggerConditions ? { triggerConditions: r.triggerConditions } : {}),
        ...(r.riskPhrases.length ? { riskPhrases: r.riskPhrases } : {}),
      })),
    },
    null,
    2,
  );
}

export function parseJsonToStudio(
  jsonText: string,
  fallbackMeta: StudioScriptMeta,
): { meta: StudioScriptMeta; rounds: StudioRound[] } {
  const parsed = JSON.parse(jsonText);
  const target = Array.isArray(parsed?.scripts) ? parsed.scripts[0] : Array.isArray(parsed) ? parsed[0] : parsed;
  if (!target || typeof target !== 'object') {
    throw new Error('JSON 结构无效，需要包含 rounds 数组');
  }
  const rawRounds = Array.isArray(target.rounds) ? target.rounds : Array.isArray(target.questionSeq) ? target.questionSeq : [];
  if (!rawRounds.length) {
    throw new Error('JSON 中至少需要包含 1 个提问轮次（rounds）');
  }
  const stage: 'presale' | 'aftersale' = target.stage === 'aftersale' ? 'aftersale' : 'presale';
  const meta: StudioScriptMeta = {
    name: String(target.name || fallbackMeta.name || '未命名剧本'),
    category: String(target.category || fallbackMeta.category || '培训'),
    stage,
    bgName: target.bgName ? String(target.bgName) : fallbackMeta.bgName,
    styleCode: target.styleCode ? String(target.styleCode) : fallbackMeta.styleCode,
    acceptedAnswer: target.acceptedAnswer ? String(target.acceptedAnswer) : fallbackMeta.acceptedAnswer,
  };
  const rounds: StudioRound[] = rawRounds
    .map((r: any, idx: number) => ({
      seq: idx + 1,
      question: String(r?.question || '').trim(),
      sourceType: (r?.sourceType === 'derived' || r?.sourceType === 'optional' ? r.sourceType : 'core') as 'core' | 'derived' | 'optional',
      keyPoints: Array.isArray(r?.keyPoints) && r.keyPoints.length
        ? r.keyPoints.map((k: any) => String(k || '').trim()).filter(Boolean)
        : ['有效回应'],
      needTransfer: !!r?.needTransfer,
      stage: (r?.stage === 'aftersale' || r?.stage === 'presale' ? r.stage : stage) as 'presale' | 'aftersale',
      triggerConditions: r?.triggerConditions ? { ...r.triggerConditions } : undefined,
      riskPhrases: extractRiskPhrasesFromQuestion(r),
    }))
    .filter((r: StudioRound) => !!r.question);

  if (!rounds.length) {
    throw new Error('没有解析到非空提问轮次');
  }
  return { meta, rounds };
}

/** 浏览器端触发纯文本/JSON/CSV/Markdown 文件下载。 */
export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
