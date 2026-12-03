import { APPAREL_BACKGROUNDS, APPAREL_QAS } from './apparel-defaults';

/**
 * 内置训练内容库：买家咨询背景（素材）、买家咨询内容、商品、快捷短语、沟通风格、追问。
 *
 * 本文件是系统"内容"的唯一来源。新增培训素材、客户问题、商品或话术模板时，
 * 只需在这里补数据，seed 会自动同步进数据库，并按「背景 × 内容」交叉生成剧本。
 *
 * 写作约定
 * 1. 后端按「短词子串」判定回复是否命中要点，见
 *    modules/reception/reception.service.ts 的 matchKeyPoints。
 * 2. key_points 是「每个问题一组」，组的顺序与 question_list 一一对应，
 *    两者长度必须相等，否则多出来的问题会退化成几乎不可能命中的兜底要点。
 * 3. 同一组内的多个词是「同时需要命中」而不是备选，且命中率 ≥80% 才算解决，
 *    因此每组固定 2 个词，并保证这两个词会同时出现在一句正常回复里。
 *    例：「这款偏大，建议选小一码」同时命中 偏大 / 建议。
 * 4. 要点写成客服真会打出来的短词；抽象说法（如「时间说明」「处理时效」）
 *    需同时登记到 domain/key-point-aliases.ts 的同义词表。
 * 5. transferIdxs 标记该组问题必须转接主管才算处理好的序号（0 基，可选项）。
 */

/** 买家咨询背景（素材库）：描述买家是谁、处在什么处境、在意什么。 */
export interface SeedBackground {
  name: string;
  description: string;
  category: string;
}

/** 买家咨询内容（客户问题剧本）：一条内容 = 一串问题 + 对应的应答要点。 */
export interface SeedQa {
  template_name: string;
  question: string;
  question_list: string[];
  key_points: string[][];
  accepted_answer: string;
  stage: 'presale' | 'aftersale';
  category: string;
  /** 必须转接主管才算处理好的问题序号（0 基）。 */
  transferIdxs?: number[];
}

export interface SeedProduct {
  product_no: string;
  title: string;
  price: number;
  stock: number;
  category: string;
  scenes: string[];
  services: string[];
  skus: { name: string; price: number; stock: number }[];
}

export interface SeedPhrase {
  category: string;
  title: string;
  content: string;
}

export interface SeedStyle {
  code: string;
  name: string;
  description: string;
  tone: string;
  emotion: number;
  /** 占比；null 表示不参与默认分配（可在《沟通风格》页自行填写） */
  ratio: number | null;
  emotional: boolean;
}

/** 追问库：剧本轮数不足 6 轮时，按阶段追加的自然追问。 */
export interface SeedFollowUp {
  question: string;
  keyPoints: string[];
}

/** 分类字典：各内容类型在筛选器中可选的分类。 */
export const CATEGORY_SETS: Record<'bg' | 'qa' | 'script' | 'product', string[]> = {
  bg: ['穿着场景', '身材与体型', '关注焦点', '沟通与时效', '售后情境'],
  qa: [
    '版型尺码',
    '材质与洗护',
    '颜色与搭配',
    '库存与发货',
    '价格与活动',
    '订单与发票',
    '退换与售后',
  ],
  /**
   * 剧本分类：**必须是剧本实际在用的分类**。
   * 之前这里抄了一份背景分类列表，而 seed 生成剧本时 category 写死 '培训'，
   * 结果字典里 6 项全是"被引用 0"，真正在用的「培训」反而不在字典里——
   * 带教在《回复模拟任务》里按「剧本分类」限定范围时会选到空分类、圈不到任何剧本。
   */
  script: ['培训', '案例回流'],
  product: ['女装', '男装', '童装', '内衣', '鞋靴', '箱包', '配饰', '美妆', '家居', '数码', '家电', '食品', '母婴'],
};

/**
 * 剧本生成范围：为哪些商品类目生成剧本。
 *
 * 客户 2026-10-03：任务要能**按商品种类**（男装 / 女装 / 鞋靴 / 食品 …）圈定训练内容，
 * 所以剧本不再只做服装类，而是覆盖商品库的全部类目；**具体配哪个商品由一致性规则决定**
 * （见 domain/product-consistency.ts）：
 *   - 内容里出现尺码/面料这类服饰词 → 只能配服饰类商品；
 *   - 鞋码 → 鞋靴；保质期/口味 → 食品；保修/续航 → 数码、家电；孕期/宝宝 → 母婴、童装；肤质/成分 → 美妆；
 *   - 其余通用内容（价格、优惠、物流、订单、会员、发票、退换…）任何品类都可以配。
 * 配不到任何兼容商品的内容会被跳过并打日志，绝不把不匹配的商品配给内容。
 */
export const SCRIPT_SCOPE_CATEGORIES: string[] = [
  '女装',
  '男装',
  '童装',
  '内衣',
  '鞋靴',
  '箱包',
  '配饰',
  '美妆',
  '家居',
  '数码',
  '家电',
  '食品',
  '母婴',
];

/** 商品类目是否在当前剧本生成范围内。 */
export function isScriptInScope(category: string | null | undefined): boolean {
  return SCRIPT_SCOPE_CATEGORIES.includes(String(category || ''));
}

/**
 * 每条咨询内容生成几个剧本。
 *
 * 剧本总数 = 咨询内容数 × 本值（上限为范围内商品数），商品与买家背景都按序号轮转挑选。
 * 这样剧本量只随内容量线性增长，扩商品库（含增加服装类 SKU）不会让剧本数量失控；
 * 需要更多重复训练变体时，直接调大这个值即可。
 */
export const SCRIPT_VARIANTS_PER_CONTENT = 3;

/** 买家咨询背景（服装类目通用，详见 apparel-defaults.ts）。 */
export const BACKGROUNDS: SeedBackground[] = APPAREL_BACKGROUNDS;

/** 买家咨询内容（服装类目通用，材质由回复页面按商品库动态生成，详见 apparel-defaults.ts）。 */
export const QAS: SeedQa[] = APPAREL_QAS;

/**
 * 按模板名索引内置咨询内容。
 * 用途：界面上批量生成剧本时，继承内置内容的口径（例如转接题标记）。
 * 注意：仅内置内容可被索引到；带教自建的内容没有转接题标记。
 */
export const BUILTIN_QA_BY_NAME = new Map(QAS.map((qa) => [qa.template_name, qa]));

/** 商品库：24 个商品，覆盖 10 个类目，供剧本关联使用。 */
export const PRODUCTS: SeedProduct[] = [
  { product_no: '3781182303640879201', title: '牛仔短裤女高腰宽松显瘦修身复古百搭卷边阔腿a字热裤', price: 999.0, stock: 320, category: '女装', scenes: ['节日送礼', '出差/旅行/外出'], services: ['七天无理由', '运费险'], skus: [{ name: 'S 码', price: 999, stock: 120 }, { name: 'M 码', price: 999, stock: 200 }] },
  { product_no: '3781182303640879202', title: '纯棉短袖T恤男夏季宽松透气圆领百搭打底衫', price: 89.0, stock: 1500, category: '男装', scenes: ['日常通勤'], services: ['七天无理由', '48小时发货'], skus: [{ name: 'L 码', price: 89, stock: 800 }] },
  { product_no: '3781182303640879203', title: '轻便折叠旅行背包大容量防泼水双肩包', price: 159.0, stock: 460, category: '箱包', scenes: ['出差/旅行/外出'], services: ['七天无理由', '运费险', '正品保障'], skus: [{ name: '标准款', price: 159, stock: 460 }] },
  { product_no: '3781182303640879204', title: '节日礼盒装坚果大礼包混合零食 8 袋装', price: 129.0, stock: 890, category: '食品', scenes: ['节日送礼'], services: ['七天无理由', '闪电发货'], skus: [{ name: '8 袋装', price: 129, stock: 890 }] },
  { product_no: '3781182303640879205', title: '家用便携挂烫机手持蒸汽熨斗小型', price: 199.0, stock: 230, category: '家电', scenes: ['日常家用'], services: ['七天无理由', '一年质保'], skus: [{ name: '白色', price: 199, stock: 230 }] },
  { product_no: '3781182303640879206', title: '运动跑步鞋男透气减震软底轻便休闲鞋', price: 269.0, stock: 610, category: '鞋靴', scenes: ['运动健身'], services: ['七天无理由', '运费险'], skus: [{ name: '42 码', price: 269, stock: 300 }] },
  { product_no: '3781182303640879207', title: '不锈钢保温杯大容量便携车载水杯 500ml', price: 69.0, stock: 1200, category: '家居', scenes: ['出差/旅行/外出'], services: ['七天无理由'], skus: [{ name: '500ml', price: 69, stock: 1200 }] },
  { product_no: '3781182303640879208', title: '真丝眼罩睡眠遮光透气舒适护眼罩', price: 49.0, stock: 980, category: '家居', scenes: ['出差/旅行/外出', '节日送礼'], services: ['七天无理由', '正品保障'], skus: [{ name: '均码', price: 49, stock: 980 }] },
  { product_no: '3781182303640879209', title: 'V 领针织开衫女春秋薄款外搭宽松毛衣外套', price: 139.0, stock: 420, category: '女装', scenes: ['日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: 'S 码', price: 139, stock: 150 }, { name: 'M 码', price: 139, stock: 270 }] },
  { product_no: '3781182303640879210', title: '法式碎花连衣裙女夏季收腰显瘦气质长裙', price: 199.0, stock: 360, category: '女装', scenes: ['节日送礼', '日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: 'S 码', price: 199, stock: 160 }, { name: 'M 码', price: 199, stock: 200 }] },
  { product_no: '3781182303640879211', title: '男士休闲直筒长裤夏季薄款透气宽松西裤', price: 129.0, stock: 780, category: '男装', scenes: ['日常通勤'], services: ['七天无理由', '48小时发货'], skus: [{ name: '30 码', price: 129, stock: 260 }, { name: '32 码', price: 129, stock: 520 }] },
  { product_no: '3781182303640879212', title: '大容量托特包女通勤单肩包包包', price: 179.0, stock: 540, category: '箱包', scenes: ['日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: '棕色', price: 179, stock: 300 }, { name: '黑色', price: 179, stock: 240 }] },
  { product_no: '3781182303640879213', title: '冻干速溶黑咖啡无蔗糖 30 条装', price: 79.0, stock: 1600, category: '食品', scenes: ['日常通勤', '节日送礼'], services: ['七天无理由', '闪电发货'], skus: [{ name: '30 条装', price: 79, stock: 1600 }] },
  { product_no: '3781182303640879214', title: '花草茶水果茶组合装冷泡茶 10 包', price: 59.0, stock: 1100, category: '食品', scenes: ['节日送礼'], services: ['七天无理由'], skus: [{ name: '10 包', price: 59, stock: 1100 }] },
  { product_no: '3781182303640879215', title: '迷你多功能电煮锅宿舍小锅家用一体锅', price: 149.0, stock: 380, category: '家电', scenes: ['日常家用'], services: ['七天无理由', '一年质保'], skus: [{ name: '白色', price: 149, stock: 380 }] },
  { product_no: '3781182303640879216', title: '桌面加湿器静音大雾量家用车载补水', price: 89.0, stock: 720, category: '家电', scenes: ['日常家用', '日常通勤'], services: ['七天无理由', '一年质保'], skus: [{ name: '白色', price: 89, stock: 720 }] },
  { product_no: '3781182303640879217', title: '百搭小白鞋女软底休闲板鞋透气', price: 219.0, stock: 500, category: '鞋靴', scenes: ['日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: '37 码', price: 219, stock: 250 }, { name: '38 码', price: 219, stock: 250 }] },
  { product_no: '3781182303640879218', title: '纯棉四件套床上用品裸睡被套床单', price: 259.0, stock: 300, category: '家居', scenes: ['日常家用', '节日送礼'], services: ['七天无理由', '运费险'], skus: [{ name: '1.5 米床', price: 259, stock: 180 }, { name: '1.8 米床', price: 259, stock: 120 }] },
  { product_no: '3781182303640879219', title: '折叠收纳箱衣物整理箱大号加厚', price: 45.0, stock: 1400, category: '家居', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: '大号', price: 45, stock: 1400 }] },
  { product_no: '3781182303640879220', title: '无火香薰藤条扩香卧室持久留香', price: 99.0, stock: 860, category: '家居', scenes: ['节日送礼', '日常家用'], services: ['七天无理由'], skus: [{ name: '单瓶装', price: 99, stock: 860 }] },
  { product_no: '3781182303640879221', title: '丝绒雾面口红持久不脱色显白', price: 129.0, stock: 950, category: '美妆', scenes: ['节日送礼'], services: ['七天无理由', '正品保障'], skus: [{ name: '豆沙色', price: 129, stock: 500 }, { name: '正红色', price: 129, stock: 450 }] },
  { product_no: '3781182303640879222', title: '氨基酸补水面膜保湿舒缓 10 片装', price: 89.0, stock: 1300, category: '美妆', scenes: ['日常通勤', '节日送礼'], services: ['七天无理由', '正品保障'], skus: [{ name: '10 片装', price: 89, stock: 1300 }] },
  { product_no: '3781182303640879223', title: '真无线蓝牙耳机降噪入耳式长续航', price: 299.0, stock: 430, category: '数码', scenes: ['日常通勤', '运动健身'], services: ['七天无理由', '一年质保'], skus: [{ name: '白色', price: 299, stock: 430 }] },
  { product_no: '3781182303640879224', title: '婴儿手口湿巾 80 抽 5 包家庭装', price: 39.0, stock: 1900, category: '母婴', scenes: ['日常家用'], services: ['七天无理由', '闪电发货'], skus: [{ name: '5 包装', price: 39, stock: 1900 }] },
  { product_no: '3781182303640879225', title: '高腰直筒牛仔裤女显瘦九分裤', price: 189.0, stock: 620, category: '女装', scenes: ['日常通勤', '周末休闲'], services: ['七天无理由', '运费险'], skus: [{ name: 'S 码', price: 189, stock: 200 }, { name: 'M 码', price: 189, stock: 220 }, { name: 'L 码', price: 189, stock: 200 }] },
  { product_no: '3781182303640879226', title: '羊毛混纺半身裙女秋冬百搭中长款', price: 259.0, stock: 380, category: '女装', scenes: ['日常通勤', '约会聚会'], services: ['七天无理由', '运费险'], skus: [{ name: 'S 码', price: 259, stock: 180 }, { name: 'M 码', price: 259, stock: 200 }] },
  { product_no: '3781182303640879227', title: '针织连衣裙女收腰显瘦中长款', price: 229.0, stock: 420, category: '女装', scenes: ['日常通勤', '约会聚会'], services: ['七天无理由', '运费险'], skus: [{ name: 'S 码', price: 229, stock: 200 }, { name: 'M 码', price: 229, stock: 220 }] },
  { product_no: '3781182303640879228', title: '真丝衬衫女长袖通勤百搭上衣', price: 399.0, stock: 210, category: '女装', scenes: ['面试正式场合', '日常通勤'], services: ['七天无理由', '正品保障'], skus: [{ name: 'S 码', price: 399, stock: 110 }, { name: 'M 码', price: 399, stock: 100 }] },
  { product_no: '3781182303640879229', title: '宽松卫衣女加绒秋冬外套', price: 159.0, stock: 880, category: '女装', scenes: ['周末休闲', '换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: '均码', price: 159, stock: 880 }] },
  { product_no: '3781182303640879230', title: '风衣外套女中长款双排扣', price: 499.0, stock: 260, category: '女装', scenes: ['日常通勤', '换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: 'S 码', price: 499, stock: 120 }, { name: 'M 码', price: 499, stock: 140 }] },
  { product_no: '3781182303640879231', title: '高领打底衫女修身薄款内搭', price: 79.0, stock: 1500, category: '女装', scenes: ['换季添衣', '日常通勤'], services: ['七天无理由'], skus: [{ name: '均码', price: 79, stock: 1500 }] },
  { product_no: '3781182303640879232', title: '阔腿裤女垂感显瘦休闲长裤', price: 149.0, stock: 700, category: '女装', scenes: ['日常通勤', '周末休闲'], services: ['七天无理由', '运费险'], skus: [{ name: 'S 码', price: 149, stock: 300 }, { name: 'M 码', price: 149, stock: 400 }] },
  { product_no: '3781182303640879233', title: '羽绒服女中长款加厚保暖外套', price: 699.0, stock: 190, category: '女装', scenes: ['换季添衣'], services: ['七天无理由', '运费险', '一年质保'], skus: [{ name: 'S 码', price: 699, stock: 90 }, { name: 'M 码', price: 699, stock: 100 }] },
  { product_no: '3781182303640879234', title: '吊带背心女内搭外穿打底衫', price: 69.0, stock: 1200, category: '女装', scenes: ['约会聚会', '换季添衣'], services: ['七天无理由'], skus: [{ name: '均码', price: 69, stock: 1200 }] },
  { product_no: '3781182303640879235', title: '男士纯色 polo 衫短袖商务休闲', price: 119.0, stock: 900, category: '男装', scenes: ['日常通勤'], services: ['七天无理由', '48小时发货'], skus: [{ name: 'L 码', price: 119, stock: 450 }, { name: 'XL 码', price: 119, stock: 450 }] },
  { product_no: '3781182303640879236', title: '男士夹克外套春秋薄款休闲', price: 329.0, stock: 430, category: '男装', scenes: ['日常通勤', '换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: 'L 码', price: 329, stock: 220 }, { name: 'XL 码', price: 329, stock: 210 }] },
  { product_no: '3781182303640879237', title: '男士毛呢大衣中长款冬季外套', price: 599.0, stock: 180, category: '男装', scenes: ['面试正式场合', '换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: 'L 码', price: 599, stock: 90 }, { name: 'XL 码', price: 599, stock: 90 }] },
  { product_no: '3781182303640879238', title: '男士卫衣加绒宽松休闲套头衫', price: 169.0, stock: 760, category: '男装', scenes: ['周末休闲', '换季添衣'], services: ['七天无理由'], skus: [{ name: 'L 码', price: 169, stock: 380 }, { name: 'XL 码', price: 169, stock: 380 }] },
  { product_no: '3781182303640879239', title: '男士牛仔裤直筒弹力修身长裤', price: 199.0, stock: 680, category: '男装', scenes: ['日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: '30 码', price: 199, stock: 240 }, { name: '32 码', price: 199, stock: 440 }] },
  { product_no: '3781182303640879240', title: '男士羽绒服短款轻薄保暖外套', price: 559.0, stock: 240, category: '男装', scenes: ['换季添衣'], services: ['七天无理由', '一年质保'], skus: [{ name: 'L 码', price: 559, stock: 120 }, { name: 'XL 码', price: 559, stock: 120 }] },
  { product_no: '3781182303640879241', title: '男士针织毛衣圆领套头打底衫', price: 189.0, stock: 520, category: '男装', scenes: ['日常通勤', '换季添衣'], services: ['七天无理由'], skus: [{ name: 'L 码', price: 189, stock: 260 }, { name: 'XL 码', price: 189, stock: 260 }] },
  { product_no: '3781182303640879242', title: '男士休闲西装外套修身单排扣', price: 399.0, stock: 210, category: '男装', scenes: ['面试正式场合'], services: ['七天无理由', '运费险'], skus: [{ name: 'L 码', price: 399, stock: 110 }, { name: 'XL 码', price: 399, stock: 100 }] },
  { product_no: '3781182303640879243', title: '女士粗跟单鞋通勤浅口工作鞋', price: 259.0, stock: 480, category: '鞋靴', scenes: ['日常通勤', '面试正式场合'], services: ['七天无理由', '运费险'], skus: [{ name: '36 码', price: 259, stock: 160 }, { name: '37 码', price: 259, stock: 160 }, { name: '38 码', price: 259, stock: 160 }] },
  { product_no: '3781182303640879244', title: '女士短靴马丁靴加绒保暖', price: 329.0, stock: 360, category: '鞋靴', scenes: ['换季添衣', '周末休闲'], services: ['七天无理由', '运费险'], skus: [{ name: '37 码', price: 329, stock: 180 }, { name: '38 码', price: 329, stock: 180 }] },
  { product_no: '3781182303640879245', title: '女士雪地靴保暖防水短筒靴', price: 299.0, stock: 300, category: '鞋靴', scenes: ['换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: '37 码', price: 299, stock: 150 }, { name: '38 码', price: 299, stock: 150 }] },
  { product_no: '3781182303640879246', title: '男士商务皮鞋真皮系带正装鞋', price: 459.0, stock: 220, category: '鞋靴', scenes: ['面试正式场合'], services: ['七天无理由', '正品保障'], skus: [{ name: '41 码', price: 459, stock: 110 }, { name: '42 码', price: 459, stock: 110 }] },
  { product_no: '3781182303640879247', title: '男士运动跑鞋减震透气休闲鞋', price: 339.0, stock: 540, category: '鞋靴', scenes: ['周末休闲', '运动健身'], services: ['七天无理由', '运费险'], skus: [{ name: '41 码', price: 339, stock: 270 }, { name: '42 码', price: 339, stock: 270 }] },
  { product_no: '3781182303640879248', title: '女士帆布鞋低帮百搭休闲鞋', price: 139.0, stock: 800, category: '鞋靴', scenes: ['周末休闲', '日常通勤'], services: ['七天无理由'], skus: [{ name: '36 码', price: 139, stock: 400 }, { name: '37 码', price: 139, stock: 400 }] },
  { product_no: '3781182303640879249', title: '男士休闲板鞋小白鞋百搭', price: 249.0, stock: 460, category: '鞋靴', scenes: ['周末休闲', '日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: '41 码', price: 249, stock: 230 }, { name: '42 码', price: 249, stock: 230 }] },
  { product_no: '3781182303640879250', title: '女士高跟凉鞋细跟一字扣夏季', price: 229.0, stock: 320, category: '鞋靴', scenes: ['约会聚会'], services: ['七天无理由', '运费险'], skus: [{ name: '37 码', price: 229, stock: 160 }, { name: '38 码', price: 229, stock: 160 }] },
  { product_no: '3781182303640879251', title: '女士斜挎小方包链条单肩包', price: 189.0, stock: 520, category: '箱包', scenes: ['约会聚会', '日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: '米白色', price: 189, stock: 260 }, { name: '黑色', price: 189, stock: 260 }] },
  { product_no: '3781182303640879252', title: '男士商务双肩包电脑背包大容量', price: 259.0, stock: 430, category: '箱包', scenes: ['日常通勤', '出差旅行'], services: ['七天无理由', '一年质保'], skus: [{ name: '标准款', price: 259, stock: 430 }] },
  { product_no: '3781182303640879253', title: '女士手提包大容量通勤托特包', price: 299.0, stock: 360, category: '箱包', scenes: ['日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: '棕色', price: 299, stock: 180 }, { name: '黑色', price: 299, stock: 180 }] },
  { product_no: '3781182303640879254', title: '行李箱万向轮登机箱 20 寸', price: 399.0, stock: 280, category: '箱包', scenes: ['出差旅行'], services: ['七天无理由', '一年质保'], skus: [{ name: '20 寸', price: 399, stock: 280 }] },
  { product_no: '3781182303640879255', title: '男士真皮钱包短款多卡位', price: 129.0, stock: 640, category: '箱包', scenes: ['节日送礼', '日常通勤'], services: ['七天无理由', '正品保障'], skus: [{ name: '黑色', price: 129, stock: 640 }] },
  { product_no: '3781182303640879256', title: '女士晚宴手拿包链条单肩小包', price: 219.0, stock: 240, category: '箱包', scenes: ['约会聚会'], services: ['七天无理由', '运费险'], skus: [{ name: '银色', price: 219, stock: 120 }, { name: '黑色', price: 219, stock: 120 }] },
  { product_no: '3781182303640879257', title: '儿童书包小学生减负护脊双肩包', price: 159.0, stock: 560, category: '箱包', scenes: ['日常通勤'], services: ['七天无理由', '运费险'], skus: [{ name: '蓝色', price: 159, stock: 280 }, { name: '粉色', price: 159, stock: 280 }] },
  { product_no: '3781182303640879258', title: '旅行收纳袋衣物整理包六件套', price: 59.0, stock: 1400, category: '箱包', scenes: ['出差旅行'], services: ['七天无理由'], skus: [{ name: '六件套', price: 59, stock: 1400 }] },
  { product_no: '3781182303640879259', title: '女士真皮腰带细款装饰皮带', price: 99.0, stock: 720, category: '配饰', scenes: ['日常通勤', '约会聚会'], services: ['七天无理由'], skus: [{ name: '黑色', price: 99, stock: 360 }, { name: '棕色', price: 99, stock: 360 }] },
  { product_no: '3781182303640879260', title: '女士丝巾春秋薄款百搭方巾', price: 79.0, stock: 900, category: '配饰', scenes: ['节日送礼', '约会聚会'], services: ['七天无理由'], skus: [{ name: '印花款', price: 79, stock: 900 }] },
  { product_no: '3781182303640879261', title: '男士商务皮带自动扣真皮腰带', price: 149.0, stock: 610, category: '配饰', scenes: ['面试正式场合', '节日送礼'], services: ['七天无理由', '正品保障'], skus: [{ name: '黑色', price: 149, stock: 610 }] },
  { product_no: '3781182303640879262', title: '女士羊毛围巾加厚保暖披肩', price: 119.0, stock: 580, category: '配饰', scenes: ['换季添衣', '节日送礼'], services: ['七天无理由'], skus: [{ name: '米色', price: 119, stock: 290 }, { name: '驼色', price: 119, stock: 290 }] },
  { product_no: '3781182303640879263', title: '女士发夹头饰套装简约百搭', price: 39.0, stock: 1600, category: '配饰', scenes: ['约会聚会'], services: ['七天无理由'], skus: [{ name: '六件套', price: 39, stock: 1600 }] },
  { product_no: '3781182303640879264', title: '男士领带商务正装免打结', price: 69.0, stock: 480, category: '配饰', scenes: ['面试正式场合'], services: ['七天无理由'], skus: [{ name: '藏青色', price: 69, stock: 480 }] },
  { product_no: '3781182303640879265', title: '女士墨镜防紫外线偏光太阳镜', price: 129.0, stock: 660, category: '配饰', scenes: ['出差旅行', '约会聚会'], services: ['七天无理由'], skus: [{ name: '茶色', price: 129, stock: 330 }, { name: '黑色', price: 129, stock: 330 }] },
  { product_no: '3781182303640879266', title: '儿童帽子围巾两件套秋冬保暖', price: 79.0, stock: 540, category: '配饰', scenes: ['换季添衣', '节日送礼'], services: ['七天无理由'], skus: [{ name: '均码', price: 79, stock: 540 }] },
  { product_no: '3781182303640879267', title: '儿童卫衣春秋薄款卡通套头衫', price: 99.0, stock: 820, category: '童装', scenes: ['日常通勤', '换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: '110 码', price: 99, stock: 410 }, { name: '130 码', price: 99, stock: 410 }] },
  { product_no: '3781182303640879268', title: '儿童牛仔裤弹力休闲长裤', price: 119.0, stock: 700, category: '童装', scenes: ['日常通勤'], services: ['七天无理由'], skus: [{ name: '110 码', price: 119, stock: 350 }, { name: '130 码', price: 119, stock: 350 }] },
  { product_no: '3781182303640879269', title: '儿童连衣裙夏季公主裙', price: 129.0, stock: 560, category: '童装', scenes: ['节日送礼', '约会聚会'], services: ['七天无理由', '运费险'], skus: [{ name: '110 码', price: 129, stock: 280 }, { name: '130 码', price: 129, stock: 280 }] },
  { product_no: '3781182303640879270', title: '儿童羽绒服轻薄保暖外套', price: 299.0, stock: 320, category: '童装', scenes: ['换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: '110 码', price: 299, stock: 160 }, { name: '130 码', price: 299, stock: 160 }] },
  { product_no: '3781182303640879271', title: '儿童运动套装两件套休闲', price: 139.0, stock: 640, category: '童装', scenes: ['周末休闲', '运动健身'], services: ['七天无理由'], skus: [{ name: '110 码', price: 139, stock: 320 }, { name: '130 码', price: 139, stock: 320 }] },
  { product_no: '3781182303640879272', title: '儿童睡衣家居服纯棉套装', price: 89.0, stock: 900, category: '童装', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: '110 码', price: 89, stock: 450 }, { name: '130 码', price: 89, stock: 450 }] },
  { product_no: '3781182303640879273', title: '儿童防晒衣轻薄透气外套', price: 99.0, stock: 760, category: '童装', scenes: ['周末休闲', '出差旅行'], services: ['七天无理由'], skus: [{ name: '110 码', price: 99, stock: 380 }, { name: '130 码', price: 99, stock: 380 }] },
  { product_no: '3781182303640879274', title: '儿童帆布鞋软底防滑休闲鞋', price: 109.0, stock: 480, category: '童装', scenes: ['日常通勤', '周末休闲'], services: ['七天无理由', '运费险'], skus: [{ name: '28 码', price: 109, stock: 240 }, { name: '30 码', price: 109, stock: 240 }] },
  { product_no: '3781182303640879275', title: '女士无痕内衣聚拢舒适文胸', price: 119.0, stock: 860, category: '内衣', scenes: ['日常通勤'], services: ['七天无理由'], skus: [{ name: 'M 码', price: 119, stock: 430 }, { name: 'L 码', price: 119, stock: 430 }] },
  { product_no: '3781182303640879276', title: '女士纯棉内裤中腰三角裤三条装', price: 69.0, stock: 1500, category: '内衣', scenes: ['日常通勤'], services: ['七天无理由'], skus: [{ name: 'M 码', price: 69, stock: 750 }, { name: 'L 码', price: 69, stock: 750 }] },
  { product_no: '3781182303640879277', title: '男士纯棉平角内裤三条装', price: 89.0, stock: 1300, category: '内衣', scenes: ['日常通勤'], services: ['七天无理由'], skus: [{ name: 'L 码', price: 89, stock: 650 }, { name: 'XL 码', price: 89, stock: 650 }] },
  { product_no: '3781182303640879278', title: '女士保暖内衣加绒套装秋冬', price: 159.0, stock: 620, category: '内衣', scenes: ['换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: 'M 码', price: 159, stock: 310 }, { name: 'L 码', price: 159, stock: 310 }] },
  { product_no: '3781182303640879279', title: '男士保暖秋衣秋裤套装加绒', price: 169.0, stock: 580, category: '内衣', scenes: ['换季添衣'], services: ['七天无理由', '运费险'], skus: [{ name: 'L 码', price: 169, stock: 290 }, { name: 'XL 码', price: 169, stock: 290 }] },
  { product_no: '3781182303640879280', title: '女士家居服套装纯棉长袖睡衣', price: 139.0, stock: 700, category: '内衣', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: 'M 码', price: 139, stock: 350 }, { name: 'L 码', price: 139, stock: 350 }] },
  { product_no: '3781182303640879281', title: '保湿精华水补水收缩毛孔爽肤水', price: 159.0, stock: 620, category: '美妆', scenes: ['日常通勤', '节日送礼'], services: ['七天无理由', '正品保障'], skus: [{ name: '150ml', price: 159, stock: 620 }] },
  { product_no: '3781182303640879282', title: '氨基酸洁面乳温和清洁不紧绷', price: 89.0, stock: 980, category: '美妆', scenes: ['日常通勤'], services: ['七天无理由', '正品保障'], skus: [{ name: '100g', price: 89, stock: 980 }] },
  { product_no: '3781182303640879283', title: '清爽防晒霜 SPF50 不油腻', price: 129.0, stock: 840, category: '美妆', scenes: ['出差旅行', '周末休闲'], services: ['七天无理由', '正品保障'], skus: [{ name: '50ml', price: 129, stock: 840 }] },
  { product_no: '3781182303640879284', title: '眼影盘大地色日常百搭十二色', price: 99.0, stock: 760, category: '美妆', scenes: ['约会聚会', '节日送礼'], services: ['七天无理由', '正品保障'], skus: [{ name: '十二色', price: 99, stock: 760 }] },
  { product_no: '3781182303640879285', title: '护手霜滋润保湿三支装', price: 59.0, stock: 1200, category: '美妆', scenes: ['换季添衣', '节日送礼'], services: ['七天无理由'], skus: [{ name: '三支装', price: 59, stock: 1200 }] },
  { product_no: '3781182303640879286', title: '记忆棉枕头护颈椎助眠枕', price: 129.0, stock: 540, category: '家居', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: '标准款', price: 129, stock: 540 }] },
  { product_no: '3781182303640879287', title: '珊瑚绒沙发毯午睡盖毯', price: 79.0, stock: 880, category: '家居', scenes: ['日常家用', '节日送礼'], services: ['七天无理由'], skus: [{ name: '150x200', price: 79, stock: 880 }] },
  { product_no: '3781182303640879288', title: '浴室防滑地垫吸水脚垫', price: 45.0, stock: 1400, category: '家居', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: '40x60', price: 45, stock: 1400 }] },
  { product_no: '3781182303640879289', title: '厨房收纳架多层置物架台面', price: 69.0, stock: 900, category: '家居', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: '三层', price: 69, stock: 900 }] },
  { product_no: '3781182303640879290', title: '落地晾衣架折叠晾晒架', price: 99.0, stock: 700, category: '家居', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: '标准款', price: 99, stock: 700 }] },
  { product_no: '3781182303640879291', title: '蓝牙音箱便携户外防水重低音', price: 199.0, stock: 420, category: '数码', scenes: ['周末休闲', '运动健身'], services: ['七天无理由', '一年质保'], skus: [{ name: '黑色', price: 199, stock: 420 }] },
  { product_no: '3781182303640879292', title: '手机快充充电器 65W 氮化镓', price: 89.0, stock: 1100, category: '数码', scenes: ['出差旅行', '日常通勤'], services: ['七天无理由', '一年质保'], skus: [{ name: '单口', price: 89, stock: 1100 }] },
  { product_no: '3781182303640879293', title: '移动电源 20000mAh 双向快充', price: 129.0, stock: 860, category: '数码', scenes: ['出差旅行'], services: ['七天无理由', '一年质保'], skus: [{ name: '白色', price: 129, stock: 860 }] },
  { product_no: '3781182303640879294', title: '智能手环运动计步心率防水', price: 159.0, stock: 640, category: '数码', scenes: ['运动健身'], services: ['七天无理由', '一年质保'], skus: [{ name: '黑色', price: 159, stock: 640 }] },
  { product_no: '3781182303640879295', title: '婴儿浴巾纯棉吸水两条装', price: 69.0, stock: 900, category: '母婴', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: '两条装', price: 69, stock: 900 }] },
  { product_no: '3781182303640879296', title: '儿童吸管水杯防漏学饮杯', price: 59.0, stock: 1100, category: '母婴', scenes: ['日常家用', '日常通勤'], services: ['七天无理由'], skus: [{ name: '300ml', price: 59, stock: 1100 }] },
  { product_no: '3781182303640879297', title: '婴儿口水巾围兜纯棉五条装', price: 39.0, stock: 1600, category: '母婴', scenes: ['日常家用'], services: ['七天无理由'], skus: [{ name: '五条装', price: 39, stock: 1600 }] },
  { product_no: '3781182303640879298', title: '每日坚果混合装 30 包礼盒', price: 99.0, stock: 1300, category: '食品', scenes: ['节日送礼', '日常通勤'], services: ['七天无理由', '闪电发货'], skus: [{ name: '30 包', price: 99, stock: 1300 }] },
  { product_no: '3781182303640879299', title: '蜂蜜柚子茶冲饮罐装 500g', price: 39.0, stock: 1700, category: '食品', scenes: ['日常家用', '节日送礼'], services: ['七天无理由', '闪电发货'], skus: [{ name: '500g', price: 39, stock: 1700 }] },
  { product_no: '3781182303640879300', title: '全麦面包早餐代餐整箱装', price: 49.0, stock: 1500, category: '食品', scenes: ['日常通勤'], services: ['七天无理由', '闪电发货'], skus: [{ name: '整箱装', price: 49, stock: 1500 }] },
];

/** 快捷短语：覆盖开场、商品、价格、物流、订单、售后、安抚、结束八类场景。 */
export const PHRASES: SeedPhrase[] = [
  { category: '开场', title: '标准问候', content: '亲，您好，很高兴为您服务，请问有什么可以帮您？' },
  { category: '开场', title: '稍等回复', content: '亲，稍等一下，我马上帮您核实～' },
  { category: '开场', title: '买家静默唤回', content: '亲，还在的吗？您刚才问的问题我这边已经帮您确认好了，随时可以回复您～' },
  { category: '商品', title: '尺码推荐', content: '亲，按您提供的身高体重，建议选择 {推荐尺码}；如果喜欢宽松一点，可以拍大一码哦～' },
  { category: '商品', title: '材质说明', content: '亲，这款面料是 {材质成分}，亲肤透气，日常穿着比较舒服～' },
  { category: '商品', title: '色差说明', content: '亲，因为拍摄光线和手机屏幕显示会有轻微差异，实物颜色更接近 {主色调}，比较介意的话可以先看下买家秀哦～' },
  { category: '商品', title: '库存说明', content: '亲，目前 {规格} 还有现货，拍下后会在 {发货时效} 内为您安排发出～' },
  { category: '商品', title: '参数说明', content: '亲，这款的主要参数是：{参数明细}，详情页也有完整标注，您看还有哪里需要我补充的？' },
  { category: '商品', title: '正品保障', content: '亲，我们是品牌官方授权店铺，支持防伪查询，您可以放心购买哦～' },
  { category: '价格', title: '优惠说明', content: '亲，目前店铺 {活动名称} 活动进行中，下单可以直接享受优惠哦～' },
  { category: '价格', title: '到手价说明', content: '亲，这款到手价 {到手价} 元，是 {优惠方式} 之后的实付金额，下单页面会直接显示哦～' },
  { category: '价格', title: '优惠券引导', content: '亲，您可以先领取 {优惠券名称}，下单时自动抵扣，还能和店铺满减一起使用～' },
  { category: '价格', title: '价保说明', content: '亲，这款支持 {价保天数} 天价保，如果期间降价，可以在订单页申请价保补差～' },
  { category: '价格', title: '还价婉拒', content: '亲，价格都是店铺统一的 {活动价}，实在没办法再优惠了，我帮您留意更划算的入手时机好不好？' },
  { category: '物流', title: '发货时效', content: '亲，商品会在 {发货时效} 内为您发出，发出后物流一般 2-4 天送达哦～' },
  { category: '物流', title: '物流核实', content: '亲，非常抱歉给您带来不便，我马上帮您联系快递核实物流进度～' },
  { category: '物流', title: '指定快递', content: '亲，默认发 {默认快递}，需要指定的话我帮您备注，实际以仓库出库为准哦～' },
  { category: '物流', title: '加急申请', content: '亲，我帮您备注加急优先发货，仓库会尽量为您安排，具体以物流揽收时间为准～' },
  { category: '物流', title: '派送异常', content: '亲，我马上联系快递核实并申请重新派送，麻烦您留意一下电话哦～' },
  { category: '订单', title: '修改地址', content: '亲，订单还没发货，我帮您提交修改收货地址，改好之后在聊天里同步给您～' },
  { category: '订单', title: '取消订单', content: '亲，订单未发货可以取消，您点"申请退款"后我这边同步仓库拦截，退款会原路退回～' },
  { category: '订单', title: '催发货', content: '亲，非常抱歉让您久等，我已经帮您催单，仓库会优先为您安排出库～' },
  { category: '售后', title: '安抚话术', content: '亲，非常抱歉给您带来不好的体验，我们一定会给您处理好，请您放心～' },
  { category: '售后', title: '退货引导', content: '亲，支持七天无理由退换，您可以在订单页面点击"申请售后"，选择退货退款即可～' },
  { category: '售后', title: '换货引导', content: '亲，支持换货，您在订单里申请售后选择"换货"，寄回后我们收到会第一时间安排重新发出～' },
  { category: '售后', title: '瑕疵处理', content: '亲，非常抱歉给您带来不好的体验，麻烦您拍一下瑕疵的位置，我核实后马上给您退换或者补发～' },
  { category: '售后', title: '补发安排', content: '亲，核实无误后我马上为您安排补发，预计 {补发时效} 内寄出，运费由我们承担～' },
  { category: '售后', title: '退款进度', content: '亲，您的退款已经提交，一般 1-3 个工作日原路退回到付款账户，麻烦您留意到账哦～' },
  { category: '安抚', title: '情绪降温', content: '亲，我特别理解您现在的心情，换我也会着急，我马上帮您处理，一定给您一个结果～' },
  { category: '安抚', title: '升级处理告知', content: '亲，您的问题我这边权限有限，已经帮您升级给主管处理，稍后会有专人和您对接，请您放心～' },
  { category: '结束', title: '标准结束语', content: '亲，还有其他可以帮您的吗？如果没有问题，祝您生活愉快，感谢您的咨询～' },
  { category: '结束', title: '主动跟进', content: '亲，这个问题我帮您持续跟进，有结果第一时间回复您，您不用一直守着哦～' },
  { category: '开场', title: '需求确认', content: '亲，为了给您更准确的建议，方便告诉我身高体重和平时的尺码吗？' },
  { category: '商品', title: '版型说明', content: '亲，这款是 {版型} 版型，日常穿着比较 {穿着效果}，按尺码表选择就可以啦～' },
  { category: '商品', title: '洗涤建议', content: '亲，建议 {洗涤方式}，水温不要太高，避免长时间暴晒，这样不容易缩水和掉色～' },
  { category: '商品', title: '断码说明', content: '亲，{规格} 目前断码了，预计 {补货时间} 到货，我可以帮您登记到货提醒～' },
  { category: '商品', title: '搭配建议', content: '亲，这款搭配 {搭配单品} 很出效果，日常和通勤都比较好穿～' },
  { category: '价格', title: '预售说明', content: '亲，这款是预售款，预计 {发货时效} 内发货；比较介意的话可以先关注，到货我再提醒您～' },
  { category: '订单', title: '退换时效', content: '亲，收到货后 7 天内可以申请退换，吊牌和包装尽量保持完整，处理起来会更快哦～' },
  { category: '售后', title: '掉色处理', content: '亲，非常抱歉，深色衣物首次清洗可能会有少量浮色，麻烦您把照片发我，我核实后马上给您处理～' },
  { category: '售后', title: '缩水处理', content: '亲，非常抱歉给您带来不便，麻烦您拍一下现在的尺寸和洗标，我核实后马上帮您安排退换～' },
  { category: '售后', title: '发错货处理', content: '亲，实在抱歉发错了，我马上帮您安排换货，来回运费由我们承担，您看可以吗？' },
];

/**
 * 沟通风格：8 种买家性格。
 * 方案 10.3 的默认聊天占比为「友善 30 / 急躁 15 / 直爽 20 / 纠结 20 / 沉默 15」，
 * 因此基础五种按该口径填写（合计 100%）；后三种为扩充风格，默认不参与分配（ratio 为空），
 * 带教可在《沟通风格》页按需填写占比后生效。
 */
export const STYLES: SeedStyle[] = [
  { code: 'friendly', name: '友善随和型', description: '语气客气、容易接受解释', tone: '好的呢，谢谢亲～', emotion: 15, ratio: 30, emotional: false },
  { code: 'impatient', name: '急躁易怒型', description: '语气急促、容易升级为投诉', tone: '到底什么时候发？我都等了三天了！', emotion: 65, ratio: 15, emotional: true },
  { code: 'direct', name: '直爽高效型', description: '只问关键点，要求明确答案', tone: '直接说能不能今天发。', emotion: 30, ratio: 20, emotional: false },
  { code: 'hesitant', name: '纠结谨慎型', description: '反复确认细节，关注风险与售后', tone: '如果收到不合适，退货麻烦吗？', emotion: 40, ratio: 20, emotional: true },
  { code: 'silent', name: '沉默寡言型', description: '回复极短，需要客服主动引导', tone: '嗯。多少钱？', emotion: 20, ratio: 15, emotional: false },
  { code: 'newbie', name: '新手小白型', description: '不熟悉平台流程，需要一步步引导操作', tone: '啊？我不太会用，你说的那个按钮在哪里呀？', emotion: 25, ratio: null, emotional: false },
  { code: 'bargain', name: '精明比价型', description: '精打细算，反复比价并要求额外优惠', tone: '我刚在别家看到更便宜的，你们能再让点吗？', emotion: 35, ratio: null, emotional: false },
  { code: 'skeptic', name: '多疑较真型', description: '对承诺存疑，要凭证、要书面确认', tone: '你说了算吗？能给我个截图或者保证吗？', emotion: 45, ratio: null, emotional: true },
];

/**
 * 历史售前通用追问库：保留用于旧数据识别/兼容，不再用于“补足剧本轮数”。
 * 新剧本只能使用原始核心问题或明确同主题、满足触发条件的衍生问题。
 */
export const FOLLOW_UPS_PRESALE: SeedFollowUp[] = [
  { question: '那大概多久能处理好呢？', keyPoints: ['发货', '时间'] },
  { question: '我再看一下别家，你们有什么优势吗？', keyPoints: ['优势', '保障'] },
  { question: '现在下单还有什么额外优惠吗？', keyPoints: ['优惠', '活动'] },
  { question: '这个和详情页写的不太一样啊', keyPoints: ['详情页', '核实'] },
  { question: '你能帮我确认一下吗？', keyPoints: ['确认', '回复'] },
  { question: '那我再考虑一下吧', keyPoints: ['考虑', '随时'] },
];

/**
 * 客户 2026-10-03：一次接待里的问题要按比例混合售前/售后——
 * 大部分是「**还没有订单**、只咨询商品信息」的售前问题，小部分是「**买完商品后**」的订单类问题。
 * 下面两组就是用来做这个混合的题库（不是补轮数用的追问池）：
 * - ORDER_AFTERSALE_QUESTIONS：买完商品后问订单/快递/催发货这类，属于**售后**；
 * - PRESALE_PRODUCT_QUESTIONS：纯商品咨询（颜色/面料/尺码/评价/优惠），属于**售前**。
 */
export const ORDER_AFTERSALE_QUESTIONS: SeedFollowUp[] = [
  { question: '我地址填错了，能帮我改一下收货地址吗？', keyPoints: ['地址', '登记'] },
  { question: '麻烦帮我换个快递，我不想要中通', keyPoints: ['快递', '备注'] },
  { question: '都两天了怎么还没发货，能帮我催一下吗？', keyPoints: ['催单', '时间'] },
  { question: '我拍错规格了，能帮我改一下订单吗？', keyPoints: ['订单', '规格'] },
  { question: '收货人电话写错了，帮我改一下电话吧', keyPoints: ['电话', '修改'] },
  { question: '能帮我备注一下工作日再送吗？', keyPoints: ['备注', '配送'] },
];

/**
 * 纯商品咨询（售前）：没有订单，只是问商品本身。
 *
 * 注意：这一组是**补进来的**问题，会出现在任何品类的会话里，所以只能用
 * 「**与品类无关**」的问法（优惠 / 活动 / 赠品 / 评价 / 现货 / 运费险 / 发货时效 / 发票），
 * 不能出现尺码、面料这类只在服装下成立的词——否则就违反了客户 2026-10-03 的
 * 「商品问题必须和实际商品一致」要求（校验见 domain/product-consistency.ts）。
 */
export const PRESALE_PRODUCT_QUESTIONS: SeedFollowUp[] = [
  { question: '这款现在有活动吗，和会员价能一起用吗？', keyPoints: ['优惠', '活动'] },
  { question: '现在下单有什么赠品吗？', keyPoints: ['赠品', '活动'] },
  { question: '评价里说的和详情页一致吗？', keyPoints: ['评价', '核实'] },
  { question: '现在拍是现货吗，多久能发出来？', keyPoints: ['现货', '发货'] },
  { question: '这个支持运费险吗？', keyPoints: ['运费险', '保障'] },
  { question: '可以开发票吗？', keyPoints: ['发票', '登记'] },
];

/** 售后追问：用于补足剧本轮数，偏向处理方案、时效与情绪安抚。 */
export const FOLLOW_UPS_AFTERSALE: SeedFollowUp[] = [
  { question: '如果不行的话我该怎么办？', keyPoints: ['方案', '保障'] },
  { question: '什么时候能给我结果？', keyPoints: ['时间', '回复'] },
  { question: '我要投诉你们！', keyPoints: ['抱歉', '主管'] },
  { question: '你们这个质量也太差了吧', keyPoints: ['抱歉', '核实'] },
  { question: '我不要补偿，我就要退货', keyPoints: ['退货', '运费'] },
  { question: '已经等了好几天了，还没人处理', keyPoints: ['抱歉', '加急'] },
];
