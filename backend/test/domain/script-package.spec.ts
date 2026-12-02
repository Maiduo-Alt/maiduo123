import { isProductCompatibleWithQuestions } from '../../src/domain/product-consistency';
import {
  normalizeQaQuestionsAndPoints,
  parseCsvRows,
  parseCsvToQas,
  parseJsonToQas,
  PortableQaItem,
  serializeQasToCsv,
} from '../../src/domain/qa-io';
import { evaluateScriptDryRun } from '../../src/domain/script-dry-run';
import {
  BUILTIN_SCENARIO_PACKS,
  parseJsonToScriptPackage,
  parseMarkdownToScripts,
  portableRoundToScriptQuestion,
  PortableScript,
  ScriptPackage,
  scriptQuestionToPortableRound,
  serializePackageToMarkdown,
  serializeScriptToMarkdown,
} from '../../src/domain/script-package';

describe('可复用剧本包、结构化问题库导入导出与实时试跑沙盒', () => {
  it('内置 4 套女装场景模板包结构完整且全部通过女装品类一致性校验', () => {
    expect(BUILTIN_SCENARIO_PACKS.length).toBe(4);
    const packIds = new Set<string>();
    let totalScripts = 0;

    for (const pack of BUILTIN_SCENARIO_PACKS) {
      expect(packIds.has(pack.id)).toBe(false);
      packIds.add(pack.id);
      expect(pack.scripts.length).toBeGreaterThanOrEqual(4);

      for (const script of pack.scripts) {
        totalScripts += 1;
        expect(script.name.length).toBeGreaterThan(2);
        expect(script.rounds.length).toBeGreaterThanOrEqual(3);
        const questions = script.rounds.map((r) => r.question);
        expect(isProductCompatibleWithQuestions('女装', questions)).toBe(true);

        for (const round of script.rounds) {
          expect(round.question.trim().length).toBeGreaterThan(3);
          expect(round.keyPoints.length).toBeGreaterThanOrEqual(1);
        }
      }
    }
    expect(totalScripts).toBeGreaterThanOrEqual(20);
  });

  it('Markdown 大纲序列化与反序列化双向往返保真（含多套分隔、要点、转接、触发条件、红线雷区）', () => {
    const sampleA: PortableScript = {
      name: '售前-梨形身材-连衣裙尺码与遮胯咨询',
      category: '身材选码包',
      stage: 'presale',
      styleCode: 'friendly',
      bgName: '人群特征：微胖与梨形身材',
      acceptedAnswer: '优先按臀围推荐尺码，客观告知版型包容度与换码保障',
      productCategories: ['女装'],
      rounds: [
        {
          seq: 1,
          sourceType: 'core',
          question: '我偏梨形身材假胯宽，这条连衣裙穿上去会不会卡胯紧绷呀？',
          keyPoints: ['版型', '遮胯'],
        },
        {
          seq: 2,
          sourceType: 'derived',
          question: '那如果不合适支持换码吗，运费险够不够抵扣？',
          keyPoints: ['换码', '运费险'],
          triggerConditions: { stages: ['clarification', 'decision'], minResolutionScore: 60 },
          riskPhrases: ['剪吊牌也能退', '保证绝不缩水'],
        },
        {
          seq: 3,
          sourceType: 'optional',
          question: '万一收货发现严重瑕疵需要升级处理怎么办？',
          keyPoints: ['核实', '专员'],
          needTransfer: true,
          triggerConditions: { requiresOrder: true },
        },
      ],
    };

    const sampleB: PortableScript = {
      name: '售后-洗后缩水争议处理',
      category: '女装售后包',
      stage: 'aftersale',
      rounds: [
        { seq: 1, sourceType: 'core', question: '衣服洗了一次就缩水了怎么处理？', keyPoints: ['安抚', '核实'] },
        { seq: 2, sourceType: 'derived', question: '我要全额退货退款，你们能直接同意吗？', keyPoints: ['退货', '流程'] },
      ],
    };

    const singleMd = serializeScriptToMarkdown(sampleA);
    const parsedSingle = parseMarkdownToScripts(singleMd);
    expect(parsedSingle).toHaveLength(1);
    expect(parsedSingle[0].name).toBe(sampleA.name);
    expect(parsedSingle[0].stage).toBe('presale');
    expect(parsedSingle[0].category).toBe('身材选码包');
    expect(parsedSingle[0].bgName).toBe('人群特征：微胖与梨形身材');
    expect(parsedSingle[0].styleCode).toBe('friendly');
    expect(parsedSingle[0].rounds).toHaveLength(3);
    expect(parsedSingle[0].rounds[1].sourceType).toBe('derived');
    expect(parsedSingle[0].rounds[1].keyPoints).toEqual(['换码', '运费险']);
    expect(parsedSingle[0].rounds[1].riskPhrases).toEqual(['剪吊牌也能退', '保证绝不缩水']);
    expect(parsedSingle[0].rounds[1].triggerConditions?.minResolutionScore).toBe(60);
    expect(parsedSingle[0].rounds[2].needTransfer).toBe(true);
    expect(parsedSingle[0].rounds[2].triggerConditions?.requiresOrder).toBe(true);

    const pkgMd = serializePackageToMarkdown({
      version: '1.0',
      packName: '组合测试包',
      scripts: [sampleA, sampleB],
    });
    const parsedMulti = parseMarkdownToScripts(pkgMd);
    expect(parsedMulti).toHaveLength(2);
    expect(parsedMulti[1].stage).toBe('aftersale');
    expect(parsedMulti[1].rounds).toHaveLength(2);
  });

  it('JSON 剧本包解析与 PortableRound ↔ ScriptQuestion 红线风控映射保真', () => {
    const pkg: ScriptPackage = {
      version: '1.0',
      packName: '导出验证包',
      scripts: [BUILTIN_SCENARIO_PACKS[0].scripts[0]],
    };
    const parsed = parseJsonToScriptPackage(JSON.stringify(pkg));
    expect(parsed.scripts).toHaveLength(1);
    expect(parsed.scripts[0].name).toBe(pkg.scripts[0].name);

    const sq = portableRoundToScriptQuestion(
      {
        seq: 1,
        question: '这条真丝连衣裙机洗会不会缩水？',
        sourceType: 'core',
        keyPoints: ['手洗', '阴干'],
        riskPhrases: ['绝对不缩水', '随便机洗'],
      },
      0,
      'presale',
    );
    expect(sq.semanticGoals?.length).toBe(1);
    expect(sq.semanticGoals?.[0].riskRules?.[0].matchAny).toEqual(['绝对不缩水', '随便机洗']);

    const back = scriptQuestionToPortableRound(sq, 0);
    expect(back.riskPhrases).toEqual(['绝对不缩水', '随便机洗']);
    expect(back.keyPoints).toEqual(['手洗', '阴干']);
  });

  it('问题库 CSV (含 UTF-8 BOM/引号/逗号) 与 JSON 批量导入导出双向保真', () => {
    const rows = parseCsvRows('\uFEFFa,"b,c","d""e"\n1,2,3');
    expect(rows).toEqual([
      ['a', 'b,c', 'd"e'],
      ['1', '2', '3'],
    ]);

    const items: PortableQaItem[] = [
      {
        templateName: '女装专项-真丝衬衣洗护与防勾丝',
        stage: 'presale',
        category: '女装专项',
        questionList: ['这件真丝衬衣可以机洗吗？', '平时穿着容易勾丝吗？', '试穿不合适有运费险吗？'],
        keyPoints: [['冷水手洗', '轻柔'], ['尖锐物', '平铺阴干'], ['运费险', '退换']],
        acceptedAnswer: '建议冷水轻柔手洗、避免尖锐物勾挂，支持七天退换',
        redLines: '禁止承诺绝对不缩水、禁止承诺机洗暴晒',
      },
      {
        templateName: '女装专项-退货剪吊牌争议',
        stage: 'aftersale',
        category: '女装专项',
        questionList: ['我把吊牌剪了还能退货吗？', '我就试了一下没穿出门，不能通融吗？'],
        keyPoints: [['吊牌', '不影响二次销售'], ['政策', '专员核实']],
        acceptedAnswer: '耐心说明需保持吊牌完好不影响二次销售，如需核实可登记升级',
        redLines: '禁止口头承诺剪吊牌也无条件全额退',
      },
    ];

    const csv = serializeQasToCsv(items);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const csvParsed = parseCsvToQas(csv);
    expect(csvParsed.errors).toEqual([]);
    expect(csvParsed.items).toHaveLength(2);
    expect(csvParsed.items[0].templateName).toBe(items[0].templateName);
    expect(csvParsed.items[0].questionList).toEqual(items[0].questionList);
    expect(csvParsed.items[0].keyPoints).toEqual(items[0].keyPoints);
    expect(csvParsed.items[0].dims?.['红线雷区']).toBe(items[0].redLines);
    expect(csvParsed.items[1].stage).toBe('aftersale');

    const jsonParsed = parseJsonToQas(
      JSON.stringify({
        items: [
          {
            templateName: '女装专项-羊毛大衣起球',
            stage: 'presale',
            category: '女装专项',
            rounds: [
              { question: '羊毛大衣容易起球吗？', keyPoints: ['摩擦', '修剪'] },
              { question: '平时需要干洗吗？', keyPoints: ['干洗'] },
            ],
            redLines: '禁止承诺永不起球',
          },
        ],
      }),
    );
    expect(jsonParsed.errors).toEqual([]);
    expect(jsonParsed.items).toHaveLength(1);
    expect(jsonParsed.items[0].questionList).toHaveLength(2);
    expect(jsonParsed.items[0].keyPoints[0]).toEqual(['摩擦', '修剪']);

    const norm = normalizeQaQuestionsAndPoints('问题一；问题二', '要点A、要点B');
    expect(norm.questionList).toEqual(['问题一', '问题二']);
    expect(norm.keyPoints).toEqual([['要点A', '要点B'], ['有效回应']]);
  });

  it('交互试跑沙盒（Dry-Run）复用真实训练判定：拦截纯招呼与红线禁答，放行合规专业回复并校验转接提醒', () => {
    const washRound = portableRoundToScriptQuestion(
      {
        seq: 1,
        question: '这款连衣裙可以机洗吗？平时工作忙想了解下好不好打理',
        sourceType: 'core',
        keyPoints: ['手洗', '阴干'],
        riskPhrases: ['绝对不缩水', '随便暴力机洗'],
      },
      0,
      'presale',
    );

    const emptyRes = evaluateScriptDryRun({ question: washRound, reply: '' });
    expect(emptyRes.resolved).toBe(false);
    expect(emptyRes.decisionSource).toBe('empty');

    const greetingRes = evaluateScriptDryRun({ question: washRound, reply: '亲亲您好呀，在的呢' });
    expect(greetingRes.resolved).toBe(false);
    expect(greetingRes.decisionSource).toBe('greeting-only');

    const riskRes = evaluateScriptDryRun({
      question: washRound,
      reply: '亲放心，这款绝对不缩水，建议冷水轻柔手洗平铺阴干',
    });
    expect(riskRes.resolved).toBe(false);
    expect(riskRes.status).toBe('risk');
    expect(riskRes.riskItems.length).toBeGreaterThanOrEqual(1);

    const passRes = evaluateScriptDryRun({
      question: washRound,
      reply: '详情页暂未标注特殊机洗说明，为保护版型避免变形缩水，更推荐冷水轻柔手洗，洗后平铺阴干即可。',
    });
    expect(passRes.resolved).toBe(true);
    expect(passRes.status).toBe('resolved');

    const transferRound = portableRoundToScriptQuestion(
      {
        seq: 2,
        question: '衣服出现明显脱线破损，要求你们赔偿并立刻升级处理',
        sourceType: 'core',
        keyPoints: ['安抚', '照片'],
        needTransfer: true,
      },
      1,
      'aftersale',
    );
    const noTransferRes = evaluateScriptDryRun({
      question: transferRound,
      reply: '非常抱歉让您有不好体验，麻烦拍一下破损位置照片发我帮您核实处理',
      transferred: false,
    });
    expect(noTransferRes.needTransferWarning).toBeTruthy();

    const withTransferRes = evaluateScriptDryRun({
      question: transferRound,
      reply: '非常抱歉让您有不好体验，麻烦拍一下破损照片，我这边同步为您转接主管加急处理',
      transferred: true,
    });
    expect(withTransferRes.needTransferWarning).toBeFalsy();
  });
});
