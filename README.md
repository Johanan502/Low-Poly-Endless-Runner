A Subway Surfers-style 3D endless runner set in a Ghanaian street 

## Run it

The models load over HTTP, so serve the folder rather than opening the file:

```
python3 -m http.server 8000
```

Then open this link to play (https://johanan502.github.io/Low-Poly-Endless-Runner/)

## Controls

| | Player 1 | 2 players (split screen) |
|---|---|---|
| Move | ← → or A D | P1: A D · P2: ← → |
| Jump | ↑, W or Space | P1: W · P2: ↑ |
| Slide | ↓ or S | P1: S · P2: ↓ |
| Throw pure water (catapult in the forest) | E or Enter (tap on a phone) | P1: E · P2: Enter |
| Pause | P or Esc | |
| Sound on/off | N or the 🔊 button | |
| Restart / menu | R or Enter / M | |

On a phone, swipe.

**2 players is a race.** Both of you run the same fixed street (no junctions, set pieces or districts), side by side on a split screen, and each of you sees the other's runner. Step into your rival's lane beside them and you shove them across; if they've nowhere to go, they hit the side and stumble. Run into their back and you're blocked and lose speed. The last one still running wins.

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
- **Junctions.** Every few hundred metres you reach a junction, with a blue sign before it showing the open ways:
  - **T**: swipe left or right as you reach the corner. Run straight on and you hit the houses.
  - **L corner**: only one way is open. Swipe the other way and you just change lanes (or hit the side), then the wall.
  - **Crossroads**: turn left, turn right, or keep running straight on.

  Swipe toward an open way as you reach the corner; a swipe up to half a second early still counts as the turn. You lean into the corner and the camera swings round with you, and the turn is quicker the faster you're running.

  Some junctions have something going on:
  - **Trotro coming across** (crossroads): it's too long to dodge, so take a turn.
  - **Okada crossing** (crossroads): change lanes.
  - **Traffic warden** (crossroads): his round sign shows the way to go. Follow it for +100; go another way and he blows the whistle (the boys are on you).
  - **Kayayo** (before a T or L corner): a head porter with a big basin crosses your lane. Step around her.
  - **Funeral procession** (crossroads): mourners in red and black and dancing pallbearers with the coffin cross the road. Find a gap or take a turn.

  A swipe well before the corner is still a lane change. With boost or flight on, you take the corner on your own (straight on at a crossroads).
- **Hawkers.** A hawker waits at the roadside with a pan of goods on her head, then steps into your lane calling out her wares. Swipe round her: running or jumping into her is a stumble, and swiping into her from the side is too.
- **Traffic.** Parked trotros block lanes, and a trotro is too tall to jump: get onto the roofs by a ramp, then hop from roof to roof. The faster you run, the more of the gaps between them are real jumps, and the wider they get. Oncoming trotros and okadas drive at you: change lanes to dodge them. The jump (about 1.3 m) clears barriers, bins and tyres, not vehicles.
- **Side of the street.** Swipe again while you're already in the edge lane and you hit the side: a stumble.
- **Pure water.** Pick up packs of pure water (up to 3) and throw one back when the boys are on you: they slip, fall back, and the heat is off (+50).
- **Set pieces.** Every few hundred metres the street changes:
  - **Waterslide**: run up a hill, then surf a storm drain down the other side as it bends left and right. Dodge the floating crates; the coins show the free lane.
  - **Open gutter**: jump just before it to grab the zipline handle and ride across. Miss it and you're in the gutter.
  - **Balcony**: a wooden walkway along the house fronts on one side, above the street. Get up by the plank ramp in the edge lane, or from a parked trotro's roof: swipe outward to cross the plank. Up there:
    - old cracked planks snap if you land on them: jump them;
    - slide under the washing, and jump the coal pot and the sleeping dog;
    - an auntie throws a bucket of water out of her door: slide under it;
    - a child holds out a hand for a high five (+10 cedis);
    - there's a hidden stash (+50 cedis) and a power-up near the end.
    Swipe inward to drop back down to the street at any time.
  - **Rooftop shortcut**: a row of houses along one side lane, with a ramp up. It's optional: stay on the street if you like. Up top there are more cedis, and if you make it to the end on the roofs you get +250 and lose the chasers. Miss a gap (or step into the wall from the street) and you're bounced back onto the street with a stumble.
  - **The dark forest** (after 500 m): the boys stop at the edge and won't follow you in. Inside it's dark, you find a catapult, and mmoatia (forest imps from Akan folklore) run at you: shoot them or jump them. At the end the Sasabonsam hangs from the trees and stamps at your lane (watch for the red ring). Hit it 12 times and it flees. Get hurt twice in a row in the forest and you're done.
- **Loading.** Model textures are WebP at most 512×512 (1024 for the runner), and the runner's face images are WebP, so a first visit downloads about half as much. A loading screen rotates through street locations and gameplay tips with a progress bar while the runner, obstacles, scenery and face textures load; play buttons stay unavailable until the initial street is ready. When loading finishes, click anywhere on the menu to start, or choose 2 players, Shop or Settings. After the first visit assets are kept on the device by a service worker (`sw.js`), so the game starts much faster next time; updated models show up one visit later. Phones render at a 1.5× pixel ratio instead of 2× for smoother frames.
- **Shop.** The cedis you pick up are kept between runs (in this browser). Spend them in the Shop on the menu: a kente shirt, a football jersey, a fugu smock, and sunset or ocean colours for the paraglider. What you wear is remembered.
- **Districts.** Every 700 to 1000 m the street changes for about 230 m: a **market street** (stalls under umbrellas on both kerbs, and more hawkers), the **beach road** (sand, sea and coconut palms on the left), **harmattan** haze, or **evening** (dusk light, the street lamps come on). No junctions or set pieces happen inside one.
- **Sound.** A talking-drum beat (with a bell and a shaker) that speeds up as you do, sounds for coins, jumps, stumbles, splashes and the catapult, the warden's whistle, the Sasabonsam's growl, wind under the paraglider, and street calls (trotro mates, hawkers) spoken by the browser's voice. All made in code (`sound.js`); nothing to download. In **⚙ Settings** (on the start menu and the pause menu) you can turn the music and the sound effects on or off separately; your choice is remembered. N or 🔊 still mutes everything at once.
- **Power-ups.** Magnet, boost and flight: you go up under a kente-striped paraglider, hands on the brakes.

## The runner

The runner is Dankwa's character: `me/character.glb`, with the face images in `me/` and the face and clothing helpers `me/smile_face.js` and `me/wear.js`. If `me/character.glb` is missing, the game falls back to `models/person.glb`. Clips used: `Sprint`, `RunJump`, `Slide`, `Stumble`, `Crash`, `Fly` (the zipline), `Glide` (the paraglider), `Throw`, `Shoot` and `MenuIdle`. The chasers and the hawkers are copies of the same rig with plain faces.

![Scan to Play](qr_code.png)

