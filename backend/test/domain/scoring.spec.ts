import { DEFAULT_PARAMS, ScriptQuestion, ScoreMessage } from '../../src/domain/types';
import { scoreSession, scoreAttempt, judgeConclusion } from '../../src/domain/scoring';

const params = { ...DEFAULT_PARAMS };

const questions: ScriptQuestion[] = [
  { seq: 1, question: '赠品是跟商品一起发吗？', keyPoints: ['随主商品'] },
  { seq: 2, question: '大概多久能到？', keyPoints: ['时间说明'] },
];

function buildMessages(overrides: Partial<ScoreMessage>[] = []): ScoreMessage[] {
  const base: ScoreMessage[] = [
    { sender: 'buyer', content: '赠品是跟商品一起发吗？', questionSeq: 1 },
    {
      sender: 'agent',
      content: '亲您好，赠品是随主商品一起发出的哦～',
      questionSeq: 1,
      responseSec: 12,
      hitPoints: ['随主商品'],
    },
    { sender: 'buyer', content: '大概多久能到？', questionSeq: 2 },
    {
      sender: 'agent',
      content: '一般 48 小时内出库，物流 2-4 天送达，非常感谢您的咨询，祝您生活愉快～',
      questionSeq: 2,
      responseSec: 20,
      hitPoints: ['时间说明'],
    },
  ];
  return overrides.length ? (overrides as ScoreMessage[]) : base;
}

describe('评分引擎（方案 4.3）', () => {
  it('及时且完整回应时应接近满分', () => {
    const result = scoreSession({
      questions,
      messages: buildMessages(),
      emotionFinal: 10,
      hasEmotionScenario: false,
      params,
    });
    expect(result.responseScore).toBe(40);
    expect(result.solvingScore).toBe(35);
    expect(result.wordingScore).toBeGreaterThanOrEqual(11);
    expect(result.emotionScore).toBe(10);
    expect(result.total).toBeGreaterThan(90);
  });

  it('首次响应超时应按时效规则扣分', () => {
    const messages = buildMessages();
    messages[1].responseSec = 60; // 超出 30 秒上限 30 秒 → 扣 2*3=6 分
    const result = scoreSession({ questions, messages, emotionFinal: 10, hasEmotionScenario: false, params });
    expect(result.responseScore).toBeLessThan(40);
    expect(result.deductions.some((d) => d.dimension === 'response')).toBe(true);
  });

  it('同一次等待的超时提示和迟到回复只扣一次，首次响应扣分仍独立', () => {
    const messages = buildMessages();
    messages.splice(1, 0, { sender: 'system', content: '等待超时', questionSeq: 1, isTimeout: true });
    messages[2].responseSec = 43;
    messages[2].isTimeout = true;
    const result = scoreSession({ questions, messages, emotionFinal: 10, hasEmotionScenario: false, params });
    const timeoutDeduction = result.deductions.find((d) => d.reason.includes('超时未回复'));
    expect(result.metrics.timeoutCount).toBe(1);
    expect(timeoutDeduction?.reason).toContain('1 次');
    expect(timeoutDeduction?.points).toBe(params.timeoutPenalty);
    expect(result.deductions.some((d) => d.reason.includes('首次响应'))).toBe(true);
  });

  it('每次超时未回复额外扣 3 分且维度不低于 0', () => {
    const messages = buildMessages();
    messages[3].isTimeout = true;
    messages[3].responseSec = 900;
    const result = scoreSession({ questions, messages, emotionFinal: 10, hasEmotionScenario: false, params });
    expect(result.responseScore).toBeGreaterThanOrEqual(0);
  });

  it('要点命中一半时应按部分解决计 60% 得分', () => {
    const q: ScriptQuestion[] = [{ seq: 1, question: '测试', keyPoints: ['A', 'B'] }];
    const messages: ScoreMessage[] = [
      { sender: 'buyer', content: '测试', questionSeq: 1 },
      { sender: 'agent', content: 'A 的答复', questionSeq: 1, responseSec: 10, hitPoints: ['A'] },
    ];
    const result = scoreSession({ questions: q, messages, emotionFinal: 10, hasEmotionScenario: false, params });
    expect(result.solvingScore).toBeCloseTo(35 * 0.6, 1);
  });

  it('语义目标可跨轮次提前覆盖并按子要点比例计分', () => {
    const semanticQuestions: ScriptQuestion[] = [
      { seq: 1, question: '退货条件？', keyPoints: [], semanticGoals: [{
        id: 'return', name: '退货条件', requiredPoints: [
          { id: 'tag', label: '吊牌', matchAny: ['吊牌'] },
          { id: 'condition', label: '商品状态', matchAny: ['二次销售'] },
        ],
      }] },
    ];
    const result = scoreSession({
      questions: semanticQuestions,
      messages: [{ sender: 'agent', content: '拆吊牌影响退货', questionSeq: 1, goalMatches: [{ goalId: 'return', pointIds: ['tag'] }] }],
      emotionFinal: 10,
      hasEmotionScenario: false,
      params,
    });
    expect(result.solvingScore).toBe(35 * 0.5);
  });

  it('合理待核实给予部分解决分，但不计为已解决', () => {
    const q: ScriptQuestion[] = [{ seq: 1, question: '能机洗吗？', keyPoints: ['机洗'], semanticGoals: [{ id: 'wash', name: '洗涤方式', requiredPoints: [{ id: 'machine', label: '机洗', matchAny: ['机洗'] }] }] }];
    const result = scoreSession({ questions: q, messages: [{ sender: 'agent', content: '我先帮您核实洗标，确认后回复您', questionSeq: 1, pendingVerification: true }], emotionFinal: 10, hasEmotionScenario: false, params });
    expect(result.solvingScore).toBe(17.5);
    expect(result.metrics.solvedCount).toBe(0);
    expect(result.deductions.some((d) => d.reason.includes('合理核实给予部分分'))).toBe(true);
  });

  it('自动判断模式按照答复状态计分，不依赖期望要点', () => {
    const q: ScriptQuestion[] = [{ seq: 1, question: '能机洗吗？', keyPoints: [], automaticEvaluation: true }];
    const score = (message: ScoreMessage) => scoreSession({ questions: q, messages: [message], emotionFinal: 10, hasEmotionScenario: false, params });
    expect(score({ sender: 'agent', content: '可以机洗', questionSeq: 1, judgeSignal: 'stance' }).solvingScore).toBe(35);
    const pending = score({ sender: 'agent', content: '我帮您核实洗标', questionSeq: 1, pendingVerification: true });
    expect(pending.solvingScore).toBe(17.5);
    expect(pending.metrics.solvedCount).toBe(0);
    expect(score({ sender: 'agent', content: '支持退货', questionSeq: 1, judgeSignal: 'off-topic' }).solvingScore).toBe(0);
    // 模棱两可（hedge）或部分回应（partial）且非敷衍/非违背事实 → 不扣解决分
    const ambiguous = score({ sender: 'agent', content: '一般正常洗护不太容易出问题，建议轻柔手洗', questionSeq: 1, judgeSignal: 'hedge' });
    expect(ambiguous.solvingScore).toBe(35);
    expect(ambiguous.metrics.solvedCount).toBe(1);
    expect(ambiguous.deductions.filter((d) => d.dimension === 'solving')).toHaveLength(0);
    const partial = score({ sender: 'agent', content: '这款版型整体比较百搭不挑身材', questionSeq: 1, replyStatus: 'partial' });
    expect(partial.solvingScore).toBe(35);
    expect(partial.metrics.solvedCount).toBe(1);
    // 明显敷衍 / 违背商品事实 → 仍严格扣分
    const perfunctory = score({ sender: 'agent', content: '随便吧，你自己看详情页', questionSeq: 1, judgeSignal: 'perfunctory' });
    expect(perfunctory.solvingScore).toBe(0);
    expect(perfunctory.deductions.some((d) => d.reason.includes('回复敷衍'))).toBe(true);
    const unsupported = score({ sender: 'agent', content: '这款是100%纯棉的', questionSeq: 1, replyStatus: 'unsupported', judgeSignal: 'hedge' });
    expect(unsupported.solvingScore).toBe(0);
    expect(unsupported.deductions.some((d) => d.reason.includes('答非所问或与商品信息不符'))).toBe(true);
  });

  it('主次目标标记只影响提问方式，不改变评分权重', () => {
    const weightedQuestion: ScriptQuestion[] = [{
      seq: 1,
      question: '商品材质和尺码？',
      keyPoints: [],
      semanticGoals: [{
        id: 'product-info',
        name: '商品信息',
        requiredPoints: [
          { id: 'material', label: '材质', matchAny: ['面料'], isPrimary: true },
          { id: 'size', label: '尺码', matchAny: ['尺码'] },
        ],
      }],
    }];
    const result = scoreSession({
      questions: weightedQuestion,
      messages: [{ sender: 'agent', content: '面料是棉质', questionSeq: 1, goalMatches: [{ goalId: 'product-info', pointIds: ['material'] }] }],
      emotionFinal: 10,
      hasEmotionScenario: false,
      params,
    });
    expect(result.solvingScore).toBe(35 * 0.5);
  });

  it('业务风险在独立维度扣分，不抵消正确的语义目标命中', () => {
    const result = scoreSession({
      questions,
      messages: [
        ...buildMessages(),
        { sender: 'agent', content: '肯定给您退', questionSeq: 2, riskItems: [{ ruleId: 'return-promise', label: '无条件承诺退货', penalty: 15 }] },
      ],
      emotionFinal: 10,
      hasEmotionScenario: false,
      params,
    });
    expect(result.riskScore).toBe(15);
    expect(result.total).toBeLessThan(100);
    expect(result.deductions.some((item) => item.dimension === 'risk')).toBe(true);
  });

  it('运行时未自然触发并跳过的问题不参与解决率分母', () => {
    const q: ScriptQuestion[] = [
      { seq: 1, question: '走线整齐吗？', keyPoints: ['走线'] },
      { seq: 2, question: '现在有什么优惠？', keyPoints: ['优惠'], sourceType: 'optional' },
    ];
    const result = scoreSession({
      questions: q,
      messages: [
        { sender: 'buyer', content: '走线整齐吗？', questionSeq: 1 },
        { sender: 'agent', content: '亲您好，走线很整齐，感谢您的咨询，祝您生活愉快', questionSeq: 1, responseSec: 8, hitPoints: ['走线'] },
      ],
      skippedQuestionSeqs: [2],
      emotionFinal: 10,
      hasEmotionScenario: false,
      params,
    });
    expect(result.solvingScore).toBe(35);
    expect(result.metrics.questionCount).toBe(1);
    expect(result.metrics.solvedCount).toBe(1);
    expect(result.deductions.some((item) => item.questionSeq === 2)).toBe(false);
  });

  it('出现禁用词应扣话术规范分', () => {
    const messages = buildMessages();
    messages[1].content = '不知道啊';
    const result = scoreSession({ questions, messages, emotionFinal: 10, hasEmotionScenario: false, params });
    expect(result.wordingScore).toBeLessThanOrEqual(10);
    expect(result.deductions.some((d) => d.dimension === 'wording')).toBe(true);
  });

  it('情绪化场景下情绪值过高应扣满情绪分', () => {
    const result = scoreSession({
      questions,
      messages: buildMessages(),
      emotionFinal: 90,
      hasEmotionScenario: true,
      params,
    });
    expect(result.emotionScore).toBe(0);
  });

  it('接待任务总分按问题轮数加权，重复内容的简单会话不应拉低总分', () => {
    const { total } = scoreAttempt([
      { score: 100, questionCount: 10 },
      { score: 50, questionCount: 2 },
    ]);
    // (100*10 + 50*2) / 12 = 91.7
    expect(total).toBeCloseTo(91.7, 1);
  });

  it('达标线判定：80 分达标', () => {
    expect(judgeConclusion(80, params)).toBe('pass');
    expect(judgeConclusion(79.9, params)).toBe('fail');
  });

  it('需转交的问题：客服点了转交即判为正确处理（方案 F1-11）', () => {
    const transferQuestions: ScriptQuestion[] = [
      { seq: 1, question: '我要投诉，让你们主管出来', keyPoints: ['主管'], needTransfer: true },
    ];
    const messages: ScoreMessage[] = [
      { sender: 'buyer', content: '我要投诉，让你们主管出来', questionSeq: 1 },
      // 一句要点都没答到，但走了「转交」
      { sender: 'agent', content: '好的，我这就帮您转接主管', questionSeq: 1, responseSec: 10, hitPoints: [] },
    ];
    const base = {
      questions: transferQuestions,
      messages,
      emotionFinal: 10,
      hasEmotionScenario: false,
      params,
    };

    // 没点转交 → 该轮不得分
    const withoutTransfer = scoreSession({ ...base, transferredQuestionSeqs: [] });
    expect(withoutTransfer.solvingScore).toBe(0);
    expect(withoutTransfer.metrics.solvedCount).toBe(0);

    // 点了转交 → 该轮按满分计入已解决
    const withTransfer = scoreSession({ ...base, transferredQuestionSeqs: [1] });
    expect(withTransfer.solvingScore).toBe(35);
    expect(withTransfer.metrics.solvedCount).toBe(1);
  });
});

describe('分值单一数据源：子项满分随 weights 缩放', () => {
  it('默认权重下响应维度正好 40 分（15 + 15 + 10）', () => {
    const result = scoreSession({
      questions,
      messages: buildMessages(),
      emotionFinal: 10,
      hasEmotionScenario: false,
      params: { ...DEFAULT_PARAMS },
    });
    expect(result.responseScore).toBe(40);
  });

  it('把 response 权重调到 50 后，满分答复仍能拿满 50（不再被 15+15+10 卡在 40）', () => {
    const result = scoreSession({
      questions,
      messages: buildMessages(),
      emotionFinal: 10,
      hasEmotionScenario: false,
      params: { ...DEFAULT_PARAMS, weights: { response: 50, solving: 30, wording: 10, emotion: 10 } },
    });
    expect(result.responseScore).toBe(50);
  });

  it('把 wording 权重调到 20 后，话术维度满分为 20', () => {
    const result = scoreSession({
      questions,
      messages: buildMessages(),
      emotionFinal: 10,
      hasEmotionScenario: false,
      params: { ...DEFAULT_PARAMS, weights: { response: 40, solving: 30, wording: 20, emotion: 10 } },
    });
    expect(result.wordingScore).toBe(20);
  });

  it('权重四项之和仍为 100 时，总分上限等于 100', () => {
    const result = scoreSession({
      questions,
      messages: buildMessages(),
      emotionFinal: 10,
      hasEmotionScenario: false,
      params: { ...DEFAULT_PARAMS, weights: { response: 50, solving: 30, wording: 10, emotion: 10 } },
    });
    expect(result.total).toBeLessThanOrEqual(100);
  });
});
