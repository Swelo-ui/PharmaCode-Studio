<div align="center">
  <img src="icons/icon-192.png" alt="PharmaCode Studio Logo" width="96" height="96" />
  <h1>PharmaCode Studio</h1>
  <p>
    <strong>Zero-Lag PDF Annotator, Universal Smart-Ink Sketch Board &amp; Full HD Noise-Cancelled Lecture Recorder</strong>
  </p>
  <p>
    Built for educators, B.Pharm &amp; science teaching workflows — runs both as a <strong>zero-localhost Vercel PWA</strong> and an optional <strong>local Python + FFmpeg Studio</strong> with WPE dereverberation.
  </p>
</div>

---

## Key Features

### 1. PDF Lecture Workspace
- **Fast Client-Side PDF Rendering:** Powered by `PDF.js` (`vendor/pdf.min.js`) with selectable **1.5x Balanced** or **2.0x Retina** rendering, page thumbnails, fit-to-width, and smooth `Ctrl+Wheel` zoom.
- **Flexible PDF Loading:**
  - Drag & drop any local PDF onto the canvas or browse with `Ctrl+O`.
  - Load public Google Drive PDF links directly via the built-in `/drive-proxy` endpoint (`api/drive-proxy.js` on Vercel or `server.py` locally).
  - Preloaded library support via `pdfs.json` (includes `sample_BP103T_Unit_1.pdf`) + offline persistence in **IndexedDB**.
- **Export & Backup:** Export annotated pages or the sketch board to PNG, and export/import full study notes as `.json`.

### 2. Universal Smart-Ink & Geometric Shape Engine (`smart_ink.js`)
- **Perfect-Freehand Calligraphy Ink:** Pressure-simulated, tapered, jitter-free mouse & stylus strokes (`vendor/perfect-freehand.js`).
- **Automatic Shape Recognition (Magic Fix):** Draws freehand strokes and snaps them cleanly into:
  - **Closed shapes:** Circle, Ellipse (axis & tilted), Triangle (right / isosceles / free), Square, Rectangle, Diamond / Rhombus, Parallelogram, Trapezoid, Pentagon / House, **Hexagon (Benzene / Cyclohexane rings)**, Octagon, 5-Point Star, Heart, Cloud, and closed polygons.
  - **Open strokes:** Angle-snapped lines, single-stroke & curved arrows, checkmarks, circular arcs / brackets, and chevrons.
- **Teaching & Presentation Tools:** Neon highlighter, typed notes (`Caveat` script or `Nunito` sans-serif), laser pointer, focus spotlight beam, eraser, move/resize/duplicate (`Ctrl+D`), dashed strokes, and undo/redo history.

### 3. Tutor Sketch Pad
- Side-by-side interactive whiteboard that stays synced with your PDF lecture.
- Cycle background grids (**Dots / Ruled / Plain**).
- One-click diagram stamps: **3-Venn**, **Flow Box**, and **Table**.
- Independent PNG export and one-key clear (`B`).

### 4. Full HD Lecture Recorder & Real-Time Audio DSP
- **Zero-Banner Studio Canvas Capture (Default):** Composites the PDF stage, annotations, Tutor Sketch Pad, laser/spotlight cursor, and Teacher Webcam Bubble directly at **1080p / 720p (30 or 60 fps)** via `captureStream()` — **no Chrome `"Sharing this tab / Stop sharing"` top bar** and no screen-picker popup. (Optional `Screen / Tab Share` mode remains available in Settings.)
- **Live Browser Noise Cancellation:** Uses an `AudioWorklet` + **RNNoise WASM** (`vendor/rnnoise/`) to suppress fan, AC, and background hiss in real time.
- **Recordings Vault:** Stores recordings in browser **IndexedDB** on static/Vercel deployments, or in `recordings/` on disk when running the local Python server, with inline playback and download.

### 5. AI Teacher Webcam Studio & Wireless Smartphone Camera (`webcam_studio.js` + `phonecam.html`)
- **Wireless Phone Camera (QR + WebRTC):** Scan the built-in QR code from any Android/iPhone browser (via open-source **PeerJS** WebRTC) to stream your phone's front/rear HD camera directly into the Teacher Bubble — no third-party app install needed. Also supports switching between any local/USB/virtual cameras.
- **AI Background Blur & Virtual Scenery:** Powered by open-source **MediaPipe Selfie Segmentation** (`@mediapipe/selfie_segmentation`) with *Soft DSLR Blur*, *Studio Bokeh*, *Modern Studio Office*, *Pharma/Medical Lab*, *Warm Educator Study*, *Navy Keynote*, *Dark Minimal*, and custom image upload.
- **Professional Face & Lighting Grading:** 1-click presets (*Natural*, *Studio Glow*, *Warm*, *Crisp HD*, *Cinema*) plus live sliders for Face Light, Contrast, Warmth, Soft-Skin smoothing, Ring-Light key glow, Mirror, and Bubble Shape/Size/Border.

### 6. Optional Local Python Studio (`server.py` + `audio_dsp.py`)
When launched locally on port `4173`, `server.py` unlocks server-side post-processing:
- **Stage 1 — WPE Dereverberation (`nara_wpe`):** Weighted Prediction Error blind dereverberation strips room echo and wall reflections.
- **Stage 2 — Adaptive Spectral Gating (`noisereduce`):** Cleans residual background hum and static.
- **FFmpeg H.264 MP4 Transcoding:** Converts recordings to High@L4.1 CFR `yuv420p` `.mp4` with AAC 192 kbps audio, high-pass EQ, compressor, and `-16 LUFS` loudness normalization (`+faststart`).

### 7. Installable Desktop PWA
- Preconfigured `manifest.webmanifest` and Service Worker (`sw.js`) for standalone window installation in Chrome/Edge, offline app shell caching, Edge-to-Edge Fullscreen (`F`), and Clean Mode (`Tab`).

---

## Keyboard Shortcuts

| Action | Shortcut | Action | Shortcut |
| :--- | :--- | :--- | :--- |
| **Smart Pen / Write Pen** | `P` / `W` | **Move & Resize Shapes** | `M` |
| **Highlighter / Arrow** | `H` / `A` | **Duplicate / Delete** | `Ctrl+D` / `Del` |
| **Type Note / Eraser** | `T` / `E` | **Undo / Redo** | `Ctrl+Z` / `Ctrl+Y` |
| **Laser / Spotlight** | `L` / `S` | **Pan Hand / Quick Pan** | `V` / `Space+Drag` |
| **Toggle Ink Visibility** | `X` | **Smooth Zoom** | `Ctrl+Wheel` |
| **Previous / Next Page** | `←` / `→` (`PgUp`/`PgDn`) | **Clear Page / Sketch Pad** | `C` / `B` |
| **Fullscreen / Clean Mode** | `F` / `Tab` | **Open Local PDF** | `Ctrl+O` |

---

## Deployment & Running

### Option A: Deploy to Vercel (Recommended — Zero Localhost Needed)
This repository is standalone and preconfigured with `vercel.json`, `.vercelignore`, `pdfs.json`, and `api/drive-proxy.js`.

1. **Via Vercel CLI:**
   ```bash
   npx vercel --prod
   ```
2. **Via GitHub → Vercel:**
   - Import this repository on [Vercel](https://vercel.com/new).
   - Set **Framework Preset** to `Other` and **Root Directory** to `./`.
   - Deploy! Library PDFs, IndexedDB recordings vault, RNNoise WASM ANC, PWA install, and Google Drive PDF proxying work out of the box.

### Option B: Run Locally (Python + FFmpeg Studio Mode)

#### Prerequisites
- **Python 3.10+**
- **FFmpeg** (available on `PATH` for automatic `.mp4` conversion)
- Optional Python audio DSP packages (for `audio_dsp.py`):
  ```bash
  pip install numpy scipy soundfile noisereduce nara-wpe
  ```

#### Launch
- **Windows (Standalone App Window):** Double-click `Open_PharmaCode_App.bat` (starts `server.py` silently on `127.0.0.1:4173` and opens Chrome/Edge in `--app` mode).
- **Windows (Console Launcher):** Double-click `Start_PharmaCode_Studio.bat`.
- **Cross-platform CLI:**
  ```bash
  python server.py
  ```
  Then open [http://127.0.0.1:4173/](http://127.0.0.1:4173/).

---

## Project Structure

```text
PharmaCode-Studio/
├── index.html                   # Studio UI, toolbars, Sketch Pad, Modals & Shortcuts
├── phonecam.html                # Wireless Smartphone Camera sender page (WebRTC + PeerJS)
├── app.js                       # Core canvas state, PDF.js, Studio Compositor Recorder & RNNoise
├── smart_ink.js                 # Perfect-Freehand + RDP + Geometric Shape Classifier
├── webcam_studio.js             # MediaPipe AI Background Blur, Scenery, Face Filters & Phone Link
├── api/
│   └── drive-proxy.js           # Vercel serverless proxy for public Google Drive PDFs
├── vendor/
│   ├── pdf.min.js               # PDF.js runtime & worker
│   ├── pdf.worker.min.js
│   ├── perfect-freehand.js      # Calligraphy stroke generator
│   ├── peerjs.min.js            # WebRTC P2P signaling for Wireless Phone Camera
│   ├── qrcode.min.js            # Local QR code generator for Phone Camera pairing
│   └── rnnoise/                 # RNNoise WASM + AudioWorklet noise suppression
├── icons/                       # PWA app icons (192, 512, maskable)
├── manifest.webmanifest         # PWA manifest
├── sw.js                        # Service worker for offline app shell
├── pdfs.json                    # Preloaded PDF library manifest
├── sample_BP103T_Unit_1.pdf     # Sample B.Pharm study material
├── server.py                    # Local HTTP studio server + FFmpeg MP4 transcoding
├── audio_dsp.py                 # WPE dereverberation + spectral noise reduction DSP
├── Open_PharmaCode_App.bat      # Windows standalone Chrome/Edge app launcher
├── Start_PharmaCode_Studio.bat  # Windows console launcher
├── vercel.json                  # Vercel routing, WASM & PWA headers
└── .vercelignore                # Excludes local Python/recordings from Vercel builds
```
