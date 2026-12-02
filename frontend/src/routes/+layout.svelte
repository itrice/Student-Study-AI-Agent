<script lang="ts">
  import "../app.css";
  import { onMount } from "svelte";
  import { browser } from "$app/env";
  import { page } from "$app/state";
  import type { Snippet } from "svelte";

  let { children }: { children: Snippet } = $props();

  const navItems = [
    { href: "/", label: "首页", icon: "home" },
    { href: "/practice", label: "练习", icon: "practice" },
    { href: "/mistakes", label: "错题", icon: "mistakes" },
    { href: "/profile", label: "我的", icon: "profile" }
  ] as const;

  let pathname = $derived(page.url.pathname);

  function isActive(href: string) {
    return href === "/" ? pathname === "/" : pathname.startsWith(href);
  }

  onMount(() => {
    if (
      browser &&
      import.meta.env.PROD &&
      "serviceWorker" in navigator
    ) {
      navigator.serviceWorker
        .register("/service-worker.js", { scope: "/" })
        .catch(() => undefined);
    }
  });
</script>

<svelte:head>
  <meta name="theme-color" content="#FFFBF0" />
</svelte:head>

<div class="site-shell" class:is-chinese={pathname === "/chinese"}>
  <header class="topbar">
    <a class="brand" href="/" aria-label="学习中心首页">
      <span class="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none">
          <path d="M6 9.5c3.2-2.2 6.5-2.2 10 0v14c-3.5-2.2-6.8-2.2-10 0v-14Z" />
          <path d="M16 9.5c3.5-2.2 6.8-2.2 10 0v14c-3.2-2.2-6.5-2.2-10 0v-14Z" />
          <path d="M11 14.5c1.6-.7 3-.5 4.2.2M11 18c1.6-.7 3-.5 4.2.2M17 14.7c1.2-.7 2.6-.9 4.2-.2M17 18.2c1.2-.7 2.6-.9 4.2-.2" />
        </svg>
      </span>
      <span>学习中心</span>
    </a>

    <nav class="desktop-nav" aria-label="主要导航">
      {#each navItems as item}
        <a
          href={item.href}
          class:active={isActive(item.href)}
          aria-current={isActive(item.href) ? "page" : undefined}
        >
          {item.label}
        </a>
      {/each}
    </nav>

    <a class="parent-link" href="/parent" aria-label="进入家长入口">
      家长入口
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="m7.5 4.5 5 5.5-5 5.5" />
      </svg>
    </a>
  </header>

  <main>
    {@render children()}
  </main>

  <footer class="site-footer">
    <p>每天一点点，把会做的题变多。</p>
    <span>子鱼学习中心</span>
  </footer>

  <nav class="mobile-nav" aria-label="底部导航">
    {#each navItems as item}
      <a
        href={item.href}
        class:active={isActive(item.href)}
        aria-current={isActive(item.href) ? "page" : undefined}
      >
        <span class={`nav-icon nav-icon-${item.icon}`} aria-hidden="true">
          {#if item.icon === "home"}
            <svg viewBox="0 0 24 24">
              <path d="m4 10 8-6 8 6v9H4v-9Z" />
              <path d="M9.5 19v-5h5v5" />
            </svg>
          {:else if item.icon === "practice"}
            <svg viewBox="0 0 24 24">
              <path d="M6 4h9l3 3v13H6z" />
              <path d="M9 10h6M9 14h4" />
            </svg>
          {:else if item.icon === "mistakes"}
            <svg viewBox="0 0 24 24">
              <path d="M5 5h14v14H5z" />
              <path d="m8 9 3 3M11 9l-3 3M14 15h3" />
            </svg>
          {:else}
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="8" r="3.2" />
              <path d="M5.5 20c.7-3.5 3-5.2 6.5-5.2s5.8 1.7 6.5 5.2" />
            </svg>
          {/if}
        </span>
        <span>{item.label}</span>
      </a>
    {/each}
  </nav>
</div>
