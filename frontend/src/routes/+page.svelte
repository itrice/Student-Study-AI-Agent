<script lang="ts">
  import StudyIllustration from "../lib/components/StudyIllustration.svelte";
  import SubjectCard from "../lib/components/SubjectCard.svelte";

  const weekDays = [
    { label: "一", done: true },
    { label: "二", done: true },
    { label: "三", done: true },
    { label: "四", done: true },
    { label: "五", done: false, today: true },
    { label: "六", done: false },
    { label: "日", done: false }
  ];
</script>

<svelte:head>
  <title>学习中心 · 子鱼学习AI</title>
  <meta
    name="description"
    content="学生今日学习、学科进度和本周完成情况。"
  />
</svelte:head>

<div class="home-page">
  <section class="home-intro" aria-labelledby="home-title">
    <div>
      <p class="eyebrow">今天也慢慢来</p>
      <h1 id="home-title">把每一步，<br />学得踏实一点。</h1>
    </div>
    <p class="intro-note">
      先完成今天的小任务，再去看看这一周留下的进步。
    </p>
  </section>

  <section class="today-card" aria-labelledby="today-title">
    <div class="today-copy">
      <div class="today-heading">
        <span class="soft-badge">今日学习</span>
        <span class="today-time">约 18 分钟</span>
      </div>
      <h2 id="today-title">语文字词 <span>+</span> 数学口算</h2>
      <p>
        先认一认今天的词语，再做一组慢一点、准一点的口算。
        不抢时间，把会做的题做对就好。
      </p>
      <div class="today-actions">
        <a class="primary-button" href="/practice">
          开始今日练习
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m7.5 4.5 5 5.5-5 5.5" />
          </svg>
        </a>
        <span>2 个小任务</span>
      </div>
    </div>
    <div class="today-art">
      <StudyIllustration />
    </div>
  </section>

  <section class="subject-section" aria-labelledby="subjects-title">
    <div class="section-heading">
      <div>
        <p class="eyebrow">学科安排</p>
        <h2 id="subjects-title">今天练什么</h2>
      </div>
      <p>按自己的节奏完成，不需要一次做很多。</p>
    </div>

    <div class="subject-grid">
      <SubjectCard
        kind="chinese"
        label="语文"
        name="语文字词"
        summary="词语积累 · 朗读与理解"
        progress={68}
        href="/chinese"
      />
      <SubjectCard
        kind="math"
        label="数学"
        name="数学口算"
        summary="口算速度 · 竖式准确率"
        progress={52}
        href="/practice"
      />
      <SubjectCard
        kind="english"
        label="英语"
        name="英语单词"
        summary="单词复习 · 听写巩固"
        progress={74}
        href="/practice"
      />
    </div>
  </section>

  <section class="week-card" aria-labelledby="week-title">
    <div class="week-copy">
      <p class="eyebrow">坚持记录</p>
      <h2 id="week-title">本周完成 <strong>4</strong> 天</h2>
      <p>已经走过一小半，保持现在的节奏。</p>
    </div>
    <div class="week-progress">
      <div class="week-days" aria-label="本周完成情况">
        {#each weekDays as day}
          <span
            class:done={day.done}
            class:today={day.today}
            aria-label={`星期${day.label}${day.done ? "已完成" : day.today ? "今天" : "未完成"}`}
          >
            {day.done ? "✓" : day.label}
          </span>
        {/each}
      </div>
      <div class="week-track" role="meter" aria-label="本周学习进度" aria-valuemin="0" aria-valuemax="7" aria-valuenow="4">
        <i></i>
      </div>
      <span class="week-value">4 / 7 天</span>
    </div>
  </section>
</div>
