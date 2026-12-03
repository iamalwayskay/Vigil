# Third-party notices

Vigil includes or builds with the following third-party code and assets.
Dependency versions are pinned in `pnpm-lock.yaml` and the Rust lockfiles.

| Component | Use and licence | Notice or source |
| --- | --- | --- |
| JetBrains Sans | Four local font faces, copyright JetBrains. Redistribution permission has not been established. | [Font notice](../renderer/LICENSES/JetBrains-Sans-NOTICE.txt); `renderer/src/theme/fonts/` |
| SQLite | Bundled in the tracker through `libsqlite3-sys`; SQLite is public domain. | [SQLite copyright](https://www.sqlite.org/copyright.html); `trackerd/Cargo.lock` |
| libwebp | Statically linked image library; BSD-3-Clause with a patent grant. | [Licence](../LICENSES/libwebp-BSD-3-Clause.txt), [patent grant](../LICENSES/libwebp-PATENTS.txt); `trackerd/Cargo.lock` |
| trench-flow | Adapted renderer and Plinth styles; MIT. | [Licence](../renderer/LICENSES/trench-flow-MIT.txt); [renderer attribution](../renderer/ATTRIBUTION.md) |
| Uiverse | Plinth component styles by uiverse-astronaut; MIT. | [Licence](../renderer/LICENSES/Uiverse-MIT.txt) |
| Facet / ObsidianUI | Adapted UI components; MIT. | [Licence](../renderer/LICENSES/Facet-MIT.txt); [renderer attribution](../renderer/ATTRIBUTION.md) |
| React and React DOM | Renderer framework; MIT. | [React licence](https://github.com/facebook/react/blob/main/LICENSE) |
| Tailwind CSS | Renderer build and styling; MIT. | [Tailwind licence](https://github.com/tailwindlabs/tailwindcss/blob/main/LICENSE) |
| Radix UI | Accessible UI primitives; MIT. | [Radix licence](https://github.com/radix-ui/primitives/blob/main/LICENSE) |
| Lucide | Renderer icons; ISC. | [Lucide licence](https://github.com/lucide-icons/lucide/blob/main/LICENSE) |
| Recharts | Renderer charts; MIT. | [Recharts licence](https://github.com/recharts/recharts/blob/main/LICENSE) |

The local JetBrains Sans copies must not be redistributed without confirming
permission. libwebp 1.3.1 predates the fix for CVE-2023-4863; update it before
accepting untrusted WebP input. The tracker currently decodes its own screenshots.

Other npm and Rust dependencies retain their respective licences; consult the
lockfiles and package metadata for their versions and notices.
