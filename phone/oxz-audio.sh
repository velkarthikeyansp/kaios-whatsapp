#!/system/bin/sh
# Route the MultiMedia1 front end (what oxidezapd plays and records on) to
# the speaker or earpiece and the main mic, or put it all back to idle.
# Values come from /system/etc/mixer_paths_qrd_skub.xml. Runtime only; the
# phone's audio service rewrites these the next time it routes a sound.
m() { tinymix "$1" "$2" >/dev/null; }
case "$1" in
  speaker|earpiece)
    m "PRI_MI2S_RX Audio Mixer MultiMedia1" 1
    if [ "$1" = speaker ]; then
      m "RX3 MIX1 INP1" RX1; m "SPK DAC Switch" 1; m "Speaker Boost" ENABLE
    else
      m "RX1 MIX1 INP1" RX1; m "RDAC2 MUX" RX1; m "EAR_S" Switch
    fi
    m "ADC1 Volume" 6; m "DEC1 MUX" ADC1; m "IIR1 INP1 MUX" DEC1
    m "MultiMedia1 Mixer TERT_MI2S_TX" 1 ;;
  off)
    m "PRI_MI2S_RX Audio Mixer MultiMedia1" 0
    m "RX3 MIX1 INP1" ZERO; m "SPK DAC Switch" 0; m "Speaker Boost" DISABLE
    m "RX1 MIX1 INP1" ZERO; m "RDAC2 MUX" ZERO; m "EAR_S" ZERO
    m "DEC1 MUX" ZERO; m "IIR1 INP1 MUX" ZERO
    m "MultiMedia1 Mixer TERT_MI2S_TX" 0 ;;
  *) echo "usage: $0 speaker|earpiece|off"; exit 1 ;;
esac
echo "audio route: $1"
