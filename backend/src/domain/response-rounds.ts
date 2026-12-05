/**
 * 响应时长的「轮次」建模（抖店官方口径，2026-10-02 取得）。
 *
 * 官方原文：飞鸽平均响应时长 = 近 30 天工作时间消费者与商家飞鸽对话轮次的回复时长之和
 * ÷ 近 30 天工作时间人工咨询对话轮次总数；未回复本轮记 600 秒；消极敷衍回复判为无效回复，
 * 后续有有效回复则本轮记「用户发消息到首条有效回复」的时长，仍无有效回复则记 600 秒。
 *
 * 落到本系统（单次接待、不切时间窗）：
 * 1. 旧版一轮对应一个剧本问题；新版一轮对应一次实际推送的问题或追问。
 * 2. 轮次时长 = 该轮买家消息 → 该轮**首条有效回复**；同一轮客服连发多条不会重复计。
 * 3. 没有有效回复的轮次（含完全未回复、回复被判无效且之后也没有有效回复）记 UNREPLIED_SECONDS。
 *
 * 该模块是纯函数：不依赖数据库、时间或随机数，输入消息 + 提问序列 + 参数即可复算。
 */
import { ScoreMessage, ScriptQuestion, SystemParams } from './types';

/** 官方口径：未回复（或始终没有有效回复）的轮次记 600 秒。 */
export const UNREPLIED_SECONDS = 600;

export interface RoundTiming {
  seq: number;
  /** 该轮是否计到了有效回复时长（有 response_sec） */
  answered: boolean;
  /** 该轮进入平均值计算的秒数：有有效回复用实际值，否则为 UNREPLIED_SECONDS */
  countedSec: number;
}

export interface ResponseRoundsResult {
  rounds: RoundTiming[];
  totalRounds: number;
  answeredRounds: number;
  /** 首次响应（第一轮的首条有效回复），无任何有效回复时为 null */
  firstResponseSec: number | null;
  /** 轮次加权平均：Σ轮次时长 ÷ 轮次总数 */
  avgResponseSec: number | null;
  /** 3 分钟回复率（方案口径保持不动）：≤ timeoutSec 的回复条数占比 */
  replyRatePct: number;
  timeoutCount: number;
}

/**
 * 按轮次算出响应时长指标。
 *
 * @param messages 该会话的消息流（按时间正序）
 * @param questions 该会话的提问序列（每个 seq 一轮）
 */
export function computeResponseRounds(
  messages: ScoreMessage[],
  questions: ScriptQuestion[],
  params: SystemParams,
  skippedQuestionSeqs: number[] = [],
  options: { buyerLeftAfterSingleQuestion?: boolean; responseTimingVersion?: number } = {}
): ResponseRoundsResult {
  const agentMessages = messages.filter((m) => m.sender === 'agent');
  const timed = agentMessages.filter((m) => typeof m.responseSec === 'number' && (m.responseSec as number) >= 0);
  const questionTimed = timed.filter((m) => !m.openerTiming);

  // 轮次边界：优先用提问序列；没有提问序列时退化为「消息里出现过的轮次号」
  const seqs = questions.length
    ? questions.map((q) => q.seq).filter((seq) => !skippedQuestionSeqs.includes(seq))
    : [...new Set(agentMessages.map((m) => m.questionSeq).filter((v): v is number => typeof v === 'number'))];

  if (options.buyerLeftAfterSingleQuestion && timed.length === 0) {
    seqs.splice(0, seqs.length);
  }

  let rounds: RoundTiming[];
  if (options.responseTimingVersion === 2) {
    rounds = [];
    let currentRound: RoundTiming | null = null;
    for (const message of messages) {
      if (message.sender === 'buyer' && message.responseRoundStart) {
        if (message.responseRoundType === 'question' || message.responseRoundType === 'opener') {
          currentRound = {
            seq: message.responseRoundType === 'opener' ? 0 : (message.questionSeq ?? 0),
            answered: false,
            countedSec: UNREPLIED_SECONDS,
          };
          rounds.push(currentRound);
        } else {
          currentRound = null;
        }
      } else if (message.sender === 'agent' && typeof message.responseSec === 'number' && message.responseSec >= 0) {
        if (currentRound && !currentRound.answered) {
          currentRound.answered = true;
          currentRound.countedSec = Math.round(message.responseSec);
        } else if (!currentRound && rounds.length === 0) {
          // 客户刚进线（尚未弹开场白或问题）客服就主动接待：直接计入进线首响与平均响应时间
          rounds.push({ seq: 0, answered: true, countedSec: Math.round(message.responseSec) });
        }
      }
    }
    if (options.buyerLeftAfterSingleQuestion && timed.length === 0) rounds = [];
  } else {
    rounds = seqs.map((seq) => {
      // 旧版该轮的第一条「有响应时长」的客服消息 = 该轮首条有效回复
      const hit = questionTimed.find((m) => m.questionSeq === seq);
      return {
        seq,
        answered: !!hit,
        countedSec: hit ? Math.round(hit.responseSec as number) : UNREPLIED_SECONDS,
      };
    });
  }

  const totalRounds = rounds.length;
  const answeredRounds = rounds.filter((r) => r.answered).length;
  const sum = rounds.reduce((acc, r) => acc + r.countedSec, 0);

  // 首次响应：按消息顺序的第一条有效回复（与轮次无关，方案 4.2 口径）
  const firstResponseSec = timed.length ? Math.round(timed[0].responseSec as number) : null;
  // 3 分钟回复率按真正的 180 秒窗口计算：管理员将单轮超时阈值（timeoutSec）调严到 45/60 秒时，
  // 不应把 50 秒内的正常回复误判为「超过 3 分钟未回复」。
  const replyRateWindowSec = Math.max(180, params.timeoutSec);
  const replyRatePct = options.responseTimingVersion === 2
    ? (answeredRounds ? (rounds.filter((r) => r.answered && r.countedSec <= replyRateWindowSec).length / answeredRounds) * 100 : 0)
    : (questionTimed.length ? (questionTimed.filter((m) => (m.responseSec as number) <= replyRateWindowSec).length / questionTimed.length) * 100 : 0);

  // 同一次待回复可能既有系统超时提示，又有标记超时的客服回复；只计一次。
  // 开场和首题可能共用 seq，因此以买家新提问与客服回复划分待回复事件。
  let timeoutCount = 0;
  let timeoutCounted = false;
  let agentReplied = false;
  for (const message of messages) {
    if (message.sender === 'buyer' && agentReplied) {
      timeoutCounted = false;
      agentReplied = false;
    }
    if (message.isTimeout && !timeoutCounted) {
      timeoutCount++;
      timeoutCounted = true;
    }
    if (message.sender === 'agent') agentReplied = true;
  }

  return {
    rounds,
    totalRounds,
    answeredRounds,
    firstResponseSec,
    avgResponseSec: totalRounds ? sum / totalRounds : null,
    replyRatePct,
    timeoutCount,
  };
}

/** 服务端写 sessions.avg_response_sec 时复用同一套权重（跨轮次补 600 秒）。 */
export function weightedAvgResponseSec(repliedSecs: number[], totalRounds: number): number | null {
  if (!totalRounds) return repliedSecs.length ? Math.round(repliedSecs.reduce((a, b) => a + b, 0) / repliedSecs.length) : null;
  const sum = repliedSecs.reduce((a, b) => a + b, 0) + Math.max(0, totalRounds - repliedSecs.length) * UNREPLIED_SECONDS;
  return Math.round(sum / totalRounds);
}
