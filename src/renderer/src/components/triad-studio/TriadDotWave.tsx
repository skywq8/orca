import { useEffect, useRef } from 'react'

const FRAME_MS = 1000 / 24
const PITCH = { min: 9, max: 16 }
const AMPLITUDE = { min: 5, max: 18 }
const SPEED = { wave: 0.0016, drift: 0.00045 }
const DOT = { radius: 1.05, fill: 'black' }
type WaveGeometry = { w: number; h: number; pitch: number; span: number; amp: number; gap: number }

function buildGeometry(w: number, h: number): WaveGeometry {
  const pitch = Math.max(PITCH.min, Math.min(PITCH.max, w / 90))
  const amp = Math.max(AMPLITUDE.min, Math.min(AMPLITUDE.max, h * 0.022))
  return { w, h, pitch, span: Math.max(w * 1.5, pitch * 24), amp, gap: pitch * 2.1 }
}

function drawWave(ctx: CanvasRenderingContext2D, g: WaveGeometry, time: number): void {
  const columns = Math.ceil((g.w + g.span * 2) / g.pitch)
  const rows = Math.max(3, Math.ceil(g.h / g.gap) + 1)
  const drift = (time * SPEED.drift) % g.pitch
  ctx.clearRect(0, 0, g.w, g.h)
  ctx.fillStyle = DOT.fill
  ctx.beginPath()
  for (let row = 0; row < rows; row += 1) {
    const baseY = g.h / 2 + (row - (rows - 1) / 2) * g.gap
    const phase = row * 0.42 + time * SPEED.wave
    for (let column = 0; column < columns; column += 1) {
      const x = column * g.pitch - g.span + drift
      const wave =
        Math.sin((x / g.span) * Math.PI * 2 + phase) +
        Math.sin((x / g.span) * Math.PI * 4 - phase * 0.6) * 0.35
      ctx.moveTo(x + DOT.radius, baseY + wave * g.amp)
      ctx.arc(x, baseY + wave * g.amp, DOT.radius, 0, Math.PI * 2)
    }
  }
  ctx.fill()
}

export function TriadDotWave(): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) {
      return
    }
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let geometry: WaveGeometry | null = null
    let frame = 0
    let painted = 0
    let disposed = false
    const paint = (time: number): void => {
      if (geometry) {
        drawWave(ctx, geometry, time)
        painted = time
      }
    }
    const stop = (): void => {
      window.cancelAnimationFrame(frame)
      frame = 0
    }
    const tick = (time: number): void => {
      frame = 0
      if (disposed || motion.matches || document.hidden || !geometry) {
        return
      }
      if (time - painted >= FRAME_MS) {
        paint(time)
      }
      frame = window.requestAnimationFrame(tick)
    }
    const start = (): void => {
      if (!disposed && !motion.matches && !document.hidden && frame === 0) {
        frame = window.requestAnimationFrame(tick)
      }
    }
    const resize = (): void => {
      const bounds = canvas.getBoundingClientRect()
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      const width = Math.max(1, Math.floor(bounds.width))
      const height = Math.max(1, Math.floor(bounds.height))
      canvas.width = Math.floor(width * ratio)
      canvas.height = Math.floor(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      geometry = buildGeometry(width, height)
      paint(performance.now())
    }
    const handleChange = (): void => {
      if (document.hidden || motion.matches) {
        stop()
        paint(performance.now())
        return
      }
      paint(performance.now())
      start()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    motion.addEventListener('change', handleChange)
    document.addEventListener('visibilitychange', handleChange)
    resize()
    start()
    return () => {
      disposed = true
      stop()
      observer.disconnect()
      motion.removeEventListener('change', handleChange)
      document.removeEventListener('visibilitychange', handleChange)
    }
  }, [])

  return (
    <div
      className="triad-wallpaper pointer-events-none absolute inset-0 select-none"
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="triad-dot-wave" />
    </div>
  )
}
