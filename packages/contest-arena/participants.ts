/* eslint-disable no-await-in-loop -- Validate every selected identity before consuming the import token. */
import { randomBytes, timingSafeEqual } from 'crypto';
import { readFileSync } from 'fs';
import ExcelJS from 'exceljs';
import {
    AdmZip,
    avatar,
    ContestModel as contest,
    Context,
    db,
    DocumentModel,
    NotFoundError,
    ObjectId,
    PERM,
    PRIV,
    UserModel as user,
    ValidationError,
} from 'hydrooj';
import { ContestManagementBaseHandler } from 'hydrooj/src/handler/contest';
import {
    administrator,
    cancel,
    checkRuleChange,
    enable,
    enroll,
    ids,
    imports,
    refreshContestBindings,
    release,
} from './enrollment';
import { identityKey, modeWindow, ONSITE_RULE } from './mode-policy';
import {
    assignmentKey, groupRosterEntries, locationAssignments, ParticipantLocation, participantLocation,
    RosterEntry, rosterGender, RosterRegistration,
} from './seating';
import { installOnsiteSignup, pendingSignups, reviewSignup } from './signup';

const rankHeader = '是否正式参赛（Y/N）';
const rosterHeaders = ['班级', '姓名', '教室', '座位号', rankHeader, '性别', 'UID'];
const workbookMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function rosterWorkbook() {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('参赛者');
    sheet.addRow(rosterHeaders);
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = 'A1:G1';
    for (const [index, width] of [24, 26, 16, 14, 24, 11, 13].entries()) {
        sheet.getColumn(index + 1).width = width;
    }
    sheet.getCell('E1').note = 'Y 为正式参赛，N 为打星参赛，大小写均可。';
    sheet.getCell('F1').note = '填写男或女。留空保留本场已有值，新报名则为未填写。';
    sheet.getCell('G1').note = '选填。填写本站 UID 时按 UID 匹配，否则按班级和姓名匹配。';
    return { workbook, sheet };
}

function csrf(handler: any) {
    handler.session.arenaManageCsrf ||= randomBytes(24).toString('hex');
    return handler.session.arenaManageCsrf;
}

export async function participantPage(handler: any) {
    const { tdoc } = handler;
    const tsdocs = await contest.getMultiStatus(tdoc.domainId, { docId: tdoc.docId, attend: 1 }).toArray();
    const uids = [...new Set(tsdocs.flatMap((s) => [s.uid, ...(s.members || [])]))];
    const applications = await pendingSignups(tdoc, uids);
    const udict = await user.getListForRender(
        tdoc.domainId,
        [tdoc.owner, ...uids, ...applications.map((entry) => entry.uid)],
        handler.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO),
    );
    const onsite = tdoc.rule === ONSITE_RULE;
    const onsiteEnded = onsite && contest.isDone(tdoc);
    const rows = await Promise.all(
        tsdocs.map(async (s) => {
            const udoc: any = udict[s.uid] || {};
            const members = s.members?.length ? s.members : [s.uid];
            const labels = members.map((uid) => udict[uid]?.class).filter(Boolean);
            const isAdmin = (await Promise.all(members.map((uid) => user.getById(tdoc.domainId, uid)))).every((u) =>
                administrator(u, tdoc),
            );
            const restricted = onsite && !onsiteEnded && s.arenaMode !== 'released' && !isAdmin;
            return {
                uid: s.uid,
                uname: udoc.uname || String(s.uid),
                name: s.displayName || udoc.name || udoc.displayName || udoc.uname || String(s.uid),
                className: [...new Set(labels)].join(' / ') || '未填写班级',
                classroom: typeof s.classroom === 'string' ? s.classroom : '',
                seat: typeof s.seat === 'string' ? s.seat : '',
                participantGender: s.uid > 0 && !s.members?.length ? s.participantGender : undefined,
                avatar: avatar(udoc, 32),
                members: s.members?.length
                    ? s.members
                        .map((uid) => `${udict[uid]?.name || udict[uid]?.uname || uid} (${udict[uid]?.uname || uid})`)
                        .join('、')
                    : '',
                unrank: !!s.unrank,
                canResume:
                    s.endAt
                    && +s.endAt < +tdoc.endAt
                    && +tdoc.endAt > Date.now()
                    && (!tdoc.duration || !s.startAt || +s.startAt + tdoc.duration * 3600000 > Date.now()),
                restricted,
                canToggleMode: onsite && !onsiteEnded && !isAdmin,
                modeLabel: !onsite
                    ? ''
                    : onsiteEnded
                        ? '已自动解除'
                        : isAdmin
                            ? '管理员不受限'
                            : restricted
                                ? modeWindow(tdoc).active
                                    ? '参赛模式中'
                                    : '开赛前 20 分钟生效'
                                : '已解除',
            };
        }),
    );
    handler.response.body = {
        tdoc,
        udict,
        rows,
        onsite,
        onsiteEnded,
        applications: applications.map(({ uid, appliedAt }) => ({
            uid, appliedAt,
            uname: udict[uid]?.uname || String(uid),
            name: udict[uid]?.name || udict[uid]?.displayName || udict[uid]?.uname || String(uid),
            className: udict[uid]?.class || '未填写班级',
        })),
        participantExport: handler.url('arena_participants_api', { tid: tdoc.docId, query: { export: '1' } }),
        hasResumable: rows.some((row) => row.canResume),
        csrf: csrf(handler),
        participantApi: handler.url('arena_participants_api', { tid: tdoc.docId }),
        participantTemplate: handler.url('arena_participants_api', { tid: tdoc.docId, query: { template: '1' } }),
        participantJs: handler.url('arena_asset', { version: handler.args.arenaAssetVersion, file: 'participants.js' }),
        participantCss: handler.url('arena_asset', { version: handler.args.arenaAssetVersion, file: 'participants.css' }),
        page_name: 'contest_user',
    };
    handler.response.template = 'arena_participants.html';
    handler.response.pjax = null;
}

function scalar(cell: ExcelJS.Cell) {
    const value = cell.value;
    if (value === null || value === undefined) return '';
    if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
    if (typeof value === 'object' && 'richText' in value) {
        return value.richText
            .map((part) => part.text)
            .join('')
            .trim();
    }
    throw new Error('请填写文本、数字或粘贴为值，不支持公式');
}

async function readRoster(buffer: Buffer) {
    if (!buffer.length || buffer.length > 4 * 1024 * 1024) throw new ValidationError('Excel 文件不能超过 4 MiB');
    try {
        const entries = new AdmZip(buffer).getEntries();
        if (entries.length > 5000 || entries.reduce((sum, entry) => sum + entry.header.size, 0) > 32 * 1024 * 1024) { throw new Error(); }
    } catch {
        throw new ValidationError('Excel 文件无效或内容过大，请使用模板重新保存为 .xlsx');
    }
    const workbook = new ExcelJS.Workbook();
    try {
        await workbook.xlsx.load(buffer as any);
    } catch {
        throw new ValidationError('无法读取 Excel，请保存为 .xlsx 格式');
    }
    const sheet = workbook.worksheets[0];
    let validHeader = false;
    try {
        validHeader = !!sheet && scalar(sheet.getCell('A1')) === '班级' && scalar(sheet.getCell('B1')) === '姓名';
    } catch {
        /* Invalid header cells are reported below. */
    }
    if (!validHeader) throw new ValidationError('第一行 A1 应为“班级”，B1 应为“姓名”');
    let hasLocation = false;
    try {
        const classroom = scalar(sheet.getCell('C1')); const seat = scalar(sheet.getCell('D1'));
        hasLocation = classroom === '教室' && seat === '座位号';
        if ((classroom || seat) && !hasLocation) throw new Error();
    } catch { throw new ValidationError('教室和座位号请分别放在 C、D 列，表头为“教室”“座位号”'); }
    if (sheet.rowCount > 5001) throw new ValidationError('一次最多导入 5000 行');
    let hasRank = false;
    try {
        const header = scalar(sheet.getCell('E1')).normalize('NFKC').toUpperCase();
        hasRank = header === rankHeader.normalize('NFKC');
        if (header && !hasRank) throw new Error();
    } catch { throw new ValidationError(`E 列表头应为“${rankHeader}”`); }
    let hasGender = false;
    try {
        const header = scalar(sheet.getCell('F1'));
        hasGender = header === '性别';
        if (header && !hasGender) throw new Error();
    } catch { throw new ValidationError('F 列表头应为“性别”'); }
    let hasUid = false;
    try {
        hasUid = scalar(sheet.getCell('G1')).toUpperCase() === 'UID';
    } catch {
        /* A workbook created before this column was supported uses name matching. */
    }
    const rows: RosterEntry[] = [];
    const issues: any[] = [];
    for (let line = 2; line <= sheet.rowCount; line++) {
        try {
            const className = scalar(sheet.getCell(line, 1));
            const name = scalar(sheet.getCell(line, 2));
            const location = hasLocation ? participantLocation({ classroom: scalar(sheet.getCell(line, 3)),
                seat: scalar(sheet.getCell(line, 4)) }) : undefined;
            const rank = scalar(sheet.getCell(line, 5)).toUpperCase();
            const gender = scalar(sheet.getCell(line, 6));
            const uidText = hasUid ? scalar(sheet.getCell(line, 7)) : '';
            const uid = uidText ? Number(uidText) : undefined;
            if (uidText && (!/^-?[1-9]\d*$/.test(uidText) || !Number.isSafeInteger(uid))) throw new Error('UID 必须为有效整数');
            if (!className && !name && !location?.classroom && !location?.seat && !rank && !gender && !uid) continue;
            if (gender && !hasGender) throw new Error('请在 F1 填写“性别”');
            const participantGender = rosterGender(gender);
            if ((!uid && (!className || !name)) || className.length > 100 || name.length > 100) throw new Error('班级或姓名为空/过长');
            if (rank && !hasRank) throw new Error(`请在 E1 填写“${rankHeader}”`);
            if (hasRank && rank !== 'Y' && rank !== 'N') throw new Error('是否正式参赛请填写 Y（正式参赛）或 N（打星参赛）');
            rows.push({
                line, className, name, ...(uid ? { uid } : {}), ...(location ? { location } : {}), ...(hasRank ? { unrank: rank === 'N' } : {}),
                ...(participantGender ? { participantGender } : {}),
            });
        } catch (error) {
            issues.push({ line, reason: error.message });
        }
    }
    return { rows, issues };
}

export class ArenaParticipantsHandler extends ContestManagementBaseHandler {
    async __prepare() {
        const tid = this.request.params.tid;
        if (!ObjectId.isValid(tid)) throw new NotFoundError('比赛');
        this.args.domainId = this.domain._id;
        this.args.tid = new ObjectId(tid);
        await super.__prepare(this.domain._id, this.args.tid);
    }

    async prepare() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        await super.prepare();
        this.response.addHeader('Cache-Control', 'private, no-store');
        if (this.request.method.toLowerCase() === 'post') {
            const got = Buffer.from(String(this.request.body.csrf || ''));
            const want = Buffer.from(csrf(this));
            if (got.length !== want.length || !timingSafeEqual(got, want)) { throw new ValidationError('页面已过期，请刷新后重试'); }
        }
    }

    async get() {
        if (this.request.query.export === '1') {
            await this.exportRoster();
            return;
        }
        if (this.request.query.template === '1') {
            const { workbook } = rosterWorkbook();
            this.response.type = workbookMime;
            this.response.disposition = `attachment; filename="participants-template.xlsx"; filename*=UTF-8''${encodeURIComponent('参赛者导入模板.xlsx')}`;
            this.response.body = Buffer.from(await workbook.xlsx.writeBuffer());
            return;
        }
        const query = String(this.request.query.q || '').trim();
        if (query.length < 1 || query.length > 100) {
            this.response.body = { users: [] };
            return;
        }
        const regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const students = await db
            .collection<any>('stu.info')
            .find({ $or: [{ name: regex }, { class: regex }] })
            .limit(150)
            .toArray();
        const accounts = await user.coll
            .find({ $or: [{ uname: regex }, ...(Number.isSafeInteger(+query) ? [{ _id: +query }] : [])] })
            .project({ _id: 1 })
            .limit(50)
            .toArray();
        const candidates = [...new Set([...students.map((s) => s._id), ...accounts.map((s) => s._id)])].slice(0, 100);
        const dictionary = await user.getListForRender(this.domain._id, candidates, false);
        const enrolled = new Set(
            (
                await contest
                    .getMultiStatus(this.domain._id, { docId: this.tdoc.docId, uid: { $in: candidates }, attend: 1 })
                    .toArray()
            ).map((s) => s.uid),
        );
        this.response.body = {
            users: candidates
                .filter((uid) => dictionary[uid])
                .map((uid) => ({
                    uid,
                    uname: dictionary[uid].uname,
                    name: dictionary[uid].name || dictionary[uid].displayName || dictionary[uid].uname,
                    className: dictionary[uid].class || '未填写班级',
                    enrolled: enrolled.has(uid),
                })),
        };
    }

    async post() {
        const body = this.request.body;
        const action = String(body.action || '');
        const tdoc = this.tdoc;
        if (action === 'export') {
            await this.exportRoster(ids(body.uids));
        } else if (action === 'approve_signup' || action === 'reject_signup') {
            const [uid, extra] = ids(body.uids);
            if (!uid || uid < 1 || extra !== undefined) throw new ValidationError('请选择一份报名申请');
            this.response.body = await reviewSignup(tdoc, uid, this.user._id, action === 'approve_signup');
        } else if (action === 'add') {
            const selected = ids(body.uids);
            let locations: Map<number, ParticipantLocation>;
            try {
                locations = locationAssignments(body.locations, selected);
            } catch (error) {
                throw new ValidationError(error.message);
            }
            const result = await enroll(
                tdoc,
                selected,
                this.user._id,
                body.unrank === true || body.unrank === 'true',
            );
            this.response.body = await this.withLocations(result, locations);
        } else if (action === 'location') {
            const selected = ids(body.uids);
            if (selected.length !== 1) throw new ValidationError('请选择一位参赛者编辑资料');
            let location: ParticipantLocation;
            try {
                location = participantLocation(body.location);
            } catch (error) {
                throw new ValidationError(error.message);
            }
            this.response.body = await this.saveLocations(new Map([[selected[0], location]]), new Set(selected));
        } else if (action === 'release') this.response.body = await release(tdoc, ids(body.uids), this.user._id);
        else if (action === 'enable') this.response.body = await enable(tdoc, ids(body.uids), this.user._id);
        else if (action === 'cancel') this.response.body = await cancel(tdoc, ids(body.uids), this.user._id);
        else if (action === 'resume') {
            const uid = ids(body.uids)[0];
            const status = await contest.getStatus(this.domain._id, tdoc.docId, uid);
            if (
                !status?.attend
                || +tdoc.endAt <= Date.now()
                || (tdoc.duration && status.startAt && +status.startAt + tdoc.duration * 3600000 <= Date.now())
            ) { throw new ValidationError('当前不能恢复比赛'); }
            await contest.setStatus(this.domain._id, tdoc.docId, uid, null, { endAt: '' });
            this.response.body = { changed: [uid] };
        } else if (action === 'rank') {
            const uid = ids(body.uids)[0];
            const status = await contest.getStatus(this.domain._id, tdoc.docId, uid);
            if (!status?.attend) throw new ValidationError('该用户尚未报名');
            await contest.setStatus(this.domain._id, tdoc.docId, uid, { unrank: !status.unrank });
            this.response.body = { changed: [uid] };
        } else if (action === 'batch_rank') {
            const selected = ids(body.uids);
            if (typeof body.unrank !== 'boolean') throw new ValidationError('请选择目标排名状态');
            const scope = { docId: tdoc.docId, uid: { $in: selected }, attend: 1, registrationCancelled: { $ne: true } };
            const { matchedCount } = await DocumentModel.setMultiStatus(tdoc.domainId, DocumentModel.TYPE_CONTEST, scope, { unrank: body.unrank });
            if (matchedCount === selected.length) {
                this.response.body = { changed: selected, failed: [] };
            } else {
                const applied = new Set(await contest.getMultiStatus(tdoc.domainId, { ...scope, unrank: body.unrank })
                    .project({ uid: 1 }).map((status) => status.uid).toArray());
                this.response.body = {
                    changed: selected.filter((uid) => applied.has(uid)),
                    failed: selected.filter((uid) => !applied.has(uid))
                        .map((uid) => ({ uid, reason: '该参赛者的报名或排名状态已变更，请刷新列表' })),
                };
            }
        } else if (action === 'import') await this.importRoster();
        else if (action === 'resolve') await this.resolveImport();
        else throw new ValidationError('操作');
    }

    async exportRoster(selected?: number[]) {
        const tdoc = this.tdoc;
        const rows = await contest.getMultiStatus(tdoc.domainId, {
            docId: tdoc.docId, attend: 1, ...(selected ? { uid: { $in: selected } } : {}),
        }).sort({ uid: 1 }).toArray();
        const users = await user.getListForRender(tdoc.domainId,
            [...new Set(rows.flatMap((row) => [row.uid, ...(row.members || [])]))], false);
        const { workbook, sheet } = rosterWorkbook();
        for (const row of rows) {
            const account = users[row.uid];
            const classNames = (row.members?.length ? row.members : [row.uid]).map((uid) => users[uid]?.class).filter(Boolean);
            sheet.addRow([
                [...new Set(classNames)].join(' / '), row.displayName || account?.name || account?.displayName || account?.uname || String(row.uid),
                row.classroom || '', row.seat || '', row.unrank ? 'N' : 'Y', row.uid > 0 ? row.participantGender || '' : '',
                row.uid,
            ]);
        }
        this.response.type = workbookMime;
        this.response.disposition = `attachment; filename="participants.xlsx"; filename*=UTF-8''${encodeURIComponent('参赛者名单.xlsx')}`;
        this.response.body = Buffer.from(await workbook.xlsx.writeBuffer());
    }

    async saveLocations(locations: Map<number, ParticipantLocation>, allowed: Set<number>) {
        const result = { changed: [] as number[], failed: [] as { uid: number, reason: string }[] };
        for (const [uid, location] of locations) {
            if (!allowed.has(uid)) continue;
            const { participantGender, ...seat } = location;
            const updated = await db.collection<any>('document.status').updateOne({ domainId: this.domain._id,
                docType: 30, docId: this.tdoc.docId, uid, attend: 1, registrationCancelled: { $ne: true } },
            { $set: uid > 0 && participantGender !== undefined ? { ...seat, participantGender } : seat });
            if (updated.matchedCount) result.changed.push(uid);
            else result.failed.push({ uid, reason: '该参赛者尚未报名或已取消报名，请刷新列表' });
        }
        return result;
    }

    async withLocations(result: any, locations: Map<number, ParticipantLocation>) {
        const saved = await this.saveLocations(locations, new Set([...result.added, ...result.existing]));
        return { ...result, locationsUpdated: saved.changed, failed: [...result.failed, ...saved.failed] };
    }

    async importRoster() {
        const file = this.request.files?.file;
        if (!file || Array.isArray(file) || !/\.xlsx$/i.test(file.originalFilename || '')) { throw new ValidationError('请选择 .xlsx 文件'); }
        if (file.size > 4 * 1024 * 1024) throw new ValidationError('Excel 文件不能超过 4 MiB');
        const { rows, issues } = await readRoster(readFileSync(file.filepath));
        const pairs = groupRosterEntries(rows);
        const byName = pairs.filter((row) => !row.uid);
        const students = byName.length
            ? await db
                .collection<any>('stu.info')
                .find({ $or: byName.map((r) => ({ class: r.className, name: r.name })) })
                .toArray()
            : [];
        const candidates = await user.getListForRender(
            this.domain._id,
            students.map((s) => s._id),
            false,
        );
        const byKey = new Map<string, number[]>();
        for (const student of students) {
            if (candidates[student._id]) {
                const key = identityKey(student.class, student.name);
                byKey.set(key, [...(byKey.get(key) || []), student._id]);
            }
        }
        const unique: number[] = [];
        const registrations = new Map<number, RosterRegistration>();
        const locations = new Map<number, ParticipantLocation>();
        const duplicates: any[] = [];
        const unmatched: any[] = [];
        const resolved = new Map<number, typeof pairs>();
        for (const row of pairs) {
            const matches = row.uid ? [row.uid] : byKey.get(identityKey(row.className, row.name)) || [];
            if (!matches.length) unmatched.push({ ...row, reason: '未找到班级和姓名完全一致的 OJ 账号' });
            else if (matches.length === 1) {
                const [uid] = matches;
                if (!resolved.has(uid)) resolved.set(uid, []);
                resolved.get(uid).push(row);
            } else {
                duplicates.push({
                    key: String(duplicates.length),
                    className: row.className,
                    name: row.name,
                    lines: row.lines,
                    ...(row.unrank !== undefined ? { unrank: row.unrank } : {}),
                    ...(row.location ? { location: row.location } : {}),
                    ...(row.participantGender ? { participantGender: row.participantGender } : {}),
                    candidates: matches.map((uid) => ({
                        uid,
                        uname: candidates[uid].uname,
                        name: row.name,
                        className: row.className,
                    })),
                });
            }
        }
        for (const [uid, matches] of resolved) {
            if (new Set(matches.map((row) => assignmentKey(row.location, row.unrank, row.participantGender))).size > 1) {
                for (const line of matches.flatMap((row) => row.lines)) {
                    issues.push({ line, reason: '同一账号的座位、参赛身份或性别不一致，请修正重复行后重新导入' });
                }
                continue;
            }
            const [row] = matches;
            unique.push(uid);
            registrations.set(uid, row);
            if (row.location) locations.set(uid, row.location);
        }
        const enrolled = unique.length
            ? await enroll(this.tdoc, unique, this.user._id, registrations)
            : { added: [], existing: [], failed: [] };
        const imported = await this.withLocations(enrolled, locations);
        let token = '';
        if (duplicates.length) {
            token = randomBytes(24).toString('hex');
            await imports.insertOne({
                _id: token,
                domainId: this.domain._id,
                contest: this.tdoc.docId,
                actor: this.user._id,
                sessionCsrf: csrf(this),
                groups: duplicates,
                expiresAt: new Date(Date.now() + 20 * 60 * 1000),
            });
        }
        this.response.body = {
            ...imported,
            rows: rows.length,
            repeatedRows: rows.length - pairs.length,
            unmatched,
            issues,
            duplicates,
            token,
        };
    }

    async resolveImport() {
        const token = String(this.request.body.token || '');
        const choices = this.request.body.choices;
        const query = {
            _id: token,
            domainId: this.domain._id,
            contest: this.tdoc.docId,
            actor: this.user._id,
            sessionCsrf: csrf(this),
            expiresAt: { $gt: new Date() },
        };
        const pending = await imports.findOne(query);
        if (!pending || !choices || typeof choices !== 'object' || Array.isArray(choices)) { throw new ValidationError('导入选择已过期，请重新上传表格'); }
        const chosen: number[] = [];
        const registrations = new Map<number, RosterRegistration>();
        const locations = new Map<number, ParticipantLocation>();
        const assigned = new Map<number, string>();
        for (const [key, selection] of Object.entries(choices)) {
            const group = pending.groups.find((g) => g.key === key);
            if (!group || !Array.isArray(selection)) throw new ValidationError('重名选择无效');
            for (const uid of selection) {
                if (!Number.isSafeInteger(uid) || !group.candidates.some((c) => c.uid === uid)) { throw new ValidationError('所选账号不属于该同班同名组'); }
                if (!(await db.collection<any>('stu.info').findOne({ _id: uid, class: group.className, name: group.name }))) {
                    throw new ValidationError('所选账号的班级或姓名已改变，请重新上传');
                }
                let location: ParticipantLocation | undefined;
                try {
                    location = group.location ? participantLocation(group.location) : undefined;
                } catch (error) {
                    throw new ValidationError(error.message);
                }
                const keyForUid = assignmentKey(location, group.unrank, group.participantGender);
                if (assigned.has(uid) && assigned.get(uid) !== keyForUid) throw new ValidationError('同一账号的座位、参赛身份或性别不一致，请检查重名选择');
                assigned.set(uid, keyForUid);
                registrations.set(uid, group);
                if (location) locations.set(uid, location);
                chosen.push(uid);
            }
        }
        if (!(await imports.findOneAndDelete(query))) throw new ValidationError('这次导入已经处理，请刷新');
        const result = chosen.length
            ? await enroll(this.tdoc, [...new Set(chosen)], this.user._id, registrations)
            : { added: [], existing: [], failed: [] };
        this.response.body = await this.withLocations(result, locations);
    }
}

export function installParticipantManagement(ctx: Context, assetVersion: string) {
    installOnsiteSignup(ctx);
    ctx.on('contest/before-edit', checkRuleChange);
    ctx.on('contest/edit', refreshContestBindings);
    ctx.Route('arena_participants_api', '/contest/:tid/participants-api', ArenaParticipantsHandler, PERM.PERM_VIEW_CONTEST);
    ctx.on('handler/after/ContestUser#get', async (handler) => {
        handler.args.arenaAssetVersion = assetVersion;
        await participantPage(handler);
    });
    ctx.on('handler/before-operation/ContestUser', async (handler) => {
        if (handler.args.operation === 'remove_user') {
            handler.response.body = await cancel(handler.tdoc, ids([handler.request.body.uid]), handler.user._id);
            return 'cleanup';
        }
        if (handler.args.operation !== 'add_user') return undefined;
        handler.response.body = await enroll(
            handler.tdoc,
            ids(handler.request.body.uids),
            handler.user._id,
            handler.request.body.unrank === true || ['true', 'on', '1'].includes(handler.request.body.unrank),
        );
        return 'cleanup';
    });
}
