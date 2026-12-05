/* eslint-disable no-await-in-loop -- Bound image downloads and preserve deterministic archive order. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { avatar, ContestModel, ProblemModel, qqAvatarSource, RecordModel, SettingModel, StorageModel, UserModel, Zip } from 'hydrooj';
import { avatarPng, fullUploadedAvatar, MAX_AVATAR_BYTES, MAX_UPLOADED_AVATAR_BYTES, readAvatarBytes, uploadedAvatarPath } from './account-avatar';
import { icpcClientAdapter } from './client-compat';
import { downloadImage } from './download-avatar';
import { readQqAvatar, readQqPrintAvatar } from './qq-avatar-cache';
import type { ResolverScope } from './resolver';
import { buildResolverData, isResolverParticipant, resolverTeamId, resolverWindowsBootstrap, resolverWindowsLauncher } from './resolver';
import { avatarImage } from './scoreboard';
import { finalizedSnapshot } from './scoring';

interface Image {
    bytes: Buffer;
    extension: string;
    mime: string;
}
const imageCache = new Map<string, { image: Image, expires: number }>();

export async function accountImage(udoc: any, fallback: Image, fullSize = false) {
    try {
        const qq = udoc && qqAvatarSource(udoc);
        if (qq) {
            const photo = await (fullSize ? readQqAvatar(qq.uid, qq.key) : readQqPrintAvatar(qq.uid, qq.key));
            if (!photo) return { image: fallback, fallback: true };
            if (['image/jpeg', 'image/png'].includes(photo.mime)) {
                return { image: { ...photo, extension: photo.mime === 'image/png' ? 'png' : 'jpg' }, fallback: false };
            }
            const bytes = await avatarPng(photo.bytes, MAX_UPLOADED_AVATAR_BYTES, fullSize);
            return { image: { bytes, extension: 'png', mime: 'image/png' }, fallback: false };
        }
        const localPath = uploadedAvatarPath(udoc?.avatar, udoc?._id);
        const source = avatarImage(udoc ? avatar(udoc, 160) : '', udoc?.avatar?.startsWith('gravatar:'));
        const meta = localPath ? await StorageModel.getMeta(localPath) : null;
        const maxBytes = localPath ? MAX_UPLOADED_AVATAR_BYTES : MAX_AVATAR_BYTES;
        if (localPath && (!meta || !meta.size || meta.size > maxBytes)) throw new Error('Invalid uploaded avatar');
        if (!localPath && !source.startsWith('https://')) return { image: fallback, fallback: true };
        const key = localPath ? `storage:${localPath}:${meta?.etag}:${meta?.lastModified}:${fullSize}` : source;
        const cached = imageCache.get(key);
        if (cached && cached.expires > Date.now()) return { image: cached.image, fallback: false };
        const bytes = localPath
            ? await readAvatarBytes(await StorageModel.get(localPath), 5000, maxBytes)
            : await downloadImage(source, AbortSignal.timeout(5000));
        const image = localPath && fullSize ? await fullUploadedAvatar(bytes)
            : { bytes: await avatarPng(bytes, maxBytes), extension: 'png', mime: 'image/png' };
        if (image.bytes.length <= MAX_AVATAR_BYTES) {
            if (imageCache.size >= 256) imageCache.delete(imageCache.keys().next().value);
            imageCache.set(key, { image, expires: Date.now() + 3600000 });
        }
        return { image, fallback: false };
    } catch {
        return { image: fallback, fallback: true };
    }
}

export async function accountImages(rows: { uid: number }[], users: Record<number, any>, fullSize = false) {
    const fallback: Image = { bytes: readFileSync(join(__dirname, 'frontend', 'hgnu-logo.png')), extension: 'png', mime: 'image/png' };
    const images = new Map<number, Image>();
    let cursor = 0;
    let fallbackCount = 0;
    await Promise.all(Array.from({ length: Math.min(6, rows.length) }, async () => {
        while (cursor < rows.length) {
            const { uid } = rows[cursor++];
            const result = await accountImage(users[uid], fallback, fullSize);
            if (result.fallback) fallbackCount++;
            images.set(uid, result.image);
        }
    }));
    return { images, fallback, fallbackCount };
}

export async function createResolverPackage(tdoc: any, freezeMinutes?: string | number, scope: ResolverScope = 'official') {
    const statuses = await ContestModel.getMultiStatus(tdoc.domainId, {
        docId: tdoc.docId,
        registrationCancelled: { $in: [true, false, null] },
    }).toArray();
    const records = await RecordModel.getMulti(tdoc.domainId, { contest: tdoc.docId })
        .project({ _id: 1, uid: 1, pid: 1, status: 1, submittedAt: 1 })
        .toArray();
    if (!finalizedSnapshot(tdoc, statuses, records, scope === 'all' ? 'all' : 'ranked')) {
        throw new Error('所选范围内的评测记录与比赛日志尚未同步，请评测完成后再导出');
    }
    const participants = statuses.filter((row) => isResolverParticipant(row, scope));
    const ids = [...new Set(participants.flatMap((row) => [row.uid, ...(row.members || [])]))];
    const [users, problems] = await Promise.all([
        UserModel.getListForRender(tdoc.domainId, ids, false),
        ProblemModel.getList(tdoc.domainId, tdoc.pids, true, true, ProblemModel.PROJECTION_CONTEST_DETAIL),
    ]);
    const data = buildResolverData(tdoc, statuses, users, problems, SettingModel.langs, { freezeMinutes, scope });
    const { images, fallback, fallbackCount } = await accountImages(data.rows, users, true);
    const teamImages = new Map([...images].map(([uid, image]) => [resolverTeamId(uid), image]));
    const files = new Map<string, Buffer>([['contest/logo.png', fallback.bytes]]);
    files.set('hgnu-onsite.jar', icpcClientAdapter());
    for (const team of data.collections.teams) {
        const image = teamImages.get(team.id);
        const photo = `teams/${team.id}/photo.${image.extension}`;
        const logo = `organizations/${team.organization_id}/logo.${image.extension}`;
        const ref = (path: string) => [{ href: path, filename: path.split('/').at(-1), mime: image.mime }];
        team.photo = ref(photo);
        data.collections.organizations.find((item) => item.id === team.organization_id).logo = ref(logo);
        files.set(photo, image.bytes);
        files.set(logo, image.bytes);
    }
    const json = (path: string, value: any) => files.set(path, Buffer.from(`${JSON.stringify(value, null, 2)}\n`));
    json('api.json', {
        version: '2026-01',
        version_url: 'https://ccs-specs.icpc.io/2026-01/contest_api',
        provider: { name: 'HGNUOJ' },
    });
    json('contest.json', data.contest);
    json('state.json', data.state);
    for (const [key, value] of Object.entries(data.collections)) json(`${key}.json`, value);
    files.set('event-feed.ndjson', Buffer.from(`${data.events.map((event) => JSON.stringify(event)).join('\n')}\n`));
    files.set('start-resolver.cmd', Buffer.from(resolverWindowsLauncher));
    files.set('start-resolver.ps1', Buffer.from(resolverWindowsBootstrap));
    json('hgnuoj-export.json', {
        ...data.manifest,
        account_images: images.size - fallbackCount,
        fallback_images: fallbackCount,
    });
    files.set(
        '使用说明.txt',
        Buffer.from(
            [
                `${tdoc.title} — ICPC Tools Resolver 滚榜包`,
                '',
                '1. 下载 ICPC Tools Resolver 稳定版。Resolver 2.7 需要 64 位 Java 17 或更新版本；其他版本以工具实际要求为准。',
                '   官方下载：https://tools.icpc.global/resolver',
                '   Java 可以安装，也可以使用解压版；启动脚本会检查工具要求并选择兼容的版本。',
                '2. 将本 ZIP 完整解压到同一目录，例如 C:\\contest-data\\hgnu。',
                '3. Windows：将 Resolver 解压目录放在本包内（如 resolver-2.7.1470），然后双击 start-resolver.cmd。',
                '   不在本包内时，按提示输入 Resolver 解压目录（其中包含 lib 文件夹）。请保留 start-resolver.ps1。',
                '   也可运行：start-resolver.cmd "C:\\tools\\resolver"。脚本已为本次启动设置微软雅黑，支持中文。',
                '   多个 Java 共存时会跳过不兼容的版本；可用 -JavaHome "C:\\tools\\jdk-17" 指定 Java 目录。',
                '   解压版 JDK/JRE 可放在本包的 runtime 文件夹中（其中应包含 bin\\java.exe）。',
                '   请保留 hgnu-onsite.jar，用于显示中文奖项名称。',
                '   Linux/macOS：在本包目录运行：',
                '   java -javaagent:hgnu-onsite.jar -cp "/tools/resolver/lib/*" org.icpc.tools.resolver.Resolver . --speed 4',
                '   可设置 ICPC_FONT 为已安装的中文字体，例如 Noto Sans CJK SC 或 PingFang SC。',
                '4. 默认以 4 倍速度滚榜；可用 -Speed 2 或 -Speed 6 指定速度。',
                '   空格向前一步，b 向后一步，0 重开；+ 或上方向键加速，- 或下方向键减速，2 快速前进一步。',
                '',
                `回放封榜时刻（UTC）：${data.manifest.freeze_at}`,
                data.freeze.replay ? '原比赛未设置封榜，本包使用默认的赛后回放时长。' : '本包沿用原比赛的封榜时刻。',
                '导出及滚榜均不会修改 OJ 的封榜、评测结果或 RP；滚完后由管理员按需解封比赛。',
                scope === 'all' ? '完整滚榜包按成绩统一排名，打星选手姓名或队名前标有 ⭐。' : '正式参赛滚榜包只包含正式选手。',
                '金银铜牌按比赛配置分配给至少通过一题的正式选手。',
                data.manifest.best_female_count
                    ? `最佳女生奖配置 ${data.manifest.best_female_count} 名。按本场性别和正式排名评选，参评者须为至少通过一题的正式个人选手。名额边界并列时共同获奖。`
                    : '本场未开启最佳女生奖。',
                '每题最早通过的正式参赛者获得“最快解题奖”，按原提交时间确定；未通过的题目不产生该奖项。',
                '获奖者名次确定后显示独立颁奖页，展示头像、班级-姓名和所获奖项；同一人的多个奖项合并展示。',
                '头像已打包用于离线展示；获取失败的头像使用黄冈师范学院校徽。',
                '滚榜显示名采用“班级-姓名”；原 OJ 账号资料保持不变。',
                '系统错误、取消、忽略及格式错误判定不参与计分；编译错误不计罚时。',
                '判定时间为赛后快照的占位时间，不用于还原评测机实际处理过程。',
                '同分同罚时且最后通过分钟相同的选手并列；工具可能按姓名调整并列行的展示顺序。',
                'hgnuoj-export.json 包含导出时的完整/封榜成绩，供结果核对。',
            ].join('\r\n'),
        ),
    );
    const writer = new Zip.ZipWriter(new Zip.Uint8ArrayWriter());
    for (const [path, content] of files) await writer.add(path, new Zip.Uint8ArrayReader(content));
    return { bytes: Buffer.from(await writer.close()), manifest: data.manifest };
}
