# PitWall Tempo — Design System

This project adapts high-contrast motorsport editorial design principles for a technical F1 strategy and telemetry workspace.

## Color Palette (Dark Canvas)
- **Canvas (`--bg-canvas`)**: `#181818` — near-black primary background
- **Surface (`--bg-surface`)**: `#222222` — primary card and panel surface
- **Elevated (`--bg-elevated`)**: `#303030` — elevated controls, table headers, and active states
- **Hairline Borders (`--border-subtle` / `--border-strong`)**: `#303030` / `#444444`
- **Primary Ink (`--text-primary`)**: `#ffffff`
- **Secondary Ink (`--text-secondary`)**: `#b0b0b0`
- **Muted Ink (`--text-muted`)**: `#767676`
- **Accent (`--accent-primary`)**: `#da291c` (hover `#b01e0a`) — used sparingly for primary CTAs, active navigation indicators, and key readout accents. Never used as a driver or data series colour.

## Typography
- **UI Font**: `Inter` / system sans-serif
- **Numeric & Telemetry Font**: `JetBrains Mono` / system monospace
- **Metric Labels (`.kpi-label`)**: `11px`, weight `600`, uppercase, `letter-spacing: 0.09em`
- **Metric Values (`.kpi-value`)**: `15px`, weight `700`, `letter-spacing: -0.02em`
- **Buttons (`.btn`)**: `12px`, weight `700`, uppercase, `letter-spacing: 0.08em`

## Shape & Elevation
- Crisp, minimal corner radii (`2px` for buttons, `4px` for cards and panels)
- Subtle hairline borders (`1px solid #303030`) over heavy drop shadows
