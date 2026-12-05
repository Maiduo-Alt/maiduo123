import { buildBuyerMeasurementReply, buyerMeasurements, hasBuyerProvidedMeasurements, isAskingForBuyerMeasurements } from '../../src/domain/buyer-measurements';

describe('模拟买家身材信息', () => {
  it('优先沿用本会话买家已提供的数据', () => {
    expect(buyerMeasurements(101, ['我158/92穿什么码'])).toMatchObject({ heightCm: 158, weightJin: 92 });
    expect(buyerMeasurements(101, ['我身高165厘米，体重55公斤'])).toMatchObject({ heightCm: 165, weightJin: 110 });
    expect(buyerMeasurements(101, ['我165/55kg']).heightCm).toBe(165);
    expect(buyerMeasurements(101, ['我165/55kg']).weightJin).toBe(110);
    expect(buyerMeasurements(101, ['身高1米65，体重110斤'])).toMatchObject({ heightCm: 165, weightJin: 110 });
  });
  it('生成数据在同一会话和恢复后稳定，不依赖其他会话', () => {
    const first = buyerMeasurements(201, []);
    expect(buyerMeasurements(201, [])).toEqual(first);
    expect(buyerMeasurements(201, [`我身高${first.heightCm}厘米，体重${first.weightJin}斤`])).toEqual(first);
    expect(buyerMeasurements(202, [])).not.toEqual(first);
    expect(buyerMeasurements(201, [])).toEqual(first);
  });
  it('只提供部分数据时保留已经提供的值', () => {
    expect(buyerMeasurements(201, ['身高165厘米']).heightCm).toBe(165);
    expect(buyerMeasurements(201, ['体重110斤']).weightJin).toBe(110);
  });
  it('准确识别各类索要客户身材数据的自然话术，且不误伤已推荐尺码的答复', () => {
    expect(isAskingForBuyerMeasurements('您的身高体重辛苦给我发一下，我这边给您推荐合适的尺码')).toBe(true);
    expect(isAskingForBuyerMeasurements('亲，身高体重多少呀？我帮您推荐尺码')).toBe(true);
    expect(isAskingForBuyerMeasurements('亲亲，方便说下身高体重和三围吗？')).toBe(true);
    expect(isAskingForBuyerMeasurements('麻烦提供一下您的身高体重哦')).toBe(true);
    expect(isAskingForBuyerMeasurements('根据您的身高体重，建议穿M码会比较合适的')).toBe(false);
  });
  it('准确识别买家是否已经提供身高体重', () => {
    expect(hasBuyerProvidedMeasurements(['亲，我158/92穿什么码'])).toBe(true);
    expect(hasBuyerProvidedMeasurements(['我身高162厘米，体重100斤'])).toBe(true);
    expect(hasBuyerProvidedMeasurements(['平时穿M你们家偏大吗'])).toBe(false);
  });
  it('梨形身材或客服索要三围时，真实生成并推送含三围的身材数据', () => {
    const standard = buyerMeasurements(201, ['穿什么码合适']);
    const pear = buyerMeasurements(201, ['梨形身材选哪个码']);
    expect(pear.bodyType).toBe('pear');
    expect(pear.hipCm).toBeGreaterThan(standard.hipCm);
    expect(pear.waistCm).toBeLessThan(standard.waistCm);

    // 1) 梨形身材：即便客服只问身高体重，买家也主动发出身高体重+三围
    const pearReply = buildBuyerMeasurementReply(201, ['亲，梨形身材选哪个码'], '您的身高体重辛苦给我发一下');
    expect(pearReply).toMatch(/身高\d+厘米，体重\d+斤，胸围\d+厘米，腰围\d+厘米，臀围\d+厘米/u);

    // 2) 常规身材 + 客服追问三围：买家直接补充三围
    const followupThree = buildBuyerMeasurementReply(
      201,
      ['亲，我158/92穿什么码'],
      '亲亲，方便提供一下腰围和臀围吗，这样推荐更准确',
    );
    expect(followupThree).toMatch(/^我胸围\d+厘米，腰围\d+厘米，臀围\d+厘米/u);

    // 3) 常规身材 + 客服仅问身高体重：发出身高体重
    const standardReply = buildBuyerMeasurementReply(201, ['平时穿M你们家偏大吗'], '您的身高体重辛苦给我发一下');
    expect(standardReply).toMatch(/^我身高\d+厘米，体重\d+斤，麻烦帮我参考一下尺码。$/u);
  });

  it('支持口语化索要身材数据及肩宽/常穿尺码提问', () => {
    expect(isAskingForBuyerMeasurements('亲亲您多高多重呀？')).toBe(true);
    expect(isAskingForBuyerMeasurements('平时穿什么码，大概多少斤呢？')).toBe(true);
    expect(isAskingForBuyerMeasurements('麻烦发下肩宽和三围，我帮您核对版型')).toBe(true);
    expect(isAskingForBuyerMeasurements('方便透露下身高体重吗？')).toBe(true);
    expect(isAskingForBuyerMeasurements('身高165建议拍M码哦')).toBe(false);
  });

  it('根据买家背景人设生成贴合特征的虚拟身材数据（小个子/高个子/微胖/宽肩）', () => {
    const petite = buyerMeasurements(301, ['我小个子穿会不会压个子呀？']);
    expect(petite.heightCm).toBeLessThanOrEqual(157);
    expect(petite.weightJin).toBeLessThanOrEqual(96);
    expect(petite.usualSize).toBe('S');

    const tall = buyerMeasurements(302, ['高个子穿袖长够不够呀？']);
    expect(tall.heightCm).toBeGreaterThanOrEqual(171);

    const curvy = buyerMeasurements(303, ['微胖大码穿会紧绷吗？']);
    expect(curvy.weightJin).toBeGreaterThanOrEqual(128);
    expect(['XL', 'XXL']).toContain(curvy.usualSize);

    const broad = buyerMeasurements(304, ['宽肩穿这款会显壮吗？']);
    const plain = buyerMeasurements(304, ['这款版型怎么样？']);
    expect(broad.bodyType).toBe('apple');
    expect(broad.shoulderCm).toBeGreaterThan(plain.shoulderCm);
  });

  it('客服追问肩宽或平时穿什么码时精准补充对应维度', () => {
    const firstAsk = buildBuyerMeasurementReply(
      401,
      ['这件版型偏大还是偏小？'],
      '亲亲，您多高多重，平时穿什么码呀？',
    );
    expect(firstAsk).toMatch(/我身高\d+厘米，体重\d+斤，平时一般穿[SMLX]{1,3}码/u);

    const followUpShoulder = buildBuyerMeasurementReply(
      401,
      ['我身高160厘米，体重104斤'],
      '亲亲，方便说下肩宽吗？',
    );
    expect(followUpShoulder).toMatch(/^我肩宽大概\d+厘米，麻烦帮我看看选什么码合适。$/u);
  });

  it('L4 专项回归：剧本名含微胖与梨形身材时生成高体重+三围，且当前问句高个子不被其他文本覆盖', () => {
    const s5074 = buildBuyerMeasurementReply(
      5074,
      ['发货时间大概多久？', '售前-微胖与梨形身材-咨询发货时间与当日截单'],
      '亲亲您多高多重呀？',
    );
    const s5074Metrics = buyerMeasurements(5074, ['发货时间大概多久？', '售前-微胖与梨形身材-咨询发货时间与当日截单']);
    expect(s5074Metrics.weightJin).toBeGreaterThanOrEqual(128);
    expect(s5074Metrics.bodyType).toBe('pear');
    expect(s5074).toMatch(/身高\d+厘米，体重1[2-4]\d斤，胸围\d+厘米，腰围\d+厘米，臀围\d+厘米/u);

    const s5070Metrics = buyerMeasurements(5070, [
      '你好呀，请问高个子穿袖长和下摆长度够不够，平时会不会显短？',
      '小个子穿会不会压个子？',
    ]);
    expect(s5070Metrics.heightCm).toBeGreaterThanOrEqual(171);
  });
});



