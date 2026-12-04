import { createHash, randomBytes } from 'node:crypto';
import { Context, db, Handler, Logger, NotFoundError, qqAvatarSource, schoolAvatar, StorageModel, UserModel } from 'hydrooj';
import { listAvatarWebp, MAX_UPLOADED_AVATAR_BYTES, printAvatarImage, qqAvatarMime, readAvatarBytes } from './account-avatar';
import { downloadImage } from './download-avatar';

const day = 24 * 60 * 60 * 1000;
const retryDelay = 60 * 60 * 1000;
const log = new Logger('qq-avatar');
interface CacheEntry {
    _id: number;
    source: string;
    pending: boolean;
    availableAt: Date;
    checkAfter: Date;
    lease?: string;
    lastSuccess?: Date;
    photo?: {
        source: string;
        path: string;
        digest: string;
        mime?: string;
        thumb96Webp?: string;
        print160?: { base64: string, mime: string };
    };
}
declare module 'hydrooj' {
    interface Collections {
        'user.qqAvatarCache': CacheEntry;
    }
}
const entries = db.collection('user.qqAvatarCache');
const visited = new Map<number, { key: string, until: number }>();

// Registration and visits by the account owner share one job per avatar source.
export async function queueOwnAvatar(account: Parameters<typeof qqAvatarSource>[0]) {
    const source = qqAvatarSource(account);
    if (!source) return;
    const { uid, key } = source;
    const now = new Date();
    const recent = visited.get(uid);
    if (recent?.key === key && recent.until > +now) return;
    if (visited.size >= 8192) visited.delete(visited.keys().next().value);
    visited.set(uid, { key, until: +now + 30000 });
    try {
        const old = await entries.findOne({ _id: uid }, { projection: { source: 1, pending: 1, checkAfter: 1 } });
        const job = { source: key, pending: true, availableAt: now, checkAfter: now };
        if (!old) {
            try {
                await entries.insertOne({ _id: uid, ...job });
            } catch (error) {
                if (error.code !== 11000) throw error;
            }
        } else if (old.source !== key || (!old.pending && +old.checkAfter <= +now)) {
            await entries.updateOne({ _id: uid, source: old.source, pending: old.pending, checkAfter: old.checkAfter },
                { $set: job, $unset: { lease: '' } });
        } else if (!old.pending) {
            visited.set(uid, { key, until: +old.checkAfter });
        }
    } catch (error) {
        visited.delete(uid);
        throw error;
    }
}

export async function readQqAvatar(uid: number, key: string) {
    const entry = await entries.findOne({ _id: uid, 'photo.source': key }, { projection: { 'photo.path': 1, 'photo.mime': 1 } });
    if (!entry?.photo) return null;
    const bytes = await readAvatarBytes(await StorageModel.get(entry.photo.path), 5000, MAX_UPLOADED_AVATAR_BYTES);
    return { bytes, mime: entry.photo.mime || 'image/png' };
}

const printing = new Map<string, Promise<{ bytes: Buffer, mime: string }>>();

async function generatePrintAvatar(uid: number, photo: NonNullable<CacheEntry['photo']>) {
    const bytes = await readAvatarBytes(await StorageModel.get(photo.path), 5000, MAX_UPLOADED_AVATAR_BYTES);
    if (createHash('sha256').update(bytes).digest('hex') !== photo.digest) throw new Error('Avatar digest mismatch');
    const image = await printAvatarImage(bytes);
    await entries.updateOne({ _id: uid, 'photo.source': photo.source, 'photo.digest': photo.digest, 'photo.path': photo.path },
        { $set: { 'photo.print160': { base64: image.bytes.toString('base64'), mime: image.mime } } });
    return image;
}

async function printFromPhoto(uid: number, photo: NonNullable<CacheEntry['photo']>) {
    if (photo.print160) {
        return { bytes: Buffer.from(photo.print160.base64, 'base64'), mime: photo.print160.mime };
    }
    const version = `${uid}:${photo.source}:${photo.digest}`;
    if (!printing.has(version)) {
        printing.set(version, generatePrintAvatar(uid, photo).finally(() => printing.delete(version)));
    }
    return printing.get(version);
}

export async function readQqPrintAvatar(uid: number, key: string) {
    const entry = await entries.findOne({ _id: uid, 'photo.source': key }, { projection: { photo: 1 } });
    return entry?.photo ? printFromPhoto(uid, entry.photo) : null;
}

const thumbnailUrl = (uid: number, key: string, digest: string, size = 'thumb96') =>
    `/account-avatar/${uid}/${key}/${size}/${digest}`;

export async function listAvatarUrls(accounts: Parameters<typeof qqAvatarSource>[0][]) {
    const sources = new Map<number, string>();
    for (const account of accounts) {
        const source = account && qqAvatarSource(account);
        if (source) sources.set(source.uid, source.key);
    }
    const urls = new Map<number, string>();
    if (!sources.size) return urls;
    const photos = await entries.find({ _id: { $in: [...sources.keys()] } })
        .project({ 'photo.source': 1, 'photo.digest': 1 }).toArray();
    for (const { _id, photo } of photos) {
        if (photo?.digest && photo.source === sources.get(_id)) urls.set(_id, thumbnailUrl(_id, photo.source, photo.digest));
    }
    return urls;
}

const generating = new Map<string, Promise<Buffer>>();

async function generateThumbnail(uid: number, photo: NonNullable<CacheEntry['photo']>) {
    const bytes = await readAvatarBytes(await StorageModel.get(photo.path), 5000, MAX_UPLOADED_AVATAR_BYTES);
    if (createHash('sha256').update(bytes).digest('hex') !== photo.digest) throw new Error('Avatar digest mismatch');
    const thumbnail = await listAvatarWebp(bytes);
    await entries.updateOne({ _id: uid, 'photo.source': photo.source, 'photo.digest': photo.digest, 'photo.path': photo.path },
        { $set: { 'photo.thumb96Webp': thumbnail.toString('base64') } });
    return thumbnail;
}

class AvatarThumbnailHandler extends Handler {
    noCheckPermView = true;

    async get() {
        const { uid, image, digest, size } = this.request.params;
        if (!/^[1-9]\d*$/.test(uid) || !Number.isSafeInteger(+uid) || !/^[a-f0-9]{24}$/.test(image)
            || !/^[a-f0-9]{64}$/.test(digest) || !['thumb96', 'print160'].includes(size)) throw new NotFoundError();
        const entry = await entries.findOne({ _id: +uid, 'photo.source': image }, { projection: { photo: 1 } });
        this.response.addHeader('X-Content-Type-Options', 'nosniff');
        if (!entry?.photo || entry.photo.digest !== digest) {
            this.response.addHeader('Cache-Control', 'no-store');
            this.response.redirect = entry?.photo ? thumbnailUrl(+uid, image, entry.photo.digest, size) : schoolAvatar;
            return;
        }
        const photo = entry.photo;
        const etag = `"${size}-${digest}"`;
        this.response.type = size === 'print160' ? photo.print160?.mime || 'image/jpeg' : 'image/webp';
        const tags = String(this.request.headers['if-none-match'] || '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
        if (tags.includes(etag) || tags.includes('*')) {
            this.response.status = 304;
            this.response.body = Buffer.alloc(0);
        } else if (size === 'print160') {
            const printed = await printFromPhoto(+uid, photo);
            this.response.type = printed.mime;
            this.response.body = printed.bytes;
        } else if (photo.thumb96Webp) this.response.body = Buffer.from(photo.thumb96Webp, 'base64');
        else {
            const url = thumbnailUrl(+uid, image, digest);
            if (!generating.has(url)) generating.set(url, generateThumbnail(+uid, photo).finally(() => generating.delete(url)));
            this.response.body = await generating.get(url);
        }
        this.response.addHeader('Cache-Control', 'public, max-age=2592000, immutable');
        this.response.addHeader('ETag', etag);
    }
}

async function refreshOne() {
    const now = new Date();
    const lease = randomBytes(12).toString('hex');
    const job = await entries.findOneAndUpdate({ pending: true, availableAt: { $lte: now } },
        { $set: { lease, availableAt: new Date(+now + 120000) } },
        { sort: { availableAt: 1, _id: 1 }, returnDocument: 'after' });
    if (!job) return;
    const claim = { _id: job._id, source: job.source, lease };
    try {
        const user = await UserModel.coll.findOne({ _id: job._id }, { projection: { avatar: 1, mail: 1 } });
        const current = user && qqAvatarSource(user);
        if (!current || current.key !== job.source) {
            await entries.updateOne(claim, { $set: { pending: false }, $unset: { lease: '' } });
            return;
        }
        const bytes = await downloadImage(`https://q1.qlogo.cn/g?b=qq&nk=${current.qq}&s=0`, AbortSignal.timeout(5000), MAX_UPLOADED_AVATAR_BYTES);
        const mime = await qqAvatarMime(bytes);
        const digest = createHash('sha256').update(bytes).digest('hex');
        let photo = job.photo;
        const changed = photo?.digest !== digest || photo.source !== current.key;
        if (changed) {
            const path = `avatar-cache/${job._id}/${lease}`;
            await StorageModel.put(path, bytes, job._id);
            photo = { source: current.key, path, digest, mime };
        }
        const done = new Date();
        const result = await entries.updateOne(claim, {
            $set: { pending: false, lastSuccess: done, checkAfter: new Date(+done + day), ...(changed ? { photo } : {}) }, $unset: { lease: '' },
        });
        if (changed) {
            const unused = result.matchedCount ? job.photo?.path : photo.path;
            if (unused) await StorageModel.del([unused]);
        }
    } catch {
        // Retain the last good image. Only a subsequent visit after the backoff may retry.
        await entries.updateOne(claim, { $set: { pending: false, checkAfter: new Date(Date.now() + retryDelay) }, $unset: { lease: '' } });
    }
}

class AccountAvatarHandler extends Handler {
    noCheckPermView = true;

    async get() {
        const { uid, image } = this.request.params;
        if (!/^[1-9]\d*$/.test(uid) || !Number.isSafeInteger(+uid) || !/^[a-f0-9]{24}$/.test(image)) throw new NotFoundError();
        const photo = await readQqAvatar(+uid, image);
        this.response.addHeader('X-Content-Type-Options', 'nosniff');
        if (photo) {
            this.response.addHeader('Cache-Control', 'public, max-age=300');
            this.response.type = photo.mime;
            this.response.body = photo.bytes;
        } else {
            this.response.addHeader('Cache-Control', 'no-store');
            this.response.redirect = schoolAvatar;
        }
    }
}

export function installQqAvatarCache(ctx: Context) {
    ctx.Route('account_qq_avatar', '/account-avatar/:uid/:image', AccountAvatarHandler);
    ctx.Route('account_avatar_thumbnail', '/account-avatar/:uid/:image/:size/:digest', AvatarThumbnailHandler);
    ctx.on('handler/after/DomainRank#get', async (handler) => {
        const { mainRows, viewerRow } = handler.response.body;
        const rows = viewerRow ? [...mainRows, viewerRow] : mainRows;
        const urls = await listAvatarUrls(rows.map((row) => row.user));
        for (const row of rows) row.avatarThumbnail = urls.get(row.uid);
    });
    ctx.on('student/imported', queueOwnAvatar);
    const queueSessionAvatar = async (handler: Handler) => {
        // Registration installs the new user in HydroContext after the handler has been initialized.
        const user = handler.context.HydroContext.user;
        if (!user?._id || handler.session?.uid !== user._id) return;
        try {
            await queueOwnAvatar(user);
        } catch {
            log.warn('头像刷新暂时无法排队');
        }
    };
    ctx.on('handler/after/UserRegisterWithCode#post', queueSessionAvatar);
    ctx.on('handler/after', async (handler) => {
        const { request } = handler;
        if (request.method.toLowerCase() !== 'get' || request.json || !handler.response.template
            || !String(request.headers.accept || '').includes('text/html')) return;
        await queueSessionAvatar(handler);
    });
    ctx.on('app/started', async () => {
        await db.ensureIndexes(entries, { name: 'avatar_due', key: { pending: 1, availableAt: 1, _id: 1 } });
        let running = false;
        ctx.interval(async () => {
            if (running) return;
            running = true;
            try {
                await Promise.all([refreshOne(), refreshOne()]);
            } catch {
                log.warn('头像更新暂时无法处理');
            } finally {
                running = false;
            }
        }, 10000);
    });
}
