# Splits the two-diamond logo into its two pieces by mirror symmetry.
# Each diamond is mirror-symmetric about its own vertical axis; the half facing away
# from the other diamond is unobstructed, so it is mirrored onto the inner half,
# reconstructing the part hidden by the overlap. Run: python3 split_logo.py
import os
from PIL import Image
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', 'src', 'assets', 'icon-512.png')
OUT = os.path.join(HERE, '..', 'src', 'assets')
LEFT_AXIS = 176    # vertical symmetry axis of the purple diamond (px)
RIGHT_AXIS = 336   # vertical symmetry axis of the blue diamond (px)

src = np.array(Image.open(SRC).convert('RGBA'))
W = src.shape[1]

def build(axis, keep_left):
    out = np.zeros_like(src)
    for x in range(W):
        outer = x <= axis if keep_left else x >= axis
        sx = x if outer else 2 * axis - x
        if 0 <= sx < W:
            out[:, x] = src[:, sx]
    return out

Image.fromarray(build(LEFT_AXIS, True)).save(os.path.join(OUT, 'logo-part-left.png'))
Image.fromarray(build(RIGHT_AXIS, False)).save(os.path.join(OUT, 'logo-part-right.png'))
print('wrote logo-part-left.png, logo-part-right.png')
