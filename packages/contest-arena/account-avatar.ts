import type { Readable } from 'node:stream';
import sharp from 'sharp';

export const MAX_AVATAR_BYTES = 512 * 1024;

/** Read only the account's dedicated uploaded avatar, never arbitrary local files. */
export function uploadedAvatarPath(value: unknown, uid: unknown) {
    if (typeof value !== 'string' || !Number.isSafeInteger(uid) || (uid as number) <= 0) return '';
    const match = /^url:\/file\/([1-9]\d*)\/\.avatar\.png$/.exec(value);
    return match?.[1] === String(uid) ? `user/${uid}/.avatar.png` : '';
}

export async function readAvatarBytes(stream: Readable, timeoutMs = 5000) {
    const timer = setTimeout(() => stream.destroy(new Error('Avatar timeout')), timeoutMs);
    const chunks: Buffer[] = [];
    let size = 0;
    try {
        for await (const chunk of stream) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > MAX_AVATAR_BYTES) throw new Error('Avatar too large');
            chunks.push(bytes);
        }
        return Buffer.concat(chunks);
    } finally {
        clearTimeout(timer);
        stream.destroy();
    }
}

/** Official Java clients can always decode the resulting PNG, including WebP/GIF inputs. */
export async function avatarPng(bytes: Buffer) {
    if (!bytes.length || bytes.length > MAX_AVATAR_BYTES) throw new Error('Invalid avatar size');
    const pipeline = sharp(bytes, { limitInputPixels: 4096 * 4096 });
    const meta = await pipeline.metadata();
    if (!['png', 'jpeg', 'webp', 'gif', 'heif'].includes(meta.format)
        || !meta.width || !meta.height || meta.width > 4096 || meta.height > 4096) throw new Error('Unsupported avatar image');
    return pipeline.rotate().resize(160, 160, { fit: 'cover', withoutEnlargement: true }).png().toBuffer();
}
