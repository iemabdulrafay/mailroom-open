"""Draws the Mailroom app icon (indigo rounded square with a white envelope) as PNG and ICO."""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

out = Path(sys.argv[1] if len(sys.argv) > 1 else "build")
out.mkdir(parents=True, exist_ok=True)

S = 1024  # draw large, scale down for smooth edges
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=(79, 70, 229, 255))

# Envelope
w = 54
left, top, right, bottom = 232, 312, S - 232, S - 312
d.rounded_rectangle([left, top, right, bottom], radius=64, outline=(255, 255, 255, 255), width=w)
mid = (left + right) // 2
flap_y = (top + bottom) // 2 + 24
d.line([(left + 40, top + 50), (mid, flap_y), (right - 40, top + 50)], fill=(255, 255, 255, 255), width=w, joint="curve")
for x, y in [(left + 40, top + 50), (mid, flap_y), (right - 40, top + 50)]:
    d.ellipse([x - w // 2, y - w // 2, x + w // 2, y + w // 2], fill=(255, 255, 255, 255))

big = img.resize((512, 512), Image.LANCZOS)
big.save(out / "icon.png")
img.resize((256, 256), Image.LANCZOS).save(
    out / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
)
print("icon written to", out)
