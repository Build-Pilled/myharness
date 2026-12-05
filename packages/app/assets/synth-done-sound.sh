#!/usr/bin/env bash
# synth-done-sound: regenerate packages/app/assets/done.mp3 from math alone (no samples).
# Needs ffmpeg with libmp3lame, and bc. Usage: packages/app/assets/synth-done-sound.sh [output.mp3]
# Sound: two marimba-like notes, G5 then C6 at +100 ms. Each note is a sine plus its 4th partial
# (30%, 30 ms decay); the bodies decay in 70 ms and 105 ms. A short echo adds room.
# Loudness is matched to -19.8 LUFS integrated.
set -euo pipefail
OUT="${1:-$(dirname "$0")/done.mp3}"
TARGET_LUFS=-19.8 SR=48000 DUR=0.65
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

env() { echo "gte(t,$1)*(1-exp(-(t-$1)/0.004))*exp(-(t-$1)/$2)"; }
tone() { echo "sin(2*PI*$1*(t-$2))"; }
note() { echo "$(env "$2" "$3")*$(tone "$1" "$2") + 0.3*$(env "$2" 0.03)*$(tone "$(echo "$1*4" | bc -l)" "$2")"; }
EXPR="0.45*($(note 783.99 0 0.07)) + 0.5*($(note 1046.5 0.10 0.105))"

ffmpeg -v error -y -f lavfi -i "aevalsrc='$EXPR':s=$SR:d=$DUR" \
  -af "aecho=0.8:0.4:42|79:0.2|0.1,afade=t=out:st=0.550:d=0.1,alimiter=limit=0.9:level=disabled,aformat=channel_layouts=stereo" \
  -c:a pcm_s16le "$TMP/raw.wav"
LUFS=$(ffmpeg -hide_banner -i "$TMP/raw.wav" -af "apad=pad_dur=1,ebur128" -f null - 2>&1 | awk '/I:/{v=$2} END{print v}')
GAIN=$(echo "$TARGET_LUFS - ($LUFS)" | bc -l)
ffmpeg -v error -y -i "$TMP/raw.wav" -af "volume=${GAIN}dB,alimiter=limit=0.95:level=disabled" -c:a libmp3lame -b:a 192k "$OUT"
echo "wrote $OUT"
