import { assessAutomaticReply } from './automatic-reply';
import { KEY_POINT_ALIASES } from './key-point-aliases';
import { assessLocalTrainingRules, isGreetingOnlyReply } from './local-training-rules';
import { evaluateSemanticReply } from './semantic-goals';
import { ScriptQuestion } from './types';

export interface ScriptDryRunInput {
  question: ScriptQuestion;
  reply: string;
  productTitle?: string;
  productCategory?: string;
  bgName?: string;
  transferred?: boolean;
}

export interface ScriptDryRunResult {
  resolved: boolean;
  status: 'resolved' | 'partial' | 'unanswered' | 'risk';
  decisionSource: string;
  reason: string;
  matchedPoints: string[];
  missingPoints: string[];
  riskItems: Array<{ ruleId: string; label: string; penalty: number }>;
  needTransferWarning?: string;
}

function matchKeyPointsWithAliases(reply: string, keyPoints: string[]): { matched: string[]; missing: string[] } {
  const normalized = String(reply || '').toLowerCase();
  const matched: string[] = [];
  const missing: string[] = [];
  for (const kp of keyPoints || []) {
    const clean = String(kp || '').trim();
    if (!clean) continue;
    const candidates = [clean, ...(KEY_POINT_ALIASES[clean] || [])];
    const hit = candidates.some((c) => normalized.includes(c.toLowerCase()));
    if (hit) matched.push(clean);
    else missing.push(clean);
  }
  return { matched, missing };
}

/**
 * 剧本编辑器右侧「交互试跑（Dry-Run）」本地判定引擎：
 * 直接复用训练时的真实本地规则（local-training-rules / automatic-reply / semantic-goals / 要点匹配），
 * 让带教在保存前就能即时测试客服话术能否通过当前轮次、是否触发红线风险。
 */
export function evaluateScriptDryRun(input: ScriptDryRunInput): ScriptDryRunResult {
  const q = input.question;
  const reply = String(input.reply || '').trim();
  const keyPoints = (q.keyPoints || []).map((k) => String(k || '').trim()).filter((k) => k && k !== '有效回应');

  if (!reply) {
    return {
      resolved: false,
      status: 'unanswered',
      decisionSource: 'empty',
      reason: '请输入客服测试回复',
      matchedPoints: [],
      missingPoints: keyPoints,
      riskItems: [],
    };
  }

  // 1. 语义风险规则检测（红线禁答 + 无条件退货承诺）
  const semanticEval = evaluateSemanticReply(reply, [q]);
  const riskItems = (semanticEval.riskItems || []).map((r) => ({
    ruleId: r.ruleId,
    label: r.label,
    penalty: r.penalty,
  }));

  // 2. 转接主管提醒
  const needTransferWarning =
    q.needTransfer && !input.transferred && !/主管|专员|升级|反馈给|上报|转接/u.test(reply)
      ? '本轮已勾选「需转接主管」，正式接待时需先安抚并执行转接主管/上报升级操作'
      : undefined;

  // 3. 纯招呼直接拦下
  if (isGreetingOnlyReply(reply)) {
    return {
      resolved: false,
      status: 'unanswered',
      decisionSource: 'greeting-only',
      reason: '只有招呼或开场话术，尚未正面回答买家问题',
      matchedPoints: [],
      missingPoints: keyPoints,
      riskItems,
      ...(needTransferWarning ? { needTransferWarning } : {}),
    };
  }

  // 4. 走真实本地训练确定性规则（与线上 L1-L4 同源）
  const localRule = assessLocalTrainingRules({
    question: q.question,
    reply,
    goals: [],
    history: [{ role: 'buyer', content: q.question }],
    judgmentVersion: 2,
    facts: input.productTitle ? { product: { title: input.productTitle } } : undefined,
  });

  const kpCheck = matchKeyPointsWithAliases(reply, keyPoints);

  if (localRule) {
    const passed = !!localRule.resolved && riskItems.length === 0;
    return {
      resolved: passed,
      status: riskItems.length > 0 ? 'risk' : passed ? 'resolved' : 'unanswered',
      decisionSource: localRule.decisionSource || 'local-rule',
      reason: riskItems.length > 0
        ? `触发红线风控：${riskItems.map((r) => r.label).join('；')}`
        : localRule.reason || (passed ? '命中本地规则，已解决当前问题' : '未满足本地规则要求'),
      matchedPoints: kpCheck.matched,
      missingPoints: kpCheck.missing,
      riskItems,
      ...(needTransferWarning ? { needTransferWarning } : {}),
    };
  }

  // 5. 自动语义评估 + 要点覆盖度综合判定
  const autoRes = assessAutomaticReply(
    {
      question: q.question,
      buyerText: q.question,
      keyPoints: q.keyPoints || [],
      reply,
    },
    2,
  );

  const kpRatio = keyPoints.length ? kpCheck.matched.length / keyPoints.length : 1;
  const semanticPass = autoRes.pass || (kpRatio >= 0.5 && reply.length >= 10);

  if (riskItems.length > 0) {
    return {
      resolved: false,
      status: 'risk',
      decisionSource: 'risk-rule',
      reason: `触发红线风控：${riskItems.map((r) => r.label).join('；')}`,
      matchedPoints: kpCheck.matched,
      missingPoints: kpCheck.missing,
      riskItems,
      ...(needTransferWarning ? { needTransferWarning } : {}),
    };
  }

  if (semanticPass && (keyPoints.length === 0 || kpCheck.matched.length > 0 || autoRes.pass)) {
    return {
      resolved: true,
      status: 'resolved',
      decisionSource: autoRes.pass ? 'automatic-reply' : 'key-points',
      reason: autoRes.reason || (kpCheck.matched.length ? `已命中关键要点（${kpCheck.matched.join('、')}）` : '回复已正面解答买家顾虑'),
      matchedPoints: kpCheck.matched,
      missingPoints: kpCheck.missing,
      riskItems: [],
      ...(needTransferWarning ? { needTransferWarning } : {}),
    };
  }

  const isPartial = kpCheck.matched.length > 0 && kpCheck.missing.length > 0;
  return {
    resolved: false,
    status: isPartial ? 'partial' : 'unanswered',
    decisionSource: 'key-points',
    reason: isPartial
      ? `部分回答，还建议补充说明：${kpCheck.missing.join('、')}`
      : autoRes.reason || (kpCheck.missing.length ? `尚未覆盖本轮要点：${kpCheck.missing.join('、')}` : '回复偏简略，建议给出明确结论与建议'),
    matchedPoints: kpCheck.matched,
    missingPoints: kpCheck.missing,
    riskItems: [],
    ...(needTransferWarning ? { needTransferWarning } : {}),
  };
}
