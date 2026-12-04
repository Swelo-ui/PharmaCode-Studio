import http.server
import json
import mimetypes
import os
import re
import shutil
import socketserver
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request

from audio_dsp import process_wav_file

PORT = 4173
ROOT = os.path.dirname(os.path.abspath(__file__))
PARENT_ROOT = os.path.dirname(ROOT)
REC_DIR = os.path.join(ROOT, "recordings")
os.makedirs(REC_DIR, exist_ok=True)
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("image/png", ".png")


def normalize_drive_url(raw_url: str) -> str:
    url = raw_url.strip()
    m = re.search(r"/file/d/([a-zA-Z0-9_-]+)", url)
    if m:
        return f"https://drive.google.com/uc?export=download&id={m.group(1)}"
    m2 = re.search(r"[?&]id=([a-zA-Z0-9_-]+)", url)
    if m2 and "drive.google.com" in url:
        return f"https://drive.google.com/uc?export=download&id={m2.group(1)}"
    return url


def list_local_pdfs():
    found = []
    seen = set()
    search_dirs = [ROOT, os.path.join(ROOT, "pdfs"), PARENT_ROOT]
    for d in search_dirs:
        if not os.path.isdir(d):
            continue
        for fn in sorted(os.listdir(d)):
            if not fn.lower().endswith(".pdf"):
                continue
            full = os.path.join(d, fn)
            if not os.path.isfile(full):
                continue
            norm = os.path.normcase(os.path.abspath(full))
            if norm in seen:
                continue
            seen.add(norm)
            if d == PARENT_ROOT:
                api_path = f"/api/parent-pdf?name={urllib.parse.quote(fn)}"
            else:
                rel = os.path.relpath(full, ROOT).replace("\\", "/")
                api_path = rel
            size_mb = round(os.path.getsize(full) / (1024 * 1024), 2)
            found.append({"name": fn, "path": api_path, "sizeMb": size_mb})
    return found


def list_recordings():
    recs = []
    if not os.path.isdir(REC_DIR):
        return recs
    files = sorted(os.listdir(REC_DIR), reverse=True)
    mp4_stems = {
        os.path.splitext(fn)[0]
        for fn in files
        if fn.lower().endswith(".mp4") and not fn.startswith("._tmp")
    }
    for fn in files:
        if fn.startswith("._tmp") or not fn.lower().endswith((".webm", ".mp4")):
            continue
        stem, ext = os.path.splitext(fn)
        # Never show duplicate .webm when a converted .mp4 exists for the same recording
        if ext.lower() == ".webm" and stem in mp4_stems:
            continue
        full = os.path.join(REC_DIR, fn)
        if not os.path.isfile(full):
            continue
        st = os.stat(full)
        recs.append({
            "name": fn,
            "url": f"/recordings/{urllib.parse.quote(fn)}?t={int(st.st_mtime)}",
            "sizeMb": round(st.st_size / (1024 * 1024), 2),
            "ext": ext.lstrip(".").upper(),
            "createdAt": int(st.st_mtime),
        })
    return recs


def safe_name(name: str) -> str:
    base = os.path.basename(name or "")
    return re.sub(r"[^a-zA-Z0-9_.-]", "_", base)


def needs_video_transcode(src_path: str) -> bool:
    if not src_path.lower().endswith(".mp4"):
        return True
    try:
        out = subprocess.check_output(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,level,r_frame_rate", "-of", "json", src_path],
            text=True, timeout=15
        )
        info = json.loads(out).get("streams", [{}])[0]
        if info.get("codec_name") != "h264" or int(info.get("level", 99)) > 42:
            return True
        fps_str = info.get("r_frame_rate", "30/1")
        num, den = (int(x) for x in fps_str.split("/"))
        if den == 0 or (num / den) > 62:
            return True
        return False
    except Exception:
        return True


def convert_to_studio_mp4(src_path: str, out_path: str, anc: bool = True, deecho: bool = True, delete_src_webm: bool = False, target_fps: int = 30):
    if not shutil.which("ffmpeg"):
        return False, "FFmpeg is not installed on PATH"

    tmp_dir = tempfile.mkdtemp(prefix="pharma_dsp_")
    tmp_out = os.path.join(os.path.dirname(out_path), f"._tmp_{int(time.time()*1000)}.mp4")
    raw_wav = os.path.join(tmp_dir, "raw.wav")
    clean_wav = os.path.join(tmp_dir, "clean.wav")

    try:
        # 1. Extract 48kHz mono audio (optional if video has no audio track)
        has_audio = False
        ext_res = subprocess.run(
            ["ffmpeg", "-y", "-i", src_path, "-vn", "-ar", "48000", "-ac", "1", raw_wav],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180
        )
        if ext_res.returncode == 0 and os.path.isfile(raw_wav) and os.path.getsize(raw_wav) > 1000:
            has_audio = True

        audio_input = raw_wav
        if has_audio and (anc or deecho):
            try:
                process_wav_file(raw_wav, clean_wav, anc=anc, deecho=deecho)
                if os.path.isfile(clean_wav) and os.path.getsize(clean_wav) > 1000:
                    audio_input = clean_wav
            except Exception:
                audio_input = raw_wav

        # 2. Encode Chrome/Android/YouTube compatible H.264 High@L4.1 CFR 30fps MP4
        transcode_v = needs_video_transcode(src_path)
        cmd = ["ffmpeg", "-y", "-i", src_path]
        if has_audio:
            cmd.extend(["-i", audio_input, "-map", "0:v:0", "-map", "1:a:0"])
        else:
            cmd.extend(["-map", "0:v:0"])

        if not transcode_v:
            cmd.extend(["-c:v", "copy"])
        else:
            fps_val = 60 if int(target_fps) >= 55 else 30
            cmd.extend([
                "-vf", f"fps={fps_val},scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=#0F1A47",
                "-c:v", "libx264", "-profile:v", "high", "-level:v", "4.1",
                "-preset", "veryfast", "-tune", "stillimage", "-crf", "18", "-pix_fmt", "yuv420p",
            ])

        if has_audio:
            if anc or deecho:
                af = "highpass=f=85,equalizer=f=290:width_type=o:width=1.1:g=-3.0,equalizer=f=4200:width_type=o:width=1.2:g=2.2,acompressor=threshold=-22dB:ratio=2.5:attack=6:release=80,loudnorm=I=-16:TP=-1.5:LRA=11"
                cmd.extend(["-af", af])
            cmd.extend(["-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-shortest"])

        cmd.extend(["-movflags", "+faststart", tmp_out])
        proc = subprocess.run(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=300)
        if proc.returncode != 0 or not os.path.isfile(tmp_out):
            return False, (proc.stderr or "FFmpeg failed")[-300:]

        os.replace(tmp_out, out_path)
        if delete_src_webm and src_path.lower().endswith(".webm") and os.path.isfile(src_path):
            try:
                os.remove(src_path)
            except OSError:
                pass
        return True, ""
    except Exception as exc:
        return False, str(exc)
    finally:
        if os.path.isfile(tmp_out):
            try: os.remove(tmp_out)
            except OSError: pass
        shutil.rmtree(tmp_dir, ignore_errors=True)


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class StudioHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        path_only = urllib.parse.urlparse(getattr(self, "path", "")).path
        if path_only in ("/sw.js", "/manifest.webmanifest"):
            self.send_header("Cache-Control", "no-cache, max-age=0")
        if path_only == "/sw.js":
            self.send_header("Service-Worker-Allowed", "/")
        super().end_headers()

    def _send_json(self, code: int, obj: dict):
        payload = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def _serve_range_file(self, file_path: str):
        file_size = os.path.getsize(file_path)
        ctype, _ = mimetypes.guess_type(file_path)
        ctype = ctype or "application/octet-stream"
        range_hdr = self.headers.get("Range")

        start = 0
        end = file_size - 1
        status = 200

        if range_hdr and range_hdr.startswith("bytes="):
            spec = range_hdr[6:].split(",")[0].strip()
            parts = spec.split("-")
            try:
                if parts[0]:
                    start = int(parts[0])
                if len(parts) > 1 and parts[1]:
                    end = min(int(parts[1]), file_size - 1)
                if start >= file_size or start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{file_size}")
                    self.end_headers()
                    return
                status = 206
            except ValueError:
                pass

        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.end_headers()

        with open(file_path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                    break
                remaining -= len(chunk)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/local-pdfs":
            self._send_json(200, {"ok": True, "pdfs": list_local_pdfs()})
            return

        if parsed.path == "/api/recordings":
            self._send_json(200, {
                "ok": True,
                "ffmpegAvailable": bool(shutil.which("ffmpeg")),
                "recordings": list_recordings(),
            })
            return

        if parsed.path == "/api/parent-pdf":
            qs = urllib.parse.parse_qs(parsed.query)
            fn = os.path.basename(qs.get("name", [""])[0])
            full = os.path.join(PARENT_ROOT, fn)
            if not fn.lower().endswith(".pdf") or not os.path.isfile(full):
                self.send_error(404, "PDF not found")
                return
            self._serve_range_file(full)
            return

        if parsed.path.startswith("/recordings/"):
            fn = safe_name(urllib.parse.unquote(parsed.path[len("/recordings/"):]))
            full = os.path.join(REC_DIR, fn)
            if not os.path.isfile(full):
                self.send_error(404, "Recording not found")
                return
            self._serve_range_file(full)
            return

        if parsed.path == "/drive-proxy":
            qs = urllib.parse.parse_qs(parsed.query)
            raw_url = qs.get("url", [""])[0]
            if not raw_url:
                self.send_error(400, "Missing url parameter")
                return
            target = normalize_drive_url(raw_url)
            if not (target.startswith("https://drive.google.com/") or target.startswith("https://docs.google.com/")):
                self.send_error(403, "Only Google Drive PDF links are allowed")
                return
            try:
                req = urllib.request.Request(target, headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=30) as resp:
                    data = resp.read()
                if not data.startswith(b"%PDF"):
                    self.send_error(502, "Drive URL did not return a public PDF (check link sharing permissions)")
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(data)
            except Exception as exc:
                self.send_error(502, f"Could not fetch Drive PDF: {exc}")
            return

        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/save-recording":
            qs = urllib.parse.parse_qs(parsed.query)
            raw_name = safe_name(qs.get("name", [f"PharmaCode_Lecture_{int(time.time())}.webm"])[0])
            if not raw_name.lower().endswith((".webm", ".mp4")):
                raw_name += ".webm"
            convert_mp4 = qs.get("mp4", ["1"])[0] == "1"
            anc = qs.get("anc", ["1"])[0] == "1"
            deecho = qs.get("deecho", ["1"])[0] == "1"
            try:
                target_fps = int(qs.get("fps", ["30"])[0])
            except ValueError:
                target_fps = 30

            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0:
                self._send_json(400, {"ok": False, "error": "Empty recording body"})
                return

            body = self.rfile.read(length)
            src_path = os.path.join(REC_DIR, raw_name)
            with open(src_path, "wb") as f:
                f.write(body)

            final_name = raw_name
            mp4_converted = False
            mp4_error = ""
            if convert_mp4:
                stem = os.path.splitext(raw_name)[0]
                mp4_name = raw_name if raw_name.lower().endswith(".mp4") else stem + ".mp4"
                mp4_path = os.path.join(REC_DIR, mp4_name)
                ok, err = convert_to_studio_mp4(
                    src_path, mp4_path, anc=anc, deecho=deecho,
                    delete_src_webm=raw_name.lower().endswith(".webm"), target_fps=target_fps
                )
                if ok:
                    final_name = mp4_name
                    mp4_converted = True
                else:
                    mp4_error = err

            self._send_json(200, {
                "ok": True,
                "name": final_name,
                "mp4Converted": mp4_converted,
                "mp4Error": mp4_error,
                "recordings": list_recordings(),
            })
            return

        if parsed.path == "/api/convert-mp4":
            qs = urllib.parse.parse_qs(parsed.query)
            name = safe_name(qs.get("name", [""])[0])
            anc = qs.get("anc", ["1"])[0] == "1"
            deecho = qs.get("deecho", ["1"])[0] == "1"
            src_path = os.path.join(REC_DIR, name)
            if not (name.endswith(".webm") or name.endswith(".mp4")) or not os.path.isfile(src_path):
                self._send_json(404, {"ok": False, "error": "Source recording not found"})
                return
            base = os.path.splitext(name)[0]
            if name.endswith(".mp4"):
                # Replace in-place atomically so there are zero duplicate files!
                ok, err = convert_to_studio_mp4(src_path, src_path, anc=anc, deecho=deecho, delete_src_webm=False)
                out_name = name
            else:
                out_name = base + ".mp4"
                out_path = os.path.join(REC_DIR, out_name)
                ok, err = convert_to_studio_mp4(src_path, out_path, anc=anc, deecho=deecho, delete_src_webm=True)
            if ok:
                self._send_json(200, {"ok": True, "mp4": out_name, "recordings": list_recordings()})
            else:
                self._send_json(500, {"ok": False, "error": f"FFmpeg conversion failed: {err}"})
            return

        self.send_error(404)

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/recordings":
            qs = urllib.parse.parse_qs(parsed.query)
            name = safe_name(qs.get("name", [""])[0])
            full = os.path.join(REC_DIR, name)
            if name and os.path.isfile(full):
                os.remove(full)
                self._send_json(200, {"ok": True, "recordings": list_recordings()})
                return
            self._send_json(404, {"ok": False, "error": "Recording not found"})
            return
        self.send_error(404)

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", PORT), StudioHandler) as httpd:
        print(f"PharmaCode Studio running at http://127.0.0.1:{PORT}/", flush=True)
        httpd.serve_forever()
