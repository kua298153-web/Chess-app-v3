# Ashlok Chess — Accuracy & Classification Methodology

## 1. Sole Analysis Engine Policy
- **Stockfish 19.0.2 WASM** (`Skill Level = 20`, `UCI_LimitStrength = false`, `UCI_ShowWDL = true`, `Hash` dynamically sized) is the **only** engine permitted to evaluate positions, generate Principal Variations, compute Accuracy %, classify moves, or build Game Reports.
- Optional Play opponents (such as `Ashlok Tactician` and `Ashlok Club Positional`) have `analysisAllowed: false` and are never invoked during Analysis or Report generation.

## 2. Evaluation Normalization (White Perspective)
- Stockfish reports `score cp <N>` and `score mate <M>` from the **side-to-move's** perspective (`sideToMove`).
- All stored evaluations (`bestEvalWhite`, `playedEvalWhite`, `evalBeforeWhite`, `evalAfterWhite`) are immediately normalized to **White's perspective** (`score * (sideToMove === 'white' ? 1 : -1)`) in `web/src/engine/uciParser.ts`.
- Mate scores are handled deterministically without overflow: positive mates favor White, negative mates favor Black.

## 3. Expected Score Loss Formula (WDL-First)
1. Compute expected winning chances $E \in [0, 1]$ from the mover's perspective using Stockfish's calibrated WDL triple (`win`, `draw`, `loss` in permilles):
   $$E = \frac{\text{win} + 0.5 \times \text{draw}}{1000}$$
2. When WDL is unavailable (e.g., cached partial snapshots), convert centipawns to expected score via the logistic win-probability curve:
   $$E_{\text{cp}}(c) = \frac{1}{1 + 10^{-c / 400}}$$
   For mate in $m$ moves, expected score saturates cleanly toward $1.0$ (winning mate) or $0.0$ (getting mated).
3. **Win-Probability Loss** for a move played from position $P$:
   $$\Delta E = \max(0,\; E_{\text{best}}(P) - E_{\text{played}}(P))$$
4. **Move Accuracy (0–100%)**:
   $$\text{MoveAccuracy} = 100 \times \left(1 - \text{clamp}(\Delta E, 0, 1)\right)$$

## 4. Move Classifications
- **Great / Brilliant (`great`)**: Best/near-best move that swings or holds an asymmetric/tactical edge (check, capture, sacrifice, or only winning move).
- **Best (`best`)**: Played move matches engine #1 choice or $\Delta E \le 0.005$ ($0.5\%$).
- **Excellent (`excellent`)**: $\Delta E \le 0.02$ ($2\%$).
- **Good (`good`)**: $\Delta E \le 0.05$ ($5\%$).
- **Inaccuracy (`inaccuracy`)**: $\Delta E \le 0.10$ ($10\%$).
- **Mistake (`mistake`)**: $\Delta E \le 0.20$ ($20\%$).
- **Blunder (`blunder`)**: $\Delta E > 0.20$ ($>20\%$) or dropping a forced mate.
- **Missed Win (`miss`)**: Converting a clearly winning advantage ($E_{\text{best}} \ge 0.85$) into a non-winning or drawn continuation ($E_{\text{played}} < 0.70$) when the tactical refutation was visible at target depth.

## 5. Side & Phase Aggregation
- Side accuracy (White / Black / Overall) is the arithmetic mean of analyzed mainline plies for that side, tracked separately across Opening, Middlegame, and Endgame phases as well as per piece type.
