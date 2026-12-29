# Downtown Swarm

A 3D third-person shooter for phones that runs in the browser. Six levels in a city, a desert and a forest: destroy nests and hives, hold out, guard someone, or bring down an alien carrier. Buildings fall according to where their supports are hit; nothing is pre-recorded.

Five soldiers with their own special abilities, a squad of four, thirteen weapons (sword, mace and spear among them), six vehicles, five difficulty levels, four touch control styles. Most guns unlock from weapon boxes; progress is kept in the browser.

## Run it

It has no build step. Serve the repository folder and open `/downtown-swarm/`:

    python3 -m http.server 8000

It needs an internet connection the first time, for three.js r128 (from cdnjs) and two Google fonts.

On a phone, turn it sideways with the top pointing left. The game turns itself even if the screen stays upright; "Play sideways" in the pause menu switches that off.

On a computer: WASD to move, mouse to aim and fire, Shift to sprint, Space to jump, Q to swap, R to reload, F for the special ability, E for vehicles, Z to zoom, Esc to pause.

## Files

| File | What is in it |
|---|---|
| `index.html` | Screens, buttons and styles |
| `ultra.js` | The Ultra picture: materials, textures made at load, reflections, glow |
| `models.js` | Soldiers, weapons, ants, nests, cars and street pieces, all made in code |
| `city.js` | Town layout and the collapse rules |
| `beasts.js` | Big enemies and vehicles, made in code |
| `game.js` | Soldiers, weapons, melee poses, ants, camera, controls |
| `world.js` | Desert and forest maps, and the light of each level |
| `foes.js` | How the big enemies, hives and carrier behave, and freezing |
| `folk.js` | Squad, civilians, voices, pick-ups |
| `rides.js` | Tank, SUV, truck, motorbike, helicopter, jet |
| `campaign.js` | Levels, goals, waves, bosses, difficulty |
| `start.js` | Starts the game |
| `stats.js` | Anonymous play tracking (PostHog), off until its `KEY` is filled in |
| `sounds.mp3`, `voices.mp3` | All sounds and voice lines, with their positions in the `.json` files. Sounds are made by script, voices are computer-made |

There are no image or model files. Tuning numbers are at the top of `game.js`.

When a phone is slow, the game lowers sharpness and effects in steps. It never lowers the number of ants. If Ultra fails, the next start uses a lighter picture; adding `#normal` to the address forces that.
