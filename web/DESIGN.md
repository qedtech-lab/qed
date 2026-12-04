# qed design system (glass terminal)

## palette
- ground `#05070b`, raised `#0a0e16`, glass `rgba(10,14,22,.55)` + blur 14px + 1px `rgba(207,224,255,.18)` edge
- ice `#cfe0ff` (field tint, accents), text `#eef3ff`, muted `#9fb0cc`, dim `#7d8ba6`
- glow `rgba(140,175,255,.5)` behind the mark only. no other hue. errors use text weight + a ✕, not red.

## type
- display: host grotesk 600, tracking -0.055em, hero 112px desktop / 54px at 390
- mono: martian mono 400/500 for labels, build log, numbers in tables
- big numbers: host grotesk 600 tabular, unit smaller and muted
- all lowercase copy.

## surfaces
- one glass recipe (radius 16, `rgba(10,14,22,.55)`, blur 14px, 1px ice edge, deep drop shadow), used only where a field moves behind it: the build window, the live coins board, the three how-it-works widgets, the rules list, the launch form + its preview, the trade box. never nested.
- lists are rows with 1px `rgba(207,224,255,.1)` rules; on the landing and /coins the rows sit inside the glass board.

## motion
- hero: react bits faultyterminal field (tint #cfe0ff, brightness .55) over a css dot field that drifts from frame 0; a ground-coloured sheet keeps the copy column calm (ban 17).
- one react bits field per section below the hero (the zhush recipe), each over a css base that already moves and faded in only after 8 drawn frames: pixelblast (square pixels in ice, slow ripples) behind the how-it-works widgets, masked off the copy column on desktop and off on phones; darkveil (ice-blue, slow) behind the rules list; the same veil fixed behind every sub page, held to the lower right. islands mount near the viewport, unmount far away and pause off screen (`src/Island.jsx`).
- live coins: a css dot field drifting behind the glass board.
- hero entrance: css keyframes from frame 0 (headline lines rise, window fades up, build log lines type via css animation-delay).
- lenis smooth scroll; gsap scrolltrigger section reveals (fromTo only, never on hero elements).
- reduced motion: no islands, no lenis, css bases static, logs shown complete.

## mark
logo 01: the ∎ square with ⊢ cut out, as svg (`public/mark.svg`), drawn in ice. favicon transparent.
