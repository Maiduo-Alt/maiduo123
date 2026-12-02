import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { BizError, ERR } from '../../common/errors';
import { normalizePage, pageResult, PageQuery } from '../../common/pagination';
import { allocateStyles, normalizeRatios } from '../../domain/style-ratio';
import { createRng } from '../../domain/rng';
import { checkRounds } from '../../domain/extraction';
import { buildQuestionSeq as buildSeq, normalizeLegacyQuestionSeq } from '../../domain/question-seq';
import { SettingsService } from '../settings/settings.service';
import { ScriptQuestion } from '../../domain/types';
import { BUILTIN_QA_BY_NAME } from '../../db/seed-content';
import { isProductCompatibleWithQuestions, questionCategoryRule } from '../../domain/product-consistency';
import { buildConversationPlan, generateSemanticGoals, inferGeneratedCustomerGoal } from '../../domain/semantic-goal-generator';
import { inferCustomerGoal } from '../../domain/conversation-state';
import {
  AutoBackgroundCandidate,
  buildDistinctScriptName,
  diversifyScriptQuestionSeq,
  pickAutoBackgroundsForQa,
} from '../../domain/script-variation';

/** 案例回流统一使用的背景名（方案 F3-07）。 */
const CASE_BACKGROUND_NAME = '案例回流';

type ScenarioQa = {
  id: number;
  template_name: string;
  accepted_answer?: string | null;
  stage: string;
  category?: string | null;
  question_list: string[];
  key_points: string[][];
};

/**
 * 一条 buyer_qa 就是一条完整的客户咨询主题。
 *
 * 旧逻辑会把同一条咨询内容再次按关键词拆组，导致“工艺细节”里的
 * “包边/锁边、走线、内衬”被拆成多个一轮场景；反过来又可能把不同 QA
 * 中同属“售后处理”的问题合并到一起。两种情况都会破坏真实对话逻辑。
 *
 * 现在严格保留 QA 边界：批量选择多条咨询内容时，每条 QA 独立形成场景，
 * QA 内部的问题顺序和上下文关系原样保留。
 */
function groupScenarioQas(qas: ScenarioQa[]): ScenarioQa[] {
  return qas
    .map((qa) => {
      const questions = Array.isArray(qa.question_list) ? qa.question_list : [];
      const points = Array.isArray(qa.key_points) ? qa.key_points : [];
      const questionList: string[] = [];
      const keyPoints: string[][] = [];

      questions.forEach((question, index) => {
        const text = String(question || '').trim();
        if (!text) return;
        questionList.push(text);
        keyPoints.push(points[index]?.length ? points[index] : ['有效回应']);
      });

      return {
        id: qa.id,
        template_name: qa.template_name,
        accepted_answer: qa.accepted_answer,
        stage: qa.stage,
        category: qa.category,
        question_list: questionList,
        key_points: keyPoints,
      };
    })
    .filter((qa) => qa.question_list.length > 0);
}

@Injectable()
export class ScriptsService {
  private readonly logger = new Logger(ScriptsService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService
  ) {}

  async list(query: PageQuery & { keyword?: string; category?: string; stage?: string; status?: string; productId?: string }) {
    const { page, pageSize, offset, limit } = normalizePage(query);
    const where: string[] = ['1=1'];
    const args: unknown[] = [];
    if (query.keyword) {
      args.push(`%${query.keyword}%`);
      where.push(`(s.name ILIKE $${args.length} OR s.script_no ILIKE $${args.length})`);
    }
    if (query.category) {
      args.push(query.category);
      where.push(`s.category = $${args.length}`);
    }
    if (query.stage) {
      args.push(query.stage);
      where.push(`s.stage = $${args.length}`);
    }
    if (query.status !== undefined && query.status !== '') {
      args.push(Number(query.status));
      where.push(`s.status = $${args.length}`);
    }
    if (query.productId) {
      // JSONB 数组包含匹配，避免 LIKE '%id%' 把 id=1 误匹配到 [11]
      args.push(JSON.stringify([Number(query.productId)]));
      where.push(`s.product_ids @> $${args.length}::jsonb`);
    }
    const whereSql = where.join(' AND ');
    const total = await this.db.one<{ count: string }>(`SELECT count(*)::text AS count FROM scripts s WHERE ${whereSql}`, args);
    const rows = await this.db.many<any>(
      `SELECT s.id, s.script_no AS "scriptNo", s.name, s.category, s.stage, s.status,
              s.practiced_count AS "practicedCount", s.avg_score AS "avgScore",
              s.question_seq AS "questionSeq", s.product_ids AS "productIds",
              b.name AS "bgName", q.template_name AS "qaTemplate"
       FROM scripts s
       LEFT JOIN buyer_bg b ON b.id = s.bg_id
       LEFT JOIN buyer_qa q ON q.id = s.qa_id
       WHERE ${whereSql}
       ORDER BY s.id DESC OFFSET $${args.length + 1} LIMIT $${args.length + 2}`,
      [...args, offset, limit]
    );
    const list = rows.map((row) => ({ ...row, rounds: Array.isArray(row.questionSeq) ? row.questionSeq.length : 0 }));
    return pageResult(list, Number(total.count), page, pageSize);
  }

  /**
   * 剧本统计（方案 F3-12）：被练次数、平均得分、超时率，用来识别难点剧本。
   * 只把「已结束」的接待算进分母，进行中的会话不计入超时率。
   */
  async stats(limit = 100) {
    const rows = await this.db.many<any>(
      `SELECT s.id, s.script_no AS "scriptNo", s.name, s.category, s.stage, s.status,
              s.practiced_count AS "practicedCount", s.avg_score AS "avgScore",
              COALESCE(agg.sessionCount, 0) AS "sessionCount",
              COALESCE(agg.timeoutSessions, 0) AS "timeoutSessions"
       FROM scripts s
       LEFT JOIN (
         SELECT se.script_id AS script_id,
                count(*) AS sessionCount,
                sum(CASE WHEN se.timeout_count > 0 THEN 1 ELSE 0 END) AS timeoutSessions
         FROM sessions se JOIN attempts a ON a.id = se.attempt_id
         WHERE a.status <> 'running'
         GROUP BY se.script_id
       ) agg ON agg.script_id = s.id
       ORDER BY s.practiced_count DESC, s.id
       LIMIT $1`,
      [limit]
    );
    const withRate = rows.map((row) => {
      const sessionCount = Number(row.sessionCount || 0);
      const timeoutSessions = Number(row.timeoutSessions || 0);
      return {
        ...row,
        practicedCount: Number(row.practicedCount || 0),
        avgScore: row.avgScore === null || row.avgScore === undefined ? null : Number(row.avgScore),
        sessionCount,
        timeoutSessions,
        timeoutRate: sessionCount ? Math.round((timeoutSessions / sessionCount) * 1000) / 10 : 0,
      };
    });
    const practiced = withRate.filter((row) => row.sessionCount > 0);
    const totalSessions = practiced.reduce((sum, row) => sum + row.sessionCount, 0);
    const totalTimeouts = practiced.reduce((sum, row) => sum + row.timeoutSessions, 0);
    const scored = practiced.filter((row) => row.avgScore !== null);
    // rows 是按被练次数排序后的前 N 个，所以「剧本总数」要单独数，不能拿 rows.length 当总数
    const totalRow = await this.db.one<{ count: string }>(`SELECT count(*)::text AS count FROM scripts`);
    return {
      totals: {
        scripts: Number(totalRow?.count ?? withRate.length),
        listed: withRate.length,
        practicedScripts: practiced.length,
        sessions: totalSessions,
        timeoutRate: totalSessions ? Math.round((totalTimeouts / totalSessions) * 1000) / 10 : 0,
        avgScore: scored.length
          ? Math.round((scored.reduce((sum, row) => sum + (row.avgScore as number), 0) / scored.length) * 10) / 10
          : null,
      },
      // 难点剧本：练过且有超时记录的排在前面
      hardest: [...practiced]
        .sort((a, b) => b.timeoutRate - a.timeoutRate || (a.avgScore ?? 0) - (b.avgScore ?? 0))
        .slice(0, 10),
      rows: withRate,
    };
  }

  async detail(id: number) {
    const row = await this.db.one(
      `SELECT s.id, s.script_no AS "scriptNo", s.name, s.category, s.stage, s.status,
              s.question_seq AS "questionSeq", s.product_ids AS "productIds", s.practiced_count AS "practicedCount",
              s.avg_score AS "avgScore", b.name AS "bgName", b.description AS "bgDescription",
              q.template_name AS "qaTemplate", q.question AS "qaQuestion", q.accepted_answer AS "acceptedAnswer"
       FROM scripts s
       LEFT JOIN buyer_bg b ON b.id = s.bg_id
       LEFT JOIN buyer_qa q ON q.id = s.qa_id
       WHERE s.id = $1`,
      [id]
    );
    if (!row) throw new BizError(ERR.NOT_FOUND, '剧本不存在');
    const params = await this.settings.getParams();
    const questionSeq = normalizeLegacyQuestionSeq((row.questionSeq || []) as ScriptQuestion[]);
    return {
      ...row,
      questionSeq,
      customerGoal: inferCustomerGoal(questionSeq),
      roundsWarning: checkRounds(questionSeq.length, params),
    };
  }

  /**
   * 按案例创建剧本（方案 F3-07）：从《案例收藏》挑一个真实会话作为剧本来源。
   * 做法是把案例的买家消息先沉淀成一条「买家咨询内容」（同名复用），
   * 再走标准建剧本流程 —— 这样后续的批量生成、风格占比对它同样生效。
   */
  async createFromCase(body: { caseId: number; productIds: number[]; name?: string }, accountId: number) {
    if (!body.caseId) throw new BizError(ERR.PARAM, '请选择案例');
    if (!Array.isArray(body.productIds) || !body.productIds.length) throw new BizError(ERR.PARAM, '请至少关联一个商品');
    const caseRow = await this.db.one<{ id: number; title: string; stage: string }>(
      `SELECT id, title, stage FROM cases WHERE id = $1`,
      [body.caseId]
    );
    if (!caseRow) throw new BizError(ERR.NOT_FOUND, '案例不存在');

    const messages = await this.db.many<{ sender: string; content: string }>(
      `SELECT sender, content FROM case_messages WHERE case_id = $1 ORDER BY seq`,
      [body.caseId]
    );
    const questionList = messages
      .filter((message) => message.sender === 'buyer')
      .map((message) => String(message.content || '').trim())
      .filter(Boolean)
      .slice(0, 10);
    if (!questionList.length) throw new BizError(ERR.PARAM, '该案例没有买家消息，无法生成剧本');

    // 背景统一挂在「案例回流」下，避免每条案例都新建一个背景把素材库撑爆
    let background = await this.db.one<{ id: number }>(`SELECT id FROM buyer_bg WHERE name = $1`, [CASE_BACKGROUND_NAME]);
    if (!background) {
      background = await this.db.one<{ id: number }>(
        `INSERT INTO buyer_bg (name, description, category, created_by) VALUES ($1,$2,'案例回流',$3) RETURNING id`,
        [CASE_BACKGROUND_NAME, '由《案例收藏》的真实会话回流而来', accountId]
      );
    }

    const templateName = `案例-${caseRow.title}`.slice(0, 60);
    let content = await this.db.one<{ id: number }>(`SELECT id FROM buyer_qa WHERE template_name = $1`, [templateName]);
    if (!content) {
      content = await this.db.one<{ id: number }>(
        `INSERT INTO buyer_qa (template_name, question, question_list, key_points, accepted_answer, stage, category)
         VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$6,'案例回流') RETURNING id`,
        [
          templateName,
          questionList.join('；'),
          JSON.stringify(questionList),
          JSON.stringify(questionList.map(() => ['有效回应'])),
          '由案例收藏导入，请补充买家接受方案与要点',
          caseRow.stage === 'aftersale' ? 'aftersale' : 'presale',
        ]
      );
    }

    const created = await this.create(
      {
        bgId: background.id,
        qaId: content.id,
        productIds: body.productIds,
        stage: caseRow.stage,
        category: '案例回流',
        name: body.name,
      },
      accountId
    );
    return { ...created, contentId: content.id };
  }

  async create(body: any, accountId: number) {
    const rawStage = body.stage === 'auto' ? undefined : body.stage;
    body = { ...body, category: body.category || '培训', autoSemanticGoals: body.autoSemanticGoals ?? true };
    if (!body.qaId || (!body.bgId && !body.autoMatchBg)) throw new BizError(ERR.PARAM, '买家咨询背景和内容为必填项');
    if (!Array.isArray(body.productIds) || !body.productIds.length) throw new BizError(ERR.PARAM, '请至少关联一个商品');
    // scripts.style_id 是历史表结构中的必填兼容字段；实际会话风格由系统管理的沟通风格配置决定。
    const defaultStyle = await this.db.one<{ id: number; code: string }>(`SELECT id, code FROM styles WHERE status = 1 ORDER BY sort, id LIMIT 1`);
    if (!defaultStyle) throw new BizError(ERR.PARAM, '还没有可用的沟通风格，请先在系统管理中配置');
    // 客户 2026-10-14：新建剧本可指定买家沟通风格（如友善随和型），接待时该剧本的会话统一用此风格
    let styleId = defaultStyle.id;
    let styleCode = defaultStyle.code;
    let styleManual = !!body.styleManual;
    if (body.styleCode) {
      const pickedStyle = await this.db.one<{ id: number; code: string }>(`SELECT id, code FROM styles WHERE code = $1 AND status = 1`, [body.styleCode]);
      if (!pickedStyle) throw new BizError(ERR.PARAM, `沟通风格不存在或已停用：${body.styleCode}`);
      styleId = pickedStyle.id;
      styleCode = pickedStyle.code;
      styleManual = true;
    }
    const qa = await this.db.one<{ template_name: string; accepted_answer?: string | null; stage?: string; category?: string }>(
      `SELECT template_name, accepted_answer, stage, category FROM buyer_qa WHERE id = $1`,
      [body.qaId],
    );
    if (!qa) throw new BizError(ERR.PARAM, '买家咨询背景或内容不存在');
    const resolvedStage = (rawStage || qa.stage) === 'aftersale' ? 'aftersale' : 'presale';

    let bg: { id: number; name: string; description?: string } | null = null;
    if (body.bgId) {
      bg = await this.db.one<{ id: number; name: string; description?: string }>(
        `SELECT id, name, description FROM buyer_bg WHERE id = $1`,
        [body.bgId]
      );
    } else if (body.autoMatchBg) {
      const allBgs = await this.db.many<AutoBackgroundCandidate>(
        `SELECT id, name, description, category FROM buyer_bg ORDER BY id`
      );
      const picked = pickAutoBackgroundsForQa({ ...qa, stage: resolvedStage }, allBgs, 1, body.seed ?? Date.now())[0];
      if (picked) bg = { id: picked.id, name: picked.name, description: picked.description || undefined };
    }
    if (!bg) throw new BizError(ERR.PARAM, '买家咨询背景或内容不存在');

    const createdProductRows = await this.db.many<{ id: number; title: string; category: string }>(
      `SELECT id, title, category FROM products WHERE id IN (${body.productIds.map((_, i: number) => `$${i + 1}`).join(',')})`,
      body.productIds
    );
    const createdProductById = new Map(createdProductRows.map((row) => [Number(row.id), row]));
    const primaryProduct = createdProductById.get(Number(body.productIds[0]));

    const rawQuestionSeq = await this.buildQuestionSeq(body.qaId, body.questionSeq);
    const shouldDiversify =
      !Array.isArray(body.questionSeq) &&
      !body.skipVariation &&
      bg.name !== CASE_BACKGROUND_NAME;
    const generatedQuestionSeq = shouldDiversify
      ? diversifyScriptQuestionSeq(rawQuestionSeq, {
        bgName: bg.name,
        bgDescription: bg.description,
        productTitle: primaryProduct?.title,
        productCategory: primaryProduct?.category,
        styleCode,
        stage: resolvedStage,
        variantIndex: 0,
        seed: body.seed ?? Date.now(),
      })
      : rawQuestionSeq;

    const questionSeq = this.applySemanticGoals(
      body.autoSemanticGoals
        ? generateSemanticGoals(
          generatedQuestionSeq,
          [bg.name, bg.description].filter(Boolean).join(' '),
          undefined,
          { templateName: qa.template_name, acceptedAnswer: qa.accepted_answer || '' },
        )
        : generatedQuestionSeq,
      body.semanticGoalsBySeq
    );
    const stageName = resolvedStage === 'aftersale' ? '售后' : '售前';
    const bgShort = bg.name.replace(/^[^：:]*[：:]/, '') || bg.name;
    const name = body.name || `${stageName}-${bgShort}-${qa.template_name}`;
    /**
     * 客户 2026-10-03「不可出现商品问题和实际商品需求不一致」：
     * 单个创建时直接拦下来（比批量生成更适合"立刻告诉带教哪里不对"）。
     */
    for (const productId of body.productIds) {
      const category = String(createdProductById.get(Number(productId))?.category || '');
      if (!isProductCompatibleWithQuestions(category, questionSeq.map((q: any) => String(q.question)))) {
        const hit = questionSeq.find((q: any) => questionCategoryRule(String(q.question)))?.question || '';
        throw new BizError(
          ERR.PARAM,
          `商品与咨询内容不匹配：问题「${hit}」不适合商品分类「${category || '未分类'}」，请调整关联商品或换一条咨询内容`
        );
      }
    }
    const params = await this.settings.getParams();
    const [scriptNo] = await this.nextScriptNos(1);
    const row = await this.db.one<{ id: number }>(
      `INSERT INTO scripts (script_no, name, category, stage, bg_id, qa_id, style_id, style_manual, product_ids, question_seq, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,1,$11) RETURNING id`,
      [
        scriptNo,
        name,
        body.category || '培训',
        resolvedStage,
        bg.id,
        body.qaId,
        styleId,
        styleManual,
        JSON.stringify(body.productIds),
        JSON.stringify(questionSeq),
        accountId,
      ]
    );
    return { id: row.id, roundsWarning: checkRounds(questionSeq.length, params) };
  }

  async update(id: number, body: any) {
    const current = await this.db.one(`SELECT * FROM scripts WHERE id = $1`, [id]);
    if (!current) throw new BizError(ERR.NOT_FOUND, '剧本不存在');
    let questionSeq: ScriptQuestion[] | null = body.questionSeq ? body.questionSeq : null;
    if (questionSeq !== null) {
      if (!Array.isArray(questionSeq)) throw new BizError(ERR.PARAM, '问题序列必须是数组');
      const goalIds = new Set<string>();
      for (const question of questionSeq) {
        if (question.semanticGoals === undefined) continue;
        if (!Array.isArray(question.semanticGoals)) throw new BizError(ERR.PARAM, 'semanticGoals 必须是数组');
        for (const goal of question.semanticGoals) {
          if (!goal?.id || !goal.name || goalIds.has(goal.id) || !Array.isArray(goal.requiredPoints) || !goal.requiredPoints.length) {
            throw new BizError(ERR.PARAM, '语义目标需要唯一 id、名称和至少一个子要点');
          }
          goalIds.add(goal.id);
          const pointIds = new Set<string>();
          for (const point of goal.requiredPoints) {
            if (!point?.id || !point.label || pointIds.has(point.id) || !Array.isArray(point.matchAny) || !point.matchAny.length) {
              throw new BizError(ERR.PARAM, `语义目标「${goal.name}」的子要点需要唯一 id、名称和认可表达`);
            }
            pointIds.add(point.id);
          }
          if (goal.riskRules !== undefined && (!Array.isArray(goal.riskRules) || goal.riskRules.some((rule: any) =>
            !rule?.id || !rule.label || !Array.isArray(rule.matchAny) || !rule.matchAny.length
          ))) {
            throw new BizError(ERR.PARAM, `语义目标「${goal.name}」的风险规则配置无效`);
          }
        }
      }

      // 手工调整语义目标后同步主目标元数据，避免 semanticGoals.isPrimary 与
      // goalPriority / primaryGoal / customerGoal 出现两套口径。
      const goalsBySeq = Object.fromEntries(
        questionSeq.map((question) => [String(question.seq), question.semanticGoals || []]),
      );
      questionSeq = this.applySemanticGoals(questionSeq, goalsBySeq);
    }
    await this.db.query(
      `UPDATE scripts SET name = COALESCE($2, name), category = COALESCE($3, category), stage = COALESCE($4, stage),
                          product_ids = COALESCE($5::jsonb, product_ids), question_seq = COALESCE($6::jsonb, question_seq),
                          status = COALESCE($7, status), updated_at = now()
       WHERE id = $1`,
      [
        id,
        body.name ?? null,
        body.category ?? null,
        body.stage ?? null,
        body.productIds ? JSON.stringify(body.productIds) : null,
        questionSeq ? JSON.stringify(questionSeq) : null,
        body.status ?? null,
      ]
    );
    return { success: true };
  }

  /**
   * 删除剧本（2026-10-07 按客户要求）：有接待记录也直接物理删除。
   * 历史会话不受影响——会话的问题/商品快照存在 sessions 自己身上，
   * 《明细》对剧本表是 LEFT JOIN，删除后剧本名显示为空（前端兜底「已删除剧本」）。
   */
  async remove(id: number) {
    const row = await this.db.one<{ id: number }>(`DELETE FROM scripts WHERE id = $1 RETURNING id`, [id]);
    if (!row) throw new BizError(ERR.NOT_FOUND, '剧本不存在');
    return { success: true, mode: 'deleted' };
  }

  /**
   * 批量删除剧本（2026-10-07 客户新增）：清理用不上的剧本。
   * 单个/批量同一口径：一律物理删除（含已被练过的），历史接待明细不受影响
   * （sessions 自带问题与商品快照，《明细》LEFT JOIN 剧本名兜底显示）。
   * 先查真实存在的 id 再删，不存在的 id 不计入删除数。
   */
  async removeMany(ids: number[]) {
    const unique = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
    if (!unique.length) throw new BizError(ERR.PARAM, '请先选择要删除的剧本');
    if (unique.length > 500) throw new BizError(ERR.PARAM, '单次最多删除 500 个剧本，请分批操作');
    const placeholders = unique.map((_, i) => `$${i + 1}`).join(',');
    // 参数要按位置逐个展开（unique），不能写成 [unique]——那会把整个数组塞进 $1 导致类型错误
    const existingRows = await this.db.many<{ id: number }>(`SELECT id FROM scripts WHERE id IN (${placeholders})`, unique);
    const existing = (existingRows || []).map((row) => Number(row.id));
    if (!existing.length) return { success: true, deleted: 0, total: 0 };
    await this.db.query(`DELETE FROM scripts WHERE id IN (${existing.map((_, i) => `$${i + 1}`).join(',')})`, existing);
    return { success: true, deleted: existing.length, total: unique.length };
  }

  /**
   * 批量修改剧本分类（2026-10-09 客户新增）：配合剧本列表的分类筛选，
   * 把存量剧本归到字典里的分类。分类名若不在《数据字典》的「剧本分类」里会自动登记，
   * 保证筛选框选项与剧本数据始终同源。
   */
  async updateCategoryMany(ids: number[], category: string) {
    const name = String(category || '').trim();
    if (!name) throw new BizError(ERR.PARAM, '请填写要设置的分类');
    if (name.length > 30) throw new BizError(ERR.PARAM, '分类名称不能超过 30 个字');
    const unique = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
    if (!unique.length) throw new BizError(ERR.PARAM, '请先选择要修改的剧本');
    if (unique.length > 500) throw new BizError(ERR.PARAM, '单次最多修改 500 个剧本，请分批操作');
    // SELECT 只用 id 占位（$1 起）；UPDATE 里 category 占 $1、id 占 $2 起
    const existingRows = await this.db.many<{ id: number }>(
      `SELECT id FROM scripts WHERE id IN (${unique.map((_, i) => `$${i + 1}`).join(',')})`,
      unique
    );
    const existing = (existingRows || []).map((row) => Number(row.id));
    if (!existing.length) return { success: true, updated: 0, total: 0 };
    await this.db.query(`UPDATE scripts SET category = $1 WHERE id IN (${existing.map((_, i) => `$${i + 2}`).join(',')})`, [name, ...existing]);
    // 分类名自动登记进字典（type=script），与筛选框/新建表单选项保持同源
    const dictRow = await this.db.one<{ id: number }>(`SELECT id FROM categories WHERE type = 'script' AND name = $1`, [name]);
    if (!dictRow) {
      const maxSort = await this.db.one<{ max: number }>(`SELECT COALESCE(max(sort),0)::int AS max FROM categories WHERE type = 'script'`);
      await this.db.query(`INSERT INTO categories (type, name, parent_id, sort) VALUES ('script',$1,NULL,$2)`, [name, (maxSort?.max || 0) + 1]);
    }
    return { success: true, updated: existing.length, total: unique.length, category: name };
  }

  /** 批量生成：支持手动「背景 × 内容」交叉或自动智能匹配背景，并按背景/商品/风格做场景化改写。 */
  async batchGenerate(
    accountId: number,
    body: {
      bgIds?: number[];
      /** 自动智能匹配贴合的买家背景（简化创建流程，无需手工挑背景） */
      autoMatchBg?: boolean;
      qaIds: number[];
      productIds: number[];
      stage?: string;
      category?: string;
      seed?: number;
      /** 每个买家背景（或自动匹配模式下每条问题库）生成的剧本数量 */
      scriptCount?: number;
      autoSemanticGoals?: boolean;
      semanticGoalsBySeq?: Record<string, any[]>;
      /** 客户 2026-10-14：指定买家沟通风格（如 friendly 友善随和型），全部生成剧本统一用该风格 */
      styleCode?: string;
    }
  ) {
    const resolvedBodyStage = body.stage === 'auto' ? undefined : (body.stage || 'presale');
    body = { ...body, stage: resolvedBodyStage, category: body.category || '培训', autoSemanticGoals: body.autoSemanticGoals ?? true };
    const useAutoBg = !!body.autoMatchBg && !body.bgIds?.length;
    if (!useAutoBg && !body.bgIds?.length) throw new BizError(ERR.PARAM, '请至少选择一个买家咨询背景');
    if (!body.qaIds?.length) throw new BizError(ERR.PARAM, '请至少选择一个买家咨询内容');
    if (!body.productIds?.length) throw new BizError(ERR.PARAM, '请至少关联一个商品');
    // 方案 9.1：下架商品不参与新剧本（批量生成与单个创建共用该校验）
    const sellableCount = await this.db.one<{ count: string }>(
      `SELECT count(*)::text AS count FROM products WHERE id IN (${body.productIds.map((_, i) => `$${i + 1}`).join(',')})
         AND status = 1 AND deleted_at IS NULL`,
      body.productIds
    );
    if (Number(sellableCount?.count || 0) !== body.productIds.length) {
      throw new BizError(ERR.PARAM, '所选商品中包含已下架商品，请重新选择');
    }
    const params = await this.settings.getParams();

    const bgs: AutoBackgroundCandidate[] = useAutoBg
      ? await this.db.many<AutoBackgroundCandidate>(
        `SELECT id, name, description, category FROM buyer_bg ORDER BY id`
      )
      : await this.db.many<AutoBackgroundCandidate>(
        `SELECT id, name, description, category FROM buyer_bg WHERE id IN (${body.bgIds!.map((_, i) => `$${i + 1}`).join(',')})`,
        body.bgIds!
      );
    const qaPlaceholders = body.qaIds.map((_, i) => `$${i + 1}`).join(',');
    const qas = await this.db.many<ScenarioQa>(
      `SELECT id, template_name, accepted_answer, stage, category, question_list, key_points FROM buyer_qa WHERE id IN (${qaPlaceholders})`,
      body.qaIds
    );
    if (!bgs.length || !qas.length) throw new BizError(ERR.PARAM, '所选素材不存在');
    const scenarioQas = groupScenarioQas(qas);
    if (!scenarioQas.length) throw new BizError(ERR.PARAM, '所选咨询内容没有可用问题');
    const rawScriptCount = body.scriptCount === undefined ? 1 : Number(body.scriptCount);
    if (!Number.isInteger(rawScriptCount) || rawScriptCount < 1 || rawScriptCount > 200) {
      throw new BizError(ERR.PARAM, '剧本数量必须是 1～200 的整数');
    }
    const requestedCount = rawScriptCount;
    const actualCount = Math.max(requestedCount, scenarioQas.length);

    // 商品 id → 标题与分类：用于一致性校验与场景商品称呼改写
    const productRows = await this.db.many<{ id: number; title: string; category: string }>(
      `SELECT id, title, category FROM products WHERE id IN (${body.productIds.map((_, i) => `$${i + 1}`).join(',')})`,
      body.productIds
    );
    const productById = new Map(productRows.map((row) => [Number(row.id), row]));
    const productCategoryById = new Map(productRows.map((row) => [Number(row.id), String(row.category || '')]));

    const styles = await this.db.many<{ id: number; code: string; ratio: string; is_emotional: boolean }>(
      `SELECT id, code, ratio, is_emotional FROM styles WHERE status = 1 ORDER BY sort, id`
    );
    const ratios = normalizeRatios(styles.map((s) => ({ code: s.code, ratio: Number(s.ratio) })));
    const styleMap = new Map(styles.map((s) => [s.code, s]));
    // 客户 2026-10-14：指定沟通风格时先校验合法性，避免生成到一半才发现风格不存在
    if (body.styleCode && !styleMap.has(String(body.styleCode))) {
      throw new BizError(ERR.PARAM, `沟通风格不存在或已停用：${body.styleCode}`);
    }

    const productIds = [...new Set(body.productIds.map((id) => Number(id)))];
    const batchSeed = body.seed || (Date.now() % 2147483647);
    const skippedContents: { templateName: string; reason: string }[] = [];
    const qaVariantCounters = new Map<number, number>();
    const pairs: {
      bg: { id: number; name: string; description?: string | null };
      qa: ScenarioQa;
      productId: number;
      productTitle?: string;
      productCategory?: string;
      variantIndex: number;
    }[] = [];

    if (useAutoBg) {
      for (let qaIdx = 0; qaIdx < scenarioQas.length; qaIdx += 1) {
        const qa = scenarioQas[qaIdx];
        const questions = (qa.question_list as unknown as string[]) || [];
        const compatible = productIds.filter((productId) =>
          isProductCompatibleWithQuestions(productCategoryById.get(Number(productId)) || '', questions)
        );
        if (!compatible.length) {
          const sample = questions[0] || '';
          skippedContents.push({
            templateName: qa.template_name,
            reason: `所选商品与内容里的问题「${sample}」不匹配（${productIds
              .map((id) => productCategoryById.get(Number(id)) || '未分类')
              .join(' / ')}），已跳过`,
          });
          continue;
        }
        const matchedBgs = pickAutoBackgroundsForQa(
          { ...qa, stage: body.stage || qa.stage },
          bgs,
          requestedCount,
          batchSeed + qaIdx * 97,
        );
        for (let k = 0; k < requestedCount; k += 1) {
          const bg = matchedBgs[k % matchedBgs.length];
          const productId = compatible[(pairs.length + k) % compatible.length];
          const prod = productById.get(productId);
          const variantIndex = qaVariantCounters.get(qa.id) || 0;
          qaVariantCounters.set(qa.id, variantIndex + 1);
          pairs.push({
            bg,
            qa,
            productId,
            productTitle: prod?.title,
            productCategory: prod?.category,
            variantIndex,
          });
        }
      }
    } else {
      for (const bg of bgs) {
        for (let scenarioIndex = 0; scenarioIndex < actualCount; scenarioIndex += 1) {
          const qa = scenarioQas[scenarioIndex % scenarioQas.length];
          const questions = (qa.question_list as unknown as string[]) || [];
          const compatible = productIds.filter((productId) =>
            isProductCompatibleWithQuestions(productCategoryById.get(Number(productId)) || '', questions)
          );
          if (!compatible.length) {
            const sample = questions[0] || '';
            skippedContents.push({
              templateName: qa.template_name,
              reason: `所选商品与内容里的问题「${sample}」不匹配（${productIds
                .map((id) => productCategoryById.get(Number(id)) || '未分类')
                .join(' / ')}），已跳过`,
            });
            continue;
          }
          const productId = compatible[pairs.length % compatible.length];
          const prod = productById.get(productId);
          const variantIndex = qaVariantCounters.get(qa.id) || 0;
          qaVariantCounters.set(qa.id, variantIndex + 1);
          pairs.push({
            bg,
            qa,
            productId,
            productTitle: prod?.title,
            productCategory: prod?.category,
            variantIndex,
          });
        }
      }
    }

    if (!pairs.length) {
      throw new BizError(
        ERR.PARAM,
        `所选商品与所选咨询内容都不匹配（例：${skippedContents[0]?.reason || '请检查商品品类'}），请调整选择`
      );
    }

    const styleSeq = body.styleCode
      ? // 客户 2026-10-14：指定沟通风格时（如友善随和型），全部剧本统一用该风格，不再按占比随机
        pairs.map(() => String(body.styleCode))
      : allocateStyles(ratios, pairs.length, createRng(batchSeed));
    const created: { id: number; name: string; scriptNo: string; styleCode: string; rounds: number }[] = [];
    const scriptNos = await this.nextScriptNos(pairs.length);

    // 方案 5.7：生成超过异步阈值时改为后台任务，返回任务 ID 供前端展示进度与取消
    const threshold = params.batchAsyncThreshold ?? 100;
    if (pairs.length > threshold) {
      const task = await this.db.one<{ id: number }>(
        `INSERT INTO script_gen_tasks (status, total, created_by) VALUES ('running',$1,$2) RETURNING id`,
        [pairs.length, accountId ?? null]
      );
      const taskId = task!.id;
      void this.runBatchTask(taskId, { bgs, qas, pairs, styleMap, styleSeq, scriptNos, rounds: params.levelRounds, body });
      return { async: true, taskId, total: pairs.length, threshold };
    }

    const usedNames = new Set<string>();
    await this.db.tx(async (client) => {
      for (let i = 0; i < pairs.length; i += 1) {
        created.push(await this.insertScript(client, pairs[i], styleMap, styleSeq, scriptNos, i, body, params.levelRounds, usedNames));
      }
    });

    const distribution: Record<string, number> = {};
    for (const c of created) distribution[c.styleCode] = (distribution[c.styleCode] || 0) + 1;
    return {
      total: created.length,
      distribution,
      preview: created.slice(0, 50),
      // 因「商品与内容不匹配」被跳过的内容（客户 2026-10-03），前端会提示给带教
      skipped: skippedContents,
    };
  }

  /**
   * 生成当天不重复的剧本编号。
   *
   * 内置剧本占用了 SC<日期>-0001 起的连续号段，若沿用「随机 4 位数」编号，
   * 随机值落进已占用区间就会撞号并导致生成失败。这里改为按当天已占用的最大序号递增。
   */
  private async nextScriptNos(count: number): Promise<string[]> {
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const rows = await this.db.many<{ script_no: string }>(
      `SELECT script_no FROM scripts WHERE script_no LIKE $1`,
      [`SC${stamp}-%`]
    );
    const used = new Set(rows.map((r) => r.script_no));
    let cursor = 0;
    for (const no of used) {
      const value = Number(String(no).split('-')[1]);
      if (Number.isFinite(value) && value > cursor) cursor = value;
    }
    const list: string[] = [];
    while (list.length < count) {
      cursor += 1;
      const candidate = `SC${stamp}-${String(cursor).padStart(4, '0')}`;
      if (used.has(candidate)) continue;
      used.add(candidate);
      list.push(candidate);
    }
    return list;
  }

  private async buildQuestionSeq(qaId: number, provided?: ScriptQuestion[]): Promise<ScriptQuestion[]> {
    if (Array.isArray(provided) && provided.length) return provided;
    const qa = await this.db.one<{ template_name: string; stage: string; question_list: string[]; key_points: string[][] }>(
      `SELECT template_name, stage, question_list, key_points FROM buyer_qa WHERE id = $1`,
      [qaId]
    );
    if (!qa) throw new BizError(ERR.PARAM, '买家咨询内容不存在');
    const params = await this.settings.getParams();
    return this.buildSeqFromQa(qa, params.levelRounds);
  }

  /**
   * 插入一个剧本（同步路径传事务 client，异步路径逐条提交，保证已生成的成果保留）。
   */
  private async insertScript(
    client: { query: (text: string, params?: any[]) => Promise<any> } | null,
    pair: {
      bg: { id: number; name: string; description?: string | null };
      qa: any;
      productId?: number;
      productTitle?: string;
      productCategory?: string;
      variantIndex?: number;
    },
    styleMap: Map<string, any>,
    styleSeq: string[],
    scriptNos: string[],
    index: number,
    body: {
      productIds: number[];
      stage?: string;
      category?: string;
      autoSemanticGoals?: boolean;
      semanticGoalsBySeq?: Record<string, any[]>;
      seed?: number;
      /** 客户 2026-10-14：指定沟通风格时标记 style_manual */
      styleCode?: string;
    },
    rounds: [number, number],
    usedNames: Set<string> = new Set(),
  ): Promise<{ id: number; name: string; scriptNo: string; styleCode: string; rounds: number }> {
    const styleCode = styleSeq[index];
    const style = styleMap.get(styleCode);
    const resolvedStage = (body.stage || pair.qa.stage) === 'aftersale' ? 'aftersale' : 'presale';
    const rawQuestionSeq = this.buildSeqFromQa(pair.qa, rounds);
    const baseQuestionSeq = pair.bg.name === CASE_BACKGROUND_NAME
      ? rawQuestionSeq
      : diversifyScriptQuestionSeq(rawQuestionSeq, {
        bgName: pair.bg.name,
        bgDescription: pair.bg.description,
        productTitle: pair.productTitle,
        productCategory: pair.productCategory,
        styleCode,
        stage: resolvedStage,
        variantIndex: pair.variantIndex ?? index,
        seed: (body.seed ?? Date.now()) + index * 104729,
      });
    const questionSeq = this.applySemanticGoals(
      body.autoSemanticGoals
        ? generateSemanticGoals(
          baseQuestionSeq,
          [pair.bg.name, pair.bg.description].filter(Boolean).join(' '),
          createRng((body.seed ?? Date.now()) + index * 104729),
          { templateName: pair.qa.template_name, acceptedAnswer: pair.qa.accepted_answer || '' },
        )
        : baseQuestionSeq,
      body.semanticGoalsBySeq
    );
    const name = buildDistinctScriptName(resolvedStage, pair.bg.name, pair.qa.template_name, usedNames, pair.variantIndex ?? index);
    const scriptNo = scriptNos[index];
    /**
     * 客户 2026-10-03：商品参与组合后，每个剧本关联它自己那一个商品；
     * 没带 productId 的调用（例如按「背景 × 内容」的旧路径）才回退到轮转分配。
     */
    const productId = pair.productId ?? body.productIds[index % body.productIds.length];
    // 客户 2026-10-14：批量生成同样记录 style_manual，接待时优先用剧本指定风格
    const sql = `INSERT INTO scripts (script_no, name, category, stage, bg_id, qa_id, style_id, style_manual, product_ids, question_seq, status, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,1,1) RETURNING id`;
    const args = [
      scriptNo,
      name,
      body.category || '培训',
      resolvedStage,
      pair.bg.id,
      pair.qa.id,
      style?.id ?? null,
      !!body.styleCode,
      JSON.stringify([productId]),
      JSON.stringify(questionSeq),
    ];
    const id = client ? (await client.query(sql, args)).rows[0].id : (await this.db.one<{ id: number }>(sql, args))!.id;
    return { id, name, scriptNo, styleCode, rounds: questionSeq.length };
  }

  /** 后台执行批量生成：分块更新进度，并响应取消（已生成的剧本保留）。 */
  private async runBatchTask(
    taskId: number,
    ctx: {
      bgs: any[];
      qas: any[];
      /** 与同步路径同一份「背景 × 内容 × 商品」组合，保证异步与同步生成结果一致 */
      pairs: {
        bg: { id: number; name: string; description?: string | null };
        qa: any;
        productId: number;
        productTitle?: string;
        productCategory?: string;
        variantIndex?: number;
      }[];
      styleMap: Map<string, any>;
      styleSeq: string[];
      scriptNos: string[];
      rounds: [number, number];
      body: {
        productIds: number[];
        stage?: string;
        category?: string;
        seed?: number;
        autoSemanticGoals?: boolean;
        semanticGoalsBySeq?: Record<string, any[]>;
        styleCode?: string;
      };
    }
  ): Promise<void> {
    const pairs = ctx.pairs;
    const usedNames = new Set<string>();

    let createdCount = 0;
    let failedCount = 0;
    const failures: string[] = [];
    let status = 'done';
    try {
      for (let i = 0; i < pairs.length; i += 1) {
        const current = await this.db.one<{ status: string }>(`SELECT status FROM script_gen_tasks WHERE id = $1`, [taskId]);
        if (current?.status === 'cancelled') {
          status = 'cancelled';
          break;
        }
        try {
          await this.insertScript(null, pairs[i], ctx.styleMap, ctx.styleSeq, ctx.scriptNos, i, ctx.body, ctx.rounds, usedNames);
          createdCount += 1;
        } catch (err) {
          failedCount += 1;
          if (failures.length < 5) failures.push((err as Error).message);
        }
        // 每 20 条刷新一次进度，避免过于频繁写库
        if (i % 20 === 19 || i === pairs.length - 1) {
          await this.db.query(
            `UPDATE script_gen_tasks SET created_count = $2, failed_count = $3, updated_at = now() WHERE id = $1`,
            [taskId, createdCount, failedCount]
          );
        }
      }
    } catch (err) {
      status = 'failed';
      failures.push((err as Error).message);
      this.logger.error(`批量生成任务 ${taskId} 异常：${(err as Error).message}`);
    }

    await this.db.query(
      `UPDATE script_gen_tasks SET status = $2, created_count = $3, failed_count = $4, message = $5, updated_at = now() WHERE id = $1`,
      [taskId, status, createdCount, failedCount, failures.join('；').slice(0, 300) || null]
    );
  }

  /** 查询批量生成任务进度。 */
  async genTask(taskId: number) {
    const task = await this.db.one<any>(
      `SELECT id, status, total, created_count AS "createdCount", failed_count AS "failedCount",
              message, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM script_gen_tasks WHERE id = $1`,
      [taskId]
    );
    if (!task) throw new BizError(ERR.NOT_FOUND, '批量生成任务不存在');
    return task;
  }

  /** 取消批量生成任务：已生成的剧本保留（方案 3.3）。 */
  async cancelGenTask(taskId: number) {
    const task = await this.db.one<{ status: string }>(`SELECT status FROM script_gen_tasks WHERE id = $1`, [taskId]);
    if (!task) throw new BizError(ERR.NOT_FOUND, '批量生成任务不存在');
    if (task.status === 'running') {
      await this.db.query(`UPDATE script_gen_tasks SET status = 'cancelled', updated_at = now() WHERE id = $1`, [taskId]);
    }
    return { success: true };
  }

  /**
   * 由咨询内容构建提问序列（方案 4.5 兜底规则）。
   * 与内置剧本共用 domain/question-seq.ts 的同一套口径：保留原始自然问题顺序、支持转接题，不为最低轮数跨主题补题。
   */
  buildSeqFromQa(
    qa: { template_name?: string; stage?: string | null; question_list: string[]; key_points: string[][] },
    rounds: [number, number]
  ): ScriptQuestion[] {
    // 内置内容带「转接题」标记，按模板名继承，保证界面批量生成的剧本与内置剧本一致。
    const builtin = qa.template_name ? BUILTIN_QA_BY_NAME.get(qa.template_name) : undefined;
    return buildSeq(
      {
        question_list: qa.question_list,
        key_points: qa.key_points,
        stage: qa.stage,
        transferIdxs: builtin?.transferIdxs,
      },
      rounds
    );
  }

  private applySemanticGoals(questionSeq: ScriptQuestion[], config?: Record<string, any[]>): ScriptQuestion[] {
    if (config === undefined) return questionSeq;
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new BizError(ERR.PARAM, 'semanticGoalsBySeq 必须是按轮次配置的 JSON 对象');
    }
    const seqs = new Set(questionSeq.map((question) => String(question.seq)));
    for (const [seq, goals] of Object.entries(config)) {
      if (!Array.isArray(goals)) {
        throw new BizError(ERR.PARAM, `第 ${seq} 轮语义目标配置无效`);
      }
      // 不同咨询内容的轮数可能不同；未生成到的轮次自然不会附加该目标。
      if (!seqs.has(seq)) continue;
      for (const goal of goals) {
        if (!goal?.id || !goal.name || !Array.isArray(goal.requiredPoints) || !goal.requiredPoints.length) {
          throw new BizError(ERR.PARAM, `第 ${seq} 轮语义目标需要 id、name 和至少一个 requiredPoints`);
        }
        for (const point of goal.requiredPoints) {
          if (!point?.id || !point.label || !Array.isArray(point.matchAny) || !point.matchAny.length) {
            throw new BizError(ERR.PARAM, `第 ${seq} 轮的每个目标要点都需要 id、label 和 matchAny`);
          }
        }
        if (goal.riskRules !== undefined && (!Array.isArray(goal.riskRules) || goal.riskRules.some((rule: any) =>
          !rule?.id || !rule.label || !Array.isArray(rule.matchAny) || !rule.matchAny.length
        ))) {
          throw new BizError(ERR.PARAM, `第 ${seq} 轮风险规则配置无效`);
        }
      }
    }
    const explicitPrimaries = questionSeq.flatMap((question) =>
      (config[String(question.seq)] || []).flatMap((goal) =>
        (goal.requiredPoints || []).filter((point: any) => point.isPrimary).map((point: any) => ({ seq: question.seq, point }))
      )
    );
    if (explicitPrimaries.length > 1) throw new BizError(ERR.PARAM, '整条剧本只能设置一个主目标');
    const existingPrimary = questionSeq.find((question) => question.goalPriority === 'primary');
    const inferredPoint = existingPrimary && config[String(existingPrimary.seq)]
      ? (config[String(existingPrimary.seq)] || []).flatMap((goal) => goal.requiredPoints || [])[0]
      : undefined;
    const primary = explicitPrimaries[0] || (inferredPoint ? { seq: existingPrimary!.seq, point: inferredPoint } : undefined);

    return questionSeq.map((question) => {
      const configuredGoals = config[String(question.seq)];
      const isPrimary = primary?.seq === question.seq;
      const isOldPrimary = question.goalPriority === 'primary';
      const primaryGoal = isPrimary ? String(primary.point.label) : undefined;
      const originalQuestion = question.baseQuestion || question.question;
      const nextQuestion: ScriptQuestion = {
        ...question,
        ...(configuredGoals ? { semanticGoals: configuredGoals } : {}),
        ...(primary ? {
          goalPriority: isPrimary ? 'primary' as const : 'secondary' as const,
          conversationPlan: buildConversationPlan(originalQuestion, primaryGoal || String(question.keyPoints[0] || '咨询内容'), isPrimary),
          ...(isPrimary ? {
            primaryGoal,
            customerGoal: inferGeneratedCustomerGoal(questionSeq, primaryGoal || '咨询内容'),
            baseQuestion: originalQuestion,
          } : {}),
          ...(!isPrimary && isOldPrimary ? { question: originalQuestion } : {}),
        } : {}),
      };
      if (primary && !isPrimary && isOldPrimary) {
        delete nextQuestion.primaryGoal;
        delete nextQuestion.customerGoal;
      }
      return nextQuestion;
    });
  }
}
