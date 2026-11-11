import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { AppError } from '../http/errors.ts';

/** Avatars are stored as square WebP images this many pixels wide. */
export const AVATAR_SIZE = 384;

const READABLE_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif', 'tiff']);
const KEY_PATTERN = /^\d+-[0-9a-f]{24}\.webp$/;
const MAX_INPUT_PIXELS = 50_000_000;

const unreadable = () =>
  new AppError(415, 'unsupported_image', 'We couldn’t read that image. Try a JPG, PNG or WebP photo.');

/**
 * Stores profile pictures on local disk. Every upload is decoded and re-encoded, which
 * strips metadata (EXIF, GPS location) and neutralises files that only pretend to be images.
 * To use object storage (S3, R2, GCS), keep this interface and swap the file operations.
 */
export class AvatarStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  async process(input: Buffer): Promise<Buffer> {
    let format: string | undefined;
    try {
      format = (await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()).format;
    } catch {
      throw unreadable();
    }
    if (!format || !READABLE_FORMATS.has(format)) throw unreadable();
    try {
      return await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
        .rotate() // apply EXIF orientation before the metadata is dropped
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'centre' })
        .webp({ quality: 82 })
        .toBuffer();
    } catch {
      throw unreadable();
    }
  }

  async save(userId: number, image: Buffer): Promise<string> {
    const key = `${userId}-${randomBytes(12).toString('hex')}.webp`;
    const target = path.join(this.dir, key);
    const temp = path.join(this.dir, `.${key}.tmp`);
    await fs.promises.writeFile(temp, image, { mode: 0o644 });
    await fs.promises.rename(temp, target);
    return key;
  }

  async remove(key: string | null): Promise<void> {
    const file = key ? this.pathFor(key) : null;
    if (file) await fs.promises.rm(file, { force: true });
  }

  pathFor(key: string): string | null {
    return KEY_PATTERN.test(key) ? path.join(this.dir, key) : null;
  }
}
