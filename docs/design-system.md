# Existing design system

[Workspace v2](workspace-v2.md) uses navy navigation, mint outgoing messages, teal controls and an adjacent tool panel. At 1050 px the rail collapses and at 760 px tools move above the persistent composer.

The public landing page uses a dark background, green calls to action, a sample business card and a mobile menu. Pricing uses a light canvas and three plan cards. The owner shell uses a dark desktop navigation rail, location picker, pale background, white panels, green selection states and a mobile bottom bar.

Review public/app-ui.css for Plus Jakarta Sans, primary #166534, ink #0f172a, muted #64748b, background #eef1f4, white cards and border #e2e8f0. public/app-shell.css and app-shell.js govern shared navigation. Page-local rules in dashboard.html, tasks.html and index.html also affect the result. Inspect actual computed styles before consolidating. Follow the stylesheet versioning comment and check public/sw.js for stale assets.

For future changes verify keyboard focus, accessible names, contrast, non-color status cues and reduced motion. At 390 and 1440 CSS pixels check long store names, currency and dates, scroll reachability, prompt dismissal, empty and failure states. Keep demo figures visibly labeled. See [baseline images](baseline.md#browser-evidence). No redesign has been approved.
