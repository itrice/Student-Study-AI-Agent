<script lang="ts">
  type SubjectKind = "chinese" | "math" | "english";

  interface Props {
    kind: SubjectKind;
    label: string;
    name: string;
    summary: string;
    progress: number;
    href: string;
  }

  let { kind, label, name, summary, progress, href }: Props = $props();
</script>

<article class={`subject-card subject-card-${kind}`}>
  <div class="subject-card-head">
    <span class={`subject-tag subject-tag-${kind}`}>{label}</span>
    <span class="subject-icon" aria-hidden="true">
      {#if kind === "chinese"}
        <svg viewBox="0 0 24 24">
          <path d="M6 4h9l3 3v13H6z" />
          <path d="M9 10h6M9 14h4" />
        </svg>
      {:else if kind === "math"}
        <svg viewBox="0 0 24 24">
          <path d="M5 5h14v14H5z" />
          <path d="M8 9h3M9.5 7.5v3M13 9h3M8 15h3M13 14l3 3M16 14l-3 3" />
        </svg>
      {:else}
        <svg viewBox="0 0 24 24">
          <path d="M4 6h9M8 4v2.2M11 6.2c-.3 4-3 7-7 8.2" />
          <path d="m12 20 4-9 4 9M13.5 17h5" />
        </svg>
      {/if}
    </span>
  </div>
  <h2>{name}</h2>
  <p>{summary}</p>
  <div
    class="progress-track"
    role="meter"
    aria-label={`${name}学习进度`}
    aria-valuemin="0"
    aria-valuemax="100"
    aria-valuenow={progress}
  >
    <i style={`width: ${progress}%`}></i>
  </div>
  <div class="subject-card-foot">
    <span>本周进度 {progress}%</span>
    <a {href} aria-label={`进入${name}练习`}>
      查看安排
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="m7.5 4.5 5 5.5-5 5.5" />
      </svg>
    </a>
  </div>
</article>
