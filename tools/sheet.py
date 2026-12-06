#!/usr/bin/env python3
"""Contact sheet: python3 tools/sheet.py out.jpg cols img1.png img2.png ...
Each tile is labelled with its file stem."""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

out, cols, files = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
W, H = 640, 360
rows = (len(files) + cols - 1) // cols
sheet = Image.new('RGB', (cols * W, rows * H), (20, 20, 20))
d = ImageDraw.Draw(sheet)
for i, f in enumerate(files):
    im = Image.open(f).convert('RGB').resize((W, H))
    x, y = (i % cols) * W, (i // cols) * H
    sheet.paste(im, (x, y))
    d.rectangle([x, y, x + 8 * len(Path(f).stem) + 8, y + 18], fill=(0, 0, 0))
    d.text((x + 4, y + 3), Path(f).stem, fill=(255, 255, 0))
sheet.save(out, quality=85)
print(out)
