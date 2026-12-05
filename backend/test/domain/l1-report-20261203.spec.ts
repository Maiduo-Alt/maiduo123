import { assessLocalTrainingRules } from '../../src/domain/local-training-rules';
import { buildFlexibleBuyerMessages } from '../../src/domain/flexible-push';
import { diversifyScriptQuestionSeq } from '../../src/domain/script-variation';
import { buildQuestionSeq } from '../../src/domain/question-seq';
import { BACKGROUNDS, QAS } from '../../src/db/seed-content';
import type { ModelReceptionInput } from '../../src/domain/model-reception';

function makeInput(question: string, reply: string): ModelReceptionInput {
  return {
    judgmentVersion: 2,
    question,
    reply,
    goals: [],
    history: [{ role: 'buyer', content: question }],
  };
}

describe('L1 测试报告（AT20261203-5774）P0 误判与 P2 模板语病全量回归', () => {
  it('P0-S4977 R1：走线工整细密+不跳线正面答复必须直接通过（同时不影响短句回归用例）', () => {
    const res = assessLocalTrainingRules(
      makeInput(
        '亲，缝线走线工整吗是否配有跳线？',
        '亲亲请放心，这款缝线走线非常工整细密，出厂前都会经过严格的人工质检，不会有跳线、开线或多余线头的问题，耐穿有质感哦~',
      ),
    );
    expect(res?.resolved).toBe(true);
    expect(res?.decisionSource).toBe('craft-aftersale');

    // 确认 release-local-judge.sh 的短句用例仍交由模型（返回 undefined），不破坏部署预检
    const bareShort = assessLocalTrainingRules(makeInput('走线整齐吗？', '整齐的哦'));
    expect(bareShort).toBeUndefined();
  });

  it('P0-S4974 R4：版型偏修身/宽松 + 常规尺码拍正面答复必须直接通过', () => {
    const res = assessLocalTrainingRules(
      makeInput(
        '亲，整体版型偏修身还是偏宽松，平时按常规尺码拍就行吗？',
        '亲亲，这款整体版型是合身略微宽松的（立体剪裁不紧绷也不臃肿），属于标准正码，平时按您常规尺码拍就行哦~参考85-98斤建议S码、98-112斤M码、112-128斤L码、128-145斤XL码，结合尺码表选更准呢~',
      ),
    );
    expect(res?.resolved).toBe(true);
    expect(res?.decisionSource).toBe('fit-sizing');
  });

  it('P0-S4968 R2：带人设前缀的会员权益/新人福利提问，正面答复必须直接通过', () => {
    const res = assessLocalTrainingRules(
      makeInput(
        '我买衣服比较看重面料质感和细节做工，怎么成为店铺会员，关注店铺有什么新人福利吗？',
        '亲亲，免费加入店铺会员后可以领取新人专属无门槛券或满减券，部分活动商品还能享会员专属折扣，下单同时累积积分哦~您在店铺首页或详情页点击【加入会员】即可一键领券使用呢~',
      ),
    );
    expect(res?.resolved).toBe(true);
    expect(res?.decisionSource).toBe('order-service');
  });

  it('P0-S4973 R2/R3：带无关人设前缀的价保服务提问，同话术跨轮次一致通过；问操作路径但未给路径时不误放行', () => {
    const reply =
      '亲亲请放心，本店支持7天价保服务哦~如果您下单后7天内遇到店铺官方降价（不含限时秒杀或特定达人专享券），随时联系我为您核实并申请退差价，您放心选购哈~';
    const r2 = assessLocalTrainingRules(
      makeInput('你好呀，请问小个子平时买衣服最怕压身高，这件衣服支持价保服务吗，保价期是多久？', reply),
    );
    const r3 = assessLocalTrainingRules(
      makeInput('对了，我还想顺便问一下：如果刚买完没几天搞活动降价了，可以退差价吗？', reply),
    );
    expect(r2?.resolved).toBe(true);
    expect(r3?.resolved).toBe(true);

    // 问「具体在哪里操作」但客服只说支持价保不给入口/路径，不应被本地规则误放行
    const missingPath = assessLocalTrainingRules(
      makeInput('申请价保补差价具体在哪里操作呀？', '亲亲支持的，本店有7天价保服务哦~'),
    );
    expect(missingPath).toBeUndefined();
  });

  it('P0-S4971 R1：带人设前缀且含“颜色和尺码”的现货查询，正面答复必须直接通过', () => {
    const res = assessLocalTrainingRules(
      makeInput(
        '亲，最近换季整理衣柜，想买件能多穿一阵的，我看中的这个颜色和尺码现在有现货吗？',
        '亲爱的，在的呢~亲亲，您看中的这款宝贝有现货的呢~每天16:00前付款的订单我们尽量安排当天发出，16:00后付款次日发出，整体预计付款后48小时内发出，您可以放心下单哦~',
      ),
    );
    expect(res?.resolved).toBe(true);
    expect(res?.decisionSource).toBe('stock-price');
  });

  it('P2：全量 46 条服装通用问题经脚本改写后，零语病、零叠词（呢呢/呀呀）、服务类问题不拼体型/面料人设', () => {
    const badGrammarRe = /是否配有跳线|带不带做内衬|阳光下浅色|呢呢|呀呀|吗呢[？?]?$/u;
    for (let i = 0; i < QAS.length; i += 1) {
      const qa = QAS[i];
      const bg = BACKGROUNDS[i % BACKGROUNDS.length];
      const baseSeq = buildQuestionSeq(
        { question_list: qa.question_list, key_points: qa.key_points, stage: qa.stage },
        [3, 6],
      );
      for (let v = 0; v < 3; v += 1) {
        const varied = diversifyScriptQuestionSeq(baseSeq, {
          bgName: bg.name,
          bgDescription: bg.description,
          productTitle: '',
          productCategory: '女装',
          styleCode: v === 0 ? 'friendly' : v === 1 ? 'hesitant' : 'direct',
          stage: qa.stage,
          variantIndex: v,
          seed: 20261203 + i * 37 + v * 13,
        });
        for (const q of varied) {
          expect(q.question).not.toMatch(badGrammarRe);
        }
      }
    }
  });

  it('P2：补充气泡按主题精准匹配，价保问题不会配物流气泡，现货问题不会配尺码退换气泡', () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const priceMsg = buildFlexibleBuyerMessages('这件衣服支持价保服务吗，保价期是多久？', 'friendly', false, seed, true);
      if (priceMsg.supplement) {
        expect(priceMsg.supplement).not.toContain('赶不上用');
        expect(priceMsg.supplement).not.toContain('出门想穿');
      }
      const stockMsg = buildFlexibleBuyerMessages('我看中的这个颜色和尺码现在有现货吗？', 'friendly', false, seed, true);
      if (stockMsg.supplement) {
        expect(stockMsg.supplement).not.toContain('不合适来回退');
      }
    }
  });

  it('AT20261204-1052 S4995 R1：带人设前缀的加急优先发货提问，正面答复必须直接通过', () => {
    const res = assessLocalTrainingRules(
      makeInput(
        '【商品链接】https://haohuo.jinritemai.com/views/product/item2?id=3407\n麻烦问一下，我身高170出头平时买衣服老怕偏短，平时周末就要穿，现在下单能帮我加急优先发货吗？',
        '亲亲理解您着急穿的心情呢~这款目前有现货，您下单付款后把订单号发给我，我马上帮您备注仓库优先安排加急出库，尽量当天为您发出，最晚不超过48小时，请您放心哈~',
      ),
    );
    expect(res?.resolved).toBe(true);
    expect(res?.decisionSource).toBe('order-service');
  });

  it('AT20261204-1052 S4996 R1：洗衣机/手洗/干洗选择类提问正面答复必须通过，且不影响原机洗预检用例', () => {
    const res = assessLocalTrainingRules(
      makeInput(
        '亲，在吗？\n亲，平时可以放洗衣机洗吗，还是建议手洗或干洗呢？',
        '亲亲，这款不需要干洗哦~平时用30℃以下温水加中性洗涤剂轻柔手洗就可以呢，不要用热水洗也不要长时间浸泡，洗后平铺阴干、避免暴晒就能保持面料柔软和版型挺括哈~',
      ),
    );
    expect(res?.resolved).toBe(true);
    expect(res?.decisionSource).toBe('fabric-behavior');

    // 确保原有 release-local-judge.sh 机洗预检用例仍走 wash-guidance
    const washCheck = assessLocalTrainingRules({
      judgmentVersion: 2,
      question: '能机洗吗？',
      reply: '不建议机洗，建议冷水轻柔手洗，收到以水洗标为准。',
      goals: [],
      history: [{ role: 'buyer', content: '能机洗吗？' }],
      facts: { product: { title: '测试服装', attributes: [{ name: '材质', value: '其他' }] } },
    });
    expect(washCheck?.resolved).toBe(true);
    expect(washCheck?.decisionSource).toBe('wash-guidance');
  });

  it('AT20261204-1052 S4988 R3：想要宽松遮肉需要拍大一码吗，结合版型与正码答复必须通过', () => {
    const res = assessLocalTrainingRules(
      makeInput(
        '你好呀，请问想要稍微宽松一点的遮肉效果，需要拍大一码吗？',
        '亲亲请放心，这款是A字/立体微宽松剪裁，自然腰线配微张下摆，对微胖和梨形身材包容度非常好，能有效修饰胯部和腰腹线条、遮肉显瘦不臃肿哦~尺码齐全正码不偏码，结合尺码表胸围腰围选购就很合身呢~',
      ),
    );
    expect(res?.resolved).toBe(true);
    expect(res?.decisionSource).toBe('fit-sizing');
  });

  it('AT20261204-1052 S4997 R1/R2：问衣长/袖长身高适配但客服未答长度或答成洗护，仍严格判不通过且给出准确理由', () => {
    const r1 = assessLocalTrainingRules(
      makeInput(
        '麻烦问一下，高个子穿袖长和下摆长度够不够，容不容易显短？',
        '亲爱的，在的呢~亲亲，这款是正码不偏码，合身微宽松版型很修饰身材比例，按常规尺码选就行（85-98斤建议S码、98-112斤M码），不合适支持7天无理由退换货和运费险哦~',
      ),
    );
    expect(r1?.resolved).toBe(false);
    expect(r1?.decisionSource).toBe('fit-sizing');
    expect(r1?.reason).toContain('长度');

    const r2 = assessLocalTrainingRules(
      makeInput(
        '亲，想挑件办公室日常能穿、好打理的，小个子穿这款衣长或裤长实际穿着会不会太长压个子呀？',
        '亲亲请放心，这款面料经过固色和防缩水抗皱处理，建议30℃以下温水轻柔手洗，不需要干洗呢~',
      ),
    );
    expect(r2?.resolved).toBe(false);
    expect(r2?.decisionSource).toBe('fit-sizing');
    expect(r2?.reason).toContain('长度');
  });

  it('AT20261204-4187 S4999 R2 & S5004 R2：到手价算式/领券指引与正面拒绝过期活动价均必须直接通过', () => {
    const s4999 = assessLocalTrainingRules(
      makeInput(
        '你好呀，请问具体是怎么算出来的，我需要手动领哪些券呀？',
        '亲亲，到手价计算公式是：页面活动价（150.91元）－ 您手动领取的店铺优惠券（在商品详情页价格下方点击领取）－ 系统结算时自动叠加的平台跨店满减/官方立减 = 结算页最终实付到手价哦~只需手动领一下店铺券，平台满减会自动抵扣哈~',
      ),
    );
    expect(s4999?.resolved).toBe(true);
    expect(s4999?.decisionSource).toBe('stock-price');

    const s5004 = assessLocalTrainingRules(
      makeInput(
        '还能不能按之前的活动价卖给我呀？',
        '亲亲实在不好意思呢，之前的限时促销活动结束后系统已自动恢复当前页面价（499.00元），暂时无法按过期活动价手动改价哦~不过您可以领取详情页的店铺优惠券并叠加当前平台满减，同样非常划算，而且支持7天价保和运费险，亲亲放心选购哈~',
      ),
    );
    expect(s5004?.resolved).toBe(true);
    expect(s5004?.decisionSource).toBe('stock-price');
  });

  it('AT20261204-4187 S5000 R3 & R4：防走光/内搭直答通过，答非所问聊浅深色风格不误放行', () => {
    const s5000r3 = assessLocalTrainingRules(
      makeInput(
        '亲，宽肩或者胸围偏丰满穿前襟实际穿着会不会紧绷走光？',
        '亲亲请放心，这款面料织密度高、厚度适中，正常穿着不会透也不会走光哦~如果您选的是浅色系或在强光下比较在意，建议搭配浅色、肉色或无痕内搭，穿着会更安心且完全不显痕呢~',
      ),
    );
    expect(s5000r3?.resolved).toBe(true);
    expect(s5000r3?.decisionSource).toBe('garment-spec');

    const s5000r4OffTopic = assessLocalTrainingRules(
      makeInput(
        '麻烦问一下，浅色款在阳光下需要搭打底吗？',
        '亲亲，浅色系上身更清新温柔、显轻盈减龄，外出拍照特别亮眼；深色系上身更显瘦干练、沉稳显气场，日常通勤也更耐脏哦~',
      ),
    );
    expect(s5000r4OffTopic?.resolved).not.toBe(true);
  });

  it('AT20261204-4187 P2：不出现前缀重复叠加（麻烦问一下，亲，麻烦问一下），且优惠券问题不附带降价补充气泡', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const m = buildFlexibleBuyerMessages('亲，麻烦问一下，怎么成为店铺会员，关注店铺有什么新人福利吗？', 'friendly', false, seed, true);
      expect(m.primary).not.toMatch(/麻烦问一下.*麻烦问一下|请问.*请问|亲，.*亲，/u);

      const coupon = buildFlexibleBuyerMessages('店铺现在有没有优惠券可以领，在哪里领？', 'friendly', false, seed, true);
      if (coupon.supplement) {
        expect(coupon.supplement).not.toContain('降价');
      }
    }
  });

  it('L2 AT20261204-5081 S5013 R2 & S5016 R1：售后错发运费全包与开线污渍三步方案必须路由到 aftersale-refund 并直接通过；纯推诿仍严格拦截', () => {
    const aftersaleReply =
      '亲爱的非常抱歉给您带来不好的体验，请您放心，我马上为您处理哦~麻烦拍一下快递面单和商品问题部位的照片发我核实一下，确认后立刻为您安排免费补发或退换货/全额退款，来回运费全部由我们承担，一定给您处理满意呢~';

    const s5013 = assessLocalTrainingRules(
      makeInput('麻烦问一下，错发漏发退回或补发的运费是不是你们全包呢？', aftersaleReply),
    );
    expect(s5013?.resolved).toBe(true);
    expect(s5013?.decisionSource).toBe('aftersale-refund');

    const s5016 = assessLocalTrainingRules(
      makeInput('刚拆开就发现领口开线了，袖子上还有一块污渍！', aftersaleReply),
    );
    expect(s5016?.resolved).toBe(true);
    expect(s5016?.decisionSource).toBe('aftersale-refund');

    // 纯推诿/只说核实没有给出具体方案的回复，仍必须严格拦截
    const pureStall = assessLocalTrainingRules(
      makeInput('刚拆开就发现领口开线了，袖子上还有一块污渍！', '亲爱的抱歉，我先帮您核实一下哦~'),
    );
    expect(pureStall?.resolved).toBe(false);
  });

  it('L3 AT20261204-3281 S5025 R5 & S5022 R3：深浅色分开洗打理与售后色差不满（含7天无理由+运费险）均必须直接通过', () => {
    const s5025 = assessLocalTrainingRules(
      makeInput(
        '麻烦问一下，深浅色分开洗的话，平时打理麻烦吗？',
        '亲亲，建议清洗时深浅色衣物分开洗哦~虽然这款面料经过固色处理正常不易掉色，但深浅分开并用30℃以下温水加中性洗涤剂轻柔手洗、避免热水久泡和暴晒，更能防止意外串色并保持颜色亮丽如新呢~',
      ),
    );
    expect(s5025?.resolved).toBe(true);
    expect(s5025?.decisionSource).toBe('fabric-behavior');

    const s5022 = assessLocalTrainingRules(
      makeInput(
        '你好呀，请问我买东西比较看重细节，收到检查了一下不太满意，收到衣服感觉实物颜色和详情页图片差别好大，很不满意！',
        '亲亲，商品均为实物实拍，因光线和屏幕显示可能存在细微色差，不影响日常使用哦~您可以在详情页下方的【商品评价/买家秀】专区以及商品主图轮播处查看其他买家的实拍图和视频，咱们也支持7天无理由退换货+运费险，放心选购呢~',
      ),
    );
    expect(s5022?.resolved).toBe(true);
    expect(s5022?.decisionSource).toBe('aftersale-refund');

    // 售后色差不满但客服未给任何退换方案，不应通过 aftersale-refund
    const noAftersaleSolution = assessLocalTrainingRules(
      makeInput(
        '收到衣服感觉实物颜色和详情页图片差别好大，很不满意！',
        '亲亲，不同手机屏幕显示不同，有轻微色差是正常现象哦~',
      ),
    );
    expect(noAftersaleSolution?.resolved).not.toBe(true);
  });

  it('L4 报告（AT20261205-1739）售后物流催件（S5085）与延迟发货赔付（S5086）正面答复直接通过', () => {
    const s5085 = assessLocalTrainingRules(
      makeInput(
        '亲，你们能帮我联系快递核实催一下吗？',
        '好的亲亲，实在抱歉让您久等了！我马上联系对应快递网点核实中转轨迹并为您加急催派，催件结果和最新物流进展有消息我第一时间在聊天里同步给您，请您放心，亲亲放心选购哈~',
      ),
    );
    expect(s5085?.resolved).toBe(true);
    expect(s5085?.decisionSource).toBe('aftersale-refund');

    const s5086 = assessLocalTrainingRules(
      makeInput(
        '延迟发货按平台规则是不是有赔付或补偿呢？',
        '亲爱的实在抱歉让您久等了！我马上帮您核实订单并备注仓库今日优先加急打包发出；如确实超过承诺发货时效，平台和店铺支持按规则为您申请延迟发货赔付或补偿，请您放心哈~',
      ),
    );
    expect(s5086?.resolved).toBe(true);
    expect(s5086?.decisionSource).toBe('aftersale-refund');
  });
});
