export interface QaDedupCandidate {
  id: number;
  templateName: string;
  question: string;
  questionList: string[];
  keyPoints: string[][];
  acceptedAnswer?: string | null;
  stage: 'presale' | 'aftersale';
  category: string;
  dims?: Record<string, string>;
  builtin?: boolean;
  scriptCount?: number;
  updatedAt?: string;
}

export type DuplicateLevel = 'exact' | 'high' | 'similar';

export interface QaDuplicateGroup {
  groupId: string;
  level: DuplicateLevel;
  similarity: number;
  reason: string;
  recommendedKeepId: number;
  items: Array<{
    id: number;
    templateName: string;
    question: string;
    stage: 'presale' | 'aftersale';
    category: string;
    roundCount: number;
    scriptCount: number;
    builtin: boolean;
    hasAcceptedAnswer: boolean;
    updatedAt?: string;
  }>;
}

export interface QaIntraDuplicateItem {
  id: number;
  templateName: string;
  category: string;
  originalCount: number;
  cleanedCount: number;
  removedQuestions: string[];
  cleanedQuestionList: string[];
  cleanedKeyPoints: string[][];
}

export interface QaDedupReport {
  totalContents: number;
  duplicateGroupCount: number;
  removableCount: number;
  intraDuplicateCount: number;
  groups: QaDuplicateGroup[];
  intraDuplicates: QaIntraDuplicateItem[];
}

function normalizeNameForDedup(name: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[（(](?:副本|复制|变体|备份|copy|\d+)[)）]$/iu, '')
    .replace(/#\d+$/u, '')
    .replace(/[\s\-_—－:：、，,。！？?!]+/gu, '');
}

function normalizeQuestionText(q: string): string {
  return String(q || '')
    .trim()
    .toLowerCase()
    .replace(/[\s，,。！？?、：:；;“”"'（）()【】\[\]~～啊呀呢嘛哦哈啦吧]+/gu, '');
}

function normalizeTopicName(name: string): string {
  return String(name || '')
    .trim()
    .replace(/^(?:女装咨询|女装售后|女装专项|售前|售后|咨询|申请)[-－—：:\s]*/u, '')
    .replace(/[\s\-_—－:：、，,。！？?!]+/gu, '');
}

function extractBigrams(text: string): Set<string> {
  const clean = normalizeQuestionText(text).replace(/[的了吗是在有这那款件个请问能否可以]/gu, '');
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i += 1) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

function effectiveQuestions(item: QaDedupCandidate): string[] {
  if (Array.isArray(item.questionList) && item.questionList.length) {
    return item.questionList.map((q) => String(q || '').trim()).filter(Boolean);
  }
  return String(item.question || '')
    .split(/[；;\n]/u)
    .map((q) => q.trim())
    .filter(Boolean);
}

/** 高精度单句重复判定（仅在字面极度接近或明确同义复读时返回 true，绝不误伤不同子问题）。 */
function isStrictDuplicateSentence(a: string, b: string): boolean {
  const na = normalizeQuestionText(a);
  const nb = normalizeQuestionText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (jaccard(extractBigrams(na), extractBigrams(nb)) >= 0.58) return true;
  // 极少数明确的同义复读对
  const synonymPairs: Array<[RegExp, RegExp]> = [
    [/实物颜色和图片一样|颜色和图片一样/u, /会不会有色差|色差明显吗|色差大吗/u],
    [/选哪个码合适|拍哪个码/u, /帮我推荐一个码数|推荐.*尺码/u],
  ];
  for (const [r1, r2] of synonymPairs) {
    if ((r1.test(na) && r2.test(nb)) || (r2.test(na) && r1.test(nb))) return true;
  }
  return false;
}

function comparePair(
  a: QaDedupCandidate,
  b: QaDedupCandidate,
  aQs: string[],
  bQs: string[],
  aBigrams: Set<string>,
  bBigrams: Set<string>,
  aNameBigrams: Set<string>,
  bNameBigrams: Set<string>,
): { level: DuplicateLevel; similarity: number; reason: string } | null {
  const normNameA = normalizeNameForDedup(a.templateName);
  const normNameB = normalizeNameForDedup(b.templateName);
  if (normNameA && normNameA === normNameB) {
    return { level: 'exact', similarity: 1, reason: '模板名称完全重复' };
  }

  const normSeqA = aQs.map(normalizeQuestionText).filter(Boolean).sort().join('|');
  const normSeqB = bQs.map(normalizeQuestionText).filter(Boolean).sort().join('|');
  if (normSeqA && normSeqA === normSeqB) {
    return { level: 'exact', similarity: 1, reason: '提问内容完全一致' };
  }

  // 跨阶段（售前 vs 售后）除非完全重名或同文，否则不视为重复，避免误删售后场景
  if (a.stage !== b.stage) return null;

  let matchedQs = 0;
  const usedB = new Set<number>();
  for (const qa of aQs) {
    for (let j = 0; j < bQs.length; j += 1) {
      if (usedB.has(j)) continue;
      if (isStrictDuplicateSentence(qa, bQs[j])) {
        matchedQs += 1;
        usedB.add(j);
        break;
      }
    }
  }
  const minLen = Math.max(1, Math.min(aQs.length, bQs.length));
  const questionOverlap = matchedQs / minLen;
  const textSim = jaccard(aBigrams, bBigrams);
  const nameSim = jaccard(aNameBigrams, bNameBigrams);
  const combinedSim = Math.min(1, Math.max(textSim, questionOverlap * 0.75 + nameSim * 0.25));

  if (textSim >= 0.7 || (questionOverlap >= 0.8 && textSim >= 0.4)) {
    return {
      level: 'exact',
      similarity: Number(combinedSim.toFixed(2)),
      reason: `提问内容几乎完全一致（相似度 ${Math.round(combinedSim * 100)}%）`,
    };
  }

  if (textSim >= 0.4 || (questionOverlap >= 0.5 && textSim >= 0.25)) {
    return {
      level: 'high',
      similarity: Number(combinedSim.toFixed(2)),
      reason:
        matchedQs > 0
          ? `包含 ${matchedQs} 条几乎相同问句，综合相似度 ${Math.round(combinedSim * 100)}%`
          : `提问文本高度相似（相似度 ${Math.round(combinedSim * 100)}%）`,
    };
  }

  if (textSim >= 0.26 || (nameSim >= 0.55 && textSim >= 0.14)) {
    return {
      level: 'similar',
      similarity: Number(combinedSim.toFixed(2)),
      reason:
        nameSim >= 0.55
          ? `主题名称与内容高度重叠（相似度 ${Math.round(combinedSim * 100)}%）`
          : `问句主题重叠度较高（相似度 ${Math.round(combinedSim * 100)}%）`,
    };
  }

  return null;
}

function scoreKeepPriority(item: QaDedupCandidate, qs: string[]): number {
  let score = 0;
  // 优先保留已被剧本引用的条目，减少迁移成本
  score += Math.min(50, Number(item.scriptCount || 0) * 10);
  // 优先保留女装专项精细题库
  if (item.category === '女装专项') score += 25;
  // 优先保留轮次完整、有要点、有标准答复、有红线提示的条目
  score += Math.min(15, qs.length * 3);
  const meaningfulKps = (item.keyPoints || [])
    .flat()
    .filter((k) => k && k !== '有效回应').length;
  score += Math.min(12, meaningfulKps * 2);
  if (item.acceptedAnswer && item.acceptedAnswer.trim().length >= 8) score += 8;
  if (item.dims?.['红线雷区']) score += 6;
  if (item.builtin) score += 4;
  return score;
}

const LEVEL_RANK: Record<DuplicateLevel, number> = { exact: 3, high: 2, similar: 1 };

/**
 * 扫描全量问题库，按完全重复 / 高度重复 / 主题重叠进行高精度分组（锚点聚类，避免传递链误合并），
 * 并给出智能保留建议与条目内重复句检测。
 */
export function analyzeQaDuplicates(
  candidates: QaDedupCandidate[],
  minLevel: DuplicateLevel = 'similar',
): QaDedupReport {
  const list = candidates || [];
  const minRank = LEVEL_RANK[minLevel] || 1;
  const qsList = list.map(effectiveQuestions);
  const textBigrams = qsList.map((qs) => extractBigrams(qs.join('')));
  const nameBigrams = list.map((item) => extractBigrams(normalizeTopicName(item.templateName)));

  // 按保留优先级从高到低遍历，每个未归组条目作为锚点，仅吸收与锚点直接匹配的条目，杜绝误链式聚成大团
  const order = list
    .map((_, i) => i)
    .sort((a, b) => scoreKeepPriority(list[b], qsList[b]) - scoreKeepPriority(list[a], qsList[a]) || list[a].id - list[b].id);

  const assigned = new Set<number>();
  const groups: QaDuplicateGroup[] = [];

  for (const anchorIdx of order) {
    if (assigned.has(anchorIdx)) continue;
    const members: number[] = [anchorIdx];
    let bestMatch: { level: DuplicateLevel; similarity: number; reason: string } | null = null;

    for (const otherIdx of order) {
      if (otherIdx === anchorIdx || assigned.has(otherIdx)) continue;
      const match = comparePair(
        list[anchorIdx],
        list[otherIdx],
        qsList[anchorIdx],
        qsList[otherIdx],
        textBigrams[anchorIdx],
        textBigrams[otherIdx],
        nameBigrams[anchorIdx],
        nameBigrams[otherIdx],
      );
      if (!match || LEVEL_RANK[match.level] < minRank) continue;
      members.push(otherIdx);
      if (
        !bestMatch ||
        LEVEL_RANK[match.level] > LEVEL_RANK[bestMatch.level] ||
        (LEVEL_RANK[match.level] === LEVEL_RANK[bestMatch.level] && match.similarity > bestMatch.similarity)
      ) {
        bestMatch = match;
      }
    }

    if (members.length < 2 || !bestMatch) continue;
    members.forEach((m) => assigned.add(m));

    const recommendedKeepId = list[anchorIdx].id;
    groups.push({
      groupId: `dup-${recommendedKeepId}`,
      level: bestMatch.level,
      similarity: bestMatch.similarity,
      reason: bestMatch.reason,
      recommendedKeepId,
      items: members.map((idx) => {
        const item = list[idx];
        return {
          id: item.id,
          templateName: item.templateName,
          question: item.question || qsList[idx].join('；'),
          stage: item.stage === 'aftersale' ? 'aftersale' : 'presale',
          category: item.category || '通用',
          roundCount: qsList[idx].length,
          scriptCount: Number(item.scriptCount || 0),
          builtin: !!item.builtin,
          hasAcceptedAnswer: !!(item.acceptedAnswer && item.acceptedAnswer.trim()),
          updatedAt: item.updatedAt,
        };
      }),
    });
  }

  groups.sort(
    (a, b) =>
      LEVEL_RANK[b.level] - LEVEL_RANK[a.level] ||
      b.similarity - a.similarity ||
      b.items.length - a.items.length,
  );

  // 同时检测单条问题库内部是否存在重复/同义问句
  const intraDuplicates: QaIntraDuplicateItem[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const qs = qsList[i];
    if (qs.length < 2) continue;
    const kps = Array.isArray(item.keyPoints) ? item.keyPoints : [];
    const cleanedQuestionList: string[] = [];
    const cleanedKeyPoints: string[][] = [];
    const removedQuestions: string[] = [];

    for (let k = 0; k < qs.length; k += 1) {
      const q = qs[k];
      if (cleanedQuestionList.some((prev) => isStrictDuplicateSentence(prev, q))) {
        removedQuestions.push(q);
      } else {
        cleanedQuestionList.push(q);
        cleanedKeyPoints.push(Array.isArray(kps[k]) && kps[k].length ? kps[k] : ['有效回应']);
      }
    }

    if (removedQuestions.length > 0 && cleanedQuestionList.length >= 1) {
      intraDuplicates.push({
        id: item.id,
        templateName: item.templateName,
        category: item.category || '通用',
        originalCount: qs.length,
        cleanedCount: cleanedQuestionList.length,
        removedQuestions,
        cleanedQuestionList,
        cleanedKeyPoints,
      });
    }
  }

  const removableCount = groups.reduce((sum, g) => sum + Math.max(0, g.items.length - 1), 0);
  return {
    totalContents: list.length,
    duplicateGroupCount: groups.length,
    removableCount,
    intraDuplicateCount: intraDuplicates.length,
    groups,
    intraDuplicates,
  };
}
