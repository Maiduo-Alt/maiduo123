import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Drawer,
  Dropdown,
  Input,
  InputNumber,
  Segmented,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  BranchesOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  HolderOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SendOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { api } from '../api/client';
import {
  StudioRound,
  StudioScriptMeta,
  downloadTextFile,
  parseJsonToStudio,
  parseMarkdownToStudio,
  questionSeqToStudioRounds,
  serializeStudioToJson,
  serializeStudioToMarkdown,
  studioRoundsToQuestionSeq,
} from '../utils/scriptCodec';

export interface ScriptStudioOptions {
  backgrounds: any[];
  products: any[];
  styles: any[];
  scriptCategories: any[];
}

interface ScriptStudioDrawerProps {
  open: boolean;
  script: any | null;
  options: ScriptStudioOptions;
  onClose: () => void;
  onSaved: (updatedId: number) => void;
  onCloned?: (newScriptId: number) => void;
}

type EditorView = 'cards' | 'markdown' | 'json';
type PreviewTab = 'flow' | 'dryrun';

interface DryRunChatItem {
  id: string;
  role: 'buyer' | 'agent' | 'eval' | 'system';
  seq?: number;
  text: string;
  evalResult?: {
    resolved: boolean;
    status: 'resolved' | 'partial' | 'unanswered' | 'risk';
    decisionSource: string;
    reason: string;
    matchedPoints: string[];
    missingPoints: string[];
    riskItems: Array<{ ruleId: string; label: string; penalty: number }>;
    needTransferWarning?: string;
  };
}

const STAGE_OPTIONS = [
  { value: 'opening', label: '开场 (opening)' },
  { value: 'discovery', label: '了解需求 (discovery)' },
  { value: 'clarification', label: '澄清顾虑 (clarification)' },
  { value: 'decision', label: '决策促单 (decision)' },
  { value: 'closing', label: '收尾 (closing)' },
];

export default function ScriptStudioDrawer({
  open,
  script,
  options,
  onClose,
  onSaved,
  onCloned,
}: ScriptStudioDrawerProps) {
  const [view, setView] = useState<EditorView>('cards');
  const [previewTab, setPreviewTab] = useState<PreviewTab>('flow');
  const [saving, setSaving] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [dirty, setDirty] = useState(false);

  // 基础元数据
  const [name, setName] = useState('');
  const [category, setCategory] = useState('培训');
  const [stage, setStage] = useState<'presale' | 'aftersale'>('presale');
  const [status, setStatus] = useState<number>(1);
  const [bgId, setBgId] = useState<number | undefined>(undefined);
  const [styleCode, setStyleCode] = useState<string>('auto');
  const [productIds, setProductIds] = useState<number[]>([]);
  const [rounds, setRounds] = useState<StudioRound[]>([]);
  const [selectedRoundIdx, setSelectedRoundIdx] = useState<number>(0);
  const [expandedAdvanced, setExpandedAdvanced] = useState<Record<number, boolean>>({});

  // 拖拽状态
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  // 文本 / JSON 双视图草稿
  const [markdownDraft, setMarkdownDraft] = useState('');
  const [jsonDraft, setJsonDraft] = useState('');
  const [textError, setTextError] = useState<string | null>(null);

  // 右侧交互试跑（Dry-Run）状态
  const [dryRunRoundIdx, setDryRunRoundIdx] = useState(0);
  const [dryRunMessages, setDryRunMessages] = useState<DryRunChatItem[]>([]);
  const [dryRunInput, setDryRunInput] = useState('');
  const [dryRunTransferred, setDryRunTransferred] = useState(false);
  const [dryRunLoading, setDryRunLoading] = useState(false);

  const selectedBg = useMemo(
    () => (options.backgrounds || []).find((b) => Number(b.id) === Number(bgId)),
    [options.backgrounds, bgId],
  );

  const selectedProduct = useMemo(
    () => (options.products || []).find((p) => productIds.includes(Number(p.id))),
    [options.products, productIds],
  );

  const currentMeta = useMemo<StudioScriptMeta>(
    () => ({
      name,
      category,
      stage,
      bgName: selectedBg?.name || script?.bgName || '',
      bgDescription: selectedBg?.description || script?.bgDescription || '',
      styleCode,
      acceptedAnswer: script?.acceptedAnswer || '',
    }),
    [name, category, stage, selectedBg, script, styleCode],
  );

  // 打开或切换剧本时初始化状态
  useEffect(() => {
    if (!open || !script) return;
    const initStage: 'presale' | 'aftersale' = script.stage === 'aftersale' ? 'aftersale' : 'presale';
    const initRounds = questionSeqToStudioRounds(script.questionSeq || [], initStage);
    setName(script.name || '');
    setCategory(script.category || '培训');
    setStage(initStage);
    setStatus(script.status ?? 1);
    setBgId(script.bgId ? Number(script.bgId) : undefined);
    setStyleCode(script.styleManual && script.styleCode ? script.styleCode : 'auto');
    setProductIds(Array.isArray(script.productIds) ? script.productIds.map(Number) : []);
    setRounds(
      initRounds.length
        ? initRounds
        : [{ seq: 1, question: '', sourceType: 'core', keyPoints: ['有效回应'], riskPhrases: [], stage: initStage }],
    );
    setView('cards');
    setPreviewTab('flow');
    setSelectedRoundIdx(0);
    setExpandedAdvanced({});
    setTextError(null);
    setDirty(false);
    resetDryRunWithRounds(initRounds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, script?.id]);

  const resetDryRunWithRounds = (targetRounds: StudioRound[], startIdx = 0) => {
    const safeIdx = Math.min(Math.max(0, startIdx), Math.max(0, targetRounds.length - 1));
    setDryRunRoundIdx(safeIdx);
    setDryRunInput('');
    setDryRunTransferred(false);
    if (!targetRounds.length || !targetRounds[safeIdx]?.question) {
      setDryRunMessages([{ id: 'empty', role: 'system', text: '请先在左侧填写至少一轮买家提问，再开始试跑。' }]);
      return;
    }
    setDryRunMessages([
      {
        id: `buyer-${safeIdx}-${Date.now()}`,
        role: 'buyer',
        seq: safeIdx + 1,
        text: targetRounds[safeIdx].question,
      },
    ]);
  };

  const updateRounds = (next: StudioRound[]) => {
    const reindexed = next.map((r, idx) => ({ ...r, seq: idx + 1 }));
    setRounds(reindexed);
    setDirty(true);
  };

  const patchRound = (idx: number, patch: Partial<StudioRound>) => {
    const next = rounds.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    updateRounds(next);
  };

  const insertRoundAt = (idx: number, sourceType: 'core' | 'derived' | 'optional' = 'core') => {
    const newRound: StudioRound = {
      seq: idx + 1,
      question: '',
      sourceType,
      keyPoints: ['有效回应'],
      needTransfer: false,
      stage,
      riskPhrases: [],
    };
    const next = [...rounds.slice(0, idx), newRound, ...rounds.slice(idx)];
    updateRounds(next);
    setSelectedRoundIdx(idx);
  };

  const duplicateRound = (idx: number) => {
    const src = rounds[idx];
    if (!src) return;
    const copy: StudioRound = {
      ...src,
      keyPoints: [...src.keyPoints],
      riskPhrases: [...src.riskPhrases],
      triggerConditions: src.triggerConditions ? { ...src.triggerConditions } : undefined,
      raw: undefined,
    };
    const next = [...rounds.slice(0, idx + 1), copy, ...rounds.slice(idx + 1)];
    updateRounds(next);
    setSelectedRoundIdx(idx + 1);
  };

  const removeRound = (idx: number) => {
    if (rounds.length <= 1) {
      message.warning('剧本至少需要保留 1 个提问轮次');
      return;
    }
    const next = rounds.filter((_, i) => i !== idx);
    updateRounds(next);
    setSelectedRoundIdx(Math.max(0, idx - 1));
  };

  const moveRound = (from: number, to: number) => {
    if (to < 0 || to >= rounds.length || from === to) return;
    const next = [...rounds];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    updateRounds(next);
    setSelectedRoundIdx(to);
  };

  /** 在 卡片流 / Markdown / JSON 三种视图之间双向同步。 */
  const switchView = (targetView: EditorView) => {
    if (targetView === view) return;

    // 切出文本视图前先把文本同步回结构化数据
    let syncedMeta = currentMeta;
    let syncedRounds = rounds;
    if (view === 'markdown') {
      const parsed = parseMarkdownToStudio(markdownDraft, currentMeta);
      if (!parsed.rounds.length) {
        setTextError('Markdown 中至少需要包含 1 轮有效提问才能切换视图');
        return;
      }
      syncedMeta = parsed.meta;
      syncedRounds = parsed.rounds;
      applyParsedStudio(parsed.meta, parsed.rounds);
    } else if (view === 'json') {
      try {
        const parsed = parseJsonToStudio(jsonDraft, currentMeta);
        syncedMeta = parsed.meta;
        syncedRounds = parsed.rounds;
        applyParsedStudio(parsed.meta, parsed.rounds);
      } catch (e) {
        setTextError((e as Error).message);
        return;
      }
    }

    setTextError(null);
    if (targetView === 'markdown') {
      setMarkdownDraft(serializeStudioToMarkdown(syncedMeta, syncedRounds));
    } else if (targetView === 'json') {
      setJsonDraft(serializeStudioToJson(syncedMeta, syncedRounds));
    }
    setView(targetView);
  };

  const applyParsedStudio = (meta: StudioScriptMeta, nextRounds: StudioRound[]) => {
    setName(meta.name);
    setCategory(meta.category);
    setStage(meta.stage);
    if (meta.styleCode) setStyleCode(meta.styleCode);
    if (meta.bgName) {
      const matchedBg = (options.backgrounds || []).find((b) => b.name === meta.bgName);
      if (matchedBg) setBgId(Number(matchedBg.id));
    }
    setRounds(nextRounds.map((r, i) => ({ ...r, seq: i + 1 })));
    setDirty(true);
  };

  const getEffectiveStateBeforeSave = (): { meta: StudioScriptMeta; rounds: StudioRound[] } | null => {
    if (view === 'markdown') {
      const parsed = parseMarkdownToStudio(markdownDraft, currentMeta);
      if (!parsed.rounds.length) {
        setTextError('Markdown 中没有解析到有效轮次，请检查格式');
        return null;
      }
      applyParsedStudio(parsed.meta, parsed.rounds);
      return parsed;
    }
    if (view === 'json') {
      try {
        const parsed = parseJsonToStudio(jsonDraft, currentMeta);
        applyParsedStudio(parsed.meta, parsed.rounds);
        return parsed;
      } catch (e) {
        setTextError((e as Error).message);
        return null;
      }
    }
    return { meta: currentMeta, rounds };
  };

  const handleSave = async () => {
    if (!script?.id) return;
    const effective = getEffectiveStateBeforeSave();
    if (!effective) return;

    const trimmedName = String(effective.meta.name || '').trim();
    if (!trimmedName) {
      message.warning('请填写剧本名称');
      return;
    }
    if (!productIds.length) {
      message.warning('请至少关联 1 个商品');
      return;
    }
    const emptyIdx = effective.rounds.findIndex((r) => !String(r.question || '').trim());
    if (emptyIdx >= 0) {
      message.warning(`第 ${emptyIdx + 1} 轮提问内容为空，请补充后再保存`);
      return;
    }

    setSaving(true);
    try {
      const questionSeq = studioRoundsToQuestionSeq(effective.rounds, effective.meta.stage);
      await api(`/scripts/${script.id}`, {
        method: 'PUT',
        body: {
          name: trimmedName,
          category: effective.meta.category || '培训',
          stage: effective.meta.stage,
          status,
          bgId,
          styleCode,
          productIds,
          questionSeq,
        },
      });
      setDirty(false);
      message.success('剧本已保存，新发起的模拟训练将立即生效');
      onSaved(script.id);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleCloneVariant = async (mode: 'copy' | 'variant') => {
    if (!script?.id) return;
    setCloning(true);
    try {
      const res = await api<any>(`/scripts/${script.id}/clone`, {
        method: 'POST',
        body: { mode },
      });
      message.success(mode === 'variant' ? `已生成差异化变体：${res.name}` : `已复制副本：${res.name}`);
      onCloned?.(res.id);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setCloning(false);
    }
  };

  const handleExportCurrent = (format: 'json' | 'markdown') => {
    const effective = getEffectiveStateBeforeSave();
    if (!effective) return;
    const safeName = (effective.meta.name || 'script').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40);
    if (format === 'markdown') {
      const md = serializeStudioToMarkdown(effective.meta, effective.rounds);
      downloadTextFile(`${safeName}.md`, md, 'text/markdown;charset=utf-8');
      message.success('已导出 Markdown 剧本大纲');
    } else {
      const json = serializeStudioToJson(effective.meta, effective.rounds);
      downloadTextFile(`${safeName}.json`, json, 'application/json;charset=utf-8');
      message.success('已导出 JSON 可复用剧本');
    }
  };

  const handleDryRunSend = async () => {
    const text = dryRunInput.trim();
    if (!text) return;
    const activeRound = rounds[dryRunRoundIdx];
    if (!activeRound || !activeRound.question.trim()) {
      message.warning('当前试跑轮次没有提问文案');
      return;
    }

    const questionObj = studioRoundsToQuestionSeq([activeRound], stage)[0];
    setDryRunMessages((prev) => [...prev, { id: `agent-${Date.now()}`, role: 'agent', text }]);
    setDryRunInput('');
    setDryRunLoading(true);
    try {
      const evalResult = await api<any>('/scripts/dry-run', {
        method: 'POST',
        body: {
          question: questionObj,
          reply: text,
          productId: productIds[0],
          productTitle: selectedProduct?.title,
          bgName: currentMeta.bgName,
          transferred: dryRunTransferred,
        },
      });
      setDryRunMessages((prev) => {
        const next: DryRunChatItem[] = [
          ...prev,
          { id: `eval-${Date.now()}`, role: 'eval', seq: dryRunRoundIdx + 1, text: evalResult.reason, evalResult },
        ];
        if (evalResult.resolved) {
          const nextIdx = dryRunRoundIdx + 1;
          if (nextIdx < rounds.length && rounds[nextIdx]?.question?.trim()) {
            next.push({
              id: `buyer-${nextIdx}-${Date.now()}`,
              role: 'buyer',
              seq: nextIdx + 1,
              text: rounds[nextIdx].question,
            });
          } else {
            next.push({
              id: `done-${Date.now()}`,
              role: 'system',
              text: '🎉 全部轮次试跑通过！本剧本可直接用于正式模拟接待训练。',
            });
          }
        }
        return next;
      });
      if (evalResult.resolved && dryRunRoundIdx + 1 < rounds.length) {
        setDryRunRoundIdx(dryRunRoundIdx + 1);
        setDryRunTransferred(false);
      }
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setDryRunLoading(false);
    }
  };

  const handleClose = () => {
    if (saving) return;
    onClose();
  };

  return (
    <Drawer
      open={open}
      onClose={handleClose}
      width="92vw"
      destroyOnClose
      styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' } }}
      title={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Space size={8} wrap>
            <EditOutlined style={{ color: '#1677ff' }} />
            <span>剧本编排工作台</span>
            {script?.scriptNo ? <Tag>{script.scriptNo}</Tag> : null}
            {dirty ? <Tag color="orange">有未保存修改</Tag> : <Tag color="green">已同步</Tag>}
          </Space>
          <Segmented
            value={view}
            onChange={(val) => switchView(val as EditorView)}
            options={[
              { value: 'cards', label: '卡片流编排', icon: <BranchesOutlined /> },
              { value: 'markdown', label: 'Markdown 大纲', icon: <FileTextOutlined /> },
              { value: 'json', label: 'JSON 源码', icon: <CodeOutlined /> },
            ]}
          />
          <Space size={8}>
            <Dropdown
              menu={{
                items: [
                  { key: 'variant', label: '生成差异化变体（自动换背景+改写）' },
                  { key: 'copy', label: '原样复制为新剧本副本' },
                ],
                onClick: ({ key }) => handleCloneVariant(key as 'copy' | 'variant'),
              }}
            >
              <Button icon={<CopyOutlined />} loading={cloning}>
                克隆 / 变体
              </Button>
            </Dropdown>
            <Dropdown
              menu={{
                items: [
                  { key: 'json', label: '导出 JSON 可复用剧本' },
                  { key: 'markdown', label: '导出 Markdown 大纲 (.md)' },
                ],
                onClick: ({ key }) => handleExportCurrent(key as 'json' | 'markdown'),
              }}
            >
              <Button icon={<DownloadOutlined />}>导出</Button>
            </Dropdown>
            <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={handleSave}>
              保存修改
            </Button>
          </Space>
        </div>
      }
    >
      <div className="script-studio-layout">
        {/* 左侧主编排区（卡片流 / Markdown / JSON） */}
        <div className="script-studio-main">
          {/* 基础信息紧凑栏 */}
          <div className="script-studio-meta">
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr auto', gap: 10, marginBottom: 10 }}>
              <div>
                <div className="studio-field-label">剧本名称</div>
                <Input
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="输入剧本名称"
                />
              </div>
              <div>
                <div className="studio-field-label">接待类型</div>
                <Select
                  style={{ width: '100%' }}
                  value={stage}
                  onChange={(v) => {
                    setStage(v);
                    setDirty(true);
                  }}
                  options={[
                    { value: 'presale', label: '售前咨询' },
                    { value: 'aftersale', label: '售后处理' },
                  ]}
                />
              </div>
              <div>
                <div className="studio-field-label">剧本分类</div>
                <Select
                  style={{ width: '100%' }}
                  showSearch
                  value={category}
                  onChange={(v) => {
                    setCategory(v);
                    setDirty(true);
                  }}
                  options={Array.from(
                    new Set([
                      category,
                      '培训',
                      '女装通关包',
                      '身材选码包',
                      '面料洗护包',
                      '女装售后包',
                      ...(options.scriptCategories || []).map((c: any) => c.name),
                    ].filter(Boolean)),
                  ).map((v) => ({ value: v, label: v }))}
                />
              </div>
              <div>
                <div className="studio-field-label">状态</div>
                <Switch
                  checked={status === 1}
                  checkedChildren="启用"
                  unCheckedChildren="停用"
                  onChange={(checked) => {
                    setStatus(checked ? 1 : 0);
                    setDirty(true);
                  }}
                  style={{ marginTop: 4 }}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1.7fr', gap: 10 }}>
              <div>
                <div className="studio-field-label">买家背景人设</div>
                <Select
                  style={{ width: '100%' }}
                  showSearch
                  optionFilterProp="label"
                  value={bgId}
                  onChange={(v) => {
                    setBgId(v);
                    setDirty(true);
                  }}
                  options={(options.backgrounds || []).map((b: any) => ({ value: b.id, label: b.name }))}
                />
              </div>
              <div>
                <div className="studio-field-label">买家沟通风格</div>
                <Select
                  style={{ width: '100%' }}
                  value={styleCode}
                  onChange={(v) => {
                    setStyleCode(v);
                    setDirty(true);
                  }}
                  options={[
                    { value: 'auto', label: '跟随系统占比分配' },
                    ...(options.styles || []).map((s: any) => ({ value: s.code, label: s.name })),
                  ]}
                />
              </div>
              <div>
                <div className="studio-field-label">关联商品</div>
                <Select
                  mode="multiple"
                  maxTagCount="responsive"
                  style={{ width: '100%' }}
                  showSearch
                  optionFilterProp="label"
                  value={productIds}
                  onChange={(v) => {
                    setProductIds(v);
                    setDirty(true);
                  }}
                  options={(options.products || []).map((p: any) => ({
                    value: p.id,
                    label: `[${p.category || '商品'}] ${p.title}`,
                  }))}
                />
              </div>
            </div>
          </div>

          {textError && (
            <Alert
              type="error"
              showIcon
              closable
              onClose={() => setTextError(null)}
              message={textError}
              style={{ marginBottom: 12 }}
            />
          )}

          {/* 视图 1：卡片流编排器（参考 Typebot） */}
          {view === 'cards' && (
            <div className="studio-flow-canvas">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  共 <b>{rounds.length}</b> 轮对话 · 支持拖动卡片左上角手柄调整轮次顺序，右侧可实时预览或直接试跑测试
                </Typography.Text>
                <Space size={6}>
                  <Button size="small" icon={<PlusOutlined />} onClick={() => insertRoundAt(rounds.length, 'core')}>
                    加核心问题
                  </Button>
                  <Button size="small" icon={<PlusOutlined />} onClick={() => insertRoundAt(rounds.length, 'derived')}>
                    加衍生追问
                  </Button>
                  <Button size="small" icon={<PlusOutlined />} onClick={() => insertRoundAt(rounds.length, 'optional')}>
                    加条件触发
                  </Button>
                </Space>
              </div>

              {rounds.map((round, idx) => {
                const isSelected = selectedRoundIdx === idx;
                const isDragOver = dragOverIdx === idx && dragIdx !== null && dragIdx !== idx;
                const advOpen = !!expandedAdvanced[idx];
                return (
                  <div key={`round-wrap-${idx}`}>
                    <div
                      id={`studio-round-card-${idx}`}
                      draggable
                      onDragStart={() => setDragIdx(idx)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragOverIdx !== idx) setDragOverIdx(idx);
                      }}
                      onDragLeave={() => {
                        if (dragOverIdx === idx) setDragOverIdx(null);
                      }}
                      onDrop={() => {
                        if (dragIdx !== null && dragIdx !== idx) moveRound(dragIdx, idx);
                        setDragIdx(null);
                        setDragOverIdx(null);
                      }}
                      onDragEnd={() => {
                        setDragIdx(null);
                        setDragOverIdx(null);
                      }}
                      onClick={() => setSelectedRoundIdx(idx)}
                      className={`studio-round-card ${isSelected ? 'selected' : ''} ${isDragOver ? 'drag-over' : ''}`}
                    >
                      <div className="studio-round-head">
                        <Space size={8} wrap>
                          <Tooltip title="拖动调整顺序">
                            <HolderOutlined style={{ cursor: 'grab', color: '#8c8c8c' }} />
                          </Tooltip>
                          <Tag color={isSelected ? 'blue' : 'default'} style={{ fontWeight: 600, marginRight: 0 }}>
                            第 {idx + 1} 轮
                          </Tag>
                          <Select
                            size="small"
                            value={round.sourceType}
                            style={{ width: 108 }}
                            onChange={(v) => patchRound(idx, { sourceType: v })}
                            options={[
                              { value: 'core', label: '核心问题' },
                              { value: 'derived', label: '衍生追问' },
                              { value: 'optional', label: '条件触发' },
                            ]}
                          />
                          <Tooltip title="开启后，本轮必须引导转接主管/上报升级才算完全处理好">
                            <Space size={4}>
                              <Switch
                                size="small"
                                checked={!!round.needTransfer}
                                onChange={(checked) => patchRound(idx, { needTransfer: checked })}
                              />
                              <span style={{ fontSize: 12, color: round.needTransfer ? '#d46b08' : '#8c8c8c' }}>
                                需转接主管
                              </span>
                            </Space>
                          </Tooltip>
                          {round.riskPhrases.length > 0 && (
                            <Tag color="red" icon={<WarningOutlined />}>
                              红线风控 {round.riskPhrases.length}
                            </Tag>
                          )}
                        </Space>

                        <Space size={2}>
                          <Tooltip title="上移">
                            <Button
                              size="small"
                              type="text"
                              disabled={idx === 0}
                              icon={<ArrowUpOutlined />}
                              onClick={(e) => {
                                e.stopPropagation();
                                moveRound(idx, idx - 1);
                              }}
                            />
                          </Tooltip>
                          <Tooltip title="下移">
                            <Button
                              size="small"
                              type="text"
                              disabled={idx === rounds.length - 1}
                              icon={<ArrowDownOutlined />}
                              onClick={(e) => {
                                e.stopPropagation();
                                moveRound(idx, idx + 1);
                              }}
                            />
                          </Tooltip>
                          <Tooltip title="复制本轮">
                            <Button
                              size="small"
                              type="text"
                              icon={<CopyOutlined />}
                              onClick={(e) => {
                                e.stopPropagation();
                                duplicateRound(idx);
                              }}
                            />
                          </Tooltip>
                          <Tooltip title="删除本轮">
                            <Button
                              size="small"
                              type="text"
                              danger
                              disabled={rounds.length <= 1}
                              icon={<DeleteOutlined />}
                              onClick={(e) => {
                                e.stopPropagation();
                                removeRound(idx);
                              }}
                            />
                          </Tooltip>
                        </Space>
                      </div>

                      <Input.TextArea
                        autoSize={{ minRows: 2, maxRows: 5 }}
                        value={round.question}
                        placeholder="请输入该轮买家的模拟提问文案…"
                        onChange={(e) => patchRound(idx, { question: e.target.value })}
                        style={{ marginBottom: 10 }}
                      />

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <Typography.Text type="secondary" style={{ fontSize: 12, flexShrink: 0 }}>
                          必答要点：
                        </Typography.Text>
                        <Select
                          mode="tags"
                          size="small"
                          style={{ flex: 1, minWidth: 200 }}
                          placeholder="输入关键词按回车添加（如：臀围、尺码、运费险）"
                          value={round.keyPoints}
                          onChange={(vals) => patchRound(idx, { keyPoints: vals })}
                          tokenSeparators={[',', '，', '、', '；', ';']}
                        />
                        <Button
                          size="small"
                          type="link"
                          style={{ padding: '0 4px' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedAdvanced((prev) => ({ ...prev, [idx]: !prev[idx] }));
                          }}
                        >
                          {advOpen ? '收起条件与红线' : '条件与红线设置'}
                        </Button>
                      </div>

                      {advOpen && (
                        <div className="studio-round-advanced">
                          <div style={{ marginBottom: 8 }}>
                            <div className="studio-field-label" style={{ color: '#cf1322' }}>
                              红线禁答词 / 雷区承诺（命中直接告警扣分）
                            </div>
                            <Select
                              mode="tags"
                              size="small"
                              style={{ width: '100%' }}
                              placeholder="例：绝对不缩水、保证肯定能退、剪了吊牌也能退（按回车添加）"
                              value={round.riskPhrases}
                              onChange={(vals) => patchRound(idx, { riskPhrases: vals })}
                              tokenSeparators={[',', '，', '；', ';']}
                            />
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr 1fr auto', gap: 8, alignItems: 'end' }}>
                            <div>
                              <div className="studio-field-label">触发阶段（留空不限）</div>
                              <Select
                                mode="multiple"
                                size="small"
                                style={{ width: '100%' }}
                                placeholder="任意阶段"
                                value={round.triggerConditions?.stages || []}
                                onChange={(vals) =>
                                  patchRound(idx, {
                                    triggerConditions: { ...(round.triggerConditions || {}), stages: vals.length ? vals : undefined },
                                  })
                                }
                                options={STAGE_OPTIONS}
                              />
                            </div>
                            <div>
                              <div className="studio-field-label">最低解决度 %</div>
                              <InputNumber
                                size="small"
                                min={0}
                                max={100}
                                style={{ width: '100%' }}
                                placeholder="不限"
                                value={round.triggerConditions?.minResolutionScore}
                                onChange={(v) =>
                                  patchRound(idx, {
                                    triggerConditions: {
                                      ...(round.triggerConditions || {}),
                                      minResolutionScore: v === null ? undefined : Number(v),
                                    },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <div className="studio-field-label">最低购买意愿</div>
                              <InputNumber
                                size="small"
                                min={0}
                                max={100}
                                style={{ width: '100%' }}
                                placeholder="不限"
                                value={round.triggerConditions?.minPurchaseIntent}
                                onChange={(v) =>
                                  patchRound(idx, {
                                    triggerConditions: {
                                      ...(round.triggerConditions || {}),
                                      minPurchaseIntent: v === null ? undefined : Number(v),
                                    },
                                  })
                                }
                              />
                            </div>
                            <Checkbox
                              checked={!!round.triggerConditions?.requiresOrder}
                              onChange={(e) =>
                                patchRound(idx, {
                                  triggerConditions: {
                                    ...(round.triggerConditions || {}),
                                    requiresOrder: e.target.checked || undefined,
                                  },
                                })
                              }
                            >
                              需已有订单
                            </Checkbox>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 卡片间流程连接线与快捷插入按钮 */}
                    {idx < rounds.length - 1 && (
                      <div className="studio-flow-connector">
                        <div className="studio-flow-line" />
                        <Button
                          size="small"
                          shape="round"
                          type="dashed"
                          icon={<PlusOutlined />}
                          className="studio-insert-btn"
                          onClick={() => insertRoundAt(idx + 1, 'derived')}
                        >
                          插入一轮
                        </Button>
                        <div className="studio-flow-line" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* 视图 2：Markdown 文本大纲批量模式（参考 langwatch/scenario） */}
          {view === 'markdown' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Alert
                type="info"
                showIcon
                message="Markdown 极速编辑模式：像写文档一样批量改词、增删轮次，切回「卡片流」或直接点保存即自动同步"
                description="每轮使用「## 第1轮 [核心/衍生追问/条件触发]」起头，下一行写买家提问，支持「- 要点: 词1, 词2」「- 转接: 是」「- 雷区: 禁答词」「- 触发条件: 解决度>=60」。"
              />
              <Input.TextArea
                value={markdownDraft}
                onChange={(e) => {
                  setMarkdownDraft(e.target.value);
                  setDirty(true);
                  setTextError(null);
                }}
                autoSize={{ minRows: 20, maxRows: 34 }}
                style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13, lineHeight: 1.6 }}
              />
              <Space>
                <Button
                  type="primary"
                  ghost
                  onClick={() => {
                    const parsed = parseMarkdownToStudio(markdownDraft, currentMeta);
                    if (!parsed.rounds.length) {
                      setTextError('未识别到有效轮次，请检查是否包含提问内容');
                      return;
                    }
                    applyParsedStudio(parsed.meta, parsed.rounds);
                    message.success(`已同步 ${parsed.rounds.length} 轮到卡片流`);
                    setView('cards');
                  }}
                >
                  应用到卡片流视图
                </Button>
                <Button
                  onClick={() => {
                    navigator.clipboard?.writeText(markdownDraft);
                    message.success('已复制 Markdown 大纲');
                  }}
                >
                  复制全文
                </Button>
              </Space>
            </div>
          )}

          {/* 视图 3：JSON 结构化剧本源码模式（参考 tau-bench / Typebot） */}
          {view === 'json' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  标准可复用剧本 JSON Schema（version 1.0），可直接跨店铺导入复用
                </Typography.Text>
                <Space size={6}>
                  <Button
                    size="small"
                    onClick={() => {
                      try {
                        setJsonDraft(JSON.stringify(JSON.parse(jsonDraft), null, 2));
                        setTextError(null);
                      } catch (e) {
                        setTextError(`JSON 语法错误：${(e as Error).message}`);
                      }
                    }}
                  >
                    格式化
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      navigator.clipboard?.writeText(jsonDraft);
                      message.success('已复制 JSON');
                    }}
                  >
                    复制 JSON
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    onClick={() => {
                      try {
                        const parsed = parseJsonToStudio(jsonDraft, currentMeta);
                        applyParsedStudio(parsed.meta, parsed.rounds);
                        setTextError(null);
                        message.success(`已同步 ${parsed.rounds.length} 轮到卡片流`);
                        setView('cards');
                      } catch (e) {
                        setTextError((e as Error).message);
                      }
                    }}
                  >
                    应用到卡片流
                  </Button>
                </Space>
              </div>
              <Input.TextArea
                value={jsonDraft}
                onChange={(e) => {
                  setJsonDraft(e.target.value);
                  setDirty(true);
                  setTextError(null);
                }}
                autoSize={{ minRows: 22, maxRows: 36 }}
                style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, lineHeight: 1.55 }}
              />
            </div>
          )}
        </div>

        {/* 右侧实时预览 & 交互试跑沙盒（借鉴 Typebot Live Preview） */}
        <div className="script-studio-preview">
          <div className="studio-preview-header">
            <Segmented
              block
              value={previewTab}
              onChange={(v) => {
                const nextTab = v as PreviewTab;
                setPreviewTab(nextTab);
                if (nextTab === 'dryrun') resetDryRunWithRounds(rounds, 0);
              }}
              options={[
                { value: 'flow', label: '气泡流览' },
                { value: 'dryrun', label: '交互试跑 (Dry-Run)', icon: <PlayCircleOutlined /> },
              ]}
            />
          </div>

          {/* 买家画像卡 */}
          <div className="studio-persona-banner">
            <div style={{ fontWeight: 600, fontSize: 13 }}>
              买家画像：{currentMeta.bgName || '常规买家'}
            </div>
            {currentMeta.bgDescription && (
              <div style={{ fontSize: 12, color: '#595959', marginTop: 2 }}>{currentMeta.bgDescription}</div>
            )}
            {selectedProduct && (
              <div style={{ fontSize: 12, color: '#1677ff', marginTop: 4 }}>
                关联商品：{selectedProduct.title}
              </div>
            )}
          </div>

          {previewTab === 'flow' ? (
            <div className="studio-chat-body">
              {rounds.map((r, idx) => (
                <div
                  key={`bubble-${idx}`}
                  className={`studio-preview-turn ${selectedRoundIdx === idx ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedRoundIdx(idx);
                    const el = document.getElementById(`studio-round-card-${idx}`);
                    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                >
                  <div className="studio-bubble-meta">
                    <span>第 {idx + 1} 轮</span>
                    <Tag
                      color={r.sourceType === 'core' ? 'blue' : r.sourceType === 'derived' ? 'cyan' : 'purple'}
                      style={{ marginRight: 0, fontSize: 11, lineHeight: '16px' }}
                    >
                      {r.sourceType === 'core' ? '核心' : r.sourceType === 'derived' ? '追问' : '条件触发'}
                    </Tag>
                    {r.needTransfer && <Tag color="orange" style={{ marginRight: 0, fontSize: 11 }}>需转接</Tag>}
                  </div>
                  <div className="studio-buyer-bubble">{r.question || '（待填写提问内容）'}</div>
                  <div className="studio-bubble-rubric">
                    {r.keyPoints.filter((k) => k && k !== '有效回应').length > 0 && (
                      <div>
                        <span style={{ color: '#8c8c8c' }}>必答：</span>
                        {r.keyPoints.map((kp) => (
                          <Tag key={kp} color="geekblue" style={{ fontSize: 11, marginBottom: 2 }}>
                            {kp}
                          </Tag>
                        ))}
                      </div>
                    )}
                    {r.riskPhrases.length > 0 && (
                      <div style={{ marginTop: 2 }}>
                        <span style={{ color: '#cf1322' }}>红线：</span>
                        {r.riskPhrases.map((rp) => (
                          <Tag key={rp} color="red" style={{ fontSize: 11, marginBottom: 2 }}>
                            {rp}
                          </Tag>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div
                style={{
                  padding: '8px 12px',
                  borderBottom: '1px solid #f0f0f0',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <Space size={6}>
                  <Typography.Text style={{ fontSize: 12 }}>
                    当前测试：<b>第 {Math.min(dryRunRoundIdx + 1, rounds.length)} / {rounds.length} 轮</b>
                  </Typography.Text>
                  <Select
                    size="small"
                    style={{ width: 92 }}
                    value={dryRunRoundIdx}
                    onChange={(idx) => resetDryRunWithRounds(rounds, idx)}
                    options={rounds.map((_, idx) => ({ value: idx, label: `跳第 ${idx + 1} 轮` }))}
                  />
                </Space>
                <Button size="small" icon={<ReloadOutlined />} onClick={() => resetDryRunWithRounds(rounds, 0)}>
                  重置
                </Button>
              </div>

              <div className="studio-chat-body">
                {dryRunMessages.map((msg) => {
                  if (msg.role === 'system') {
                    return (
                      <div key={msg.id} style={{ textAlign: 'center', fontSize: 12, color: '#52c41a', padding: '8px 0' }}>
                        {msg.text}
                      </div>
                    );
                  }
                  if (msg.role === 'buyer') {
                    return (
                      <div key={msg.id} style={{ marginBottom: 10 }}>
                        <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 3 }}>模拟买家 · 第 {msg.seq} 轮</div>
                        <div className="studio-buyer-bubble">{msg.text}</div>
                      </div>
                    );
                  }
                  if (msg.role === 'agent') {
                    return (
                      <div key={msg.id} style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
                        <div className="studio-agent-bubble">{msg.text}</div>
                      </div>
                    );
                  }
                  const ev = msg.evalResult!;
                  const icon =
                    ev.status === 'resolved' ? (
                      <CheckCircleOutlined style={{ color: '#52c41a' }} />
                    ) : ev.status === 'risk' ? (
                      <CloseCircleOutlined style={{ color: '#ff4d4f' }} />
                    ) : (
                      <ExclamationCircleOutlined style={{ color: '#faad14' }} />
                    );
                  const badgeColor =
                    ev.status === 'resolved' ? 'green' : ev.status === 'risk' ? 'red' : ev.status === 'partial' ? 'orange' : 'volcano';
                  const badgeText =
                    ev.status === 'resolved' ? '判定通过' : ev.status === 'risk' ? '触发红线风控' : ev.status === 'partial' ? '部分覆盖' : '未确认解决';
                  return (
                    <div key={msg.id} className="studio-eval-card">
                      <Space size={6} style={{ marginBottom: 4 }}>
                        {icon}
                        <Tag color={badgeColor} style={{ marginRight: 0 }}>
                          {badgeText}
                        </Tag>
                        <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                          引擎：{ev.decisionSource}
                        </Typography.Text>
                      </Space>
                      <div style={{ fontSize: 12, color: '#262626' }}>{ev.reason}</div>
                      {(ev.matchedPoints.length > 0 || ev.missingPoints.length > 0) && (
                        <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {ev.matchedPoints.map((p) => (
                            <Tag key={`m-${p}`} color="success" style={{ fontSize: 11, marginRight: 0 }}>
                              ✓ {p}
                            </Tag>
                          ))}
                          {ev.missingPoints.map((p) => (
                            <Tag key={`x-${p}`} color="warning" style={{ fontSize: 11, marginRight: 0 }}>
                              待补充：{p}
                            </Tag>
                          ))}
                        </div>
                      )}
                      {ev.needTransferWarning && (
                        <div style={{ marginTop: 4, fontSize: 11, color: '#d46b08' }}>⚠ {ev.needTransferWarning}</div>
                      )}
                    </div>
                  );
                })}
              </div>

              <Divider style={{ margin: 0 }} />
              <div className="studio-dryrun-composer">
                {rounds[dryRunRoundIdx]?.needTransfer && (
                  <div style={{ marginBottom: 6 }}>
                    <Checkbox checked={dryRunTransferred} onChange={(e) => setDryRunTransferred(e.target.checked)}>
                      <span style={{ fontSize: 12, color: '#d46b08' }}>模拟执行「转接主管」动作</span>
                    </Checkbox>
                  </div>
                )}
                <Space.Compact style={{ width: '100%' }}>
                  <Input
                    value={dryRunInput}
                    onChange={(e) => setDryRunInput(e.target.value)}
                    onPressEnter={() => !dryRunLoading && handleDryRunSend()}
                    placeholder="输入客服测试回复，实时验证本轮规则判定…"
                    disabled={dryRunLoading}
                  />
                  <Button
                    type="primary"
                    icon={<SendOutlined />}
                    loading={dryRunLoading}
                    onClick={handleDryRunSend}
                  >
                    试跑
                  </Button>
                </Space.Compact>
              </div>
            </>
          )}
        </div>
      </div>
    </Drawer>
  );
}
