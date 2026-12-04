"""
Studio Audio DSP for PharmaCode Studio (Fast 16kHz Speech-Band Processing + 48kHz Resampling)
Stage 1: nara_wpe Single-Channel WPE (Weighted Prediction Error) Room Echo / Dereverberation
Stage 2: Adaptive Spectral Gating (noisereduce) Active Noise Cancellation
"""
import argparse
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly
import noisereduce as nr
from nara_wpe.wpe import wpe
from nara_wpe.utils import stft, istft


def process_wav_file(in_wav: str, out_wav: str, anc: bool = True, deecho: bool = True) -> None:
    y, sr = sf.read(in_wav, dtype="float32")
    if y.ndim > 1:
        y = y.mean(axis=1)

    if len(y) == 0:
        sf.write(out_wav, y, sr)
        return

    # Resample 48kHz -> 16kHz for ~15-20x faster speech-band WPE + ANC
    work_sr = sr
    if sr == 48000:
        cur = resample_poly(y, 1, 3).astype(np.float32)
        work_sr = 16000
    else:
        cur = y.astype(np.float32)

    # 1. Weighted Prediction Error (WPE) Blind Dereverberation (strips room wall reflections)
    if deecho and len(cur) > work_sr * 0.25:
        stft_opts = dict(size=512, shift=160)
        Y = stft(cur[None, :], **stft_opts)          # (1, frames, bins)
        Y = Y.transpose(2, 0, 1)                       # (bins, 1, frames)
        Z = wpe(Y, taps=8, delay=2, iterations=2, statistics_mode="full").transpose(1, 2, 0)
        cur = istft(Z[0], size=stft_opts["size"], shift=stft_opts["shift"])[: len(cur)].astype(np.float32)

    # 2. Adaptive Active Noise Cancellation (fan, AC, static hiss, room hum)
    if anc and len(cur) > work_sr * 0.25:
        cur = nr.reduce_noise(
            y=cur,
            sr=work_sr,
            stationary=False,
            prop_decrease=0.90,
            time_constant_s=1.0,
            freq_mask_smooth_hz=380,
            time_mask_smooth_ms=45,
            n_fft=512,
        ).astype(np.float32)

    # Upsample back to original 48kHz
    if sr == 48000 and work_sr == 16000:
        cur = resample_poly(cur, 3, 1).astype(np.float32)[: len(y)]

    # Sanitize NaNs/Infs & gentle peak safety
    cur = np.nan_to_num(cur, nan=0.0, posinf=0.98, neginf=-0.98)
    peak = float(np.max(np.abs(cur))) if len(cur) else 0.0
    if peak > 0.98:
        cur = cur * (0.98 / peak)

    sf.write(out_wav, cur, sr)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input_wav")
    ap.add_argument("output_wav")
    ap.add_argument("--anc", type=int, default=1)
    ap.add_argument("--deecho", type=int, default=1)
    args = ap.parse_args()
    process_wav_file(args.input_wav, args.output_wav, anc=bool(args.anc), deecho=bool(args.deecho))


if __name__ == "__main__":
    main()
