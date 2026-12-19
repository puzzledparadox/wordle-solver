# Wordle Solver

A static, client-only Wordle advisor inspired by [Jonathan Olson’s Wordle Solver](https://jonathanolson.net/wordle-solver/). It keeps a live, switchable set of answer lists up to date with the New York Times game and recommends the next guess on every turn.

**Not affiliated with The New York Times.**

## Features

- **Three answer tiers**, switchable mid-game without losing clues:
  - **Curated (default, 3,209 words):** the vendored WordGamesBot WordleBot answer snapshot (`Answers_with_ED.js`) united with every observed NYT answer from 2021-06-19 through 2026-12-19.
  - **All legal (14,855 words):** every accepted NYT guess is treated as a possible answer.
  - **Olson 2022 (2,315 words):** Jonathan Olson’s original answer list for comparison.
- **Normal and Hard modes** with live recommendations, expected-remaining and worst-bucket stats, and three ranked alternates.
- **Hard-mode safety:** recommendations only come from words that give the exact same feedback for every clue. Typed guesses are never blocked, but official Hard Mode violations and guesses that waste known information are flagged.
- **Endgame-safe policy:** recommends the final candidate directly, uses candidate-only guessing when the number of candidates fits in the remaining guesses, and runs a bounded exact search in Hard-mode endgames to avoid unwinnable branches.
- **Accessible controls:** full keyboard operation, visible focus rings, ARIA live updates, and a persisted high-contrast mode with a colour-blind-safe palette and tile marks (check, dot, cross).
- **Persistence:** board guesses and colours, tier, mode, high-contrast setting, and the open state of the candidate list are saved in `localStorage`. **New game** clears the board and keeps settings.
- **No runtime network requests:** the built app is HTML, CSS, JavaScript, and a Web Worker. No analytics, fonts, or external assets are loaded.

## Answer data

| Tier | Answers | Source |
| --- | ---: | --- |
| Curated (default) | 3,209 | `data/wordlebot-answers.txt` ∪ observed NYT answers |
| Olson 2022 | 2,315 | Olson’s original `targetWords.js` |
| All legal | 14,855 | Every accepted Guess in Normal mode (`data/allowed-guesses.txt`) |

The guess dictionary for Normal mode is the full 14,855-word accepted list. Likelihood is uniform over the selected answer tier: no frequency weighting, recency adjustment, or future-date filtering beyond what is already in the tier lists.

Snapshot metadata lives in `data/snapshot.json` and is embedded into `src/generated/word-data.json` (`snapshot.observedThrough`).

### Refreshing the data

`npm run refresh` is the only script that touches the network and is meant to be run manually. It:

1. Determines **today in `America/New_York`** and fetches only NYT puzzle dates from 2021-06-19 through that date. It never requests dates after today in New York, even though the NYT endpoint serves a future window.
2. Fetches incrementally (missing dates plus the last three days), retries transient errors, validates every solution as five ASCII letters, and aborts without writing if a new date cannot be fetched.
3. Replaces `data/wordlebot-answers.txt` from WordGamesBot, falling back to the vendored snapshot if the source is unreachable; refreshes `data/allowed-guesses.txt` from WordGamesBot with the tabatkins word list as fallback.
4. Merges observed answers into `data/observed-answers.json`, updates `data/snapshot.json`, and regenerates `src/generated/word-data.json` and `src/generated/openers.json`.

Sources:

- NYT Wordle endpoint: `https://www.nytimes.com/svc/wordle/v2/YYYY-MM-DD.json`
- WordGamesBot answers: `https://raw.githubusercontent.com/WordGamesBot/wordgamesbot.github.io/main/WordLists/NYT/Answers_with_ED.js`
- WordGamesBot accepted guesses: `https://raw.githubusercontent.com/WordGamesBot/wordgamesbot.github.io/main/WordLists/NYT/Words.js`
- Fallback accepted guesses: `https://raw.githubusercontent.com/tabatkins/wordle-list/main/words`
- Olson original answers: `https://jonathanolson.net/wordle-solver/data/targetWords.js`

## How the solver works

- **Feedback:** base-3 encoded per-tile result (grey = 0, yellow = 1, green = 2). Greens are assigned first, then yellows left to right consume the remaining answer letter counts. The indexed scorer in `src/lib/solver.ts` is tested against the simple reference scorer in `src/lib/feedback.ts`.
- **Candidates:** tier words whose exact feedback against every entered guess matches the tiles.
- **Normal mode:** ranks all 14,855 accepted guesses by expected remaining candidates `Σ nᵢ² / N` (the winning all-green bucket contributes zero), breaking ties by the smallest worst non-green bucket, then alphabetically. Expected-remaining and worst-bucket figures are shown in the panel.
- **Hard mode:** eligible recommendations are the accepted words in `consistentAllowed` — words that produce the exact same feedback for every row (greens fixed, yellows not in ruled-out positions, absent letters/counts not reused, letter counts honoured). This set can include words outside the active answer tier. A separate official-Hard-Mode validator is used only for the warning flag, so a typed guess is accepted and flagged even when official Wordle would reject it.
- **Endgames:** with one candidate the candidate is recommended. When candidates ≤ remaining guesses, the guess pool is restricted to candidates so the board is guaranteed to finish. In Hard mode on the curated and Olson tiers, when at most five guesses remain and candidates outnumber guesses, the solver checks expected-ranked leaders with a bounded exact search and recommends the first guess whose every non-green bucket has a proven continuation within the remaining budget. The 14,855-word All-legal tier skips this search as a stress tier.
- **Opening moves:** the empty board is served instantly from precomputed rankings in `src/generated/openers.json`, then later turns run in a Web Worker. For curated Hard mode the first guess is `clamp` (alternates `cramp`, `clasp`, `scalp`): the expected-best Normal opener `roate` has a bucket that cannot be finished within six strict Hard-mode guesses.
- **Edge cases:** if no answer in the active tier fits, the panel offers a one-click **Widen to All legal** switch with the board intact. If no word among all 14,855 accepted words fits, the clues are flagged as inconsistent. An all-green row marks the game solved and freezes the board.

## Offline simulation report

`npm run benchmark` walks the full decision tree from the empty board for each tier and mode, using the same precomputed opener and live policy as the app. It reports every failure, average guesses, distribution, worst case, state count, slowest non-root advice call, and how many calls exceeded a 300 ms interactive budget. Results are written to `benchmark-report.json` with `--out`.

Latest run (`benchmark-report.json`, snapshot observed through 2026-12-19):

| Tier | Mode | Answers | Average | Worst | 2 guesses | 3 | 4 | 5 | 6 | Failures | Slowest live state | >300 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Curated | Normal | 3,209 | 3.6541 | 6 | 2.06% | 40.32% | 48.43% | 8.54% | 0.65% | 0 | 86 ms | 0 |
| Curated | Hard | 3,209 | 3.7812 | 6 | 0.03% | 2.65% | 31.19% | 53.16% | 11.22% | 0 | 105 ms | 0 |
| Olson 2022 | Normal | 2,315 | 3.4903 | 6 | 2.72% | 50.50% | 42.25% | 4.10% | 0.43% | 0 | 64 ms | 0 |
| Olson 2022 | Hard | 2,315 | 3.5965 | 6 | 3.93% | 44.41% | 41.38% | 8.64% | 1.64% | 0 | 213 ms | 0 |
| All legal | Normal | 14,855 | 4.1804 | >6 | 0.42% | 15.93% | 53.89% | 24.36% | 5.22% | 27 | 335 ms | 1 |
| All legal | Hard | 14,855 | 4.2997 | >6 | 1.29% | 15.90% | 37.66% | 23.82% | 10.74% | 1,572 | 29 ms | 0 |

Distribution columns cover guesses 2–6 (a few openers happen to be the answer, under 0.04% in some tiers). Every answer in the curated and Olson tiers is solved in at most six guesses in both modes; the simulation tests in `tests/simulation.test.ts` enforce this guarantee. All legal is a deliberately harder stress tier of obscure accepted guesses and is not covered by the six-guess guarantee.

## Development

Requires Node 26 or newer (the TypeScript scripts run directly through Node’s native type stripping).

```sh
npm install
npm run dev        # Vite dev server
npm run check      # tsc --noEmit && vitest run
npm run build      # type-check and production build into dist/
npm run preview    # serve the production build
npm run generate   # rebuild src/generated/word-data.json
npm run openers    # rebuild src/generated/openers.json
npm run refresh    # network refresh (manual only)
npm run benchmark  # full offline policy simulation
```

Benchmark options: `--tiers curated,olson,all`, `--modes normal,hard`, `--first <word>` to override the opener, and `--out <file>` to save the JSON report. The process exits nonzero if any simulated answer fails.

Tests cover pattern encoding and duplicate letters, indexed versus reference scoring, candidate filtering, ranking and tie-breaks, Hard-mode strictness and official legality, edge states (single candidate, candidate-only endgame, widening, contradictory clues), and the full curated/Olson simulations.

## Credits

- Inspired by [Jonathan Olson’s Wordle Solver](https://jonathanolson.net/wordle-solver/).
- Puzzle answers come from the NYT Wordle endpoint and [WordGamesBot’s WordleBot lists](https://github.com/WordGamesBot/wordgamesbot.github.io).
- Fallback accepted-guess list from [tabatkins/wordle-list](https://github.com/tabatkins/wordle-list).
- Original answer list from [Jonathan Olson](https://jonathanolson.net/wordle-solver/data/targetWords.js).

This project is not affiliated with, endorsed by, or connected to The New York Times.

## License

[MIT](LICENSE)
