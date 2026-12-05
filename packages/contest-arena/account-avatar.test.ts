/* eslint-disable no-await-in-loop -- Decode one fixture at a time to bound native image memory. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
const require = createRequire(import.meta.url);
require('@hydrooj/register');
const sharp = require('sharp');
const {
    avatarPng, listAvatarWebp, MAX_AVATAR_BYTES, printAvatarImage, qqAvatarMime, readAvatarBytes, uploadedAvatarPath,
}: typeof import('./account-avatar') = require('./account-avatar.ts');

test('list avatars fit 96 pixels and preserve the original aspect ratio', async () => {
    const original = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#65a' } }).jpeg().toBuffer();
    const meta = await sharp(await listAvatarWebp(original)).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 96, 48]);
});

test('print avatars keep the aspect ratio and transparency in compact raster images', async () => {
    const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#26a' } }).jpeg().toBuffer();
    const printed = await printAvatarImage(jpeg);
    const opaque = await sharp(printed.bytes).metadata();
    assert.equal(printed.mime, 'image/jpeg');
    assert.deepEqual([opaque.width, opaque.height], [160, 120]);
    const png = await sharp({ create: { width: 40, height: 60, channels: 4, background: '#26a8' } }).png().toBuffer();
    const transparent = await printAvatarImage(png);
    const alpha = await sharp(transparent.bytes).metadata();
    assert.equal(transparent.mime, 'image/png');
    assert.deepEqual([alpha.width, alpha.height, alpha.hasAlpha], [40, 60, true]);
});

test('uploaded avatars resolve only to the same account dedicated image', () => {
    assert.equal(uploadedAvatarPath('url:/file/1688/.avatar.png', 1688), 'user/1688/.avatar.png');
    assert.equal(uploadedAvatarPath('url:/file/1688/.avatar.jpg', 1688), 'user/1688/.avatar.jpg');
    assert.equal(uploadedAvatarPath('url:/file/1689/.avatar.jpg', 1688), '');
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

test('full-size avatar conversion preserves original dimensions and optional thumbnails stay small', async () => {
    const original = await sharp({ create: { width: 568, height: 568, channels: 3, background: '#226688' } }).webp().toBuffer();
    assert.equal(await qqAvatarMime(original), 'image/webp');
    const portrait = await sharp(await avatarPng(original, MAX_AVATAR_BYTES, true)).metadata();
    const thumbnail = await sharp(await avatarPng(original)).metadata();
    assert.deepEqual([portrait.width, portrait.height], [568, 568]);
    assert.deepEqual([thumbnail.width, thumbnail.height], [160, 160]);
    await assert.rejects(qqAvatarMime(Buffer.from('invalid image')));
});

test('uploaded avatar streams are bounded, timed out and closed', async () => {
    assert.equal((await readAvatarBytes(Readable.from([Buffer.from('a'), Buffer.from('b')]))).toString(), 'ab');
    const oversized = Readable.from([Buffer.alloc(MAX_AVATAR_BYTES), Buffer.from('x')]);
    await assert.rejects(readAvatarBytes(oversized), /too large/); assert(oversized.destroyed);
    const stalled = new PassThrough();
    await assert.rejects(readAvatarBytes(stalled, 10), /timeout/); assert(stalled.destroyed);
});
