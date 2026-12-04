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
    btnPrev: document.getElementById("btn-prev"),
    btnNext: document.getElementById("btn-next"),
    rulerTrack: document.getElementById("ruler-track"),
    labelStart: document.getElementById("label-start"),
    labelEnd: document.getElementById("label-end"),
    indicator: document.getElementById("page-indicator"),
    langSwitch: document.getElementById("lang-switch"),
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

  function currentAnchorPageNum() {
    if (!state.meta) return 209;
    if (state.mode === "spread") {
      const sp = state.spreads[state.index];
      return (sp.right || sp.left).page;
    }
    return state.meta.pages[state.index].page;
  }

  function findIndexForPage(pageNum, mode = state.mode) {
    if (mode === "spread") {
      const idx = state.spreads.findIndex(
        (sp) => (sp.left && sp.left.page === pageNum) || (sp.right && sp.right.page === pageNum)
      );
      return idx >= 0 ? idx : 0;
    }
    const idx = state.meta.pages.findIndex((p) => p.page === pageNum);
    return idx >= 0 ? idx : 0;
  }

  function labelForIndex(idx) {
    if (state.mode === "spread") {
      const sp = state.spreads[idx];
      if (sp.left && sp.right) return `P${sp.right.page}–P${sp.left.page}`;
      return `P${(sp.right || sp.left).page}`;
    }
    return `P${state.meta.pages[idx].page}`;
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
    const key = state.lang;
    for (const idx of [state.index - 1, state.index + 1]) {
      if (idx < 0 || idx > maxIndex()) continue;
      if (state.mode === "spread") {
        const sp = state.spreads[idx];
        if (sp.left) preloadUrl(sp.left[key]);
        if (sp.right) preloadUrl(sp.right[key]);
      } else if (state.mode === "compare") {
        const p = state.meta.pages[idx];
        preloadUrl(p.ja);
        preloadUrl(p.zh);
      } else {
        preloadUrl(state.meta.pages[idx][key]);
      }
    }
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
      img.addEventListener("error", clearLoading, { once: true });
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

    // Determine if we can run authentic 3D center-spine double-spread flip
    const can3DFlip =
      direction !== 0 &&
      prevIndex !== null &&
      state.mode === "spread" &&
      Math.abs(state.index - prevIndex) === 1 &&
      state.spreads[prevIndex]?.left &&
      state.spreads[prevIndex]?.right &&
      state.spreads[state.index]?.left &&
      state.spreads[state.index]?.right;

    if (can3DFlip) {
      const prevSp = state.spreads[prevIndex];
      const nextSp = state.spreads[state.index];
      const key = state.lang;

      frame.innerHTML = "";
      frame.className = "spread-frame is-double";
      els.bookShell.classList.remove("turn-next", "turn-prev");

      if (direction > 0) {
        // RTL Next: Left leaf lifts from left over spine onto right
        // Base layer: new left (revealed underneath) + old right (covered by landing leaf)
        frame.appendChild(makePageSlot(nextSp.left[key], `P${nextSp.left.page}`, "slot-left"));
        frame.appendChild(makePageSlot(prevSp.right[key], `P${prevSp.right.page}`, "slot-right"));

        const overlay = document.createElement("div");
        overlay.className = "flip-overlay";
        overlay.innerHTML = `
          <div class="flip-cast cast-right"></div>
          <div class="flip-leaf flip-from-left">
            <div class="flip-face flip-front">
              <img src="${prevSp.left[key]}" alt="P${prevSp.left.page}" />
              <div class="flip-shade"></div>
            </div>
            <div class="flip-face flip-back">
              <img src="${nextSp.right[key]}" alt="P${nextSp.right.page}" />
              <div class="flip-shade"></div>
            </div>
          </div>
        `;
        frame.appendChild(overlay);
      } else {
        // RTL Prev: Right leaf lifts from right over spine onto left
        // Base layer: old left (covered by landing leaf) + new right (revealed underneath)
        frame.appendChild(makePageSlot(prevSp.left[key], `P${prevSp.left.page}`, "slot-left"));
        frame.appendChild(makePageSlot(nextSp.right[key], `P${nextSp.right.page}`, "slot-right"));

        const overlay = document.createElement("div");
        overlay.className = "flip-overlay";
        overlay.innerHTML = `
          <div class="flip-cast cast-left"></div>
          <div class="flip-leaf flip-from-right">
            <div class="flip-face flip-front">
              <img src="${prevSp.right[key]}" alt="P${prevSp.right.page}" />
              <div class="flip-shade"></div>
            </div>
            <div class="flip-face flip-back">
              <img src="${nextSp.left[key]}" alt="P${nextSp.left.page}" />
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
      syncChromeState(labelForIndex(state.index), new Set([nextSp.left.page, nextSp.right.page]));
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
        frame.appendChild(makePageSlot(sp.left[state.lang], `P${sp.left.page}`, "slot-left"));
        activePages.add(sp.left.page);
      }
      if (sp.right) {
        frame.appendChild(makePageSlot(sp.right[state.lang], `P${sp.right.page}`, "slot-right"));
        activePages.add(sp.right.page);
      }
      label = labelForIndex(state.index);
    } else if (state.mode === "single") {
      frame.classList.add("is-single");
      const p = state.meta.pages[state.index];
      frame.appendChild(makePageSlot(p[state.lang], `P${p.page}`));
      activePages.add(p.page);
      label = `P${p.page}`;
    } else {
      frame.classList.add("is-compare");
      const p = state.meta.pages[state.index];

      const colJA = document.createElement("div");
      colJA.className = "page-column";
      colJA.innerHTML = `<div class="compare-header"><span>原版日文</span><span class="compare-pg">P${p.page}</span></div>`;
      colJA.appendChild(makePageSlot(p.ja, `P${p.page} 原版日文`));

      const colZH = document.createElement("div");
      colZH.className = "page-column";
      colZH.innerHTML = `<div class="compare-header"><span>繁體漢化</span><span class="compare-pg">P${p.page}</span></div>`;
      colZH.appendChild(makePageSlot(p.zh, `P${p.page} 繁體漢化`));

      frame.appendChild(colJA);
      frame.appendChild(colZH);
      activePages.add(p.page);
      label = `對照 P${p.page}`;
    }

    updateBookEdges();
    syncChromeState(label, activePages);
    preloadNeighbors();
  }

  function syncChromeState(label, activePages) {
    els.indicator.textContent = label;
    els.btnPrev.disabled = state.index <= 0;
    els.btnNext.disabled = state.index >= maxIndex();
    els.langSwitch.style.display = state.mode === "compare" ? "none" : "inline-flex";

    els.rulerTrack.querySelectorAll(".ruler-tick").forEach((tick) => {
      tick.classList.toggle("active", Number(tick.dataset.idx) === state.index);
    });

    els.thumbsGrid.querySelectorAll(".thumb-card").forEach((card) => {
      card.classList.toggle("active", activePages.has(Number(card.dataset.page)));
    });

    const anchor = currentAnchorPageNum();
    let bestTocPage = null;
    for (const item of state.meta.toc || []) {
      if (item.page <= anchor) bestTocPage = item.page;
    }
    els.tocList.querySelectorAll(".toc-item").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.page) === bestTocPage);
    });

    const targetHash = `#${state.meta.slug}/p${anchor}`;
    if (window.location.hash !== targetHash) {
      history.replaceState(null, "", targetHash);
    }
  }

  function goToIndex(idx) {
    const clamped = Math.max(0, Math.min(maxIndex(), idx));
    if (clamped === state.index) return;
    const prevIdx = state.index;
    const dir = clamped > prevIdx ? 1 : -1;
    state.index = clamped;
    resetZoom();
    renderStage(dir, prevIdx);
    wakeChrome();
  }

  function goToPage(pageNum) {
    const nextIdx = findIndexForPage(pageNum);
    const dir = nextIdx === state.index ? 0 : nextIdx > state.index ? 1 : -1;
    state.index = nextIdx;
    resetZoom();
    renderStage(dir);
    wakeChrome();
  }

  function setMode(nextMode) {
    if (nextMode === state.mode) return;
    const anchor = currentAnchorPageNum();
    state.mode = nextMode;
    document.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === nextMode);
    });
    state.index = findIndexForPage(anchor, nextMode);
    renderRuler();
    resetZoom();
    renderStage(0);
    wakeChrome();
  }

  function setLang(nextLang) {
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
      els.backdrop.classList.add("open");
    }
  }

  function renderMetaChrome() {
    els.title.textContent = state.meta.title;
    els.subtitle.textContent = state.meta.subtitle;
    document.title = `${state.meta.title} · 希音堂 KION`;

    const pages = state.meta.pages;
    els.labelStart.textContent = `P${pages[0].page}`;
    els.labelEnd.textContent = `P${pages[pages.length - 1].page}`;

    els.tocList.innerHTML = "";
    for (const entry of state.meta.toc || []) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.className = "toc-item";
      btn.dataset.page = String(entry.page);
      btn.innerHTML = `<span>${entry.label}</span><span class="toc-page">P${entry.page}</span>`;
      btn.addEventListener("click", () => {
        goToPage(entry.page);
        closeDrawers();
      });
      li.appendChild(btn);
      els.tocList.appendChild(li);
    }

    els.thumbsGrid.innerHTML = "";
    for (const p of pages) {
      const card = document.createElement("button");
      card.className = "thumb-card";
      card.dataset.page = String(p.page);
      card.innerHTML = `<img src="${p.thumb}" alt="P${p.page}" loading="lazy" /><span class="thumb-label">P${p.page}</span>`;
      card.addEventListener("click", () => {
        goToPage(p.page);
        closeDrawers();
      });
      els.thumbsGrid.appendChild(card);
    }
  }

  async function loadIssue(metaUrl, initialPage = null) {
    const res = await fetch(metaUrl);
    state.meta = await res.json();
    state.spreads = buildSpreads(state.meta.pages);
    renderMetaChrome();
    state.index = initialPage ? findIndexForPage(initialPage) : 0;
    document.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === state.mode);
    });
    renderRuler();
    resetZoom();
    renderStage(0);
    wakeChrome();
  }

  async function init() {
    const res = await fetch("data/catalog.json");
    state.catalog = await res.json();

    els.catalogList.innerHTML = "";
    for (const item of state.catalog.issues) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.className = "toc-item";
      btn.innerHTML = `<span>${item.title}</span><span class="toc-page">${item.pageRange}</span>`;
      btn.addEventListener("click", () => {
        loadIssue(item.metaUrl);
        closeDrawers();
      });
      li.appendChild(btn);
      els.catalogList.appendChild(li);
    }

    const hash = window.location.hash.replace(/^#/, "");
    const [slugPart, pagePart] = hash.split("/");
    const initialIssue =
      state.catalog.issues.find((x) => x.slug === slugPart) || state.catalog.issues[0];
    const initialPage = pagePart && /^p\d+$/i.test(pagePart) ? Number(pagePart.slice(1)) : null;

    await loadIssue(initialIssue.metaUrl, initialPage);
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
  els.btnNext.addEventListener("click", () => goToIndex(state.index + 1));
  els.btnPrev.addEventListener("click", () => goToIndex(state.index - 1));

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
  document.getElementById("btn-close-toc").addEventListener("click", closeDrawers);
  document.getElementById("btn-thumbs").addEventListener("click", () => toggleDrawer(els.thumbsDrawer));
  document.getElementById("btn-close-thumbs").addEventListener("click", closeDrawers);
  els.backdrop.addEventListener("click", closeDrawers);

  document.getElementById("btn-fullscreen").addEventListener("click", () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  });

  els.viewport.addEventListener("dblclick", (e) => {
    if (e.target.closest(".nav-zone")) return;
    if (state.zoom > 1.05) resetZoom();
    else setZoom(2.0);
  });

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
    if (e.target.closest(".nav-zone")) {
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
    if (!state.isDragging) return;
    state.panX = state.panStartX + (e.clientX - state.dragStartX);
    state.panY = state.panStartY + (e.clientY - state.dragStartY);
    applyTransform();
  });

  els.viewport.addEventListener("pointerup", (e) => {
    if (state.isDragging) {
      state.isDragging = false;
      els.viewport.classList.remove("is-dragging");
      return;
    }
    if (!state.swipeTracking || e.target.closest(".nav-zone")) {
      state.swipeTracking = false;
      return;
    }
    state.swipeTracking = false;
    const dx = e.clientX - state.touchStartX;
    const dy = e.clientY - state.touchStartY;
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx > 0) goToIndex(state.index + 1);
      else goToIndex(state.index - 1);
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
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
        setMode(state.mode === "compare" ? "spread" : "compare");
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
