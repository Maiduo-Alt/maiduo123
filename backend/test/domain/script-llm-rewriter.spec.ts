import { QAS } from '../../src/db/seed-content';
import { buildContextFollowUpQuestion, findProactivelyAnsweredSeqs } from '../../src/domain/flexible-push';
import { buildQuestionSeq } from '../../src/domain/question-seq';
import {
  rewriteScriptWithLocalModel,
  validateLlmRewrittenQuestions,
} from '../../src/domain/script-llm-rewriter';
import { diversifyScriptQuestionSeq, isNearDuplicateQuestion } from '../../src/domain/script-variation';

describe('服务器本地小模型剧本改写、去重防复读与模拟上下文兼容性', () => {
  const colorQa = QAS.find((q) => q.template_name === '咨询颜色色差')!;
  const colorSeq3 = buildQuestionSeq(
    { question_list: colorQa.question_list, key_points: colorQa.key_points, stage: colorQa.stage },
    [3, 10],
  );

  it('修复截图复现问题（咨询颜色色差）：消除反复问色差、机械兜底句与重复「顺便问下」前缀', () => {
    // 即使输入 5 轮含机械兜底的序列，也应自动去重并替换为自然递进维度
    const raw5 = buildQuestionSeq(
      { question_list: colorQa.question_list, key_points: colorQa.key_points, stage: colorQa.stage },
      [5, 10],
    );
    const varied = diversifyScriptQuestionSeq(raw5, {
      bgName: '使用场景：日常通勤',
      bgDescription: '需求：百搭耐穿、好打理、款式不夸张',
      productTitle: '法式通勤气质连衣裙女秋季修身显瘦',
      productCategory: '女装',
      styleCode: 'friendly',
      stage: 'presale',
      variantIndex: 0,
      seed: 20261202,
    });

    expect(varied.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < varied.length; i += 1) {
      const q = varied[i].question;
      expect(q).not.toMatch(/关于[“"']|还有哪些需要注意|可以再帮我确认/u);
      if (i > 0) {
        expect(q).not.toMatch(/^顺便问下|^还有，|^对了，/u);
      }
      for (let j = 0; j < i; j += 1) {
        expect(isNearDuplicateQuestion(varied[j].question, q)).toBe(false);
      }
    }
  });

  it('优先调用服务器本地小模型（Ollama qwen3:0.6b 关闭 thinking）进行自然逻辑改写', async () => {
    let capturedUrl = '';
    let capturedBody: any = null;
    const fakeFetch: typeof fetch = (async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          message: {
            content: JSON.stringify({
              questions: [
                '想买来平时上班通勤穿，这条连衣裙实物颜色和主图差距大吗？',
                '顺便问下，在自然光和办公室灯光下颜色会不会偏暗显老气？',
                '有没有买家秀或者自然光实拍图可以先参考一下呀？',
              ],
            }),
          },
        }),
      } as any;
    }) as any;

    const result = await rewriteScriptWithLocalModel(
      {
        baseQuestions: colorSeq3,
        bgName: '使用场景：日常通勤',
        bgDescription: '需求：百搭耐穿、好打理、款式不夸张',
        productTitle: '法式通勤气质连衣裙女秋季修身显瘦',
        productCategory: '女装',
        styleCode: 'friendly',
        stage: 'presale',
        seed: 888,
      },
      { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b', timeoutMs: 10000 },
      fakeFetch,
    );

    expect(capturedUrl).toBe('http://semantic-judge:11434/api/chat');
    expect(capturedBody.think).toBe(false);
    expect(capturedBody.format).toBe('json');
    expect(result.source).toBe('local-llm');
    expect(result.model).toBe('qwen3:0.6b');
    expect(result.questions).toHaveLength(3);
    // 自动剥离第 2 轮多余的静态“顺便问下，”，避免与线上模拟上下文转场词叠加
    expect(result.questions[1].question.startsWith('顺便问下')).toBe(false);
    expect(result.questions[1].question).toContain('自然光');
    // 不注入 semanticGoals，确保模拟过程中动态上下文追问不受阻断
    expect(result.questions.every((q) => !q.semanticGoals?.length)).toBe(true);
  });

  it('小模型输出重复问题、机械兜底句或品类违规时，质检自动拦截并无缝降级为去重规则引擎', async () => {
    const dupCheck = validateLlmRewrittenQuestions(
      ['这款连衣裙颜色和图片一样吗？', '实物和商品图色差明显吗？', '有买家秀可以看吗？'],
      ['颜色一样吗', '光线偏暗吗', '有实拍图吗'],
      '女装',
    );
    expect(dupCheck.ok).toBe(false);

    const roboticCheck = validateLlmRewrittenQuestions(
      ['上班穿颜色正不正？', '关于“颜色正不正”，还有哪些需要注意的呢？', '有买家秀可以看吗？'],
      ['颜色一样吗', '光线偏暗吗', '有实拍图吗'],
      '女装',
    );
    expect(roboticCheck.ok).toBe(false);

    const badCategoryCheck = validateLlmRewrittenQuestions(
      ['这件女装肤质敏感能用吗？', '保质期还有多久？', '有买家秀可以看吗？'],
      ['颜色一样吗', '光线偏暗吗', '有实拍图吗'],
      '女装',
    );
    expect(badCategoryCheck.ok).toBe(false);

    // 模拟模型接口返回重复问题 → 自动降级为去重规则引擎且结果无重复
    const badFetch: typeof fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          content: JSON.stringify({
            questions: ['实物颜色和图片一样吗？', '实物和商品图会不会有色差？', '有没有实拍图？'],
          }),
        },
      }),
    })) as any;

    const fallbackRes = await rewriteScriptWithLocalModel(
      {
        baseQuestions: colorSeq3,
        bgName: '使用场景：日常通勤',
        bgDescription: '需求：百搭耐穿、好打理',
        productTitle: '法式通勤连衣裙',
        productCategory: '女装',
        styleCode: 'friendly',
        stage: 'presale',
        seed: 2026,
      },
      { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' },
      badFetch,
    );
    expect(fallbackRes.source).toBe('rule-fallback');
    expect(fallbackRes.fallbackReason).toContain('重复');
    expect(isNearDuplicateQuestion(fallbackRes.questions[0].question, fallbackRes.questions[1].question)).toBe(false);
  });

  it('改写生成的剧本完全兼容模拟接待的上下文动态跳题与顺承追问，互不干扰', async () => {
    const fakeFetch: typeof fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          content: JSON.stringify({
            questions: [
              '平时上班通勤穿，这件连衣裙实物颜色和主图色差大吗？',
              '有没有买家秀或者实拍图可以先看一下呀？',
              '如果收到觉得颜色不太适合，支持七天无理由退换吗？',
            ],
          }),
        },
      }),
    })) as any;

    const res = await rewriteScriptWithLocalModel(
      {
        baseQuestions: colorSeq3,
        bgName: '使用场景：日常通勤',
        productTitle: '法式通勤连衣裙',
        productCategory: '女装',
        stage: 'presale',
      },
      { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' },
      fakeFetch,
    );

    const sessionQuestions = res.questions.map((q) => ({ ...q, keyPoints: [], automaticEvaluation: true }));
    // 模拟客服在第 1 轮已主动答到色差、买家秀、7天无理由退换并提到有现货
    const agentReply = '亲，实物和主图基本一致，仅因光线可能有轻微色差；您可以点商品评价区看买家秀实拍图，目前有现货，收到不满意也支持7天无理由退换哦。';
    const proactiveHits = findProactivelyAnsweredSeqs(sessionQuestions, 1, [], [agentReply]);
    // 后续被提前回答的第 2 轮（买家秀）与第 3 轮（退换）均被正常识别并跳过
    expect(proactiveHits).toEqual([2, 3]);

    // 顺着客服回复中提到的「有现货」能够自然生成上下文追问（多久发货）
    const contextFollowUp = buildContextFollowUpQuestion(
      sessionQuestions,
      [agentReply],
      agentReply,
      sessionQuestions[0],
    );
    expect(contextFollowUp).toBeTruthy();
    expect(contextFollowUp!.question).toContain('发货');
    expect(contextFollowUp!.sourceType).toBe('derived');
  });
});
