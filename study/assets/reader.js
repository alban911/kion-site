(() => {
  const state = {
    catalog: null,
    meta: null,
    spreads: [],
    mode: window.innerWidth < 900 ? "single" : "spread",
    lang: "zh",
    index: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    isDragging: false,
    dragStartX: 0,
    dragStartY: 0,
    panStartX: 0,
    panStartY: 0,
    touchStartX: 0,
    touchStartY: 0,
    swipeTracking: false,
    drawerOpen: false,
    hoveringChrome: false,
  };

  const els = {
    app: document.getElementById("app"),
    shelfCount: document.getElementById("shelf-count"),
    shelfTitle: document.getElementById("shelf-title"),
    shelfSubtitle: document.getElementById("shelf-subtitle"),
    shelfGrid: document.getElementById("shelf-grid"),
    topbar: document.getElementById("topbar"),
    bottombar: document.getElementById("bottombar"),
    title: document.getElementById("issue-title"),
    subtitle: document.getElementById("issue-subtitle"),
    viewport: document.getElementById("stage-viewport"),
    canvas: document.getElementById("stage-canvas"),
    bookShell: document.getElementById("book-shell"),
    spreadFrame: document.getElementById("spread-frame"),
    edgeLeft: document.getElementById("edge-left"),
    edgeRight: document.getElementById("edge-right"),
    rulerTrack: document.getElementById("ruler-track"),
    labelStart: document.getElementById("label-start"),
    labelEnd: document.getElementById("label-end"),
    indicator: document.getElementById("page-indicator"),
    langSwitch: document.getElementById("lang-switch"),
    modeCompare: document.getElementById("mode-compare"),
    langZoomRule: document.getElementById("lang-zoom-rule"),
    shortcutCompare: document.getElementById("shortcut-compare"),
    zoomReset: document.getElementById("btn-zoom-reset"),
    tocDrawer: document.getElementById("toc-drawer"),
    tocList: document.getElementById("toc-list"),
    catalogList: document.getElementById("catalog-list"),
    thumbsDrawer: document.getElementById("thumbs-drawer"),
    thumbsGrid: document.getElementById("thumbs-grid"),
    backdrop: document.getElementById("backdrop"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;
  let idleTimer = null;
  let flipTimer = null;
  let activeTocTarget = null;
  let authRedirecting = false;

  async function verifySessionOrReload() {
    if (authRedirecting) return;
    try {
      const res = await fetch("/api/study-auth", { cache: "no-store" });
      if (res.status === 401 || res.status === 403) {
        authRedirecting = true;
        window.location.reload();
        return;
      }
      const data = await res.json().catch(() => null);
      if (data && data.authenticated === false) {
        authRedirecting = true;
        window.location.reload();
      }
    } catch {
      // Ignore transient network hiccups
    }
  }

  function formatPageLabel(p) {
    if (!p) return "";
    if (p.label) return p.label;
    return typeof p.page === "number" ? `P${p.page}` : String(p.page);
  }

  function pageHashToken(p) {
    if (!p) return "";
    return typeof p.page === "number" ? `p${p.page}` : String(p.page).toLowerCase();
  }

  function pageImgSrc(p, lang = state.lang) {
    if (!p) return "";
    if (state.meta?.hasOriginalJA && p[lang]) return p[lang];
    return p.zh || p.src || p.ja || "";
  }

  function samePageId(a, b) {
    return String(a).toLowerCase() === String(b).toLowerCase();
  }

  function findPageArrayIndex(pageId) {
    if (!state.meta?.pages) return -1;
    return state.meta.pages.findIndex((p) => samePageId(p.page, pageId));
  }

  function cancelFlipAnimation() {
    clearTimeout(flipTimer);
    flipTimer = null;
    els.spreadFrame.querySelectorAll(".flip-overlay").forEach((n) => n.remove());
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 1600);
  }

  function wakeChrome() {
    if (document.body.classList.contains("is-shelf")) return;
    els.app.classList.remove("chrome-hidden");
    clearTimeout(idleTimer);
    if (state.drawerOpen || state.hoveringChrome || state.mode === "compare") return;
    idleTimer = setTimeout(() => {
      if (!state.drawerOpen && !state.hoveringChrome && state.zoom <= 1.01) {
        els.app.classList.add("chrome-hidden");
      }
    }, 3200);
  }

  function buildSpreads(pages) {
    const spreads = [];
    let i = 0;
    while (i < pages.length) {
      const p = pages[i];
      if (p.side === "left") {
        spreads.push({ left: p, right: null });
        i += 1;
      } else {
        const next = pages[i + 1];
        if (next && next.side === "left") {
          spreads.push({ left: next, right: p });
          i += 2;
        } else {
          spreads.push({ left: null, right: p });
          i += 1;
        }
      }
    }
    return spreads;
  }

  function maxIndex() {
    if (!state.meta) return 0;
    return state.mode === "spread"
      ? Math.max(0, state.spreads.length - 1)
      : Math.max(0, state.meta.pages.length - 1);
  }

  function currentAnchorPage() {
    if (!state.meta?.pages?.length) return null;
    if (state.mode === "spread") {
      const sp = state.spreads[state.index];
      return sp ? (sp.right || sp.left) : state.meta.pages[0];
    }
    return state.meta.pages[state.index] || state.meta.pages[0];
  }

  function findIndexForPage(pageId, mode = state.mode) {
    if (mode === "spread") {
      const idx = state.spreads.findIndex(
        (sp) =>
          (sp.left && samePageId(sp.left.page, pageId)) ||
          (sp.right && samePageId(sp.right.page, pageId))
      );
      return idx >= 0 ? idx : 0;
    }
    const idx = findPageArrayIndex(pageId);
    return idx >= 0 ? idx : 0;
  }

  function labelForIndex(idx) {
    if (state.mode === "spread") {
      const sp = state.spreads[idx];
      if (!sp) return "";
      if (sp.left && sp.right) {
        return `${formatPageLabel(sp.right)}–${formatPageLabel(sp.left)}`;
      }
      return formatPageLabel(sp.right || sp.left);
    }
    return formatPageLabel(state.meta.pages[idx]);
  }

  function applyTransform() {
    els.canvas.style.transform = `translate3d(${state.panX}px, ${state.panY}px, 0) scale(${state.zoom})`;
    els.zoomReset.textContent = `${Math.round(state.zoom * 100)}%`;
    els.viewport.classList.toggle("is-zoomed", state.zoom > 1.01);
  }

  function resetZoom() {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    applyTransform();
  }

  function setZoom(nextZoom) {
    const clamped = Math.min(3.0, Math.max(1.0, Math.round(nextZoom * 100) / 100));
    state.zoom = clamped;
    if (clamped <= 1.01) {
      state.panX = 0;
      state.panY = 0;
    }
    applyTransform();
    wakeChrome();
  }

  function preloadUrl(url) {
    if (!url) return;
    const img = new Image();
    img.src = url;
  }

  function preloadNeighbors() {
    const key = state.meta?.hasOriginalJA ? state.lang : "zh";
    for (const idx of [state.index - 1, state.index + 1]) {
      if (idx < 0 || idx > maxIndex()) continue;
      if (state.mode === "spread") {
        const sp = state.spreads[idx];
        if (sp.left) preloadUrl(pageImgSrc(sp.left, key));
        if (sp.right) preloadUrl(pageImgSrc(sp.right, key));
      } else if (state.mode === "compare" && state.meta?.hasOriginalJA) {
        const p = state.meta.pages[idx];
        preloadUrl(p.ja);
        preloadUrl(p.zh);
      } else {
        preloadUrl(pageImgSrc(state.meta.pages[idx], key));
      }
    }
  }

  function makeEmptySlot(refPage, extraClass = "") {
    const slot = document.createElement("div");
    slot.className = `page-slot slot-empty ${extraClass}`.trim();
    slot.setAttribute("aria-hidden", "true");
    if (refPage) {
      const spacer = document.createElement("img");
      spacer.src = pageImgSrc(refPage);
      spacer.alt = "";
      spacer.style.opacity = "0";
      slot.appendChild(spacer);
    }
    return slot;
  }

  function makePageSlot(src, alt, extraClass = "") {
    const slot = document.createElement("div");
    slot.className = `page-slot is-loading ${extraClass}`.trim();
    const img = document.createElement("img");
    img.src = src;
    img.alt = alt;
    img.decoding = "async";
    const clearLoading = () => slot.classList.remove("is-loading");
    if (img.complete) clearLoading();
    else {
      img.addEventListener("load", clearLoading, { once: true });
      img.addEventListener(
        "error",
        () => {
          clearLoading();
          verifySessionOrReload();
        },
        { once: true }
      );
    }
    slot.appendChild(img);
    return slot;
  }

  function updateBookEdges() {
    if (state.mode !== "spread") {
      els.edgeLeft.style.width = "0px";
      els.edgeRight.style.width = "0px";
      return;
    }
    const max = Math.max(1, maxIndex());
    const progress = state.index / max; // 0 at P209 (start), 1 at P224 (end)
    // RTL book: at start, thick remaining stack on the left; at end, thick read stack on the right
    const leftPx = Math.round((1 - progress) * 6);
    const rightPx = Math.round(progress * 6);
    els.edgeLeft.style.width = `${leftPx}px`;
    els.edgeRight.style.width = `${rightPx}px`;
  }

  function renderRuler() {
    const total = maxIndex() + 1;
    els.rulerTrack.innerHTML = "";
    for (let i = 0; i < total; i++) {
      const btn = document.createElement("button");
      btn.className = "ruler-tick";
      btn.dataset.idx = String(i);
      const lbl = labelForIndex(i);
      btn.setAttribute("aria-label", lbl);
      const tip = document.createElement("span");
      tip.className = "ruler-tip";
      tip.textContent = lbl;
      btn.appendChild(tip);
      btn.addEventListener("click", () => goToIndex(i));
      els.rulerTrack.appendChild(btn);
    }
  }

  function renderStage(direction = 0, prevIndex = null) {
    if (!state.meta) return;
    cancelFlipAnimation();
    const frame = els.spreadFrame;

    const prevSp = prevIndex !== null ? state.spreads[prevIndex] : null;
    const nextSp = state.spreads[state.index];
    const hasFlipPages =
      prevSp &&
      nextSp &&
      (direction > 0
        ? Boolean(prevSp.left && nextSp.right)
        : Boolean(prevSp.right && nextSp.left));

    const can3DFlip =
      direction !== 0 &&
      prevIndex !== null &&
      state.mode === "spread" &&
      Math.abs(state.index - prevIndex) === 1 &&
      hasFlipPages;

    if (can3DFlip) {
      const key = state.lang;
      const isFullDouble =
        Boolean(prevSp.left && prevSp.right && nextSp.left && nextSp.right);

      frame.innerHTML = "";
      frame.className = isFullDouble
        ? "spread-frame is-double"
        : "spread-frame is-double is-cover-flip";
      els.bookShell.classList.remove("turn-next", "turn-prev");

      const activePages = new Set();
      if (nextSp.left) activePages.add(String(nextSp.left.page));
      if (nextSp.right) activePages.add(String(nextSp.right.page));

      if (direction > 0) {
        // RTL Next: Left leaf lifts from left over spine onto right
        frame.appendChild(
          nextSp.left
            ? makePageSlot(pageImgSrc(nextSp.left, key), formatPageLabel(nextSp.left), "slot-left")
            : makeEmptySlot(prevSp.left, "slot-left")
        );
        frame.appendChild(
          prevSp.right
            ? makePageSlot(pageImgSrc(prevSp.right, key), formatPageLabel(prevSp.right), "slot-right")
            : makeEmptySlot(nextSp.right, "slot-right")
        );

        const overlay = document.createElement("div");
        overlay.className = "flip-overlay";
        overlay.innerHTML = `
          <div class="flip-cast cast-right"></div>
          <div class="flip-leaf flip-from-left">
            <div class="flip-face flip-front">
              <img src="${pageImgSrc(prevSp.left, key)}" alt="${formatPageLabel(prevSp.left)}" />
              <div class="flip-shade"></div>
            </div>
            <div class="flip-face flip-back">
              <img src="${pageImgSrc(nextSp.right, key)}" alt="${formatPageLabel(nextSp.right)}" />
              <div class="flip-shade"></div>
            </div>
          </div>
        `;
        frame.appendChild(overlay);
      } else {
        // RTL Prev: Right leaf lifts from right over spine onto left
        frame.appendChild(
          prevSp.left
            ? makePageSlot(pageImgSrc(prevSp.left, key), formatPageLabel(prevSp.left), "slot-left")
            : makeEmptySlot(nextSp.left, "slot-left")
        );
        frame.appendChild(
          nextSp.right
            ? makePageSlot(pageImgSrc(nextSp.right, key), formatPageLabel(nextSp.right), "slot-right")
            : makeEmptySlot(prevSp.right, "slot-right")
        );

        const overlay = document.createElement("div");
        overlay.className = "flip-overlay";
        overlay.innerHTML = `
          <div class="flip-cast cast-left"></div>
          <div class="flip-leaf flip-from-right">
            <div class="flip-face flip-front">
              <img src="${pageImgSrc(prevSp.right, key)}" alt="${formatPageLabel(prevSp.right)}" />
              <div class="flip-shade"></div>
            </div>
            <div class="flip-face flip-back">
              <img src="${pageImgSrc(nextSp.left, key)}" alt="${formatPageLabel(nextSp.left)}" />
              <div class="flip-shade"></div>
            </div>
          </div>
        `;
        frame.appendChild(overlay);
      }

      // After 3D flip lands, settle cleanly onto static target spread and destroy overlay
      const settledIndex = state.index;
      flipTimer = setTimeout(() => {
        if (state.index !== settledIndex || state.mode !== "spread") return;
        renderStage(0, null);
      }, 590);

      // Update chrome immediately so indicator & ruler respond with zero lag
      updateBookEdges();
      syncChromeState(labelForIndex(state.index), activePages);
      preloadNeighbors();
      return;
    }

    frame.innerHTML = "";
    frame.className = "spread-frame";

    // Subtle directional paper turn animation for single-page / edge spreads
    els.bookShell.classList.remove("turn-next", "turn-prev");
    if (direction !== 0) {
      void els.bookShell.offsetWidth;
      els.bookShell.classList.add(direction > 0 ? "turn-next" : "turn-prev");
    }

    let label = "";
    const activePages = new Set();

    if (state.mode === "spread") {
      const sp = state.spreads[state.index];
      const isDouble = Boolean(sp.left && sp.right);
      frame.classList.add(isDouble ? "is-double" : "is-single");
      if (sp.left) {
        frame.appendChild(makePageSlot(pageImgSrc(sp.left), formatPageLabel(sp.left), "slot-left"));
        activePages.add(String(sp.left.page));
      }
      if (sp.right) {
        frame.appendChild(makePageSlot(pageImgSrc(sp.right), formatPageLabel(sp.right), "slot-right"));
        activePages.add(String(sp.right.page));
      }
      label = labelForIndex(state.index);
    } else if (state.mode === "single" || !state.meta.hasOriginalJA) {
      frame.classList.add("is-single");
      const p = state.meta.pages[state.index];
      frame.appendChild(makePageSlot(pageImgSrc(p), formatPageLabel(p)));
      activePages.add(String(p.page));
      label = formatPageLabel(p);
    } else {
      frame.classList.add("is-compare");
      const p = state.meta.pages[state.index];
      const pLbl = formatPageLabel(p);

      const colJA = document.createElement("div");
      colJA.className = "page-column";
      colJA.innerHTML = `<div class="compare-header"><span>原版日文</span><span class="compare-pg">${pLbl}</span></div>`;
      colJA.appendChild(makePageSlot(p.ja, `${pLbl} 原版日文`));

      const colZH = document.createElement("div");
      colZH.className = "page-column";
      colZH.innerHTML = `<div class="compare-header"><span>繁體漢化</span><span class="compare-pg">${pLbl}</span></div>`;
      colZH.appendChild(makePageSlot(p.zh, `${pLbl} 繁體漢化`));

      frame.appendChild(colJA);
      frame.appendChild(colZH);
      activePages.add(String(p.page));
      label = `對照 ${pLbl}`;
    }

    updateBookEdges();
    syncChromeState(label, activePages);
    preloadNeighbors();
  }

  function syncChromeState(label, activePages) {
    const hasJA = Boolean(state.meta?.hasOriginalJA);
    const hasPrev = state.index > 0;
    const hasNext = state.index < maxIndex();
    els.indicator.textContent = label;
    els.viewport.classList.toggle("can-turn-prev", hasPrev);
    els.viewport.classList.toggle("can-turn-next", hasNext);
    els.langSwitch.style.display = hasJA && state.mode !== "compare" ? "inline-flex" : "none";
    if (els.modeCompare) els.modeCompare.style.display = hasJA ? "" : "none";
    if (els.langZoomRule) els.langZoomRule.style.display = hasJA && state.mode !== "compare" ? "" : "none";
    if (els.shortcutCompare) els.shortcutCompare.style.display = hasJA ? "" : "none";

    els.rulerTrack.querySelectorAll(".ruler-tick").forEach((tick) => {
      tick.classList.toggle("active", Number(tick.dataset.idx) === state.index);
    });

    els.thumbsGrid.querySelectorAll(".thumb-card").forEach((card) => {
      card.classList.toggle("active", activePages.has(card.dataset.page));
    });

    const visibleIndices = [...activePages]
      .map((id) => findPageArrayIndex(id))
      .filter((i) => i >= 0);
    const minVisIdx = visibleIndices.length ? Math.min(...visibleIndices) : 0;

    const tocEntries = state.meta.toc || [];
    const exactMatches = tocEntries.filter((item) => activePages.has(String(item.page)));
    let bestTocPage = null;
    if (exactMatches.length === 1) {
      bestTocPage = String(exactMatches[0].page);
    } else if (exactMatches.length > 1) {
      const clickedMatch = activeTocTarget
        ? exactMatches.find((item) => samePageId(item.page, activeTocTarget))
        : null;
      bestTocPage = String((clickedMatch || exactMatches[0]).page);
    } else {
      for (const item of tocEntries) {
        const idx = findPageArrayIndex(item.page);
        if (idx >= 0 && idx <= minVisIdx) {
          bestTocPage = String(item.page);
        }
      }
    }

    els.tocList.querySelectorAll(".toc-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.page === bestTocPage);
    });

    const anchor = currentAnchorPage();
    if (anchor) {
      const targetHash = `#${state.meta.slug}/${pageHashToken(anchor)}`;
      if (window.location.hash !== targetHash) {
        history.replaceState(null, "", targetHash);
      }
    }
  }

  function goToIndex(idx) {
    const clamped = Math.max(0, Math.min(maxIndex(), idx));
    if (clamped === state.index) return;
    activeTocTarget = null;
    const prevIdx = state.index;
    const dir = clamped > prevIdx ? 1 : -1;
    state.index = clamped;
    resetZoom();
    renderStage(dir, prevIdx);
    wakeChrome();
  }

  function goToPage(pageId) {
    activeTocTarget = pageId;
    const nextIdx = findIndexForPage(pageId);
    const dir = nextIdx === state.index ? 0 : nextIdx > state.index ? 1 : -1;
    state.index = nextIdx;
    resetZoom();
    renderStage(dir);
    wakeChrome();
  }

  function setMode(nextMode) {
    if (nextMode === "compare" && !state.meta?.hasOriginalJA) return;
    if (nextMode === state.mode) return;
    const anchor = currentAnchorPage();
    state.mode = nextMode;
    document.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === nextMode);
    });
    state.index = anchor ? findIndexForPage(anchor.page, nextMode) : 0;
    renderRuler();
    resetZoom();
    renderStage(0);
    wakeChrome();
  }

  function setLang(nextLang) {
    if (!state.meta?.hasOriginalJA) return;
    if (nextLang === state.lang) return;
    state.lang = nextLang;
    document.querySelectorAll("[data-lang]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.lang === nextLang);
    });
    renderStage(0);
    showToast(nextLang === "zh" ? "繁體漢化版" : "日文原版");
  }

  function closeDrawers() {
    state.drawerOpen = false;
    els.tocDrawer.classList.remove("open");
    els.thumbsDrawer.classList.remove("open");
    els.tocDrawer.setAttribute("aria-hidden", "true");
    els.thumbsDrawer.setAttribute("aria-hidden", "true");
    els.backdrop.classList.remove("open");
    wakeChrome();
  }

  function toggleDrawer(drawer) {
    const willOpen = !drawer.classList.contains("open");
    closeDrawers();
    if (willOpen) {
      state.drawerOpen = true;
      els.app.classList.remove("chrome-hidden");
      drawer.classList.add("open");
      drawer.setAttribute("aria-hidden", "false");
      els.backdrop.classList.add("open");
    }
  }

  function renderMetaChrome() {
    els.title.textContent = state.meta.title;
    els.subtitle.textContent = state.meta.subtitle;
    document.title = `${state.meta.title} · 希音堂 KION 書齋`;

    const pages = state.meta.pages;
    els.labelStart.textContent = formatPageLabel(pages[0]);
    els.labelEnd.textContent = formatPageLabel(pages[pages.length - 1]);

    els.tocList.innerHTML = "";
    for (const entry of state.meta.toc || []) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.className = "toc-item";
      btn.dataset.page = String(entry.page);
      const targetPage = pages.find((p) => samePageId(p.page, entry.page));
      const badgeText = formatPageLabel(targetPage) || String(entry.page);
      btn.innerHTML = `<span>${entry.label}</span><span class="toc-page">${badgeText}</span>`;
      btn.addEventListener("click", () => {
        goToPage(entry.page);
        closeDrawers();
      });
      li.appendChild(btn);
      els.tocList.appendChild(li);
    }

    els.thumbsGrid.innerHTML = "";
    for (const p of pages) {
      const pLbl = formatPageLabel(p);
      const card = document.createElement("button");
      card.className = "thumb-card";
      card.dataset.page = String(p.page);
      card.innerHTML = `<img src="${p.thumb}" alt="${pLbl}" loading="lazy" /><span class="thumb-label">${pLbl}</span>`;
      card.addEventListener("click", () => {
        goToPage(p.page);
        closeDrawers();
      });
      els.thumbsGrid.appendChild(card);
    }

    els.catalogList.querySelectorAll("[data-slug]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.slug === state.meta.slug);
    });
  }

  function showShelf(updateHash = true) {
    closeDrawers();
    clearTimeout(idleTimer);
    cancelFlipAnimation();
    document.body.classList.add("is-shelf");
    if (state.catalog?.collectionTitle) {
      document.title = `${state.catalog.collectionTitle} · 電子書庫`;
    } else {
      document.title = "希音堂 KION 書齋 · 電子書庫";
    }
    if (updateHash && window.location.hash) {
      history.pushState(null, "", window.location.pathname + window.location.search);
    }
    window.scrollTo(0, 0);
  }

  function showReader() {
    document.body.classList.remove("is-shelf");
    wakeChrome();
  }

  function renderShelf() {
    if (!state.catalog || !els.shelfGrid) return;
    if (els.shelfTitle && state.catalog.collectionTitle) {
      els.shelfTitle.textContent = state.catalog.collectionTitle;
    }
    if (els.shelfSubtitle && state.catalog.collectionSubtitle) {
      els.shelfSubtitle.textContent = state.catalog.collectionSubtitle;
    }
    if (els.shelfCount) {
      els.shelfCount.textContent = `共收錄 ${state.catalog.issues.length} 種`;
    }

    els.shelfGrid.innerHTML = "";
    for (const item of state.catalog.issues) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "book-card";
      card.dataset.slug = item.slug;
      const coverSrc = item.cover || item.thumb || "";
      const tagHtml = item.tag ? `<span class="seal-tag">${item.tag}</span>` : "";
      const countText = item.pageCount ? `${item.pageCount} 頁` : "";
      const descHtml = item.description ? `<p class="book-desc">${item.description}</p>` : "";
      card.innerHTML = `
        <div class="book-cover-frame">
          <img src="${coverSrc}" alt="${item.title} 封面" loading="lazy" />
        </div>
        <div class="book-meta">
          <div class="book-meta-head">
            <div class="book-badge-row">
              ${tagHtml}
              <span class="book-pages-badge">${countText}</span>
            </div>
            <h2 class="book-title">${item.title}</h2>
            <p class="book-subtitle">${item.subtitle}</p>
            ${descHtml}
          </div>
          <div class="book-meta-foot">
            <span class="book-range">${item.pageRange}</span>
            <span class="book-open-cta">開卷閱讀 →</span>
          </div>
        </div>
      `;
      card.addEventListener("click", () => {
        loadIssue(item.metaUrl);
      });
      els.shelfGrid.appendChild(card);
    }
  }

  async function loadIssue(metaUrl, initialPage = null) {
    const res = await fetch(metaUrl);
    if (res.status === 401) {
      window.location.reload();
      return;
    }
    state.meta = await res.json();
    activeTocTarget = initialPage;
    if (!state.meta.hasOriginalJA) {
      state.lang = "zh";
      if (state.mode === "compare") {
        state.mode = window.innerWidth < 900 ? "single" : "spread";
      }
      document.querySelectorAll("[data-lang]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.lang === "zh");
      });
    }
    state.spreads = buildSpreads(state.meta.pages);
    renderMetaChrome();
    state.index = initialPage ? findIndexForPage(initialPage) : 0;
    document.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === state.mode);
    });
    showReader();
    renderRuler();
    resetZoom();
    renderStage(0);
    wakeChrome();
  }

  function parseLocationHash() {
    const hash = window.location.hash.replace(/^#/, "");
    if (!hash || hash === "shelf") return { slug: null, page: null };
    const [slugPart, pagePart] = hash.split("/");
    let initialPage = null;
    if (pagePart) {
      if (/^p\d+$/i.test(pagePart)) initialPage = Number(pagePart.slice(1));
      else if (/^h[1-4]$/i.test(pagePart)) initialPage = pagePart.toUpperCase();
    }
    return { slug: slugPart, page: initialPage };
  }

  async function init() {
    const res = await fetch("data/catalog.json");
    if (res.status === 401) {
      window.location.reload();
      return;
    }
    state.catalog = await res.json();
    renderShelf();

    els.catalogList.innerHTML = "";
    for (const item of state.catalog.issues) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.className = "toc-item";
      btn.dataset.slug = item.slug;
      btn.innerHTML = `
        <span class="catalog-meta">
          <span>${item.title}</span>
          <span class="catalog-sub">${item.subtitle}</span>
        </span>
        <span class="toc-page">${item.pageRange}</span>
      `;
      btn.addEventListener("click", () => {
        loadIssue(item.metaUrl);
        closeDrawers();
      });
      li.appendChild(btn);
      els.catalogList.appendChild(li);
    }

    const { slug, page } = parseLocationHash();
    const matched = slug ? state.catalog.issues.find((x) => x.slug === slug) : null;
    if (matched) {
      await loadIssue(matched.metaUrl, page);
    } else {
      showShelf(false);
    }
  }

  // Auto-hide chrome listeners
  for (const bar of [els.topbar, els.bottombar]) {
    bar.addEventListener("mouseenter", () => {
      state.hoveringChrome = true;
      els.app.classList.remove("chrome-hidden");
      clearTimeout(idleTimer);
    });
    bar.addEventListener("mouseleave", () => {
      state.hoveringChrome = false;
      wakeChrome();
    });
  }
  window.addEventListener("pointermove", wakeChrome, { passive: true });

  // Navigation & controls
  document.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.mode));
  });
  document.querySelectorAll("[data-lang]").forEach((btn) => {
    btn.addEventListener("click", () => setLang(btn.dataset.lang));
  });

  document.getElementById("btn-zoom-in").addEventListener("click", () => setZoom(state.zoom + 0.4));
  document.getElementById("btn-zoom-out").addEventListener("click", () => setZoom(state.zoom - 0.4));
  els.zoomReset.addEventListener("click", resetZoom);

  document.getElementById("btn-toc").addEventListener("click", () => toggleDrawer(els.tocDrawer));
  els.title.parentElement.addEventListener("click", () => toggleDrawer(els.tocDrawer));
  document.getElementById("btn-close-toc").addEventListener("click", closeDrawers);
  document.getElementById("btn-thumbs").addEventListener("click", () => toggleDrawer(els.thumbsDrawer));
  document.getElementById("btn-close-thumbs").addEventListener("click", closeDrawers);
  els.backdrop.addEventListener("click", closeDrawers);

  document.getElementById("btn-fullscreen").addEventListener("click", () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  });

  const bgmAudio = document.getElementById("bgmAudio");
  const soundBtns = [
    document.getElementById("btn-shelf-sound"),
    document.getElementById("btn-reader-sound"),
  ].filter(Boolean);
  let bgmPlaying = false;
  let bgmFadeRaf = null;

  function syncSoundButtons(playing) {
    for (const btn of soundBtns) {
      btn.classList.toggle("is-playing", playing);
      btn.setAttribute("aria-pressed", playing ? "true" : "false");
      btn.setAttribute(
        "aria-label",
        playing ? "暫停背景鋼琴曲 Gymnopédie No. 1" : "播放背景鋼琴曲 Gymnopédie No. 1"
      );
      const label = btn.querySelector(".sound-label");
      if (label) label.textContent = playing ? "播放中" : "聆聽";
    }
  }

  function fadeBgmVolume(targetVol, durationMs, onDone) {
    if (!bgmAudio) return;
    if (bgmFadeRaf) cancelAnimationFrame(bgmFadeRaf);
    const startVol = bgmAudio.volume;
    const startTime = performance.now();
    function step(now) {
      const t = Math.min(1, (now - startTime) / durationMs);
      bgmAudio.volume = Math.max(0, Math.min(1, startVol + (targetVol - startVol) * t));
      if (t < 1) {
        bgmFadeRaf = requestAnimationFrame(step);
      } else {
        bgmFadeRaf = null;
        if (onDone) onDone();
      }
    }
    bgmFadeRaf = requestAnimationFrame(step);
  }

  async function toggleBgm() {
    if (!bgmAudio) return;
    if (bgmPlaying) {
      bgmPlaying = false;
      syncSoundButtons(false);
      fadeBgmVolume(0, 320, () => {
        if (!bgmPlaying) bgmAudio.pause();
      });
      return;
    }
    bgmPlaying = true;
    bgmAudio.volume = 0.02;
    try {
      await bgmAudio.play();
      syncSoundButtons(true);
      fadeBgmVolume(0.75, 550);
    } catch {
      bgmPlaying = false;
      syncSoundButtons(false);
    }
  }

  for (const btn of soundBtns) {
    btn.addEventListener("click", toggleBgm);
  }

  async function handleLogout() {
    if (bgmAudio && bgmPlaying) {
      bgmPlaying = false;
      bgmAudio.pause();
      syncSoundButtons(false);
    }
    try {
      await fetch("/api/study-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      });
    } finally {
      window.location.reload();
    }
  }

  const lockBtn = document.getElementById("btn-lock");
  if (lockBtn) lockBtn.addEventListener("click", handleLogout);
  const shelfLockBtn = document.getElementById("btn-shelf-lock");
  if (shelfLockBtn) shelfLockBtn.addEventListener("click", handleLogout);

  const shelfBtn = document.getElementById("btn-shelf");
  if (shelfBtn) {
    shelfBtn.addEventListener("click", () => showShelf(true));
  }

  window.addEventListener("hashchange", () => {
    if (!state.catalog) return;
    const { slug, page } = parseLocationHash();
    if (!slug) {
      showShelf(false);
      return;
    }
    const matched = state.catalog.issues.find((x) => x.slug === slug);
    if (matched) {
      if (state.meta?.slug === matched.slug && page) {
        showReader();
        goToPage(page);
      } else {
        loadIssue(matched.metaUrl, page);
      }
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      verifySessionOrReload();
    }
  });

  function getTurnSide(clientX) {
    const rect = els.spreadFrame.getBoundingClientRect();
    const midX = rect.width > 0 ? rect.left + rect.width / 2 : window.innerWidth / 2;
    return clientX < midX ? "next" : "prev";
  }

  function updateSideHover(clientX) {
    if (state.zoom > 1.01 || state.drawerOpen) {
      els.viewport.classList.remove("hover-next", "hover-prev", "can-click-turn");
      return;
    }
    const side = getTurnSide(clientX);
    const canTurn = side === "next" ? state.index < maxIndex() : state.index > 0;
    els.viewport.classList.toggle("hover-next", side === "next");
    els.viewport.classList.toggle("hover-prev", side === "prev");
    els.viewport.classList.toggle("can-click-turn", canTurn);
  }

  els.viewport.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || state.zoom > 1.01) {
        e.preventDefault();
        setZoom(state.zoom + (e.deltaY < 0 ? 0.25 : -0.25));
      }
    },
    { passive: false }
  );

  els.viewport.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) {
      state.swipeTracking = false;
      return;
    }
    state.touchStartX = e.clientX;
    state.touchStartY = e.clientY;
    if (state.zoom > 1.01) {
      state.swipeTracking = false;
      state.isDragging = true;
      state.dragStartX = e.clientX;
      state.dragStartY = e.clientY;
      state.panStartX = state.panX;
      state.panStartY = state.panY;
      els.viewport.classList.add("is-dragging");
      els.viewport.setPointerCapture(e.pointerId);
    } else {
      state.swipeTracking = true;
    }
  });

  els.viewport.addEventListener("pointermove", (e) => {
    if (state.isDragging) {
      state.panX = state.panStartX + (e.clientX - state.dragStartX);
      state.panY = state.panStartY + (e.clientY - state.dragStartY);
      applyTransform();
      return;
    }
    if (e.pointerType === "mouse") {
      updateSideHover(e.clientX);
    }
  });

  els.viewport.addEventListener("pointerleave", () => {
    els.viewport.classList.remove("hover-next", "hover-prev", "can-click-turn");
  });

  els.viewport.addEventListener("pointerup", (e) => {
    if (state.isDragging) {
      state.isDragging = false;
      els.viewport.classList.remove("is-dragging");
      return;
    }
    if (!state.swipeTracking) {
      state.swipeTracking = false;
      return;
    }
    state.swipeTracking = false;
    const dx = e.clientX - state.touchStartX;
    const dy = e.clientY - state.touchStartY;
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx > 0) goToIndex(state.index + 1);
      else goToIndex(state.index - 1);
    } else if (Math.hypot(dx, dy) < 10) {
      const side = getTurnSide(e.clientX);
      if (side === "next") goToIndex(state.index + 1);
      else goToIndex(state.index - 1);
      if (e.pointerType === "mouse") updateSideHover(e.clientX);
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || document.body.classList.contains("is-shelf")) return;
    switch (e.key) {
      case "ArrowLeft":
      case " ":
        e.preventDefault();
        goToIndex(state.index + 1);
        break;
      case "ArrowRight":
        e.preventDefault();
        goToIndex(state.index - 1);
        break;
      case "+":
      case "=":
        setZoom(state.zoom + 0.35);
        break;
      case "-":
        setZoom(state.zoom - 0.35);
        break;
      case "0":
        resetZoom();
        break;
      case "d":
      case "D":
        if (state.meta?.hasOriginalJA) {
          setMode(state.mode === "compare" ? "spread" : "compare");
        }
        break;
      case "t":
      case "T":
        toggleDrawer(els.tocDrawer);
        break;
      case "g":
      case "G":
        toggleDrawer(els.thumbsDrawer);
        break;
      case "f":
      case "F":
        if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
        else document.exitFullscreen?.();
        break;
      case "Escape":
        closeDrawers();
        if (state.zoom > 1.01) resetZoom();
        break;
    }
  });

  init().catch((err) => {
    els.title.textContent = "載入失敗";
    els.subtitle.textContent = String(err);
  });
})();
