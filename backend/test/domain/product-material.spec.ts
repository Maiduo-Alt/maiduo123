import {
  extractProductMaterial,
  materializeQuestionsForSession,
  materializeQuestionWithProduct,
} from '../../src/domain/product-material';
import { BACKGROUNDS, QAS } from '../../src/db/seed-content';
import { analyzeQaDuplicates } from '../../src/domain/qa-dedup';
import { isProductCompatibleWithQuestions } from '../../src/domain/product-consistency';

describe('product-material: 商品材质动态生成与服装类目通用素材库校验', () => {
  it('优先从商品库 attributes 提取材质，忽略“其他”等泛值，其次从商品标题兜底提取', () => {
    expect(
      extractProductMaterial({
        title: '夏季通勤短袖T恤',
        attributes: [{ name: '面料成分', value: '95%棉 5%氨纶' }],
      }),
    ).toMatchObject({ shortLabel: '95%棉5%氨纶', source: 'attribute' });

    expect(
      extractProductMaterial({
        title: '法式重磅桑蚕丝连衣裙',
        attributes: [{ name: '材质', value: '其他' }],
      }),
    ).toMatchObject({ shortLabel: '桑蚕丝', source: 'title' });

    expect(
      extractProductMaterial({
        title: '秋季简约通勤外套',
        attributes: [{ name: '材质', value: '详见详情页' }],
      }),
    ).toMatchObject({ shortLabel: '', source: 'none' });
  });

  it('回复页面发送问句时，按当前商品库材质动态替换 {商品材质} 占位符；无材质时自然退化不露占位符', () => {
    const silkProduct = {
      title: '垂感通勤衬衫',
      attributes: [{ name: '主面料', value: '100%桑蚕丝' }],
    };
    const cottonProduct = {
      title: '纯棉宽松圆领T恤',
      attributes: [],
    };
    const plainProduct = {
      title: '简约通勤西装外套',
      attributes: [],
    };

    const q1 = '这款的{商品材质}具体是什么成分呀？';
    const q2 = '这款{商品材质}洗了会缩水或者变形吗？';

    expect(materializeQuestionWithProduct(q1, silkProduct)).toBe(
      '我看商品写的材质是100%桑蚕丝，具体成分比例是多少呀？',
    );
    expect(materializeQuestionWithProduct(q2, cottonProduct)).toBe(
      '这款纯棉材质洗了会缩水或者变形吗？',
    );

    const degraded1 = materializeQuestionWithProduct(q1, plainProduct);
    const degraded2 = materializeQuestionWithProduct(q2, plainProduct);
    expect(degraded1).not.toContain('{商品材质}');
    expect(degraded2).not.toContain('{商品材质}');
    expect(degraded1).toContain('面料成分');
    expect(degraded2).toContain('这款面料');
  });

  it('批量实例化会话题目列表时，会同步替换 question、baseQuestion 与 promptTemplates', () => {
    const product = {
      title: '秋冬保暖毛衣',
      attributes: [{ name: '成分', value: '100%美利奴羊毛' }],
    };
    const result = materializeQuestionsForSession(
      [
        {
          seq: 1,
          question: '这款{商品材质}洗了会缩水或者变形吗？',
          baseQuestion: '这款{商品材质}洗了会缩水或者变形吗？',
          conversationPlan: {
            promptTemplates: ['这款{商品材质}平时怎么洗不缩水？'],
          },
        },
      ],
      product,
    );

    expect(result[0].question).toContain('100%美利奴羊毛');
    expect(result[0].baseQuestion).toContain('100%美利奴羊毛');
    expect(result[0].conversationPlan?.promptTemplates?.[0]).toContain('100%美利奴羊毛');
    expect(result[0].question).not.toContain('{商品材质}');
  });

  it('服装类目通用素材库（BACKGROUNDS & QAS）零重复、零硬编码具体材质，且 100% 兼容服装类目', () => {
    expect(BACKGROUNDS.length).toBeGreaterThanOrEqual(20);
    expect(QAS.length).toBeGreaterThanOrEqual(40);

    // 1. 背景名称无重复
    const bgNames = new Set(BACKGROUNDS.map((b) => b.name));
    expect(bgNames.size).toBe(BACKGROUNDS.length);

    // 2. 问题库无重名、无 exact/high 重复、无内部重复句
    const qaNames = new Set(QAS.map((q) => q.template_name));
    expect(qaNames.size).toBe(QAS.length);

    const dedup = analyzeQaDuplicates(
      QAS.map((q, idx) => ({
        id: idx + 1,
        templateName: q.template_name,
        question: q.question,
        questionList: q.question_list,
        keyPoints: q.key_points,
        acceptedAnswer: q.accepted_answer,
        stage: q.stage,
        category: q.category,
        builtin: true,
        scriptCount: 0,
      })),
      'high',
    );
    expect(dedup.duplicateGroupCount).toBe(0);
    expect(dedup.intraDuplicateCount).toBe(0);

    // 3. 严禁在问题库中写死任何具体材质名称
    const concreteMaterialRe =
      /纯棉|全棉|棉麻|亚麻|真丝|桑蚕丝|醋酸|羊毛|羊绒|雪纺|蕾丝|网纱|莫代尔|聚酯纤维|涤纶|锦纶|氨纶|牛仔|灯芯绒|天丝|羽绒|羊羔毛|法兰绒|德绒|冰丝|针织|毛呢|丝绒/u;
    for (const qa of QAS) {
      const fullText = [qa.template_name, qa.question, ...qa.question_list, qa.accepted_answer].join(' ');
      expect(fullText).not.toMatch(concreteMaterialRe);
      expect(qa.question_list.length).toBe(qa.key_points.length);
      expect(isProductCompatibleWithQuestions('女装', qa.question_list)).toBe(true);
      expect(isProductCompatibleWithQuestions('男装', qa.question_list)).toBe(true);
    }

    // 4. 材质与洗护类问题必须包含 {商品材质} 动态占位符（除纯工艺细节外）
    const materialQas = QAS.filter((q) => q.category === '材质与洗护' && q.template_name !== '咨询工艺细节');
    expect(materialQas.length).toBeGreaterThanOrEqual(5);
    for (const qa of materialQas) {
      expect(qa.question_list.some((q) => q.includes('{商品材质}'))).toBe(true);
    }
  });
});
