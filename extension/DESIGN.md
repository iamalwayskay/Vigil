# Vigil browser extension design

Source: Vigil's root DESIGN.md graphite tokens and existing Button/Input form structure,
adapted to native HTML controls for this explicitly zero-dependency WebExtension.
Native forms follow Google Chrome modern-web-guidance (forms). Visual restraint follows
Damir Sokolovsky's unslop (https://heydamir.design/unslop, CC BY 4.0).
No copied fonts or new UI library; the OS sans-serif avoids extra assets.

Tokens: src/ui.css; canvas #111113, surface #19191b, text #ededee, muted #a5a5ad,
border #35353b, focus #75afff, 4px spacing, 6px radius, 15px body, 28px page title.
System light theme has matching roles. Flat surfaces, no animation, no shadows.

Components: native button (actions), checkbox (tracking), input/password (connection),
radio (two privacy modes), textarea (ignored domains), dl (status), role=status
(feedback). These adapt the existing project's form hierarchy without React runtime.

Layout: 360px popup; settings max 640px; blocked page max 480px. All use 24px
padding and one column, reducing to 16px at narrow widths. No fixed content heights.

Screens:
- Popup: person checking tracking while browsing; tracking checkbox first, then the
  tracked domain, server connection and guard. Primary action: toggle tracking.
  Toolbar → popup → options. States: checking, connected, unavailable, private/ignored,
  disabled. Never present unavailable as recording.
- Options: person pairing a new browser; connection fields first, privacy second.
  Primary action: Save settings. Popup → options → test connection. States: loading,
  saved, validation error, connection error; tokens masked and never echoed.
- Blocked: person diverted during focus; explain blocked state first. Primary action:
  go back; secondary close tab. Browser navigation → blocked → previous page/close.
  No original URL is copied into extension history. Policy unavailable is explicit.

References: inspected existing Vigil blocked page and root design record, plus the
unslop dashboard reference image for graphite hierarchy; native
forms guide for stacked labels, explicit save and visible errors. Existing legacy
page's narrow reading width stays; amber and bespoke font are replaced by Vigil tokens.

Verification: built pages rendered at 1440px and 390px; screenshots inspected.
Save, validation, error, toggle and overflow checks passed with fixture browser APIs. Independent visual review is the lead's responsibility (helper
cannot start another helper). Real Firefox/Safari packaging checks need their OS.
