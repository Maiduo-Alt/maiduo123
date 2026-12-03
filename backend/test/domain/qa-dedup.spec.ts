import { analyzeQaDuplicates, type QaDedupCandidate } from '../../src/domain/qa-dedup';
import { QAS } from '../../src/db/seed-content';

describe('qa-dedup: 问题库智能查重与安全去重', () => {
  const base = (overrides: Partial<QaDedupCandidate>): QaDedupCandidate => ({
    id: 1,
    templateName: '默认问题',
    question: '你好，请问这个有货吗？',
    questionList: ['你好，请问这个有货吗？'],
    keyPoints: [['确认库存状态']],
    acceptedAnswer: '目前有现货，48小时内发货',
    stage: 'presale',
    category: '售前咨询',
    builtin: false,
    scriptCount: 0,
    ...overrides,
  });

  it('能够识别同名及带（副本）/#2 后缀的完全重复问题，并优先保留被剧本引用更多的一条', () => {
    const report = analyzeQaDuplicates(
      [
        base({ id: 10, templateName: '咨询发货时间', question: '今天下单什么时候能发货？', questionList: ['今天下单什么时候能发货？'], scriptCount: 0 }),
        base({ id: 11, templateName: '咨询发货时间（副本）', question: '今天下单什么时候能发货？', questionList: ['今天下单什么时候能发货？'], scriptCount: 3 }),
        base({ id: 12, templateName: '咨询发货时间#2', question: '今天下单什么时候能发货？', questionList: ['今天下单什么时候能发货？'], scriptCount: 1 }),
      ],
      'similar',
    );

    expect(report.duplicateGroupCount).toBe(1);
    expect(report.groups[0].level).toBe('exact');
    expect(report.groups[0].recommendedKeepId).toBe(11);
    expect(report.groups[0].items.map((i) => i.id).sort((a, b) => a - b)).toEqual([10, 11, 12]);
  });

  it('能够识别标题不同但问题列表完全一致的重复条目，并优先保留女装专项分类', () => {
    const qs = ['这件连衣裙会透吗？', '白色款需要穿打底吗？', '面料厚度怎么样？'];
    const report = analyzeQaDuplicates(
      [
        base({ id: 20, templateName: '白色裙子透不透', category: '商品咨询', question: qs.join('；'), questionList: qs }),
        base({ id: 21, templateName: '浅色连衣裙透肤度咨询', category: '女装专项', question: qs.join('；'), questionList: qs }),
      ],
      'exact',
    );

    expect(report.duplicateGroupCount).toBe(1);
    expect(report.groups[0].level).toBe('exact');
    expect(report.groups[0].recommendedKeepId).toBe(21);
  });

  it('能够识别高度相似的改写重复问题，且不会把售前和售后误合并到同一组', () => {
    const report = analyzeQaDuplicates(
      [
        base({
          id: 30,
          stage: 'presale',
          templateName: '咨询是否起球缩水',
          question: '这件毛衣洗了会起球吗？机洗会不会缩水？',
          questionList: ['这件毛衣洗了会起球吗？', '机洗会不会缩水？'],
        }),
        base({
          id: 31,
          stage: 'presale',
          templateName: '询问毛衣起球缩水问题',
          question: '毛衣洗了会起球吗？机洗会不会缩水变形？',
          questionList: ['毛衣洗了会起球吗？', '机洗会不会缩水变形？'],
        }),
        base({
          id: 32,
          stage: 'aftersale',
          templateName: '售后反馈洗后起球缩水',
          question: '这件毛衣洗了起球了怎么办？机洗缩水变形能退吗？',
          questionList: ['这件毛衣洗了起球了怎么办？', '机洗缩水变形能退吗？'],
        }),
      ],
      'high',
    );

    expect(report.duplicateGroupCount).toBe(1);
    expect(report.groups[0].items.map((i) => i.id).sort((a, b) => a - b)).toEqual([30, 31]);
    expect(report.groups[0].items.some((i) => i.id === 32)).toBe(false);
  });

  it('能够检测单条问题库内部的重复问句，并保持 cleanedKeyPoints 与 cleanedQuestionList 长度一致', () => {
    const report = analyzeQaDuplicates(
      [
        base({
          id: 40,
          templateName: '尺码重复测试',
          question: '165cm 100斤穿什么码？；165cm 100斤穿什么码呀？；这个版型偏大还是偏小？',
          questionList: ['165cm 100斤穿什么码？', '165cm 100斤穿什么码呀？', '这个版型偏大还是偏小？'],
          keyPoints: [['推荐M码'], ['推荐M码'], ['说明版型标准']],
        }),
      ],
      'similar',
    );

    expect(report.intraDuplicateCount).toBe(1);
    expect(report.intraDuplicates[0].id).toBe(40);
    expect(report.intraDuplicates[0].cleanedCount).toBe(2);
    expect(report.intraDuplicates[0].cleanedQuestionList.length).toBe(2);
    expect(report.intraDuplicates[0].cleanedKeyPoints.length).toBe(2);
    expect(report.intraDuplicates[0].removedQuestions).toEqual(['165cm 100斤穿什么码呀？']);
  });

  it('对全部内置问题库扫描时保持高精度，不出现误合并巨型分组', () => {
    const candidates: QaDedupCandidate[] = QAS.map((q, idx) => ({
      id: idx + 1,
      templateName: q.name,
      question: q.question,
      questionList: q.questionList,
      keyPoints: q.keyPoints,
      acceptedAnswer: q.acceptedAnswer,
      stage: q.stage,
      category: q.category,
      builtin: true,
      scriptCount: 0,
    }));

    const report = analyzeQaDuplicates(candidates, 'similar');
    expect(report.totalContents).toBe(QAS.length);
    for (const g of report.groups) {
      expect(g.items.length).toBeLessThanOrEqual(4);
    }
    expect(report.duplicateGroupCount).toBeLessThanOrEqual(15);
  });
});
