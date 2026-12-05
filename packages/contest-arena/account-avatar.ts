import type { Readable } from 'node:stream';
import sharp from 'sharp';

export const MAX_AVATAR_BYTES = 512 * 1024;
export const MAX_UPLOADED_AVATAR_BYTES = 8 * 1024 * 1024;

/** Read only the account's dedicated uploaded avatar, never arbitrary local files. */
export function uploadedAvatarPath(value: unknown, uid: unknown) {
    if (typeof value !== 'string' || !Number.isSafeInteger(uid) || (uid as number) <= 0) return '';
    const match = /^url:\/file\/([1-9]\d*)\/(\.avatar\.(?:png|jpg|jpeg))$/.exec(value);
    return match?.[1] === String(uid) ? `user/${uid}/${match[2]}` : '';
}

export async function readAvatarBytes(stream: Readable, timeoutMs = 5000, maxBytes = MAX_AVATAR_BYTES) {
    const timer = setTimeout(() => stream.destroy(new Error('Avatar timeout')), timeoutMs);
    const chunks: Buffer[] = [];
    let size = 0;
    try {
        for await (const chunk of stream) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > maxBytes) throw new Error('Avatar too large');
            chunks.push(bytes);
        }
        return Buffer.concat(chunks);
    } finally {
        clearTimeout(timer);
        stream.destroy();
    }
}

async function openAvatar(bytes: Buffer, maxBytes: number) {
    if (!bytes.length || bytes.length > maxBytes) throw new Error('Invalid avatar size');
    const pipeline = sharp(bytes, { limitInputPixels: 4096 * 4096 });
    const meta = await pipeline.metadata();
    if (!['png', 'jpeg', 'webp', 'gif', 'heif'].includes(meta.format)
        || !meta.width || !meta.height || meta.width > 4096 || meta.height > 4096) throw new Error('Unsupported avatar image');
    return { pipeline, format: meta.format, hasAlpha: meta.hasAlpha };
}

/** Keep Tencent's original encoded pixels and file size for web display. */
export async function qqAvatarMime(bytes: Buffer) {
    const { pipeline, format } = await openAvatar(bytes, MAX_UPLOADED_AVATAR_BYTES);
    if (format === 'heif') throw new Error('Unsupported QQ avatar image');
    await pipeline.resize(1, 1).raw().toBuffer();
    return `image/${format}`;
}

export async function listAvatarWebp(bytes: Buffer) {
    return sharp(bytes, { limitInputPixels: 4096 * 4096 }).rotate()
        .resize(96, 96, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
}

export async function printAvatarImage(bytes: Buffer) {
    const { pipeline, hasAlpha } = await openAvatar(bytes, MAX_UPLOADED_AVATAR_BYTES);
    pipeline.rotate().resize(160, 160, { fit: 'inside', withoutEnlargement: true });
    return hasAlpha
        ? { bytes: await pipeline.png({ palette: true }).toBuffer(), mime: 'image/png' }
        : { bytes: await pipeline.jpeg({ quality: 85 }).toBuffer(), mime: 'image/jpeg' };
}

export async function fullUploadedAvatar(bytes: Buffer) {
    const { pipeline, format } = await openAvatar(bytes, MAX_UPLOADED_AVATAR_BYTES);
    if (format === 'jpeg' || format === 'png') {
        await pipeline.resize(1, 1).raw().toBuffer();
        return { bytes, extension: format === 'jpeg' ? 'jpg' : 'png', mime: `image/${format}` };
    }
    return { bytes: await pipeline.rotate().png().toBuffer(), extension: 'png', mime: 'image/png' };
}

/** Official Java clients can always decode PNG, including thumbnails of WebP/GIF inputs. */
export async function avatarPng(bytes: Buffer, maxBytes = MAX_AVATAR_BYTES, fullSize = false) {
    const { pipeline } = await openAvatar(bytes, maxBytes);
    pipeline.rotate();
    if (!fullSize) pipeline.resize(160, 160, { fit: 'cover', withoutEnlargement: true });
    return pipeline.png().toBuffer();
}
