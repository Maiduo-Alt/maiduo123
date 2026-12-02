import { evaluateWithModels, ModelReceptionInput } from '../../src/domain/model-reception';

const input: ModelReceptionInput = {
  question: '可以机洗吗？', goals: [{ id: 'wash', points: [{ id: 'label', label: '以洗标为准' }] }],
  history: [{ role: 'buyer', content: '可以机洗吗？' }], reply: '请以洗标为准',
};
const result = { resolved: true, reason: '已说明依据', matchedPoints: [{ goalId: 'wash', pointIds: ['label'] }], buyerReply: '好的，谢谢。' };

it('优先使用 GLM，并核验目标编号', async () => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
  expect(await evaluateWithModels(input, { glmKey: 'test', deepseekKey: 'test' }, mock as any)).toMatchObject({ provider: 'glm', ...result });
  expect(mock).toHaveBeenCalledTimes(1);
});

it('GLM 失败时使用 DeepSeek，两个服务都失败时返回明确错误', async () => {
  const mock = jest.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
  expect((await evaluateWithModels(input, { glmKey: 'test', deepseekKey: 'test' }, mock as any)).provider).toBe('deepseek');
  expect(mock.mock.calls[1][0]).toContain('api.deepseek.com');
  await expect(evaluateWithModels(input, { glmKey: 'test' }, jest.fn().mockResolvedValue({ ok: false }) as any)).rejects.toThrow('模型服务不可用');
});

it('拒绝模型编造的目标编号', async () => {
  const invalid = { ...result, matchedPoints: [{ goalId: 'unknown', pointIds: ['label'] }] };
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(invalid) } }] }) });
  await expect(evaluateWithModels(input, { glmKey: 'test' }, mock as any)).rejects.toThrow('模型服务不可用');
});

it('新版模型判定必须引用真实答复证据，缺证据时切换备用提供方', async () => {
  const modern = { ...input, judgmentVersion: 2 as const, reply: '不需要专门干洗' };
  const valid = { ...result, evidence: ['不需要专门干洗'] };
  const mock = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ ...valid, evidence: ['可以机洗'] }) } }] }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(valid) } }] }) });
  expect(await evaluateWithModels(modern, { glmKey: 'test', deepseekKey: 'test' }, mock as any)).toMatchObject({ provider: 'deepseek', evidence: ['不需要专门干洗'] });
});

it.each([[[]], [['不是客服原话']]])('本地模型无法引用有效片段时显示完整答复原文：%j', async (evidence) => {
  const fetchMock = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ ...result, evidence }) } }],
  }) });
  const judged = await evaluateWithModels({ ...input, judgmentVersion: 2 },
    { local: { url: 'http://local.test/v1/chat/completions', model: 'qwen' } }, fetchMock as any);
  expect(judged).toMatchObject({ provider: 'local', resolved: true, evidence: [input.reply] });
  expect(judged.reason).toContain('客服整句原文');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('本地判定示例和本次会话输入保持分离', async () => {
  const current = { ...input, judgmentVersion: 2 as const, reply: '我帮您查一下。' };
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({
      resolved: false, reason: '只承诺查询', evidence: [], matchedPoints: [],
    }) } }],
  }) });
  const verdict = await evaluateWithModels(current, { local: { url: 'http://local.test', model: 'qwen' } }, mock as any);
  const sent = JSON.parse(mock.mock.calls[0][1].body);
  const latest = sent.messages.at(-1);
  expect(latest.role).toBe('user');
  expect(JSON.parse(latest.content)).toEqual({ question: current.question, reply: current.reply, goals: current.goals });
  expect(sent.messages).toHaveLength(2);
  expect(verdict).toMatchObject({ resolved: false, evidence: [] });
});

it('本地判定使用固定采样设置，单次请求保留模型的未解决结论', async () => {
  const current = { ...input, goals: [], judgmentVersion: 2 as const, reply: '我帮您查一下。' };
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({
      resolved: false, reason: '只承诺查询', evidence: [], matchedPoints: [],
    }) } }],
  }) });
  const verdict = await evaluateWithModels(current, { local: { url: 'http://local.test', model: 'qwen' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: false, matchedPoints: [], evidence: [] });
  expect(mock).toHaveBeenCalledTimes(1);
  const sent = JSON.parse(mock.mock.calls[0][1].body);
  expect(sent).toMatchObject({ temperature: 0, seed: 42, max_tokens: 192 });
  expect(sent.messages[0].content).toContain('确认前轻柔手洗');
  expect(sent.response_format).toMatchObject({
    type: 'json_schema',
    json_schema: { schema: { required: ['resolved', 'reason', 'evidence'], additionalProperties: false } },
  });
});

it.each([[undefined], [[{ goalId: 'invented', pointIds: ['invented'] }]]])(
  '本地无目标题忽略多余目标输出：%j', async (matchedPoints) => {
    const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
      choices: [{ message: { content: JSON.stringify({
        resolved: true, reason: '有实质答复', evidence: [input.reply], matchedPoints,
      }) } }],
    }) });
    const parsed = await evaluateWithModels({ ...input, goals: [], judgmentVersion: 2 },
      { local: { url: 'http://local.test', model: 'qwen' } }, mock as any);
    expect(parsed).toMatchObject({ resolved: true, matchedPoints: [], evidence: [input.reply] });
    expect(JSON.parse(mock.mock.calls[0][1].body).messages[0].content).not.toContain('matchedPoints');
  }
);

it('本地有目标的题仍拒绝未知目标', async () => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({
      ...result, matchedPoints: [{ goalId: 'unknown', pointIds: ['label'] }],
    }) } }],
  }) });
  await expect(evaluateWithModels({ ...input, judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen' } }, mock as any)).rejects.toThrow('模型服务不可用');
});

it('本地 JSON 生成被截断时保留具体失败原因', async () => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ finish_reason: 'length', message: { content: '{"resolved":false' } }],
  }) });
  const onFailure = jest.fn();
  await expect(evaluateWithModels({ ...input, goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen', onFailure } }, mock as any)).rejects.toThrow('模型服务不可用');
  expect(onFailure).toHaveBeenCalledWith(expect.stringContaining('达到长度上限'));
});

it.each([
  ['我帮您查一下。', true, false],
  ['整齐的哦', false, true],
])('0.5B 首判通过后独立核对空泛承诺：%s', async (reply, onlyPromise, resolved) => {
  const response = (content: object) => ({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify(content) } }],
  }) });
  const mock = jest.fn().mockResolvedValueOnce(response({
    resolved: true, reason: '首判通过', evidence: [reply], matchedPoints: [],
  })).mockResolvedValueOnce(response({ onlyPromise }));
  const verdict = await evaluateWithModels({ ...input, reply, goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen2.5:0.5b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved, evidence: resolved ? [reply] : [] });
  expect(mock).toHaveBeenCalledTimes(2);
  expect(mock.mock.calls[1][1].signal).toBe(mock.mock.calls[0][1].signal);
  const review = JSON.parse(mock.mock.calls[1][1].body);
  expect(review.messages[1].content).toBe(reply);
  expect(review.messages[0].content).not.toContain('首判通过');
});

it('本地 Qwen3 关闭思考模式，使用单次结构化判定', async () => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({
      resolved: true, reason: '已回答', evidence: [input.reply],
    }) } }],
  }) });
  const judged = await evaluateWithModels({ ...input, goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(judged.resolved).toBe(true);
  expect(mock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(mock.mock.calls[0][1].body)).toMatchObject({
    reasoning_effort: 'none', response_format: { type: 'json_schema' },
  });
});

it('本地 Qwen3 保留开放题首判，不再自动翻转有引文的拒答', async () => {
  const reply = '我帮您查一下';
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ resolved: false, reason: '仅承诺核实', evidence: [reply] }) } }],
  }) });
  const verdict = await evaluateWithModels({ ...input, question: '走线整齐吗？', reply, history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: false, evidence: [reply] });
  expect(mock).toHaveBeenCalledTimes(1);
});

it.each([
  ['实物和详情页图片色差大吗？', '图片光线和屏幕可能产生细微色差，如果收到不合适可以联系客服。', true],
  ['实物和详情页图片色差大吗？', '这款用的是聚酯纤维，收到不合适可以联系客服。', false],
  ['实物跟主图颜色差得多吗？', '看着基本一样，手机上显示可能略深一点。', true],
  ['这件有明显色差吗？', '色差这块我帮您查一下，您先等等。', false],
  ['这件实物色差明显吗？', '看起来几乎一样，同一件在同样光线下和主图差得特别多。', false],
  ['实物和详情页图片色差大吗？', '面料跟上款基本一样。', false],
])('单一色差问题按固定规则判断：%s %s', async (question, reply, expected) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: expected, decisionSource: 'color-difference' });
  expect(mock).not.toHaveBeenCalled();
});

it.each([
  ['实物和详情页图片色差大吗？', '肉眼看上去还原得挺到位。'],
  ['色差大吗？还有多久发货？', '基本一样。'],
])('未覆盖的色差表达或复合问题仍交给模型：%s', async (question, reply) => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ resolved: false, reason: '模型判定', evidence: [] }) } }],
  }) });
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict.decisionSource).toBeUndefined();
  expect(mock).toHaveBeenCalledTimes(1);
});

const trainingProduct = { product: { title: '测试服装', attributes: [{ name: '材质', value: '其他' }] } };

it.each([
  ['买家秀在哪里看？', '在评价区选择晒图就能看。', 'media-location'],
  ['实拍视频在哪里看？', '商品详情页的主图轮播里可以看实拍视频。', 'media-location'],
  ['买家秀或实拍视频在哪里看？', '详情页下滑看实拍，评价区选晒图；视频以实际页面为准。', 'media-location'],
  ['是聚酯纤维吗？', '是的哈，聚酯纤维的面料。', 'material-details'],
  ['含棉量多少？', '这款用的是聚酯纤维，不含棉。', 'material-details'],
])('明确的查看路径或成分回答直接通过：%s %s', async (question, reply, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: true, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});

it.each([
  ['要不要干洗？', '不需要专门干洗，可以按洗标要求轻柔清洗。', 'dry-clean-required'],
  ['这款需要干洗吗？', '需要干洗。', 'dry-clean-required'],
  ['如果想穿得休闲一些，鞋子可以怎么搭配呢？', '鞋子配乐福鞋、尖头平底鞋或短靴都很搭。', 'shoe-styling'],
  ['想穿得休闲点，鞋子怎么搭配？', '浅色帆布鞋就很合适。', 'shoe-styling'],
  ['想穿得休闲点，鞋子怎么搭配？', '乐福鞋、尖头平底鞋或短靴都可以。', 'shoe-styling'],
  ['休闲一点配哪种鞋呢？', '小白鞋或帆布鞋。', 'shoe-styling'],
])('正面回答干洗要求或休闲鞋搭配时直接判定：%s %s', async (question, reply, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: true, decisionSource });
  expect(verdict.evidence?.some((fragment) => reply.includes(fragment))).toBe(true);
  expect(mock).not.toHaveBeenCalled();
});

it.each([
  ['要不要干洗？', '可以干洗。', trainingProduct],
  ['可以干洗吗？', '不用专门干洗。', trainingProduct],
  ['要不要干洗？', '我先查一下洗标。', trainingProduct],
  ['要不要干洗？', '不需要干洗但必须干洗。', trainingProduct],
  ['要不要干洗？', '不用专门干洗。', { product: { attributes: [{ name: '洗涤说明', value: '只能干洗' }] } }],
  ['要不要干洗，还是可以机洗？', '不用干洗。', trainingProduct],
  ['休闲风格的鞋子怎么搭配？', '短款针织开衫更合适。', trainingProduct],
  ['休闲风格的鞋子怎么搭配？', '不推荐搭乐福鞋。', trainingProduct],
  ['休闲风格的鞋子怎么搭配？', '乐福鞋就不合适。', trainingProduct],
  ['休闲一点配哪种鞋呢？', '店里也有乐福鞋，今天缺货。', trainingProduct],
  ['休闲一点配哪种鞋呢？', '乐福鞋多少钱？', trainingProduct],
  ['休闲一点，外套和鞋子怎么搭配？', '鞋子建议选乐福鞋。', trainingProduct],
])('缺少结论、相互矛盾或只答部分时不直接放行：%s %s', async (question, reply, facts) => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ resolved: false, reason: '模拟模型未判通过', evidence: [] }) } }],
  }) });
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2, facts },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict.decisionSource).toBeUndefined();
  expect(mock).toHaveBeenCalledTimes(1);
});

const declaredBlend = { product: { title: '棉感衬衫', attributes: [{ name: '成分', value: '65%棉，35%聚酯纤维' }] } };
const partlyDeclaredMaterial = { product: { title: '棉感衬衫', attributes: [{ name: '材质', value: '其他纤维22%' }] } };

it.each([
  ['含棉量多少？', '商品页只标注材质其他纤维22%，确实无单独含棉量数据，暂时无法给准确数字。'],
  ['含棉量大概多少呀？', '详情页没有明确含棉量，我可以核对成分标签后回复您。'],
  ['还有个问题，麻烦直接说下：这款是聚酯纤维的吗？', '商品详情没有注明是否含聚酯纤维，可以帮您核对标签。'],
  ['还有，含棉量大概多少呢？', '商品详情未单独标注含棉量，可帮您确认。'],
])('商品资料缺项与系统转场问法仍按实际成分问题判断：%s %s', async (question, reply) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2, facts: partlyDeclaredMaterial },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: true, decisionSource: 'material-details' });
  expect(verdict.evidence?.every((part) => reply.includes(part))).toBe(true);
  expect(mock).not.toHaveBeenCalled();
});

it.each([
  ['是聚酯纤维吗？', '我帮您看标签确认是否含聚酯纤维。', partlyDeclaredMaterial],
  ['是聚酯纤维吗？', '商品详情没有明确含棉量，我帮您确认。', partlyDeclaredMaterial],
  ['是聚酯纤维吗？', '商品详情没有注明是否含聚酯纤维。', declaredBlend],
  ['是聚酯纤维吗？', '我看了商品详情，没有注明含有聚酯纤维。', declaredBlend],
  ['含棉量多少？', '商品页可能没有标注含棉量。', partlyDeclaredMaterial],
  ['还有，含棉量多少，另外多久发货？', '详情页没有明确含棉量。', partlyDeclaredMaterial],
])('查标签承诺、不同成分问题或已标注内容不由缺项规则放行：%s %s', async (question, reply, facts) => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ resolved: false, reason: '模拟模型判定', evidence: [] }) } }],
  }) });
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2, facts },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict.decisionSource).toBeUndefined();
  expect(mock).toHaveBeenCalledTimes(1);
});

it.each([
  ['这款含多少棉呢？', '大约65%。', declaredBlend],
  ['这款是聚酯纤维的吗？', '是的，含有聚酯纤维。', declaredBlend],
  ['这款含多少棉？', '详情页没有单独标注含棉量。', { product: { title: '棉感衬衫', attributes: [{ name: '面料', value: '混纺' }] } }],
  ['这款是不是涤纶？', '对的哈。', { product: { title: '棉感衬衫', attributes: [] } }],
  ['含棉量是多少？', '有55%的棉。', { product: { attributes: [{ name: '棉含量', value: '55%' }] } }],
  ['是聚酯纤维吗？', '不是哦，这款是纯棉。', { product: { attributes: [{ name: '面料', value: '纯棉' }] } }],
])('成分规则接受符合商品资料或明确说明缺项的回答：%s %s', async (question, reply, facts) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2, facts },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: true, decisionSource: 'material-details' });
  expect(mock).not.toHaveBeenCalled();
});

it.each([
  ['这款含多少棉？', '差不多80%。'],
  ['这款含多少棉？', '不含棉。'],
  ['这款含多少棉？', '65%棉，不过实际是80%棉。'],
  ['这款含多少棉？', '65%棉或80%棉。'],
  ['这款透气吗，含多少棉？', '65%。'],
  ['这款含多少棉？', '详情页没有标注含棉量。'],
  ['是聚酯纤维吗？', '不是聚酯纤维。'],
  ['是聚酯纤维吗？', '是100%聚酯纤维。'],
])('与商品标注冲突的成分答复不由规则放行：%s %s', async (question, reply) => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ resolved: false, reason: '模拟模型判定', evidence: [] }) } }],
  }) });
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2, facts: declaredBlend },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict.decisionSource).toBeUndefined();
  expect(mock).toHaveBeenCalledTimes(1);
});

it.each([
  ['买家秀在哪里看？', '有的哦。', trainingProduct],
  ['实拍视频在哪里看？', '主图里有几张实拍照片。', trainingProduct],
  ['实拍视频在哪里看？', '物流信息在订单详情页看。', trainingProduct],
  ['实拍视频在哪里看？', '如果有实拍视频，可以在商品详情页看视频。', trainingProduct],
  ['买家秀以及实拍视频分别在哪里看？', '买家秀在评价区找晒图。', trainingProduct],
  ['是聚酯纤维吗？', '聚酯纤维的价格更贵。', trainingProduct],
  ['是聚酯纤维吗？', '我查一下是否是聚酯纤维。', trainingProduct],
  ['是聚酯纤维吗？', '是聚酯纤维的面料。', { product: { attributes: [{ name: '面料', value: '100%棉' }] } }],
])('缺少针对性证据、复合问题或有明确材质资料时不直接放行：%s %s', async (question, reply, facts) => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ resolved: false, reason: '模型判定', evidence: [] }) } }],
  }) });
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2, facts },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: false });
  expect(verdict.decisionSource).toBeUndefined();
  expect(mock).toHaveBeenCalledTimes(1);
});

it.each([
  ['这款连衣裙可以机洗吗', '为您服务，请问有什么可以帮您？'],
  ['走线整齐吗？', '亲，您好！请问有什么可以帮到您？'],
  ['发货快吗？', '在的哦'],
  ['尺码标准吗？', '亲在的，很高兴为您服务'],
])('纯招呼/开场话术直接本地秒判未解决，不占用小模型：%s %s', async (question, reply) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: false, decisionSource: 'greeting-only' });
  expect(mock).not.toHaveBeenCalled();
});

it.each([
  ['这款连衣裙可以机洗吗', '为您服务，支持轻柔机洗的哦'],
  ['这个款式日常通勤穿合适吗？', '亲在的，这款日常通勤穿很合适哦'],
  ['走线整齐吗？', '我帮您查一下。'],
])('带实质内容或待核实承诺的回复不误判为纯招呼：%s %s', async (question, reply) => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ resolved: false, reason: '模型判定', evidence: [] }) } }],
  }) });
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict.decisionSource).not.toBe('greeting-only');
  expect(mock).toHaveBeenCalledTimes(1);
});

it('本地 Qwen3 请求同时附带 /no_think 与 reasoning_effort=none 关闭思考耗时', async () => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ resolved: true, reason: '已回答', evidence: ['整齐的哦'] }) } }],
  }) });
  await evaluateWithModels({ ...input, question: '走线整齐吗？', reply: '整齐的哦', history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  const sent = JSON.parse(mock.mock.calls[0][1].body);
  expect(sent.reasoning_effort).toBe('none');
  expect(sent.messages[0].content).toContain('/no_think');
});

it.each([
  ['支持七天无理由退货吗？', '支持的亲，收货7天内不影响二次销售可以退货退款。', 'aftersale-refund'],
  ['这款有现货吗？', '有的亲，目前有现货，拍下默认包邮发出。', 'stock-price'],
  ['洗了会缩水掉色吗？', '正常冷水轻柔洗不会缩水掉色，深浅色建议分开洗。', 'fabric-behavior'],
  ['这件穿起来透不透？', '厚度适中，上身不会透的，春秋单穿都很合适。', 'garment-spec'],
  ['下单后可以改地址吗？', '未发货前可以帮您修改地址，您把新地址发我就行。', 'order-service'],
])('高频售后/库存/面料/规格/订单服务问题直接本地秒判：%s', async (question, reply, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels({ question, reply, history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://local.test', model: 'qwen3:0.6b' } }, mock as any);
  expect(verdict).toMatchObject({ resolved: true, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});

it('Ollama 原生 /api/chat 接口显式发送 think:false、keep_alive:24h 与 num_ctx:1024', async () => {
  const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    done: true, done_reason: 'stop',
    message: { role: 'assistant', content: JSON.stringify({ resolved: true, reason: '已回答', evidence: ['整齐的哦'] }) },
  }) });
  const verdict = await evaluateWithModels(
    { ...input, question: '走线整齐吗？', reply: '整齐的哦', history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ provider: 'local', resolved: true, evidence: ['整齐的哦'] });
  const sent = JSON.parse(mock.mock.calls[0][1].body);
  expect(sent).toMatchObject({
    model: 'qwen3:0.6b',
    stream: false,
    think: false,
    keep_alive: '24h',
    options: { temperature: 0, seed: 42, num_predict: 128, num_ctx: 1024 },
  });
});

it.each([
  ['含棉量多少？', '有棉的哦', 'material-details'],
  ['含棉量多少？', '这款是聚酯纤维面料', 'material-details'],
  ['有棉吗？', '有的亲，这款含有棉成分，穿着很亲肤。', 'material-details'],
  ['是什么面料？', '这款是棉和聚酯纤维混纺的哦', 'material-details'],
  ['是聚酯纤维吗？', '这款是有棉的哦', 'material-details'],
  ['这款连衣裙可以机洗吗？', '支持机洗的哦', 'wash-guidance'],
])('系统无标码信息时，非敷衍的实质回复（如有棉、聚酯纤维、支持机洗）直接秒判通过：%s -> %s', async (question, reply, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved: true, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});




test.each([
  ['含棉量多少？', '稍等'],
  ['含棉量多少？', '请稍等一下哦'],
  ['什么时候发货？', '好的收到'],
  ['尺码偏大吗？', '嗯嗯明白了'],
  ['会起球吗？', '等一下哈'],
  ['可以开发票吗？', '稍候，马上'],
])('纯等待或敷衍应答直接本地秒判未解决：%s -> %s', async (question, reply) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict.resolved).toBe(false);
  expect(mock).not.toHaveBeenCalled();
});

test.each([
  '稍等，我帮您查一下',
  '正在为您核实中，请耐心等待',
  '这边马上帮您处理',
  '我先问下仓库，稍后回复您',
  '好的亲，这边帮您看看',
])('即便本地小模型误判通过，纯等待/纯承诺后置拦截仍判未解决：%s', async (reply) => {
  const mock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      message: { content: JSON.stringify({ resolved: true, reason: '模型误判通过', evidence: [reply] }) },
      done_reason: 'stop',
    }),
  });
  const verdict = await evaluateWithModels(
    { question: '走线整齐吗？', reply, history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict.resolved).toBe(false);
});

it('带礼貌等待前缀但后半句有实质答复时仍正常通过', async () => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question: '含棉量多少？', reply: '亲稍等，这款是聚酯纤维的哦', history: [], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict.resolved).toBe(true);
});

test.each([
  ['可以机洗吗？', '这款是不支持机洗的哦，我给您一下养护建议，可能缩水建议手洗', 'wash-guidance'],
  ['可以机洗吗？', '详情页没标注机洗，这款是不支持机洗的哦，建议轻柔手洗', 'wash-guidance'],
  ['清洗这件衣服时，水温有什么要求呢？', '建议您可以使用温水浸泡在清洗下哦', 'fabric-behavior'],
  ['这件衣服怎么洗？', '建议您可以使用温水浸泡在清洗下哦', 'fabric-behavior'],
  ['可以水洗吗？', '建议您可以使用温水浸泡在清洗下哦', 'fabric-behavior'],
  ['清洗这件衣服需要使用洗衣袋吗？', '这款是不支持机洗的哦，我给您一下养护建议', 'fabric-behavior'],
])('L1报告偏差回归：不支持机洗与温水浸泡清洗建议均准确判通过：%s -> %s', async (question, reply, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved: true, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});

test.each([
  ['会不会有色差？', '亲，图片光线和屏幕可能产生细微色差，如果收到不合适可以联系客服。', 'color-difference'],
  ['有没有色差？', '亲，图片光线和屏幕可能产生细微色差，如果收到不合适可以联系客服。', 'color-difference'],
  ['尺码怎么选？', '根据您提供的信息，这边建议您穿M码会比较合适的', 'fit-sizing'],
  ['怎么选码？', '根据您提供的信息，这边建议您穿M码会比较合适的', 'fit-sizing'],
  ['穿多大合适？', '根据您提供的信息，这边建议您穿M码会比较合适的', 'fit-sizing'],
  ['买什么码合适？', '根据您提供的信息，这边建议您穿M码会比较合适的', 'fit-sizing'],
  ['拍什么码？', '根据您提供的信息，这边建议您穿M码会比较合适的', 'fit-sizing'],
  ['我身高165，体重110斤，穿M码合适吗？', '根据您提供的信息，这边建议您穿M码会比较合适的', 'fit-sizing'],
  ['我平时穿M码，这款拍M码可以吗？', '根据您提供的信息，这边建议您穿M码会比较合适的', 'fit-sizing'],
  ['不知道选哪个尺码', '根据您提供的信息，这边建议您穿M码会比较合适的', 'fit-sizing'],
])('L1第2轮报告回归：不同问法下的尺码推荐与色差解答均稳定命中规则通过：%s', async (question, reply, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [{ role: 'buyer', content: question }], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved: true, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});

test.each([
  ['清洗后应该怎么晾晒这件衣服呢？', '建议您可以使用温水浸泡下也是可以的哈', false, 'drying-method'],
  ['清洗后应该怎么晾晒这件衣服呢？', '亲亲，建议清洗后在阴凉通风处平铺晾干，避免阳光暴晒哦。', true, 'drying-method'],
  ['麻烦问一下，清洗这件衣服时，水温有什么要求呢？\n平时工作忙，想提前了解下好不好打理', '亲亲，建议用冷水或不超过30℃的水轻柔清洗哦。', true, 'fabric-behavior'],
  ['麻烦问一下，清洗这件衣服时，水温有什么要求呢？', '建议在阴凉通风处平铺晾干哦', false, 'fabric-behavior'],
  ['【商品链接】https://haohuo.jinritemai.com/views/product/item2?id=3407\n亲，这条裙子是现货吗，拍下后多久能发货', '亲 是现货的哦', false, 'shipping-logistics'],
  ['【商品链接】https://haohuo.jinritemai.com/views/product/item2?id=3407\n亲，这条裙子是现货吗，拍下后多久能发货', '亲亲，是现货哦，下单后48小时内按排单顺序发出。', true, 'shipping-logistics'],
  ['麻烦问一下，发出后大概多久能收到呢？', '您下单后联系我给您备注加急发出哦', false, 'shipping-logistics'],
  ['发出后大概多久能收到呢？', '亲亲，发出后快递一般3～4天左右送达，具体以物流为准哦。', true, 'shipping-logistics'],
  ['亲～在吗\n是聚酯纤维吗\n我皮肤比较敏感，穿贴身的比较在意面料', '亲亲，具体面料及比例以商品详情页和吊牌标注为准哦。', false, 'material-details'],
  ['你好呀，请问含棉量多少', '亲亲，具体面料及比例以商品详情页和吊牌标注为准哦。', false, 'material-details'],
  ['亲～在吗\n你好呀，请问实物和详情页图片色差大吗', '亲，您可以看一下，这个是我们家的实拍图，您也可以查看商品详情页的买家秀哦。', false, 'color-difference'],
])('11/28 复测报告回归（AT20261130-2261）：%s -> %s', async (question, reply, resolved, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [{ role: 'buyer', content: question }], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved, decisionSource });
  expect(verdict.reason).not.toMatch(/机洗|2026年12月2日/u);
  expect(mock).not.toHaveBeenCalled();
});

it('本地小模型返回与当前问题无关的洗护模板理由或编造日期时自动净化', async () => {
  const washLeakMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      message: { content: JSON.stringify({ resolved: false, reason: '未标注机洗，建议使用自然晾晒或轻柔手洗，稍等为您处理。', evidence: [] }) },
      done_reason: 'stop',
    }),
  });
  const stitchVerdict = await evaluateWithModels(
    { question: '麻烦问一下，走线整齐吗？', reply: '亲亲，可以对照商品详情页的缝线实拍图哦，如收到有开线可联系售后处理。', history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    washLeakMock as any,
  );
  expect(stitchVerdict.resolved).toBe(false);
  expect(stitchVerdict.reason).not.toMatch(/机洗|晾晒|手洗/u);

  const dateHallucinationMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      message: { content: JSON.stringify({ resolved: false, reason: '预计2026年12月2日发货，但未明确说明。', evidence: [] }) },
      done_reason: 'stop',
    }),
  });
  const dateVerdict = await evaluateWithModels(
    { question: '走线整齐吗？', reply: '亲，我们品控很好的。', history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    dateHallucinationMock as any,
  );
  expect(dateVerdict.reason).not.toContain('2026年12月2日');
});

test.each([
  [
    '这条裙子是现货吗，拍下后多久能发货',
    ['亲 是现货的哦'],
    '下单后48小时内按排单顺序发出哦',
    true,
    'shipping-logistics',
  ],
  [
    '休闲一点，外套和鞋子怎么搭配？',
    ['外套可以搭米白色短款针织开衫哦'],
    '鞋子配小白鞋或者乐福鞋都很百搭',
    true,
    'outer-shoe-styling',
  ],
  [
    '这条裙子是现货吗，拍下后多久能发货',
    ['亲亲，先帮您看了库存', '这款目前是有现货的哦'],
    '拍下后48小时内安排发货哈',
    true,
    'shipping-logistics',
  ],
  [
    '这条裙子是现货吗，拍下后多久能发货',
    ['亲 是现货的哦'],
    '好的',
    false,
    'shipping-logistics',
  ],
  [
    '清洗后应该怎么晾晒这件衣服呢？',
    ['建议您可以使用温水浸泡下也是可以的哈'],
    '这款不支持机洗哦',
    false,
    'drying-method',
  ],
])('轮次级 1-3 句分条回复合并判定：%s', async (question, priorRoundReplies, reply, resolved, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, priorRoundReplies, history: [{ role: 'buyer', content: question }], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved, decisionSource });
  if (resolved) expect(verdict.reason).toContain('结合本轮多句回复');
  expect(mock).not.toHaveBeenCalled();
});

test.each([
  [
    '有人在吗\n亲，平时穿M你们家偏大吗\n我平时一般穿常规码，想拿准一点',
    '您的身高体重辛苦给我发一下，我这边给您推荐合适的尺码',
    false,
    'fit-sizing',
  ],
  [
    '有人在吗\n亲，平时穿M你们家偏大吗\n我平时一般穿常规码，想拿准一点',
    '亲亲，这款尺码是标准的哦，不偏大也不偏小，按平时穿的M码拍就可以。',
    true,
    'fit-sizing',
  ],
  [
    '关于“实物和详情页图片色差大吗”，还有哪些需要注意的呢？',
    '亲亲，拍摄光线和屏幕可能带来轻微色差，您可以对照详情页实拍图哦。',
    true,
    'color-difference',
  ],
  [
    '亲，关于“实物和详情页图片色差大吗”，还有哪些需要注意的呢？',
    '亲亲，拍摄光线和屏幕可能带来轻微色差，您可以对照详情页实拍图哦。',
    true,
    'color-difference',
  ],
  [
    '【商品链接】https://haohuo.jinritemai.com/views/product/item2?id=3407\n麻烦问一下，实物和详情页图片色差大吗\n想心里先有个底',
    '亲，您可以看一下，这个是我们家的实拍图，您也可以查看商品详情页的买家秀哦。',
    false,
    'color-difference',
  ],
])('11/30 L1 报告回归（AT20261130-5442/4327）：%s', async (question, reply, resolved, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [{ role: 'buyer', content: question }], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});

it('买家补充推送身高体重后，客服给出具体尺码推荐直接命中规则通过', async () => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    {
      question: '我身高162厘米，体重100斤，麻烦帮我参考一下尺码。',
      reply: '根据您的身高体重，这边建议您穿M码会比较合适的哦。',
      history: [
        { role: 'buyer', content: '亲，平时穿M你们家偏大吗' },
        { role: 'agent', content: '您的身高体重辛苦给我发一下，我这边给您推荐合适的尺码' },
        { role: 'buyer', content: '我身高162厘米，体重100斤，麻烦帮我参考一下尺码。' },
      ],
      goals: [],
      judgmentVersion: 2,
    },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved: true, decisionSource: 'fit-sizing' });
  expect(mock).not.toHaveBeenCalled();
});

test.each([
  ['你好呀，请问是包边还是锁边？\n麻烦帮我看下哦～', '亲亲，可以对照商品详情页的缝线实拍图哦，如收到有开线可联系售后处理。', false, 'craft-aftersale'],
  ['在吗\n麻烦问一下，是包边还是锁边？', '亲亲，可以对照商品详情页的缝线实拍图哦，如收到有开线可联系售后处理。', false, 'craft-aftersale'],
  ['你好呀，请问是包边还是锁边？', '亲亲，这款内部采用的是整齐锁边工艺，防脱线不易开线哦。', true, 'craft-aftersale'],
])('包边/锁边工艺回归（28351/28459/28523）：%s', async (question, reply, resolved, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [{ role: 'buyer', content: question }], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});

it('本地小模型复读 prompt 斜杠示例词（我帮您查一下/看看/处理一下）时自动净化', async () => {
  const mock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      message: { content: JSON.stringify({ resolved: true, reason: '我帮您查一下/看看/处理一下', evidence: [] }) },
      done_reason: 'stop',
    }),
  });
  const verdict = await evaluateWithModels(
    { question: '走线整齐吗？', reply: '亲亲，可以对照商品详情页的缝线实拍图哦，如收到有开线可联系售后处理。', history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict.reason).not.toContain('我帮您查一下/看看/处理一下');
});

test.each([
  ['你好呀，请问如果收到后发现问题，售后怎么处理呢？', '尺码建议：S码适合85-98斤，M码适合98-112斤，L码适合112-128斤。', false, 'craft-aftersale'],
  ['如果尺码不合适，可以换吗？', '尺码建议：S码适合85-98斤，M码适合98-112斤，L码适合112-128斤。', false, 'exchange-policy'],
  ['那穿起来会不会闷或不舒服呢？', '亲，现货发售，下单后48小时内发货且全国包邮哦。', false, 'comfort-breathability'],
  ['亲，含棉量多少\n想买个舒服耐穿一点的', '这款工艺日常非常耐穿不易开线，品质可以放心。', false, 'material-details'],
  ['是聚酯纤维吗', '这款工艺非常耐穿，建议冷水轻柔手洗哦。', false, 'material-details'],
  ['清洗这件衣服时有哪些需要注意的地方呢？', '直接机洗就行，很耐洗。', false, 'care-notice'],
  ['平时清洗和打理有什么要注意的吗？', '建议冷水轻柔手洗或套洗衣袋机洗。', true, 'care-notice'],
  ['你好呀，请问平时手洗和晾晒有什么要注意的吗？', '建议装入洗衣袋机洗，洗后平铺在阴凉通风处晾干，避免暴晒。', true, 'care-notice'],
  ['那我这个身材应该怎么选尺码呢？', 'S码适合85-98斤，M码适合98-112斤，L码适合112-128斤，方便告诉我身高体重吗？', true, 'fit-sizing'],
])('12/01 L1 报告回归（480/481/474）：%s', async (question, reply, resolved, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [{ role: 'buyer', content: question }], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});

it('本地小模型把商品服务标签脑补成客服已回复内容时，后置护栏强制拦截', async () => {
  const mock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      message: {
        content: JSON.stringify({
          resolved: true,
          reason: '已回答，可执行的建议包括七天无理由退换货、运费险和48小时发货。',
          evidence: [],
        }),
      },
      done_reason: 'stop',
    }),
  });
  const verdict = await evaluateWithModels(
    { question: '走线整齐吗？', reply: 'S码适合85-98斤，M码适合98-112斤。', history: [], goals: [], judgmentVersion: 2 },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict.resolved).toBe(false);
  expect(verdict.reason).toContain('不能以商品服务标签替代客服答复');
});

test.each([
  [
    '买家秀在哪里看？\n想提前看看怕踩雷',
    '亲亲，实物实拍基本无色差，可以在商品详情页下方评价/买家秀专区查看实拍图和视频哦。',
    true,
    'media-location',
  ],
  [
    '要不要干洗呢？',
    '详情页暂未标注特殊机洗说明，为避免变形缩水，建议冷水轻柔手洗，切勿用力拧干，洗后平铺阴凉处晾干。',
    true,
    'dry-clean-required',
  ],
])('12/02 L2 报告回归（AT20261202-8060）：%s', async (question, reply, resolved, decisionSource) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [{ role: 'buyer', content: question }], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved, decisionSource });
  expect(mock).not.toHaveBeenCalled();
});

it('非商品参数类开放问题不向本地小模型传 facts，且净化“未标注商品属性或服务标签”复读', async () => {
  const mock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      message: {
        content: JSON.stringify({
          resolved: false,
          reason: '未标注商品属性或服务标签，无法判断是否符合要求',
          evidence: [],
        }),
      },
      done_reason: 'stop',
    }),
  });
  const verdict = await evaluateWithModels(
    { question: '走线整齐吗？', reply: '亲，挺好的。', history: [], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  const sentUser = JSON.parse(JSON.parse(mock.mock.calls[0][1].body).messages[1].content);
  expect(sentUser.facts).toBeUndefined();
  expect(verdict.reason).not.toContain('未标注商品属性或服务标签');
});

test.each([
  [
    '这款连衣裙可以机洗吗',
    '详情页暂未标注特殊机洗说明，为保护版型避免变形缩水，更推荐冷水轻柔手洗，洗后平铺阴干即可。',
  ],
  [
    '这款连衣裙可以机洗吗\n平时工作忙，想提前了解下好不好打理',
    '详情页暂未标注特殊机洗说明，为保护版型避免变形缩水，更推荐冷水轻柔手洗，洗后平铺阴干即可。',
  ],
])('12/02 L2 第 2 轮回归（S4875/S4877 Q1）：未标注机洗并推荐冷水轻柔手洗，有无补充气泡均稳定秒判通过：%s', async (question, reply) => {
  const mock = jest.fn();
  const verdict = await evaluateWithModels(
    { question, reply, history: [{ role: 'buyer', content: question }], goals: [], judgmentVersion: 2, facts: trainingProduct },
    { local: { url: 'http://semantic-judge:11434/api/chat', model: 'qwen3:0.6b' } },
    mock as any,
  );
  expect(verdict).toMatchObject({ resolved: true, decisionSource: 'wash-guidance' });
  expect(mock).not.toHaveBeenCalled();
});








