import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { BizError, ERR } from '../../common/errors';
import { BACKGROUNDS, BUILTIN_QA_BY_NAME, CATEGORY_SETS, QAS } from '../../db/seed-content';
import { normalizePage, pageResult, PageQuery } from '../../common/pagination';
import {
  normalizeQaQuestionsAndPoints,
  parseCsvToQas,
  parseJsonToQas,
  PortableQaItem,
  serializeQasToCsv,
} from '../../domain/qa-io';
import { analyzeQaDuplicates, DuplicateLevel, QaDedupCandidate } from '../../domain/qa-dedup';
import { buildQuestionSeq } from '../../domain/question-seq';
import { DEFAULT_PARAMS } from '../../domain/types';
import { allocateStyles, normalizeRatios } from '../../domain/style-allocator';
import { createRng } from '../../domain/rng';
import { APPAREL_CATEGORIES } from '../../domain/product-consistency';
import {
  buildDistinctScriptName,
  diversifyScriptQuestionSeq,
  pickAutoBackgroundsForQa,
} from '../../domain/script-variation';

@Injectable()
export class MaterialsService {
  constructor(private readonly db: DbService) {}

  /* ---------------- 买家咨询背景 ---------------- */

  async listBackgrounds(query: PageQuery & { keyword?: string; category?: string; creatorId?: number | string }) {
    const { page, pageSize, offset, limit } = normalizePage(query);
    const where: string[] = ['1=1'];
    const args: unknown[] = [];
    if (query.keyword) {
      args.push(`%${query.keyword}%`);
      where.push(`(b.name ILIKE $${args.length} OR b.description ILIKE $${args.length})`);
    }
    if (query.category) {
      args.push(query.category);
      where.push(`b.category = $${args.length}`);
    }
    if (query.creatorId) {
      args.push(Number(query.creatorId));
      where.push(`b.created_by = $${args.length}`);
    }
    const whereSql = where.join(' AND ');
    const total = await this.db.one<{ count: string }>(`SELECT count(*)::text AS count FROM buyer_bg b WHERE ${whereSql}`, args);
    const rows = await this.db.many(
      `SELECT b.id, b.name, b.description, b.category, b.created_by AS "createdById",
              a.display_name AS "createdByName", b.updated_at AS "updatedAt"
       FROM buyer_bg b LEFT JOIN accounts a ON a.id = b.created_by
       WHERE ${whereSql} ORDER BY b.id DESC OFFSET $${args.length + 1} LIMIT $${args.length + 2}`,
      [...args, offset, limit]
    );
    return pageResult(rows, Number(total.count), page, pageSize);
  }

  async createBackground(body: { name: string; description: string; category?: string }, accountId: number) {
    if (!body.name) throw new BizError(ERR.PARAM, '背景名称为必填项');
    const row = await this.db.one<{ id: number }>(
      `INSERT INTO buyer_bg (name, description, category, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [body.name, body.description || '', body.category || '通用', accountId]
    );
    return { id: row.id };
  }

  async updateBackground(id: number, body: any) {
    await this.db.query(
      `UPDATE buyer_bg SET name = COALESCE($2, name), description = COALESCE($3, description),
                           category = COALESCE($4, category), updated_at = now()
       WHERE id = $1`,
      [id, body.name ?? null, body.description ?? null, body.category ?? null]
    );
    return { success: true };
  }

  async removeBackgrounds(ids: number[]) {
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
    // 注意：参数要按位置逐个展开（ids），不能写成 [ids]——那会把整个数组塞进 $1，
    // 生成 `bg_id IN (ARRAY['32'])`，在 PostgreSQL 与 pg-mem 上都会直接报类型错误。
    const referenced = await this.db.many<{ id: number; name: string }>(
      `SELECT DISTINCT bg_id AS id, '' AS name FROM scripts WHERE bg_id IN (${placeholders})`,
      ids
    );
    if (referenced.length) throw new BizError(ERR.MATERIAL_REFERENCED, `有 ${referenced.length} 条背景已被剧本引用，无法删除`);
    await this.db.query(`DELETE FROM buyer_bg WHERE id IN (${placeholders})`, ids);
    return { success: true, deleted: ids.length };
  }

  /* ---------------- 买家咨询内容 ---------------- */

  async listContents(query: PageQuery & { keyword?: string; category?: string; stage?: string; creatorId?: number | string }) {
    const { page, pageSize, offset, limit } = normalizePage(query);
    const where: string[] = ['1=1'];
    const args: unknown[] = [];
    if (query.keyword) {
      args.push(`%${query.keyword}%`);
      where.push(
        `(q.template_name ILIKE $${args.length} OR q.question ILIKE $${args.length} OR q.accepted_answer ILIKE $${args.length})`
      );
    }
    if (query.category) {
      args.push(query.category);
      where.push(`q.category = $${args.length}`);
    }
    if (query.stage) {
      args.push(query.stage);
      where.push(`q.stage = $${args.length}`);
    }
    if (query.creatorId) {
      args.push(Number(query.creatorId));
      where.push(`q.created_by = $${args.length}`);
    }
    const whereSql = where.join(' AND ');
    const total = await this.db.one<{ count: string }>(`SELECT count(*)::text AS count FROM buyer_qa q WHERE ${whereSql}`, args);
    const rows = await this.db.many(
      `SELECT q.id, q.template_name AS "templateName", q.question, q.question_list AS "questionList",
              q.image_url AS "imageUrl", q.accepted_answer AS "acceptedAnswer", q.key_points AS "keyPoints",
              q.stage, q.category, q.dims, q.created_by AS "createdById", a.display_name AS "createdByName",
              q.updated_at AS "updatedAt"
       FROM buyer_qa q LEFT JOIN accounts a ON a.id = q.created_by
       WHERE ${whereSql} ORDER BY q.id DESC OFFSET $${args.length + 1} LIMIT $${args.length + 2}`,
      [...args, offset, limit]
    );
    // 「内置」标记：内容来自内置内容库（seed-content.ts），前端用官方徽标区分
    const withBuiltin = rows.map((row: any) => ({
      ...row,
      builtin: BUILTIN_QA_BY_NAME.has(row.templateName),
    }));
    return pageResult(withBuiltin, Number(total.count), page, pageSize);
  }

  async createContent(body: any, accountId: number) {
    if (!body.templateName) throw new BizError(ERR.PARAM, '模板名称为必填项');
    const rawQuestionInput = Array.isArray(body.questionList) && body.questionList.length ? body.questionList : body.question;
    if (!rawQuestionInput || (Array.isArray(rawQuestionInput) && !rawQuestionInput.length)) {
      throw new BizError(ERR.PARAM, '买家咨询问题为必填项');
    }
    const { questionList, keyPoints } = normalizeQaQuestionsAndPoints(rawQuestionInput, body.keyPoints);
    if (!questionList.length) throw new BizError(ERR.PARAM, '买家咨询问题为必填项');
    const questionText = (typeof body.question === 'string' && body.question.trim() && !Array.isArray(body.questionList))
      ? body.question.trim()
      : questionList.join('；').slice(0, 1000);
    const dims = this.sanitizeDims(body.dims);
    if (typeof body.redLines === 'string' && body.redLines.trim()) {
      dims['红线雷区'] = body.redLines.trim().slice(0, 64);
    }
    const row = await this.db.one<{ id: number }>(
      `INSERT INTO buyer_qa (template_name, question, question_list, image_url, accepted_answer, key_points, stage, category, dims, created_by)
       VALUES ($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7,$8,$9::jsonb,$10) RETURNING id`,
      [
        String(body.templateName).trim().slice(0, 80),
        questionText,
        JSON.stringify(questionList),
        body.imageUrl || null,
        body.acceptedAnswer || null,
        JSON.stringify(keyPoints),
        body.stage === 'aftersale' ? 'aftersale' : 'presale',
        body.category || '通用',
        JSON.stringify(dims),
        accountId,
      ]
    );
    return { id: row.id, questionList, keyPoints };
  }

  /** 多维分类只保留「字符串键 + 字符串值」，最多 10 个维度，防止脏数据入库。 */
  private sanitizeDims(dims: unknown): Record<string, string> {
    if (!dims || typeof dims !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(dims as Record<string, unknown>).slice(0, 10)) {
      const key = String(k).trim().slice(0, 32);
      // 只接受字符串值，非字符串（对象/数组/数字）直接丢弃，防脏数据
      if (typeof v !== 'string') continue;
      const val = v.trim().slice(0, 64);
      if (key && val) out[key] = val;
    }
    return out;
  }

  async updateContent(id: number, body: any) {
    let questionList: string[] | null = null;
    let questionText: string | null = body.question ?? null;
    let keyPoints: string[][] | null = null;

    if (Array.isArray(body.questionList) && body.questionList.length) {
      const normalized = normalizeQaQuestionsAndPoints(body.questionList, body.keyPoints);
      questionList = normalized.questionList;
      questionText = questionList.join('；').slice(0, 1000);
      keyPoints = normalized.keyPoints;
    } else if (body.question) {
      const normalized = normalizeQaQuestionsAndPoints(body.question, body.keyPoints);
      questionList = normalized.questionList;
      if (body.keyPoints) keyPoints = normalized.keyPoints;
    } else if (Array.isArray(body.keyPoints)) {
      keyPoints = body.keyPoints;
    }

    let nextDims: Record<string, string> | null = null;
    if (body.dims !== undefined || body.redLines !== undefined) {
      nextDims = this.sanitizeDims(body.dims || {});
      if (typeof body.redLines === 'string') {
        if (body.redLines.trim()) nextDims['红线雷区'] = body.redLines.trim().slice(0, 64);
        else delete nextDims['红线雷区'];
      }
    }

    await this.db.query(
      `UPDATE buyer_qa SET template_name = COALESCE($2, template_name),
                           question = COALESCE($3, question),
                           question_list = COALESCE($4::jsonb, question_list),
                           image_url = COALESCE($5, image_url),
                           accepted_answer = COALESCE($6, accepted_answer),
                           key_points = COALESCE($7::jsonb, key_points),
                           stage = COALESCE($8, stage),
                           category = COALESCE($9, category),
                           dims = COALESCE($10::jsonb, dims),
                           updated_at = now()
       WHERE id = $1`,
      [
        id,
        body.templateName ? String(body.templateName).trim().slice(0, 80) : null,
        questionText,
        questionList ? JSON.stringify(questionList) : null,
        body.imageUrl ?? null,
        body.acceptedAnswer ?? null,
        keyPoints ? JSON.stringify(keyPoints) : null,
        body.stage ?? null,
        body.category ?? null,
        nextDims !== null ? JSON.stringify(nextDims) : null,
      ]
    );
    return { success: true };
  }

  /** 问题库批量导入（支持 CSV / JSON，同名可跳过或覆盖，新分类自动建档）。 */
  async batchImportContents(
    body: { format?: 'json' | 'csv'; content?: string; mode?: 'skip' | 'overwrite' },
    accountId: number,
  ) {
    const raw = String(body?.content || '').trim();
    if (!raw) throw new BizError(ERR.PARAM, '请粘贴或上传要导入的问题库内容');
    const format: 'json' | 'csv' =
      body?.format === 'csv' || (!body?.format && !raw.startsWith('{') && !raw.startsWith('[')) ? 'csv' : 'json';
    const mode: 'skip' | 'overwrite' = body?.mode === 'overwrite' ? 'overwrite' : 'skip';

    const parsed = format === 'csv' ? parseCsvToQas(raw) : parseJsonToQas(raw);
    if (!parsed.items.length) {
      throw new BizError(ERR.PARAM, parsed.errors[0] || '未解析到可导入的问题库条目');
    }

    let created = 0;
    let updated = 0;
    let skipped = 0;
    const ensuredCategories = new Set<string>();

    for (const item of parsed.items) {
      if (!ensuredCategories.has(item.category)) {
        const catExists = await this.db.one(`SELECT id FROM categories WHERE type = 'qa' AND name = $1`, [item.category]);
        if (!catExists) {
          const maxSort = await this.db.one<{ max: number }>(`SELECT COALESCE(max(sort), 0)::int AS max FROM categories WHERE type = 'qa'`);
          await this.db.query(`INSERT INTO categories (type, name, sort) VALUES ('qa', $1, $2)`, [item.category, (maxSort?.max || 0) + 1]);
        }
        ensuredCategories.add(item.category);
      }

      const existing = await this.db.one<{ id: number }>(
        `SELECT id FROM buyer_qa WHERE template_name = $1 LIMIT 1`,
        [item.templateName],
      );
      if (existing) {
        if (mode === 'overwrite') {
          await this.updateContent(existing.id, {
            templateName: item.templateName,
            questionList: item.questionList,
            keyPoints: item.keyPoints,
            acceptedAnswer: item.acceptedAnswer || null,
            stage: item.stage,
            category: item.category,
            dims: item.dims || {},
            redLines: item.redLines || '',
          });
          updated += 1;
        } else {
          skipped += 1;
        }
        continue;
      }

      await this.createContent(
        {
          templateName: item.templateName,
          questionList: item.questionList,
          keyPoints: item.keyPoints,
          acceptedAnswer: item.acceptedAnswer || null,
          stage: item.stage,
          category: item.category,
          dims: item.dims || {},
          redLines: item.redLines || '',
        },
        accountId,
      );
      created += 1;
    }

    return {
      format,
      total: parsed.items.length,
      created,
      updated,
      skipped,
      errors: parsed.errors.slice(0, 20),
    };
  }

  /** 问题库导出（支持 CSV / JSON，支持按分类、关键词或勾选 ID 过滤）。 */
  async exportContents(query: { format?: 'json' | 'csv'; category?: string; keyword?: string; stage?: string; ids?: string }) {
    const format: 'json' | 'csv' = query.format === 'csv' ? 'csv' : 'json';
    const where: string[] = ['1=1'];
    const args: unknown[] = [];
    if (query.category) {
      args.push(query.category);
      where.push(`q.category = $${args.length}`);
    }
    if (query.stage) {
      args.push(query.stage);
      where.push(`q.stage = $${args.length}`);
    }
    if (query.keyword) {
      args.push(`%${query.keyword}%`);
      where.push(`(q.template_name ILIKE $${args.length} OR q.question ILIKE $${args.length} OR q.accepted_answer ILIKE $${args.length})`);
    }
    if (query.ids) {
      const idList = query.ids
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (idList.length) {
        const placeholders = idList.map((id) => {
          args.push(id);
          return `$${args.length}`;
        });
        where.push(`q.id IN (${placeholders.join(',')})`);
      }
    }

    const rows = await this.db.many<any>(
      `SELECT q.template_name AS "templateName", q.stage, q.category, q.question_list AS "questionList",
              q.key_points AS "keyPoints", q.accepted_answer AS "acceptedAnswer", q.dims
       FROM buyer_qa q
       WHERE ${where.join(' AND ')}
       ORDER BY q.id DESC
       LIMIT 500`,
      args,
    );

    const items: PortableQaItem[] = rows.map((row) => ({
      templateName: row.templateName,
      stage: row.stage === 'aftersale' ? 'aftersale' : 'presale',
      category: row.category || '通用',
      questionList: Array.isArray(row.questionList) ? row.questionList : [],
      keyPoints: Array.isArray(row.keyPoints) ? row.keyPoints : [],
      acceptedAnswer: row.acceptedAnswer || '',
      redLines: row.dims?.['红线雷区'] || '',
      dims: row.dims || {},
    }));

    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `question-bank-${stamp}.${format}`;
    const content =
      format === 'csv'
        ? serializeQasToCsv(items)
        : JSON.stringify({ version: '1.0', exportedAt: new Date().toISOString(), count: items.length, items }, null, 2);

    return { format, filename, count: items.length, content };
  }

  /** 扫描问题库中的完全重复、高度相似条目以及条目内重复问句。 */
  async findDuplicateContents(query?: { category?: string; level?: string }) {
    const where: string[] = ['1=1'];
    const args: unknown[] = [];
    if (query?.category) {
      args.push(query.category);
      where.push(`q.category = $${args.length}`);
    }
    const rows = await this.db.many<any>(
      `SELECT q.id, q.template_name AS "templateName", q.question, q.question_list AS "questionList",
              q.key_points AS "keyPoints", q.accepted_answer AS "acceptedAnswer", q.stage, q.category,
              q.dims, q.updated_at AS "updatedAt",
              (SELECT count(*)::int FROM scripts s WHERE s.qa_id = q.id) AS "scriptCount"
       FROM buyer_qa q
       WHERE ${where.join(' AND ')}
       ORDER BY q.id ASC`,
      args,
    );

    const candidates: QaDedupCandidate[] = rows.map((row) => ({
      id: Number(row.id),
      templateName: String(row.templateName || ''),
      question: String(row.question || ''),
      questionList: Array.isArray(row.questionList) ? row.questionList : [],
      keyPoints: Array.isArray(row.keyPoints) ? row.keyPoints : [],
      acceptedAnswer: row.acceptedAnswer || '',
      stage: row.stage === 'aftersale' ? 'aftersale' : 'presale',
      category: String(row.category || '通用'),
      dims: row.dims && typeof row.dims === 'object' ? row.dims : {},
      builtin: BUILTIN_QA_BY_NAME.has(String(row.templateName || '')),
      scriptCount: Number(row.scriptCount || 0),
      updatedAt: row.updatedAt,
    }));

    const level: DuplicateLevel =
      query?.level === 'exact' || query?.level === 'high' ? query.level : 'similar';
    return analyzeQaDuplicates(candidates, level);
  }

  /**
   * 安全批量去重：
   * - merges：对每组 { keepId, removeIds }，先在事务内把 scripts.qa_id 无损迁移到 keepId，再删除重复的 buyer_qa；
   * - cleanIntraIds：可选，同步清理单条问题库内部的重复/同义问句并保持 key_points 对齐。
   */
  async deduplicateContents(body: {
    merges?: Array<{ keepId: number; removeIds: number[] }>;
    cleanIntraIds?: number[];
  }) {
    const rawMerges = Array.isArray(body?.merges) ? body.merges : [];
    const cleanIntraIds = [...new Set((body?.cleanIntraIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!rawMerges.length && !cleanIntraIds.length) {
      throw new BizError(ERR.PARAM, '请至少选择一组要清理的重复问题');
    }

    let mergedGroups = 0;
    let deletedCount = 0;
    let migratedScripts = 0;
    let cleanedIntraCount = 0;

    await this.db.tx(async (client) => {
      const deletedSet = new Set<number>();

      for (const m of rawMerges) {
        const keepId = Number(m?.keepId);
        if (!Number.isInteger(keepId) || keepId <= 0) continue;
        const removeIds = [...new Set((m?.removeIds || []).map(Number))]
          .filter((id) => Number.isInteger(id) && id > 0 && id !== keepId && !deletedSet.has(id));
        if (!removeIds.length) continue;

        const keepRes = await client.query(`SELECT id FROM buyer_qa WHERE id = $1`, [keepId]);
        if (!keepRes.rows.length) continue;

        const placeholders = removeIds.map((_, i) => `$${i + 2}`).join(',');
        const migrateRes = await client.query(
          `UPDATE scripts SET qa_id = $1, updated_at = now() WHERE qa_id IN (${placeholders})`,
          [keepId, ...removeIds],
        );
        migratedScripts += Number(migrateRes.rowCount || 0);

        const delPlaceholders = removeIds.map((_, i) => `$${i + 1}`).join(',');
        const delRes = await client.query(
          `DELETE FROM buyer_qa WHERE id IN (${delPlaceholders})`,
          removeIds,
        );
        const actuallyDeleted = Number(delRes.rowCount || 0);
        if (actuallyDeleted > 0) {
          deletedCount += actuallyDeleted;
          mergedGroups += 1;
          removeIds.forEach((id) => deletedSet.add(id));
        }
      }

      const validIntraIds = cleanIntraIds.filter((id) => !deletedSet.has(id));
      if (validIntraIds.length) {
        const intraPlaceholders = validIntraIds.map((_, i) => `$${i + 1}`).join(',');
        const intraRows = await client.query(
          `SELECT id, template_name AS "templateName", question, question_list AS "questionList",
                  key_points AS "keyPoints", accepted_answer AS "acceptedAnswer", stage, category, dims
           FROM buyer_qa WHERE id IN (${intraPlaceholders})`,
          validIntraIds,
        );
        const report = analyzeQaDuplicates(
          (intraRows.rows || []).map((row: any) => ({
            id: Number(row.id),
            templateName: String(row.templateName || ''),
            question: String(row.question || ''),
            questionList: Array.isArray(row.questionList) ? row.questionList : [],
            keyPoints: Array.isArray(row.keyPoints) ? row.keyPoints : [],
            acceptedAnswer: row.acceptedAnswer || '',
            stage: row.stage === 'aftersale' ? 'aftersale' : 'presale',
            category: String(row.category || '通用'),
            dims: row.dims || {},
          })),
          'exact',
        );
        for (const item of report.intraDuplicates) {
          await client.query(
            `UPDATE buyer_qa
             SET question = $2, question_list = $3::jsonb, key_points = $4::jsonb, updated_at = now()
             WHERE id = $1`,
            [
              item.id,
              item.cleanedQuestionList.join('；').slice(0, 1000),
              JSON.stringify(item.cleanedQuestionList),
              JSON.stringify(item.cleanedKeyPoints),
            ],
          );
          cleanedIntraCount += 1;
        }
      }
    });

    return {
      success: true,
      mergedGroups,
      deletedCount,
      migratedScripts,
      cleanedIntraCount,
    };
  }

  async removeContents(ids: number[]) {
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
    const referenced = await this.db.one<{ count: string }>(
      `SELECT count(*)::text AS count FROM scripts WHERE qa_id IN (${placeholders})`,
      ids
    );
    if (Number(referenced.count) > 0) {
      throw new BizError(
        ERR.MATERIAL_REFERENCED,
        `有 ${referenced.count} 个剧本引用了所选内容，无法直接删除；若为重复问题，请点顶部「查重与去重」自动迁移引用并清理`,
      );
    }
    await this.db.query(`DELETE FROM buyer_qa WHERE id IN (${placeholders})`, ids);
    return { success: true, deleted: ids.length };
  }

  splitQuestions(question: string): string[] {
    return String(question || '')
      .split(/[；;]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /**
   * 清空现有全部「买家咨询背景」、「买家咨询内容」与「买家咨询场景（scripts）」，
   * 重新生成零重复的服装类目通用素材库与 1 对 1 咨询场景（材质类问题使用 `{商品材质}`
   * 占位符，由回复页面按商品库商品的实际材质动态生成）。
   * 历史训练记录（attempts / sessions / messages / scores）保存了独立快照，不受影响。
   */
  async resetToApparelDefaults() {
    let insertedBgs = 0;
    let insertedQas = 0;
    let insertedScripts = 0;

    await this.db.tx(async (client) => {
      await client.query(`DELETE FROM scripts`);
      await client.query(`DELETE FROM buyer_bg`);
      await client.query(`DELETE FROM buyer_qa`);
      await client.query(`DELETE FROM categories WHERE type IN ('bg', 'qa')`);

      for (const [idx, name] of (CATEGORY_SETS.bg || []).entries()) {
        await client.query(
          `INSERT INTO categories (type, name, sort) VALUES ('bg', $1, $2)`,
          [name, idx + 1],
        );
      }
      for (const [idx, name] of (CATEGORY_SETS.qa || []).entries()) {
        await client.query(
          `INSERT INTO categories (type, name, sort) VALUES ('qa', $1, $2)`,
          [name, idx + 1],
        );
      }

      const newBgs: Array<{ id: number; name: string; description: string; category: string }> = [];
      for (const bg of BACKGROUNDS) {
        const res = await client.query<{ id: number }>(
          `INSERT INTO buyer_bg (name, description, category) VALUES ($1, $2, $3) RETURNING id`,
          [bg.name, bg.description, bg.category],
        );
        newBgs.push({
          id: Number(res.rows[0].id),
          name: bg.name,
          description: bg.description,
          category: bg.category,
        });
        insertedBgs += 1;
      }

      const newQas: Array<{
        id: number;
        templateName: string;
        stage: 'presale' | 'aftersale';
        category: string;
        questionList: string[];
        keyPoints: string[][];
        transferIdxs?: number[];
      }> = [];
      for (const qa of QAS) {
        const res = await client.query<{ id: number }>(
          `INSERT INTO buyer_qa (template_name, question, question_list, accepted_answer, key_points, stage, category)
           VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, $7) RETURNING id`,
          [
            qa.template_name,
            qa.question,
            JSON.stringify(qa.question_list),
            qa.accepted_answer,
            JSON.stringify(qa.key_points),
            qa.stage,
            qa.category,
          ],
        );
        newQas.push({
          id: Number(res.rows[0].id),
          templateName: qa.template_name,
          stage: qa.stage,
          category: qa.category,
          questionList: qa.question_list,
          keyPoints: qa.key_points,
          transferIdxs: qa.transferIdxs,
        });
        insertedQas += 1;
      }

      // 读取当前商品库中的上架服装商品（优先女装/男装/童装/内衣），无则回退任意上架商品
      const prodRes = await client.query<{ id: number; title: string; category: string }>(
        `SELECT id, title, category FROM products WHERE deleted_at IS NULL AND status = 1 ORDER BY id ASC`,
      );
      const allProducts = (prodRes.rows || []).map((p) => ({
        id: Number(p.id),
        title: String(p.title || ''),
        category: String(p.category || ''),
      }));
      const apparelProducts = allProducts.filter((p) => APPAREL_CATEGORIES.includes(p.category));
      const targetProducts = apparelProducts.length ? apparelProducts : allProducts;
      const targetProductIds = targetProducts.map((p) => p.id);

      // 读取启用的沟通风格，按占比为 46 个场景均匀分配风格
      const styleRes = await client.query<{ id: number; code: string; ratio: string | number | null }>(
        `SELECT id, code, ratio FROM styles WHERE status = 1 ORDER BY sort, id`,
      );
      const activeStyles = (styleRes.rows || []).map((s) => ({
        id: Number(s.id),
        code: String(s.code || 'friendly'),
        ratio: s.ratio === null || s.ratio === undefined ? null : Number(s.ratio),
      }));
      const styleByCode = new Map(activeStyles.map((s) => [s.code, s]));
      const fallbackStyle = activeStyles[0] || { id: 1, code: 'friendly', ratio: 100 };
      const styleSeq = activeStyles.length
        ? allocateStyles(normalizeRatios(activeStyles.map((s) => ({ code: s.code, ratio: s.ratio }))), newQas.length, createRng(20261202))
        : newQas.map(() => 'friendly');

      // 按 1 对 1 零重复生成买家咨询场景（scripts）：每条服装通用问题生成唯一 1 个最契合背景的场景
      const craftDurabilityBg = newBgs.find((b) => b.name === '关注点：耐穿与打理成本') || null;
      const usedNames = new Set<string>();

      for (let i = 0; i < newQas.length; i += 1) {
        const qa = newQas[i];
        const autoBgs = pickAutoBackgroundsForQa(
          { stage: qa.stage, category: qa.category, template_name: qa.templateName },
          newBgs,
          1,
          20261202 + i * 97,
        );
        const bg =
          qa.templateName === '咨询工艺细节' && craftDurabilityBg
            ? craftDurabilityBg
            : (autoBgs[0] || newBgs[i % Math.max(1, newBgs.length)]);
        const styleCode = styleSeq[i] || fallbackStyle.code;
        const style = styleByCode.get(styleCode) || fallbackStyle;

        const rawSeq = buildQuestionSeq(
          {
            question_list: qa.questionList,
            key_points: qa.keyPoints,
            stage: qa.stage,
            transferIdxs: qa.transferIdxs,
          },
          DEFAULT_PARAMS.levelRounds,
        );
        const seq = diversifyScriptQuestionSeq(rawSeq, {
          bgName: bg.name,
          bgDescription: bg.description,
          productTitle: '',
          productCategory: '女装',
          styleCode,
          stage: qa.stage,
          variantIndex: 0,
          seed: 20261202 + i * 104729,
        });
        const name = buildDistinctScriptName(qa.stage, bg.name, qa.templateName, usedNames, 0);
        const scriptNo = `SC20261202-${String(i + 1).padStart(4, '0')}`;
        await client.query(
          `INSERT INTO scripts (script_no, name, category, stage, bg_id, qa_id, style_id, product_ids, question_seq, status, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, 1, 1)`,
          [
            scriptNo,
            name,
            '培训',
            qa.stage,
            bg.id,
            qa.id,
            style.id,
            JSON.stringify(targetProductIds),
            JSON.stringify(seq),
          ],
        );
        insertedScripts += 1;
      }
    });

    return {
      success: true,
      backgrounds: insertedBgs,
      contents: insertedQas,
      scripts: insertedScripts,
    };
  }

  /** 一次性启动钩子：部署上线后自动清空旧背景/旧问题库/旧重复场景并重建服装类目通用库（幂等仅执行一次）。 */
  async ensureApparelDefaultsResetOnce(): Promise<void> {
    const migrationKey = 'apparel_materials_and_scripts_reset_v2';
    try {
      await this.db.query(
        `CREATE TABLE IF NOT EXISTS data_migrations (
          name VARCHAR(80) PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`,
      );
      const claimed = await this.db.many<{ name: string }>(
        `INSERT INTO data_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING name`,
        [migrationKey],
      );
      if (!claimed.length) return;
      const result = await this.resetToApparelDefaults();
      Logger.log(
        `已完成一次性服装类目通用库与1对1场景重建：背景 ${result.backgrounds} 条、咨询内容 ${result.contents} 条、咨询场景 ${result.scripts} 个`,
        'MaterialsService',
      );
    } catch (err) {
      Logger.error(`一次性服装素材与场景库重置失败: ${(err as Error).message}`, 'MaterialsService');
    }
  }

  /* ---------------- 分类 ---------------- */

  /**
   * 分类维度（客户 2026-10-10，多维分类 B 类）：categories 表 type='dim'，
   * 顶层行是维度名（如「问题类型」「商品类目」），子行（parent_id 指向维度）是该维度的可选值。
   * 首次调用播种默认维度：问题类型（售前/售后）+ 商品类目（取现有商品分类）。
   */
  async listDimensions() {
    const any = await this.db.one<{ count: string }>(`SELECT count(*)::text AS count FROM categories WHERE type = 'dim'`);
    if (Number(any.count) === 0) {
      const dim = await this.db.one<{ id: number }>(`INSERT INTO categories (type, name, sort) VALUES ('dim', '问题类型', 0) RETURNING id`, []);
      for (const [i, v] of ['售前', '售后'].entries()) {
        await this.db.query(`INSERT INTO categories (type, name, parent_id, sort) VALUES ('dim', $1, $2, $3)`, [v, dim.id, i]);
      }
      const cats = await this.db.many<any>(
        `SELECT DISTINCT category FROM products WHERE deleted_at IS NULL AND category IS NOT NULL AND category <> ''`
      );
      if (cats.length) {
        const dim2 = await this.db.one<{ id: number }>(`INSERT INTO categories (type, name, sort) VALUES ('dim', '商品类目', 1) RETURNING id`, []);
        for (const [i, c] of cats.entries()) {
          await this.db.query(`INSERT INTO categories (type, name, parent_id, sort) VALUES ('dim', $1, $2, $3)`, [c.category, dim2.id, i]);
        }
      }
    }
    const rows = await this.db.many<any>(
      `SELECT id, name, parent_id AS "parentId", sort FROM categories WHERE type = 'dim' ORDER BY sort, id`
    );
    return rows
      .filter((r: any) => !r.parentId)
      .map((d: any) => ({ id: d.id, name: d.name, values: rows.filter((r: any) => r.parentId === d.id).map((v: any) => ({ id: v.id, name: v.name })) }));
  }

  async createDimension(name: string) {
    const value = String(name || '').trim();
    if (!value) throw new BizError(ERR.PARAM, '维度名称不能为空');
    if (value.length > 32) throw new BizError(ERR.PARAM, '维度名称不能超过 32 字');
    const exists = await this.db.one(`SELECT id FROM categories WHERE type = 'dim' AND parent_id IS NULL AND name = $1`, [value]);
    if (exists) throw new BizError(ERR.PARAM, '维度已存在');
    const row = await this.db.one<{ id: number }>(`INSERT INTO categories (type, name, sort) VALUES ('dim', $1, 99) RETURNING id`, [value]);
    return { id: row.id };
  }

  async createDimensionValue(id: number, name: string) {
    const value = String(name || '').trim();
    if (!value) throw new BizError(ERR.PARAM, '维度值不能为空');
    if (value.length > 64) throw new BizError(ERR.PARAM, '维度值不能超过 64 字');
    const dim = await this.db.one<{ id: number }>(`SELECT id FROM categories WHERE type = 'dim' AND parent_id IS NULL AND id = $1`, [id]);
    if (!dim) throw new BizError(ERR.NOT_FOUND, '维度不存在');
    const exists = await this.db.one(`SELECT id FROM categories WHERE type = 'dim' AND parent_id = $1 AND name = $2`, [id, value]);
    if (exists) throw new BizError(ERR.PARAM, '该维度值已存在');
    const row = await this.db.one<{ id: number }>(`INSERT INTO categories (type, name, parent_id, sort) VALUES ('dim', $1, $2, 99) RETURNING id`, [value, id]);
    return { id: row.id };
  }

  async listCategories(type: string) {
    // 场景标签没有独立的维护入口，实际就写在商品的 scenes 里。
    // 打开「商品场景标签」字典时把已在用的标签补登成字典项（幂等），
    // 这样页面拿到的是「实际在用的标签」，改名/删除也能级联回商品。
    if (type === 'tag') {
      const productRows = await this.db.many<any>(`SELECT scenes FROM products WHERE deleted_at IS NULL`);
      const used = new Set<string>();
      for (const row of productRows) {
        for (const scene of Array.isArray(row.scenes) ? row.scenes : []) {
          const name = String(scene).trim();
          if (name) used.add(name);
        }
      }
      const registered = await this.db.many<{ name: string }>(`SELECT name FROM categories WHERE type = 'tag'`);
      const existing = new Set(registered.map((row) => row.name));
      let sort = existing.size;
      for (const name of used) {
        if (existing.has(name)) continue;
        sort += 1;
        await this.db.query(`INSERT INTO categories (type, name, parent_id, sort) VALUES ('tag',$1,NULL,$2)`, [
          name,
          sort,
        ]);
      }
    }
    const rows = await this.db.many<any>(
      `SELECT c.id, c.name, c.parent_id AS "parentId", c.sort
       FROM categories c WHERE c.type = $1 ORDER BY c.sort, c.id`,
      [type]
    );
    // 分类下挂的素材数量：bg → 背景数、qa → 内容数、script → 剧本数、product/tag → 商品数
    const countMap = new Map<string, number>();
    const countSource: Record<string, { sql: string; key: string }> = {
      bg: { sql: `SELECT category AS name, count(*)::int AS "count" FROM buyer_bg GROUP BY category`, key: 'name' },
      qa: { sql: `SELECT category AS name, count(*)::int AS "count" FROM buyer_qa GROUP BY category`, key: 'name' },
      script: { sql: `SELECT category AS name, count(*)::int AS "count" FROM scripts GROUP BY category`, key: 'name' },
      product: {
        sql: `SELECT category AS name, count(*)::int AS "count" FROM products WHERE deleted_at IS NULL GROUP BY category`,
        key: 'name',
      },
    };
    if (countSource[type]) {
      const counts = await this.db.many<any>(countSource[type].sql);
      for (const row of counts) countMap.set(String(row[countSource[type].key]), Number(row.count));
    }
    if (type === 'tag') {
      // 场景标签存在商品的 scenes 数组里，展开统计（数据量小，直接在内存里算）
      const productRows = await this.db.many<any>(`SELECT scenes FROM products WHERE deleted_at IS NULL`);
      for (const row of productRows) {
        const scenes = Array.isArray(row.scenes) ? row.scenes : [];
        for (const scene of scenes) countMap.set(String(scene), (countMap.get(String(scene)) || 0) + 1);
      }
    }
    const scriptCounts = await this.db.many<any>(`SELECT category, count(*)::int AS "count" FROM scripts GROUP BY category`);
    const scriptMap = new Map(scriptCounts.map((c) => [c.category, Number(c.count)]));
    return rows.map((r) => ({
      ...r,
      count: countMap.get(r.name) || 0,
      scriptCount: scriptMap.get(r.name) || 0,
    }));
  }

  /**
   * 字典项改名（方案 F8-11）：字典是「改一处、全局生效」，所以改名要级联到已引用它的素材。
   * 不级联的话，改完分类名所有素材都会变成「分类不存在」的状态。
   */
  async updateCategory(id: number, body: { name?: string }) {
    const category = await this.db.one<{ id: number; type: string; name: string }>(
      `SELECT id, type, name FROM categories WHERE id = $1`,
      [id]
    );
    if (!category) throw new BizError(ERR.NOT_FOUND, '字典项不存在');
    const name = String(body.name || '').trim();
    if (!name) throw new BizError(ERR.PARAM, '字典项名称不能为空');
    if (name === category.name) return { success: true, renamed: 0 };
    const duplicated = await this.db.one<{ id: number }>(
      `SELECT id FROM categories WHERE type = $1 AND name = $2 AND id <> $3`,
      [category.type, name, id]
    );
    if (duplicated) throw new BizError(ERR.PARAM, '同类型下已存在同名分类');

    await this.db.query(`UPDATE categories SET name = $2 WHERE id = $1`, [id, name]);

    let renamed = 0;
    const tables: Record<string, string> = { bg: 'buyer_bg', qa: 'buyer_qa', script: 'scripts', product: 'products' };
    if (tables[category.type]) {
      const rows = await this.db.many<{ id: number }>(`SELECT id FROM ${tables[category.type]} WHERE category = $1`, [
        category.name,
      ]);
      await this.db.query(`UPDATE ${tables[category.type]} SET category = $2 WHERE category = $1`, [category.name, name]);
      renamed = rows.length;
    } else if (category.type === 'tag') {
      const productRows = await this.db.many<{ id: number; scenes: any }>(
        `SELECT id, scenes FROM products WHERE deleted_at IS NULL`
      );
      for (const row of productRows) {
        const scenes = Array.isArray(row.scenes) ? row.scenes.map(String) : [];
        if (!scenes.includes(category.name)) continue;
        const next = scenes.map((scene) => (scene === category.name ? name : scene));
        await this.db.query(`UPDATE products SET scenes = $2::jsonb WHERE id = $1`, [row.id, JSON.stringify(next)]);
        renamed += 1;
      }
    }
    return { success: true, renamed };
  }

  async createCategory(body: { type: string; name: string; parentId?: number }) {
    if (!body.type || !body.name) throw new BizError(ERR.PARAM, '分类类型与名称为必填项');
    const maxSort = await this.db.one<{ max: number }>(`SELECT COALESCE(max(sort),0)::int AS max FROM categories WHERE type = $1`, [body.type]);
    const row = await this.db.one<{ id: number }>(
      `INSERT INTO categories (type, name, parent_id, sort) VALUES ($1,$2,$3,$4) RETURNING id`,
      [body.type, body.name, body.parentId ?? null, (maxSort?.max || 0) + 1]
    );
    return { id: row.id };
  }

  async reorderCategories(items: { id: number; sort: number }[]) {
    for (const item of items) {
      await this.db.query(`UPDATE categories SET sort = $2 WHERE id = $1`, [item.id, item.sort]);
    }
    return { success: true };
  }

  /**
   * 分类被引用次数（方案 F8-11）。
   * 数据字典页面向用户承诺「删除前会检查是否还有引用」，但此前只查了剧本表，
   * 背景/内容/商品都漏了——删完会留下「数据里在用、字典里没有」的分类。
   */
  private async categoryUsage(type: string, name: string): Promise<number> {
    if (type === 'tag') {
      const rows = await this.db.many<{ scenes: unknown }>(`SELECT scenes FROM products WHERE deleted_at IS NULL`);
      return rows.filter((row) => (Array.isArray(row.scenes) ? row.scenes : []).map(String).includes(name)).length;
    }
    const tableByType: Record<string, string> = { bg: 'buyer_bg', qa: 'buyer_qa', script: 'scripts', product: 'products' };
    const table = tableByType[type];
    if (!table) return 0;
    const softDelete = table === 'products' ? ' AND deleted_at IS NULL' : '';
    const row = await this.db.one<{ count: string }>(
      `SELECT count(*)::text AS count FROM ${table} WHERE category = $1${softDelete}`,
      [name]
    );
    return Number(row?.count || 0);
  }

  async removeCategory(id: number) {
    const category = await this.db.one<{ name: string; type: string }>(`SELECT name, type FROM categories WHERE id = $1`, [id]);
    if (!category) throw new BizError(ERR.NOT_FOUND, '分类不存在');
    const used = await this.categoryUsage(category.type, category.name);
    if (used > 0) throw new BizError(ERR.MATERIAL_REFERENCED, `该分类下还有 ${used} 条内容在用，无法删除`);
    await this.db.query(`DELETE FROM categories WHERE id = $1`, [id]);
    return { success: true };
  }
}
