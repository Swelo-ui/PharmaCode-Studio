/**
 * PharmaCode Webcam Studio Engine
 * - Real-time AI Person Segmentation via MediaPipe SelfieSegmentation (Apache-2.0)
 * - Background Blur (Soft / Studio Bokeh) & Virtual Scenery Presets + Custom Image
 * - Professional Face Lighting, Warmth, Contrast, Soft-Skin & Ring-Light Grading
 * - Multi-Camera Device Switcher + Wireless Smartphone Camera (WebRTC / PeerJS + QR)
 */
(function (global) {
  "use strict";

  const WEBCAM_PREFS_KEY = "pharmacode_webcam_studio_v1";
  const DEFAULT_CFG = {
    deviceId: "",
    bgMode: "blur-soft", // none | blur-soft | blur-strong | scene-office | scene-pharma | scene-library | scene-navy | scene-dark | scene-custom
    preset: "studio",    // natural | studio | warm | crisp | cinema
    brightness: 108,     // 80..145 (%)
    contrast: 106,       // 85..135 (%)
    warmth: 8,           // -25..35
    saturate: 106,       // 75..140 (%)
    skinSmooth: 22,      // 0..100 (%)
    ringLight: true,
    mirror: true,
    shape: "circle",     // circle | rounded | portrait
    size: "md",          // sm | md | lg
    border: "blue",      // blue | white | gold | none
    customBgDataUrl: "",
  };

  function loadCfg() {
    try {
      return Object.assign({}, DEFAULT_CFG, JSON.parse(localStorage.getItem(WEBCAM_PREFS_KEY) || "{}"));
    } catch (_) {
      return Object.assign({}, DEFAULT_CFG);
    }
  }

  const PRESETS = {
    natural: { brightness: 102, contrast: 102, warmth: 2, saturate: 102, skinSmooth: 10, ringLight: false },
    studio:  { brightness: 109, contrast: 107, warmth: 8, saturate: 106, skinSmooth: 24, ringLight: true },
    warm:    { brightness: 108, contrast: 105, warmth: 20, saturate: 110, skinSmooth: 28, ringLight: true },
    crisp:   { brightness: 112, contrast: 112, warmth: -6, saturate: 108, skinSmooth: 14, ringLight: true },
    cinema:  { brightness: 100, contrast: 118, warmth: 6, saturate: 96, skinSmooth: 20, ringLight: true },
  };

  const SIZE_MAP = {
    sm: { w: 122, h: 122, pw: 114, ph: 148 },
    md: { w: 154, h: 154, pw: 142, ph: 184 },
    lg: { w: 194, h: 194, pw: 176, ph: 228 },
  };

  const BORDER_MAP = {
    blue: "4px solid #4C6EF5",
    white: "4px solid #FFFFFF",
    gold: "4px solid #F59E0B",
    none: "2px solid rgba(255,255,255,0.22)",
  };

  const BORDER_COLOR_MAP = {
    blue: "#4C6EF5",
    white: "#FFFFFF",
    gold: "#F59E0B",
    none: "rgba(255,255,255,0.35)",
  };

  const cfg = loadCfg();
  let sourceVideo = null;
  let outputCanvas = null;
  let previewCanvas = null;
  let pipBox = null;
  let activeStream = null;
  let activeSourceType = "local"; // "local" | "phone"
  let rafId = 0;
  let running = false;

  // Offscreen processing buffers
  const W = 480;
  const H = 480;
  const cropCanvas = document.createElement("canvas");
  cropCanvas.width = W; cropCanvas.height = H;
  const cropCtx = cropCanvas.getContext("2d");

  const fgCanvas = document.createElement("canvas");
  fgCanvas.width = W; fgCanvas.height = H;
  const fgCtx = fgCanvas.getContext("2d");

  const smoothCanvas = document.createElement("canvas");
  smoothCanvas.width = W; smoothCanvas.height = H;
  const smoothCtx = smoothCanvas.getContext("2d");

  const bgCanvas = document.createElement("canvas");
  bgCanvas.width = W; bgCanvas.height = H;
  const bgCtx = bgCanvas.getContext("2d");

  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = W; maskCanvas.height = H;
  const maskCtx = maskCanvas.getContext("2d");

  // 256x256 input buffer matching MediaPipe SelfieSegmentation native resolution (3.5x faster)
  const SEG_SZ = 256;
  const segInputCanvas = document.createElement("canvas");
  segInputCanvas.width = SEG_SZ; segInputCanvas.height = SEG_SZ;
  const segInputCtx = segInputCanvas.getContext("2d");

  // MediaPipe SelfieSegmentation state
  let segModel = null;
  let segLoading = false;
  let segReady = false;
  let segBusy = false;
  let lastSegMask = null;
  let lastSegTime = 0;
  let lastSegStart = 0;
  let lastSegDuration = 28;
  let customBgImg = null;
  let cachedSceneId = "";
  const sceneCacheCanvas = document.createElement("canvas");
  sceneCacheCanvas.width = W; sceneCacheCanvas.height = H;

  // PeerJS Phone Camera state
  let peer = null;
  let activePhoneCall = null;
  let activePhoneConn = null;
  let phoneAudioStream = null;
  let currentRoomId = "";
  let onStatusCallback = null;

  function saveCfg() {
    try { localStorage.setItem(WEBCAM_PREFS_KEY, JSON.stringify(cfg)); } catch (_) {}
  }

  function needsSegmentation() {
    return cfg.bgMode !== "none";
  }

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-dynamic-src="${src}"]`);
      if (existing) {
        if (existing.dataset.loaded === "1") return resolve();
        existing.addEventListener("load", () => resolve());
        existing.addEventListener("error", () => reject(new Error("Script failed")));
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.crossOrigin = "anonymous";
      s.dataset.dynamicSrc = src;
      s.onload = () => { s.dataset.loaded = "1"; resolve(); };
      s.onerror = () => reject(new Error("Could not load " + src));
      document.head.appendChild(s);
    });
  }

  async function ensureSegmentationReady() {
    if (segReady || segLoading) return segReady;
    segLoading = true;
    try {
      if (typeof global.SelfieSegmentation === "undefined") {
        await loadScriptOnce("https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/selfie_segmentation.js");
      }
      if (typeof global.SelfieSegmentation === "undefined") {
        throw new Error("SelfieSegmentation unavailable");
      }
      segModel = new global.SelfieSegmentation({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/${file}`,
      });
      // modelSelection: 0 is the 256x256 square portrait model matching our 480x480 1:1 cropCanvas
      segModel.setOptions({ modelSelection: 0, selfieMode: false });
      segModel.onResults((results) => {
        if (lastSegStart) lastSegDuration = Math.min(120, Math.max(12, performance.now() - lastSegStart));
        if (results && results.segmentationMask) {
          maskCtx.save();
          maskCtx.clearRect(0, 0, W, H);
          // Slight expansion + 3px feather keeps ears, glasses, hair & shoulders crisp without clipping
          maskCtx.filter = "blur(3px)";
          maskCtx.drawImage(results.segmentationMask, -2, -2, W + 4, H + 4);
          maskCtx.restore();
          lastSegMask = maskCanvas;
        }
        segBusy = false;
      });
      segReady = true;
    } catch (err) {
      console.warn("MediaPipe SelfieSegmentation fallback:", err);
      segReady = false;
    } finally {
      segLoading = false;
    }
    return segReady;
  }

  function loadCustomBgImage(dataUrl) {
    if (!dataUrl) { customBgImg = null; return; }
    const img = new Image();
    img.onload = () => { customBgImg = img; cachedSceneId = ""; };
    img.src = dataUrl;
  }
  if (cfg.customBgDataUrl) loadCustomBgImage(cfg.customBgDataUrl);

  function renderVirtualSceneToCache(mode) {
    if (cachedSceneId === mode) return;
    cachedSceneId = mode;
    const ctx = sceneCacheCanvas.getContext("2d");
    ctx.clearRect(0, 0, W, H);

    if (mode === "scene-custom" && customBgImg) {
      drawCoverImage(ctx, customBgImg, W, H, false);
      ctx.fillStyle = "rgba(15, 23, 62, 0.12)";
      ctx.fillRect(0, 0, W, H);
      return;
    }

    if (mode === "scene-office") {
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, "#1E293B");
      g.addColorStop(0.55, "#334155");
      g.addColorStop(1, "#0F172A");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // Warm soft studio bokeh lights
      drawBokehOrb(ctx, W * 0.18, H * 0.25, 110, "rgba(251, 191, 36, 0.22)");
      drawBokehOrb(ctx, W * 0.82, H * 0.22, 130, "rgba(96, 165, 250, 0.22)");
      drawBokehOrb(ctx, W * 0.72, H * 0.72, 95, "rgba(248, 250, 252, 0.12)");
      // Subtle desk horizon
      const dg = ctx.createLinearGradient(0, H * 0.72, 0, H);
      dg.addColorStop(0, "rgba(15, 23, 42, 0)");
      dg.addColorStop(1, "rgba(15, 23, 42, 0.65)");
      ctx.fillStyle = dg;
      ctx.fillRect(0, H * 0.72, W, H * 0.28);
      return;
    }

    if (mode === "scene-pharma") {
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, "#0A2E38");
      g.addColorStop(0.55, "#114B5F");
      g.addColorStop(1, "#0F1A47");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // Subtle molecular hex lattice
      ctx.save();
      ctx.strokeStyle = "rgba(125, 211, 252, 0.14)";
      ctx.lineWidth = 2;
      const r = 34;
      for (let row = 0; row < 9; row++) {
        for (let col = 0; col < 9; col++) {
          const cx = col * r * 1.65 + (row % 2 ? r * 0.82 : 0);
          const cy = row * r * 1.45;
          ctx.beginPath();
          for (let i = 0; i < 6; i++) {
            const ang = (Math.PI / 3) * i + Math.PI / 6;
            const px = cx + r * 0.78 * Math.cos(ang);
            const py = cy + r * 0.78 * Math.sin(ang);
            if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.stroke();
        }
      }
      ctx.restore();
      drawBokehOrb(ctx, W * 0.25, H * 0.25, 135, "rgba(16, 185, 129, 0.20)");
      drawBokehOrb(ctx, W * 0.78, H * 0.7, 120, "rgba(56, 189, 248, 0.18)");
      return;
    }

    if (mode === "scene-library") {
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, "#2C1810");
      g.addColorStop(0.55, "#4A2C1D");
      g.addColorStop(1, "#1C110B");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // Warm soft shelves silhouette + lamp glow
      ctx.fillStyle = "rgba(255, 237, 213, 0.06)";
      for (let y = 70; y < H; y += 110) {
        ctx.fillRect(0, y, W, 8);
      }
      drawBokehOrb(ctx, W * 0.2, H * 0.3, 140, "rgba(245, 158, 11, 0.26)");
      drawBokehOrb(ctx, W * 0.85, H * 0.35, 110, "rgba(251, 146, 60, 0.20)");
      return;
    }

    if (mode === "scene-navy") {
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, "#0F1A47");
      g.addColorStop(0.55, "#1E3A8A");
      g.addColorStop(1, "#3B5BDB");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      drawBokehOrb(ctx, W * 0.75, H * 0.22, 150, "rgba(147, 197, 253, 0.24)");
      drawBokehOrb(ctx, W * 0.22, H * 0.8, 130, "rgba(99, 102, 241, 0.25)");
      return;
    }

    // scene-dark or fallback
    const g = ctx.createRadialGradient(W * 0.5, H * 0.35, 30, W * 0.5, H * 0.5, W * 0.75);
    g.addColorStop(0, "#27272A");
    g.addColorStop(1, "#09090B");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  function drawBokehOrb(ctx, x, y, r, color) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawCoverImage(ctx, src, dw, dh, mirror) {
    const sw = src.videoWidth || src.naturalWidth || src.width || dw;
    const sh = src.videoHeight || src.naturalHeight || src.height || dh;
    if (!sw || !sh) return;
    const scale = Math.max(dw / sw, dh / sh);
    const cw = dw / scale;
    const ch = dh / scale;
    const sx = (sw - cw) / 2;
    const sy = (sh - ch) / 2;
    ctx.save();
    if (mirror) {
      ctx.translate(dw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(src, sx, sy, cw, ch, 0, 0, dw, dh);
    ctx.restore();
  }

  function buildFilterString() {
    const br = Math.max(60, Math.min(160, Number(cfg.brightness) || 100));
    const ct = Math.max(70, Math.min(150, Number(cfg.contrast) || 100));
    const sat = Math.max(60, Math.min(150, Number(cfg.saturate) || 100));
    const w = Number(cfg.warmth) || 0;
    const sepia = w > 0 ? Math.min(0.28, w * 0.007) : 0;
    const hue = w < 0 ? Math.max(-18, w * 0.6) : 0;
    return `brightness(${br}%) contrast(${ct}%) saturate(${sat}%)${sepia ? ` sepia(${sepia.toFixed(3)})` : ""}${hue ? ` hue-rotate(${hue.toFixed(1)}deg)` : ""}`;
  }

  function drawProForeground(ctx, srcCanvas) {
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.filter = buildFilterString();
    ctx.drawImage(srcCanvas, 0, 0, W, H);
    ctx.filter = "none";

    // Soft-skin studio glow pass (subtle smoothed soft-light blend)
    const smoothAmt = Math.max(0, Math.min(100, Number(cfg.skinSmooth) || 0));
    if (smoothAmt > 2) {
      smoothCtx.save();
      smoothCtx.clearRect(0, 0, W, H);
      smoothCtx.filter = `blur(${(2.2 + smoothAmt * 0.035).toFixed(1)}px)`;
      smoothCtx.drawImage(fgCanvas, 0, 0);
      smoothCtx.restore();

      ctx.globalAlpha = Math.min(0.32, (smoothAmt / 100) * 0.30);
      ctx.globalCompositeOperation = "soft-light";
      ctx.drawImage(smoothCanvas, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  function renderFrame(now) {
    if (!running) return;
    rafId = requestAnimationFrame(renderFrame);
    if (!sourceVideo || !outputCanvas) return;
    if (sourceVideo.paused && activeStream) {
      sourceVideo.play().catch(() => {});
    }
    if (sourceVideo.readyState < 2) return;

    const outCtx = outputCanvas.getContext("2d");

    // 0. Center-crop & mirror into exact 480x480 1:1 square so AI mask & foreground align 1:1
    cropCtx.clearRect(0, 0, W, H);
    drawCoverImage(cropCtx, sourceVideo, W, H, cfg.mirror);

    // 1. Trigger MediaPipe segmentation with adaptive pacing on 256x256 buffer (prevents main-thread lag)
    if (needsSegmentation()) {
      if (!segReady && !segLoading) ensureSegmentationReady();
      const segInterval = Math.max(48, Math.min(110, lastSegDuration * 1.4));
      if (segReady && segModel && !segBusy && (now - lastSegTime) >= segInterval) {
        segBusy = true;
        lastSegTime = now;
        lastSegStart = performance.now();
        try {
          segInputCtx.clearRect(0, 0, SEG_SZ, SEG_SZ);
          segInputCtx.drawImage(cropCanvas, 0, 0, SEG_SZ, SEG_SZ);
          segModel.send({ image: segInputCanvas }).catch(() => { segBusy = false; });
        } catch (_) {
          segBusy = false;
        }
      }
    }

    // 2. Render graded foreground from the aligned 1:1 cropCanvas
    drawProForeground(fgCtx, cropCanvas);

    // 3. Composite background + person (pixel-aligned 1:1)
    outCtx.save();
    outCtx.clearRect(0, 0, W, H);

    if (!needsSegmentation() || !lastSegMask) {
      outCtx.drawImage(fgCanvas, 0, 0);
    } else {
      // Draw background first
      if (cfg.bgMode === "blur-soft" || cfg.bgMode === "blur-strong") {
        const px = cfg.bgMode === "blur-strong" ? 16 : 6.5;
        bgCtx.save();
        bgCtx.clearRect(0, 0, W, H);
        bgCtx.filter = `blur(${px}px) brightness(95%)`;
        bgCtx.drawImage(cropCanvas, 0, 0, W, H);
        bgCtx.restore();
        outCtx.drawImage(bgCanvas, 0, 0);
      } else {
        renderVirtualSceneToCache(cfg.bgMode);
        outCtx.drawImage(sceneCacheCanvas, 0, 0);
      }

      // Mask foreground with exact aligned silhouette
      bgCtx.save();
      bgCtx.clearRect(0, 0, W, H);
      bgCtx.drawImage(lastSegMask, 0, 0, W, H);
      bgCtx.globalCompositeOperation = "source-in";
      bgCtx.drawImage(fgCanvas, 0, 0);
      bgCtx.restore();

      outCtx.drawImage(bgCanvas, 0, 0);
    }

    // 4. Studio Ring-Light Key & Subtle Edge Vignette
    if (cfg.ringLight) {
      const keyGrad = outCtx.createRadialGradient(W * 0.5, H * 0.42, W * 0.14, W * 0.5, H * 0.48, W * 0.56);
      keyGrad.addColorStop(0, "rgba(255, 250, 240, 0.11)");
      keyGrad.addColorStop(0.6, "rgba(255, 255, 255, 0.0)");
      keyGrad.addColorStop(1, "rgba(15, 23, 62, 0.22)");
      outCtx.fillStyle = keyGrad;
      outCtx.fillRect(0, 0, W, H);
    }

    outCtx.restore();

    // 5. Mirror to Settings preview canvas if visible
    if (previewCanvas && previewCanvas.offsetParent !== null) {
      const pCtx = previewCanvas.getContext("2d");
      pCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
      pCtx.drawImage(outputCanvas, 0, 0, previewCanvas.width, previewCanvas.height);
    }
  }

  function applyBubbleAppearance() {
    if (!pipBox) return;
    const sz = SIZE_MAP[cfg.size] || SIZE_MAP.md;
    if (cfg.shape === "portrait") {
      pipBox.style.width = `${sz.pw}px`;
      pipBox.style.height = `${sz.ph}px`;
      pipBox.style.borderRadius = "24px";
    } else if (cfg.shape === "rounded") {
      pipBox.style.width = `${sz.w}px`;
      pipBox.style.height = `${sz.h}px`;
      pipBox.style.borderRadius = "22px";
    } else {
      pipBox.style.width = `${sz.w}px`;
      pipBox.style.height = `${sz.h}px`;
      pipBox.style.borderRadius = "50%";
    }
    pipBox.style.border = BORDER_MAP[cfg.border] || BORDER_MAP.blue;
  }

  function startRenderLoop() {
    if (running) return;
    running = true;
    rafId = requestAnimationFrame(renderFrame);
  }

  function stopRenderLoop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  async function setStream(stream, sourceType = "local") {
    if (activeStream && activeStream !== stream) {
      activeStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
    }
    lastSegMask = null;
    segBusy = false;
    activeStream = stream;
    activeSourceType = sourceType;
    if (!sourceVideo) return;
    sourceVideo.srcObject = stream;
    try { await sourceVideo.play(); } catch (_) {}
    if (pipBox) {
      pipBox.style.display = "block";
      applyBubbleAppearance();
    }
    if (needsSegmentation()) ensureSegmentationReady();
    startRenderLoop();
    notifyStatus();
  }

  async function startLocalCamera(deviceIdOverride) {
    const devId = deviceIdOverride !== undefined ? deviceIdOverride : cfg.deviceId;
    const videoConstraint = devId
      ? { deviceId: { exact: devId }, width: { ideal: 1280 }, height: { ideal: 720 } }
      : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
    } catch (_) {
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
    disconnectPhonePeer(true);
    await setStream(stream, "local");
    return stream;
  }

  function stopCamera() {
    stopRenderLoop();
    disconnectPhonePeer(true);
    lastSegMask = null;
    segBusy = false;
    activeSourceType = "local";
    if (activeStream) {
      activeStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
      activeStream = null;
    }
    if (sourceVideo) sourceVideo.srcObject = null;
    if (outputCanvas) outputCanvas.getContext("2d")?.clearRect(0, 0, W, H);
    if (pipBox) pipBox.style.display = "none";
    notifyStatus();
  }

  async function listVideoDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === "videoinput");
  }

  async function listAudioInputDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === "audioinput");
  }

  function disconnectPhonePeer(keepStream = false) {
    if (activePhoneCall) { try { activePhoneCall.close(); } catch (_) {} activePhoneCall = null; }
    if (activePhoneConn) { try { activePhoneConn.close(); } catch (_) {} activePhoneConn = null; }
    if (peer) { try { peer.destroy(); } catch (_) {} peer = null; }
    phoneAudioStream = null;
    currentRoomId = "";
    if (!keepStream && activeSourceType === "phone") {
      stopCamera();
    }
  }

  function getPhoneCamUrl(roomId) {
    const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname);
    // Mobile cameras require HTTPS; if running on localhost, point QR to Vercel HTTPS host while signaling P2P to this PC!
    const origin = (window.location.protocol === "https:" && !isLocalHost)
      ? window.location.origin
      : "https://pharmastudio.vercel.app";
    return `${origin}/phonecam.html?room=${encodeURIComponent(roomId)}`;
  }

  function startPhoneHostSession({ onState, onStream } = {}) {
    disconnectPhonePeer(true);
    if (typeof global.Peer === "undefined") {
      onState?.("error", "PeerJS library not loaded");
      return null;
    }
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    currentRoomId = `PHARMA-${rand}`;
    const joinUrl = getPhoneCamUrl(currentRoomId);

    onState?.("connecting", "Creating wireless camera room...");
    peer = new global.Peer(currentRoomId, {
      debug: 1,
      config: {
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: "stun:stun1.l.google.com:19302" },
          { urls: "stun:stun2.l.google.com:19302" },
        ],
      },
    });

    peer.on("open", (id) => {
      onState?.("waiting", `Waiting for phone to scan QR (${id})...`);
    });

    peer.on("disconnected", () => {
      if (peer && !peer.destroyed) {
        setTimeout(() => { try { peer?.reconnect(); } catch (_) {} }, 1000);
      }
    });

    peer.on("connection", (conn) => {
      activePhoneConn = conn;
      conn.on("data", (msg) => {
        if (msg && msg.type === "status") {
          onState?.("connected", msg.text || "Phone camera streaming");
        } else if (msg && msg.type === "ping") {
          try { conn.send({ type: "pong" }); } catch (_) {}
        }
      });
    });

    peer.on("call", (call) => {
      activePhoneCall = call;
      onState?.("connecting", "Connecting phone camera stream...");
      call.answer();
      if (call.peerConnection) {
        call.peerConnection.addEventListener("iceconnectionstatechange", () => {
          const st = call.peerConnection?.iceConnectionState;
          if (st === "disconnected") {
            onState?.("connecting", "Phone signal weak — reconnecting...");
          } else if (st === "connected" || st === "completed") {
            onState?.("connected", "Phone camera streaming smoothly!");
          }
        });
      }
      call.on("stream", async (remoteStream) => {
        const aTracks = remoteStream.getAudioTracks ? remoteStream.getAudioTracks() : [];
        phoneAudioStream = aTracks.length ? new MediaStream(aTracks) : null;
        await setStream(remoteStream, "phone");
        onState?.("connected", aTracks.length ? "Phone HD Video + Mic connected!" : "Phone HD Video connected!");
        onStream?.(remoteStream);
      });
      call.on("close", () => {
        onState?.("waiting", "Phone disconnected. Scan QR to reconnect.");
      });
      call.on("error", (err) => {
        onState?.("error", err?.message || "Phone stream error");
      });
    });

    peer.on("error", (err) => {
      onState?.("error", err?.message || "Signaling error");
    });

    return { roomId: currentRoomId, joinUrl };
  }

  function renderQrToContainer(container, text) {
    if (!container) return;
    if (typeof global.qrcode === "function") {
      const qr = global.qrcode(0, "M");
      qr.addData(text);
      qr.make();
      container.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
      const svg = container.querySelector("svg");
      if (svg) {
        svg.style.width = "190px";
        svg.style.height = "190px";
        svg.style.display = "block";
        svg.style.borderRadius = "12px";
      }
    } else {
      container.textContent = text;
    }
  }

  function notifyStatus() {
    onStatusCallback?.({
      active: Boolean(activeStream),
      sourceType: activeSourceType,
      cfg: Object.assign({}, cfg),
    });
  }

  function init({ videoEl, canvasEl, pipEl, previewEl, onStatus } = {}) {
    sourceVideo = videoEl;
    outputCanvas = canvasEl;
    pipBox = pipEl;
    previewCanvas = previewEl;
    onStatusCallback = onStatus || null;
    if (outputCanvas) {
      outputCanvas.width = W;
      outputCanvas.height = H;
    }
    applyBubbleAppearance();
  }

  function updateConfig(patch) {
    Object.assign(cfg, patch);
    if (patch.preset && PRESETS[patch.preset]) {
      Object.assign(cfg, PRESETS[patch.preset]);
    }
    if (patch.customBgDataUrl !== undefined) {
      loadCustomBgImage(patch.customBgDataUrl);
    }
    if (needsSegmentation() && activeStream) {
      ensureSegmentationReady();
    }
    saveCfg();
    applyBubbleAppearance();
    notifyStatus();
  }

  function getBubbleDrawSpec() {
    if (!pipBox || pipBox.style.display === "none" || !outputCanvas || !activeStream) return null;
    return {
      canvas: outputCanvas,
      rect: pipBox.getBoundingClientRect(),
      shape: cfg.shape,
      borderColor: BORDER_COLOR_MAP[cfg.border] || BORDER_COLOR_MAP.blue,
      borderWidth: cfg.border === "none" ? 2 : 4,
    };
  }

  global.PharmaWebcamStudio = {
    init,
    getConfig: () => Object.assign({}, cfg),
    updateConfig,
    startLocalCamera,
    stopCamera,
    listVideoDevices,
    listAudioInputDevices,
    hasPhoneAudio: () => Boolean(phoneAudioStream && phoneAudioStream.getAudioTracks().some((t) => t.readyState === "live")),
    getPhoneAudioStream: () => {
      if (!phoneAudioStream) return null;
      const tracks = phoneAudioStream.getAudioTracks().filter((t) => t.readyState === "live");
      return tracks.length ? new MediaStream(tracks.map((t) => t.clone())) : null;
    },
    startPhoneHostSession,
    disconnectPhonePeer,
    renderQrToContainer,
    getBubbleDrawSpec,
    isActive: () => Boolean(activeStream),
    getSourceType: () => activeSourceType,
    PRESETS,
  };
})(window);
