import { Buffer } from 'buffer'
globalThis.Buffer = Buffer
import '@fontsource/host-grotesk/400.css'
import '@fontsource/host-grotesk/600.css'
import '@fontsource/host-grotesk/700.css'
import '@fontsource/martian-mono/400.css'
import '@fontsource/martian-mono/500.css'
import './site.css'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { Wallets } from './wallet.jsx'

createRoot(document.getElementById('root')).render(<Wallets><App /></Wallets>)

// smooth scroll + section reveals, after first paint and only with motion allowed
if (!document.documentElement.classList.contains('rm')) {
  requestIdleCallback?.(async () => {
    const [{ default: Lenis }, { gsap }, { ScrollTrigger }] = await Promise.all([import('lenis'), import('gsap'), import('gsap/ScrollTrigger')])
    gsap.registerPlugin(ScrollTrigger)
    const lenis = new Lenis({ lerp: 0.12 })
    lenis.on('scroll', ScrollTrigger.update)
    gsap.ticker.add((t) => lenis.raf(t * 1000)); gsap.ticker.lagSmoothing(0)
    const reveal = () => {
      document.querySelectorAll('.sec:not(.seen)').forEach((el) => {
        el.classList.add('seen')
        gsap.fromTo(el.querySelectorAll('h2, .lede, .step, .rows, .plist li, .empty'), { y: 26, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.8, ease: 'power3.out', stagger: 0.05, scrollTrigger: { trigger: el, start: 'top 82%' } })
      })
      ScrollTrigger.refresh()
    }
    reveal()
    new MutationObserver(() => requestAnimationFrame(reveal)).observe(document.getElementById('root'), { childList: true, subtree: false })
    window.addEventListener('route', () => { lenis.scrollTo(0, { immediate: true }); setTimeout(reveal, 50) })
  })
}
