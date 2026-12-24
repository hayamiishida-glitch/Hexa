#!/usr/bin/env node
/**
 * Generates NSIS-compatible 24-bit Windows BMP (BITMAPINFOHEADER v3, no alpha)
 * installer graphics for Hexa Studio:
 *   - electron/installer/installerSidebar.bmp   (164x314)
 *   - electron/installer/uninstallerSidebar.bmp (164x314)
 *   - electron/installer/installerHeader.bmp    (150x57)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'electron', 'installer');

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function blendColor(bg, fg, alpha) {
  const a = Math.max(0, Math.min(1, alpha));
  return [
    lerp(bg[0], fg[0], a),
    lerp(bg[1], fg[1], a),
    lerp(bg[2], fg[2], a),
  ];
}

// Point-in-convex-polygon test (2D)
function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Evaluates whether normalized point (nx, ny) in [-1, 1] lies inside the
 * geometric Hexa hexagonal "H" emblem.
 */
function insideHexaEmblem(nx, ny) {
  // Regular pointy-top hexagon bounded roughly in [-0.866, 0.866] x [-1, 1]
  const W = 0.8660254;
  const H = 1.0;

  // Outer pointy hexagon boundary check
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  if (ax > W) return false;
  // Upper/lower sloped edges: y <= H - (0.5 * ax / W)
  const outerSlopeY = H - (0.5 * ax) / W;
  if (ay > outerSlopeY) return false;

  // Center cutout carving the two "H" pillars and crossbar
  const barHalfH = 0.145;
  const pillarGapHalfX = 0.235; // inner gap between left and right vertical bars
  const pillarOuterInsetX = 0.25; // horizontal margin from gap to hollow cutout

  // Center gap between top & bottom of the H crossbar
  if (ax < pillarGapHalfX && ay > barHalfH) {
    return false;
  }

  // Hollow trapezoid windows inside left and right pillars
  const winInnerX = pillarGapHalfX + pillarOuterInsetX; // 0.485
  const winOuterX = W - 0.19; // 0.676
  if (ax >= winInnerX && ax <= winOuterX) {
    const winSlopeY = outerSlopeY - 0.26;
    const winFloorY = 0.23;
    if (ay <= winSlopeY && ay >= winFloorY) {
      return false;
    }
  }

  return true;
}

// Crisp 5x7 pixel bitmap font for clean header/footer labels
const FONT_5X7 = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function drawText(pixels, width, height, text, centerX, topY, scale, color, letterSpacing = 2) {
  const chars = text.toUpperCase().split('');
  const charW = 5 * scale;
  const totalW = chars.length * charW + Math.max(0, chars.length - 1) * letterSpacing;
  let startX = Math.round(centerX - totalW / 2);

  for (const ch of chars) {
    const glyph = FONT_5X7[ch] || FONT_5X7[' '];
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== '1') continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = startX + gx * scale + sx;
            const py = topY + gy * scale + sy;
            if (px >= 0 && px < width && py >= 0 && py < height) {
              const idx = (py * width + px) * 3;
              pixels[idx] = color[0];
              pixels[idx + 1] = color[1];
              pixels[idx + 2] = color[2];
            }
          }
        }
      }
    }
    startX += charW + letterSpacing;
  }
}

function writeBmp24(filePath, width, height, rgbPixels) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelArraySize = rowStride * height;
  const headerSize = 14 + 40; // BITMAPFILEHEADER + BITMAPINFOHEADER
  const fileSize = headerSize + pixelArraySize;
  const buf = Buffer.alloc(fileSize, 0);

  // BITMAPFILEHEADER (14 bytes)
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(headerSize, 10);

  // BITMAPINFOHEADER (40 bytes — strict NSIS compatibility)
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive = bottom-up
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // 24 bpp
  buf.writeUInt32LE(0, 30); // BI_RGB (uncompressed)
  buf.writeUInt32LE(pixelArraySize, 34);
  buf.writeInt32LE(2835, 38); // 72 DPI
  buf.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y; // bottom-up rows
    const dstRow = headerSize + y * rowStride;
    for (let x = 0; x < width; x++) {
      const sIdx = (srcY * width + x) * 3;
      const dIdx = dstRow + x * 3;
      // BMP stores BGR
      buf[dIdx] = clampByte(rgbPixels[sIdx + 2]);
      buf[dIdx + 1] = clampByte(rgbPixels[sIdx + 1]);
      buf[dIdx + 2] = clampByte(rgbPixels[sIdx]);
    }
  }

  fs.writeFileSync(filePath, buf);
}

function renderSidebar(mode /* 'install' | 'uninstall' */) {
  const width = 164;
  const height = 314;
  const pixels = new Float32Array(width * height * 3);

  const cx = width / 2;
  const emblemCy = 104;
  const emblemR = 46;
  const accentPrimary = mode === 'uninstall' ? [224, 159, 62] : [0, 112, 255];
  const accentSecondary = mode === 'uninstall' ? [232, 110, 90] : [50, 168, 194];

  for (let y = 0; y < height; y++) {
    const vRatio = y / (height - 1);
    for (let x = 0; x < width; x++) {
      // Deep studio slate gradient
      let col = [
        lerp(13, 18, vRatio),
        lerp(16, 22, vRatio),
        lerp(23, 31, vRatio),
      ];

      // Subtle architectural grid lines
      if (y % 28 === 0 || x % 28 === 0) {
        col = blendColor(col, [38, 48, 66], 0.22);
      }

      // Soft glow behind Hexa emblem
      const dx = x - cx;
      const dy = y - emblemCy;
      const dist = Math.hypot(dx, dy);
      if (dist < 88) {
        const glow = Math.pow(1 - dist / 88, 2.2) * 0.26;
        col = blendColor(col, accentPrimary, glow);
      }

      // 4x4 SSAA anti-aliased Hexa logo
      let hits = 0;
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const px = x + (sx + 0.5) / 4;
          const py = y + (sy + 0.5) / 4;
          const nx = (px - cx) / emblemR;
          const ny = (py - emblemCy) / emblemR;
          if (insideHexaEmblem(nx, ny)) hits++;
        }
      }
      if (hits > 0) {
        const t = Math.max(0, Math.min(1, (y - (emblemCy - emblemR)) / (emblemR * 2)));
        const logoCol = [
          lerp(accentPrimary[0], accentSecondary[0], t * 0.45),
          lerp(accentPrimary[1], accentSecondary[1], t * 0.45),
          lerp(accentPrimary[2], accentSecondary[2], t * 0.45),
        ];
        col = blendColor(col, logoCol, hits / 16);
      }

      // Bottom decorative DAW level bars
      if (y >= 262 && y <= 274 && x >= 24 && x <= 140) {
        const localX = x - 24;
        if (localX % 6 < 4) {
          const barIdx = Math.floor(localX / 6);
          const barH = 3 + ((barIdx * 7 + 3) % 9);
          if (274 - y <= barH) {
            const barT = barIdx / 19;
            const barCol = [
              lerp(accentPrimary[0], accentSecondary[0], barT),
              lerp(accentPrimary[1], accentSecondary[1], barT),
              lerp(accentPrimary[2], accentSecondary[2], barT),
            ];
            col = blendColor(col, barCol, 0.72);
          }
        }
      }

      // Crisp 2px accent border on the right edge separating sidebar from page
      if (x >= width - 2) {
        const edgeCol = [
          lerp(accentPrimary[0], accentSecondary[0], vRatio),
          lerp(accentPrimary[1], accentSecondary[1], vRatio),
          lerp(accentPrimary[2], accentSecondary[2], vRatio),
        ];
        col = blendColor(col, edgeCol, 0.9);
      }

      const idx = (y * width + x) * 3;
      pixels[idx] = col[0];
      pixels[idx + 1] = col[1];
      pixels[idx + 2] = col[2];
    }
  }

  drawText(pixels, width, height, 'HEXA', cx, 174, 3, [240, 244, 250], 4);
  drawText(
    pixels,
    width,
    height,
    mode === 'uninstall' ? 'UNINSTALL' : 'STUDIO',
    cx,
    203,
    1,
    [138, 152, 174],
    2
  );
  drawText(
    pixels,
    width,
    height,
    mode === 'uninstall' ? 'CLEAN REMOVAL' : 'ASIO READY',
    cx,
    286,
    1,
    accentSecondary,
    1
  );

  // Guard against accidental unused helper warning
  void pointInPoly;
  return pixels;
}

function renderHeader() {
  const width = 150;
  const height = 57;
  const pixels = new Float32Array(width * height * 3);

  const logoCx = 122;
  const logoCy = 28;
  const logoR = 17;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Matches standard white NSIS MUI2 dialog header band cleanly
      let col = [255, 255, 255];

      // Subtle bottom hairline
      if (y === height - 1) {
        col = [226, 232, 240];
      }

      // 4x4 SSAA Hexa emblem on right
      let hits = 0;
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const px = x + (sx + 0.5) / 4;
          const py = y + (sy + 0.5) / 4;
          const nx = (px - logoCx) / logoR;
          const ny = (py - logoCy) / logoR;
          if (insideHexaEmblem(nx, ny)) hits++;
        }
      }
      if (hits > 0) {
        col = blendColor(col, [0, 102, 255], hits / 16);
      }

      const idx = (y * width + x) * 3;
      pixels[idx] = col[0];
      pixels[idx + 1] = col[1];
      pixels[idx + 2] = col[2];
    }
  }

  drawText(pixels, width, height, 'HEXA', 54, 18, 2, [20, 26, 36], 2);
  drawText(pixels, width, height, 'AUDIO ENGINE', 54, 37, 1, [92, 106, 128], 1);

  return pixels;
}

fs.mkdirSync(outDir, { recursive: true });

writeBmp24(path.join(outDir, 'installerSidebar.bmp'), 164, 314, renderSidebar('install'));
writeBmp24(path.join(outDir, 'uninstallerSidebar.bmp'), 164, 314, renderSidebar('uninstall'));
writeBmp24(path.join(outDir, 'installerHeader.bmp'), 150, 57, renderHeader());

console.log('[generate-installer-assets] Generated 24-bit NSIS BMP graphics in electron/installer/');
