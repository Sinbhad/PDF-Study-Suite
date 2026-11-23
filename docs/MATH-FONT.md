# Typography & Self-Hosted Fonts

PDF Study Suite uses a three-family self-hosted SIL OFL 1.1 typography system under `vendor/fonts/`:

1. **STIX Two Math & Text** (`vendor/fonts/stix-two/`): mathematical typesetting (`--font-math`, `--font-math-italic`) and editorial headings (`--font-head`) so display and section headings harmonize directly with textbook formulas.
2. **Inter Variable** (`vendor/fonts/inter/`): UI controls and long-form reading prose (`--font-ui`, `--font-read`), using `font-optical-sizing: auto` and OpenType `cv05` (tailed lowercase `l`) + `cv08` (serifed uppercase `I`) so `I` / `l` / `1` stay unambiguous in STEM notes.
3. **JetBrains Mono** (`vendor/fonts/jetbrains-mono/`): code blocks, inline code, timers, and math-line inputs (`--font-mono`).

All `@font-face` rules use `font-display: swap` with `local()` checked before relative `url("../vendor/fonts/...") format("woff2")`, keeping zero off-origin network requests and graceful system fallbacks if font files are absent.

## Why STIX Two for Math & Headings

A math font has only an upright face; `font-style: italic` on it would be a synthesised slant. Variables therefore use
a real italic text face from the same family (designed to match the math font), while operators, digits, functions
and `\mathcal` stay upright in the math font. Shipping `STIXTwoText-Regular.woff2` (400), `STIXTwoText-Italic.woff2` (400 italic),
`STIXTwoText-SemiBold.woff2` (600), and `STIXTwoText-Bold.woff2` (700) covers every heading and math weight without browser synthesis.

| Candidate | Licence | Official WOFF2 | Notes for this app |
|---|---|---|---|
| STIX Two Math (+ Text) | SIL OFL 1.1 | Yes, in repo at tag v2.13 (`fonts/static_otf_woff2/`) | Sturdier strokes and large x-height hold up at 15–18px and 0.72em scripts; full Greek, script (`U+1D49C`), blackboard bold, and matching Regular/Italic/SemiBold/Bold text faces |
| Libertinus Math | SIL OFL 1.1 | Releases are zip/OTF; no WOFF2 in repo | Lighter hairlines suffer at small sizes in dark theme |
| Latin Modern Math | GUST Font Licence | OTF only from GUST | Thin strokes and small x-height read poorly on screens at 15px |
| Fira Math | SIL OFL 1.1 | OTF in repo | Sans math with thinner calligraphic coverage |
| New Computer Modern Math | GUST / OFL | OTF on CTAN | Same screen-thinness issue, larger files |

## Wiring

- **`styles/tokens.css`:**
  - `@font-face` `"PDF Study Sans"` (`100 900` normal and italic) -> `vendor/fonts/inter/InterVariable*.woff2` (`cv05`, `cv08` enabled).
  - `@font-face` `"PDF Study Mono"` (`400 normal`, `400 italic`, `600 normal`, `700 normal`) -> `vendor/fonts/jetbrains-mono/JetBrainsMono-*.woff2`.
  - `--font-ui` / `--font-read`: `"PDF Study Sans", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, ...`
  - `--font-head`: `"PDF Study Math Text", "STIX Two Text", Georgia, Cambria, serif`
  - `--font-mono`: `"PDF Study Mono", "JetBrains Mono", ui-monospace, "Cascadia Mono", Consolas, monospace`
- **`styles/math.css`:**
  - `@font-face` `"PDF Study Math"` (`400 normal`) -> `vendor/fonts/stix-two/STIXTwoMath-Regular.woff2`.
  - `@font-face` `"PDF Study Math Text"` (`400 normal`, `400 italic`, `600 normal`, `700 normal`) -> `vendor/fonts/stix-two/STIXTwoText-*.woff2`.
  - `--font-math` and `--font-math-italic` bind `"PDF Study Math"` and `"PDF Study Math Text"`.
  - `.math-cal`: `math-renderer.js` maps `\mathcal{A}` capitals to Mathematical Script code points (with Letterlike exceptions `ℬ ℰ ℱ ℋ ℐ ℒ ℳ ℛ`); CSS uses `var(--font-math)`.

## Fetching and Checksums

`python tools/fetch-math-font.py [--dry-run]` downloads every `.woff2` file and `OFL.txt` over `https://` from pinned 40-hex commits on `raw.githubusercontent.com` and verifies **byte size**, **git blob SHA-1**, and **SHA-256** before moving files into place. On any mismatch it deletes the partial `.part` file and exits `1`.

## Sources

- STIX Two (`v2.13`, commit `37308d44583ef882dc8b544aaa2e80ac8c406ebf`): https://github.com/stipub/stixfonts
- Inter (`v4.1`, commit `e3a3d4c57d5ecc01453a575621882a384c1995a3`): https://github.com/rsms/inter
- JetBrains Mono (`v2.304`, commit `cd5227bd1f61dff3bbd6c814ceaf7ffd95e947d9`): https://github.com/JetBrains/JetBrainsMono
- SIL OFL 1.1 and FAQ: https://openfontlicense.org/ and https://scripts.sil.org/OFL
