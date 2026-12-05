import {
  Deduction,
  ScoreMessage,
  SessionScore,
  SessionScoreInput,
  SystemParams,
  ScriptQuestion,
} from './types';
import { computeResponseRounds } from './response-rounds';

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * 子项满分 = 维度权重 × 子项占比（占比基数为方案默认值）。
 *
 * 分值的唯一数据源是 `DEFAULT_PARAMS.weights`（types.ts）。子项原本在这里再硬编码一遍
 * 15/15/10、3/3/5/4，等于维护了第二套分值：管理员把 response 从 40 调到 50 时，
 * 子项仍然是 15/15/10（上限只有 40），维度永远拿不满，分数与权重脱钩。
 * 改成按占比缩放后，默认权重下数值与原先完全一致，调整权重时也不会失真。
 */
const scaleSubScore = (dimensionFull: number, subScore: number, baseFull: number): number =>
  (dimensionFull * subScore) / baseFull;

function containsAny(text: string, words: string[]): boolean {
  if (!text) return false;
  return words.some((w) => w && text.includes(w));
}

/**
 * 维度一：响应时效（默认 40 分）。
 *
 * 指标口径按抖店官方原文改造（见 domain/response-rounds.ts）：
 * 平均响应 = Σ轮次回复时长 ÷ 轮次总数，未回复的轮次记 600 秒；
 * 首次响应 15 分、3 分钟回复率 10 分的计分规则保持不动。
 */
function scoreResponse(
  messages: ScoreMessage[],
  questions: ScriptQuestion[],
  params: SystemParams,
  skippedQuestionSeqs: number[] = [],
  buyerLeftAfterSingleQuestion = false
): { score: number; metrics: SessionScore['metrics']; deductions: Deduction[] } {
  const deductions: Deduction[] = [];
  const rounds = computeResponseRounds(messages, questions, params, skippedQuestionSeqs, {
    buyerLeftAfterSingleQuestion,
    responseTimingVersion: params.responseTimingVersion,
  });
  const firstResponseSec = rounds.firstResponseSec;
  const avgResponseSec = rounds.avgResponseSec;
  const timeoutCount = rounds.timeoutCount;

  // 子项满分随 weights.response 缩放（默认 40 → 15/15/10）
  const responseFull = params.weights.response;
  const firstFull = scaleSubScore(responseFull, 15, 40);
  const avgFull = scaleSubScore(responseFull, 15, 40);
  const rateFull = scaleSubScore(responseFull, 10, 40);

  // 首次响应：≤ 上限满分，每超 10 秒扣 2 分
  let firstPart = firstFull;
  if (firstResponseSec !== null) {
    const over = Math.max(0, firstResponseSec - params.firstResponseLimitSec);
    firstPart = Math.max(0, firstFull - 2 * Math.ceil(over / 10));
    if (over > 0) deductions.push({ dimension: 'response', reason: `首次响应 ${Math.round(firstResponseSec)} 秒，超出上限 ${params.firstResponseLimitSec} 秒`, points: round1(firstFull - firstPart) });
  } else {
    deductions.push({ dimension: 'response', reason: '本次接待无客服回复记录', points: round1(firstFull) });
    firstPart = 0;
  }

  // 平均响应：每超 15 秒扣 2 分
  let avgPart = avgFull;
  if (avgResponseSec !== null) {
    const over = Math.max(0, avgResponseSec - params.avgResponseLimitSec);
    avgPart = Math.max(0, avgFull - 2 * Math.ceil(over / 15));
    if (over > 0) deductions.push({ dimension: 'response', reason: `平均响应 ${Math.round(avgResponseSec)} 秒，超出上限 ${params.avgResponseLimitSec} 秒`, points: round1(avgFull - avgPart) });
  } else {
    avgPart = 0;
  }

  // 3 分钟回复率：低于下限每 5 个百分点扣 2 分
  const replyRatePct = rounds.replyRatePct;
  let ratePart = rateFull;
  if (replyRatePct < params.replyRateLimitPct) {
    const gap = params.replyRateLimitPct - replyRatePct;
    ratePart = Math.max(0, rateFull - 2 * Math.ceil(gap / 5));
    deductions.push({ dimension: 'response', reason: `3 分钟回复率 ${round1(replyRatePct)}%，低于下限 ${params.replyRateLimitPct}%`, points: round1(rateFull - ratePart) });
  }

  // 未回复的轮次按官方口径记 600 秒，单独说明一句，避免客服看不懂平均响应为什么被拉高
  const unanswered = rounds.totalRounds - rounds.answeredRounds;
  if (unanswered > 0) {
    deductions.push({
      dimension: 'response',
      reason: `${unanswered} 个轮次没有有效回复，按官方口径每轮记 600 秒（轮次总数 ${rounds.totalRounds}）`,
      points: 0,
    });
  }

  let score = firstPart + avgPart + ratePart;
  if (timeoutCount > 0) {
    const penalty = timeoutCount * params.timeoutPenalty;
    const before = score;
    score = Math.max(0, score - penalty);
    deductions.push({ dimension: 'response', reason: `超时未回复 ${timeoutCount} 次，每次扣 ${params.timeoutPenalty} 分`, points: before - score });
  }

  return {
    score: round1(score),
    metrics: {
      firstResponseSec: firstResponseSec === null ? null : Math.round(firstResponseSec),
      avgResponseSec: avgResponseSec === null ? null : Math.round(avgResponseSec),
      replyRatePct: round1(replyRatePct),
      timeoutCount,
      solvedCount: 0,
      questionCount: 0,
    },
    deductions,
  };
}

/** 维度二：问题解决率（默认 35 分）。 */
function scoreSolving(input: SessionScoreInput): { score: number; solvedCount: number; questionCount: number; deductions: Deduction[] } {
  const { questions, messages, params } = input;
  const deductions: Deduction[] = [];
  const skipped = new Set(input.skippedQuestionSeqs || []);
  // 没有自然触发、被运行时主动跳过的问题不参与解决率分母。
  const activeQuestions = questions.filter((question) => !skipped.has(question.seq));
  const total = activeQuestions.length;
  if (!total) return { score: params.weights.solving, solvedCount: 0, questionCount: 0, deductions };

  const perQuestion = params.weights.solving / total;
  const transferred = new Set(input.transferredQuestionSeqs || []);
  let score = 0;
  let solvedCount = 0;

  for (const q of activeQuestions) {
    const pendingResponse = messages.some((message) => message.sender === 'agent' && message.questionSeq === q.seq && message.pendingVerification);
    if (q.needTransfer && transferred.has(q.seq)) {
      score += perQuestion;
      solvedCount += 1;
      continue;
    }
    const semanticOnly = messages.some((message) => message.questionSeq === q.seq && message.semanticOnly);
    if (semanticOnly || q.automaticEvaluation) {
      const roundReplies = messages.filter((message) =>
        message.sender === 'agent' && message.questionSeq === q.seq && (!semanticOnly || message.semanticOnly));
      // 放宽口径（B-04）：signal='relaxed' 与 stance/key-point 一样代表本轮已解决，
      // 必须计入 solved，否则「判定通过」与「计分扣分」不一致（放宽链在计分端断裂）。
      const RESOLVED_SIGNALS: string[] = ['stance', 'key-point', 'relaxed'];
      const explicitlyResolved = roundReplies.some((message) => RESOLVED_SIGNALS.includes(message.judgeSignal ?? ''));
      // 合理计分优化：真实客服沟通中存在委婉或略模棱两可的正常回应（signal='hedge' 或 replyStatus='partial'）。
      // 只要不是敷衍(perfunctory)、不是答非所问(off-topic)、不是违背商品事实(unsupported)、也不是待核实(pendingVerification)，
      // 不再因为“模型未判定完全解决”而直接扣解决分。
      const ambiguousOrPartialResolved = roundReplies.some((message) =>
        !message.pendingVerification &&
        message.replyStatus !== 'unsupported' &&
        (message.judgeSignal === 'hedge' || message.replyStatus === 'partial'));
      const resolved = explicitlyResolved || ambiguousOrPartialResolved;
      const factor = resolved ? 1 : pendingResponse ? 0.5 : 0;
      score += perQuestion * factor;
      if (resolved) solvedCount += 1;
      else {
        const hasPerfunctory = roundReplies.some((message) => message.judgeSignal === 'perfunctory');
        const hasUnsupportedOrOffTopic = roundReplies.some((message) =>
          message.replyStatus === 'unsupported' || message.judgeSignal === 'off-topic');
        const reason = pendingResponse
          ? `第 ${q.seq} 轮已回应并待核实，给予部分分`
          : !roundReplies.length
            ? `第 ${q.seq} 轮未回复`
            : hasPerfunctory
              ? `第 ${q.seq} 轮回复敷衍，未有效解决`
              : hasUnsupportedOrOffTopic
                ? `第 ${q.seq} 轮答非所问或与商品信息不符`
                : `第 ${q.seq} 轮尚未确认解决`;
        deductions.push({ dimension: 'solving', reason, points: round1(perQuestion * (1 - factor)), questionSeq: q.seq });
      }
      continue;
    }
    if (q.semanticGoals?.length) {
      const requiredPoints = q.semanticGoals.flatMap((goal) => goal.requiredPoints || []);
      const covered = new Set<string>();
      for (const message of messages) {
        if (message.sender !== 'agent') continue;
        for (const match of message.goalMatches || []) {
          if (q.semanticGoals.some((goal) => goal.id === match.goalId)) {
            match.pointIds.forEach((id) => covered.add(`${match.goalId}:${id}`));
          }
        }
      }
      const goalPointCount = new Set(q.semanticGoals.flatMap((goal) => goal.requiredPoints.map((point) => `${goal.id}:${point.id}`))).size;
      const coveredCount = Math.min(goalPointCount, covered.size);
      const ratio = goalPointCount ? coveredCount / goalPointCount : 0;
      const gained = perQuestion * Math.max(ratio, pendingResponse ? 0.5 : 0);
      score += gained;
      if (ratio === 1) solvedCount += 1;
      else {
        deductions.push({
          dimension: 'solving',
          reason: `第 ${q.seq} 轮语义目标覆盖 ${coveredCount}/${goalPointCount} 个子要点（${Math.round(ratio * 100)}%）${pendingResponse ? '，合理核实给予部分分' : ''}`,
          points: round1(perQuestion - gained),
          questionSeq: q.seq,
        });
      }
      continue;
    }
    const hits = new Set<string>();
    for (const m of messages) {
      if (m.sender !== 'agent') continue;
      if (m.questionSeq !== q.seq) continue;
      (m.hitPoints || []).forEach((h) => hits.add(h));
    }
    const required = q.keyPoints.length || 1;
    const ratio = Math.min(1, hits.size / required);
    let factor = 0;
    if (ratio >= 0.8) factor = 1;
    else if (ratio >= 0.4) factor = 0.6;
    if (pendingResponse) factor = Math.max(factor, 0.5);
    const gained = perQuestion * factor;
    score += gained;
    if (factor === 1) solvedCount += 1;
    else {
      deductions.push({
        dimension: 'solving',
        reason: `第 ${q.seq} 轮问题要点命中 ${hits.size}/${required}（命中率 ${Math.round(ratio * 100)}%），判定为${factor === 0.6 ? '部分解决' : '未解决'}`,
        points: round1(perQuestion - gained),
        questionSeq: q.seq,
      });
    }
  }
  return { score: round1(score), solvedCount, questionCount: total, deductions };
}

/** 维度三：话术规范（默认 15 分）。 */
function scoreWording(messages: ScoreMessage[], params: SystemParams): { score: number; deductions: Deduction[] } {
  const deductions: Deduction[] = [];
  const agentMessages = messages.filter((m) => m.sender === 'agent');
  // 子项满分随 weights.wording 缩放（默认 15 → 3/3/5/4）
  const wordingFull = params.weights.wording;
  const greetingFull = scaleSubScore(wordingFull, 3, 15);
  const closingFull = scaleSubScore(wordingFull, 3, 15);
  const forbiddenFull = scaleSubScore(wordingFull, 5, 15);
  const repeatFull = scaleSubScore(wordingFull, 4, 15);
  if (!agentMessages.length) {
    return { score: 0, deductions: [{ dimension: 'wording', reason: '无客服回复，话术规范不得分', points: wordingFull }] };
  }

  let score = 0;
  const first = agentMessages[0].content || '';
  if (containsAny(first, params.greetingWords)) score += greetingFull;
  else deductions.push({ dimension: 'wording', reason: '开场缺少问候语', points: greetingFull });

  const last = agentMessages[agentMessages.length - 1];
  const naturalClosing = last.judgeSignal === 'closing' &&
    /(?:感谢|谢谢)(?:您(?:的)?)?咨询|祝(?:您)?购物愉快/u.test(last.content || '');
  if (containsAny(last.content || '', params.closingWords) || naturalClosing) score += closingFull;
  else deductions.push({ dimension: 'wording', reason: '结束缺少收尾用语', points: closingFull });

  const banned = agentMessages.find((m) => containsAny(m.content || '', params.forbiddenWords));
  if (banned) deductions.push({ dimension: 'wording', reason: `出现禁用词：${banned.content.slice(0, 20)}`, points: forbiddenFull });
  else score += forbiddenFull;

  let repeated = false;
  let streak = 1;
  for (let i = 1; i < agentMessages.length; i += 1) {
    if ((agentMessages[i].content || '').trim() === (agentMessages[i - 1].content || '').trim() && agentMessages[i].content) {
      streak += 1;
      if (streak >= 3) repeated = true;
    } else {
      streak = 1;
    }
  }
  if (repeated) deductions.push({ dimension: 'wording', reason: '存在同一话术连续发送 3 次以上', points: repeatFull });
  else score += repeatFull;

  // 敷衍回复扣分（客户 2026-10-11 口径：敷衍只扣分、不追问，直接推进）。每条扣 2 分，扣到 0 为止。
  const perfunctoryCount = agentMessages.filter((m) => m.judgeSignal === 'perfunctory').length;
  if (perfunctoryCount > 0) {
    const penalty = perfunctoryCount * 2;
    const applied = Math.min(score, penalty);
    deductions.push({ dimension: 'wording', reason: `敷衍回复 ${perfunctoryCount} 次（纯语气词/过短/复读），每次扣 2 分`, points: applied });
    score -= applied;
  }

  return { score, deductions };
}

/** 维度四：情绪安抚（默认 10 分）。 */
function scoreEmotion(input: SessionScoreInput): { score: number; deductions: Deduction[] } {
  const { params } = input;
  const deductions: Deduction[] = [];
  const full = params.weights.emotion;
  if (!input.hasEmotionScenario) {
    return { score: params.emotionNeutralFullScore ? full : 0, deductions: [] };
  }
  const v = input.emotionFinal;
  let score: number;
  if (v < 30) score = full;
  else if (v < 60) score = round1(full * 0.7);
  else if (v < 80) score = round1(full * 0.4);
  else score = 0;
  if (score < full) {
    deductions.push({ dimension: 'emotion', reason: `会话结束时买家情绪值为 ${v}`, points: round1(full - score) });
  }
  return { score, deductions };
}

/** 计算单个会话的四维得分。 */
export function scoreSession(input: SessionScoreInput): SessionScore {
  const { params } = input;
  const response = scoreResponse(
    input.messages,
    input.questions,
    params,
    input.skippedQuestionSeqs || [],
    !!input.buyerLeftAfterSingleQuestion,
  );
  const solving = scoreSolving(input);
  const wording = scoreWording(input.messages, params);
  const emotion = scoreEmotion(input);

  const baseTotal = round1(response.score + solving.score + wording.score + emotion.score);
  let remainingRiskBudget = baseTotal;
  const riskDeductions: Deduction[] = [];
  for (const item of input.messages.filter((message) => message.sender === 'agent').flatMap((message) => message.riskItems || [])) {
    const points = Math.min(remainingRiskBudget, Math.max(0, item.penalty));
    if (!points) continue;
    remainingRiskBudget -= points;
    riskDeductions.push({
      dimension: 'risk',
      reason: `业务风险：${item.label}`,
      points: round1(points),
    });
  }
  const riskScore = round1(baseTotal - remainingRiskBudget);
  const total = round1(baseTotal - riskScore);
  return {
    responseScore: response.score,
    solvingScore: solving.score,
    wordingScore: wording.score,
    emotionScore: emotion.score,
    riskScore,
    total,
    deductions: [...response.deductions, ...solving.deductions, ...wording.deductions, ...emotion.deductions, ...riskDeductions],
    metrics: {
      ...response.metrics,
      solvedCount: solving.solvedCount,
      questionCount: solving.questionCount,
    },
  };
}

/** 接待任务总分：按会话问题轮数加权平均。 */
export function scoreAttempt(
  sessions: { score: number; questionCount: number }[]
): { total: number; conclusion: 'pass' | 'fail' } {
  if (!sessions.length) return { total: 0, conclusion: 'fail' };
  const weights = sessions.map((s) => Math.max(1, s.questionCount || 1));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const total = sessions.reduce((acc, s, i) => acc + s.score * weights[i], 0) / totalWeight;
  return { total: Math.round(total * 10) / 10, conclusion: total >= 0 ? 'pass' : 'fail' };
}

export function judgeConclusion(total: number, params: SystemParams): 'pass' | 'fail' {
  return total >= params.passLine ? 'pass' : 'fail';
}
