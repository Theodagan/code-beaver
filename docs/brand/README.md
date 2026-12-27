# Code Beaver brand

A beaver in flat shapes, seen in profile, keeps a stack of findings from washing away. Open findings are orange logs;
resolved ones turn mint.

| Colour | Hex | Use |
|---|---|---|
| Navy | `#102333` | Text, tail, eyes, paws |
| Timber orange | `#E77732` | Fur, open findings |
| Peach | `#FFD2A6` | Log ends |
| Cream | `#F4F1E9` | Banner background, text on navy |
| Mint | `#83D6B0` | Resolved findings only |

| File | Use |
|---|---|
| `hero.svg`, `hero-dark.svg` | README banner on light or dark pages |
| `social-card.png` | GitHub social preview (Settings → General → Social preview), 1280×640 |
| `icon.svg`, `icon-512.png` | App or avatar icon |
| `favicon.png` | Icon alone, 256×256: Orca project icon or favicon |
| `line.svg` | One-colour line icon; the Orca sidebar icon is this path |
| `logo-light.svg`, `logo-dark.svg` | Mark and wordmark on light or dark pages |
| `mark.svg` | Head and tail alone |
| `mascot.svg` | Profile beaver with its stack of findings |

Tagline: "Reviews that outlive the chat."

[`board.png`](board.png) is the approved design. [`build.py`](build.py) cuts every file above, the Orca
panel images, the explainer pages' icon and the OpenCode art out of it and traces them. The exceptions, drawn
by hand, are the terminal head (`HEAD` in `sprites.ts`) and `line.svg`, whose path is copied into
`packages/orca/orca-plugin.json`. To change the
design, replace the board (and the crop boxes, if the layout moves) and run the script.
