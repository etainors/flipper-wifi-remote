// Draws a Flipper Zero screen frame: 128x64, 8 pages of 128 column bytes, LSB = top pixel, 1 = black.

export const WIDTH = 128, HEIGHT = 64;
const FG = [0, 0, 0], BG = [255, 130, 0];

export function pixel(frame, x, y) {
  return (frame[(y >> 3) * WIDTH + x] >> (y & 7)) & 1;
}

export class Screen {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.image = this.ctx.createImageData(WIDTH, HEIGHT);
    this.frame = null;
  }

  draw(frame) {
    this.frame = frame;
    const d = this.image.data;
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const c = pixel(frame, x, y) ? FG : BG, p = (y * WIDTH + x) * 4;
        d[p] = c[0]; d[p + 1] = c[1]; d[p + 2] = c[2]; d[p + 3] = 255;
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
  }

  /** PNG blob of the current frame, scaled up with sharp pixels. */
  toPng(scale = 4) {
    const c = document.createElement('canvas');
    c.width = WIDTH * scale; c.height = HEIGHT * scale;
    const x = c.getContext('2d');
    x.imageSmoothingEnabled = false;
    x.drawImage(this.canvas, 0, 0, c.width, c.height);
    return new Promise((resolve) => c.toBlob(resolve, 'image/png'));
  }
}
