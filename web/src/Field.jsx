import { useEffect, useRef, useState } from 'react'
import FaultyTerminal from './rb/FaultyTerminal.jsx'

// the hero's webgl field (react bits faultyterminal). it fades in over the css field once it has drawn,
// and pauses when the hero is off screen.
export default function Field({ host }) {
  const [vis, setVis] = useState(true)
  const ref = useRef(null)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setVis(e.isIntersecting), { rootMargin: '80px' })
    io.observe(host)
    let n = 0, raf
    const tick = () => { if (host.querySelector('canvas') && ++n > 8) host.classList.add('on'); else raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
    return () => { io.disconnect(); cancelAnimationFrame(raf) }
  }, [host])
  const small = innerWidth < 900
  return (
    <div ref={ref} style={{ position: 'absolute', inset: 0 }}>
      <FaultyTerminal tint="#cfe0ff" brightness={0.55} scale={small ? 2.2 : 1.6} digitSize={1.3} glitchAmount={1} flickerAmount={0.6}
        curvature={0.1} mouseReact={false} pageLoadAnimation={false} pause={!vis} dpr={Math.min(devicePixelRatio, 1.5)} />
    </div>
  )
}
