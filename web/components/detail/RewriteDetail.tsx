"use client";
import { authenticatedFetch } from "@/lib/authenticatedFetch";


import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { DetailShell, TextBtn, DetailCommon } from "./_shell";
import { VideoTextSettings, VideoTextSettingsHandle } from "./VideoTextSettings";
import { RewriteReviewPanel, RewriteReview } from "./RewriteReviewPanel";
import { RewriteDomainSettings, RewriteSkillInfo } from './RewriteDomainSettings';
import { StockCoverSettings, StockCoverSettingsHandle } from './StockCoverSettings';

interface RewriteData {
  candidates: string[];
  candidate_lengths?: number[];
  source_length?: number;
  complete?: boolean;
  chosen: number | null;
  final_text?: string | null;
  imported_final_script?: boolean;
  content_category?: string;
  compliance?: ComplianceReport;
  hook?: string;
  hook_strategy?: string;
  hook_text?: string;
  body_text?: string;
  tail_text?: string;
  locked_tail_text?: string;
  book_title?: string;
  book_title_source?: string;
  paragraphs?: string[];
  cover_title?: string;
  cover_subtitle?: string;
  cover_confirmed?: boolean;
  cover_suggestion?: { title: string; subtitle: string };
  source_text?: string;
  source_formatted?: string;
  rewrite_review?: RewriteReview;
  final_similarity?: RewriteReview;
  manual_draft?: { index: number; text: string };
  rewrite_skill?: RewriteSkillInfo;
}

interface ComplianceIssue {
  level: "high" | "medium" | "low";
  category: string;
  text: string;
  reason: string;
  suggestion: string;
}

interface ComplianceReport {
  status: "pass" | "warning" | "blocked";
  issues: ComplianceIssue[];
  semantic_complete?: boolean;
}

const LEGACY_STYLE_NAMES = ["A · 痛点共鸣", "B · 故事叙述", "C · 知识科普"];
const LEGACY_STYLE_HINTS = [
  "直接切入问题，强化情绪共鸣",
  "通过人物和场景增强代入感",
  "突出观点、方法和信息密度",
];

function textLength(text: string) {
  return Array.from(text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')).length;
}

export function RewriteDetail({ stage, task, taskId, onRerun }: DetailCommon) {
  const [data, setData] = useState<RewriteData | null>(null);
  const [loadedOutput, setLoadedOutput] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<string[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [activeIssue, setActiveIssue] = useState<number | null>(null);
  const videoTextRef = useRef<VideoTextSettingsHandle | null>(null);
  const coverRef = useRef<StockCoverSettingsHandle | null>(null);
  const draftRefs = useRef<Array<HTMLTextAreaElement | null>>([]);

  const artifactRevision = stage?.status === 'processing' ? 'processing' : stage?.updated_at;
  useEffect(() => {
    if (!stage?.output_ref) return;
    const output = stage.output_ref;
    let active = true;
    authenticatedFetch(`/api/signed-url?path=${encodeURIComponent(output)}`)
      .then(r => r.json()).then(({ signedUrl }) => fetch(signedUrl))
      .then(r => r.json())
      .then((d: RewriteData) => {
        if (!active) return;
        setData(d);
        setLoadedOutput(output);
        const initial = [...(d.candidates || [])];
        if (d.final_text && d.chosen != null) initial[d.chosen] = d.final_text;
        if (d.manual_draft && initial[d.manual_draft.index] != null) initial[d.manual_draft.index] = d.manual_draft.text;
        setDrafts(initial);
        if (d.chosen != null) setSelected(d.chosen);
        else setSelected(d.candidates?.length === 1 ? 0 : null);
      })
      .catch(() => { if (active) setErr("改写稿加载失败，请刷新后重试"); });
    return () => { active = false; };
  }, [stage?.output_ref, artifactRevision]);

  const confirm = async () => {
    if (selected == null || !stage?.output_ref || stage.output_ref !== loadedOutput) return;
    const finalText = drafts[selected]?.trim();
    if (!finalText) {
      setErr("最终文案不能为空");
      return;
    }
    const isHistory = task.content_category === "social_science";
    setBusy(true);
    setErr(null);
    try {
      const titles = videoTextRef.current?.reviewValues(isHistory);
      const cover = coverRef.current?.reviewValues();
      if (!titles || !cover) throw new Error('请检查封面和画面文字后再确认。');
      const { data: confirmed, error } = await supabase.rpc("confirm_rewrite_with_cover", {
        p_stage_id: stage.id,
        p_chosen_index: selected,
        p_final_text: finalText,
        p_expected_rewrite_ref: stage.output_ref,
        p_video_text: titles.text,
        p_expected_video_text: titles.previous,
        p_cover_path: cover.path,
        p_expected_cover_path: cover.previous,
      });
      if (error || !confirmed) throw new Error(error?.message || "改写确认未生效，请刷新后重试");
      if (titles.text) videoTextRef.current?.markConfirmed(titles.text);
      coverRef.current?.markConfirmed(cover.path);
    } catch (error) {
      setErr(error instanceof Error ? error.message : '改写确认失败，请重试');
    } finally { setBusy(false); }
  };

  const isReadyScript = stage?.params.input_mode === 'ready_script';
  const isReview = stage?.status === "needs_review";
  const isDone = stage?.status === "done";
  const report = data?.compliance;
  const activeText = (isDone ? data?.final_text : drafts[selected ?? 0]) || drafts[selected ?? 0] || "";
  const activeLength = textLength(activeText);
  const legacyLockEdited = Boolean(data?.locked_tail_text != null && activeText && (
    (data.hook_text && !activeText.startsWith(data.hook_text))
    || (data.locked_tail_text && !activeText.endsWith(data.locked_tail_text))
  ));
  const minimumLength = data?.rewrite_review?.min_chars ?? (data?.source_text ? Math.ceil(textLength(data.source_text) * 0.85) : 0);
  const maximumLength = data?.rewrite_review?.max_chars;
  const lengthTooShort = minimumLength > 0 && (activeLength < minimumLength || (maximumLength != null && activeLength > maximumLength));
  const estimatedSeconds = Math.max(1, Math.round(activeLength / 3.5));

  const jumpToIssue = (issue: ComplianceIssue, issueIndex: number) => {
    const draftIndex = selected ?? 0;
    setSelected(draftIndex);
    setActiveIssue(issueIndex);
    setErr(null);
    window.setTimeout(() => {
      const field = draftRefs.current[draftIndex];
      const source = drafts[draftIndex] || "";
      const start = issue.text ? source.indexOf(issue.text) : -1;
      if (!field || start < 0) {
        setErr("当前改写稿中已不再出现该风险片段，请确认替代表达是否符合原意。" );
        return;
      }
      field.focus();
      field.setSelectionRange(start, start + issue.text.length);
      field.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 0);
  };
  const actions = isReview ? (
    <TextBtn variant="primary" onClick={confirm} disabled={busy || selected == null || !stage.output_ref || stage.output_ref !== loadedOutput}>
      {busy ? "提交中…" : "确认改写稿与封面 →"}
    </TextBtn>
  ) : isDone ? (
    <TextBtn disabled={busy} onClick={() => {
      if (!window.confirm('返回修改文稿后需要重新提交匹配的配音，并重新检查下游画面。是否继续？')) return;
      setBusy(true);
      void Promise.resolve(supabase.rpc('reopen_confirmed_rewrite', { p_stage_id: stage!.id }))
        .then(({ error }) => { if (error) setErr(error.message); })
        .catch(() => setErr('返回修改失败，请刷新后重试'))
        .finally(() => setBusy(false));
    }}>返回修改文稿</TextBtn>
  ) : undefined;

  return (
    <DetailShell title={isReadyScript ? '已导入成稿' : '改写'} stage={stage} onRerun={isReadyScript && isDone ? undefined : onRerun} actions={actions}>
      {stage?.params.input_mode === 'ready_script' && <p role="status">本任务直接使用已确认成稿，没有调用二创模型。配音和画面均以此稿为准。</p>}
      {stage?.params.input_mode !== 'ready_script' && task.narration_mode !== 'dual_dialogue' && <RewriteDomainSettings taskId={taskId} stage={stage} applied={data?.rewrite_skill} />}
      <VideoTextSettings ref={videoTextRef} taskId={taskId} disabled={busy} historyCover={task.content_category === 'social_science'} legacyTitle={data?.cover_confirmed ? data.cover_title : undefined} legacySubtitle={data?.cover_confirmed ? data.cover_subtitle : undefined}
        suggestedTitle={data?.cover_suggestion?.title} suggestedSubtitle={data?.cover_suggestion?.subtitle} bookTitle={data?.book_title} />
      <StockCoverSettings ref={coverRef} taskId={taskId} review={isReview} disabled={busy} />
      {isReview && data?.cover_suggestion && (!data.cover_suggestion.title || !data.cover_suggestion.subtitle) && <p role="status">封面建议有未识别的项目，请根据稿件核对或补填。</p>}
      {err && <p role="alert" style={{ fontSize: 12, color: "var(--status-failed)", marginTop: 8 }}>{err}</p>}
      {(isReview || isDone) && data && (
        <>
          <section className="rewrite-summary-grid" aria-label="改写稿摘要">
            <div><span>原文长度</span><strong>{data.source_length ?? "—"} 字</strong><small>清洗后输入文本</small></div>
            <div><span>当前稿件</span><strong>{activeLength} 字</strong><small>{data.complete ? "全文已返回，仍需核对信息" : "确认前检查全文"}</small></div>
            <div><span>预计口播</span><strong>{Math.floor(estimatedSeconds / 60)}:{String(estimatedSeconds % 60).padStart(2, "0")}</strong><small>按当前文案估算</small></div>
            <div><span>合规状态</span><strong>{data.imported_final_script ? '用户确认稿' : report?.status === "blocked" ? "需要修改" : report?.status === "warning" ? "建议复核" : report?.status === "pass" ? "已通过" : "待检查"}</strong><small>{data.imported_final_script ? '未运行二创或自动改写检查' : report?.issues?.length ? `${report.issues.length} 项建议` : "未发现风险项"}</small></div>
          </section>
          {data.rewrite_review && <RewriteReviewPanel report={{ ...data.rewrite_review, ...(isDone ? data.final_similarity : {}) }} source={data.source_formatted || data.source_text || ''} text={activeText} evaluatedText={isDone && data.final_similarity ? data.final_text || '' : data.candidates[selected ?? 0] || ''} />}
          {isReview && legacyLockEdited && <p role="status" className="rewrite-review-warning">开头钩子或原转化结尾已被人工修改。系统不再阻断提交，请确认语义、事实和转化表达后继续。</p>}
          {isReview && lengthTooShort && <p role="alert">当前稿件 {activeLength} 字，目标 {minimumLength}{maximumLength != null ? `–${maximumLength}` : ' 字以上'}。请核对是否遗漏信息；若确认可用，可直接人工确认继续。</p>}
          {data.hook && <section className="rewrite-hook-panel" aria-label="开头钩子"><div><span>开头钩子</span><strong>{data.hook}</strong></div><small>{data.hook_strategy === "preserved" ? "原文锁定钩子" : data.hook_strategy === "contrast" ? "反差钩子" : data.hook_strategy === "suspense" ? "悬念钩子" : "反常识钩子"}</small></section>}

          {(data.hook_text || data.body_text || data.tail_text) && <section className="rewrite-lock-status" aria-label="改写结构" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8, margin: "12px 0", padding: 12, border: "1px solid var(--border)", borderRadius: "var(--radius-md)", background: "var(--bg-hover)" }}>
            <div><span style={{ display: "block", color: "var(--text-secondary)", fontSize: 11 }}>开头</span><strong>已锁定</strong><small style={{ display: "block" }}>{data.hook_text ? `${textLength(data.hook_text)} 字` : ""}</small></div>
            <div><span style={{ display: "block", color: "var(--text-secondary)", fontSize: 11 }}>中段</span><strong>{data.rewrite_review?.reuse_target_applies === false ? '保留结构精修' : '深度重写'}</strong><small style={{ display: "block" }}>{data.body_text ? `${textLength(data.body_text)} 字` : ""}</small></div>
            <div><span style={{ display: "block", color: "var(--text-secondary)", fontSize: 11 }}>结尾</span><strong>{data.locked_tail_text ? '原转化结尾 · 可人工改写' : data.rewrite_review ? '按语义重写' : '原版本'}</strong><small style={{ display: "block" }}>{data.tail_text ? `${textLength(data.tail_text)} 字` : ""}</small></div>
            <div><span style={{ display: "block", color: "var(--text-secondary)", fontSize: 11 }}>书名</span><strong>{data.book_title ? "随文案确认" : "未识别"}</strong></div>
          </section>}
          <div className="rewrite-workspace">
          <aside className="rewrite-advice" aria-label="合规检查建议">
          {report && (
            <section style={{
              marginBottom: 16,
              padding: "12px 14px",
              border: `1px solid ${report.status === "blocked" ? "#fecaca" : report.status === "warning" ? "#fde68a" : "#bbf7d0"}`,
              borderRadius: "var(--radius-md)",
              background: report.status === "blocked" ? "#fff5f5" : report.status === "warning" ? "#fffbeb" : "#f0fdf4",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: report.issues.length ? 10 : 0 }}>
                <strong style={{ fontSize: 12 }}>
                  {report.status === "blocked" ? "合规检查：需要修改" : report.status === "warning" ? "合规检查：建议复核" : "合规检查：通过"}
                </strong>
                <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                  {report.issues.length ? `${report.issues.length} 项` : "未发现风险项"}
                </span>
              </div>
              {report.issues.map((issue, index) => (
                <div
                  key={`${issue.category}-${issue.text}-${index}`}
                  role={issue.text ? "button" : undefined}
                  tabIndex={issue.text ? 0 : undefined}
                  onClick={() => issue.text && jumpToIssue(issue, index)}
                  onKeyDown={event => {
                    if (issue.text && (event.key === "Enter" || event.key === " ")) jumpToIssue(issue, index);
                  }}
                  style={{
                    padding: "10px 8px",
                    borderTop: index ? "1px solid rgba(0,0,0,0.08)" : "none",
                    fontSize: 12,
                    lineHeight: 1.6,
                    cursor: issue.text ? "pointer" : "default",
                    background: activeIssue === index ? "rgba(37, 99, 235, 0.08)" : "transparent",
                    borderRadius: "var(--radius-sm)",
                  }}
                >
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                    <strong>{index + 1}. {issue.level === "high" ? "高风险" : issue.level === "medium" ? "需复核" : "提醒"} · {issue.category}</strong>
                    {issue.text && <span style={{ color: "var(--status-failed)" }}>“{issue.text}”</span>}
                    {issue.text && <span className={`issue-location ${drafts[selected ?? 0]?.includes(issue.text) ? "is-found" : "is-removed"}`}>{drafts[selected ?? 0]?.includes(issue.text) ? "稿件中已定位" : "改写后已移除"}</span>}
                  </div>
                  <div style={{ color: "var(--text-secondary)" }}>{issue.reason}</div>
                  <div>{issue.suggestion}</div>
                </div>
              ))}
            </section>
          )}
          </aside>

          <div className="rewrite-drafts">

          {data.candidates.map((original, i) => {
            const isSelected = selected === i;
            const text = drafts[i] ?? original;
            const length = textLength(text);
            const estimatedSeconds = Math.max(1, Math.round(length / 3.5));
            const isSingleDraft = data.candidates.length === 1;
            const styleName = data.imported_final_script ? '导入的确认稿' : isSingleDraft ? (data.rewrite_review ? "深度二创稿" : "改写稿") : (LEGACY_STYLE_NAMES[i] ?? `候选 ${i + 1}`);
            const styleHint = isSingleDraft
              ? (data.imported_final_script ? '原样进入配音与画面流程' : data.rewrite_review ? "开头逐字保留，正文重构，结尾按语义改写" : "请核对原文信息与当前表达")
              : LEGACY_STYLE_HINTS[i];
            return (
              <section
                key={i}
                onClick={() => isReview && setSelected(i)}
                style={{
                  marginBottom: 12,
                  borderRadius: "var(--radius-lg)",
                  border: `1px solid ${isSelected ? "var(--border-focus)" : "var(--border)"}`,
                  borderLeft: isSelected ? "3px solid var(--border-focus)" : "1px solid var(--border)",
                  background: isSelected ? "#f0f5ff" : "var(--bg-page)",
                  cursor: isReview ? "pointer" : "default",
                  overflow: "hidden",
                }}
              >
                <header style={{ padding: "10px 14px 8px", display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 12 }}>{styleName}</strong>
                  <span style={{ fontSize: 11, color: "var(--text-disabled)" }}>{styleHint}</span>
                  <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--text-secondary)" }}>
                    {length} 字 · 预计 {Math.floor(estimatedSeconds / 60)}:{String(estimatedSeconds % 60).padStart(2, "0")}
                  </span>
                </header>

                {isReview && isSelected ? (
                  <>
                  {report?.issues.some(issue => issue.text) && <div className="rewrite-marker-strip" aria-label="问题定位">
                    <div className="marker-strip-heading"><strong>问题定位</strong><span>编号与左侧建议一致，点击可跳到稿件中的对应位置</span></div>
                    <div className="marker-list">{report.issues.filter(issue => issue.text).map((issue, issueIndex) => {
                      const position = text.indexOf(issue.text);
                      const found = position >= 0;
                      return <button key={`${issue.text}-${issueIndex}`} type="button" className={found ? "is-found" : "is-removed"} onClick={event => { event.stopPropagation(); jumpToIssue(issue, report.issues.indexOf(issue)); }} title={found ? `位于正文约 ${Math.round(position / Math.max(text.length, 1) * 100)}% 处` : "该词已不在当前稿件中"}><b>{report.issues.indexOf(issue) + 1}</b><span>{issue.text}</span><small>{found ? `${Math.round(position / Math.max(text.length, 1) * 100)}%` : "已移除"}</small></button>;
                    })}</div>
                  </div>}
                  <textarea
                    className="rewrite-editor"
                    ref={element => { draftRefs.current[i] = element; }}
                    value={text}
                    onClick={e => e.stopPropagation()}
                    onChange={e => setDrafts(prev => prev.map((item, idx) => idx === i ? e.target.value : item))}
                    aria-label={`${styleName}完整文案`}
                    style={{
                      display: "block", width: "calc(100% - 28px)",
                      margin: "0 14px 14px", padding: 12, resize: "vertical",
                      boxSizing: "border-box",
                      border: "1px solid var(--border-focus)", borderRadius: "var(--radius-md)",
                      font: "inherit", fontSize: 13, lineHeight: 1.8,
                      color: "var(--text-primary)", background: "var(--bg-surface)",
                    }}
                  />
                  </>
                ) : (
                  <pre className="rewrite-preview" style={{
                    margin: "0 14px 14px", padding: 12, overflowY: "auto",
                    whiteSpace: "pre-wrap", fontFamily: "var(--font)", fontSize: 13,
                    lineHeight: 1.8, color: "var(--text-primary)", background: "var(--bg-hover)",
                    borderRadius: "var(--radius-md)",
                  }}>
                    {isDone && data.chosen === i && data.final_text ? data.final_text : text}
                  </pre>
                )}
              </section>
            );
          })}
          </div>
          </div>

        </>
      )}
    </DetailShell>
  );
}
