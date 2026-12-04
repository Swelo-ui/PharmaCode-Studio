/**
 * PharmaCode Studio — Zero-Lag Virtualized PDF & 60fps Smart Ink Controller
 */
(function () {
  "use strict";

  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";

  const PREFS_KEY = "pharmacode_studio_prefs_v1";
  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}"); }
    catch (_) { return {}; }
  }
  const savedPrefs = loadPrefs();

  const state = {
    pdfDoc: null,
    docId: "sample_BP103T_Unit_1.pdf",
    numPages: 0,
    scale: savedPrefs.scale || 1.15,
    pdfQuality: savedPrefs.pdfQuality || "fast", // "fast" = 1.5x DPR, "crisp" = 2.0x DPR
    tool: "smartPen",
    color: "#EF4444",
    hlColorMap: {
      "#EF4444": "rgba(255, 138, 138, 0.72)",
      "#4C6EF5": "rgba(125, 211, 252, 0.72)",
      "#1A2B6B": "rgba(196, 181, 253, 0.72)",
      "#10B981": "rgba(110, 255, 175, 0.72)",
      "#F59E0B": "rgba(255, 240, 56, 0.82)",
      "#EC4899": "rgba(255, 148, 214, 0.72)",
    },
    width: 4,
    magicFix: true,
    dashed: false,
    smoothInk: savedPrefs.smoothInk !== false,
    stabilizerLevel: 0.72,
    handwritingFont: savedPrefs.handwritingFont !== false,
    hideInk: false,
    currentPage: 1,
    annotations: { board: [] },
    selection: null, // { key, indices: number[] }
    undoStack: [],
    redoStack: [],
    lasers: [],
    laserRafId: 0,
    spaceHeld: false,
    // Virtualized PDF render tracking
    pageBaseSizes: [], // [{ width, height }] at scale=1
    pageRenderTasks: new Map(),
    renderedPages: new Set(),
    renderedThumbs: new Set(),
    renderEpoch: 0,
    pageObserver: null,
    thumbObserver: null,
    // Recording config
    recCaptureMode: savedPrefs.recCaptureMode || "studio", // "studio" (no Chrome banner) | "screen"
    recRes: savedPrefs.recRes || "1080p",
    recFps: savedPrefs.recFps || 30,
    recAutoMp4: savedPrefs.recAutoMp4 !== false,
    recCountdown: savedPrefs.recCountdown !== false,
    recMic: savedPrefs.recMic !== false,
    recMicDevice: savedPrefs.recMicDevice || "auto",
    recPhoneAudio: savedPrefs.recPhoneAudio !== false,
    recNoiseCancel: savedPrefs.recNoiseCancel !== false,
    recDeEcho: savedPrefs.recDeEcho !== false,
    recSysAudio: savedPrefs.recSysAudio === true,
    webcamStream: null,
    recorder: null,
    recChunks: [],
    recStreams: [],
    recAudioCtx: null,
    recRnnoiseNode: null,
    recSeconds: 0,
    recTimerId: null,
  };

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        scale: state.scale,
        pdfQuality: state.pdfQuality,
        smoothInk: state.smoothInk,
        handwritingFont: state.handwritingFont,
        recCaptureMode: state.recCaptureMode,
        recRes: state.recRes,
        recFps: state.recFps,
        recAutoMp4: state.recAutoMp4,
        recCountdown: state.recCountdown,
        recMic: state.recMic,
        recMicDevice: state.recMicDevice,
        recPhoneAudio: state.recPhoneAudio,
        recNoiseCancel: state.recNoiseCancel,
        recDeEcho: state.recDeEcho,
        recSysAudio: state.recSysAudio,
      }));
    } catch (_) {}
  }

  // ── OFFLINE / VERCEL INDEXEDDB STORAGE FOR PDF LIBRARY & RECORDINGS VAULT ──
  const StudioIDB = (() => {
    const DB_NAME = "PharmaCodeStudioDB";
    let dbPromise = null;
    function open() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error("No IndexedDB"));
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("recordings")) db.createObjectStore("recordings", { keyPath: "name" });
          if (!db.objectStoreNames.contains("pdfs")) db.createObjectStore("pdfs", { keyPath: "name" });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return dbPromise;
    }
    async function put(store, value) {
      const db = await open();
      return new Promise((res, rej) => {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).put(value);
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
      });
    }
    async function getAll(store) {
      const db = await open();
      return new Promise((res, rej) => {
        const tx = db.transaction(store, "readonly");
        const r = tx.objectStore(store).getAll();
        r.onsuccess = () => res(r.result || []);
        r.onerror = () => rej(r.error);
      });
    }
    async function del(store, key) {
      const db = await open();
      return new Promise((res, rej) => {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
      });
    }
    return { put, getAll, del };
  })();

  const pdfPane = document.getElementById("pdfPane");
  const pageInput = document.getElementById("pageInput");
  const pageTotal = document.getElementById("pageTotal");
  const hdrPageBadge = document.getElementById("hdrPageBadge");
  function syncHeaderPageBadge(p) {
    if (hdrPageBadge) hdrPageBadge.textContent = `P.${p}`;
  }
  const zoomLabel = document.getElementById("zoomLabel");
  const thumbsPane = document.getElementById("thumbsPane");
  const thumbsList = document.getElementById("thumbsList");
  const thumbsCount = document.getElementById("thumbsCount");
  const sketchWrap = document.getElementById("sketchWrap");
  const sketchHl = document.getElementById("sketchHl");
  const sketchInk = document.getElementById("sketchInk");
  const sketchLive = document.getElementById("sketchLive");
  const floatingInput = document.getElementById("floatingTextInput");
  const cursorIndicator = document.getElementById("cursorIndicator");
  const toastEl = document.getElementById("toast");

  function getRenderDpr() {
    const dev = window.devicePixelRatio || 1;
    if (state.pdfQuality === "crisp") return Math.max(dev, 2);
    return Math.min(Math.max(dev, 1.5), 1.75);
  }

  function getInkDpr() {
    return Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2);
  }

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 1850);
  }

  // ── COMPOSITOR-ONLY ALWAYS-VISIBLE CURSOR INDICATOR ───────────
  let cursorX = -200, cursorY = -200, cursorVisible = false, cursorRaf = 0;

  function updateCursorIndicatorVisual() {
    if (state.tool === "pan" || state.tool === "text" || state.tool === "move" || state.spaceHeld) {
      cursorVisible = false;
      cursorIndicator.style.display = "none";
      return;
    }
    if (state.tool === "laser") {
      cursorIndicator.style.width = "22px";
      cursorIndicator.style.height = "22px";
      cursorIndicator.style.borderRadius = "50%";
      cursorIndicator.style.background = "radial-gradient(circle, #FFFFFF 0%, #EF4444 45%, rgba(239,68,68,0) 75%)";
      cursorIndicator.style.border = "2px solid #EF4444";
      cursorIndicator.style.boxShadow = "0 0 14px #EF4444";
    } else if (state.tool === "spotlight") {
      cursorIndicator.style.width = "28px";
      cursorIndicator.style.height = "28px";
      cursorIndicator.style.borderRadius = "50%";
      cursorIndicator.style.background = "rgba(139, 92, 246, 0.14)";
      cursorIndicator.style.border = "2.5px solid #8B5CF6";
      cursorIndicator.style.boxShadow = "0 0 12px rgba(139, 92, 246, 0.65)";
    } else if (state.tool === "eraser") {
      cursorIndicator.style.width = "22px";
      cursorIndicator.style.height = "22px";
      cursorIndicator.style.borderRadius = "50%";
      cursorIndicator.style.background = "rgba(255,255,255,0.78)";
      cursorIndicator.style.border = "2px solid #1A2B6B";
      cursorIndicator.style.boxShadow = "0 2px 6px rgba(0,0,0,0.22)";
    } else {
      const sz = Math.max(12, state.width * 2.2);
      cursorIndicator.style.width = `${sz}px`;
      cursorIndicator.style.height = `${sz}px`;
      cursorIndicator.style.borderRadius = "50%";
      cursorIndicator.style.background = "transparent";
      cursorIndicator.style.border = `2px solid ${state.color}`;
      cursorIndicator.style.boxShadow = "0 0 0 1px rgba(255,255,255,0.85)";
    }
  }
  updateCursorIndicatorVisual();

  function commitCursorPosition() {
    cursorRaf = 0;
    if (!cursorVisible) {
      cursorIndicator.style.display = "none";
      return;
    }
    cursorIndicator.style.display = "block";
    cursorIndicator.style.transform = `translate3d(${cursorX}px, ${cursorY}px, 0) translate(-50%, -50%)`;
  }

  window.addEventListener("pointermove", (e) => {
    const overCanvas = e.target && (e.target.classList?.contains("live-layer") || e.target.id === "sketchLive");
    if (!overCanvas || state.tool === "pan" || state.tool === "text" || state.tool === "move" || state.spaceHeld) {
      if (cursorVisible) {
        cursorVisible = false;
        if (!cursorRaf) cursorRaf = requestAnimationFrame(commitCursorPosition);
      }
      return;
    }
    cursorVisible = true;
    cursorX = e.clientX;
    cursorY = e.clientY;
    if (!cursorRaf) cursorRaf = requestAnimationFrame(commitCursorPosition);
  }, { passive: true });

  // ── AUTO-SAVE PER PDF ─────────────────────────────────────────
  function storageKey() { return `pharmacode_studio_${state.docId}`; }
  function saveAnnotations() {
    try { localStorage.setItem(storageKey(), JSON.stringify(state.annotations)); } catch (_) {}
  }
  function loadSavedAnnotations() {
    try {
      const raw = localStorage.getItem(storageKey());
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          state.annotations = parsed;
          if (!state.annotations.board) state.annotations.board = [];
          return;
        }
      }
    } catch (_) {}
    state.annotations = { board: [] };
  }

  function getItems(key) {
    if (!state.annotations[key]) state.annotations[key] = [];
    return state.annotations[key];
  }

  function pushSnapshot(key) {
    state.undoStack.push({ key, items: JSON.parse(JSON.stringify(getItems(key))) });
    if (state.undoStack.length > 80) state.undoStack.shift();
    state.redoStack = [];
  }

  function undo() {
    if (!state.undoStack.length) return showToast("Nothing to undo");
    const snap = state.undoStack.pop();
    state.redoStack.push({ key: snap.key, items: JSON.parse(JSON.stringify(getItems(snap.key))) });
    state.annotations[snap.key] = snap.items;
    state.selection = null;
    if (snap.key === "board" && !snap.items.some((it) => it.templateTag)) setActiveStampBtn(null);
    saveAnnotations();
    redrawKey(snap.key);
    showToast("Undo");
  }

  function redo() {
    if (!state.redoStack.length) return showToast("Nothing to redo");
    const snap = state.redoStack.pop();
    state.undoStack.push({ key: snap.key, items: JSON.parse(JSON.stringify(getItems(snap.key))) });
    state.annotations[snap.key] = snap.items;
    state.selection = null;
    if (snap.key === "board" && !snap.items.some((it) => it.templateTag)) setActiveStampBtn(null);
    saveAnnotations();
    redrawKey(snap.key);
    showToast("Redo");
  }

  function getLayerCanvases(key) {
    if (key === "board") return { hlCanvas: sketchHl, inkCanvas: sketchInk, liveCanvas: sketchLive };
    const pageNum = Number(key.slice(1));
    const card = pdfPane.querySelector(`.page-card[data-page="${pageNum}"]`);
    if (!card) return null;
    return {
      hlCanvas: card.querySelector("canvas.hl-layer"),
      inkCanvas: card.querySelector("canvas.ink-layer"),
      liveCanvas: card.querySelector("canvas.live-layer"),
    };
  }

  function redrawKey(key, showSelection = true) {
    const layers = getLayerCanvases(key);
    if (!layers) return;
    redrawLayerPair(layers.hlCanvas, layers.inkCanvas, key, showSelection);
  }

  function redrawAll() {
    for (let p = 1; p <= state.numPages; p++) redrawKey("p" + p);
    redrawKey("board");
  }

  function isHighlightItem(item) {
    return item.kind === "highlightLine" || item.kind === "highlightPath";
  }

  function getSelectionBoxPx(key, w, h, dpr) {
    if (!state.selection || state.selection.key !== key || !state.selection.indices.length) return null;
    const items = getItems(key);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let any = false;
    for (const idx of state.selection.indices) {
      const it = items[idx];
      if (!it) continue;
      const b = PharmaSmartInk.getItemBoundsPx(it, w, h, dpr);
      minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
      any = true;
    }
    if (!any) return null;
    const bx1 = minX - 6 * dpr, by1 = minY - 6 * dpr;
    const bx2 = maxX + 6 * dpr, by2 = maxY + 6 * dpr;
    const cx = (bx1 + bx2) / 2, cy = (by1 + by2) / 2;
    return {
      minX, minY, maxX, maxY, bx1, by1, bx2, by2,
      handles: [
        { id: "nw", x: bx1, y: by1, cursor: "nwse-resize" },
        { id: "n",  x: cx,  y: by1, cursor: "ns-resize" },
        { id: "ne", x: bx2, y: by1, cursor: "nesw-resize" },
        { id: "e",  x: bx2, y: cy,  cursor: "ew-resize" },
        { id: "se", x: bx2, y: by2, cursor: "nwse-resize" },
        { id: "s",  x: cx,  y: by2, cursor: "ns-resize" },
        { id: "sw", x: bx1, y: by2, cursor: "nesw-resize" },
        { id: "w",  x: bx1, y: cy,  cursor: "ew-resize" },
      ],
    };
  }

  function hitSelectionHandle(key, px, py, canvas) {
    const dpr = canvas.clientWidth ? canvas.width / canvas.clientWidth : 1;
    const box = getSelectionBoxPx(key, canvas.width, canvas.height, dpr);
    if (!box) return null;
    const hitR = 13 * dpr;
    for (const h of box.handles) {
      if (Math.hypot(px - h.x, py - h.y) <= hitR) return { handle: h, box };
    }
    return null;
  }

  function redrawLayerPair(hlCanvas, inkCanvas, key, showSelection = true) {
    if (!inkCanvas || !inkCanvas.width || !inkCanvas.height) return;
    const inkCtx = inkCanvas.getContext("2d");
    inkCtx.clearRect(0, 0, inkCanvas.width, inkCanvas.height);

    const hlCtx = hlCanvas && hlCanvas.width ? hlCanvas.getContext("2d") : null;
    if (hlCtx) hlCtx.clearRect(0, 0, hlCanvas.width, hlCanvas.height);

    if (state.hideInk) return;
    const dpr = inkCanvas.clientWidth ? inkCanvas.width / inkCanvas.clientWidth : 1;
    const items = getItems(key);

    for (const item of items) {
      if (isHighlightItem(item) && hlCtx) {
        PharmaSmartInk.renderItem(hlCtx, item, hlCanvas.width, hlCanvas.height, dpr);
      } else {
        PharmaSmartInk.renderItem(inkCtx, item, inkCanvas.width, inkCanvas.height, dpr);
      }
    }

    // Selection bounding box + interactive resize handles
    if (showSelection) {
      const box = getSelectionBoxPx(key, inkCanvas.width, inkCanvas.height, dpr);
      if (box) {
        inkCtx.save();
        inkCtx.strokeStyle = "#4C6EF5";
        inkCtx.lineWidth = 2 * dpr;
        inkCtx.setLineDash([6 * dpr, 4 * dpr]);
        inkCtx.strokeRect(box.bx1, box.by1, box.bx2 - box.bx1, box.by2 - box.by1);
        inkCtx.setLineDash([]);
        for (const h of box.handles) {
          const isCorner = h.id.length === 2;
          inkCtx.fillStyle = isCorner ? "#4C6EF5" : "#FFFFFF";
          inkCtx.strokeStyle = isCorner ? "#FFFFFF" : "#4C6EF5";
          inkCtx.lineWidth = 2 * dpr;
          inkCtx.beginPath();
          inkCtx.arc(h.x, h.y, (isCorner ? 5.5 : 4.2) * dpr, 0, Math.PI * 2);
          inkCtx.fill();
          inkCtx.stroke();
        }
        inkCtx.restore();
      }
    }
  }

  function renderSpotlight(canvas, pt) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    const dpr = canvas.clientWidth ? w / canvas.clientWidth : 1;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.fillStyle = "rgba(15, 23, 62, 0.56)";
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "destination-out";
    const rx = 215 * dpr, ry = 108 * dpr;
    const grad = ctx.createRadialGradient(pt.x, pt.y, ry * 0.55, pt.x, pt.y, rx);
    grad.addColorStop(0, "rgba(0,0,0,1)");
    grad.addColorStop(0.75, "rgba(0,0,0,0.85)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(pt.x, pt.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ── CANVAS DRAWING HANDLERS (COALESCED + rAF + HAND PAN) ───────
  function attachCanvasHandlers(liveCanvas, inkCanvas, hlCanvas, key) {
    let drawing = false;
    let panning = false;
    let draggingSel = false;
    let resizingSel = false;
    let resizeHandleId = "";
    let resizeOrigNormBox = null;
    let resizeOrigItems = null;
    let dragMoved = false;
    let dragLastNorm = null;
    let panStartX = 0, panStartY = 0, scrollStartX = 0, scrollStartY = 0;
    let rawPts = [];
    let unsmoothedPts = [];
    let smoothedPt = null;
    let lastEraseTime = 0;
    let liveDrawRaf = 0;
    let moveRaf = 0;

    function getLocalPt(ev) {
      const rect = liveCanvas.getBoundingClientRect();
      return {
        x: (ev.clientX - rect.left) * (liveCanvas.width / Math.max(rect.width, 1)),
        y: (ev.clientY - rect.top) * (liveCanvas.height / Math.max(rect.height, 1)),
        cssX: ev.clientX,
        cssY: ev.clientY,
      };
    }

    function drawLiveFrame() {
      liveDrawRaf = 0;
      if (!drawing || rawPts.length === 0) return;
      const ctx = liveCanvas.getContext("2d");
      ctx.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
      const dpr = liveCanvas.clientWidth ? liveCanvas.width / liveCanvas.clientWidth : 1;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (state.dashed && state.tool !== "highlighter") ctx.setLineDash([10 * dpr, 8 * dpr]);
      if (state.tool === "highlighter") {
        // liveCanvas itself has CSS mix-blend-mode: multiply (.hl-mode), so source-over here stays vibrant!
        ctx.strokeStyle = state.hlColorMap[state.color] || "rgba(255, 240, 56, 0.82)";
        ctx.lineWidth = Math.max(20, state.width * 5) * dpr;
        PharmaSmartInk.strokeSmoothCurve(ctx, rawPts);
      } else if ((state.tool === "writePen" || state.tool === "smartPen") && state.smoothInk && !state.dashed) {
        PharmaSmartInk.renderPerfectFreehand(ctx, rawPts, state.color, state.width * dpr);
      } else {
        ctx.strokeStyle = state.color;
        ctx.lineWidth = state.width * dpr;
        PharmaSmartInk.strokeSmoothCurve(ctx, rawPts);
      }
      ctx.restore();
    }

    liveCanvas.style.cursor = "crosshair";

    liveCanvas.addEventListener("pointerdown", (e) => {
      // Hand pan on Scroll tool, Middle Mouse, or Space+Drag
      if (e.button === 1 || (e.button === 0 && (state.tool === "pan" || state.spaceHeld))) {
        if (key === "board") return;
        e.preventDefault();
        panning = true;
        panStartX = e.clientX;
        panStartY = e.clientY;
        scrollStartX = pdfPane.scrollLeft;
        scrollStartY = pdfPane.scrollTop;
        liveCanvas.style.cursor = "grabbing";
        liveCanvas.setPointerCapture(e.pointerId);
        return;
      }

      if (e.button !== 0) return;
      const pt = getLocalPt(e);

      // MOVE & RESIZE ANY SHAPE, TEMPLATE, TEXT OR HIGHLIGHT
      if (state.tool === "move") {
        // 1. Check resize handles first if selection exists on this canvas
        const hitH = hitSelectionHandle(key, pt.x, pt.y, liveCanvas);
        if (hitH) {
          const items = getItems(key);
          pushSnapshot(key);
          resizingSel = true;
          dragMoved = false;
          resizeHandleId = hitH.handle.id;
          resizeOrigNormBox = {
            minX: hitH.box.minX / liveCanvas.width,
            minY: hitH.box.minY / liveCanvas.height,
            maxX: hitH.box.maxX / liveCanvas.width,
            maxY: hitH.box.maxY / liveCanvas.height,
          };
          resizeOrigItems = state.selection.indices.map((idx) => JSON.parse(JSON.stringify(items[idx])));
          liveCanvas.style.cursor = hitH.handle.cursor;
          liveCanvas.setPointerCapture(e.pointerId);
          return;
        }

        const items = getItems(key);
        const dpr = liveCanvas.clientWidth ? liveCanvas.width / liveCanvas.clientWidth : 1;
        let hitIdx = -1;
        for (let i = items.length - 1; i >= 0; i--) {
          if (PharmaSmartInk.hitTestItem(items[i], pt.x, pt.y, liveCanvas.width, liveCanvas.height, 14 * dpr, dpr, true)) {
            hitIdx = i;
            break;
          }
        }
        const prevKey = state.selection?.key;
        if (hitIdx >= 0) {
          const hitItem = items[hitIdx];
          let indices = [hitIdx];
          if (hitItem.groupId) {
            indices = items.map((it, idx) => (it.groupId === hitItem.groupId ? idx : -1)).filter((idx) => idx >= 0);
          }
          state.selection = { key, indices };
          draggingSel = true;
          dragMoved = false;
          dragLastNorm = { x: pt.x / liveCanvas.width, y: pt.y / liveCanvas.height };
          liveCanvas.style.cursor = "grabbing";
          liveCanvas.setPointerCapture(e.pointerId);
        } else {
          state.selection = null;
        }
        if (prevKey && prevKey !== key) redrawKey(prevKey);
        redrawKey(key);
        return;
      }

      if (state.selection) {
        const oldK = state.selection.key;
        state.selection = null;
        redrawKey(oldK);
      }

      if (state.tool === "text") {
        e.preventDefault();
        e.stopPropagation();
        openInlineTextEditor(pt, liveCanvas, key);
        return;
      }

      liveCanvas.setPointerCapture(e.pointerId);
      drawing = true;
      smoothedPt = { x: pt.x, y: pt.y };
      rawPts = [smoothedPt];
      unsmoothedPts = [{ x: pt.x, y: pt.y }];

      if (state.tool === "spotlight") {
        renderSpotlight(liveCanvas, pt);
        return;
      }
      if (state.tool === "eraser") {
        pushSnapshot(key);
        eraseAt(pt.x, pt.y, liveCanvas, key);
      } else if (state.tool === "laser") {
        state.lasers.push({
          canvas: liveCanvas,
          pts: [{ x: pt.x, y: pt.y, t: performance.now() }],
        });
        startLaserLoop();
      }
    });

    liveCanvas.addEventListener("pointermove", (e) => {
      if (panning) {
        pdfPane.scrollLeft = scrollStartX - (e.clientX - panStartX);
        pdfPane.scrollTop = scrollStartY - (e.clientY - panStartY);
        return;
      }

      if (resizingSel && state.selection && state.selection.key === key && resizeOrigNormBox) {
        const pt = getLocalPt(e);
        const nx = pt.x / liveCanvas.width;
        const ny = pt.y / liveCanvas.height;
        const ob = resizeOrigNormBox;
        const origW = Math.max(ob.maxX - ob.minX, 0.015);
        const origH = Math.max(ob.maxY - ob.minY, 0.015);
        const hid = resizeHandleId;
        const anchorX = hid.includes("w") ? ob.maxX : ob.minX;
        const anchorY = hid.includes("n") ? ob.maxY : ob.minY;
        const newW = hid.includes("e") ? Math.max(0.025, nx - anchorX) : hid.includes("w") ? Math.max(0.025, anchorX - nx) : origW;
        const newH = hid.includes("s") ? Math.max(0.025, ny - anchorY) : hid.includes("n") ? Math.max(0.025, anchorY - ny) : origH;
        const sx = newW / origW;
        const sy = newH / origH;
        const items = getItems(key);
        dragMoved = true;
        state.selection.indices.forEach((idx, k) => {
          PharmaSmartInk.scaleItemFromSnapshot(resizeOrigItems[k], items[idx], anchorX, anchorY, sx, sy);
        });
        if (!moveRaf) {
          moveRaf = requestAnimationFrame(() => {
            moveRaf = 0;
            redrawLayerPair(hlCanvas, inkCanvas, key);
          });
        }
        return;
      }

      if (draggingSel && state.selection && state.selection.key === key) {
        const pt = getLocalPt(e);
        const nx = pt.x / liveCanvas.width;
        const ny = pt.y / liveCanvas.height;
        const dx = nx - dragLastNorm.x;
        const dy = ny - dragLastNorm.y;
        if (Math.abs(dx) > 1e-5 || Math.abs(dy) > 1e-5) {
          if (!dragMoved) {
            pushSnapshot(key);
            dragMoved = true;
          }
          const items = getItems(key);
          for (const idx of state.selection.indices) {
            PharmaSmartInk.translateItem(items[idx], dx, dy);
          }
          dragLastNorm = { x: nx, y: ny };
          if (!moveRaf) {
            moveRaf = requestAnimationFrame(() => {
              moveRaf = 0;
              redrawLayerPair(hlCanvas, inkCanvas, key);
            });
          }
        }
        return;
      }

      const pt = getLocalPt(e);

      // Show resize cursor when hovering handles in Move mode
      if (state.tool === "move" && !drawing) {
        const hitH = hitSelectionHandle(key, pt.x, pt.y, liveCanvas);
        liveCanvas.style.cursor = hitH ? hitH.handle.cursor : "move";
        return;
      }

      if (state.tool === "spotlight") {
        if (!liveDrawRaf) {
          liveDrawRaf = requestAnimationFrame(() => {
            liveDrawRaf = 0;
            renderSpotlight(liveCanvas, pt);
          });
        }
        return;
      }
      if (!drawing) return;

      if (state.tool === "eraser") {
        const now = performance.now();
        if (now - lastEraseTime > 16) {
          eraseAt(pt.x, pt.y, liveCanvas, key);
          lastEraseTime = now;
        }
        return;
      }

      if (state.tool === "laser") {
        const active = state.lasers[state.lasers.length - 1];
        if (active) active.pts.push({ x: pt.x, y: pt.y, t: performance.now() });
        startLaserLoop();
        return;
      }

      const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
      const stab = (state.tool === "writePen" || state.tool === "smartPen") ? state.stabilizerLevel : 0.35;
      for (const ce of events) {
        const cpt = getLocalPt(ce);
        unsmoothedPts.push({ x: cpt.x, y: cpt.y });
        smoothedPt = PharmaSmartInk.stabilizePoint(smoothedPt, cpt, stab);
        rawPts.push(smoothedPt);
      }
      if (!liveDrawRaf) liveDrawRaf = requestAnimationFrame(drawLiveFrame);
    });

    liveCanvas.addEventListener("pointerleave", () => {
      if (state.tool === "spotlight" && !drawing) {
        liveCanvas.getContext("2d").clearRect(0, 0, liveCanvas.width, liveCanvas.height);
      }
    });

    function finishStroke(e) {
      if (panning) {
        panning = false;
        try { liveCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
        liveCanvas.style.cursor = (state.tool === "pan" || state.spaceHeld) ? "grab" : "crosshair";
        return;
      }
      if (resizingSel) {
        resizingSel = false;
        resizeOrigNormBox = null;
        resizeOrigItems = null;
        if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
        try { liveCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
        liveCanvas.style.cursor = "move";
        if (dragMoved) {
          saveAnnotations();
          redrawLayerPair(hlCanvas, inkCanvas, key);
        } else {
          state.undoStack.pop();
        }
        return;
      }
      if (draggingSel) {
        draggingSel = false;
        if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
        try { liveCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
        liveCanvas.style.cursor = "move";
        if (dragMoved) {
          saveAnnotations();
          redrawLayerPair(hlCanvas, inkCanvas, key);
        }
        return;
      }
      if (!drawing) return;
      drawing = false;
      if (liveDrawRaf) { cancelAnimationFrame(liveDrawRaf); liveDrawRaf = 0; }
      try { liveCanvas.releasePointerCapture(e.pointerId); } catch (_) {}

      if (state.tool === "spotlight" || state.tool === "eraser" || state.tool === "laser") return;

      liveCanvas.getContext("2d").clearRect(0, 0, liveCanvas.width, liveCanvas.height);
      const isHl = state.tool === "highlighter";
      const strokeColor = isHl ? (state.hlColorMap[state.color] || "rgba(255, 240, 56, 0.82)") : state.color;
      const strokeWidth = isHl ? Math.max(20, state.width * 5) : state.width;

      const item = PharmaSmartInk.classifyAndConvert(
        state.tool === "smartPen" ? unsmoothedPts : rawPts,
        liveCanvas.width,
        liveCanvas.height,
        {
          tool: state.tool,
          color: strokeColor,
          width: strokeWidth,
          magicFix: state.magicFix,
          straightHighlight: state.magicFix,
          dashed: state.dashed,
          smoothInk: state.smoothInk && !state.dashed,
        }
      );

      if (item) {
        pushSnapshot(key);
        getItems(key).push(item);
        saveAnnotations();
        if (state.hideInk) {
          state.hideInk = false;
          const toggleInkBtn = document.getElementById("btnToggleInk");
          toggleInkBtn.querySelector("span").innerHTML = 'Hide<span class="tb-hide-sm"> Ink</span>';
          toggleInkBtn.classList.remove("active");
        }
        redrawLayerPair(hlCanvas, inkCanvas, key);
        if (item.shapeLabel) showToast(`Snapped: ${item.shapeLabel}`);
      }
      rawPts = [];
      unsmoothedPts = [];
    }

    liveCanvas.addEventListener("pointerup", finishStroke);
    liveCanvas.addEventListener("pointercancel", finishStroke);
  }

  function eraseAt(px, py, canvas, key) {
    const items = getItems(key);
    const dpr = canvas.clientWidth ? canvas.width / canvas.clientWidth : 1;
    let changed = false;
    for (let i = items.length - 1; i >= 0; i--) {
      if (PharmaSmartInk.hitTestItem(items[i], px, py, canvas.width, canvas.height, 16 * dpr, dpr)) {
        items.splice(i, 1);
        changed = true;
      }
    }
    if (changed) { saveAnnotations(); redrawKey(key); }
  }

  // ── INLINE TEXT EDITOR (AUTO-GROW + ZOOM-PROPORTIONAL) ────────
  let pendingText = null;
  let textOpenedAt = 0;

  function openInlineTextEditor(pt, liveCanvas, key) {
    if (pendingText) commitPendingText();
    const fontSize = Math.max(20, state.width * 5.2);
    floatingInput.style.display = "block";
    floatingInput.style.left = `${Math.max(16, Math.min(window.innerWidth - 260, pt.cssX))}px`;
    floatingInput.style.top = `${Math.max(76, Math.min(window.innerHeight - 90, pt.cssY - fontSize * 0.7))}px`;
    floatingInput.style.color = state.color;
    floatingInput.style.fontFamily = state.handwritingFont ? "'Caveat', cursive" : "'Nunito', sans-serif";
    floatingInput.style.fontSize = `${fontSize}px`;
    floatingInput.style.fontWeight = "700";
    floatingInput.style.height = "auto";
    floatingInput.value = "";
    textOpenedAt = performance.now();
    const cssH = Math.max(liveCanvas.clientHeight || 800, 1);
    pendingText = {
      normX: pt.x / liveCanvas.width,
      normY: pt.y / liveCanvas.height,
      key,
      fontSize,
      normH: fontSize / cssH,
    };
    floatingInput.focus();
    setTimeout(() => floatingInput.focus(), 20);
  }

  floatingInput.addEventListener("input", () => {
    floatingInput.style.height = "auto";
    floatingInput.style.height = `${Math.min(220, floatingInput.scrollHeight)}px`;
  });

  function commitPendingText() {
    if (!pendingText) return;
    const txt = floatingInput.value.trim();
    const info = pendingText;
    pendingText = null;
    floatingInput.style.display = "none";
    if (!txt) return;
    pushSnapshot(info.key);
    // Clamp horizontal position so typed notes never overflow past the right edge of PDF/board
    let safeX = info.normX;
    let safeY = info.normY;
    const layers = getLayerCanvases(info.key);
    if (layers?.inkCanvas && layers.inkCanvas.width > 1) {
      const c = layers.inkCanvas;
      const dpr = c.clientWidth ? c.width / c.clientWidth : 1;
      const tCtx = c.getContext("2d");
      tCtx.save();
      tCtx.font = `700 ${info.fontSize * dpr}px ${state.handwritingFont ? "'Caveat', cursive" : "'Nunito', sans-serif"}`;
      const pillW = Math.min(c.width * 0.92, tCtx.measureText(txt).width + 20 * dpr);
      tCtx.restore();
      const maxNormX = Math.max(0.02, 1 - (pillW + 10 * dpr) / Math.max(c.width, 1));
      safeX = Math.max(0.02, Math.min(maxNormX, info.normX));
      safeY = Math.max(0.03, Math.min(0.95, info.normY));
    }
    getItems(info.key).push({
      kind: "text",
      x: safeX,
      y: safeY,
      text: txt,
      color: state.color,
      fontSize: info.fontSize,
      normH: info.normH,
      handwriting: state.handwritingFont,
      pillBg: true,
    });
    saveAnnotations();
    redrawKey(info.key);
  }

  floatingInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commitPendingText(); }
    else if (e.key === "Escape") { pendingText = null; floatingInput.style.display = "none"; }
  });
  floatingInput.addEventListener("blur", () => {
    if (performance.now() - textOpenedAt < 180) { floatingInput.focus(); return; }
    commitPendingText();
  });

  // ── IDLE-SAFE LASER ANIMATION LOOP ────────────────────────────
  function laserLoop() {
    state.laserRafId = 0;
    const now = performance.now();
    const activeByCanvas = new Map();

    state.lasers = state.lasers.filter((tr) => {
      tr.pts = tr.pts.filter((p) => now - p.t < 1100);
      if (tr.pts.length > 0) {
        if (!activeByCanvas.has(tr.canvas)) activeByCanvas.set(tr.canvas, []);
        activeByCanvas.get(tr.canvas).push(tr);
        return true;
      }
      tr.canvas.getContext("2d").clearRect(0, 0, tr.canvas.width, tr.canvas.height);
      return false;
    });

    for (const [canvas, trails] of activeByCanvas.entries()) {
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const dpr = canvas.clientWidth ? canvas.width / canvas.clientWidth : 1;
      const laserHex = /^#[0-9a-f]{6}$/i.test(state.color) ? state.color : "#EF4444";
      for (const tr of trails) {
        const col = tr.color || laserHex;
        for (let i = 1; i < tr.pts.length; i++) {
          const p0 = tr.pts[i - 1], p1 = tr.pts[i];
          const alpha = Math.max(0, 1 - (now - p1.t) / 1100);
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = col;
          ctx.shadowColor = col; ctx.shadowBlur = 14 * dpr;
          ctx.lineWidth = (6 * alpha + 2) * dpr; ctx.lineCap = "round";
          ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
          ctx.restore();
        }
      }
    }
    if (state.lasers.length > 0) {
      state.laserRafId = requestAnimationFrame(laserLoop);
    }
  }

  function startLaserLoop() {
    if (!state.laserRafId && state.lasers.length > 0) {
      state.laserRafId = requestAnimationFrame(laserLoop);
    }
  }

  // ── VIRTUALIZED ZERO-LAG PDF RENDERER & LAZY THUMBNAILS ────────
  async function loadPdfFromUrlOrBytes(source, docId, titleText) {
    showToast("Loading PDF...");
    state.renderEpoch++;
    cancelAllPdfRenders();

    state.docId = docId || "custom.pdf";
    loadSavedAnnotations();
    state.selection = null;
    if (pendingText) { pendingText = null; floatingInput.style.display = "none"; }
    state.undoStack = [];
    state.redoStack = [];

    const loadingTask = pdfjsLib.getDocument(source);
    state.pdfDoc = await loadingTask.promise;
    state.numPages = state.pdfDoc.numPages;
    state.pageBaseSizes = [];
    state.renderedPages.clear();
    state.renderedThumbs.clear();

    // Measure exact page 1 dimensions immediately, and query page base sizes cleanly
    for (let p = 1; p <= state.numPages; p++) {
      const pg = await state.pdfDoc.getPage(p);
      const vp = pg.getViewport({ scale: 1.0 });
      state.pageBaseSizes.push({ width: vp.width, height: vp.height });
    }

    // Auto-fit on compact viewports (e.g. 1093px laptops) when current scale would cause horizontal clipping
    if (state.pageBaseSizes.length && pdfPane.clientWidth > 120) {
      const availW = Math.max(260, pdfPane.clientWidth - 48);
      const page1W = state.pageBaseSizes[0].width;
      if (page1W * state.scale > availW && !savedPrefs.scale) {
        state.scale = +Math.min(1.4, Math.max(0.6, availW / page1W)).toFixed(2);
      } else if (window.innerWidth <= 1180 && page1W * state.scale > pdfPane.clientWidth - 20) {
        state.scale = +Math.min(state.scale, Math.max(0.6, availW / page1W)).toFixed(2);
      }
    }

    pageTotal.textContent = String(state.numPages);
    thumbsCount.textContent = String(state.numPages);
    pageInput.max = String(state.numPages);
    pageInput.value = "1";
    state.currentPage = 1;
    syncHeaderPageBadge(1);
    if (titleText) document.getElementById("lectureTitle").value = titleText;

    buildThumbShells();
    buildPdfShells();
    redrawKey("board");
    showToast(`Ready — ${state.numPages} pages (Zero-Lag Mode)`);
  }

  function cancelAllPdfRenders() {
    for (const entry of state.pageRenderTasks.values()) {
      try { (entry.task || entry).cancel(); } catch (_) {}
    }
    state.pageRenderTasks.clear();
  }

  function buildThumbShells() {
    if (state.thumbObserver) state.thumbObserver.disconnect();
    thumbsList.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (let p = 1; p <= state.numPages; p++) {
      const item = document.createElement("div");
      item.className = "thumb-item" + (p === state.currentPage ? " active" : "");
      item.dataset.page = String(p);
      const base = state.pageBaseSizes[p - 1] || { width: 600, height: 800 };
      const c = document.createElement("canvas");
      c.width = Math.round(base.width * 0.22);
      c.height = Math.round(base.height * 0.22);
      const label = document.createElement("span");
      label.textContent = `Page ${p}`;
      item.appendChild(c); item.appendChild(label);
      item.addEventListener("click", () => scrollToPage(p));
      frag.appendChild(item);
    }
    thumbsList.appendChild(frag);

    state.thumbObserver = new IntersectionObserver((entries) => {
      if (thumbsPane.classList.contains("hidden")) return;
      for (const entry of entries) {
        if (entry.isIntersecting) renderThumbnail(Number(entry.target.dataset.page));
      }
    }, { root: thumbsList, rootMargin: "300px 0px" });

    for (const el of thumbsList.querySelectorAll(".thumb-item")) {
      state.thumbObserver.observe(el);
    }
  }

  async function renderThumbnail(p) {
    if (state.renderedThumbs.has(p) || !state.pdfDoc) return;
    state.renderedThumbs.add(p);
    const item = thumbsList.querySelector(`.thumb-item[data-page="${p}"]`);
    if (!item) return;
    const c = item.querySelector("canvas");
    try {
      const page = await state.pdfDoc.getPage(p);
      const vp = page.getViewport({ scale: 0.22 });
      c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    } catch (_) {
      state.renderedThumbs.delete(p);
    }
  }

  function buildPdfShells() {
    if (state.pageObserver) state.pageObserver.disconnect();
    pdfPane.innerHTML = "";
    state.renderedPages.clear();

    const frag = document.createDocumentFragment();
    for (let p = 1; p <= state.numPages; p++) {
      const base = state.pageBaseSizes[p - 1] || { width: 600, height: 800 };
      const w = base.width * state.scale;
      const h = base.height * state.scale;

      const card = document.createElement("div");
      card.className = "page-card";
      card.dataset.page = String(p);
      card.dataset.rendered = "0";
      card.style.width = `${w}px`;
      card.style.height = `${h}px`;

      const placeholder = document.createElement("div");
      placeholder.className = "page-placeholder";
      placeholder.textContent = `Rendering Page ${p}...`;
      card.appendChild(placeholder);

      const renderCanvas = document.createElement("canvas");
      renderCanvas.className = "pdf-render";
      renderCanvas.width = 1; renderCanvas.height = 1;
      renderCanvas.style.width = `${w}px`;
      renderCanvas.style.height = `${h}px`;

      const hlCanvas = document.createElement("canvas");
      hlCanvas.className = "hl-layer";
      hlCanvas.width = 1; hlCanvas.height = 1;

      const inkCanvas = document.createElement("canvas");
      inkCanvas.className = "ink-layer";
      inkCanvas.width = 1; inkCanvas.height = 1;

      const liveCanvas = document.createElement("canvas");
      liveCanvas.className = "live-layer";
      liveCanvas.width = 1; liveCanvas.height = 1;

      card.appendChild(renderCanvas);
      card.appendChild(hlCanvas);
      card.appendChild(inkCanvas);
      card.appendChild(liveCanvas);
      attachCanvasHandlers(liveCanvas, inkCanvas, hlCanvas, "p" + p);
      frag.appendChild(card);
    }
    pdfPane.appendChild(frag);
    zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;

    state.pageObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const p = Number(entry.target.dataset.page);
          ensurePageRendered(p, state.renderEpoch);
        }
      }
    }, { root: pdfPane, rootMargin: "900px 0px" });

    for (const card of pdfPane.querySelectorAll(".page-card")) {
      state.pageObserver.observe(card);
    }

    // Prioritize current page + neighbors synchronously right away
    ensurePageRendered(state.currentPage, state.renderEpoch);
    if (state.currentPage < state.numPages) ensurePageRendered(state.currentPage + 1, state.renderEpoch);
    if (state.currentPage > 1) ensurePageRendered(state.currentPage - 1, state.renderEpoch);
  }

  const renderQueue = [];
  const activeRenderPromises = new Map();
  let activeRenderCount = 0;
  const MAX_CONCURRENT_RENDERS = 2;

  function enqueuePageRender(p, epoch) {
    if (!state.pdfDoc || p < 1 || p > state.numPages || epoch !== state.renderEpoch) return Promise.resolve();
    if (state.renderedPages.has(p)) return Promise.resolve();
    const activeKey = `${p}_${epoch}`;
    if (activeRenderPromises.has(activeKey)) return activeRenderPromises.get(activeKey);

    const idx = renderQueue.findIndex((item) => item.p === p && item.epoch === epoch);
    if (idx !== -1) return renderQueue[idx].promise;

    let resolveFn;
    const promise = new Promise((res) => { resolveFn = res; });
    renderQueue.push({ p, epoch, resolveFn, promise });
    pumpRenderQueue();
    return promise;
  }

  function pumpRenderQueue() {
    while (activeRenderCount < MAX_CONCURRENT_RENDERS && renderQueue.length > 0) {
      // Drop stale epochs
      while (renderQueue.length && renderQueue[0].epoch !== state.renderEpoch) {
        const stale = renderQueue.shift();
        stale.resolveFn();
      }
      if (!renderQueue.length) break;
      // Pick page closest to currentPage for instant scroll responsiveness
      let bestIdx = 0;
      let bestDist = Math.abs(renderQueue[0].p - state.currentPage);
      for (let i = 1; i < renderQueue.length; i++) {
        if (renderQueue[i].epoch !== state.renderEpoch) continue;
        const d = Math.abs(renderQueue[i].p - state.currentPage);
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      }
      const job = renderQueue.splice(bestIdx, 1)[0];
      if (!job || job.epoch !== state.renderEpoch) { job?.resolveFn(); continue; }
      const activeKey = `${job.p}_${job.epoch}`;
      activeRenderCount++;
      activeRenderPromises.set(activeKey, job.promise);
      executePageRender(job.p, job.epoch).finally(() => {
        activeRenderCount--;
        activeRenderPromises.delete(activeKey);
        job.resolveFn();
        pumpRenderQueue();
      });
    }
  }

  async function ensurePageRendered(p, epoch) {
    return enqueuePageRender(p, epoch);
  }

  async function executePageRender(p, epoch) {
    if (!state.pdfDoc || p < 1 || p > state.numPages || epoch !== state.renderEpoch) return;
    if (state.renderedPages.has(p)) return;

    const existing = state.pageRenderTasks.get(p);
    if (existing) {
      if (existing.epoch === epoch) return;
      try { existing.task.cancel(); } catch (_) {}
      state.pageRenderTasks.delete(p);
    }

    const card = pdfPane.querySelector(`.page-card[data-page="${p}"]`);
    if (!card) return;

    const base = state.pageBaseSizes[p - 1];
    const renderDpr = getRenderDpr();
    const inkDpr = getInkDpr();
    const cssW = base.width * state.scale;
    const cssH = base.height * state.scale;

    const renderCanvas = card.querySelector("canvas.pdf-render");
    const hlCanvas = card.querySelector("canvas.hl-layer");
    const inkCanvas = card.querySelector("canvas.ink-layer");
    const liveCanvas = card.querySelector("canvas.live-layer");

    const targetInkW = Math.floor(cssW * inkDpr);
    const targetInkH = Math.floor(cssH * inkDpr);
    if (inkCanvas.width !== targetInkW || inkCanvas.height !== targetInkH) {
      if (hlCanvas) { hlCanvas.width = targetInkW; hlCanvas.height = targetInkH; }
      inkCanvas.width = targetInkW;
      inkCanvas.height = targetInkH;
      liveCanvas.width = targetInkW;
      liveCanvas.height = targetInkH;
      redrawLayerPair(hlCanvas, inkCanvas, "p" + p);
    }

    // Render into dedicated offscreen canvas so rapid zoom never conflicts or blanks the visible page!
    const offCanvas = document.createElement("canvas");
    offCanvas.width = Math.floor(cssW * renderDpr);
    offCanvas.height = Math.floor(cssH * renderDpr);

    try {
      const page = await state.pdfDoc.getPage(p);
      if (epoch !== state.renderEpoch) return;
      const viewport = page.getViewport({ scale: state.scale });
      const offCtx = offCanvas.getContext("2d", { alpha: false });
      offCtx.fillStyle = "#FFFFFF";
      offCtx.fillRect(0, 0, offCanvas.width, offCanvas.height);
      offCtx.setTransform(renderDpr, 0, 0, renderDpr, 0, 0);

      const renderTask = page.render({ canvasContext: offCtx, viewport });
      state.pageRenderTasks.set(p, { epoch, task: renderTask });
      await renderTask.promise;
      if (state.pageRenderTasks.get(p)?.task === renderTask) {
        state.pageRenderTasks.delete(p);
      }

      if (epoch !== state.renderEpoch) return;
      renderCanvas.width = offCanvas.width;
      renderCanvas.height = offCanvas.height;
      renderCanvas.style.width = `${cssW}px`;
      renderCanvas.style.height = `${cssH}px`;
      renderCanvas.getContext("2d", { alpha: false }).drawImage(offCanvas, 0, 0);

      state.renderedPages.add(p);
      card.dataset.rendered = "1";
      recycleFarPages();
    } catch (_) {
      if (state.pageRenderTasks.get(p)?.epoch === epoch) {
        state.pageRenderTasks.delete(p);
      }
    }
  }

  function recycleFarPages() {
    if (state.numPages <= 28) return;
    for (const p of Array.from(state.renderedPages)) {
      if (Math.abs(p - state.currentPage) > 15) {
        const card = pdfPane.querySelector(`.page-card[data-page="${p}"]`);
        if (card) {
          const rc = card.querySelector("canvas.pdf-render");
          if (rc) { rc.width = 1; rc.height = 1; }
          card.dataset.rendered = "0";
        }
        state.renderedPages.delete(p);
      }
    }
  }

  async function applyZoom(newScale) {
    if (!state.pdfDoc) return;
    const clamped = Math.min(2.2, Math.max(0.6, +newScale.toFixed(2)));
    if (clamped === state.scale) return;

    const midRatio = (pdfPane.scrollTop + pdfPane.clientHeight / 2) / Math.max(pdfPane.scrollHeight, 1);
    state.scale = clamped;
    savePrefs();
    state.renderEpoch++;
    for (const entry of state.pageRenderTasks.values()) {
      try { entry.task.cancel(); } catch (_) {}
    }
    state.pageRenderTasks.clear();
    state.renderedPages.clear();

    zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;

    for (const card of pdfPane.querySelectorAll(".page-card")) {
      const p = Number(card.dataset.page);
      const base = state.pageBaseSizes[p - 1];
      const w = base.width * state.scale;
      const h = base.height * state.scale;
      card.style.width = `${w}px`;
      card.style.height = `${h}px`;
      const rc = card.querySelector("canvas.pdf-render");
      rc.style.width = `${w}px`;
      rc.style.height = `${h}px`;
      // Only resize GPU ink/highlight canvases for pages near viewport; far pages resize lazily on scroll
      if (Math.abs(p - state.currentPage) <= 6) {
        const hl = card.querySelector("canvas.hl-layer");
        const ic = card.querySelector("canvas.ink-layer");
        const lc = card.querySelector("canvas.live-layer");
        if (ic && lc) {
          const inkDpr = getInkDpr();
          const iw = Math.floor(w * inkDpr), ih = Math.floor(h * inkDpr);
          if (hl) { hl.width = iw; hl.height = ih; }
          ic.width = iw; ic.height = ih;
          lc.width = iw; lc.height = ih;
          if (Math.abs(p - state.currentPage) <= 2) redrawLayerPair(hl, ic, "p" + p);
        }
      }
    }

    pdfPane.scrollTop = Math.max(0, midRatio * pdfPane.scrollHeight - pdfPane.clientHeight / 2);

    const startP = Math.max(1, state.currentPage - 1);
    const endP = Math.min(state.numPages, state.currentPage + 2);
    for (let p = startP; p <= endP; p++) {
      ensurePageRendered(p, state.renderEpoch);
    }
  }

  let programmaticScrollUntil = 0;
  function scrollToPage(p) {
    const target = Math.max(1, Math.min(state.numPages, p));
    const card = pdfPane.querySelector(`.page-card[data-page="${target}"]`);
    if (card) {
      const jump = Math.abs(target - state.currentPage) > 3;
      programmaticScrollUntil = performance.now() + (jump ? 120 : 600);
      state.currentPage = target;
      pageInput.value = String(target);
      syncHeaderPageBadge(target);
      thumbsList.querySelectorAll(".thumb-item").forEach((t) => {
        t.classList.toggle("active", Number(t.dataset.page) === target);
      });
      card.scrollIntoView({ behavior: jump ? "auto" : "smooth", block: "start" });
      ensurePageRendered(target, state.renderEpoch);
    }
  }

  // rAF-throttled scroll tracking
  let scrollRaf = 0;
  pdfPane.addEventListener("scroll", () => {
    if (pendingText && pendingText.key !== "board") commitPendingText();
    if (performance.now() < programmaticScrollUntil) return;
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      const paneRect = pdfPane.getBoundingClientRect();
      const midY = paneRect.top + paneRect.height * 0.45;
      for (const c of pdfPane.querySelectorAll(".page-card")) {
        const r = c.getBoundingClientRect();
        if (r.top <= midY && r.bottom >= midY) {
          const p = Number(c.dataset.page);
          if (p !== state.currentPage) {
            state.currentPage = p;
            pageInput.value = String(p);
            syncHeaderPageBadge(p);
            thumbsList.querySelectorAll(".thumb-item").forEach((t) => {
              t.classList.toggle("active", Number(t.dataset.page) === p);
            });
            ensurePageRendered(p, state.renderEpoch);
            if (p < state.numPages) ensurePageRendered(p + 1, state.renderEpoch);
          }
          break;
        }
      }
    });
  }, { passive: true });

  // Ctrl + Wheel smooth zoom
  let wheelZoomTimer = null;
  let pendingScale = null;
  pdfPane.addEventListener("wheel", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const base = pendingScale ?? state.scale;
    const step = e.deltaY < 0 ? 0.1 : -0.1;
    pendingScale = Math.min(2.2, Math.max(0.6, +(base + step).toFixed(2)));
    zoomLabel.textContent = `${Math.round(pendingScale * 100)}%`;
    clearTimeout(wheelZoomTimer);
    wheelZoomTimer = setTimeout(() => {
      const target = pendingScale;
      pendingScale = null;
      applyZoom(target);
    }, 65);
  }, { passive: false });

  pageInput.addEventListener("change", () => scrollToPage(Number(pageInput.value) || 1));

  // ── SKETCH BOARD ──────────────────────────────────────────────
  function resizeSketchBoard() {
    const rect = sketchWrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = getInkDpr();
    const sw = Math.floor(rect.width * dpr);
    const sh = Math.floor(rect.height * dpr);
    if (sketchHl) { sketchHl.width = sw; sketchHl.height = sh; }
    sketchInk.width = sw;
    sketchInk.height = sh;
    sketchLive.width = sw;
    sketchLive.height = sh;
    redrawKey("board");
  }
  window.addEventListener("resize", resizeSketchBoard);
  resizeSketchBoard();
  attachCanvasHandlers(sketchLive, sketchInk, sketchHl, "board");

  function setActiveStampBtn(btnId) {
    document.querySelectorAll("#stampVenn, #stampBox, #stampTable").forEach((b) => {
      b.classList.toggle("active", b.id === btnId);
    });
  }

  function isLegacyStamp(it) {
    if (!it) return false;
    if (it.kind === "ellipse" && it.rx === 0.21 && it.ry === 0.14) return true;
    if (it.kind === "rect" && it.x === 0.12 && it.w === 0.76 && it.h === 0.16) return true;
    if (it.kind === "arrow" && it.p1?.x === 0.5 && it.p2?.x === 0.5 && it.p1?.y === 0.32) return true;
    if (it.kind === "rect" && it.x === 0.08 && it.w === 0.84 && it.h === 0.46) return true;
    if (it.kind === "line" && it.p1?.x === 0.08 && it.p2?.x === 0.92 && it.p1?.y === 0.30) return true;
    if (it.kind === "line" && it.p1?.x === 0.50 && it.p1?.y === 0.20 && it.p2?.y === 0.66) return true;
    return false;
  }

  function applyBoardTemplate(tag, btnId, makeItems, label) {
    pushSnapshot("board");
    const board = getItems("board");
    // Remove previous template (and any pre-v5 legacy untagged stamps) so templates never overlap!
    const kept = board.filter((it) => !it.templateTag && !isLegacyStamp(it));
    const gid = `tpl_${tag}_${Date.now()}`;
    const newItems = makeItems().map((it) => ({ ...it, templateTag: tag, groupId: gid }));
    const startIdx = kept.length;
    state.annotations.board = kept.concat(newItems);
    state.selection = { key: "board", indices: newItems.map((_, k) => startIdx + k) };
    setActiveStampBtn(btnId);
    saveAnnotations();
    redrawKey("board");
    showToast(`${label} — Drag center to Move, Drag corners to Resize`);
  }

  document.getElementById("stampVenn").addEventListener("click", () => {
    applyBoardTemplate("venn", "stampVenn", () => [
      { kind: "ellipse", cx: 0.36, cy: 0.34, rx: 0.21, ry: 0.14, color: "#10B981", width: 3.5 },
      { kind: "ellipse", cx: 0.64, cy: 0.34, rx: 0.21, ry: 0.14, color: "#EC4899", width: 3.5 },
      { kind: "ellipse", cx: 0.50, cy: 0.52, rx: 0.21, ry: 0.14, color: "#4C6EF5", width: 3.5 },
    ], "3-Circle Venn");
  });
  document.getElementById("stampBox").addEventListener("click", () => {
    applyBoardTemplate("box", "stampBox", () => [
      { kind: "rect", x: 0.12, y: 0.16, w: 0.76, h: 0.16, color: "#1A2B6B", width: 3.5 },
      { kind: "arrow", p1: { x: 0.50, y: 0.32 }, p2: { x: 0.50, y: 0.42 }, color: "#EF4444", width: 3.5 },
      { kind: "rect", x: 0.12, y: 0.43, w: 0.76, h: 0.16, color: "#4C6EF5", width: 3.5 },
    ], "Flowchart Boxes");
  });
  document.getElementById("stampTable").addEventListener("click", () => {
    applyBoardTemplate("table", "stampTable", () => [
      { kind: "rect", x: 0.08, y: 0.20, w: 0.84, h: 0.46, color: "#1A2B6B", width: 3.5 },
      { kind: "line", p1: { x: 0.08, y: 0.30 }, p2: { x: 0.92, y: 0.30 }, color: "#1A2B6B", width: 3 },
      { kind: "line", p1: { x: 0.50, y: 0.20 }, p2: { x: 0.50, y: 0.66 }, color: "#1A2B6B", width: 3 },
    ], "2-Column Table");
  });

  // ── TOOLS & DOCK ──────────────────────────────────────────────
  function selectTool(t) {
    if (pendingText && t !== "text") commitPendingText();
    if (t !== "move" && state.selection) {
      const oldK = state.selection.key;
      state.selection = null;
      redrawKey(oldK);
    }
    state.tool = t;
    document.querySelectorAll(".live-layer, #sketchLive").forEach((c) => {
      c.classList.toggle("hl-mode", t === "highlighter");
      if (t !== "spotlight") c.getContext("2d").clearRect(0, 0, c.width, c.height);
    });
    document.querySelectorAll(".tool-btn[data-tool]").forEach((b) => {
      b.classList.remove("active", "active-hl", "active-laser", "active-spot");
      if (b.dataset.tool === t) {
        if (t === "highlighter") b.classList.add("active-hl");
        else if (t === "laser") b.classList.add("active-laser");
        else if (t === "spotlight") b.classList.add("active-spot");
        else b.classList.add("active");
      }
    });
    const cursor = t === "move" ? "move" : t === "pan" ? "grab" : t === "text" ? "text" : t === "eraser" ? "cell" : "crosshair";
    document.querySelectorAll(".live-layer, #sketchLive").forEach((c) => (c.style.cursor = cursor));
    updateCursorIndicatorVisual();
  }

  document.querySelectorAll(".tool-btn[data-tool]").forEach((b) => {
    b.addEventListener("click", () => selectTool(b.dataset.tool));
  });

  document.querySelectorAll("#swatchGrid .swatch").forEach((s) => {
    s.addEventListener("click", () => {
      document.querySelectorAll("#swatchGrid .swatch").forEach((x) => x.classList.remove("sel"));
      s.classList.add("sel");
      state.color = s.dataset.color;
      updateCursorIndicatorVisual();
    });
  });

  document.querySelectorAll("#sizeRow .mini-btn").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#sizeRow .mini-btn").forEach((x) => x.classList.remove("on"));
      b.classList.add("on");
      state.width = Number(b.dataset.size);
      updateCursorIndicatorVisual();
    });
  });

  document.getElementById("btnMagicFix").addEventListener("click", function () {
    state.magicFix = !state.magicFix;
    this.classList.toggle("on", state.magicFix);
    this.querySelector("span").textContent = state.magicFix ? "Fix: ON" : "Fix: OFF";
    showToast(state.magicFix ? "Magic Shape Auto-Fix ON" : "Freehand Mode");
  });

  document.getElementById("btnDashed").addEventListener("click", function () {
    state.dashed = !state.dashed;
    this.classList.toggle("dash-on", state.dashed);
    this.querySelector("span").textContent = state.dashed ? "Dashed" : "Solid";
    showToast(state.dashed ? "Dashed Stroke ON" : "Solid Stroke ON");
  });

  function clearPage(pageNum) {
    const key = "p" + pageNum;
    if (!getItems(key).length) return showToast(`Page ${pageNum} is already clean`);
    pushSnapshot(key);
    state.annotations[key] = [];
    if (state.selection?.key === key) state.selection = null;
    saveAnnotations();
    redrawKey(key);
    showToast(`Cleared Page ${pageNum} (Ctrl+Z to undo)`);
  }

  function clearBoard() {
    if (!getItems("board").length) return showToast("Sketch board is already clean");
    pushSnapshot("board");
    state.annotations.board = [];
    if (state.selection?.key === "board") state.selection = null;
    setActiveStampBtn(null);
    saveAnnotations();
    redrawKey("board");
    showToast("Sketch Board Cleared");
  }

  function deleteSelection() {
    if (!state.selection || !state.selection.indices.length) return false;
    const { key, indices } = state.selection;
    pushSnapshot(key);
    const delSet = new Set(indices);
    state.annotations[key] = getItems(key).filter((_, idx) => !delSet.has(idx));
    state.selection = null;
    if (key === "board" && !state.annotations.board.some((it) => it.templateTag)) setActiveStampBtn(null);
    saveAnnotations();
    redrawKey(key);
    showToast("Deleted selected item");
    return true;
  }

  function duplicateSelection() {
    if (!state.selection || !state.selection.indices.length) return showToast("Select a shape with Move (M) first");
    const { key, indices } = state.selection;
    const items = getItems(key);
    pushSnapshot(key);
    const newGroup = `dup_${Date.now()}`;
    const clonedIndices = [];
    for (const idx of indices) {
      if (!items[idx]) continue;
      const copy = JSON.parse(JSON.stringify(items[idx]));
      delete copy.templateTag;
      if (copy.groupId) copy.groupId = newGroup;
      PharmaSmartInk.translateItem(copy, 0.03, 0.03);
      clonedIndices.push(items.length);
      items.push(copy);
    }
    state.selection = { key, indices: clonedIndices };
    saveAnnotations();
    redrawKey(key);
    showToast("Duplicated selection");
  }

  document.getElementById("btnDupSel").addEventListener("click", duplicateSelection);

  document.getElementById("btnClearPage").addEventListener("click", () => clearPage(state.currentPage));
  document.getElementById("btnClearBoard").addEventListener("click", clearBoard);
  document.getElementById("btnClearAll").addEventListener("click", () => {
    for (let p = 1; p <= state.numPages; p++) {
      if (getItems("p" + p).length) { pushSnapshot("p" + p); state.annotations["p" + p] = []; }
    }
    if (getItems("board").length) { pushSnapshot("board"); state.annotations.board = []; }
    state.selection = null;
    setActiveStampBtn(null);
    saveAnnotations(); redrawAll();
    showToast("Cleared all pages & sketch board");
  });

  document.getElementById("btnToggleInk").addEventListener("click", function () {
    state.hideInk = !state.hideInk;
    this.querySelector("span").innerHTML = state.hideInk ? 'Show<span class="tb-hide-sm"> Ink</span>' : 'Hide<span class="tb-hide-sm"> Ink</span>';
    this.classList.toggle("active", state.hideInk);
    redrawAll();
  });

  document.getElementById("btnToggleBoard").addEventListener("click", function () {
    const pane = document.getElementById("sketchPane");
    pane.classList.toggle("hidden");
    this.classList.toggle("active", !pane.classList.contains("hidden"));
    setTimeout(resizeSketchBoard, 50);
  });

  document.getElementById("btnThumbs").addEventListener("click", function () {
    thumbsPane.classList.toggle("hidden");
    const open = !thumbsPane.classList.contains("hidden");
    this.classList.toggle("active", open);
    if (open) {
      for (const el of thumbsList.querySelectorAll(".thumb-item")) {
        const rect = el.getBoundingClientRect();
        const lr = thumbsList.getBoundingClientRect();
        if (rect.bottom >= lr.top - 250 && rect.top <= lr.bottom + 250) {
          renderThumbnail(Number(el.dataset.page));
        }
      }
    }
  });

  document.getElementById("cleanExitPill").addEventListener("click", () => {
    document.body.classList.remove("clean-mode");
  });

  document.getElementById("btnUndo").addEventListener("click", undo);
  document.getElementById("btnRedo").addEventListener("click", redo);

  document.getElementById("btnZoomIn").addEventListener("click", () => applyZoom(state.scale + 0.15));
  document.getElementById("btnZoomOut").addEventListener("click", () => applyZoom(state.scale - 0.15));
  document.getElementById("btnFitWidth").addEventListener("click", () => {
    if (!state.pageBaseSizes.length) return;
    const baseW = state.pageBaseSizes[Math.max(0, state.currentPage - 1)].width;
    const availW = Math.max(260, pdfPane.clientWidth - 48);
    const target = Math.min(2.2, Math.max(0.6, +(availW / baseW).toFixed(2)));
    applyZoom(target);
    showToast(`Fit Width (${Math.round(target * 100)}%)`);
  });

  document.getElementById("btnQuickExport").addEventListener("click", async () => {
    await ensurePageRendered(state.currentPage, state.renderEpoch);
    const card = pdfPane.querySelector(`.page-card[data-page="${state.currentPage}"]`);
    if (!card) return;
    const pdfC = card.querySelector("canvas.pdf-render");
    const hlC = card.querySelector("canvas.hl-layer");
    const inkC = card.querySelector("canvas.ink-layer");
    const out = document.createElement("canvas");
    out.width = pdfC.width; out.height = pdfC.height;
    const ctx = out.getContext("2d");
    ctx.drawImage(pdfC, 0, 0);
    if (!state.hideInk) {
      if (hlC && hlC.width > 1) {
        ctx.save();
        ctx.globalCompositeOperation = "multiply";
        ctx.drawImage(hlC, 0, 0, out.width, out.height);
        ctx.restore();
      }
      if (inkC && inkC.width > 1) {
        // Redraw temporarily without selection handles for clean PNG export
        const hadSel = state.selection;
        if (hadSel?.key === `p${state.currentPage}`) redrawKey(`p${state.currentPage}`, false);
        ctx.drawImage(inkC, 0, 0, out.width, out.height);
        if (hadSel?.key === `p${state.currentPage}`) redrawKey(`p${state.currentPage}`, true);
      }
    }
    const a = document.createElement("a");
    a.href = out.toDataURL("image/png");
    a.download = `${state.docId.replace(/\.pdf$/i, "")}_page_${state.currentPage}.png`;
    a.click();
    showToast(`Saved Page ${state.currentPage} PNG`);
  });

  // ── KEYBOARD SHORTCUTS & SPACE-TO-PAN ─────────────────────────
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (libraryModal.classList.contains("open")) { libraryModal.classList.remove("open"); return; }
      if (settingsModal.classList.contains("open")) { recPlayer.pause(); settingsModal.classList.remove("open"); return; }
      if (state.selection) { const k = state.selection.key; state.selection = null; redrawKey(k); return; }
    }
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if ((e.key === "Delete" || e.key === "Backspace") && state.selection) {
      e.preventDefault();
      deleteSelection();
      return;
    }
    if (e.code === "Space" && !state.spaceHeld) {
      e.preventDefault();
      state.spaceHeld = true;
      document.querySelectorAll(".live-layer").forEach((c) => (c.style.cursor = "grab"));
      updateCursorIndicatorVisual();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") { e.preventDefault(); duplicateSelection(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); document.getElementById("fileInput").click(); return; }
    const k = e.key.toLowerCase();
    if (k === "m") selectTool("move");
    else if (k === "v") selectTool("pan");
    else if (k === "p") selectTool("smartPen");
    else if (k === "w") selectTool("writePen");
    else if (k === "h") selectTool("highlighter");
    else if (k === "a") selectTool("arrow");
    else if (k === "t") selectTool("text");
    else if (k === "l") selectTool("laser");
    else if (k === "s") selectTool("spotlight");
    else if (k === "e") selectTool("eraser");
    else if (k === "c") clearPage(state.currentPage);
    else if (k === "b") clearBoard();
    else if (k === "x") document.getElementById("btnToggleInk").click();
    else if (e.key === "Tab") { e.preventDefault(); document.body.classList.toggle("clean-mode"); }
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space" && state.spaceHeld) {
      state.spaceHeld = false;
      selectTool(state.tool);
    }
  });

  // ── LIBRARY & DRIVE MODAL ─────────────────────────────────────
  document.getElementById("fileInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    if (buf.byteLength <= 32 * 1024 * 1024) {
      StudioIDB.put("pdfs", { name: file.name, sizeMb: +(buf.byteLength / (1024 * 1024)).toFixed(2), data: buf, updatedAt: Date.now() }).catch(() => {});
    }
    await loadPdfFromUrlOrBytes({ data: buf }, file.name, file.name.replace(/\.pdf$/i, ""));
  });

  pdfPane.addEventListener("dragover", (e) => { e.preventDefault(); pdfPane.classList.add("drag-over"); });
  pdfPane.addEventListener("dragleave", () => pdfPane.classList.remove("drag-over"));
  pdfPane.addEventListener("drop", async (e) => {
    e.preventDefault();
    pdfPane.classList.remove("drag-over");
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type === "application/pdf") {
      const buf = await file.arrayBuffer();
      if (buf.byteLength <= 32 * 1024 * 1024) {
        StudioIDB.put("pdfs", { name: file.name, sizeMb: +(buf.byteLength / (1024 * 1024)).toFixed(2), data: buf, updatedAt: Date.now() }).catch(() => {});
      }
      await loadPdfFromUrlOrBytes({ data: buf }, file.name, file.name.replace(/\.pdf$/i, ""));
    }
  });

  const libraryModal = document.getElementById("libraryModal");
  const pdfLibList = document.getElementById("pdfLibList");
  const driveStatusMsg = document.getElementById("driveStatusMsg");

  document.getElementById("btnLibrary").addEventListener("click", async () => {
    driveStatusMsg.style.display = "none";
    libraryModal.classList.add("open");
    pdfLibList.innerHTML = "<div style='color:#6B7FA3;font-size:13px'>Loading PDF library...</div>";
    try {
      let pdfItems = [];
      try {
        const res = await fetch("/api/local-pdfs");
        if (res.ok && res.headers.get("content-type")?.includes("application/json")) {
          const data = await res.json();
          pdfItems = data.pdfs || [];
        }
      } catch (_) {}

      if (!pdfItems.length) {
        try {
          const staticRes = await fetch("pdfs.json");
          if (staticRes.ok) {
            const sdata = await staticRes.json();
            pdfItems = sdata.pdfs || [];
          }
        } catch (_) {}
      }

      const savedIdbPdfs = await StudioIDB.getAll("pdfs").catch(() => []);
      const seenNames = new Set(pdfItems.map((x) => x.name));
      for (const localDoc of savedIdbPdfs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))) {
        if (!seenNames.has(localDoc.name)) {
          pdfItems.push({ name: localDoc.name, sizeMb: localDoc.sizeMb, idbData: localDoc.data });
        }
      }

      pdfLibList.innerHTML = "";
      if (!pdfItems.length) {
        pdfLibList.innerHTML = "<div style='color:#6B7FA3;font-size:13px'>No local PDFs found. Click Browse Computer PDF below!</div>";
        return;
      }
      for (const item of pdfItems) {
        const row = document.createElement("div");
        row.className = "pdf-lib-item";
        row.innerHTML = `<div><b>${item.name}</b><br/><small>${item.sizeMb} MB${item.idbData ? " · Saved Offline" : ""}</small></div><span class="btn-primary">Open</span>`;
        row.addEventListener("click", async () => {
          libraryModal.classList.remove("open");
          const source = item.idbData ? { data: item.idbData.slice(0) } : item.path;
          await loadPdfFromUrlOrBytes(source, item.name, item.name.replace(/\.pdf$/i, "").replace(/_/g, " "));
        });
        pdfLibList.appendChild(row);
      }
    } catch (_) {
      pdfLibList.innerHTML = "<div style='color:#EF4444;font-size:13px'>Could not load library list.</div>";
    }
  });
  document.getElementById("btnCloseLibrary").addEventListener("click", () => libraryModal.classList.remove("open"));
  libraryModal.addEventListener("click", (e) => { if (e.target === libraryModal) libraryModal.classList.remove("open"); });
  document.getElementById("btnLibOpenLocal").addEventListener("click", () => {
    libraryModal.classList.remove("open");
    document.getElementById("fileInput").click();
  });

  document.getElementById("btnLoadDrive").addEventListener("click", async () => {
    const url = document.getElementById("driveUrlInput").value.trim();
    if (!url) return;
    driveStatusMsg.style.display = "none";
    try {
      const idMatch = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      const idTag = idMatch ? idMatch[1] : "drive_pdf";
      await loadPdfFromUrlOrBytes(`/drive-proxy?url=${encodeURIComponent(url)}`, `drive_${idTag}`, "Google Drive PDF");
      libraryModal.classList.remove("open");
    } catch (_) {
      driveStatusMsg.textContent = "Could not load Google Drive PDF — check that sharing is set to 'Anyone with the link'.";
      driveStatusMsg.style.display = "block";
    }
  });

  // ── SETTINGS & RECORDINGS HUB ─────────────────────────────────
  const settingsModal = document.getElementById("settingsModal");
  const recordingsList = document.getElementById("recordingsList");
  const recPlayer = document.getElementById("recPlayer");

  function syncSettingsUI() {
    document.getElementById("cfgCaptureMode").value = state.recCaptureMode;
    document.getElementById("cfgRes").value = state.recRes;
    document.getElementById("cfgFps").value = String(state.recFps);
    document.getElementById("cfgPdfQuality").value = state.pdfQuality;

    const autoBtn = document.getElementById("cfgAutoMp4");
    autoBtn.textContent = state.recAutoMp4 ? "ON" : "OFF";
    autoBtn.className = state.recAutoMp4 ? "btn-primary" : "btn-ghost";

    const cdBtn = document.getElementById("cfgCountdown");
    cdBtn.textContent = state.recCountdown ? "ON" : "OFF";
    cdBtn.className = state.recCountdown ? "btn-primary" : "btn-ghost";

    const micBtn = document.getElementById("cfgMic");
    micBtn.textContent = state.recMic ? "ON" : "OFF";
    micBtn.className = state.recMic ? "btn-primary" : "btn-ghost";

    const paBtn = document.getElementById("cfgPhoneAudio");
    if (paBtn) {
      paBtn.textContent = state.recPhoneAudio ? "ON" : "OFF";
      paBtn.className = state.recPhoneAudio ? "btn-primary" : "btn-ghost";
    }
    const qrPaBtn = document.getElementById("btnQrPhoneAudio");
    if (qrPaBtn) {
      qrPaBtn.textContent = state.recPhoneAudio ? "ON" : "OFF";
      qrPaBtn.className = state.recPhoneAudio ? "btn-primary" : "btn-ghost";
    }
    const micSel = document.getElementById("cfgMicDevice");
    if (micSel && Array.from(micSel.options).some((o) => o.value === state.recMicDevice)) {
      micSel.value = state.recMicDevice;
    }

    const ancBtn = document.getElementById("cfgNoiseCancel");
    if (ancBtn) {
      ancBtn.textContent = state.recNoiseCancel ? "ON" : "OFF";
      ancBtn.className = state.recNoiseCancel ? "btn-primary" : "btn-ghost";
    }

    const deBtn = document.getElementById("cfgDeEcho");
    if (deBtn) {
      deBtn.textContent = state.recDeEcho ? "ON" : "OFF";
      deBtn.className = state.recDeEcho ? "btn-primary" : "btn-ghost";
    }

    const sysBtn = document.getElementById("cfgSysAudio");
    if (sysBtn) {
      sysBtn.textContent = state.recSysAudio ? "ON" : "OFF";
      sysBtn.className = state.recSysAudio ? "btn-primary" : "btn-ghost";
    }

    const smBtn = document.getElementById("cfgSmoothInk");
    smBtn.textContent = state.smoothInk ? "ON" : "OFF";
    smBtn.className = state.smoothInk ? "btn-primary" : "btn-ghost";

    document.getElementById("cfgScriptFont").textContent = state.handwritingFont ? "Script (Caveat)" : "Bold (Nunito)";
  }
  syncSettingsUI();

  function openSettingsTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabId));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === tabId));
  }

  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.addEventListener("click", () => {
      openSettingsTab(b.dataset.tab);
      if (b.dataset.tab === "tabRecordings") refreshRecordings();
    });
  });

  let localBackendPromise = null;
  function detectLocalBackend() {
    if (localBackendPromise) return localBackendPromise;
    const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname);
    if (!isLocalHost) {
      localBackendPromise = Promise.resolve({ ok: false, ffmpegAvailable: false });
      return localBackendPromise;
    }
    localBackendPromise = fetch("/api/recordings", { cache: "no-store" })
      .then(async (res) => {
        if (res.ok && res.headers.get("content-type")?.includes("application/json")) {
          const data = await res.json();
          if (data?.ok) return { ok: true, ffmpegAvailable: Boolean(data.ffmpegAvailable), recordings: data.recordings || [] };
        }
        return { ok: false, ffmpegAvailable: false };
      })
      .catch(() => ({ ok: false, ffmpegAvailable: false }));
    return localBackendPromise;
  }

  let activeRecBlobUrls = [];
  async function refreshRecordings() {
    recordingsList.innerHTML = "<div style='color:#6B7FA3;font-size:13px'>Loading saved recordings...</div>";
    activeRecBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    activeRecBlobUrls = [];

    try {
      let backendMode = false;
      let ffmpegAvailable = false;
      let items = [];

      const localCheck = await detectLocalBackend();
      if (localCheck.ok) {
        try {
          const res = await fetch("/api/recordings", { cache: "no-store" });
          if (res.ok && res.headers.get("content-type")?.includes("application/json")) {
            const data = await res.json();
            if (data?.ok) {
              backendMode = true;
              ffmpegAvailable = Boolean(data.ffmpegAvailable);
              items = data.recordings || [];
            }
          }
        } catch (_) {}
      }

      if (!backendMode) {
        const idbRecs = await StudioIDB.getAll("recordings").catch(() => []);
        items = idbRecs
          .filter((r) => r && r.blob instanceof Blob && r.blob.size > 0)
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
          .map((r) => {
            const url = URL.createObjectURL(r.blob);
            activeRecBlobUrls.push(url);
            return {
              name: r.name,
              url,
              sizeMb: r.sizeMb || +(r.blob.size / (1024 * 1024)).toFixed(2),
              ext: r.ext || (r.name.endsWith(".mp4") ? "MP4" : "WEBM"),
              createdAt: r.createdAt || Math.floor(Date.now() / 1000),
              isIdb: true,
            };
          });
      }

      recordingsList.innerHTML = "";
      if (!items.length) {
        recordingsList.innerHTML = "<div style='color:#6B7FA3;font-size:13px;padding:10px 0'>No recordings yet. Click Record HD in the top bar to record your first Full HD lecture!</div>";
        recPlayer.style.display = "none";
        return;
      }
      for (const r of items) {
        const row = document.createElement("div");
        row.className = "rec-item";
        const dt = new Date(r.createdAt * 1000).toLocaleString();
        row.innerHTML = `
          <div class="rec-meta">
            <b title="${r.name}">${r.name}</b>
            <small style="color:#6B7FA3">${r.ext} · ${r.sizeMb} MB · ${dt}${r.isIdb ? " · Browser Vault" : ""}</small>
          </div>
          <div class="rec-actions">
            <button class="btn-ghost rec-play">Play</button>
            ${!r.isIdb && r.name.endsWith(".webm") && ffmpegAvailable ? `<button class="btn-primary rec-mp4">To MP4</button>` : ""}
            ${!r.isIdb && r.name.endsWith(".mp4") && ffmpegAvailable && !r.name.includes("_StudioClean") ? `<button class="btn-ghost rec-clean" title="Apply RNNoise + De-Echo Studio Filter">Clean Audio</button>` : ""}
            <a class="btn-primary" href="${r.url}" download="${r.name}">Download</a>
            <button class="btn-red rec-del">Delete</button>
          </div>
        `;
        row.querySelector(".rec-play").addEventListener("click", () => {
          recPlayer.pause();
          recPlayer.src = r.url;
          recPlayer.style.display = "block";
          recPlayer.load();
          recPlayer.play().catch(() => {});
          recPlayer.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
        const mp4Btn = row.querySelector(".rec-mp4");
        if (mp4Btn) {
          mp4Btn.addEventListener("click", async () => {
            mp4Btn.textContent = "Cleaning & Converting...";
            mp4Btn.disabled = true;
            const cr = await fetch(`/api/convert-mp4?name=${encodeURIComponent(r.name)}&anc=${state.recNoiseCancel ? 1 : 0}&deecho=${state.recDeEcho ? 1 : 0}`, { method: "POST" });
            const cj = await cr.json();
            showToast(cj.ok ? "Converted to Studio MP4!" : (cj.error || "Conversion failed"));
            refreshRecordings();
          });
        }
        const cleanBtn = row.querySelector(".rec-clean");
        if (cleanBtn) {
          cleanBtn.addEventListener("click", async () => {
            cleanBtn.textContent = "Cleaning...";
            cleanBtn.disabled = true;
            const cr = await fetch(`/api/convert-mp4?name=${encodeURIComponent(r.name)}&anc=${state.recNoiseCancel ? 1 : 0}&deecho=${state.recDeEcho ? 1 : 0}`, { method: "POST" });
            const cj = await cr.json();
            showToast(cj.ok ? `Studio audio cleaned (${cj.mp4})!` : (cj.error || "Audio cleaning failed"));
            refreshRecordings();
          });
        }
        row.querySelector(".rec-del").addEventListener("click", async () => {
          if (r.isIdb) {
            await StudioIDB.del("recordings", r.name).catch(() => {});
          } else {
            await fetch(`/api/recordings?name=${encodeURIComponent(r.name)}`, { method: "DELETE" });
          }
          if (recPlayer.src === r.url || recPlayer.src.endsWith(encodeURIComponent(r.name))) {
            recPlayer.pause();
            recPlayer.style.display = "none";
          }
          refreshRecordings();
          showToast("Recording deleted");
        });
        recordingsList.appendChild(row);
      }
    } catch (_) {
      recordingsList.innerHTML = "<div style='color:#EF4444;font-size:13px'>Could not load recordings.</div>";
    }
  }

  document.getElementById("btnSettings").addEventListener("click", () => {
    settingsModal.classList.add("open");
    refreshRecordings();
  });
  document.getElementById("btnCloseSettings").addEventListener("click", () => {
    recPlayer.pause();
    settingsModal.classList.remove("open");
  });
  settingsModal.addEventListener("click", (e) => {
    if (e.target === settingsModal) { recPlayer.pause(); settingsModal.classList.remove("open"); }
  });

  // Config Controls (Persisted)
  document.getElementById("cfgCaptureMode").addEventListener("change", (e) => { state.recCaptureMode = e.target.value; savePrefs(); });
  document.getElementById("cfgRes").addEventListener("change", (e) => { state.recRes = e.target.value; savePrefs(); });
  document.getElementById("cfgFps").addEventListener("change", (e) => { state.recFps = Number(e.target.value); savePrefs(); });
  document.getElementById("cfgPdfQuality").addEventListener("change", (e) => {
    state.pdfQuality = e.target.value;
    savePrefs();
    state.renderEpoch++;
    cancelAllPdfRenders();
    state.renderedPages.clear();
    for (const card of pdfPane.querySelectorAll(".page-card")) card.dataset.rendered = "0";
    ensurePageRendered(state.currentPage, state.renderEpoch);
    showToast(state.pdfQuality === "crisp" ? "Retina 2.0x Mode Active" : "Balanced 1.5x Fast Mode Active");
  });
  document.getElementById("cfgAutoMp4").addEventListener("click", () => { state.recAutoMp4 = !state.recAutoMp4; savePrefs(); syncSettingsUI(); });
  document.getElementById("cfgCountdown").addEventListener("click", () => { state.recCountdown = !state.recCountdown; savePrefs(); syncSettingsUI(); });
  document.getElementById("cfgMic").addEventListener("click", () => { state.recMic = !state.recMic; savePrefs(); syncSettingsUI(); });
  async function populateMicDevices() {
    const sel = document.getElementById("cfgMicDevice");
    if (!sel || !window.PharmaWebcamStudio?.listAudioInputDevices) return;
    const devs = await PharmaWebcamStudio.listAudioInputDevices();
    sel.innerHTML = `<option value="auto">Auto (Phone if enabled, else Default)</option><option value="phone">Connected Phone Microphone</option>`;
    devs.forEach((d, idx) => {
      const opt = document.createElement("option");
      opt.value = d.deviceId;
      opt.textContent = d.label || `Microphone ${idx + 1}`;
      sel.appendChild(opt);
    });
    if (Array.from(sel.options).some((o) => o.value === state.recMicDevice)) {
      sel.value = state.recMicDevice;
    } else {
      sel.value = "auto";
    }
  }
  document.getElementById("cfgMicDevice")?.addEventListener("change", (e) => {
    state.recMicDevice = e.target.value;
    savePrefs();
    syncSettingsUI();
  });
  document.getElementById("btnRefreshMics")?.addEventListener("click", async () => {
    await populateMicDevices();
    showToast("Microphone list refreshed");
  });
  function togglePhoneAudioSetting() {
    state.recPhoneAudio = !state.recPhoneAudio;
    savePrefs();
    syncSettingsUI();
    showToast(state.recPhoneAudio ? "Phone Camera Mic Audio ON" : "Phone Camera Audio OFF (Using PC/External Mic)");
  }
  document.getElementById("cfgPhoneAudio")?.addEventListener("click", togglePhoneAudioSetting);
  document.getElementById("btnQrPhoneAudio")?.addEventListener("click", togglePhoneAudioSetting);

  async function acquireRecordingMicStream({ autoGain = true } = {}) {
    const phoneHasAudio = window.PharmaWebcamStudio?.hasPhoneAudio?.();
    const wantsPhone = state.recMicDevice === "phone" || (state.recMicDevice === "auto" && state.recPhoneAudio && phoneHasAudio);
    if (wantsPhone && phoneHasAudio) {
      const ps = PharmaWebcamStudio.getPhoneAudioStream();
      if (ps) return { stream: ps, source: "phone" };
    }
    if (state.recMicDevice === "phone" && !phoneHasAudio) {
      showToast("Phone mic not connected — using system mic");
    }
    const audioOpts = {
      echoCancellation: state.recDeEcho,
      noiseSuppression: state.recNoiseCancel,
      autoGainControl: autoGain,
      channelCount: 1,
      sampleRate: 48000,
    };
    if (state.recMicDevice && state.recMicDevice !== "auto" && state.recMicDevice !== "phone") {
      audioOpts.deviceId = { exact: state.recMicDevice };
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: audioOpts });
      return { stream: s, source: "local" };
    } catch (_) {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      return { stream: s, source: "local" };
    }
  }
  document.getElementById("cfgNoiseCancel").addEventListener("click", () => {
    state.recNoiseCancel = !state.recNoiseCancel; savePrefs(); syncSettingsUI();
    showToast(state.recNoiseCancel ? "RNNoise Active Noise Cancellation ON" : "Active Noise Cancellation OFF");
  });
  document.getElementById("cfgDeEcho").addEventListener("click", () => {
    state.recDeEcho = !state.recDeEcho; savePrefs(); syncSettingsUI();
    showToast(state.recDeEcho ? "Room Echo & Reverb Removal ON" : "Room Echo Removal OFF");
  });
  document.getElementById("cfgSysAudio")?.addEventListener("click", () => {
    state.recSysAudio = !state.recSysAudio; savePrefs(); syncSettingsUI();
    showToast(state.recSysAudio ? "Tab/System Audio Capture ON" : "Tab/System Audio OFF (Echo-Free Mic)");
  });
  document.getElementById("cfgSmoothInk").addEventListener("click", () => { state.smoothInk = !state.smoothInk; savePrefs(); syncSettingsUI(); });
  document.getElementById("cfgScriptFont").addEventListener("click", () => { state.handwritingFont = !state.handwritingFont; savePrefs(); syncSettingsUI(); });

  // ── REAL-TIME RNNOISE WASM + WEB AUDIO DE-ECHO DSP PIPELINE ─────
  let rnnoiseLibPromise = null;
  let rnnoiseWasmCache = null;
  function getRnnoiseLib() {
    if (!rnnoiseLibPromise) rnnoiseLibPromise = import("./vendor/rnnoise/index.js");
    return rnnoiseLibPromise;
  }

  async function buildStudioAudioPipeline(ac, sourceNode) {
    let head = sourceNode;
    let rnnoiseNode = null;
    let ancActive = false;

    // 1. Real-Time RNNoise Neural Speech Suppressor (48kHz AudioWorklet)
    if (state.recNoiseCancel) {
      try {
        const lib = await getRnnoiseLib();
        if (!rnnoiseWasmCache) {
          rnnoiseWasmCache = await lib.loadRnnoise({
            url: "./vendor/rnnoise/rnnoise.wasm",
            simdUrl: "./vendor/rnnoise/rnnoise_simd.wasm",
          });
        }
        await ac.audioWorklet.addModule("./vendor/rnnoise/workletProcessor.js");
        rnnoiseNode = new lib.RnnoiseWorkletNode(ac, {
          maxChannels: 1,
          wasmBinary: rnnoiseWasmCache,
        });
        head.connect(rnnoiseNode);
        head = rnnoiseNode;
        ancActive = true;
      } catch (_) {}
    }

    // 2. Sub-bass AC/desk rumble cut + Room Echo / Boxy-Reverb De-emphasis
    if (state.recNoiseCancel || state.recDeEcho) {
      const hp = ac.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = state.recDeEcho ? 92 : 80;
      head.connect(hp);
      head = hp;
    }

    if (state.recDeEcho) {
      const antiBoxy = ac.createBiquadFilter();
      antiBoxy.type = "peaking";
      antiBoxy.frequency.value = 305;
      antiBoxy.Q.value = 1.1;
      antiBoxy.gain.value = -4.2;

      const presence = ac.createBiquadFilter();
      presence.type = "highshelf";
      presence.frequency.value = 3800;
      presence.gain.value = 2.4;

      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -22;
      comp.knee.value = 8;
      comp.ratio.value = 3.5;
      comp.attack.value = 0.005;
      comp.release.value = 0.09;

      head.connect(antiBoxy);
      antiBoxy.connect(presence);
      presence.connect(comp);
      head = comp;
    }

    return { outputNode: head, rnnoiseNode, ancActive };
  }

  // Expose headless verification hook for AudioWorklet + RNNoise WASM testing
  window.__verifyAudioWorkletANC = async () => {
    const ac = new AudioContext({ sampleRate: 48000 });
    const osc = ac.createOscillator();
    osc.frequency.value = 220;
    const pipe = await buildStudioAudioPipeline(ac, osc);
    const dest = ac.createMediaStreamDestination();
    pipe.outputNode.connect(dest);
    osc.start();
    const res = {
      sampleRate: ac.sampleRate,
      ancActive: pipe.ancActive,
      hasRnnoiseNode: Boolean(pipe.rnnoiseNode),
      tracks: dest.stream.getAudioTracks().length,
    };
    try { osc.stop(); pipe.rnnoiseNode?.destroy(); await ac.close(); } catch (_) {}
    return res;
  };

  // Interactive 3.5s Live ANC Mic Self-Test inside Settings
  let micTesting = false;
  document.getElementById("btnTestMic").addEventListener("click", async function () {
    if (micTesting) return;
    const statusEl = document.getElementById("micTestStatus");
    micTesting = true;
    this.textContent = "Testing...";
    statusEl.style.display = "inline";
    statusEl.style.color = "#4C6EF5";
    statusEl.textContent = "Speak into mic (3s)...";
    try {
      const got = await acquireRecordingMicStream({ autoGain: false });
      const mic = got.stream;
      const ac = new AudioContext({ sampleRate: 48000 });
      const src = ac.createMediaStreamSource(mic);
      const rawAnalyser = ac.createAnalyser();
      const cleanAnalyser = ac.createAnalyser();
      rawAnalyser.fftSize = 1024;
      cleanAnalyser.fftSize = 1024;
      src.connect(rawAnalyser);

      const pipe = await buildStudioAudioPipeline(ac, src);
      pipe.outputNode.connect(cleanAnalyser);

      const rawBuf = new Float32Array(rawAnalyser.fftSize);
      const cleanBuf = new Float32Array(cleanAnalyser.fftSize);
      let rawSum = 0, cleanSum = 0, samples = 0;

      const timer = setInterval(() => {
        rawAnalyser.getFloatTimeDomainData(rawBuf);
        cleanAnalyser.getFloatTimeDomainData(cleanBuf);
        let rE = 0, cE = 0;
        for (let i = 0; i < rawBuf.length; i++) { rE += rawBuf[i] ** 2; cE += cleanBuf[i] ** 2; }
        rawSum += Math.sqrt(rE / rawBuf.length);
        cleanSum += Math.sqrt(cE / cleanBuf.length);
        samples++;
      }, 80);

      await new Promise((r) => setTimeout(r, 3000));
      clearInterval(timer);
      const rDb = Math.round(20 * Math.log10(Math.max(rawSum / Math.max(samples, 1), 1e-6)));
      const cDb = Math.round(20 * Math.log10(Math.max(cleanSum / Math.max(samples, 1), 1e-6)));
      mic.getTracks().forEach((t) => t.stop());
      pipe.rnnoiseNode?.destroy();
      await ac.close();

      statusEl.style.color = "#10B981";
      statusEl.textContent = `${pipe.ancActive ? "RNNoise Active" : "DSP Active"} (${got.source === "phone" ? "Phone Mic" : "Mic"}) · ${rDb}→${cDb} dB`;
      showToast("Mic ANC & De-Echo verified!");
    } catch (_) {
      statusEl.style.color = "#EF4444";
      statusEl.textContent = "Mic permission needed";
    }
    this.textContent = "Test ANC";
    micTesting = false;
  });

  // ── PRO WEBCAM STUDIO & WIRELESS PHONE CAMERA WIRING ──────────
  const webcamPip = document.getElementById("webcamPip");
  const webcamCanvas = document.getElementById("webcamCanvas");
  const webcamSourceVideo = document.getElementById("webcamSourceVideo");
  const camSettingsPreview = document.getElementById("camSettingsPreview");
  const cfgWebcamBtn = document.getElementById("cfgWebcam");
  const btnCamToggle2 = document.getElementById("btnCamToggle2");
  const cfgCamDevice = document.getElementById("cfgCamDevice");
  const camSourceBadge = document.getElementById("camSourceBadge");
  const phoneQrModal = document.getElementById("phoneQrModal");
  const phoneQrBox = document.getElementById("phoneQrBox");
  const phoneQrStatus = document.getElementById("phoneQrStatus");
  const phoneQrUrlInput = document.getElementById("phoneQrUrlInput");

  function syncCamStudioUI() {
    if (!window.PharmaWebcamStudio) return;
    const isOn = PharmaWebcamStudio.isActive();
    const srcType = PharmaWebcamStudio.getSourceType();
    const c = PharmaWebcamStudio.getConfig();

    if (cfgWebcamBtn) {
      cfgWebcamBtn.textContent = isOn ? "ON" : "OFF";
      cfgWebcamBtn.className = isOn ? "btn-primary" : "btn-ghost";
    }
    if (btnCamToggle2) {
      btnCamToggle2.textContent = isOn ? "Turn Camera OFF" : "Turn Camera ON";
      btnCamToggle2.className = isOn ? "btn-red" : "btn-primary";
    }
    if (camSourceBadge) {
      camSourceBadge.textContent = isOn
        ? (srcType === "phone" ? "Active: Wireless Smartphone Camera (HD)" : "Active: Local / USB Camera + AI Studio")
        : "Tip: Connect any Android/iPhone wirelessly via QR — no app needed.";
      camSourceBadge.style.color = isOn ? "#059669" : "var(--muted)";
    }

    document.getElementById("cfgCamBgMode").value = c.bgMode;
    document.getElementById("cfgCamBrightness").value = String(c.brightness);
    document.getElementById("cfgCamContrast").value = String(c.contrast);
    document.getElementById("cfgCamWarmth").value = String(c.warmth);
    document.getElementById("cfgCamSmooth").value = String(c.skinSmooth);
    document.getElementById("cfgCamShape").value = c.shape;
    document.getElementById("cfgCamSize").value = c.size;
    document.getElementById("cfgCamBorder").value = c.border;

    const ringBtn = document.getElementById("cfgCamRingLight");
    ringBtn.textContent = c.ringLight ? "Ring Light: ON" : "Ring Light: OFF";
    ringBtn.className = c.ringLight ? "btn-primary" : "btn-ghost";

    const mirBtn = document.getElementById("cfgCamMirror");
    mirBtn.textContent = c.mirror ? "Mirror: ON" : "Mirror: OFF";
    mirBtn.className = c.mirror ? "btn-primary" : "btn-ghost";

    document.querySelectorAll("#camPresetRow .pill-choice").forEach((b) => {
      b.classList.toggle("on", b.dataset.preset === c.preset);
    });
    if (camSettingsPreview) {
      camSettingsPreview.style.borderRadius = c.shape === "circle" ? "50%" : "18px";
    }
  }

  async function populateCameraDevices() {
    if (!window.PharmaWebcamStudio || !cfgCamDevice) return;
    const devs = await PharmaWebcamStudio.listVideoDevices();
    const cur = PharmaWebcamStudio.getConfig().deviceId;
    cfgCamDevice.innerHTML = `<option value="">Default System Camera</option>`;
    devs.forEach((d, idx) => {
      const opt = document.createElement("option");
      opt.value = d.deviceId;
      opt.textContent = d.label || `Camera ${idx + 1}`;
      if (d.deviceId === cur) opt.selected = true;
      cfgCamDevice.appendChild(opt);
    });
  }

  if (window.PharmaWebcamStudio) {
    PharmaWebcamStudio.init({
      videoEl: webcamSourceVideo,
      canvasEl: webcamCanvas,
      pipEl: webcamPip,
      previewEl: camSettingsPreview,
      onStatus: () => syncCamStudioUI(),
    });
    syncCamStudioUI();
    populateCameraDevices();
    populateMicDevices();
  }

  async function toggleWebcamBubble() {
    if (!window.PharmaWebcamStudio) return;
    if (PharmaWebcamStudio.isActive()) {
      PharmaWebcamStudio.stopCamera();
      state.webcamStream = null;
      showToast("Teacher Camera OFF");
      return;
    }
    try {
      state.webcamStream = await PharmaWebcamStudio.startLocalCamera();
      await populateCameraDevices();
      showToast("Pro Teacher Camera ON");
    } catch (_) {
      showToast("Camera access denied");
    }
  }

  cfgWebcamBtn.addEventListener("click", toggleWebcamBubble);
  btnCamToggle2?.addEventListener("click", toggleWebcamBubble);
  document.getElementById("btnOpenCamStudio")?.addEventListener("click", () => {
    openSettingsTab("tabCameraStudio");
    populateCameraDevices();
  });
  document.getElementById("btnRefreshCams")?.addEventListener("click", async () => {
    await populateCameraDevices();
    showToast("Camera list refreshed");
  });
  cfgCamDevice?.addEventListener("change", async (e) => {
    const devId = e.target.value;
    PharmaWebcamStudio.updateConfig({ deviceId: devId });
    if (PharmaWebcamStudio.isActive()) {
      try {
        state.webcamStream = await PharmaWebcamStudio.startLocalCamera(devId);
        showToast("Switched camera source");
      } catch (_) {
        showToast("Could not switch to selected camera");
      }
    }
  });

  document.getElementById("cfgCamBgMode")?.addEventListener("change", (e) => {
    PharmaWebcamStudio.updateConfig({ bgMode: e.target.value });
  });
  document.getElementById("cfgCustomBgFile")?.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = 480; c.height = 480;
        const ctx = c.getContext("2d");
        const sc = Math.max(480 / img.width, 480 / img.height);
        const cw = 480 / sc, ch = 480 / sc;
        ctx.drawImage(img, (img.width - cw) / 2, (img.height - ch) / 2, cw, ch, 0, 0, 480, 480);
        PharmaWebcamStudio.updateConfig({ customBgDataUrl: c.toDataURL("image/jpeg", 0.85), bgMode: "scene-custom" });
        showToast("Custom studio background applied!");
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(f);
  });

  document.querySelectorAll("#camPresetRow .pill-choice").forEach((btn) => {
    btn.addEventListener("click", () => {
      PharmaWebcamStudio.updateConfig({ preset: btn.dataset.preset });
    });
  });
  document.getElementById("cfgCamBrightness")?.addEventListener("input", (e) => {
    PharmaWebcamStudio.updateConfig({ brightness: Number(e.target.value), preset: "custom" });
  });
  document.getElementById("cfgCamContrast")?.addEventListener("input", (e) => {
    PharmaWebcamStudio.updateConfig({ contrast: Number(e.target.value), preset: "custom" });
  });
  document.getElementById("cfgCamWarmth")?.addEventListener("input", (e) => {
    PharmaWebcamStudio.updateConfig({ warmth: Number(e.target.value), preset: "custom" });
  });
  document.getElementById("cfgCamSmooth")?.addEventListener("input", (e) => {
    PharmaWebcamStudio.updateConfig({ skinSmooth: Number(e.target.value), preset: "custom" });
  });
  document.getElementById("cfgCamShape")?.addEventListener("change", (e) => {
    PharmaWebcamStudio.updateConfig({ shape: e.target.value });
  });
  document.getElementById("cfgCamSize")?.addEventListener("change", (e) => {
    PharmaWebcamStudio.updateConfig({ size: e.target.value });
  });
  document.getElementById("cfgCamBorder")?.addEventListener("change", (e) => {
    PharmaWebcamStudio.updateConfig({ border: e.target.value });
  });
  document.getElementById("cfgCamRingLight")?.addEventListener("click", () => {
    const cur = PharmaWebcamStudio.getConfig().ringLight;
    PharmaWebcamStudio.updateConfig({ ringLight: !cur });
  });
  document.getElementById("cfgCamMirror")?.addEventListener("click", () => {
    const cur = PharmaWebcamStudio.getConfig().mirror;
    PharmaWebcamStudio.updateConfig({ mirror: !cur });
  });

  // Wireless Phone Camera QR Modal
  document.getElementById("btnConnectPhoneCam")?.addEventListener("click", () => {
    if (!window.PharmaWebcamStudio) return;
    phoneQrModal.classList.add("open");
    const sess = PharmaWebcamStudio.startPhoneHostSession({
      onState: (kind, msg) => {
        phoneQrStatus.textContent = msg;
        phoneQrStatus.style.color = kind === "connected" ? "#059669" : (kind === "error" ? "#EF4444" : "#4C6EF5");
        phoneQrStatus.style.background = kind === "connected" ? "#D1FAE5" : (kind === "error" ? "#FEE2E2" : "#EEF2FF");
      },
      onStream: (stream) => {
        state.webcamStream = stream;
        setTimeout(() => { phoneQrModal.classList.remove("open"); }, 800);
        showToast("Smartphone Camera Connected in HD!");
      },
    });
    if (sess) {
      phoneQrUrlInput.value = sess.joinUrl;
      PharmaWebcamStudio.renderQrToContainer(phoneQrBox, sess.joinUrl);
    }
  });
  document.getElementById("btnClosePhoneQr")?.addEventListener("click", () => {
    phoneQrModal.classList.remove("open");
  });
  phoneQrModal?.addEventListener("click", (e) => {
    if (e.target === phoneQrModal) phoneQrModal.classList.remove("open");
  });
  document.getElementById("btnCopyPhoneUrl")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(phoneQrUrlInput.value);
      showToast("Phone Camera link copied!");
    } catch (_) {
      phoneQrUrlInput.select();
      document.execCommand("copy");
      showToast("Link selected!");
    }
  });

  // Draggable webcam bubble (clamped cleanly inside window bounds)
  let dragCam = false, camOx = 0, camOy = 0;
  webcamPip.addEventListener("pointerdown", (e) => {
    dragCam = true;
    const r = webcamPip.getBoundingClientRect();
    camOx = e.clientX - r.left; camOy = e.clientY - r.top;
    webcamPip.setPointerCapture(e.pointerId);
  });
  webcamPip.addEventListener("pointermove", (e) => {
    if (!dragCam) return;
    const r = webcamPip.getBoundingClientRect();
    const maxL = Math.max(8, window.innerWidth - r.width - 8);
    const maxT = Math.max(8, window.innerHeight - r.height - 8);
    const nx = Math.max(8, Math.min(maxL, e.clientX - camOx));
    const ny = Math.max(8, Math.min(maxT, e.clientY - camOy));
    webcamPip.style.left = `${nx}px`;
    webcamPip.style.top = `${ny}px`;
    webcamPip.style.right = "auto";
    webcamPip.style.bottom = "auto";
  });
  webcamPip.addEventListener("pointerup", () => { dragCam = false; });
  webcamPip.addEventListener("dblclick", () => {
    settingsModal.classList.add("open");
    openSettingsTab("tabCameraStudio");
    populateCameraDevices();
  });

  const studioLogoImg = new Image();
  studioLogoImg.src = "logo.png?v=6";

  // ── ZERO-BANNER STUDIO STAGE COMPOSITOR (NO CHROME STOP-SHARING BAR) ──
  function createStudioStageCaptureStream(targetW, targetH, targetFps) {
    const stageCanvas = document.createElement("canvas");
    stageCanvas.width = targetW;
    stageCanvas.height = targetH;
    const ctx = stageCanvas.getContext("2d");
    const sketchPaneEl = document.getElementById("sketchPane");
    let stopped = false;
    let rafHandle = 0;
    let lastDraw = 0;
    const frameInterval = 1000 / Math.max(15, targetFps || 30);

    // Cached offscreen grid for Tutor Sketch Pad so 30/60fps recording stays ultra-fast
    const gridCacheCanvas = document.createElement("canvas");
    let gridCacheKey = "";
    function getSketchGridCanvas(gw, gh, mode, scale) {
      const wInt = Math.max(1, Math.round(gw));
      const hInt = Math.max(1, Math.round(gh));
      const key = `${wInt}x${hInt}_${mode}_${scale.toFixed(2)}`;
      if (gridCacheKey === key) return gridCacheCanvas;
      gridCacheKey = key;
      gridCacheCanvas.width = wInt;
      gridCacheCanvas.height = hInt;
      const gc = gridCacheCanvas.getContext("2d");
      gc.fillStyle = "#F9FBFF";
      gc.fillRect(0, 0, wInt, hInt);
      if (mode === "ruled") {
        gc.strokeStyle = "#C7D7F4";
        gc.lineWidth = Math.max(1, 1.2 * scale);
        const step = 28 * scale;
        for (let ry = step; ry < hInt; ry += step) {
          gc.beginPath(); gc.moveTo(0, ry); gc.lineTo(wInt, ry); gc.stroke();
        }
      } else if (mode === "dots") {
        gc.fillStyle = "#94A3B8";
        const step = 20 * scale;
        const rDot = Math.max(1.3, 1.45 * scale);
        for (let dx = step / 2; dx < wInt; dx += step) {
          for (let dy = step / 2; dy < hInt; dy += step) {
            gc.beginPath();
            gc.arc(dx, dy, rDot, 0, Math.PI * 2);
            gc.fill();
          }
        }
      }
      return gridCacheCanvas;
    }

    function drawRoundRectPath(c, x, y, w, h, r) {
      const rr = Math.min(r, w / 2, h / 2);
      c.beginPath();
      c.moveTo(x + rr, y);
      c.arcTo(x + w, y, x + w, y + h, rr);
      c.arcTo(x + w, y + h, x, y + h, rr);
      c.arcTo(x, y + h, x, y, rr);
      c.arcTo(x, y, x + w, y, rr);
      c.closePath();
    }

    function drawStageFrame(now) {
      if (stopped) return;
      rafHandle = requestAnimationFrame(drawStageFrame);
      if (now - lastDraw < frameInterval * 0.85) return;
      lastDraw = now;

      const pdfRect = pdfPane.getBoundingClientRect();
      const sketchOpen = sketchPaneEl && !sketchPaneEl.classList.contains("hidden");
      const sketchRect = sketchOpen ? sketchPaneEl.getBoundingClientRect() : null;

      // Slim branded PharmaCode Studio header bar (balances brightness, zero Chrome bar)
      const hdrH = Math.round(targetH * 0.046);
      const pad = Math.round(targetH * 0.008);
      const contentTop = hdrH + pad;
      const contentW = targetW - pad * 2;
      const contentH = targetH - contentTop - pad;

      const stageLeft = pdfRect.left;
      const stageTop = Math.min(pdfRect.top, sketchRect ? sketchRect.top : pdfRect.top);
      const stageRight = sketchRect ? Math.max(pdfRect.right, sketchRect.right) : pdfRect.right;
      const stageBottom = Math.max(pdfRect.bottom, sketchRect ? sketchRect.bottom : pdfRect.bottom);
      const stageW = Math.max(1, stageRight - stageLeft);
      const stageH = Math.max(1, stageBottom - stageTop);

      const scale = Math.min(contentW / stageW, contentH / stageH);
      const offX = pad + (contentW - stageW * scale) / 2;
      const offY = contentTop + (contentH - stageH * scale) / 2;

      const mapX = (clientX) => offX + (clientX - stageLeft) * scale;
      const mapY = (clientY) => offY + (clientY - stageTop) * scale;

      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      // Balanced cool slate desk backdrop (prevents blinding all-white glare)
      ctx.fillStyle = "#D4DFF0";
      ctx.fillRect(0, 0, targetW, targetH);

      // 0. Branded PharmaCode Navy Top Bar
      const hdrGrad = ctx.createLinearGradient(0, 0, targetW, 0);
      hdrGrad.addColorStop(0, "#0F1A47");
      hdrGrad.addColorStop(0.55, "#1A2B6B");
      hdrGrad.addColorStop(1, "#253D93");
      ctx.fillStyle = hdrGrad;
      ctx.fillRect(0, 0, targetW, hdrH);

      const logoSz = Math.round(hdrH * 0.68);
      const logoY = Math.round((hdrH - logoSz) / 2);
      if (studioLogoImg.complete && studioLogoImg.naturalWidth > 0) {
        ctx.save();
        drawRoundRectPath(ctx, pad + 6, logoY, logoSz, logoSz, 8);
        ctx.clip();
        ctx.drawImage(studioLogoImg, pad + 6, logoY, logoSz, logoSz);
        ctx.restore();
      }
      const txtX = pad + 14 + logoSz;
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `800 ${Math.round(hdrH * 0.36)}px Nunito, sans-serif`;
      ctx.fillText("PharmaCode Studio", txtX, hdrH * 0.56);
      ctx.fillStyle = "#93C5FD";
      ctx.font = `700 ${Math.round(hdrH * 0.22)}px Inter, sans-serif`;
      ctx.fillText("CODE • CURE • CARE", txtX, hdrH * 0.84);

      const lecTitle = (document.getElementById("lectureTitle")?.value || "").replace(/_/g, " ");
      const pgTxt = `Page ${state.currentPage} / ${state.numPages || 1}`;
      ctx.textAlign = "right";
      ctx.fillStyle = "#E2E8F0";
      ctx.font = `700 ${Math.round(hdrH * 0.30)}px Inter, sans-serif`;
      ctx.fillText(`${lecTitle ? lecTitle + "  ·  " : ""}${pgTxt}`, targetW - pad - 10, hdrH * 0.62);
      ctx.textAlign = "left";

      // 1. PDF Viewport Panel
      const px = mapX(pdfRect.left);
      const py = mapY(pdfRect.top);
      const pw = pdfRect.width * scale;
      const ph = pdfRect.height * scale;

      ctx.save();
      drawRoundRectPath(ctx, px, py, pw, ph, 16 * scale);
      ctx.fillStyle = "#CBD5E1";
      ctx.fill();
      ctx.clip();

      const cards = pdfPane.querySelectorAll(".page-card");
      for (const card of cards) {
        const cr = card.getBoundingClientRect();
        if (cr.bottom < pdfRect.top) continue;
        if (cr.top > pdfRect.bottom) break;
        const cx = mapX(cr.left);
        const cy = mapY(cr.top);
        const cw = cr.width * scale;
        const ch = cr.height * scale;

        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(cx, cy, cw, ch);
        ctx.strokeStyle = "#94A3B8";
        ctx.lineWidth = Math.max(1, 1.2 * scale);
        ctx.strokeRect(cx, cy, cw, ch);

        const pdfL = card.querySelector("canvas.pdf-render");
        const hlL = card.querySelector("canvas.hl-layer");
        const inkL = card.querySelector("canvas.ink-layer");
        const liveL = card.querySelector("canvas.live-layer");

        if (pdfL && pdfL.width > 1) ctx.drawImage(pdfL, cx, cy, cw, ch);
        if (hlL && hlL.width > 1) {
          ctx.save();
          ctx.globalCompositeOperation = "multiply";
          ctx.drawImage(hlL, cx, cy, cw, ch);
          ctx.restore();
        }
        if (inkL && inkL.width > 1) ctx.drawImage(inkL, cx, cy, cw, ch);
        if (liveL && liveL.width > 1) ctx.drawImage(liveL, cx, cy, cw, ch);
        ctx.restore();
      }
      ctx.restore();

      // 2. Tutor Sketch Pad Panel (full branded header + stamp bar + crisp grid + ink)
      if (sketchOpen && sketchRect && sketchRect.width > 10) {
        const sx = mapX(sketchRect.left);
        const sy = mapY(sketchRect.top);
        const sw = sketchRect.width * scale;
        const sh = sketchRect.height * scale;

        ctx.save();
        drawRoundRectPath(ctx, sx, sy, sw, sh, 16 * scale);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.strokeStyle = "#94A3B8";
        ctx.lineWidth = Math.max(1, 1.5 * scale);
        ctx.stroke();
        ctx.clip();

        const wrapR = sketchWrap.getBoundingClientRect();
        const wx = mapX(wrapR.left);
        const wy = mapY(wrapR.top);
        const ww = wrapR.width * scale;
        const wh = wrapR.height * scale;
        const topTotalH = Math.max(40 * scale, wy - sy);
        const topHeadH = topTotalH * 0.62;
        const stampsH = topTotalH - topHeadH;

        // Sketch header gradient
        const sg = ctx.createLinearGradient(sx, sy, sx + sw, sy + topHeadH);
        sg.addColorStop(0, "#E0E7FF");
        sg.addColorStop(1, "#FFFFFF");
        ctx.fillStyle = sg;
        ctx.fillRect(sx, sy, sw, topHeadH);

        // Brand logo + title + subtitle
        const sLogoSz = Math.min(34 * scale, topHeadH * 0.68);
        const sLogoX = sx + 12 * scale;
        const sLogoY = sy + (topHeadH - sLogoSz) / 2;
        if (studioLogoImg.complete && studioLogoImg.naturalWidth > 0) {
          ctx.save();
          drawRoundRectPath(ctx, sLogoX, sLogoY, sLogoSz, sLogoSz, 8 * scale);
          ctx.clip();
          ctx.drawImage(studioLogoImg, sLogoX, sLogoY, sLogoSz, sLogoSz);
          ctx.restore();
        }
        ctx.fillStyle = "#1A2B6B";
        ctx.font = `900 ${Math.round(14 * scale)}px Nunito, sans-serif`;
        ctx.fillText("Tutor Sketch Pad", sLogoX + sLogoSz + 9 * scale, sy + topHeadH * 0.48);
        ctx.fillStyle = "#4C6EF5";
        ctx.font = `700 ${Math.round(10 * scale)}px Inter, sans-serif`;
        ctx.fillText("Auto-Shape & Calligraphy Ink", sLogoX + sLogoSz + 9 * scale, sy + topHeadH * 0.78);

        // Mode pill on right of sketch header
        const bModeLabel = document.getElementById("btnBoardBg")?.textContent || "Dots";
        const pillW = 46 * scale, pillH = 20 * scale;
        const pillX = sx + sw - pillW - 12 * scale;
        const pillY = sy + (topHeadH - pillH) / 2;
        drawRoundRectPath(ctx, pillX, pillY, pillW, pillH, 6 * scale);
        ctx.fillStyle = "#F8FAFF";
        ctx.fill();
        ctx.strokeStyle = "#CBD5E1";
        ctx.lineWidth = Math.max(1, scale);
        ctx.stroke();
        ctx.fillStyle = "#1A2B6B";
        ctx.font = `700 ${Math.round(10 * scale)}px Inter, sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(bModeLabel, pillX + pillW / 2, pillY + pillH * 0.68);
        ctx.textAlign = "left";

        // Stamp toolbar strip (3-Venn, Flow Box, Table)
        ctx.fillStyle = "#F1F5F9";
        ctx.fillRect(sx, sy + topHeadH, sw, stampsH);
        ctx.strokeStyle = "#CBD5E1";
        ctx.beginPath();
        ctx.moveTo(sx, sy + topHeadH); ctx.lineTo(sx + sw, sy + topHeadH);
        ctx.moveTo(sx, wy); ctx.lineTo(sx + sw, wy);
        ctx.stroke();

        const stampTags = ["3-Venn", "Flow Box", "Table"];
        let bxCursor = sx + 10 * scale;
        const btnH = Math.min(22 * scale, stampsH * 0.72);
        const btnY = sy + topHeadH + (stampsH - btnH) / 2;
        ctx.font = `700 ${Math.round(10 * scale)}px Inter, sans-serif`;
        for (const lbl of stampTags) {
          const bw2 = (lbl.length * 6.5 + 16) * scale;
          drawRoundRectPath(ctx, bxCursor, btnY, bw2, btnH, 6 * scale);
          ctx.fillStyle = "#FFFFFF";
          ctx.fill();
          ctx.strokeStyle = "#CBD5E1";
          ctx.stroke();
          ctx.fillStyle = "#1A2B6B";
          ctx.textAlign = "center";
          ctx.fillText(lbl, bxCursor + bw2 / 2, btnY + btnH * 0.68);
          bxCursor += bw2 + 6 * scale;
        }
        ctx.textAlign = "left";

        // Grid background matching Dots / Ruled / Plain (cached offscreen)
        ctx.save();
        ctx.beginPath();
        ctx.rect(wx, wy, ww, wh);
        ctx.clip();
        const bMode = sketchWrap.classList.contains("board-ruled")
          ? "ruled"
          : (sketchWrap.classList.contains("board-plain") ? "plain" : "dots");
        const gCanvas = getSketchGridCanvas(ww, wh, bMode, scale);
        ctx.drawImage(gCanvas, wx, wy, ww, wh);

        if (sketchHl && sketchHl.width > 1) {
          ctx.save();
          ctx.globalCompositeOperation = "multiply";
          ctx.drawImage(sketchHl, wx, wy, ww, wh);
          ctx.restore();
        }
        if (sketchInk && sketchInk.width > 1) ctx.drawImage(sketchInk, wx, wy, ww, wh);
        if (sketchLive && sketchLive.width > 1) ctx.drawImage(sketchLive, wx, wy, ww, wh);
        ctx.restore();
        ctx.restore();
      }

      // 3. Teacher Webcam Bubble (clamped cleanly inside recording frame so it never clips)
      const camSpec = window.PharmaWebcamStudio?.getBubbleDrawSpec?.();
      if (camSpec && camSpec.rect.width > 10) {
        const br = camSpec.rect;
        const margin = 18 * scale;
        const bw = br.width * scale;
        const bh = br.height * scale;
        const bx = Math.max(margin, Math.min(targetW - bw - margin, mapX(br.left)));
        const by = Math.max(margin, Math.min(targetH - bh - margin, mapY(br.top)));
        const radius = camSpec.shape === "circle" ? Math.min(bw, bh) / 2 : 22 * scale;

        ctx.save();
        ctx.shadowColor = "rgba(15, 26, 71, 0.35)";
        ctx.shadowBlur = 22 * scale;
        drawRoundRectPath(ctx, bx, by, bw, bh, radius);
        ctx.fillStyle = "#0F1A47";
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.clip();
        ctx.drawImage(camSpec.canvas, bx, by, bw, bh);
        ctx.restore();

        ctx.save();
        drawRoundRectPath(ctx, bx, by, bw, bh, radius);
        ctx.strokeStyle = camSpec.borderColor;
        ctx.lineWidth = camSpec.borderWidth * scale;
        ctx.stroke();
        ctx.restore();
      }

      // 4. Cursor / Laser Pointer Indicator
      if (cursorVisible && cursorX >= stageLeft && cursorX <= stageRight && cursorY >= stageTop && cursorY <= stageBottom) {
        const lx = mapX(cursorX);
        const ly = mapY(cursorY);
        ctx.save();
        if (state.tool === "laser") {
          const g = ctx.createRadialGradient(lx, ly, 0, lx, ly, 16 * scale);
          g.addColorStop(0, "#FFFFFF");
          g.addColorStop(0.45, "#EF4444");
          g.addColorStop(1, "rgba(239,68,68,0)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(lx, ly, 16 * scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (state.tool === "spotlight") {
          ctx.strokeStyle = "#8B5CF6";
          ctx.lineWidth = 2.5 * scale;
          ctx.beginPath();
          ctx.arc(lx, ly, 14 * scale, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          const rad = Math.max(6, state.width * 1.1) * scale;
          ctx.strokeStyle = state.tool === "eraser" ? "#1A2B6B" : state.color;
          ctx.lineWidth = 2 * scale;
          ctx.beginPath();
          ctx.arc(lx, ly, rad, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      ctx.restore();
    }

    drawStageFrame(performance.now());
    const stream = stageCanvas.captureStream(targetFps || 30);
    const vTrack = stream.getVideoTracks()[0];
    if (vTrack && "contentHint" in vTrack) {
      try { vTrack.contentHint = "detail"; } catch (_) {}
    }

    return {
      stream,
      stop: () => {
        stopped = true;
        if (rafHandle) cancelAnimationFrame(rafHandle);
        stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
      },
    };
  }

  // ── FULL HD 1080p SCREEN + MIC RECORDER WITH PAUSE & VAULT SAVE ──
  const btnRecord = document.getElementById("btnRecord");
  const btnPauseRec = document.getElementById("btnPauseRec");
  const countdownEl = document.getElementById("countdownOverlay");

  function fmtTime(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, "0");
    const s = String(sec % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  async function runCountdown() {
    if (!state.recCountdown) return;
    countdownEl.classList.add("open");
    for (const n of [3, 2, 1]) {
      countdownEl.textContent = String(n);
      await new Promise((r) => setTimeout(r, 850));
    }
    countdownEl.classList.remove("open");
  }

  btnPauseRec.addEventListener("click", () => {
    if (!state.recorder) return;
    if (state.recorder.state === "recording") {
      state.recorder.pause();
      state.recAudioCtx?.suspend?.().catch(() => {});
      btnPauseRec.textContent = "Resume";
      btnRecord.querySelector("span").textContent = `Paused ${fmtTime(state.recSeconds)}`;
      showToast("Recording Paused");
    } else if (state.recorder.state === "paused") {
      state.recAudioCtx?.resume?.().catch(() => {});
      state.recorder.resume();
      btnPauseRec.textContent = "Pause";
      btnRecord.querySelector("span").textContent = `Stop ${fmtTime(state.recSeconds)}`;
      showToast("Recording Resumed");
    }
  });

  function pickOptimalRecorderMime(hasAudio) {
    const candidates = hasAudio
      ? [
          "video/mp4;codecs=avc1.640028,mp4a.40.2",
          "video/mp4;codecs=avc1.4D401F,mp4a.40.2",
          "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
          "video/webm;codecs=vp9,opus",
          "video/webm;codecs=h264,opus",
          "video/webm;codecs=vp8,opus",
          "video/webm",
        ]
      : [
          "video/mp4;codecs=avc1.640028",
          "video/mp4;codecs=avc1.4D401F",
          "video/mp4;codecs=avc1.42E01E",
          "video/webm;codecs=vp9",
          "video/webm;codecs=h264",
          "video/webm;codecs=vp8",
          "video/webm",
        ];
    for (const m of candidates) {
      if (MediaRecorder.isTypeSupported(m)) return m;
    }
    return "";
  }

  function downloadBlobFallback(blob, fileName) {
    try {
      const u = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = u;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 15000);
    } catch (_) {}
  }

  btnRecord.addEventListener("click", async () => {
    if (state.recorder && (state.recorder.state === "recording" || state.recorder.state === "paused")) {
      try {
        btnRecord.disabled = true;
        btnRecord.querySelector("span").textContent = "Stopping...";
        if (state.recorder.state === "recording") {
          try { state.recorder.requestData(); } catch (_) {}
        }
        state.recorder.stop();
      } catch (_) {
        btnRecord.disabled = false;
      }
      return;
    }
    let stageCapture = null;
    try {
      const targetW = state.recRes === "1080p" ? 1920 : 1280;
      const targetH = state.recRes === "1080p" ? 1080 : 720;
      let dispStream = null;

      if (state.recCaptureMode === "screen") {
        dispStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: targetW, max: targetW },
            height: { ideal: targetH, max: targetH },
            frameRate: { ideal: state.recFps, max: state.recFps },
          },
          audio: state.recSysAudio,
          preferCurrentTab: true,
          systemAudio: state.recSysAudio ? "include" : "exclude",
        });
        const vTrack = dispStream.getVideoTracks()[0];
        if (vTrack && "contentHint" in vTrack) {
          try { vTrack.contentHint = "detail"; } catch (_) {}
        }
      } else {
        stageCapture = createStudioStageCaptureStream(targetW, targetH, state.recFps);
        dispStream = stageCapture.stream;
      }

      let combined = dispStream;
      state.recStreams = [dispStream];

      if (state.recMic) {
        try {
          const got = await acquireRecordingMicStream({ autoGain: true });
          const micStream = got.stream;
          state.recStreams.push(micStream);
          const ac = new AudioContext({ sampleRate: 48000 });
          if (ac.state === "suspended") await ac.resume().catch(() => {});
          state.recAudioCtx = ac;
          const dest = ac.createMediaStreamDestination();
          const micSrc = ac.createMediaStreamSource(micStream);
          const pipe = await buildStudioAudioPipeline(ac, micSrc);
          state.recRnnoiseNode = pipe.rnnoiseNode;
          pipe.outputNode.connect(dest);
          if (state.recSysAudio && state.recCaptureMode === "screen" && dispStream.getAudioTracks().length) {
            ac.createMediaStreamSource(dispStream).connect(dest);
          }
          combined = new MediaStream([...dispStream.getVideoTracks(), ...dest.stream.getAudioTracks()]);
        } catch (micErr) {
          console.warn("Mic capture skipped:", micErr);
        }
      }

      await runCountdown();
      // Let browser finish painting clean UI (no countdown flash in frame 1)
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))));

      const hasAudio = combined.getAudioTracks().length > 0;
      const mime = pickOptimalRecorderMime(hasAudio);
      const isMp4Native = mime.startsWith("video/mp4");
      const bps = state.recRes === "720p" ? 6500000 : (state.recFps >= 60 ? 14000000 : 10000000);
      const recOpts = mime
        ? (hasAudio ? { mimeType: mime, videoBitsPerSecond: bps, audioBitsPerSecond: 128000 } : { mimeType: mime, videoBitsPerSecond: bps })
        : { videoBitsPerSecond: bps };

      let rec;
      let actualMime = mime;
      try {
        rec = new MediaRecorder(combined, recOpts);
      } catch (_) {
        actualMime = "";
        rec = new MediaRecorder(combined);
      }
      const isActualMp4 = (rec.mimeType || actualMime || "").startsWith("video/mp4");

      state.recChunks = [];
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) state.recChunks.push(ev.data);
      };

      rec.onerror = (ev) => {
        console.error("MediaRecorder error:", ev);
        clearInterval(state.recTimerId);
        state.recorder = null;
        if (stageCapture) stageCapture.stop();
        state.recStreams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
        try { state.recRnnoiseNode?.destroy(); state.recAudioCtx?.close(); } catch (_) {}
        state.recRnnoiseNode = null;
        state.recAudioCtx = null;
        btnRecord.disabled = false;
        btnRecord.classList.remove("rec-on");
        btnRecord.querySelector("span").textContent = "Record HD";
        btnPauseRec.style.display = "none";
        showToast("Recording error — try 30fps or WebM");
      };

      rec.onstop = async () => {
        clearInterval(state.recTimerId);
        state.recorder = null;
        if (stageCapture) stageCapture.stop();
        state.recStreams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
        try { state.recRnnoiseNode?.destroy(); state.recAudioCtx?.close(); } catch (_) {}
        state.recRnnoiseNode = null;
        state.recAudioCtx = null;
        btnRecord.disabled = true;
        btnRecord.classList.remove("rec-on");
        btnPauseRec.style.display = "none";

        try {
          const blobType = isActualMp4 ? "video/mp4" : "video/webm";
          const ext = isActualMp4 ? "mp4" : "webm";
          const blob = new Blob(state.recChunks, { type: blobType });
          state.recChunks = [];

          if (!blob || blob.size < 256) {
            showToast("Recording too short — discarded");
            return;
          }

          const titleBase = (document.getElementById("lectureTitle").value || "PharmaCode_Lecture").replace(/[^a-zA-Z0-9_-]/g, "_");
          const fileName = `${titleBase}_${Date.now()}.${ext}`;

          let savedToServer = false;
          const localCheck = await detectLocalBackend();
          if (localCheck.ok) {
            btnRecord.querySelector("span").textContent = state.recAutoMp4 ? "Optimizing..." : "Saving...";
            try {
              const res = await fetch(
                `/api/save-recording?name=${encodeURIComponent(fileName)}&mp4=${state.recAutoMp4 ? "1" : "0"}&anc=${state.recNoiseCancel ? "1" : "0"}&deecho=${state.recDeEcho ? "1" : "0"}&fps=${state.recFps}`,
                { method: "POST", body: blob }
              );
              if (res.ok && res.headers.get("content-type")?.includes("application/json")) {
                const saved = await res.json();
                if (saved?.ok) {
                  savedToServer = true;
                  showToast(`Saved ${saved.name} to Recordings Vault!`);
                }
              }
            } catch (_) {}
          }

          if (!savedToServer) {
            btnRecord.querySelector("span").textContent = "Saving...";
            try {
              await StudioIDB.put("recordings", {
                name: fileName,
                blob,
                ext: ext.toUpperCase(),
                sizeMb: +(blob.size / (1024 * 1024)).toFixed(2),
                createdAt: Math.floor(Date.now() / 1000),
              });
              showToast(`Saved ${fileName} to Browser Vault!`);
            } catch (idbErr) {
              console.error("IndexedDB save failed:", idbErr);
              downloadBlobFallback(blob, fileName);
              showToast("Browser Vault full — downloaded directly to PC!");
            }
          }

          settingsModal.classList.add("open");
          openSettingsTab("tabRecordings");
          await refreshRecordings();
        } finally {
          btnRecord.disabled = false;
          btnRecord.querySelector("span").textContent = "Record HD";
        }
      };

      dispStream.getVideoTracks()[0].addEventListener("ended", () => {
        if (rec.state !== "inactive") rec.stop();
      });

      rec.start(1000);
      state.recorder = rec;
      state.recSeconds = 0;
      btnPauseRec.style.display = "inline-flex";
      btnPauseRec.textContent = "Pause";
      btnRecord.classList.add("rec-on");
      btnRecord.querySelector("span").textContent = "Stop 00:00";
      state.recTimerId = setInterval(() => {
        if (rec.state === "recording") {
          state.recSeconds++;
          btnRecord.querySelector("span").textContent = `Stop ${fmtTime(state.recSeconds)}`;
        }
      }, 1000);
      showToast(`Recording ${state.recRes} · ${state.recFps}fps (Studio Mode)`);
    } catch (_) {
      countdownEl.classList.remove("open");
      if (stageCapture) stageCapture.stop();
      state.recStreams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
      state.recorder = null;
      btnRecord.disabled = false;
      btnRecord.classList.remove("rec-on");
      btnRecord.querySelector("span").textContent = "Record HD";
      btnPauseRec.style.display = "none";
      showToast("Recording cancelled");
    }
  });

  // ── PAGE NAVIGATION, FULLSCREEN, PWA INSTALL, BOARD MODES & BACKUP ───
  document.getElementById("btnPrevPage")?.addEventListener("click", () => scrollToPage(state.currentPage - 1));
  document.getElementById("btnNextPage")?.addEventListener("click", () => scrollToPage(state.currentPage + 1));

  // Sketch Pad Background Mode Cycle (Dots -> Ruled -> Plain)
  const boardModes = [
    { id: "dots", label: "Dots", cls: "" },
    { id: "ruled", label: "Ruled", cls: "board-ruled" },
    { id: "plain", label: "Plain", cls: "board-plain" },
  ];
  let boardModeIdx = Math.max(0, boardModes.findIndex((m) => m.id === savedPrefs.boardBg));
  function applyBoardBgMode() {
    const mode = boardModes[boardModeIdx] || boardModes[0];
    sketchWrap.classList.remove("board-ruled", "board-plain");
    if (mode.cls) sketchWrap.classList.add(mode.cls);
    const btnBg = document.getElementById("btnBoardBg");
    if (btnBg) btnBg.textContent = mode.label;
    try {
      const p = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      p.boardBg = mode.id;
      localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    } catch (_) {}
  }
  applyBoardBgMode();
  document.getElementById("btnBoardBg")?.addEventListener("click", () => {
    boardModeIdx = (boardModeIdx + 1) % boardModes.length;
    applyBoardBgMode();
    showToast(`Board Grid: ${boardModes[boardModeIdx].label}`);
  });

  document.getElementById("btnExportBoard")?.addEventListener("click", () => {
    if (!sketchInk || sketchInk.width <= 1) return;
    const out = document.createElement("canvas");
    out.width = sketchInk.width;
    out.height = sketchInk.height;
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, out.width, out.height);
    if (sketchHl && sketchHl.width > 1) {
      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(sketchHl, 0, 0);
      ctx.restore();
    }
    const hadSel = state.selection;
    if (hadSel?.key === "board") redrawKey("board", false);
    ctx.drawImage(sketchInk, 0, 0);
    if (hadSel?.key === "board") redrawKey("board", true);
    const a = document.createElement("a");
    a.href = out.toDataURL("image/png");
    a.download = `${(document.getElementById("lectureTitle").value || "PharmaCode").replace(/[^a-zA-Z0-9_-]/g, "_")}_board.png`;
    a.click();
    showToast("Saved Sketch Board PNG");
  });

  // Fullscreen Mode Toggle (F)
  function syncFullscreenBtn() {
    const fs = Boolean(document.fullscreenElement);
    const b1 = document.getElementById("btnFullscreen");
    const b2 = document.getElementById("btnSettingsFullscreen");
    if (b1) b1.classList.toggle("active", fs);
    if (b2) b2.textContent = fs ? "Exit Fullscreen (F)" : "Fullscreen (F)";
    setTimeout(resizeSketchBoard, 80);
  }
  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen({ navigationUI: "hide" });
        showToast("Fullscreen Active (Press F or Esc to exit)");
      } else {
        await document.exitFullscreen();
      }
    } catch (_) {
      showToast("Use F11 or App Mode for Fullscreen");
    }
  }
  document.getElementById("btnFullscreen")?.addEventListener("click", toggleFullscreen);
  document.getElementById("btnSettingsFullscreen")?.addEventListener("click", toggleFullscreen);
  document.addEventListener("fullscreenchange", syncFullscreenBtn);

  // Keyboard shortcuts for Fullscreen (F) & Page Turning (ArrowLeft/ArrowRight/PageUp/PageDown)
  window.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "f") { e.preventDefault(); toggleFullscreen(); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); scrollToPage(state.currentPage - 1); }
      else if (e.key === "ArrowRight" || e.key === "PageDown") { e.preventDefault(); scrollToPage(state.currentPage + 1); }
    }
  });

  // Notes Backup JSON Export / Import
  document.getElementById("btnExportNotes")?.addEventListener("click", () => {
    const payload = {
      app: "PharmaCode Studio",
      docId: state.docId,
      exportedAt: new Date().toISOString(),
      annotations: state.annotations,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${state.docId.replace(/\.pdf$/i, "")}_notes_backup.json`;
    a.click();
    showToast("Exported all annotations backup (.json)");
  });
  document.getElementById("btnImportNotes")?.addEventListener("click", () => {
    document.getElementById("notesFileInput")?.click();
  });
  document.getElementById("notesFileInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const ann = parsed?.annotations && typeof parsed.annotations === "object" ? parsed.annotations : parsed;
      if (!ann || typeof ann !== "object") throw new Error("Invalid backup");
      state.annotations = { board: [], ...ann };
      state.selection = null;
      saveAnnotations();
      redrawAll();
      showToast("Restored study notes & board diagrams!");
    } catch (_) {
      showToast("Invalid JSON backup file");
    } finally {
      e.target.value = "";
    }
  });

  // PWA Service Worker + Desktop App Install Flow
  let deferredInstallPrompt = null;
  const installBanner = document.getElementById("installBanner");
  const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (!isStandalone && !sessionStorage.getItem("pc_install_dismissed")) {
      setTimeout(() => {
        if (deferredInstallPrompt && !isStandalone) installBanner?.classList.add("open");
      }, 1800);
    }
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    installBanner?.classList.remove("open");
    const b1 = document.getElementById("btnInstallApp");
    if (b1) b1.style.display = "none";
    showToast("PharmaCode Studio installed as PC Desktop App!");
  });

  async function triggerInstallApp() {
    if (isStandalone) {
      return toggleFullscreen();
    }
    if (deferredInstallPrompt) {
      installBanner?.classList.remove("open");
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice.catch(() => ({ outcome: "dismissed" }));
      if (choice.outcome === "accepted") {
        deferredInstallPrompt = null;
        showToast("Installing PharmaCode Studio Desktop App...");
      }
      return;
    }
    // Helpful fallback when browser bar install icon isn't prompted via JS
    showToast("Click the Install icon in Chrome/Edge address bar or run Open_PharmaCode_App.bat");
  }
  document.getElementById("btnInstallApp")?.addEventListener("click", triggerInstallApp);
  document.getElementById("btnBannerInstall")?.addEventListener("click", triggerInstallApp);
  document.getElementById("btnSettingsInstall")?.addEventListener("click", triggerInstallApp);
  document.getElementById("btnBannerDismiss")?.addEventListener("click", () => {
    sessionStorage.setItem("pc_install_dismissed", "1");
    installBanner?.classList.remove("open");
  });

  // Boot default PDF
  loadPdfFromUrlOrBytes("sample_BP103T_Unit_1.pdf", "sample_BP103T_Unit_1.pdf", "BP103T_Unit1_Psychology").catch(() => {
    showToast("Click Open PDF to load your PDF");
  });
})();
