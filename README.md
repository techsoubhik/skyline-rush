# SKYLINE RUSH

A mobile-first portrait 3D arcade racing game built with **Three.js**, **TypeScript**, and **Vite**.

## Features
- **Original Procedural Supercar** — Glossy orange-red metallic clearcoat, blue & white centre racing stripe, GT rear wing, 6-segment glowing red tail lights, 4 round chrome exhausts with animated blue nitro flames, 7-fin diffuser with rain light, and `SOUBHIK 007` licence plate. (No external car model attribution required.)
- **Golden-Hour Sprint Track** (~2.6 km, 4 checkpoints): Harbour start, neon-lit curved tunnel with cyan/orange light strips and spinning ceiling fans, red `SKYWAY` suspension bridge, coastal bay curve, mountain pine forest pass, and sunset finish.
- **4-Car Race** — Start `03 / 04` against white, yellow, and blue AI racers with lane avoidance and rubber-banding.
- **Arcade Controls & HUD** — Portrait layout with auto-acceleration (~310 km/h, 7 gears, Nitro boost), Left/Right/Brake/Drift/Nitro touch controls (`NITRO` lights up orange when pressed; other pressed buttons turn white), alerts (`OVERTAKE +1`, `GUARDRAIL SCRAPE`, `COLLISION`), camera modes (`CAM`, `HOOD`, `FAR`), radial speed blur, pause menu, and `localStorage` best time.
- **Procedural Audio** — Web Audio API engine synth, gear-shift pop, drift tire screech, nitro jet roar, guardrail scrape, collision crunch, countdown beeps, checkpoint chime, overtake whoosh, and finish fanfare.
- **Mobile Optimized** — Instanced scenery, procedural textures, and adaptive pixel-ratio scaling for smooth mid-range Android play.

## Keyboard Controls (Desktop)
- `A` / `D` or `←` / `→`: Steer
- `S` / `↓`: Brake
- `Space` / `Shift`: Drift (builds N2O)
- `W` / `↑` / `N`: Nitro
- `C`: Switch camera
- `M`: Mute / unmute audio
- `P` / `Esc`: Pause

## Local Development
```bash
npm install
npm run dev
```

## Production Build
```bash
npm run build
```

Configured for zero-config deployment on **Vercel** (`vercel.json`).
