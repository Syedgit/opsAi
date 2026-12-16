# Existing design system

[Workspace v2](workspace-v2.md) uses navy navigation, mint outgoing messages, teal controls and an adjacent tool panel. At 1050 px the rail collapses and at 760 px tools move above the persistent composer.

The public landing page uses a dark background, green calls to action, a sample business card and a mobile menu. Pricing uses a light canvas and three plan cards. The owner shell uses a dark desktop navigation rail, location picker, pale background, white panels, green selection states and a mobile bottom bar.

Review public/app-ui.css for Plus Jakarta Sans, primary #166534, ink #0f172a, muted #64748b, background #eef1f4, white cards and border #e2e8f0. public/app-shell.css and app-shell.js govern shared navigation. Page-local rules in dashboard.html, tasks.html and index.html also affect the result. Inspect actual computed styles before consolidating. Follow the stylesheet versioning comment and check public/sw.js for stale assets.

For future changes verify keyboard focus, accessible names, contrast, non-color status cues and reduced motion. At 390 and 1440 CSS pixels check long store names, currency and dates, scroll reachability, prompt dismissal, empty and failure states. Keep demo figures visibly labeled. See [baseline images](baseline.md#browser-evidence). No redesign has been approved.

## App shortcuts and appearance

Owners and managers have four icon shortcuts in the desktop chat header. At 1050 px and below, the same shortcuts move to the drawer. They open store-specific WhatsApp people, Gmail alerts, Sheets setup and the OpsAI dashboard in the workspace. Icons indicate destinations, not connection status. The public landing page explains each app on selection.

The palette button switches between Mint, Ocean and Iris. The browser stores only the theme name under opsai.chat.theme. CSS handles color changes and motion. Reduced-motion mode skips the new transitions. No third-party plugin or remote icon service is needed.

[Desktop themes](screenshots/appearance/theme-1440.png) · [Phone navigation](screenshots/appearance/channels-390.png) · [Landing page](screenshots/appearance/apps-390.png)

## Workspace settings

The Settings button and agent navigation command open the same workspace panel. Keep the active agent, tools, business, conversation and composer in place. Use a chevron for nested editors. Back returns one level and Close returns to chat.

### Sign-in and signup artwork

Both pages use login.css and login-scene.svg. The OpsAI icon sits between integration logos and business tools on a blue and lavender background. The decorative panel is hidden at 800 px and below. Reduced motion disables both the moving connections and the floating icon.
