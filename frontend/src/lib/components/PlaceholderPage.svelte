<script lang="ts">
  interface Props {
    eyebrow: string;
    title: string;
    description: string;
  }

  let { eyebrow, title, description }: Props = $props();
</script>

<section class="placeholder-page">
  <div class="placeholder-paper" aria-hidden="true">
    <span></span>
    <span></span>
    <span></span>
  </div>
  <p class="eyebrow">{eyebrow}</p>
  <h1>{title}</h1>
  <p class="placeholder-copy">{description}</p>
  <a class="secondary-button" href="/">返回首页</a>
</section>
