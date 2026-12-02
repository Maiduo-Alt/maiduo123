import { BACKGROUNDS, PRODUCTS, QAS } from '../../src/db/seed-content';
import { isProductCompatibleWithQuestions } from '../../src/domain/product-consistency';
import { buildQuestionSeq } from '../../src/domain/question-seq';
import {
  buildDistinctScriptName,
  diversifyScriptQuestionSeq,
  extractGarmentPhrase,
  pickAutoBackgroundsForQa,
} from '../../src/domain/script-variation';

describe('女装系统问题库扩充与场景差异化改写', () => {
  const womensQas = QAS.filter((qa) => qa.category === '女装专项');
  const womensProducts = PRODUCTS.filter((p) => p.category === '女装');

  it('系统问题库包含 36 条结构完整、与女装完全兼容的「女装专项」深度模板', () => {
    expect(womensQas.length).toBeGreaterThanOrEqual(36);
    expect(womensQas.filter((q) => q.stage === 'presale').length).toBeGreaterThanOrEqual(26);
    expect(womensQas.filter((q) => q.stage === 'aftersale').length).toBeGreaterThanOrEqual(10);

    const names = new Set<string>();
    for (const qa of QAS) {
      expect(names.has(qa.template_name)).toBe(false);
      names.add(qa.template_name);
      expect(qa.question_list.length).toBe(qa.key_points.length);
    }

    for (const qa of womensQas) {
      expect(qa.question_list.length).toBeGreaterThanOrEqual(3);
      expect(isProductCompatibleWithQuestions('女装', qa.question_list)).toBe(true);
    }
  });

  it('同一问题库在不同买家背景与变体下生成差异化场景，不再照搬原始问题库', () => {
    const qa = QAS.find((q) => q.template_name === '咨询缩水与能否机洗')!;
    const baseSeq = buildQuestionSeq(
      { question_list: qa.question_list, key_points: qa.key_points, stage: qa.stage },
      [3, 6],
    );
    const dress = womensProducts.find((p) => p.title.includes('连衣裙'))!;

    const variantA = diversifyScriptQuestionSeq(baseSeq, {
      bgName: '使用场景：日常通勤',
      bgDescription: '需求：百搭耐穿、好打理',
      productTitle: dress.title,
      productCategory: '女装',
      styleCode: 'friendly',
      stage: 'presale',
      variantIndex: 0,
      seed: 1001,
    });
    const variantB = diversifyScriptQuestionSeq(baseSeq, {
      bgName: '人群特征：微胖与梨形身材',
      bgDescription: '需求：显瘦遮肉、版型友好',
      productTitle: dress.title,
      productCategory: '女装',
      styleCode: 'hesitant',
      stage: 'presale',
      variantIndex: 1,
      seed: 2002,
    });

    // 与原始问题库相比，至少首轮与后续轮次已情境化改写，非原样复刻
    expect(variantA[0].question).not.toBe(qa.question_list[0]);
    expect(variantB[0].question).not.toBe(qa.question_list[0]);
    expect(variantA[0].question).not.toBe(variantB[0].question);
    expect(variantA.map((q) => q.question).join('|')).not.toBe(variantB.map((q) => q.question).join('|'));
    // 第 1 轮不引入「另外」（保持既有验收规则）
    expect(variantA[0].question).not.toContain('另外');
    expect(variantB[0].question).not.toContain('另外');
    // 仍保留核心判定意图词（缩水/机洗/变形）
    expect(variantA.map((q) => q.question).join(' ')).toMatch(/缩水/u);
    expect(variantA.map((q) => q.question).join(' ')).toMatch(/机洗/u);
  });

  it('全量女装专项模板经情境化改写后，依然 100% 通过女装品类一致性校验且首轮不含「另外」', () => {
    const sampleBgs = BACKGROUNDS.filter((b) => b.category === '女装专项' || b.name.includes('通勤') || b.name.includes('约会'));
    for (let i = 0; i < womensQas.length; i += 1) {
      const qa = womensQas[i];
      const bg = sampleBgs[i % sampleBgs.length];
      const prod = womensProducts[i % womensProducts.length];
      const baseSeq = buildQuestionSeq(
        { question_list: qa.question_list, key_points: qa.key_points, stage: qa.stage },
        [3, 6],
      );
      const varied = diversifyScriptQuestionSeq(baseSeq, {
        bgName: bg.name,
        bgDescription: bg.description,
        productTitle: prod.title,
        productCategory: prod.category,
        styleCode: i % 2 === 0 ? 'friendly' : 'direct',
        stage: qa.stage,
        variantIndex: i % 3,
        seed: 20261202 + i * 31,
      });
      expect(varied[0].question).not.toContain('另外');
      expect(isProductCompatibleWithQuestions('女装', varied.map((q) => q.question))).toBe(true);
      // 至少有一轮发生明显改写，避免照搬原问题库
      const changedCount = varied.filter((q, idx) => q.question !== qa.question_list[idx]).length;
      expect(changedCount).toBeGreaterThanOrEqual(1);
    }
  });

  it('自动智能匹配买家背景：女装售前优先匹配女装专项画像，售后优先匹配售后/谨慎画像', () => {
    const bgCandidates = BACKGROUNDS.map((bg, idx) => ({ id: idx + 1, ...bg }));
    const presalePicked = pickAutoBackgroundsForQa(
      { stage: 'presale', category: '女装专项', template_name: '女装咨询-梨形身材与胯宽适配' },
      bgCandidates,
      3,
      20261202,
    );
    expect(presalePicked).toHaveLength(3);
    expect(new Set(presalePicked.map((b) => b.id)).size).toBe(3);
    expect(presalePicked.every((b) => b.category !== '售后反馈相关')).toBe(true);
    expect(presalePicked.some((b) => b.category === '女装专项')).toBe(true);

    const aftersalePicked = pickAutoBackgroundsForQa(
      { stage: 'aftersale', category: '女装专项', template_name: '女装售后-试穿沾到粉底口红退换咨询' },
      bgCandidates,
      3,
      20261202,
    );
    expect(aftersalePicked).toHaveLength(3);
    expect(aftersalePicked.some((b) => b.category === '售后反馈相关' || b.category === '退换货相关')).toBe(true);
  });

  it('能从女装标题提取自然口语称呼，并在同批次重复组合时自动生成不重名剧本名称', () => {
    expect(extractGarmentPhrase('法式碎花连衣裙女夏季收腰显瘦气质长裙')).toBe('这条连衣裙');
    expect(extractGarmentPhrase('V 领针织开衫女春秋薄款外搭宽松毛衣外套')).toBe('这件针织开衫');
    expect(extractGarmentPhrase('阔腿裤女垂感显瘦休闲长裤')).toBe('这条阔腿裤');

    const used = new Set<string>();
    const n1 = buildDistinctScriptName('presale', '女装人群：小个子155以下', '女装咨询-小个子穿衣比例与压身高', used, 0);
    const n2 = buildDistinctScriptName('presale', '女装人群：小个子155以下', '女装咨询-小个子穿衣比例与压身高', used, 1);
    const n3 = buildDistinctScriptName('presale', '女装人群：小个子155以下', '女装咨询-小个子穿衣比例与压身高', used, 2);
    expect(n1).toBe('售前-小个子155以下-女装咨询-小个子穿衣比例与压身高');
    expect(new Set([n1, n2, n3]).size).toBe(3);
  });
});
