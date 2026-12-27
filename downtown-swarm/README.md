# Downtown Swarm

A 3D third-person shooter for phones that runs in the browser. Destroy three giant ant nests, then clear every ant. Buildings fall according to where their supports are hit; nothing is pre-recorded.

Five soldiers with their own special abilities, ten weapons, four touch control styles.

## Run it

It has no build step. Serve the repository folder and open `/downtown-swarm/`:

    python3 -m http.server 8000

It needs an internet connection the first time, for three.js r128 (from cdnjs) and two Google fonts.

On a phone, turn it sideways with the top pointing left. The game turns itself even if the screen stays upright; "Play sideways" in the pause menu switches that off.

On a computer: WASD to move, mouse to aim and fire, Shift to sprint, Space to jump, Q to swap, R to reload, F for the special ability, Z to zoom, Esc to pause.

## Files

| File | What is in it |
|---|---|
| `index.html` | Screens, buttons and styles |
| `ultra.js` | The Ultra picture: materials, textures made at load, reflections, glow |
| `models.js` | Soldiers, weapons, ants, nests, cars and street pieces, all made in code |
| `city.js` | Town layout and the collapse rules |
| `game.js` | Everything else: soldiers, weapons, ants, waves, camera, controls, sound |

There are no image, model or sound files. Tuning numbers are at the top of `game.js`.

When a phone is slow, the game lowers sharpness and effects in steps. It never lowers the number of ants. If Ultra fails, the next start uses a lighter picture; adding `#normal` to the address forces that.
