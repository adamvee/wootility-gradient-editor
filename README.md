# Wootility Mod: Gradient Tools

A Violentmonkey userscript for [Wootility](https://wootility.io) that adds a live gradient editor for Wooting
keyboards (built and tested on a Wooting 80HE).

## What it adds

**RGB Settings → Gradient card**
- Multi-stop gradients for the keys and the Light Indicator, shown live on Wootility's own keyboard preview
- Linear (angle slider, dial, number box, 45° rotate, draw the direction on the keyboard) or radial (centre boxes or click the keyboard)
- Smooth (OKLab) blending, so midpoints keep their brightness instead of going muddy
- Stops: click the bar to add, drag or ←/→ (Shift ×10) to move, double-click for Wootility's colour picker, Delete/Backspace to remove, Esc or a click elsewhere to deselect
- A stop's colour can be typed as hex or as R, G and B; switching RGB / HEX in its colour picker switches the stop's boxes too (starts from Wootility's own setting)
- Space evenly and Reverse
- Sync the Light Indicator to the key gradient
- Presets (six starters included) with save, rename and delete
- Every change is one step in Wootility's own Undo/Redo; nothing reaches the keyboard until **Save to Keyboard**

## Install

1. Install [Violentmonkey](https://violentmonkey.github.io/).
2. Open `wootility-match-gradient.user.js` in Violentmonkey (drag it onto the dashboard, or *New script* and paste).
3. Reload wootility.io.
