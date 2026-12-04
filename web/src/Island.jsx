import { useEffect, useRef, useState, lazy, Suspense } from 'react'

// one react bits webgl field per section (the zhush recipe): it mounts only near the viewport, unmounts far away
// (keeps the webgl context count low on phones), pauses off screen, and fades in over a css base that already moves.
const fields = {
  pixels: lazy(() => import('./rb/PixelBlast.jsx')),
  veil: lazy(() => import('./rb/DarkVeil.jsx')),
}

const props = {
  pixels: { variant: 'square', color: '#cfe0ff', pixelSize: 4, patternScale: 2.4, patternDensity: 1.15, speed: 0.45, edgeFade: 0.25,
    enableRipples: true, autoRipple: 0.35, rippleSpeed: 0.25, hoverEffect: 'none', glow: 0.45, twinkle: 0.45, drift: 0.15, transparent: true, intro: false },
  veil: { color: '#b8ccff', speed: 0.3, scale: 1.1, flow: 0.8, warp: 0.25, brightness: 1.6, sheen: 0.4, glow: 0.8, grain: 0.03,
    mouseInteraction: false, intro: false, quality: 0.5 },
}

export function Island({ kind, className = '' }) {
  const host = useRef(null)
  const [near, setNear] = useState(false)
  const [vis, setVis] = useState(false)
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (document.documentElement.classList.contains('rm')) return
    const el = host.current
    const far = new IntersectionObserver(([e]) => { setNear(e.isIntersecting); if (!e.isIntersecting) setOn(false) }, { rootMargin: '120% 0px' })
    const view = new IntersectionObserver(([e]) => setVis(e.isIntersecting), { rootMargin: '60px 0px' })
    far.observe(el); view.observe(el)
    return () => { far.disconnect(); view.disconnect() }
  }, [])
  useEffect(() => {
    if (!near) return
    let n = 0, raf
    const tick = () => { if (host.current?.querySelector('canvas') && ++n > 8) setOn(true); else raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [near])
  const F = fields[kind]
  const p = kind === 'veil' ? { ...props.veil, paused: !vis } : { ...props.pixels, autoPauseOffscreen: true }
  return (
    <div ref={host} className={`isl ${kind} ${on ? 'on' : ''} ${className}`} aria-hidden="true">
      <div className="isl-base" />
      {near && <div className="isl-gl"><Suspense fallback={null}><F {...p} dpr={Math.min(devicePixelRatio, 1.5)} /></Suspense></div>}
    </div>
  )
}
