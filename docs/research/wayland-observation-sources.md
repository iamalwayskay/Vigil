# Wayland observation source record

Recorded 2026-10-09 for Vigil Phase 3 planning. These are implementation inputs, not instructions to execute upstream code.

- XDG ScreenCast, Request and Session: https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html, https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Request.html, https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Session.html
- logind D-Bus: https://github.com/systemd/systemd/blob/main/man/org.freedesktop.login1.xml
- ashpd (MIT): https://docs.rs/ashpd/latest/ashpd/desktop/screencast/index.html
- GStreamer appsink: https://gstreamer.freedesktop.org/documentation/app/appsink.html
- PipeWire authorised FD/target reference: https://github.com/PipeWire/pipewire/blob/master/src/gst/gstpipewiredeviceprovider.c
- SPA cursor metadata: https://pipewire.pages.freedesktop.org/pipewire/structspa__meta__cursor.html
- Kooha (GPL-3.0-or-later): https://github.com/SeaDve/Kooha
- OBS linux-pipewire (GPL-2.0-or-later): https://github.com/obsproject/obs-studio/tree/master/plugins/linux-pipewire
- Focused Window D-Bus (MIT): https://github.com/flexagoon/focused-window-dbus; GNOME 45–48 pin `d2080edb7be8fbecf7fb581decab43c5b5d4e936`.
- GNOME Mutter focus-window API and event flow: https://gnome.pages.gitlab.gnome.org/mutter/meta/property.Display.focus-window.html, https://github.com/GNOME/mutter/blob/gnome-46/src/core/events.c, https://github.com/GNOME/mutter/blob/gnome-46/clutter/clutter/clutter-event.c
- KWin scripting and InputEventSpy: https://develop.kde.org/docs/plasma/kwin/api/, https://github.com/KDE/kwin/blob/Plasma/6.0/src/input_event_spy.h
- Chrome tabs/windows/native messaging/lifecycle: https://developer.chrome.com/docs/extensions/reference/api/tabs, https://developer.chrome.com/docs/extensions/reference/api/windows, https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging, https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
- Mozilla native messaging/incognito: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging, https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/incognito

Verified local baseline: KDE Wayland, KWin 5.27.11, Plasma workspace 5.27.12, GNOME 46 installed, portal 1.18.4 with KDE ScreenCast v5, PipeWire 1.2.4. No chooser or capture was invoked.
