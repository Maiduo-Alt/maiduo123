import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { BizError, ERR } from '../../common/errors';
import { normalizePage, pageResult, PageQuery } from '../../common/pagination';
import { allocateStyles, normalizeRatios } from '../../domain/style-ratio';
import { createRng } from '../../domain/rng';
import { checkRounds } from '../../domain/extraction';
import { buildQuestionSeq as buildSeq, normalizeLegacyQuestionSeq } from '../../domain/question-seq';
import { orderStageForQuestion } from '../../domain/order';
import { SettingsService } from '../settings/settings.service';
import { ScriptQuestion } from '../../domain/types';
import { BUILTIN_QA_BY_NAME } from '../../db/seed-content';
import { isProductCompatibleWithQuestions, questionCategoryRule } from '../../domain/product-consistency';
import { buildConversationPlan, generateSemanticGoals, inferGeneratedCustomerGoal } from '../../domain/semantic-goal-generator';
import { inferCustomerGoal } from '../../domain/conversation-state';
import {
  AutoBackgroundCandidate,
  buildDistinctScriptName,
  composeMultiQaSource,
  diversifyScriptQuestionSeq,
  pickAutoBackgroundsForQa,
} from '../../domain/script-variation';
import {
  BUILTIN_SCENARIO_PACKS,
  parseJsonToScriptPackage,
  parseMarkdownToScripts,
  portableRoundToScriptQuestion,
  PortableScript,
  ScriptPackage,
  scriptQuestionToPortableRound,
  serializePackageToMarkdown,
} from '../../domain/script-package';
import { evaluateScriptDryRun } from '../../domain/script-dry-run';
import { LocalLlmConfig, rewriteScriptWithLocalModel } from '../../domain/script-llm-rewriter';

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
              s.bg_id AS "bgId", s.qa_id AS "qaId", s.style_id AS "styleId", s.style_manual AS "styleManual",
              s.question_seq AS "questionSeq", s.product_ids AS "productIds", s.practiced_count AS "practicedCount",
              s.avg_score AS "avgScore", b.name AS "bgName", b.description AS "bgDescription",
              q.template_name AS "qaTemplate", q.question AS "qaQuestion", q.accepted_answer AS "acceptedAnswer",
              st.code AS "styleCode", st.name AS "styleName"
       FROM scripts s
       LEFT JOIN buyer_bg b ON b.id = s.bg_id
       LEFT JOIN buyer_qa q ON q.id = s.qa_id
       LEFT JOIN styles st ON st.id = s.style_id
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
    const current = await this.db.one<any>(`SELECT * FROM scripts WHERE id = $1`, [id]);
    if (!current) throw new BizError(ERR.NOT_FOUND, '剧本不存在');
    const resolvedStage: 'presale' | 'aftersale' = (body.stage || current.stage) === 'aftersale' ? 'aftersale' : 'presale';

    let nextStyleId: number | null = null;
    let nextStyleManual: boolean | null = null;
    if (body.styleCode === 'auto' || body.styleCode === '') {
      nextStyleManual = false;
    } else if (typeof body.styleCode === 'string' && body.styleCode.trim()) {
      const pickedStyle = await this.db.one<{ id: number }>(
        `SELECT id FROM styles WHERE code = $1 AND status = 1`,
        [body.styleCode.trim()],
      );
      if (!pickedStyle) throw new BizError(ERR.PARAM, `沟通风格不存在或已停用：${body.styleCode}`);
      nextStyleId = pickedStyle.id;
      nextStyleManual = true;
    }

    let nextBgId: number | null = null;
    if (body.bgId !== undefined && body.bgId !== null) {
      const bgRow = await this.db.one<{ id: number }>(`SELECT id FROM buyer_bg WHERE id = $1`, [Number(body.bgId)]);
      if (!bgRow) throw new BizError(ERR.PARAM, '所选买家咨询背景不存在');
      nextBgId = bgRow.id;
    }

    let questionSeq: ScriptQuestion[] | null = body.questionSeq ? body.questionSeq : null;
    if (questionSeq !== null) {
      if (!Array.isArray(questionSeq)) throw new BizError(ERR.PARAM, '问题序列必须是数组');
      if (!questionSeq.length) throw new BizError(ERR.PARAM, '剧本至少需要保留 1 个提问轮次');
      questionSeq = questionSeq.map((question, idx) => {
        const text = String(question?.question || '').trim();
        if (!text) throw new BizError(ERR.PARAM, `第 ${idx + 1} 轮提问内容不能为空`);
        const keyPoints = Array.isArray(question.keyPoints) && question.keyPoints.length
          ? question.keyPoints.map((kp) => String(kp || '').trim()).filter(Boolean)
          : ['有效回应'];
        const stage: 'presale' | 'aftersale' =
          question.stage === 'aftersale' || question.stage === 'presale' ? question.stage : resolvedStage;
        const normalized: ScriptQuestion = {
          ...question,
          seq: idx + 1,
          question: text,
          keyPoints: keyPoints.length ? keyPoints : ['有效回应'],
          sourceType: question.sourceType === 'derived' || question.sourceType === 'optional' ? question.sourceType : 'core',
          stage,
          // 编辑保存后同步 baseQuestion 与话术模板，确保运行时所见即所得，不回退旧文本
          ...(question.baseQuestion !== undefined ? { baseQuestion: text } : {}),
          ...(question.conversationPlan
            ? {
              conversationPlan: {
                ...question.conversationPlan,
                promptTemplates: question.conversationPlan.promptTemplates?.length
                  ? [text, ...question.conversationPlan.promptTemplates.slice(1)]
                  : [text],
              },
            }
            : {}),
        };
        return { ...normalized, orderStage: orderStageForQuestion(normalized) };
      });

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

      const hasAnyGoals = questionSeq.some((q) => Array.isArray(q.semanticGoals) && q.semanticGoals.length > 0);
      if (hasAnyGoals) {
        const goalsBySeq = Object.fromEntries(
          questionSeq.map((question) => [String(question.seq), question.semanticGoals || []]),
        );
        questionSeq = this.applySemanticGoals(questionSeq, goalsBySeq);
      }
    }

    if (body.category && String(body.category).trim()) {
      await this.ensureScriptCategory(String(body.category).trim());
    }

    await this.db.query(
      `UPDATE scripts SET name = COALESCE($2, name), category = COALESCE($3, category), stage = COALESCE($4, stage),
                          product_ids = COALESCE($5::jsonb, product_ids), question_seq = COALESCE($6::jsonb, question_seq),
                          status = COALESCE($7, status), bg_id = COALESCE($8, bg_id),
                          style_id = COALESCE($9, style_id), style_manual = COALESCE($10, style_manual),
                          updated_at = now()
       WHERE id = $1`,
      [
        id,
        body.name ?? null,
        body.category ? String(body.category).trim() : null,
        body.stage ?? null,
        body.productIds ? JSON.stringify(body.productIds) : null,
        questionSeq ? JSON.stringify(questionSeq) : null,
        body.status ?? null,
        nextBgId,
        nextStyleId,
        nextStyleManual,
      ]
    );
    return { success: true };
  }

  private async ensureScriptCategory(categoryName: string): Promise<void> {
    const clean = String(categoryName || '').trim().slice(0, 30);
    if (!clean) return;
    const dictRow = await this.db.one<{ id: number }>(`SELECT id FROM categories WHERE type = 'script' AND name = $1`, [clean]);
    if (!dictRow) {
      const maxSort = await this.db.one<{ max: number }>(`SELECT COALESCE(max(sort),0)::int AS max FROM categories WHERE type = 'script'`);
      await this.db.query(`INSERT INTO categories (type, name, parent_id, sort) VALUES ('script',$1,NULL,$2)`, [clean, (maxSort?.max || 0) + 1]);
    }
  }

  /** 内置可复用女装场景模板包列表（借鉴 tau-bench 任务集 + TextUs 方案库）。 */
  listPacks() {
    return BUILTIN_SCENARIO_PACKS.map((pack) => ({
      id: pack.id,
      name: pack.name,
      tag: pack.tag,
      difficulty: pack.difficulty,
      stage: pack.stage,
      description: pack.description,
      highlights: pack.highlights,
      scriptCount: pack.scripts.length,
      previewScripts: pack.scripts.map((s) => ({
        name: s.name,
        stage: s.stage,
        bgName: s.bgName,
        roundsCount: s.rounds.length,
        firstQuestion: s.rounds[0]?.question || '',
        rubric: s.rubric,
      })),
    }));
  }

  /** 一键套用内置场景模板包到当前店铺。 */
  async applyPack(
    packId: string,
    body: { productIds?: number[]; category?: string; styleCode?: string; diversify?: boolean },
    accountId: number,
  ) {
    const pack = BUILTIN_SCENARIO_PACKS.find((p) => p.id === packId);
    if (!pack) throw new BizError(ERR.NOT_FOUND, '场景模板包不存在');
    const scriptsToImport: PortableScript[] = pack.scripts.map((s) => ({
      ...s,
      ...(body?.category ? { category: body.category } : {}),
      ...(body?.styleCode && body.styleCode !== 'auto' ? { styleCode: body.styleCode } : {}),
    }));
    const result = await this.importPortableScripts(scriptsToImport, {
      productIds: body?.productIds,
      diversify: !!body?.diversify,
      accountId,
    });
    return { packId: pack.id, packName: pack.name, ...result };
  }

  /** 克隆剧本：mode='copy' 原样复制，mode='variant' 自动切换买家背景并生成情境化差异变体。 */
  async clone(
    id: number,
    body: { mode?: 'copy' | 'variant'; bgId?: number; styleCode?: string; name?: string },
    accountId: number,
  ) {
    const src = await this.db.one<any>(
      `SELECT s.*, b.name AS bg_name, b.description AS bg_description, q.template_name AS qa_template, q.category AS qa_category,
              st.code AS style_code
       FROM scripts s
       LEFT JOIN buyer_bg b ON b.id = s.bg_id
       LEFT JOIN buyer_qa q ON q.id = s.qa_id
       LEFT JOIN styles st ON st.id = s.style_id
       WHERE s.id = $1`,
      [id],
    );
    if (!src) throw new BizError(ERR.NOT_FOUND, '原剧本不存在');

    const mode = body?.mode === 'variant' ? 'variant' : 'copy';
    const productIds: number[] = Array.isArray(src.product_ids) ? src.product_ids : [];
    let targetBgId = Number(src.bg_id);
    let targetBgName = String(src.bg_name || '通用买家');
    let targetBgDesc = String(src.bg_description || '');

    if (body?.bgId) {
      const picked = await this.db.one<{ id: number; name: string; description?: string }>(
        `SELECT id, name, description FROM buyer_bg WHERE id = $1`,
        [Number(body.bgId)],
      );
      if (!picked) throw new BizError(ERR.PARAM, '所选买家背景不存在');
      targetBgId = picked.id;
      targetBgName = picked.name;
      targetBgDesc = picked.description || '';
    } else if (mode === 'variant') {
      const allBgs = await this.db.many<AutoBackgroundCandidate>(
        `SELECT id, name, description, category FROM buyer_bg ORDER BY id`,
      );
      const candidates = allBgs.filter((b) => b.id !== targetBgId);
      const picked = pickAutoBackgroundsForQa(
        { stage: src.stage, category: src.qa_category || '女装专项', template_name: src.qa_template || src.name },
        candidates.length ? candidates : allBgs,
        1,
        Date.now(),
      )[0];
      if (picked) {
        targetBgId = picked.id;
        targetBgName = picked.name;
        targetBgDesc = picked.description || '';
      }
    }

    let targetStyleId = Number(src.style_id);
    let targetStyleCode = String(src.style_code || 'friendly');
    let targetStyleManual = !!src.style_manual;
    if (body?.styleCode && body.styleCode !== 'auto') {
      const st = await this.db.one<{ id: number; code: string }>(`SELECT id, code FROM styles WHERE code = $1 AND status = 1`, [body.styleCode]);
      if (st) {
        targetStyleId = st.id;
        targetStyleCode = st.code;
        targetStyleManual = true;
      }
    }

    const baseSeq: ScriptQuestion[] = normalizeLegacyQuestionSeq(Array.isArray(src.question_seq) ? src.question_seq : []);
    let nextSeq = baseSeq;
    if (mode === 'variant') {
      const firstProd = productIds.length
        ? await this.db.one<{ title: string; category: string }>(`SELECT title, category FROM products WHERE id = $1`, [productIds[0]])
        : null;
      nextSeq = diversifyScriptQuestionSeq(baseSeq, {
        bgName: targetBgName,
        bgDescription: targetBgDesc,
        productTitle: firstProd?.title,
        productCategory: firstProd?.category,
        styleCode: targetStyleCode,
        stage: src.stage,
        variantIndex: (Date.now() % 5) + 1,
        seed: Date.now(),
      });
    }

    const [scriptNo] = await this.nextScriptNos(1);
    const bgShort = targetBgName.replace(/^[^：:]*[：:]/, '');
    const defaultName =
      mode === 'variant'
        ? `${src.stage === 'aftersale' ? '售后' : '售前'}-${bgShort}-${src.qa_template || src.name}（变体）`
        : `${src.name}（副本）`;
    const nextName = String(body?.name || defaultName).trim().slice(0, 150);

    const row = await this.db.one<{ id: number }>(
      `INSERT INTO scripts (script_no, name, category, stage, bg_id, qa_id, style_id, style_manual, product_ids, question_seq, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,1,$11) RETURNING id`,
      [
        scriptNo,
        nextName,
        src.category || '培训',
        src.stage === 'aftersale' ? 'aftersale' : 'presale',
        targetBgId,
        src.qa_id,
        targetStyleId,
        targetStyleManual,
        JSON.stringify(productIds),
        JSON.stringify(nextSeq),
        accountId,
      ],
    );

    return { id: row.id, scriptNo, name: nextName, mode, rounds: nextSeq.length };
  }

  /** 将勾选的剧本导出为可复用的标准 JSON 剧本包或 Markdown 大纲。 */
  async exportScripts(body: { ids?: number[]; format?: 'json' | 'markdown'; packName?: string }) {
    const format = body?.format === 'markdown' ? 'markdown' : 'json';
    const ids = [...new Set((body?.ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const whereSql = ids.length ? `WHERE s.id IN (${ids.map((_, i) => `$${i + 1}`).join(',')})` : '';
    const rows = await this.db.many<any>(
      `SELECT s.id, s.name, s.category, s.stage, s.question_seq AS "questionSeq", s.product_ids AS "productIds",
              b.name AS "bgName", b.description AS "bgDescription",
              q.template_name AS "qaTemplate", q.accepted_answer AS "acceptedAnswer",
              st.code AS "styleCode"
       FROM scripts s
       LEFT JOIN buyer_bg b ON b.id = s.bg_id
       LEFT JOIN buyer_qa q ON q.id = s.qa_id
       LEFT JOIN styles st ON st.id = s.style_id
       ${whereSql}
       ORDER BY s.id DESC
       LIMIT 100`,
      ids,
    );
    if (!rows.length) throw new BizError(ERR.PARAM, '没有可导出的剧本');

    const allProductIds = [...new Set(rows.flatMap((r) => (Array.isArray(r.productIds) ? r.productIds.map(Number) : [])))];
    const prodCategoryMap = new Map<number, string>();
    if (allProductIds.length) {
      const prods = await this.db.many<{ id: number; category: string }>(
        `SELECT id, category FROM products WHERE id IN (${allProductIds.map((_, i) => `$${i + 1}`).join(',')})`,
        allProductIds,
      );
      prods.forEach((p) => prodCategoryMap.set(Number(p.id), String(p.category || '')));
    }

    const scripts: PortableScript[] = rows.map((row) => {
      const seq = normalizeLegacyQuestionSeq((row.questionSeq || []) as ScriptQuestion[]);
      const cats = [...new Set((Array.isArray(row.productIds) ? row.productIds : []).map((pid: number) => prodCategoryMap.get(Number(pid))).filter(Boolean))] as string[];
      return {
        name: row.name,
        category: row.category || '培训',
        stage: row.stage === 'aftersale' ? 'aftersale' : 'presale',
        ...(row.styleCode ? { styleCode: row.styleCode } : {}),
        ...(row.bgName ? { bgName: row.bgName } : {}),
        ...(row.bgDescription ? { bgDescription: row.bgDescription } : {}),
        ...(row.qaTemplate ? { qaTemplate: row.qaTemplate } : {}),
        ...(row.acceptedAnswer ? { acceptedAnswer: row.acceptedAnswer } : {}),
        ...(cats.length ? { productCategories: cats } : {}),
        rounds: seq.map((q, idx) => scriptQuestionToPortableRound(q, idx)),
      };
    });

    const pkg: ScriptPackage = {
      version: '1.0',
      packName: body?.packName || `导出剧本包（${scripts.length}套）`,
      exportedAt: new Date().toISOString(),
      scripts,
    };
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      format,
      count: scripts.length,
      filename: `scripts-pack-${stamp}.${format === 'markdown' ? 'md' : 'json'}`,
      content: format === 'markdown' ? serializePackageToMarkdown(pkg) : JSON.stringify(pkg, null, 2),
    };
  }

  /** 导入可复用剧本包（支持 JSON 或 Markdown 大纲），自动绑定兼容商品与背景。 */
  async importScripts(
    body: { format?: 'json' | 'markdown'; content?: string; productIds?: number[]; category?: string; diversify?: boolean },
    accountId: number,
  ) {
    const raw = String(body?.content || '').trim();
    if (!raw) throw new BizError(ERR.PARAM, '请粘贴或上传要导入的剧本内容');
    const format: 'json' | 'markdown' =
      body?.format === 'markdown' || (!body?.format && !raw.startsWith('{') && !raw.startsWith('[')) ? 'markdown' : 'json';

    let scripts: PortableScript[];
    try {
      scripts = format === 'markdown' ? parseMarkdownToScripts(raw) : parseJsonToScriptPackage(raw).scripts;
    } catch (e) {
      throw new BizError(ERR.PARAM, (e as Error).message);
    }
    if (!scripts.length) throw new BizError(ERR.PARAM, '未解析出有效剧本，请检查格式');

    const overridden = body?.category ? scripts.map((s) => ({ ...s, category: body.category })) : scripts;
    const result = await this.importPortableScripts(overridden, {
      productIds: body?.productIds,
      diversify: !!body?.diversify,
      accountId,
    });
    return { format, ...result };
  }

  private async importPortableScripts(
    scripts: PortableScript[],
    opts: { productIds?: number[]; diversify?: boolean; accountId: number },
  ): Promise<{ total: number; created: { id: number; scriptNo: string; name: string; rounds: number }[] }> {
    const defaultStyle = await this.db.one<{ id: number; code: string }>(`SELECT id, code FROM styles WHERE status = 1 ORDER BY sort, id LIMIT 1`);
    if (!defaultStyle) throw new BizError(ERR.PARAM, '还没有可用的沟通风格，请先配置');
    const styleRows = await this.db.many<{ id: number; code: string }>(`SELECT id, code FROM styles WHERE status = 1`);
    const styleByCode = new Map(styleRows.map((s) => [s.code, s]));

    const activeProducts = await this.db.many<{ id: number; title: string; category: string }>(
      `SELECT id, title, category FROM products WHERE status = 1 AND deleted_at IS NULL ORDER BY id`,
    );
    if (!activeProducts.length) throw new BizError(ERR.PARAM, '当前没有上架商品，无法导入剧本');
    const preferredProducts = opts.productIds?.length
      ? activeProducts.filter((p) => opts.productIds!.includes(Number(p.id)))
      : [];

    const allBgs = await this.db.many<AutoBackgroundCandidate>(`SELECT id, name, description, category FROM buyer_bg ORDER BY id`);
    const scriptNos = await this.nextScriptNos(scripts.length);
    const usedNames = new Set<string>();
    const created: { id: number; scriptNo: string; name: string; rounds: number }[] = [];

    for (let i = 0; i < scripts.length; i += 1) {
      const item = scripts[i];
      const stage: 'presale' | 'aftersale' = item.stage === 'aftersale' ? 'aftersale' : 'presale';
      const category = String(item.category || '培训').trim().slice(0, 30) || '培训';
      await this.ensureScriptCategory(category);

      // 1. 解析/复用买家背景
      let bgRow: { id: number; name: string; description?: string | null } | null = null;
      if (item.bgName) {
        bgRow = await this.db.one<{ id: number; name: string; description?: string | null }>(
          `SELECT id, name, description FROM buyer_bg WHERE name = $1 LIMIT 1`,
          [item.bgName],
        );
        if (!bgRow) {
          const insertedBg = await this.db.one<{ id: number }>(
            `INSERT INTO buyer_bg (name, description, category, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
            [item.bgName.slice(0, 80), String(item.bgDescription || '').slice(0, 300), '女装专项', opts.accountId],
          );
          bgRow = { id: insertedBg.id, name: item.bgName, description: item.bgDescription || '' };
        }
      } else {
        const autoBg = pickAutoBackgroundsForQa(
          { stage, category: '女装专项', template_name: item.name },
          allBgs,
          1,
          Date.now() + i * 37,
        )[0];
        if (autoBg) bgRow = autoBg;
      }
      if (!bgRow) throw new BizError(ERR.PARAM, '缺少可用的买家咨询背景');

      // 2. 复用或建档 buyer_qa（保持外键与问题库同源）
      const qaName = String(item.qaTemplate || item.name).trim().slice(0, 80);
      let qaRow = await this.db.one<{ id: number }>(`SELECT id FROM buyer_qa WHERE template_name = $1 LIMIT 1`, [qaName]);
      const qList = item.rounds.map((r) => r.question);
      const kpList = item.rounds.map((r) => (r.keyPoints?.length ? r.keyPoints : ['有效回应']));
      if (!qaRow) {
        const dims = item.rubric?.redLines?.length ? { 红线雷区: item.rubric.redLines.join('；').slice(0, 64) } : {};
        qaRow = await this.db.one<{ id: number }>(
          `INSERT INTO buyer_qa (template_name, question, question_list, accepted_answer, key_points, stage, category, dims, created_by)
           VALUES ($1,$2,$3::jsonb,$4,$5::jsonb,$6,$7,$8::jsonb,$9) RETURNING id`,
          [
            qaName,
            qList.join('；').slice(0, 1000),
            JSON.stringify(qList),
            item.acceptedAnswer ? item.acceptedAnswer.slice(0, 1500) : null,
            JSON.stringify(kpList),
            stage,
            item.productCategories?.includes('女装') ? '女装专项' : '通用',
            JSON.stringify(dims),
            opts.accountId,
          ],
        );
      }

      // 3. 选择兼容商品
      const pool = preferredProducts.length
        ? preferredProducts
        : item.productCategories?.length
          ? activeProducts.filter((p) => item.productCategories!.includes(p.category))
          : activeProducts;
      const compatible = (pool.length ? pool : activeProducts).filter((p) => isProductCompatibleWithQuestions(p.category, qList));
      const pickedProduct = (compatible.length ? compatible : activeProducts)[i % (compatible.length ? compatible.length : activeProducts.length)];

      // 4. 组装轮次序列（可选差异化改写）
      const stylePicked = item.styleCode ? styleByCode.get(item.styleCode) : undefined;
      const styleId = stylePicked?.id ?? defaultStyle.id;
      const styleCode = stylePicked?.code ?? defaultStyle.code;
      const rawSeq = item.rounds.map((r, idx) => portableRoundToScriptQuestion(r, idx, stage));
      const finalSeq = opts.diversify
        ? diversifyScriptQuestionSeq(rawSeq, {
          bgName: bgRow.name,
          bgDescription: bgRow.description,
          productTitle: pickedProduct.title,
          productCategory: pickedProduct.category,
          styleCode,
          stage,
          variantIndex: i,
          seed: Date.now() + i * 131,
        })
        : rawSeq;

      let finalName = String(item.name || qaName).trim().slice(0, 150);
      if (usedNames.has(finalName)) {
        finalName = buildDistinctScriptName(stage, bgRow.name, qaName, usedNames, i);
      } else {
        usedNames.add(finalName);
      }

      const inserted = await this.db.one<{ id: number }>(
        `INSERT INTO scripts (script_no, name, category, stage, bg_id, qa_id, style_id, style_manual, product_ids, question_seq, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,1,$11) RETURNING id`,
        [
          scriptNos[i],
          finalName,
          category,
          stage,
          bgRow.id,
          qaRow.id,
          styleId,
          !!stylePicked,
          JSON.stringify([pickedProduct.id]),
          JSON.stringify(finalSeq),
          opts.accountId,
        ],
      );
      created.push({ id: inserted.id, scriptNo: scriptNos[i], name: finalName, rounds: finalSeq.length });
    }

    return { total: created.length, created };
  }

  /** 剧本编辑器右侧交互试跑（Dry-Run）：使用真实训练判定规则即时验证单轮客服话术。 */
  async dryRun(body: {
    question: ScriptQuestion;
    reply: string;
    productId?: number;
    productTitle?: string;
    bgName?: string;
    transferred?: boolean;
  }) {
    if (!body?.question?.question) throw new BizError(ERR.PARAM, '缺少当前试跑轮次问题');
    let productTitle = body.productTitle || '';
    let productCategory = '';
    if (!productTitle && body.productId) {
      const prod = await this.db.one<{ title: string; category: string }>(
        `SELECT title, category FROM products WHERE id = $1`,
        [Number(body.productId)],
      );
      if (prod) {
        productTitle = prod.title;
        productCategory = prod.category;
      }
    }
    return evaluateScriptDryRun({
      question: body.question,
      reply: body.reply || '',
      productTitle,
      productCategory,
      bgName: body.bgName,
      transferred: !!body.transferred,
    });
  }

  private getLocalRewriteConfig(): LocalLlmConfig | null {
    if (process.env.NODE_ENV === 'test') return null;
    const url =
      process.env.LOCAL_SEMANTIC_JUDGE_URL ||
      (process.env.REPLY_JUDGMENT_MODE === 'local' ? 'http://semantic-judge:11434/api/chat' : '');
    if (!url) return null;
    return {
      url,
      model: process.env.LOCAL_SEMANTIC_JUDGE_MODEL || 'qwen3:0.6b',
      timeoutMs: Number(process.env.LOCAL_REWRITE_TIMEOUT_MS) || 12000,
    };
  }

  /**
   * 保持问题库原本的自然轮数（最少 3 轮，上限不超过 levelRounds[1]），
   * 不再把 3 轮问题强行凑成 6 轮机械补题，把动态追问空间留给模拟接待时的上下文引擎。
   */
  private naturalRoundsRange(qaQuestionCount: number, levelRounds: [number, number]): [number, number] {
    const maxRounds = Math.max(3, Number(levelRounds?.[1]) || 10);
    const minRounds = Math.min(Math.max(3, qaQuestionCount || 3), maxRounds);
    return [minRounds, maxRounds];
  }

  /**
   * 实时预览「买家咨询背景为基调 + 咨询问题 → 问题剧本」的生成效果（只读不入库）。
   * 默认优先调用服务器本地小模型（semantic-judge / Ollama）进行自然逻辑改写，
   * 不可用或未通过质检时自动降级为去重递进规则引擎，且绝不干扰模拟接待上下文追问。
   */
  async previewCompose(body: {
    bgIds?: number[];
    autoMatchBg?: boolean;
    qaIds?: number[];
    customQuestions?: string[];
    composeMode?: 'split' | 'combine';
    productIds?: number[];
    stage?: string;
    styleCode?: string;
    seed?: number;
    name?: string;
    useLocalModel?: boolean;
  }) {
    const cleanCustom = (body?.customQuestions || []).map((q) => String(q || '').trim()).filter(Boolean);
    const qaIds = [...new Set((body?.qaIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!qaIds.length && !cleanCustom.length) {
      return { preview: null, warnings: ['请先选择问题库或填写自定义咨询问题'] };
    }

    const qas = qaIds.length
      ? await this.db.many<ScenarioQa>(
        `SELECT id, template_name, accepted_answer, stage, category, question_list, key_points
         FROM buyer_qa WHERE id IN (${qaIds.map((_, i) => `$${i + 1}`).join(',')})`,
        qaIds,
      )
      : [];
    const qaById = new Map(qas.map((q) => [Number(q.id), q]));
    const orderedQas = qaIds.map((id) => qaById.get(id)).filter((q): q is ScenarioQa => !!q);

    const composeMode: 'split' | 'combine' = body?.composeMode === 'combine' ? 'combine' : 'split';
    let targetQa: ScenarioQa;
    if (composeMode === 'combine' || !orderedQas.length) {
      const merged = composeMultiQaSource(orderedQas, cleanCustom, 10);
      targetQa = { id: orderedQas[0]?.id || 0, ...merged };
    } else if (cleanCustom.length) {
      const merged = composeMultiQaSource([orderedQas[0]], cleanCustom, 10);
      targetQa = { id: orderedQas[0].id, ...merged };
    } else {
      targetQa = groupScenarioQas([orderedQas[0]])[0] || orderedQas[0];
    }

    if (!targetQa?.question_list?.length) {
      return { preview: null, warnings: ['所选咨询内容暂无可用问句'] };
    }

    const resolvedStage: 'presale' | 'aftersale' =
      body?.stage === 'aftersale' || body?.stage === 'presale'
        ? body.stage
        : targetQa.stage === 'aftersale'
          ? 'aftersale'
          : 'presale';

    const bgIds = [...new Set((body?.bgIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    let pickedBg: AutoBackgroundCandidate | undefined;
    if (bgIds.length) {
      pickedBg = (await this.db.one<AutoBackgroundCandidate>(
        `SELECT id, name, description, category FROM buyer_bg WHERE id = $1`,
        [bgIds[0]],
      )) || undefined;
    } else {
      const allBgs = await this.db.many<AutoBackgroundCandidate>(
        `SELECT id, name, description, category FROM buyer_bg ORDER BY id`,
      );
      pickedBg = pickAutoBackgroundsForQa(
        { stage: resolvedStage, category: targetQa.category, template_name: targetQa.template_name },
        allBgs,
        1,
        Number(body?.seed) || 20261202,
      )[0];
    }
    if (!pickedBg) {
      return { preview: null, warnings: ['暂无可用的买家咨询背景'] };
    }

    const prodIds = [...new Set((body?.productIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const prodRows = prodIds.length
      ? await this.db.many<{ id: number; title: string; category: string }>(
        `SELECT id, title, category FROM products WHERE id IN (${prodIds.map((_, i) => `$${i + 1}`).join(',')})`,
        prodIds,
      )
      : [];
    const compatibleProd = prodRows.find((p) => isProductCompatibleWithQuestions(p.category || '', targetQa.question_list)) || prodRows[0];
    const warnings: string[] = [];
    if (prodRows.length && !prodRows.some((p) => isProductCompatibleWithQuestions(p.category || '', targetQa.question_list))) {
      warnings.push('当前选中的商品类目与该问题存在品类差异，请检查关联商品选择');
    }

    const params = await this.settings.getParams();
    const rawSeq = this.buildSeqFromQa(targetQa, this.naturalRoundsRange(targetQa.question_list.length, params.levelRounds));
    const styleCode = body?.styleCode && body.styleCode !== 'auto' ? String(body.styleCode) : 'friendly';
    const previewSeed = Number(body?.seed) || 20261202;
    const useLocalModel = body?.useLocalModel !== false;
    const localConfig = useLocalModel ? this.getLocalRewriteConfig() : null;

    let finalRounds: ScriptQuestion[];
    let rewriteSource: 'local-llm' | 'rule-fallback' | 'rule' = 'rule';
    let rewriteModel: string | undefined;
    let rewriteFallbackReason: string | undefined;

    if (useLocalModel && localConfig) {
      const llmRes = await rewriteScriptWithLocalModel(
        {
          baseQuestions: rawSeq,
          bgName: pickedBg.name,
          bgDescription: pickedBg.description,
          productTitle: compatibleProd?.title,
          productCategory: compatibleProd?.category,
          styleCode,
          stage: resolvedStage,
          variantIndex: 0,
          seed: previewSeed,
        },
        localConfig,
      );
      finalRounds = llmRes.questions;
      rewriteSource = llmRes.source;
      rewriteModel = llmRes.model;
      rewriteFallbackReason = llmRes.fallbackReason;
      if (llmRes.source === 'rule-fallback' && llmRes.fallbackReason) {
        this.logger.warn(`剧本预览本地小模型改写降级：${llmRes.fallbackReason}`);
      }
    } else {
      finalRounds = diversifyScriptQuestionSeq(rawSeq, {
        bgName: pickedBg.name,
        bgDescription: pickedBg.description,
        productTitle: compatibleProd?.title,
        productCategory: compatibleProd?.category,
        styleCode,
        stage: resolvedStage,
        variantIndex: 0,
        seed: previewSeed,
      });
    }

    const usedNames = new Set<string>();
    const defaultName = buildDistinctScriptName(resolvedStage, pickedBg.name, targetQa.template_name, usedNames, 0);
    return {
      preview: {
        name: String(body?.name || '').trim() || defaultName,
        bgId: pickedBg.id,
        bgName: pickedBg.name,
        bgDescription: pickedBg.description || '',
        autoMatchedBg: !bgIds.length,
        stage: resolvedStage,
        styleCode,
        productTitle: compatibleProd?.title || '',
        rewriteSource,
        rewriteModel,
        rewriteFallbackReason,
        rounds: finalRounds,
      },
      warnings,
    };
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

  /** 批量生成：支持「以买家咨询背景为基调 + 叠加咨询问题」融合/批量生成，或智能匹配背景，按背景/商品/风格情境化改写。 */
  async batchGenerate(
    accountId: number,
    body: {
      bgIds?: number[];
      /** 自动智能匹配贴合的买家背景（简化创建流程，无需手工挑背景） */
      autoMatchBg?: boolean;
      qaIds?: number[];
      /** 可选：临时补充的自定义咨询问句，可与问题库叠加或独立成剧本 */
      customQuestions?: string[];
      /** 多条问题库组合方式：split=按背景×问题各自成套（批量扩库），combine=同背景融合成 1 套综合剧本 */
      composeMode?: 'split' | 'combine';
      /** 仅生成 1 个剧本时可选的自定义剧本名称 */
      name?: string;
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
      /** 是否优先调用服务器本地小模型进行自然逻辑改写（默认小批量 <=5 开启） */
      useLocalModel?: boolean;
      /** 前端实时预览已确认的轮次列表（仅生成 1 个剧本时直接复用，做到预览即落库） */
      previewRounds?: ScriptQuestion[];
    }
  ) {
    const resolvedBodyStage = body.stage === 'auto' ? undefined : (body.stage || 'presale');
    body = { ...body, stage: resolvedBodyStage, category: body.category || '培训', autoSemanticGoals: body.autoSemanticGoals ?? true };
    const cleanBgIds = [...new Set((body.bgIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const cleanQaIds = [...new Set((body.qaIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const cleanCustomQuestions = (body.customQuestions || []).map((q) => String(q || '').trim()).filter(Boolean);
    const useAutoBg = !!body.autoMatchBg && !cleanBgIds.length;

    if (!useAutoBg && !cleanBgIds.length) throw new BizError(ERR.PARAM, '请至少选择一个买家咨询背景，或开启「智能匹配背景」');
    if (!cleanQaIds.length && !cleanCustomQuestions.length) throw new BizError(ERR.PARAM, '请至少选择一条问题库内容或输入自定义咨询问题');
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
    if (body.category) await this.ensureScriptCategory(body.category);
    const params = await this.settings.getParams();

    const rawBgs: AutoBackgroundCandidate[] = useAutoBg
      ? await this.db.many<AutoBackgroundCandidate>(
        `SELECT id, name, description, category FROM buyer_bg ORDER BY id`
      )
      : await this.db.many<AutoBackgroundCandidate>(
        `SELECT id, name, description, category FROM buyer_bg WHERE id IN (${cleanBgIds.map((_, i) => `$${i + 1}`).join(',')})`,
        cleanBgIds
      );
    // 保持用户勾选的背景顺序，确保预览与生成顺序一致
    const bgById = new Map(rawBgs.map((b) => [Number(b.id), b]));
    const bgs = useAutoBg ? rawBgs : cleanBgIds.map((id) => bgById.get(id)).filter((b): b is AutoBackgroundCandidate => !!b);

    const rawQas = cleanQaIds.length
      ? await this.db.many<ScenarioQa>(
        `SELECT id, template_name, accepted_answer, stage, category, question_list, key_points FROM buyer_qa WHERE id IN (${cleanQaIds.map((_, i) => `$${i + 1}`).join(',')})`,
        cleanQaIds
      )
      : [];
    const qaById = new Map(rawQas.map((q) => [Number(q.id), q]));
    const orderedQas = cleanQaIds.map((id) => qaById.get(id)).filter((q): q is ScenarioQa => !!q);
    if (!bgs.length) throw new BizError(ERR.PARAM, '所选买家咨询背景不存在');
    if (cleanQaIds.length && !orderedQas.length && !cleanCustomQuestions.length) {
      throw new BizError(ERR.PARAM, '所选咨询内容不存在');
    }

    const composeMode: 'split' | 'combine' = body.composeMode === 'combine' ? 'combine' : 'split';
    let scenarioQas: ScenarioQa[];

    if (!orderedQas.length && cleanCustomQuestions.length) {
      // 纯自定义问句：自动沉淀成一条问题库条目，保证外键完整且后续可复用
      const merged = composeMultiQaSource([], cleanCustomQuestions, 10);
      const insertedQa = await this.db.one<{ id: number }>(
        `INSERT INTO buyer_qa (template_name, question, question_list, accepted_answer, key_points, stage, category, created_by)
         VALUES ($1,$2,$3::jsonb,$4,$5::jsonb,$6,$7,$8) RETURNING id`,
        [
          merged.template_name,
          merged.question_list.join('；').slice(0, 1000),
          JSON.stringify(merged.question_list),
          merged.accepted_answer || null,
          JSON.stringify(merged.key_points),
          resolvedBodyStage || merged.stage,
          merged.category,
          accountId,
        ],
      );
      scenarioQas = [{ id: insertedQa!.id, ...merged }];
    } else if (composeMode === 'combine') {
      const merged = composeMultiQaSource(orderedQas, cleanCustomQuestions, 10);
      scenarioQas = [{ id: orderedQas[0].id, ...merged }];
    } else if (cleanCustomQuestions.length) {
      scenarioQas = groupScenarioQas(orderedQas).map((qa) => {
        const merged = composeMultiQaSource([qa], cleanCustomQuestions, 10);
        return { id: qa.id, ...merged };
      });
    } else {
      scenarioQas = groupScenarioQas(orderedQas);
    }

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
      void this.runBatchTask(taskId, { bgs, qas: scenarioQas, pairs, styleMap, styleSeq, scriptNos, rounds: params.levelRounds, body });
      return { async: true, taskId, total: pairs.length, threshold };
    }

    // 事务外预先完成预览复用或本地小模型改写（<=5 套启用，避免长时间占用数据库事务锁）
    const preparedSeqs: (ScriptQuestion[] | undefined)[] = new Array(pairs.length).fill(undefined);
    const localConfig = body.useLocalModel !== false && pairs.length <= 5 ? this.getLocalRewriteConfig() : null;
    if (pairs.length === 1 && Array.isArray(body.previewRounds) && body.previewRounds.length) {
      const pair = pairs[0];
      const resolvedStage: 'presale' | 'aftersale' = (body.stage || pair.qa.stage) === 'aftersale' ? 'aftersale' : 'presale';
      const cleanedPreview: ScriptQuestion[] = body.previewRounds
        .map((q, idx): ScriptQuestion | null => {
          const text = String(q?.question || '').trim();
          if (!text) return null;
          const base: ScriptQuestion = {
            seq: idx + 1,
            question: text,
            keyPoints: Array.isArray(q.keyPoints) && q.keyPoints.length ? q.keyPoints.map((k) => String(k).trim()).filter(Boolean) : ['有效回应'],
            sourceType: q.sourceType === 'derived' || q.sourceType === 'optional' ? q.sourceType : 'core',
            needTransfer: !!q.needTransfer,
            stage: q.stage === 'aftersale' || q.stage === 'presale' ? q.stage : resolvedStage,
          };
          return { ...base, orderStage: orderStageForQuestion(base) };
        })
        .filter((q): q is ScriptQuestion => q !== null);
      if (cleanedPreview.length && isProductCompatibleWithQuestions(pair.productCategory || '', cleanedPreview.map((q) => q.question))) {
        preparedSeqs[0] = cleanedPreview;
      }
    } else if (localConfig) {
      for (let i = 0; i < pairs.length; i += 1) {
        const pair = pairs[i];
        if (pair.bg.name === CASE_BACKGROUND_NAME) continue;
        const resolvedStage: 'presale' | 'aftersale' = (body.stage || pair.qa.stage) === 'aftersale' ? 'aftersale' : 'presale';
        const rawQuestionSeq = this.buildSeqFromQa(
          pair.qa,
          this.naturalRoundsRange(pair.qa.question_list?.length || 3, params.levelRounds),
        );
        const llmRes = await rewriteScriptWithLocalModel(
          {
            baseQuestions: rawQuestionSeq,
            bgName: pair.bg.name,
            bgDescription: pair.bg.description,
            productTitle: pair.productTitle,
            productCategory: pair.productCategory,
            styleCode: styleSeq[i],
            stage: resolvedStage,
            variantIndex: pair.variantIndex ?? i,
            seed: (body.seed ?? Date.now()) + i * 104729,
          },
          localConfig,
        );
        preparedSeqs[i] = llmRes.questions;
      }
    }

    const usedNames = new Set<string>();
    await this.db.tx(async (client) => {
      for (let i = 0; i < pairs.length; i += 1) {
        created.push(
          await this.insertScript(client, pairs[i], styleMap, styleSeq, scriptNos, i, body, params.levelRounds, usedNames, preparedSeqs[i]),
        );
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
    return this.buildSeqFromQa(qa, this.naturalRoundsRange(qa.question_list?.length || 3, params.levelRounds));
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
      name?: string;
      autoSemanticGoals?: boolean;
      semanticGoalsBySeq?: Record<string, any[]>;
      seed?: number;
      /** 客户 2026-10-14：指定沟通风格时标记 style_manual */
      styleCode?: string;
    },
    rounds: [number, number],
    usedNames: Set<string> = new Set(),
    preparedSeq?: ScriptQuestion[],
  ): Promise<{ id: number; name: string; scriptNo: string; styleCode: string; rounds: number }> {
    const styleCode = styleSeq[index];
    const style = styleMap.get(styleCode);
    const resolvedStage = (body.stage || pair.qa.stage) === 'aftersale' ? 'aftersale' : 'presale';
    const baseQuestionSeq = preparedSeq?.length
      ? preparedSeq
      : (() => {
        const rawQuestionSeq = this.buildSeqFromQa(
          pair.qa,
          this.naturalRoundsRange(pair.qa.question_list?.length || 3, rounds),
        );
        return pair.bg.name === CASE_BACKGROUND_NAME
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
      })();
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
    const customSingleName = scriptNos.length === 1 && body.name ? String(body.name).trim().slice(0, 150) : '';
    const name = customSingleName || buildDistinctScriptName(resolvedStage, pair.bg.name, pair.qa.template_name, usedNames, pair.variantIndex ?? index);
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
