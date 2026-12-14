# SleepySheep

A cozy 3D miniature sheep pasture diorama and micro-ecology sandbox built with **Three.js**, **TypeScript**, **Vite**, and **Recast/Detour** navigation.

![SleepySheep Miniature Pasture Preview](./docs/assets/preview.png)

> **Core philosophy:** *"The land has feelings, sheep follow their instincts, and their behavior reshapes the land."*

---

## Highlights

- **Procedural Wool-Felt Diorama & Custom Shaders**
  - Organic feathered-edge miniature island terrain rendered on a warm off-white canvas (`#F7F4EC`).
  - Procedural soft-clay/wool-felt sheep geometry with animated ears, eyes, gait, shearing states, wool balls, and breed variations.
  - Real-time synchronized day-night lighting cycle with warm point-light lanterns and wind trails.
- **Micro-Ecology Simulation**
  - Spatial ecology field (`src/systems/ecologyField.ts`) synthesizing shade, moisture, warmth, and pasture richness from terrain, water, trees, crops, and lanterns.
  - Autonomous sheep AI driven by needs, personality traits, flocking, grazing, resting, and environment-driven breed progression.
- **Dynamic NavMesh Pathfinding**
  - Real-time navigation powered by `@recast-navigation/three` (`Recast` + `Detour` TileCache) with dynamic obstacle updates when players place or move fences, props, and structures.
- **Zero-HUD Tactile 3D Interaction**
  - Pure, distraction-free viewport with diegetic world entries (wish board, gardening cart, mailbox/bell) and transient on-demand feedback.
  - Single-overshoot tactile spring physics (`src/core/spring.ts`), long-press pick-and-place, RTS-style drag-to-build fences with auto-snapping gates, and freeform farmland plotting.
- **Power-Friendly by Design**
  - Automatically pauses rendering when the tab is hidden (`visibilitychange`) and supports a low-power 30 FPS mode for quiet desktop idling.

---

## Tech Stack

- **3D Rendering:** [Three.js](https://threejs.org/) (`0.172`)
- **Pathfinding:** [recast-navigation](https://github.com/isaac-mason/recast-navigation-js) (`@recast-navigation/three`)
- **Language & Tooling:** TypeScript `5.7`, Vite `6.1`

---

## Project Structure

```text
src/
├── core/         # Renderer engine, orbit/follow camera, Recast/Detour navmesh, obstacles, springs
├── entities/     # Procedural sheep meshes, breed definitions, autonomous AI, emotes, wool balls
├── interaction/  # Pointer gesture state machine, 3D gizmos, prop/fence/farmland placement
├── systems/      # Micro-ecology spatial field, progression, local save/load system
├── ui/           # Transient HUD, diegetic world panels, breed codex, debug overlays
├── world/        # Diorama terrain shaders, day-night cycle, props, fences, farmland, lanterns, wind
└── main.ts       # Application entry point
docs/             # Game design, ecology design, and development roadmap (Chinese)
```

---

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 18+ and npm

### Install & Run

```bash
# Clone the repository
git clone https://github.com/lucky4age/sleepysheep.git
cd sleepysheep

# Install dependencies
npm install

# Start the development server (http://localhost:5173)
npm run dev
```

### Type Check & Build

```bash
# TypeScript type check
npm run typecheck

# Production build
npm run build

# Preview production build
npm run preview
```

---

## Controls

- **Left-drag (empty ground):** Orbit camera 360°
- **Middle-drag:** Pan camera
- **Double-click middle button:** Smoothly reset camera
- **Scroll wheel:** Zoom in for close-up wool inspection / zoom out to overview
- **Tap sheep / prop:** Interact or open minimal contextual action bar
- **Rub on sheep:** Pet sheep
- **Long-press (0.5s) & drag:** Pick up and relocate sheep or decorations

---

## Roadmap

- [x] Procedural organic diorama terrain & synchronized day-night cycle
- [x] Procedural wool-felt sheep mesh, shearing, and autonomous AI
- [x] Dynamic Recast/Detour TileCache navigation & obstacle updates
- [x] Micro-ecology field simulation, breed codex, and local persistence
- [ ] Procedural hex-island expansion & multi-board pasture themes
- [ ] Soundscape & cozy audio effects
- [ ] Desktop packaging via Tauri (low-power always-on-top idle mode)

---

## Contributing

Issues, feedback, and pull requests are welcome! Feel free to open an issue to discuss bugs, ideas, or improvements before submitting a PR.

---

## License

This project is licensed under the [MIT License](./LICENSE).
