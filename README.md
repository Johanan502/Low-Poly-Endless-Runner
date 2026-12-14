A Subway Surfers-style 3D endless runner set in a Ghanaian street 

## Run it

The models load over HTTP, so serve the folder rather than opening the file:

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Controls

| | Player 1 | 2 players (split screen) |
|---|---|---|
| Move | ← → or A D | P1: A D · P2: ← → |
| Jump | ↑, W or Space | P1: W · P2: ↑ |
| Slide | ↓ or S | P1: S · P2: ↓ |
| Pause | P or Esc | |
| Restart / menu | R or Enter / M | |

On a phone, swipe.

## How it plays

- **Obstacles.**

  | What happens | Result |
  |---|---|
  | Right move at the right time | You clear it |
  | No move, straight into it | You crash |
  | Jump or slide pressed but mistimed | You stumble |
  | Swipe into something beside you | You stumble |
  | Cars and trucks | Always a crash |

- **The chasers.** Two boys run behind you. A stumble brings them right up to you; stumble again within 7 s and they catch you.
- **The thief.** He runs ahead and dodges, jumps and slides his way through. Run clean to close the gap, then get right behind him in his lane: +250, and the next one bolts.
- **Traffic.** Parked trotros block lanes. Oncoming trotros and okadas drive at you: you can jump an okada, but not a trotro.
- **Power-ups.** Magnet, boost and flight.

## Your own runner (optional)

Put a rigged `character.glb` in `me/` and it replaces `models/person.glb`. It needs clips named `Sprint`, `RunJump` and `Slide`; `Stumble`, `Crash` and `MenuIdle` are optional. `me/` is meant to stay local, so add it to `.git/info/exclude` and don't commit it.
