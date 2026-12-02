export interface PortableQaItem {
  templateName: string;
  stage: 'presale' | 'aftersale';
  category: string;
  questionList: string[];
  keyPoints: string[][];
  acceptedAnswer?: string;
  redLines?: string;
  dims?: Record<string, string>;
}

function escapeCsvCell(value: string): string {
  const str = String(value ?? '');
  if (/[",\r\n]/u.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** RFC-4180 兼容 CSV 解析器，支持带双引号的逗号与换行。 */
export function parseCsvRows(csvText: string): string[][] {
  const text = String(csvText || '').replace(/^\uFEFF/u, '').replace(/\r\n/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/**
 * 将问题库列表导出为 Excel 友好的 UTF-8 BOM CSV。
 * 约定：
 * - 多轮问题用 `；` 分隔；
 * - 对应每轮必答要点用 `；` 分隔轮次，轮次内多要点用 `、` 分隔（例：`版型、胯；臀围、尺码；换码、运费险`）。
 */
export function serializeQasToCsv(items: PortableQaItem[]): string {
  const header = ['模板名称', '接待阶段', '模板分类', '买家咨询问题(分号分隔多轮)', '每轮必答要点(分号分轮/顿号分要点)', '买家接受方案', '红线雷区提示'];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const item of items) {
    const qText = (item.questionList || []).map((q) => String(q || '').trim()).filter(Boolean).join('；');
    const kpText = (item.keyPoints || [])
      .map((group) => (Array.isArray(group) ? group.map((k) => String(k || '').trim()).filter(Boolean).join('、') : ''))
      .join('；');
    const redLines = item.redLines || item.dims?.['红线雷区'] || '';
    lines.push(
      [
        item.templateName,
        item.stage === 'aftersale' ? '售后' : '售前',
        item.category || '通用',
        qText,
        kpText,
        item.acceptedAnswer || '',
        redLines,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\n')}`;
}

export function normalizeQaQuestionsAndPoints(
  questionInput: string | string[],
  keyPointsInput?: string | string[][],
): { questionList: string[]; keyPoints: string[][] } {
  const questionList = (
    Array.isArray(questionInput)
      ? questionInput
      : String(questionInput || '').split(/[；;\n]/u)
  )
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  let rawPoints: string[][] = [];
  if (Array.isArray(keyPointsInput)) {
    rawPoints = keyPointsInput.map((group) =>
      Array.isArray(group)
        ? group.map((k) => String(k || '').trim()).filter(Boolean)
        : String(group || '')
          .split(/[、,，|/]/u)
          .map((k) => k.trim())
          .filter(Boolean),
    );
  } else if (typeof keyPointsInput === 'string' && keyPointsInput.trim()) {
    rawPoints = keyPointsInput
      .split(/[；;\n]/u)
      .map((part) =>
        part
          .split(/[、,，|/]/u)
          .map((k) => k.trim())
          .filter(Boolean),
      );
  }

  const keyPoints = questionList.map((_, idx) => {
    const group = rawPoints[idx];
    return group && group.length ? group : ['有效回应'];
  });
  return { questionList, keyPoints };
}

/** 从 CSV 批量解析问题库条目。 */
export function parseCsvToQas(csvText: string): { items: PortableQaItem[]; errors: string[] } {
  const rows = parseCsvRows(csvText);
  if (!rows.length) return { items: [], errors: ['CSV 内容为空'] };

  const first = rows[0].map((c) => c.trim());
  const hasHeader = first.some((c) => /模板名称|templateName|买家咨询问题|question/iu.test(c));
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const items: PortableQaItem[] = [];
  const errors: string[] = [];

  dataRows.forEach((cols, idx) => {
    const rowNo = hasHeader ? idx + 2 : idx + 1;
    const templateName = String(cols[0] || '').trim();
    const stageRaw = String(cols[1] || '').trim();
    const category = String(cols[2] || '').trim() || '女装专项';
    const questionRaw = String(cols[3] || '').trim();
    const kpRaw = String(cols[4] || '').trim();
    const acceptedAnswer = String(cols[5] || '').trim();
    const redLines = String(cols[6] || '').trim();

    if (!templateName || !questionRaw) {
      errors.push(`第 ${rowNo} 行缺少模板名称或买家咨询问题，已跳过`);
      return;
    }
    const { questionList, keyPoints } = normalizeQaQuestionsAndPoints(questionRaw, kpRaw);
    if (!questionList.length) {
      errors.push(`第 ${rowNo} 行「${templateName}」没有有效问句，已跳过`);
      return;
    }
    const stage: 'presale' | 'aftersale' = /售后|aftersale/iu.test(stageRaw) ? 'aftersale' : 'presale';
    items.push({
      templateName: templateName.slice(0, 80),
      stage,
      category: category.slice(0, 64),
      questionList,
      keyPoints,
      ...(acceptedAnswer ? { acceptedAnswer: acceptedAnswer.slice(0, 1500) } : {}),
      ...(redLines ? { redLines: redLines.slice(0, 64), dims: { 红线雷区: redLines.slice(0, 64) } } : {}),
    });
  });

  return { items, errors };
}

/** 从 JSON 批量解析问题库条目（兼容数组、`{ items }` 以及 rounds 结构）。 */
export function parseJsonToQas(jsonText: string): { items: PortableQaItem[]; errors: string[] } {
  let parsed: any;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { items: [], errors: ['JSON 格式解析失败，请检查括号与引号是否完整'] };
  }
  const rawList: any[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.items)
      ? parsed.items
      : Array.isArray(parsed?.contents)
        ? parsed.contents
        : [];
  if (!rawList.length) {
    return { items: [], errors: ['未在 JSON 中找到有效的问题库数组'] };
  }

  const items: PortableQaItem[] = [];
  const errors: string[] = [];

  rawList.forEach((raw, idx) => {
    const templateName = String(raw?.templateName || raw?.template_name || raw?.name || '').trim();
    if (!templateName) {
      errors.push(`第 ${idx + 1} 条缺少 templateName，已跳过`);
      return;
    }
    let questionList: string[] = [];
    let keyPoints: string[][] = [];
    if (Array.isArray(raw?.rounds) && raw.rounds.length) {
      for (const r of raw.rounds) {
        const q = String(r?.question || '').trim();
        if (!q) continue;
        questionList.push(q);
        const kps = Array.isArray(r?.keyPoints) ? r.keyPoints.map((k: any) => String(k || '').trim()).filter(Boolean) : [];
        keyPoints.push(kps.length ? kps : ['有效回应']);
      }
    } else {
      const normalized = normalizeQaQuestionsAndPoints(
        raw?.questionList || raw?.question_list || raw?.question || '',
        raw?.keyPoints || raw?.key_points,
      );
      questionList = normalized.questionList;
      keyPoints = normalized.keyPoints;
    }

    if (!questionList.length) {
      errors.push(`第 ${idx + 1} 条「${templateName}」没有有效问句，已跳过`);
      return;
    }

    const stage: 'presale' | 'aftersale' = /售后|aftersale/iu.test(String(raw?.stage || '')) ? 'aftersale' : 'presale';
    const category = String(raw?.category || '女装专项').trim().slice(0, 64);
    const acceptedAnswer = String(raw?.acceptedAnswer || raw?.accepted_answer || '').trim().slice(0, 1500);
    const redLines = String(raw?.redLines || raw?.dims?.['红线雷区'] || '').trim().slice(0, 64);
    const dims: Record<string, string> = {};
    if (raw?.dims && typeof raw.dims === 'object') {
      for (const [k, v] of Object.entries(raw.dims)) {
        if (typeof v === 'string' && v.trim()) dims[String(k).trim().slice(0, 32)] = v.trim().slice(0, 64);
      }
    }
    if (redLines) dims['红线雷区'] = redLines;

    items.push({
      templateName: templateName.slice(0, 80),
      stage,
      category,
      questionList,
      keyPoints,
      ...(acceptedAnswer ? { acceptedAnswer } : {}),
      ...(redLines ? { redLines } : {}),
      ...(Object.keys(dims).length ? { dims } : {}),
    });
  });

  return { items, errors };
}
