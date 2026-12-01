<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "../../lib/api";
  import { legacySettingsUrl } from "../../lib/legacy";

  type ReviewStatus = "active" | "mastered";
  type ViewMode = "new" | "review";
  type PageKind = "dictation" | "list" | "result";

  interface VocabSettings {
    textbooks: {
      chinese: number | null;
    };
  }

  interface WordItem {
    itemId: number | null;
    termId: number;
    term: string;
    word?: string;
    pinyin: string | null;
    kind: "char" | "word" | null;
    listType: string | null;
    unitId: number | null;
    unitName: string | null;
    lessonId: number | null;
    lessonName: string | null;
  }

  interface TrainingPlan {
    subject: "chinese";
    textbookId: number;
    textbookName: string;
    totalWords: number;
    remainingNewWords: number;
    durationDays: number | null;
    daysRemaining: number | null;
    recommendedDays: number;
    todayNewCount: number;
    todayNewWords: WordItem[];
    dueReviewCount: number;
    activeReviewCount: number;
    masteredReviewCount: number;
  }

  interface PageInfo {
    page: number;
    pageSize: number;
    total: number;
    hasNext: boolean;
  }

  interface ItemsResponse {
    items: WordItem[];
    total: number;
    page: number;
    pageSize: number;
    hasNext: boolean;
  }

  interface DictationItem extends WordItem {
    itemId: number;
    occurrenceId: number | null;
    prompt: string;
    answer: string;
    detail: string;
    meaning: string;
  }

  interface GradingItem extends DictationItem {
    correct: boolean | null;
  }

  let loading = $state(true);
  let busy = $state(false);
  let configurationIssue = $state("");
  let actionMessage = $state("");
  let plan = $state<TrainingPlan | null>(null);
  let settings = $state<VocabSettings | null>(null);
  let pageSize = $state(10);
  let mode = $state<ViewMode>("new");
  let reviewStatus = $state<ReviewStatus>("active");
  let todayPage = $state(1);
  let reviewPage = $state(1);
  let itemsByStatus = $state<Record<ReviewStatus, WordItem[]>>({
    active: [],
    mastered: []
  });
  let pagesByStatus = $state<Record<ReviewStatus, PageInfo>>({
    active: { page: 1, pageSize: 10, total: 0, hasNext: false },
    mastered: { page: 1, pageSize: 10, total: 0, hasNext: false }
  });
  let phase = $state<PageKind>("list");
  let dictationSource = $state<"new" | "review">("new");
  let grading = $state<GradingItem[]>([]);
  let gradingIndex = $state(0);
  let answerVisible = $state(false);
  let resultMessage = $state("");
  let requestId = 0;

  let todayWords = $derived(plan?.todayNewWords || []);
  let todayPageCount = $derived(
    Math.max(1, Math.ceil(todayWords.length / pageSize))
  );
  let visibleTodayWords = $derived(
    todayWords.slice((todayPage - 1) * pageSize, todayPage * pageSize)
  );
  let currentItems = $derived(itemsByStatus[reviewStatus]);
  let currentPageInfo = $derived(pagesByStatus[reviewStatus]);
  let currentGrading = $derived(grading[gradingIndex]);
  let markedCount = $derived(
    grading.filter((entry) => entry.correct !== null).length
  );
  let parentSettingsLink = $derived(legacySettingsUrl("vocab-chinese"));

  function kindLabel(item: WordItem): string {
    if (item.kind === "char") return "字";
    if (item.kind === "word" || item.listType === "词语") return "词语";
    return item.listType || "字词";
  }

  function speak(text: string) {
    if (!text || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = 0.86;
    window.speechSynthesis.speak(utterance);
  }

  async function loadChinesReviewItems() {
    if (!plan) return;
    const loadStatus = async (status: ReviewStatus) => {
      const requestedPage = status === reviewStatus ? reviewPage : 1;
      const params = new URLSearchParams({
        subject: "chinese",
        status,
        scope: "textbook",
        includeUnstarted: "true",
        page: String(requestedPage),
        pageSize: String(pageSize)
      });
      return api<ItemsResponse>(`/vocab/items?${params.toString()}`);
    };
    const [active, mastered] = await Promise.all([
      loadStatus("active"),
      loadStatus("mastered")
    ]);
    itemsByStatus = {
      active: active.items,
      mastered: mastered.items
    };
    pagesByStatus = {
      active: {
        page: active.page,
        pageSize: active.pageSize,
        total: active.total,
        hasNext: active.hasNext
      },
      mastered: {
        page: mastered.page,
        pageSize: mastered.pageSize,
        total: mastered.total,
        hasNext: mastered.hasNext
      }
    };
    if (reviewStatus === "active") reviewPage = active.page;
    else reviewPage = mastered.page;
  }

  async function loadPage() {
    const currentRequest = ++requestId;
    loading = true;
    configurationIssue = "";
    actionMessage = "";
    plan = null;
    itemsByStatus = { active: [], mastered: [] };
    try {
      settings = await api<VocabSettings>("/vocab/settings");
      const textbookId = settings.textbooks.chinese;
      if (!textbookId) {
        configurationIssue =
          "家长还没有在旧版“系统配置 → 语文字词”中选择语文教材。";
        return;
      }
      try {
        const nextPlan = await api<TrainingPlan>(
          `/vocab/training-plan?subject=chinese&textbookId=${textbookId}`
        );
        if (currentRequest !== requestId) return;
        plan = nextPlan;
      } catch (error) {
        if (currentRequest !== requestId) return;
        const status = (error as Error & { status?: number }).status;
        configurationIssue =
          status === 404
            ? "当前语文教材已失效，请家长重新选择。"
            : "语文训练计划暂时无法加载。";
        return;
      }
      if (!plan.totalWords) {
        configurationIssue = "当前语文教材还没有字词，请家长重新选择教材。";
        return;
      }
      if (!plan.durationDays) {
        configurationIssue =
          "家长还没有设置语文训练完成天数，请前往旧版系统配置。";
        return;
      }
      todayPage = 1;
      reviewPage = 1;
      await loadChinesReviewItems();
    } catch (error) {
      if (currentRequest === requestId) {
        configurationIssue =
          error instanceof Error ? error.message : "字词训练营加载失败。";
      }
    } finally {
      if (currentRequest === requestId) loading = false;
    }
  }

  async function switchReviewStatus(status: ReviewStatus) {
    if (busy || status === reviewStatus) return;
    reviewStatus = status;
    reviewPage = 1;
    busy = true;
    try {
      await loadChinesReviewItems();
    } catch (error) {
      actionMessage =
        error instanceof Error ? error.message : "复习列表加载失败。";
    } finally {
      busy = false;
    }
  }

  async function moveReviewPage(direction: -1 | 1) {
    const info = pagesByStatus[reviewStatus];
    const nextPage = info.page + direction;
    const pageCount = Math.max(1, Math.ceil(info.total / info.pageSize));
    if (nextPage < 1 || nextPage > pageCount || busy) return;
    reviewPage = nextPage;
    busy = true;
    try {
      await loadChinesReviewItems();
    } catch (error) {
      actionMessage =
        error instanceof Error ? error.message : "复习列表加载失败。";
    } finally {
      busy = false;
    }
  }

  async function startDictation(source: "new" | "review") {
    if (busy || !plan) return;
    busy = true;
    actionMessage = "";
    try {
      const params = new URLSearchParams({
        subject: "chinese",
        scope: source
      });
      if (source === "review") {
        params.set("status", reviewStatus);
      }
      const data = await api<{ items: DictationItem[] }>(
        `/vocab/dictation?${params.toString()}`
      );
      if (!data.items.length) {
        actionMessage =
          source === "new" ? "今天没有安排新字词。" : "暂无需要复习的字词。";
        return;
      }
      dictationSource = source;
      grading = data.items.map((item) => ({ ...item, correct: null }));
      gradingIndex = 0;
      answerVisible = false;
      resultMessage = "";
      phase = "dictation";
    } catch (error) {
      actionMessage =
        error instanceof Error ? error.message : "听写队列加载失败。";
    } finally {
      busy = false;
    }
  }

  function markCurrent(correct: boolean) {
    const current = currentGrading;
    if (!current) return;
    current.correct = correct;
    answerVisible = true;
  }

  function moveDictation(direction: -1 | 1) {
    const next = gradingIndex + direction;
    if (next < 0 || next >= grading.length) return;
    gradingIndex = next;
    answerVisible = false;
  }

  async function submitDictation() {
    if (busy) return;
    const reviews = grading
      .filter((entry) => entry.correct !== null)
      .map((entry) => ({
        itemId: entry.itemId,
        result: entry.correct ? "correct" : "incorrect"
      }));
    if (!reviews.length) {
      actionMessage = "请至少标记一个字词。";
      return;
    }
    busy = true;
    try {
      for (let index = 0; index < reviews.length; index += 200) {
        await api("/vocab/reviews", {
          method: "POST",
          body: JSON.stringify({ reviews: reviews.slice(index, index + 200) })
        });
      }
      const correctCount = reviews.filter(
        (entry) => entry.result === "correct"
      ).length;
      resultMessage = `已提交 ${reviews.length} 个：正确 ${correctCount} 个，错误 ${
        reviews.length - correctCount
      } 个。`;
      phase = "result";
      await loadPage();
    } catch (error) {
      actionMessage =
        error instanceof Error ? error.message : "听写结果提交失败。";
    } finally {
      busy = false;
    }
  }

  function returnToList() {
    phase = "list";
    mode = dictationSource === "review" ? "review" : "new";
    actionMessage = "";
    grading = [];
  }

  onMount(() => {
    const media = window.matchMedia("(max-width: 620px)");
    const updatePageSize = () => {
      const nextSize = media.matches ? 6 : 10;
      if (nextSize === pageSize) return;
      pageSize = nextSize;
      todayPage = 1;
      reviewPage = 1;
      if (plan) {
        loadChinesReviewItems().catch(() => undefined);
      }
    };
    updatePageSize();
    media.addEventListener("change", updatePageSize);
    loadPage();
    return () => media.removeEventListener("change", updatePageSize);
  });
</script>

<svelte:head>
  <title>字词训练营 · 学习中心</title>
  <meta
    name="description"
    content="语文今日新字词、复习和逐条听写。"
  />
</svelte:head>

<section class="chinese-page" aria-labelledby="chinese-title">
  <header class="training-heading">
    <div>
      <p class="eyebrow">语文</p>
      <h1 id="chinese-title">字词训练营</h1>
    </div>
    {#if plan}
      <div class="plan-summary" aria-label="训练计划摘要">
        <strong>{plan.textbookName}</strong>
        <span>已学 {plan.totalWords - plan.remainingNewWords}/{plan.totalWords}</span>
        <span>剩余 {plan.daysRemaining ?? 0} 天</span>
      </div>
    {/if}
  </header>

  {#if loading}
    <div class="training-message" aria-live="polite">正在加载字词训练营…</div>
  {:else if configurationIssue}
    <div class="training-message configuration-message">
      <span class="message-mark" aria-hidden="true">!</span>
      <h2>请家长先完成设置</h2>
      <p>{configurationIssue}</p>
      {#if parentSettingsLink}
        <a class="primary-button" href={parentSettingsLink}>
          去旧版系统配置
        </a>
      {:else}
        <p class="config-fallback">
          请联系家长打开旧版“系统配置 → 语文字词”完成设置。
        </p>
      {/if}
    </div>
  {:else if phase === "list" && plan}
    <div class="training-tabs" role="tablist" aria-label="字词训练内容">
      <button
        type="button"
        role="tab"
        aria-selected={mode === "new"}
        class:active={mode === "new"}
        onclick={() => (mode = "new")}
      >
        今日新字词
        <span>{plan.todayNewCount}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === "review"}
        class:active={mode === "review"}
        onclick={() => (mode = "review")}
      >
        复习已学字词
        <span>{pagesByStatus.active.total + pagesByStatus.mastered.total}</span>
      </button>
    </div>

    <div class="training-panel">
      {#if mode === "new"}
        <div class="panel-toolbar">
          <div>
            <h2>今天的新字词</h2>
            <p>按计划完成本批次，刷新后不会追加。</p>
          </div>
          <button
            class="primary-button compact-action"
            type="button"
            disabled={busy || plan.todayNewCount === 0}
            onclick={() => startDictation("new")}
          >
            开始听写
          </button>
        </div>
        {#if visibleTodayWords.length}
          <div class="word-grid">
            {#each visibleTodayWords as item}
              <article class="word-chip">
                <span class="word-kind">{kindLabel(item)}</span>
                <strong>{item.term}</strong>
                <span>{item.pinyin || "暂无拼音"}</span>
                <button
                  class="speak-button"
                  type="button"
                  aria-label={`朗读 ${item.term}`}
                  onclick={() => speak(item.term)}
                >
                  朗读
                </button>
              </article>
            {/each}
          </div>
        {:else}
          <p class="inline-empty">今天的新字词已完成。</p>
        {/if}
        <div class="word-pager">
          <button
            class="secondary-button compact-action"
            type="button"
            disabled={todayPage <= 1}
            onclick={() => (todayPage -= 1)}
          >
            上一页
          </button>
          <span>
            第 {todayPage} / {todayPageCount} 页 · 共 {todayWords.length} 个
          </span>
          <button
            class="secondary-button compact-action"
            type="button"
            disabled={todayPage >= todayPageCount}
            onclick={() => (todayPage += 1)}
          >
            下一页
          </button>
        </div>
      {:else}
        <div class="panel-toolbar review-toolbar">
          <div class="status-tabs" role="group" aria-label="掌握状态">
            <button
              type="button"
              class:active={reviewStatus === "active"}
              aria-pressed={reviewStatus === "active"}
              onclick={() => switchReviewStatus("active")}
            >
              未掌握 <span>{pagesByStatus.active.total}</span>
            </button>
            <button
              type="button"
              class:active={reviewStatus === "mastered"}
              aria-pressed={reviewStatus === "mastered"}
              onclick={() => switchReviewStatus("mastered")}
            >
              已掌握 <span>{pagesByStatus.mastered.total}</span>
            </button>
          </div>
          <button
            class="primary-button compact-action"
            type="button"
            disabled={
              busy ||
              pagesByStatus[reviewStatus].total === 0 ||
              (reviewStatus === "active" && plan.activeReviewCount === 0)
            }
            onclick={() => startDictation("review")}
          >
            开始复习
          </button>
        </div>
        {#if currentItems.length}
          <div class="word-grid review-word-grid">
            {#each currentItems as item}
              <article class="word-chip">
                <span class="word-kind">{kindLabel(item)}</span>
                <strong>{item.term}</strong>
                <span>{item.pinyin || "暂无拼音"}</span>
                <button
                  class="speak-button"
                  type="button"
                  aria-label={`朗读 ${item.term}`}
                  onclick={() => speak(item.term)}
                >
                  朗读
                </button>
              </article>
            {/each}
          </div>
        {:else}
          <p class="inline-empty">
            {reviewStatus === "active" ? "暂无未掌握字词" : "暂无已掌握字词"}
          </p>
        {/if}
        <div class="word-pager">
          <button
            class="secondary-button compact-action"
            type="button"
            disabled={busy || currentPageInfo.page <= 1}
            onclick={() => moveReviewPage(-1)}
          >
            上一页
          </button>
          <span>
            第 {currentPageInfo.page} /
            {Math.max(1, Math.ceil(currentPageInfo.total / pageSize))}
            页 · 共 {currentPageInfo.total} 个
          </span>
          <button
            class="secondary-button compact-action"
            type="button"
            disabled={busy || !currentPageInfo.hasNext}
            onclick={() => moveReviewPage(1)}
          >
            下一页
          </button>
        </div>
      {/if}
    </div>
  {:else if phase === "dictation" && currentGrading}
    <div class="dictation-card">
      <div class="dictation-progress">
        <span>{dictationSource === "new" ? "今日新字词" : "复习已学字词"}</span>
        <strong>{gradingIndex + 1} / {grading.length}</strong>
      </div>
      <div class="dictation-prompt">
        <span>{kindLabel(currentGrading)}</span>
        <p>{currentGrading.prompt}</p>
        {#if answerVisible}
          <strong class="dictation-answer">{currentGrading.answer}</strong>
          <small>{currentGrading.meaning}</small>
        {:else}
          <button
            class="text-action"
            type="button"
            onclick={() => (answerVisible = true)}
          >
            核对答案
          </button>
        {/if}
      </div>
      <div class="dictation-marks" aria-label="标记当前字词">
        <button
          type="button"
          class:active={currentGrading.correct === true}
          onclick={() => markCurrent(true)}
        >
          对
        </button>
        <button
          type="button"
          class:active={currentGrading.correct === false}
          onclick={() => markCurrent(false)}
        >
          错
        </button>
      </div>
      <div class="dictation-nav">
        <button
          class="secondary-button compact-action"
          type="button"
          disabled={gradingIndex === 0}
          onclick={() => moveDictation(-1)}
        >
          上一个
        </button>
        <span>已标记 {markedCount} / {grading.length}</span>
        <button
          class="secondary-button compact-action"
          type="button"
          disabled={gradingIndex >= grading.length - 1}
          onclick={() => moveDictation(1)}
        >
          下一个
        </button>
      </div>
      <div class="dictation-submit">
        <button
          class="primary-button"
          type="button"
          disabled={busy || markedCount === 0}
          onclick={submitDictation}
        >
          {busy ? "提交中…" : "提交已标记结果"}
        </button>
      </div>
    </div>
  {:else if phase === "result"}
    <div class="training-message result-message">
      <span class="message-mark success" aria-hidden="true">✓</span>
      <h2>本批次已完成</h2>
      <p>{resultMessage}</p>
      <button class="primary-button" type="button" onclick={returnToList}>
        返回字词训练营
      </button>
    </div>
  {/if}

  {#if actionMessage}
    <p class="training-action-message" role="status">{actionMessage}</p>
  {/if}
</section>

<style>
  .chinese-page {
    display: flex;
    width: min(100%, 1040px);
    height: calc(100dvh - 112px);
    min-height: 540px;
    flex-direction: column;
    gap: 14px;
    overflow: hidden;
    margin: 0 auto;
  }

  .training-heading {
    display: flex;
    flex: none;
    align-items: end;
    justify-content: space-between;
    gap: 24px;
  }

  .training-heading h1 {
    margin: 0;
    font-size: clamp(2rem, 4vw, 3.2rem);
    font-weight: 550;
    letter-spacing: -0.045em;
    line-height: 1.1;
  }

  .plan-summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    color: var(--ink-soft);
    font-size: 0.82rem;
  }

  .plan-summary strong,
  .plan-summary span {
    padding: 5px 9px;
    border-radius: 8px;
    background: rgba(238, 242, 247, 0.72);
  }

  .plan-summary strong {
    color: var(--chinese);
  }

  .training-tabs {
    display: grid;
    flex: none;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    padding: 4px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: rgba(247, 240, 225, 0.72);
  }

  .training-tabs button,
  .status-tabs button {
    min-height: 42px;
    border: 0;
    border-radius: 8px;
    color: var(--ink-soft);
    background: transparent;
    cursor: pointer;
    font-weight: 700;
  }

  .training-tabs button.active,
  .status-tabs button.active {
    color: var(--ink);
    background: #fffdf7;
    box-shadow: 0 2px 8px rgba(61, 57, 45, 0.06);
  }

  .training-tabs span,
  .status-tabs span {
    margin-left: 5px;
    color: var(--chinese);
  }

  .training-panel,
  .dictation-card,
  .training-message {
    display: flex;
    min-height: 0;
    flex: 1;
    flex-direction: column;
    padding: 20px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--card);
    box-shadow: var(--shadow);
  }

  .panel-toolbar {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding-bottom: 12px;
  }

  .panel-toolbar h2 {
    margin: 0;
    font-size: 1.16rem;
  }

  .panel-toolbar p {
    margin: 2px 0 0;
    color: var(--ink-soft);
    font-size: 0.82rem;
  }

  .status-tabs {
    display: flex;
    gap: 4px;
    padding: 3px;
    border-radius: 9px;
    background: var(--chinese-pale);
  }

  .status-tabs button {
    min-height: 38px;
    padding: 0 12px;
  }

  .compact-action {
    min-height: 42px;
    padding: 0 15px;
    font-size: 0.88rem;
  }

  .word-grid {
    display: grid;
    min-height: 0;
    flex: 1;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-content: start;
    gap: 8px;
    overflow: hidden;
  }

  .word-chip {
    position: relative;
    display: grid;
    min-height: 62px;
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-rows: auto auto;
    align-items: center;
    gap: 2px 10px;
    padding: 9px 11px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: rgba(255, 253, 247, 0.8);
  }

  .word-chip strong {
    grid-column: 2;
    grid-row: 1;
    overflow: hidden;
    font-size: 1.14rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .word-chip > span:not(.word-kind) {
    grid-column: 2;
    overflow: hidden;
    color: var(--ink-soft);
    font-size: 0.8rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .word-kind {
    display: grid;
    grid-row: 1 / span 2;
    min-width: 34px;
    min-height: 34px;
    place-items: center;
    border-radius: 8px;
    color: #657b94;
    background: var(--chinese-pale);
    font-size: 0.74rem;
    font-weight: 800;
  }

  .speak-button {
    grid-column: 3;
    grid-row: 1 / span 2;
    min-width: 38px;
    min-height: 38px;
    border: 1px solid var(--line);
    border-radius: 8px;
    color: var(--ink-soft);
    background: transparent;
    cursor: pointer;
    font-size: 0.72rem;
  }

  .word-pager,
  .dictation-nav {
    display: grid;
    flex: none;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 12px;
    padding-top: 10px;
  }

  .word-pager span,
  .dictation-nav span {
    color: var(--ink-soft);
    font-size: 0.78rem;
    text-align: center;
  }

  .inline-empty {
    display: grid;
    flex: 1;
    place-items: center;
    margin: 0;
    color: var(--ink-soft);
  }

  .dictation-card {
    justify-content: center;
    gap: 14px;
  }

  .dictation-progress {
    display: flex;
    justify-content: space-between;
    color: var(--ink-soft);
    font-size: 0.82rem;
  }

  .dictation-prompt {
    display: grid;
    min-height: 190px;
    place-items: center;
    align-content: center;
    gap: 8px;
    padding: 24px;
    border-radius: 10px;
    background: var(--chinese-pale);
    text-align: center;
  }

  .dictation-prompt > span {
    color: var(--chinese);
    font-size: 0.8rem;
    font-weight: 800;
  }

  .dictation-prompt p {
    margin: 0;
    font-size: clamp(2rem, 6vw, 4rem);
    letter-spacing: 0.04em;
  }

  .dictation-answer {
    font-size: 1.8rem;
  }

  .dictation-prompt small {
    color: var(--ink-soft);
  }

  .text-action {
    min-height: 36px;
    border: 0;
    color: var(--chinese);
    background: transparent;
    cursor: pointer;
    font-weight: 700;
  }

  .dictation-marks {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .dictation-marks button {
    min-height: 44px;
    border: 1px solid var(--line);
    border-radius: 8px;
    color: var(--ink-soft);
    background: #fffdf7;
    cursor: pointer;
    font-weight: 800;
  }

  .dictation-marks button:first-child.active {
    border-color: var(--success);
    color: var(--success);
    background: var(--success-pale);
  }

  .dictation-marks button:last-child.active {
    border-color: var(--error);
    color: var(--error);
    background: #fff1ed;
  }

  .dictation-submit {
    display: flex;
    justify-content: flex-end;
  }

  .training-message {
    align-items: center;
    justify-content: center;
    text-align: center;
  }

  .training-message h2 {
    margin: 10px 0 0;
  }

  .training-message p {
    max-width: 520px;
    margin: 8px 0 18px;
    color: var(--ink-soft);
  }

  .message-mark {
    display: grid;
    width: 42px;
    height: 42px;
    place-items: center;
    border-radius: 50%;
    color: #8c7030;
    background: #faf2dc;
    font-weight: 900;
  }

  .message-mark.success {
    color: var(--success);
    background: var(--success-pale);
  }

  .config-fallback {
    margin-bottom: 0 !important;
  }

  .training-action-message {
    flex: none;
    margin: 0;
    padding: 8px 12px;
    border-radius: 8px;
    color: #8c7030;
    background: #faf2dc;
    font-size: 0.82rem;
    text-align: center;
  }

  :global(.site-shell.is-chinese main) {
    padding: 20px 0 8px;
  }

  :global(.site-shell.is-chinese .site-footer) {
    display: none;
  }

  @media (max-width: 900px) {
    .chinese-page {
      height: calc(100dvh - 104px);
    }

    .word-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (max-width: 620px) {
    .chinese-page {
      height: calc(100dvh - 184px);
      min-height: 0;
      gap: 10px;
    }

    :global(.site-shell.is-chinese main) {
      padding: 14px 0 84px;
    }

    .training-heading {
      align-items: start;
      gap: 10px;
    }

    .training-heading h1 {
      font-size: 1.9rem;
    }

    .plan-summary {
      max-width: 180px;
      gap: 4px;
      font-size: 0.7rem;
    }

    .plan-summary strong {
      width: 100%;
      overflow: hidden;
      text-align: right;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .training-tabs button,
    .status-tabs button {
      min-height: 40px;
      font-size: 0.8rem;
    }

    .training-panel,
    .dictation-card,
    .training-message {
      padding: 12px;
    }

    .panel-toolbar {
      align-items: start;
      gap: 8px;
    }

    .panel-toolbar h2 {
      font-size: 1rem;
    }

    .panel-toolbar p {
      display: none;
    }

    .compact-action {
      min-height: 40px;
      padding: 0 10px;
      font-size: 0.78rem;
    }

    .word-grid {
      gap: 6px;
    }

    .word-chip {
      min-height: 56px;
      grid-template-columns: 30px minmax(0, 1fr) auto;
      padding: 7px 8px;
    }

    .word-chip strong {
      grid-column: 2;
      grid-row: 1;
      font-size: 1rem;
    }

    .word-kind {
      display: grid;
      grid-column: 1;
      grid-row: 1 / span 2;
      min-width: 28px;
      min-height: 28px;
      padding: 0 3px;
      font-size: 0.66rem;
    }

    .word-chip > span:not(.word-kind) {
      grid-column: 2;
      grid-row: 2;
    }

    .speak-button {
      grid-column: 3;
      grid-row: 1 / span 2;
      min-width: 34px;
      min-height: 34px;
    }

    .word-pager,
    .dictation-nav {
      gap: 6px;
    }

    .word-pager span,
    .dictation-nav span {
      font-size: 0.68rem;
    }

    .dictation-prompt {
      min-height: 158px;
      padding: 16px;
    }

    .dictation-prompt p {
      font-size: clamp(1.7rem, 10vw, 2.8rem);
    }
  }
</style>
