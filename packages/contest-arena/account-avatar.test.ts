/* eslint-disable no-await-in-loop -- Decode one fixture at a time to bound native image memory. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
const require = createRequire(import.meta.url);
require('@hydrooj/register');
const sharp = require('sharp');
const { avatarPng, MAX_AVATAR_BYTES, readAvatarBytes, uploadedAvatarPath }: typeof import('./account-avatar') = require('./account-avatar.ts');

test('uploaded avatars resolve only to the same account dedicated image', () => {
    assert.equal(uploadedAvatarPath('url:/file/1688/.avatar.png', 1688), 'user/1688/.avatar.png');
    for (const value of [
        'url:/file/1689/.avatar.png', 'url:/file/1688/private.txt', 'url:/file/1688/../.avatar.png',
        'url:/file/1688/%2eavatar.png', 'url:/file/1688/.avatar.png?target=private', 'url://localhost/file/1688/.avatar.png',
    ]) { assert.equal(uploadedAvatarPath(value, 1688), ''); }
    assert.equal(uploadedAvatarPath('url:/file/1688/.avatar.png', '1688'), '');
});

test('PNG, JPEG, WebP and GIF avatars become real square PNG images usable by Java', async () => {
    for (const format of ['png', 'jpeg', 'webp', 'gif']) {
        const original = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#2288dd' } }).toFormat(format).toBuffer();
        const bytes = await avatarPng(original);
        const meta = await sharp(bytes).metadata();
        assert.equal(meta.format, 'png'); assert.equal(meta.width, 160);
        assert.equal(meta.height, 160);
        const pixel = await sharp(bytes).removeAlpha().raw().toBuffer();
        assert(Math.abs(pixel[0] - 34) < 8 && Math.abs(pixel[1] - 136) < 8 && Math.abs(pixel[2] - 221) < 8);
    }
});

test('avatars reject non-raster, invalid, oversized and extreme-dimension input', async () => {
    for (const bytes of [Buffer.from('not an image'), Buffer.alloc(MAX_AVATAR_BYTES + 1),
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'),
        await sharp({ create: { width: 4097, height: 1, channels: 3, background: 'red' } }).png().toBuffer()]) {
        await assert.rejects(avatarPng(bytes));
    }
});

test('uploaded avatar streams are bounded, timed out and closed', async () => {
    assert.equal((await readAvatarBytes(Readable.from([Buffer.from('a'), Buffer.from('b')]))).toString(), 'ab');
    const oversized = Readable.from([Buffer.alloc(MAX_AVATAR_BYTES), Buffer.from('x')]);
    await assert.rejects(readAvatarBytes(oversized), /too large/); assert(oversized.destroyed);
    const stalled = new PassThrough();
    await assert.rejects(readAvatarBytes(stalled, 10), /timeout/); assert(stalled.destroyed);
});
