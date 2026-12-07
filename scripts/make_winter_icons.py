"""
Build the browser-tab and home-screen icons from the WINTER artwork (December).

    python scripts/make_winter_icons.py   # December: Santa-hat icons
    python scripts/make_icons.py          # January: back to the plain icons

Source: assets/logo-source-winter.png, the owner's image-generated mark (ball in a Santa
hat tipped LEFT, Christmas lights along the trend line), on a flat near-white background.

Unlike the header logo, these icons cannot switch with the month: a favicon and a
home-screen icon are fixed files, and a phone keeps the icon it was given when "Add to
Home Screen" was tapped. So they are swapped by hand. Running make_icons.py restores the
plain set (it also rewrites the header pieces, which are unchanged by this script).

Writes the same four files as make_icons.py's ICON_TARGETS, with the same sizes, margins
and corner rules, except that the WHOLE mark (ball and hat) is what fills the canvas
fraction rather than the ball alone. At 78% that keeps the hat's tip and pompom inside
Android's 80% maskable safe zone.
"""

import os

from PIL import Image

import make_icons

ROOT = make_icons.ROOT
SOURCE = os.path.join(ROOT, "assets", "logo-source-winter.png")

# The whole mark (hat + ball) in assets/logo-source-winter.png, as (left, top, right,
# bottom), measured as the bounds of everything darker than the background, plus 2px.
MARK = (161, 141, 1039, 1072)


def main():
    src = Image.open(SOURCE).convert("RGB")
    # build_icon crops make_icons.BALL; point it at the winter mark instead.
    make_icons.BALL = MARK
    for path, size, frac, radius in make_icons.ICON_TARGETS:
        make_icons.build_icon(src, size, frac, radius).save(path, format="PNG", optimize=True)
        shape = f"rounded {radius:.0%}" if radius else "square"
        print(f"wrote {os.path.relpath(path, ROOT)} ({size}x{size}, mark {frac:.0%}, {shape})")


if __name__ == "__main__":
    main()
