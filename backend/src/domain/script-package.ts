import { orderStageForQuestion } from './order';
import { ConversationState, ScriptQuestion, SemanticGoal, SemanticRiskRule } from './types';

export interface PortableRound {
  seq: number;
  question: string;
  sourceType?: 'core' | 'derived' | 'optional';
  keyPoints: string[];
  needTransfer?: boolean;
  stage?: 'presale' | 'aftersale';
  triggerConditions?: ScriptQuestion['triggerConditions'];
  /** 红线禁答词/不当承诺（导入时自动转为 semanticGoals 风险规则） */
  riskPhrases?: string[];
  semanticGoals?: SemanticGoal[];
}

export interface PortableScriptRubric {
  goal?: string;
  mustDo?: string[];
  redLines?: string[];
}

export interface PortableScript {
  name: string;
  category?: string;
  stage: 'presale' | 'aftersale';
  styleCode?: string;
  bgName?: string;
  bgDescription?: string;
  qaTemplate?: string;
  acceptedAnswer?: string;
  productCategories?: string[];
  rubric?: PortableScriptRubric;
  rounds: PortableRound[];
}

export interface ScriptPackage {
  version: '1.0';
  packName: string;
  description?: string;
  exportedAt?: string;
  scripts: PortableScript[];
}

export interface BuiltinScenarioPack {
  id: string;
  name: string;
  tag: string;
  difficulty: string;
  stage: 'presale' | 'aftersale' | 'mixed';
  description: string;
  highlights: string[];
  scripts: PortableScript[];
}

function splitList(raw: string): string[] {
  return String(raw || '')
    .split(/[，,、；;|\s]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractRiskPhrases(question: ScriptQuestion): string[] {
  const phrases: string[] = [];
  for (const goal of question.semanticGoals || []) {
    for (const rule of goal.riskRules || []) {
      for (const item of rule.matchAny || []) {
        const clean = String(item || '').trim();
        if (clean && !phrases.includes(clean)) phrases.push(clean);
      }
    }
  }
  return phrases;
}

export function scriptQuestionToPortableRound(q: ScriptQuestion, index: number): PortableRound {
  const riskPhrases = extractRiskPhrases(q);
  return {
    seq: index + 1,
    question: String(q.question || '').trim(),
    sourceType: q.sourceType || 'core',
    keyPoints: Array.isArray(q.keyPoints) && q.keyPoints.length ? q.keyPoints.map((k) => String(k).trim()).filter(Boolean) : ['有效回应'],
    ...(q.needTransfer ? { needTransfer: true } : {}),
    ...(q.stage ? { stage: q.stage } : {}),
    ...(q.triggerConditions && Object.keys(q.triggerConditions).length ? { triggerConditions: q.triggerConditions } : {}),
    ...(riskPhrases.length ? { riskPhrases } : {}),
    ...(Array.isArray(q.semanticGoals) && q.semanticGoals.length ? { semanticGoals: q.semanticGoals } : {}),
  };
}

export function portableRoundToScriptQuestion(
  round: PortableRound,
  index: number,
  fallbackStage: 'presale' | 'aftersale',
): ScriptQuestion {
  const seq = index + 1;
  const questionText = String(round.question || '').trim();
  const stage: 'presale' | 'aftersale' = round.stage === 'aftersale' || round.stage === 'presale' ? round.stage : fallbackStage;
  const keyPoints = Array.isArray(round.keyPoints) && round.keyPoints.length
    ? round.keyPoints.map((k) => String(k || '').trim()).filter(Boolean)
    : ['有效回应'];
  const sourceType: 'core' | 'derived' | 'optional' =
    round.sourceType === 'derived' || round.sourceType === 'optional' ? round.sourceType : 'core';

  let semanticGoals: SemanticGoal[] | undefined =
    Array.isArray(round.semanticGoals) && round.semanticGoals.length ? round.semanticGoals : undefined;

  const riskPhrases = (round.riskPhrases || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (riskPhrases.length && !semanticGoals) {
    const riskRule: SemanticRiskRule = {
      id: `risk-round-${seq}`,
      label: `红线禁答：${riskPhrases.slice(0, 2).join(' / ')}`,
      matchAny: riskPhrases,
      penalty: 15,
    };
    semanticGoals = [
      {
        id: `custom-goal-${seq}`,
        name: `第 ${seq} 轮风控与要点`,
        requiredPoints: keyPoints.map((kp, kpIdx) => ({
          id: `custom-point-${seq}-${kpIdx + 1}`,
          label: kp,
          matchMode: 'flexible' as const,
          matchAny: [kp],
        })),
        riskRules: [riskRule],
      },
    ];
  }

  const base: ScriptQuestion = {
    seq,
    question: questionText,
    keyPoints,
    sourceType,
    ...(sourceType !== 'core' ? { requiresContext: true } : {}),
    ...(round.needTransfer ? { needTransfer: true } : {}),
    ...(round.triggerConditions && Object.keys(round.triggerConditions).length
      ? { triggerConditions: round.triggerConditions }
      : {}),
    ...(semanticGoals ? { semanticGoals } : {}),
    stage,
  };
  return {
    ...base,
    orderStage: orderStageForQuestion(base),
  };
}

function sourceTypeLabel(sourceType?: string): string {
  if (sourceType === 'derived') return '衍生追问';
  if (sourceType === 'optional') return '条件触发';
  return '核心';
}

function parseSourceTypeLabel(raw?: string): 'core' | 'derived' | 'optional' {
  const text = String(raw || '').trim();
  if (/衍生|追问|derived/iu.test(text)) return 'derived';
  if (/条件|可选|optional/iu.test(text)) return 'optional';
  return 'core';
}

function formatTriggerSummary(cond?: ScriptQuestion['triggerConditions']): string {
  if (!cond) return '';
  const parts: string[] = [];
  if (cond.stages?.length) parts.push(`阶段=${cond.stages.join('/')}`);
  if (cond.minResolutionScore !== undefined) parts.push(`解决度>=${cond.minResolutionScore}`);
  if (cond.minPurchaseIntent !== undefined) parts.push(`购买意愿>=${cond.minPurchaseIntent}`);
  if (cond.requiresOrder) parts.push('需订单');
  return parts.join('，');
}

function parseTriggerSummary(raw: string): ScriptQuestion['triggerConditions'] | undefined {
  const text = String(raw || '').trim();
  if (!text) return undefined;
  const cond: NonNullable<ScriptQuestion['triggerConditions']> = {};
  const stageMatch = text.match(/阶段\s*[=：:]\s*([a-z,/]+)/iu);
  if (stageMatch) {
    const valid: ConversationState['conversationStage'][] = ['opening', 'discovery', 'clarification', 'decision', 'closing'];
    const parsed = stageMatch[1]
      .split(/[,/]/u)
      .map((s) => s.trim().toLowerCase() as ConversationState['conversationStage'])
      .filter((s) => valid.includes(s));
    if (parsed.length) cond.stages = parsed;
  }
  const resMatch = text.match(/解决度\s*(?:>=|≥|:|：)\s*(\d+)/u);
  if (resMatch) cond.minResolutionScore = Math.min(100, Math.max(0, Number(resMatch[1])));
  const intentMatch = text.match(/购买意愿\s*(?:>=|≥|:|：)\s*(\d+)/u);
  if (intentMatch) cond.minPurchaseIntent = Math.min(100, Math.max(0, Number(intentMatch[1])));
  if (/需订单|需要订单|requiresOrder/iu.test(text)) cond.requiresOrder = true;
  return Object.keys(cond).length ? cond : undefined;
}

/** 将单个剧本序列化为人类可读、可直接批量编辑的 Markdown 大纲（参考 langwatch/scenario 思路）。 */
export function serializeScriptToMarkdown(script: PortableScript): string {
  const lines: string[] = [];
  lines.push(`# ${script.name || '未命名剧本'}`);
  lines.push(`- 接待类型: ${script.stage === 'aftersale' ? '售后' : '售前'}`);
  if (script.category) lines.push(`- 剧本分类: ${script.category}`);
  if (script.bgName) lines.push(`- 买家背景: ${script.bgName}`);
  if (script.bgDescription) lines.push(`- 背景描述: ${script.bgDescription}`);
  if (script.styleCode) lines.push(`- 沟通风格: ${script.styleCode}`);
  if (script.acceptedAnswer) lines.push(`- 接受方案: ${script.acceptedAnswer}`);
  if (script.productCategories?.length) lines.push(`- 适用品类: ${script.productCategories.join(', ')}`);
  if (script.rubric?.redLines?.length) lines.push(`- 全局红线: ${script.rubric.redLines.join('；')}`);
  lines.push('');

  for (let i = 0; i < (script.rounds || []).length; i += 1) {
    const round = script.rounds[i];
    lines.push(`## 第${i + 1}轮 [${sourceTypeLabel(round.sourceType)}]`);
    lines.push(String(round.question || '').trim());
    const kps = (round.keyPoints || []).filter(Boolean);
    if (kps.length) lines.push(`- 要点: ${kps.join(', ')}`);
    if (round.needTransfer) lines.push('- 转接: 是');
    const trigger = formatTriggerSummary(round.triggerConditions);
    if (trigger) lines.push(`- 触发条件: ${trigger}`);
    if (round.riskPhrases?.length) lines.push(`- 雷区: ${round.riskPhrases.join(', ')}`);
    lines.push('');
  }
  return lines.join('\n').trim();
}

/** 将多套剧本导出为带分隔符的 Markdown 剧本包。 */
export function serializePackageToMarkdown(pkg: ScriptPackage): string {
  return pkg.scripts.map((s) => serializeScriptToMarkdown(s)).join('\n\n---\n\n');
}

/** 解析单条或多条 Markdown 剧本大纲为标准 PortableScript[]（支持单条与 `---` 分隔的多条）。 */
export function parseMarkdownToScripts(markdown: string): PortableScript[] {
  const raw = String(markdown || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];
  const blocks = raw.split(/\n-{3,}\n/u).map((b) => b.trim()).filter(Boolean);
  const results: PortableScript[] = [];

  for (const block of blocks) {
    const lines = block.split('\n');
    let name = '';
    let stage: 'presale' | 'aftersale' = 'presale';
    let category = '培训';
    let bgName = '';
    let bgDescription = '';
    let styleCode = '';
    let acceptedAnswer = '';
    let productCategories: string[] = [];
    let globalRedLines: string[] = [];
    const rounds: PortableRound[] = [];

    let currentRound: PortableRound | null = null;
    const flushRound = () => {
      if (currentRound && currentRound.question.trim()) {
        rounds.push({
          ...currentRound,
          seq: rounds.length + 1,
          question: currentRound.question.trim(),
          keyPoints: currentRound.keyPoints.length ? currentRound.keyPoints : ['有效回应'],
        });
      }
      currentRound = null;
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      const h1 = line.match(/^#\s+(.+)$/u);
      if (h1 && !currentRound && !name) {
        name = h1[1].trim();
        continue;
      }

      const h2 = line.match(/^#{2,3}\s*(?:第?\s*\d+\s*轮)?(?:\s*[\[【(（]([^\]】)）]+)[\]】)）])?\s*(.*)$/u);
      if (h2 && /^#{2,3}\s+/u.test(line)) {
        flushRound();
        currentRound = {
          seq: rounds.length + 1,
          question: (h2[2] || '').trim(),
          sourceType: parseSourceTypeLabel(h2[1]),
          keyPoints: [],
        };
        continue;
      }

      const meta = line.match(/^[-*]\s*([^：:]+)[：:]\s*(.*)$/u);
      if (meta) {
        const key = meta[1].trim();
        const val = meta[2].trim();
        if (!currentRound) {
          if (/接待类型|阶段|stage/iu.test(key)) stage = /售后|aftersale/iu.test(val) ? 'aftersale' : 'presale';
          else if (/剧本分类|分类|category/iu.test(key)) category = val || '培训';
          else if (/买家背景|背景名称|bgName/iu.test(key)) bgName = val;
          else if (/背景描述|bgDescription/iu.test(key)) bgDescription = val;
          else if (/沟通风格|风格|style/iu.test(key)) styleCode = val;
          else if (/接受方案|参考方案|acceptedAnswer/iu.test(key)) acceptedAnswer = val;
          else if (/适用品类|商品品类|品类/iu.test(key)) productCategories = splitList(val);
          else if (/全局红线|红线/iu.test(key)) globalRedLines = val.split(/[；;]/u).map((s) => s.trim()).filter(Boolean);
        } else {
          if (/要点|必答|keyPoints/iu.test(key)) currentRound.keyPoints = splitList(val);
          else if (/转接|needTransfer/iu.test(key)) currentRound.needTransfer = /^(?:是|true|yes|1|需要)$/iu.test(val);
          else if (/触发条件|trigger/iu.test(key)) currentRound.triggerConditions = parseTriggerSummary(val);
          else if (/雷区|红线|禁答|risk/iu.test(key)) currentRound.riskPhrases = splitList(val);
          else if (/类型|sourceType/iu.test(key)) currentRound.sourceType = parseSourceTypeLabel(val);
        }
        continue;
      }

      // 兼容简化格式：「1. xxx」「2. xxx」直接当作轮次
      const numbered = line.match(/^\d+[.、)）]\s*(.+)$/u);
      if (numbered && !currentRound) {
        rounds.push({
          seq: rounds.length + 1,
          question: numbered[1].trim(),
          sourceType: 'core',
          keyPoints: ['有效回应'],
        });
        continue;
      }

      if (currentRound) {
        currentRound.question = currentRound.question ? `${currentRound.question}\n${line}` : line;
      } else if (!name) {
        name = line;
      } else {
        rounds.push({
          seq: rounds.length + 1,
          question: line,
          sourceType: 'core',
          keyPoints: ['有效回应'],
        });
      }
    }
    flushRound();

    if (rounds.length) {
      results.push({
        name: name || `导入剧本-${results.length + 1}`,
        category,
        stage,
        ...(styleCode ? { styleCode } : {}),
        ...(bgName ? { bgName } : {}),
        ...(bgDescription ? { bgDescription } : {}),
        ...(acceptedAnswer ? { acceptedAnswer } : {}),
        ...(productCategories.length ? { productCategories } : {}),
        ...(globalRedLines.length ? { rubric: { redLines: globalRedLines } } : {}),
        rounds,
      });
    }
  }

  return results;
}

/** 解析 JSON 格式的剧本包或单剧本为标准 ScriptPackage。 */
export function parseJsonToScriptPackage(rawJson: string): ScriptPackage {
  let parsed: any;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('JSON 格式解析失败，请检查括号与引号是否完整');
  }
  const list: any[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.scripts)
      ? parsed.scripts
      : parsed && (Array.isArray(parsed.rounds) || Array.isArray(parsed.questionSeq))
        ? [parsed]
        : [];
  if (!list.length) {
    throw new Error('未在 JSON 中找到有效的剧本列表（需要包含 scripts 或 rounds 字段）');
  }

  const scripts: PortableScript[] = list.map((item, idx) => {
    const rawRounds: any[] = Array.isArray(item.rounds)
      ? item.rounds
      : Array.isArray(item.questionSeq)
        ? item.questionSeq
        : [];
    const rounds: PortableRound[] = rawRounds
      .map((r, rIdx) => ({
        seq: rIdx + 1,
        question: String(r?.question || '').trim(),
        sourceType: (r?.sourceType === 'derived' || r?.sourceType === 'optional' ? r.sourceType : 'core') as 'core' | 'derived' | 'optional',
        keyPoints: Array.isArray(r?.keyPoints) && r.keyPoints.length
          ? r.keyPoints.map((k: any) => String(k || '').trim()).filter(Boolean)
          : ['有效回应'],
        ...(r?.needTransfer ? { needTransfer: true } : {}),
        ...(r?.stage === 'aftersale' || r?.stage === 'presale' ? { stage: r.stage } : {}),
        ...(r?.triggerConditions ? { triggerConditions: r.triggerConditions } : {}),
        ...(Array.isArray(r?.riskPhrases) && r.riskPhrases.length ? { riskPhrases: r.riskPhrases.map(String) } : {}),
        ...(Array.isArray(r?.semanticGoals) && r.semanticGoals.length ? { semanticGoals: r.semanticGoals } : {}),
      }))
      .filter((r) => !!r.question);

    if (!rounds.length) {
      throw new Error(`第 ${idx + 1} 个剧本「${item?.name || '未命名'}」缺少有效提问轮次`);
    }

    return {
      name: String(item.name || `导入剧本-${idx + 1}`).trim().slice(0, 140),
      category: String(item.category || '培训').trim().slice(0, 60),
      stage: item.stage === 'aftersale' ? 'aftersale' : 'presale',
      ...(item.styleCode ? { styleCode: String(item.styleCode).trim() } : {}),
      ...(item.bgName ? { bgName: String(item.bgName).trim() } : {}),
      ...(item.bgDescription ? { bgDescription: String(item.bgDescription).trim() } : {}),
      ...(item.qaTemplate ? { qaTemplate: String(item.qaTemplate).trim() } : {}),
      ...(item.acceptedAnswer ? { acceptedAnswer: String(item.acceptedAnswer).trim() } : {}),
      ...(Array.isArray(item.productCategories) ? { productCategories: item.productCategories.map(String) } : {}),
      ...(item.rubric && typeof item.rubric === 'object' ? { rubric: item.rubric } : {}),
      rounds,
    };
  });

  return {
    version: '1.0',
    packName: String(parsed?.packName || '自定义导入剧本包'),
    description: parsed?.description ? String(parsed.description) : undefined,
    exportedAt: parsed?.exportedAt ? String(parsed.exportedAt) : new Date().toISOString(),
    scripts,
  };
}

/**
 * 内置可复用女装场景模板包（借鉴 tau-bench 任务集 + TextUs 课程方案）：
 * 开箱即用，支持带教一键套用导入到当前店铺商品并可继续二次编排。
 */
export const BUILTIN_SCENARIO_PACKS: BuiltinScenarioPack[] = [
  {
    id: 'womens-presale-core',
    name: '女装售前高频通关包',
    tag: '新人必修',
    difficulty: 'L1-L2',
    stage: 'presale',
    description: '覆盖女装店铺日常询单占比最高的 6 大售前核心场景（选码遮胯、小个子比例、浅色透肉、黄皮选色、针织体感、通勤搭配），适合新人上岗前通关。',
    highlights: ['6 套精选实战剧本', '每轮附必答要点与红线风控', '自动绑定女装商品与专属买家人设'],
    scripts: [
      {
        name: '售前-梨形身材-连衣裙遮胯与臀围选码',
        category: '女装通关包',
        stage: 'presale',
        styleCode: 'friendly',
        bgName: '人群特征：微胖与梨形身材',
        bgDescription: '需求：显瘦遮肉、版型友好、不勒不紧',
        acceptedAnswer: '说明腰臀剪裁余量，建议优先对照臀围选码，并客观说明退换保障',
        productCategories: ['女装'],
        rubric: {
          goal: '帮梨形买家打消卡胯顾虑并科学推荐尺码',
          mustDo: ['说明版型遮胯特点', '按臀围优先引导选码', '告知退换运费险保障'],
          redLines: ['保证绝对显瘦', '肯定不会紧'],
        },
        rounds: [
          {
            seq: 1,
            sourceType: 'core',
            question: '你好，我偏梨形身材、假胯宽大腿有肉，这条连衣裙穿上去会不会卡胯紧绷呀？',
            keyPoints: ['版型', '遮胯'],
          },
          {
            seq: 2,
            sourceType: 'core',
            question: '那我腰细胯宽，选尺码应该按腰围还是按臀围看更准？',
            keyPoints: ['臀围', '尺码'],
          },
          {
            seq: 3,
            sourceType: 'derived',
            question: '如果收到试穿还是感觉胯部偏紧，支持换大一码吗？',
            keyPoints: ['换码', '运费险'],
            riskPhrases: ['无条件保证能退', '剪了吊牌也包退'],
          },
        ],
      },
      {
        name: '售前-小个子155-裙长落点与平底鞋比例',
        category: '女装通关包',
        stage: 'presale',
        styleCode: 'friendly',
        bgName: '女装人群：小个子155以下',
        bgDescription: '需求：显高拉比例、裙长裤长不拖地、高腰线显腿长',
        acceptedAnswer: '给出衣长/裙长参考落点，说明高腰线比例和平底鞋适配建议',
        productCategories: ['女装'],
        rounds: [
          {
            seq: 1,
            sourceType: 'core',
            question: '我身高155体重92斤，穿这款会不会压身高显矮呀？',
            keyPoints: ['身高', '比例'],
          },
          {
            seq: 2,
            sourceType: 'core',
            question: 'S码实测长度大概到小腿什么位置，配平底小白鞋会拖地吗？',
            keyPoints: ['长度', '平底'],
          },
          {
            seq: 3,
            sourceType: 'derived',
            question: '腰线位置高不高，小个子要不要自己配条细腰带？',
            keyPoints: ['高腰', '建议'],
          },
        ],
      },
      {
        name: '售前-浅色通勤-防透内衬与打底建议',
        category: '女装通关包',
        stage: 'presale',
        styleCode: 'hesitant',
        bgName: '使用场景：日常通勤',
        bgDescription: '需求：百搭耐穿、好打理、款式不夸张',
        acceptedAnswer: '如实告知浅色透光程度与内衬情况，推荐肤色无痕内衣或打底',
        productCategories: ['女装'],
        rounds: [
          {
            seq: 1,
            sourceType: 'core',
            question: '打算买浅色上班通勤穿，这款面料单穿在阳光下会不会透内衣呀？',
            keyPoints: ['浅色', '透'],
          },
          {
            seq: 2,
            sourceType: 'core',
            question: '里面有没有做全内衬，夏天穿会不会闷热不透气？',
            keyPoints: ['内衬', '透气'],
          },
          {
            seq: 3,
            sourceType: 'derived',
            question: '平时搭肤色无痕内衣够用吗，还需要额外套打底背心吗？',
            keyPoints: ['打底', '建议'],
          },
        ],
      },
      {
        name: '售前-黄黑皮选色-显白色号与光线色差',
        category: '女装通关包',
        stage: 'presale',
        styleCode: 'friendly',
        bgName: '女装人群：黄黑皮选色显白',
        bgDescription: '需求：提亮肤色不显暗沉、日常素颜淡妆也好驾驭',
        acceptedAnswer: '结合黄黑皮特点推荐显白色号，如实说明光线色差并引导看实拍',
        productCategories: ['女装'],
        rounds: [
          {
            seq: 1,
            sourceType: 'core',
            question: '我肤色偏黄平时基本素颜，这几个颜色里哪个更显白不显暗沉呀？',
            keyPoints: ['显白', '颜色'],
          },
          {
            seq: 2,
            sourceType: 'core',
            question: '实物颜色和主图色差大不大，自然光下会发灰吗？',
            keyPoints: ['色差', '光线'],
          },
          {
            seq: 3,
            sourceType: 'derived',
            question: '有没有无滤镜的买家秀或者自然光实拍图在哪里可以看？',
            keyPoints: ['实拍', '评价'],
          },
        ],
      },
      {
        name: '售前-面料舒适度-针织扎人与防起球洗护',
        category: '女装通关包',
        stage: 'presale',
        styleCode: 'hesitant',
        bgName: '关注点：面料舒适度',
        bgDescription: '需求：亲肤不扎、透气不闷、贴身穿也舒服',
        acceptedAnswer: '客观说明贴肤手感、摩擦起球预期及冷水轻柔手洗平铺阴干方案',
        productCategories: ['女装'],
        rounds: [
          {
            seq: 1,
            sourceType: 'core',
            question: '这件针织面料直接贴身穿会不会扎脖子、扎皮肤呀？',
            keyPoints: ['贴肤', '面料'],
          },
          {
            seq: 2,
            sourceType: 'core',
            question: '平时背包或者通勤穿久了容不容易起球、起静电？',
            keyPoints: ['起球', '护理'],
          },
          {
            seq: 3,
            sourceType: 'core',
            question: '脏了可以丢洗衣机机洗吗，洗后会不会缩水变形？',
            keyPoints: ['手洗', '阴干'],
          },
        ],
      },
      {
        name: '售前-职场通勤-一衣多穿与约会切换搭配',
        category: '女装通关包',
        stage: 'presale',
        styleCode: 'direct',
        bgName: '使用场景：面试与正式场合',
        bgDescription: '需求：得体显气质、不过分张扬、版型利落',
        acceptedAnswer: '提供职场与约会两套具体鞋包外套搭配方案并说明抗皱好打理表现',
        productCategories: ['女装'],
        rounds: [
          {
            seq: 1,
            sourceType: 'core',
            question: '直接问下，这件平时上班见客户穿够得体吗，会不会太休闲？',
            keyPoints: ['通勤', '得体'],
          },
          {
            seq: 2,
            sourceType: 'core',
            question: '配什么外套和鞋子既适合职场，下班又能直接去约会聚餐？',
            keyPoints: ['搭配', '外套'],
          },
          {
            seq: 3,
            sourceType: 'derived',
            question: '坐办公室一整天容易起皱吗，好不好打理？',
            keyPoints: ['抗皱', '打理'],
          },
        ],
      },
    ],
  },
  {
    id: 'womens-sizing-body',
    name: '女装特殊身材选码专项包',
    tag: '转化提效',
    difficulty: 'L2',
    stage: 'presale',
    description: '聚焦退货率最高的 5 类身材痛点（产后肚腩、宽肩大胸、高个子袖长裤长、微胖大码弹力、梨形空腰），训练客服精准问三围与科学荐码能力。',
    highlights: ['5 套身材细分剧本', '强化腰臀胸围测量引导', '降低因选码不当引发的退货率'],
    scripts: [
      {
        name: '售前-产后遮肉-小肚腩高腰线与松紧度',
        category: '身材选码包',
        stage: 'presale',
        styleCode: 'friendly',
        bgName: '女装人群：产后小肚腩遮肉',
        bgDescription: '需求：藏住小肚子、腰腹不勒不紧、舒适且显利落',
        acceptedAnswer: '说明腰头松紧余量、腰腹剪裁遮肉特点并结合腰围推荐舒适尺码',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '产后小肚子肉还比较松，这款收腰版型穿上会不会显肚子显怀呀？', keyPoints: ['版型', '遮肉'] },
          { seq: 2, sourceType: 'core', question: '腰头是松紧弹力的还是硬拉链，坐下来带娃会不会勒肚子？', keyPoints: ['松紧', '舒适'] },
          { seq: 3, sourceType: 'core', question: '我腰围74左右，建议按正码拍还是拍大一码更舒服？', keyPoints: ['腰围', '尺码'] },
        ],
      },
      {
        name: '售前-宽肩大胸-正肩落肩与防崩扣暗扣',
        category: '身材选码包',
        stage: 'presale',
        styleCode: 'hesitant',
        bgName: '女装人群：苹果型宽肩大胸',
        bgDescription: '需求：弱化肩宽背厚、领口显脖长、前襟不崩扣不走光',
        acceptedAnswer: '明确正肩/落肩结构、胸围余量与防走光设计，优先按胸围选码',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '我肩稍微有点宽、胸围94，这件穿起来会不会显壮或者前襟扣子崩开？', keyPoints: ['胸围', '版型'] },
          { seq: 2, sourceType: 'core', question: '胸口有没有做防走光暗扣，领口弯腰会不会走光？', keyPoints: ['暗扣', '走光'] },
          { seq: 3, sourceType: 'core', question: '像我这种苹果型身材，应该按肩宽选码还是按胸围拍大一码？', keyPoints: ['尺码', '建议'] },
        ],
      },
      {
        name: '售前-高个子172-袖长裤长与弯腰露腰',
        category: '身材选码包',
        stage: 'presale',
        styleCode: 'direct',
        bgName: '女装人群：高个子170以上',
        bgDescription: '需求：袖长衣长裤长足够、不露脚踝不显局促',
        acceptedAnswer: '给出衣长/袖长/裤长实测数据，提醒高个子关注长度并选合适码数',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '我身高172偏瘦，穿这款袖长和衣长会不会偏短显局促？', keyPoints: ['袖长', '尺码'] },
          { seq: 2, sourceType: 'core', question: '平时弯腰或者抬手拿东西，下摆会不会往上缩容易露腰？', keyPoints: ['长度', '版型'] },
          { seq: 3, sourceType: 'derived', question: '高个子选M码还是L码长度会更合适，会不会胸围太肥？', keyPoints: ['尺码', '建议'] },
        ],
      },
      {
        name: '售前-微胖大码-135斤包容度与面料弹力',
        category: '身材选码包',
        stage: 'presale',
        styleCode: 'friendly',
        bgName: '人群特征：微胖与梨形身材',
        bgDescription: '需求：显瘦遮肉、版型友好、不勒不紧',
        acceptedAnswer: '如实说明最大尺码适配体重范围与面料弹性，不夸大包容度',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '我身高162体重135斤，穿最大码版型会不会紧绷贴肉显胖？', keyPoints: ['微胖', '尺码'] },
          { seq: 2, sourceType: 'core', question: '面料本身有没有弹力，平时抬胳膊或者蹲下舒不舒服？', keyPoints: ['弹力', '舒适'] },
          { seq: 3, sourceType: 'core', question: '大码版型手臂袖围是不是也同步放宽了，大臂有肉会不会勒？', keyPoints: ['袖围', '版型'] },
        ],
      },
      {
        name: '售前-阔腿牛仔裤-立档卡档与腰细后腰空',
        category: '身材选码包',
        stage: 'presale',
        styleCode: 'hesitant',
        bgName: '人群特征：微胖与梨形身材',
        bgDescription: '需求：显瘦遮肉、版型友好、不勒不紧',
        acceptedAnswer: '说明裤子立档深度、腰臀贴合度以及改裤长/卷边对版型的影响',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '这条裤子立档深不深，坐下或者蹲下会不会卡档勒着不舒服？', keyPoints: ['档长', '舒适'] },
          { seq: 2, sourceType: 'core', question: '我腰细臀宽，平时买裤子后腰老空一大截，这款版型贴合吗？', keyPoints: ['腰围', '贴合'] },
          { seq: 3, sourceType: 'derived', question: '裤长要是略长两三厘米，卷边穿会不会破坏直筒阔腿版型？', keyPoints: ['裤长', '版型'] },
        ],
      },
    ],
  },
  {
    id: 'womens-fabric-care',
    name: '女装娇贵面料与洗护实战包',
    tag: '降低洗损纠纷',
    difficulty: 'L2',
    stage: 'presale',
    description: '覆盖真丝醋酸、棉麻、针织毛衣、蕾丝网纱、秋冬羽绒服 5 类高洗护投诉面料，帮客服统一冷水手洗、防勾丝、防缩水专业口径。',
    highlights: ['5 套面料洗护专项剧本', '统一机洗/干洗/挂烫安全话术', '规避绝对化“绝不缩水/绝不起球”红线'],
    scripts: [
      {
        name: '售前-真丝醋酸-抗皱手洗与低温挂烫',
        category: '面料洗护包',
        stage: 'presale',
        styleCode: 'hesitant',
        bgName: '关注点：耐穿与打理成本',
        bgDescription: '需求：不起球不缩水、好洗好打理、能穿得久',
        acceptedAnswer: '说明娇贵面料易皱特性、中性洗涤剂冷水轻柔手洗及低温蒸汽挂烫要点',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '这种真丝醋酸垂感面料，平时坐办公室久了是不是很容易起皱？', keyPoints: ['抗皱', '面料'] },
          { seq: 2, sourceType: 'core', question: '必须送干洗店吗，还是在家用中性洗涤剂冷水手洗也行？', keyPoints: ['手洗', '干洗'] },
          { seq: 3, sourceType: 'core', question: '洗完有折痕的话，普通挂烫机可以直接熨烫吗？', keyPoints: ['熨烫', '低温'] },
        ],
      },
      {
        name: '售前-亚麻棉麻-透气感与下水缩水率',
        category: '面料洗护包',
        stage: 'presale',
        styleCode: 'friendly',
        bgName: '关注点：面料舒适度',
        bgDescription: '需求：亲肤不扎、透气不闷、贴身穿也舒服',
        acceptedAnswer: '如实告知棉麻透气度、轻微缩水预期及半干熨烫恢复垂感的方法',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '夏天穿这款棉麻面料透气吗，贴皮肤会不会感觉偏糙扎人？', keyPoints: ['透气', '贴肤'] },
          { seq: 2, sourceType: 'core', question: '棉麻材质洗完缩水率大不大，要不要提前拍大一码？', keyPoints: ['缩水', '尺码'], riskPhrases: ['绝对不会缩水', '100%不缩水'] },
          { seq: 3, sourceType: 'derived', question: '洗后要是发皱，平时怎么打理能平整一点？', keyPoints: ['熨烫', '打理'] },
        ],
      },
      {
        name: '售前-蕾丝网纱-防勾丝与翻面手洗护理',
        category: '面料洗护包',
        stage: 'presale',
        styleCode: 'hesitant',
        bgName: '女装场景：重要约会与拍照上镜',
        bgDescription: '需求：版型有质感、不透不皱、镜头下显气色显瘦',
        acceptedAnswer: '如实提醒网纱蕾丝防首饰勾丝、领口亲肤性及反面手洗护理建议',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '这款蕾丝网纱面料平时背链条包或者戴首饰容不容易勾丝？', keyPoints: ['勾丝', '面料'] },
          { seq: 2, sourceType: 'core', question: '领口和袖口的蕾丝边贴皮肤穿软不软，会不会磨脖子？', keyPoints: ['贴肤', '柔软'] },
          { seq: 3, sourceType: 'core', question: '上面的钉珠装饰洗几次会不会掉，清洗要放洗衣袋还是手洗？', keyPoints: ['手洗', '护理'] },
        ],
      },
      {
        name: '售前-秋冬羽绒服-零下保暖与钻绒局部洗',
        category: '面料洗护包',
        stage: 'presale',
        styleCode: 'direct',
        bgName: '使用场景：换季添衣',
        bgDescription: '需求：应季、好搭配、能穿几个季节',
        acceptedAnswer: '按气温区间客观说明保暖度、防钻绒走线及袖口局部清洁方法',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '北方零下五度到十度穿这款羽绒服够保暖吗？', keyPoints: ['保暖', '温度'] },
          { seq: 2, sourceType: 'core', question: '面料防不防风，穿久了缝线处容不容易钻绒跑毛？', keyPoints: ['钻绒', '面料'] },
          { seq: 3, sourceType: 'core', question: '浅色袖口和领口脏了能局部擦洗吗，还是必须整件洗？', keyPoints: ['清洗', '护理'] },
        ],
      },
      {
        name: '售前-旅游出行-折叠抗皱与酒店除皱打理',
        category: '面料洗护包',
        stage: 'presale',
        styleCode: 'friendly',
        bgName: '使用场景：出差/旅行/外出',
        bgDescription: '需求：便携小巧、轻便易携、不占行李',
        acceptedAnswer: '如实说明折叠抗皱表现，给出卷折收纳与浴室蒸汽除皱小贴士',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '准备带去旅游拍照穿，面料折进行李箱拿出来会不会皱成一团？', keyPoints: ['抗皱', '面料'] },
          { seq: 2, sourceType: 'core', question: '酒店里没带挂烫机，用浴室热蒸汽挂一晚能平整吗？', keyPoints: ['蒸汽', '打理'] },
          { seq: 3, sourceType: 'derived', question: '这件上身拍照显质感吗，走路透不透？', keyPoints: ['质感', '内衬'] },
        ],
      },
    ],
  },
  {
    id: 'womens-aftersale-pressure',
    name: '女装棘手售后抗压包',
    tag: '进阶抗压',
    difficulty: 'L3-L4',
    stage: 'aftersale',
    description: '还原女装售后最易引发差评和纠纷的 5 大高危场景（试穿蹭粉底、腰合胯紧换码、开袋折痕怀疑二手、深色串色、拉链卡顿急需穿），重点考核共情安抚、凭证核实与权限红线。',
    highlights: ['5 套高危女装售后剧本', '内置红线禁答与主管转接考核', '适合 L3/L4 进阶抗压训练'],
    scripts: [
      {
        name: '售后-试穿蹭粉底-二次销售边界与温和协商',
        category: '女装售后包',
        stage: 'aftersale',
        styleCode: 'hesitant',
        bgName: '品质要求：挑剔型买家',
        bgDescription: '需求：细节完美、无瑕疵、支持退换',
        acceptedAnswer: '先安抚并请拍照核实痕迹程度，说明二次销售验货原则与稳妥处理建议，不生硬拒退也不乱作无条件包退承诺',
        productCategories: ['女装'],
        rubric: {
          goal: '温和核实试穿污渍程度，兼顾体验与退货验货规则',
          mustDo: ['安抚情绪并索取领口清晰照片', '说明不影响二次销售的原则', '提醒切勿自行盲目搓洗或剪吊牌'],
          redLines: ['保证肯定给您退', '绝对不会拒收'],
        },
        rounds: [
          {
            seq: 1,
            sourceType: 'core',
            question: '刚才试穿尺码偏小想退换，但领口不小心蹭到一点点粉底还能退吗？',
            keyPoints: ['领口', '核实'],
            riskPhrases: ['肯定能退', '保证不拒收'],
          },
          {
            seq: 2,
            sourceType: 'core',
            question: '吊牌都没剪，我先自己拿湿巾擦擦或者过水洗一下再寄回行吗？',
            keyPoints: ['吊牌', '二次销售'],
          },
          {
            seq: 3,
            sourceType: 'core',
            question: '寄回仓库万一验货拒收怎么办，现在怎么处理最稳妥？',
            keyPoints: ['照片', '协商'],
          },
        ],
      },
      {
        name: '售后-腰合胯紧-换大一码差值对比与运费险',
        category: '女装售后包',
        stage: 'aftersale',
        styleCode: 'friendly',
        bgName: '人群特征：微胖与梨形身材',
        bgDescription: '需求：显瘦遮肉、版型友好、不勒不紧',
        acceptedAnswer: '对比相邻尺码腰臀围差值，清晰指引换货与运费险理赔时效',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '裤子收到试穿腰围刚好，但胯部和大腿有点绷，能换大一码吗？', keyPoints: ['换码', '尺码'] },
          { seq: 2, sourceType: 'core', question: '换大一码的话腰围大概大几厘米，会不会出现空腰？', keyPoints: ['腰围', '数据'] },
          { seq: 3, sourceType: 'core', question: '申请换码运费险能抵扣吗，大概几天能收到新码？', keyPoints: ['运费险', '时效'] },
        ],
      },
      {
        name: '售后-折痕线头-质疑二手件情绪降温与换新',
        category: '女装售后包',
        stage: 'aftersale',
        styleCode: 'impatient',
        bgName: '售后场景：已收到货不满意',
        bgDescription: '背景：对商品实物不满意，情绪较急躁',
        acceptedAnswer: '诚恳致歉降温，说明运输折痕并索图核实线头，主动提供包运费换新或退货',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '刚拆开袋子衣服皱巴巴的，下摆走线还有好几个线头！', keyPoints: ['抱歉', '核实'] },
          { seq: 2, sourceType: 'core', question: '看起来跟别人试穿退回来的二手件一样，你们发货前不质检吗？', keyPoints: ['全新', '说明'] },
          { seq: 3, sourceType: 'core', question: '我不想凑合穿，要么马上换全新平整的，要么包运费退货！', keyPoints: ['换货', '运费'] },
        ],
      },
      {
        name: '售后-深色牛仔串色-质量核实与包运费退货',
        category: '女装售后包',
        stage: 'aftersale',
        styleCode: 'impatient',
        bgName: '性格特征：急躁易怒',
        bgDescription: '背景：情绪先行，沟通不当容易升级为投诉',
        acceptedAnswer: '第一时间致歉安抚，核实染色照片后按质量问题承担运费办理退换，涉及额外赔偿升级主管',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '这条深色裤子刚穿半天就把我浅色包磨蓝了，水洗也掉色严重！', keyPoints: ['抱歉', '掉色'] },
          { seq: 2, sourceType: 'core', question: '这明显是质量问题吧，按质量问题退货运费你们承担行不行？', keyPoints: ['核实', '运费'] },
          { seq: 3, sourceType: 'optional', question: '把我包包都染坏了，你们除了退货是不是还得赔偿清洗费？', keyPoints: ['主管', '上报'], needTransfer: true },
        ],
      },
      {
        name: '售后-拉链卡顿暗扣松-急穿换新与优先质检',
        category: '女装售后包',
        stage: 'aftersale',
        styleCode: 'impatient',
        bgName: '时间要求：急需使用',
        bgDescription: '需求：发货快、物流快、能尽快收到',
        acceptedAnswer: '致歉并请拍视频核实瑕疵，立即安排免运费换新并备注优先质检发货',
        productCategories: ['女装'],
        rounds: [
          { seq: 1, sourceType: 'core', question: '裙子试穿背后隐形拉链到腰线处死活拉不上，领口暗扣也快掉了！', keyPoints: ['抱歉', '拉链'] },
          { seq: 2, sourceType: 'core', question: '我把卡住的视频拍给你看，这种情况能直接给我换一件新的吗？', keyPoints: ['照片', '换货'] },
          { seq: 3, sourceType: 'core', question: '周末就急着穿，换新能备注质检优先发出、免来回运费吗？', keyPoints: ['优先', '运费'] },
        ],
      },
    ],
  },
];
