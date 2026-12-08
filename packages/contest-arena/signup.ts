import { randomBytes, timingSafeEqual } from 'crypto';
import {
    ContestModel as contest, Context, db, DocumentModel,
    NotFoundError, ObjectId, PERM, PermissionError, PRIV, Tdoc, ValidationError,
} from 'hydrooj';
import { ContestDetailBaseHandler } from 'hydrooj/src/handler/contest';
import { administrator, enroll } from './enrollment';
import { ONSITE_RULE } from './mode-policy';

const applications = db.collection<any>('contest.arena.application');
const scope = (tdoc: Tdoc) => ({ domainId: tdoc.domainId, contest: tdoc.docId });
const pending = { decision: null };
function applicationId(tdoc: Tdoc, uid: number, cancelledAt?: Date) {
    const key = [tdoc.domainId, String(tdoc.docId), uid];
    return JSON.stringify(cancelledAt ? [...key, +cancelledAt] : key);
}

function registrationOpen(tdoc: Tdoc) {
    return tdoc.rule === ONSITE_RULE && tdoc.onsiteSignup === true && !contest.isDone(tdoc);
}

export async function pendingSignups(tdoc: Tdoc, enrolled: number[]): Promise<{ uid: number, appliedAt: Date }[]> {
    if (!registrationOpen(tdoc)) return [];
    const rows = await applications.find({ ...scope(tdoc), ...pending, uid: { $nin: enrolled } })
        .project<{ _id: string, uid: number, appliedAt: Date }>({ uid: 1, appliedAt: 1 })
        .sort({ appliedAt: 1, _id: 1 }).toArray();
    if (!rows.length) return [];
    // Cancelled registrations still determine which application belongs to the current attempt.
    const statuses = await DocumentModel.getMultiStatus(tdoc.domainId, DocumentModel.TYPE_CONTEST, {
        docId: tdoc.docId, uid: { $in: rows.map(({ uid }) => uid) }, registrationCancelledAt: { $exists: true },
    }).project<{ uid: number, registrationCancelledAt: Date }>({ uid: 1, registrationCancelledAt: 1 }).toArray();
    const cancellations = new Map(statuses.map(({ uid, registrationCancelledAt }) => [uid, registrationCancelledAt]));
    return rows.filter(({ _id, uid }) => _id === applicationId(tdoc, uid, cancellations.get(uid)));
}

export async function reviewSignup(tdoc: Tdoc, uid: number, actor: number, approve: boolean) {
    if (!registrationOpen(tdoc)) throw new ValidationError('本场报名申请已关闭');
    const status = await contest.getStatus(tdoc.domainId, tdoc.docId, uid);
    const _id = applicationId(tdoc, uid, status?.registrationCancelledAt);
    const now = new Date();
    const reviewToken = randomBytes(16).toString('hex');
    const claimed = await applications.findOneAndUpdate({
        _id, ...pending, $or: [{ reviewStartedAt: null }, { reviewStartedAt: { $lt: new Date(+now - 120000) } }],
    }, { $set: { reviewStartedAt: now, reviewToken } });
    if (!claimed) throw new ValidationError('申请已处理或正在审核，请刷新列表');
    try {
        if (approve) {
            const result = await enroll(tdoc, [uid], actor, status?.unrank ?? false);
            if (result.failed.length) return { changed: [], failed: result.failed };
        }
        await applications.updateOne({ _id, reviewToken }, { $set: {
            decision: approve ? 'accepted' : 'rejected', reviewedBy: actor, reviewedAt: new Date(),
        } });
        return { changed: [uid], failed: [] };
    } finally {
        await applications.updateOne({ _id, reviewToken }, { $unset: { reviewToken: '', reviewStartedAt: '' } });
    }
}

class OnsiteSignupRedirectHandler extends ContestDetailBaseHandler {
    async __prepare() {
        const tid = this.request.params.tid;
        if (!ObjectId.isValid(tid)) throw new NotFoundError('比赛');
        this.args.domainId = this.domain._id;
        this.args.tid = new ObjectId(tid);
        await super.__prepare(this.domain._id, this.args.tid);
    }

    async get() {
        this.response.redirect = this.url('contest_detail', { tid: this.tdoc.docId });
    }
}

export function installOnsiteSignup(ctx: Context) {
    ctx.Route('arena_signup', '/contest/:tid/signup', OnsiteSignupRedirectHandler, PERM.PERM_VIEW_CONTEST);
    ctx.on('handler/after/ContestDetail#get', async (handler) => {
        const { tdoc, tsdoc, user, response, session } = handler;
        if (handler.request.json || !registrationOpen(tdoc) || tsdoc?.attend || administrator(user, tdoc)
            || !user.hasPriv(PRIV.PRIV_USER_PROFILE) || !user.hasPerm(PERM.PERM_ATTEND_CONTEST)) return;
        response.addHeader('Cache-Control', 'private, no-store');
        const _id = applicationId(tdoc, user._id, tsdoc?.registrationCancelledAt);
        const application = await applications.findOne({ _id, ...pending }, { projection: { _id: 1 } });
        session.arenaSignupCsrf ||= randomBytes(24).toString('hex');
        response.body.onsiteApplication = {
            pending: !!application,
            csrf: session.arenaSignupCsrf,
        };
    });
    ctx.on('handler/before-operation/ContestDetail', async (handler) => {
        const { tdoc, tsdoc, user, request, response, session } = handler;
        if (handler.args.operation !== 'attend' || tdoc.rule !== ONSITE_RULE || administrator(user, tdoc)) return undefined;
        if (!tdoc.onsiteSignup) throw new PermissionError(PERM.PERM_EDIT_CONTEST);
        handler.checkPriv(PRIV.PRIV_USER_PROFILE);
        handler.checkPerm(PERM.PERM_ATTEND_CONTEST);
        const key = Buffer.from(String(session.arenaSignupCsrf || ''));
        const submitted = Buffer.from(String(request.body.csrf || ''));
        if (!key.length || key.length !== submitted.length || !timingSafeEqual(key, submitted)) {
            throw new ValidationError('页面已过期，请刷新后重试');
        }
        if (!registrationOpen(tdoc) || tsdoc?.attend) throw new ValidationError('当前报名状态不允许提交申请');
        if (request.body.vuid) throw new ValidationError('现场赛仅接受个人参赛申请');
        if (tdoc._code && tdoc._code !== request.body.code) throw new ValidationError('邀请码不正确');
        const uid = user._id;
        const _id = applicationId(tdoc, uid, tsdoc?.registrationCancelledAt);
        const appliedAt = new Date();
        const reopened = await applications.updateOne({ _id, decision: 'rejected' }, {
            $set: { ...pending, appliedAt },
            $unset: { reviewedBy: '', reviewedAt: '', reviewToken: '', reviewStartedAt: '' },
        });
        if (!reopened.matchedCount) {
            try {
                await applications.updateOne({ _id }, {
                    $setOnInsert: { ...scope(tdoc), ...pending, uid, appliedAt },
                }, { upsert: true });
            } catch (error) {
                // A concurrent request already created this application.
                if (error?.code !== 11000) throw error;
            }
        }
        response.redirect = handler.url('contest_detail', { tid: tdoc.docId });
        return 'cleanup';
    });
    ctx.on('app/started', async () => {
        await db.ensureIndexes(applications, { name: 'contest_applications', key: { domainId: 1, contest: 1, appliedAt: 1 } });
    });
    ctx.on('contest/del', async (domainId, tid) => {
        await applications.deleteMany({ domainId, contest: tid });
    });
}
