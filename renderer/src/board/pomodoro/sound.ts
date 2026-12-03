export function chime() {
  try {
    const context = new AudioContext()
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.setValueAtTime(660, context.currentTime)
    gain.gain.setValueAtTime(0.0001, context.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.03)
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.8)
    oscillator.connect(gain).connect(context.destination)
    oscillator.onended = () => { void context.close() }
    oscillator.start(); oscillator.stop(context.currentTime + 0.8)
  } catch { /* Audio is optional and may be blocked by the browser. */ }
}
