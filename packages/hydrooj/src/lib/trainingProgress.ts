import { type Collection, ObjectId } from 'mongodb';
import { STATUS } from '@hydrooj/common';
import type { ProblemStatusDoc, RecordDoc } from '../interface';
import { beijingDay } from './externalOjStats';

interface TrainingProgressScope {
    domainId: string;
    uids: number[];
    pids: number[];
    excludedContests: ObjectId[];
}

export async function getTrainingProgress(
    records: Pick<Collection<RecordDoc>, 'aggregate' | 'collectionName'>,
    historyCollection: string,
    { domainId, uids, pids, excludedContests }: TrainingProgressScope,
    accepted: Pick<ProblemStatusDoc, 'uid' | 'docId'>[],
    now = new Date(),
) {
    const progress = new Map(uids.map((uid) => [uid, { uid, completed: 0, today: 0 }]));
    const visiblePids = new Set(pids);
    const acceptedPairs = new Set<string>();
    for (const { uid, docId } of accepted) {
        const participant = progress.get(uid);
        if (!participant || !visiblePids.has(docId)) continue;
        const key = `${uid}:${docId}`;
        if (acceptedPairs.has(key)) continue;
        acceptedPairs.add(key);
        participant.completed++;
    }
    if (acceptedPairs.size) {
        const start = new Date(`${beijingDay(now)}T00:00:00+08:00`);
        const firstId = ObjectId.createFromTime(start.getTime() / 1000);
        const afterNowId = ObjectId.createFromTime(Math.floor(now.getTime() / 1000) + 1);
        const acceptedRecord = {
            domainId, status: STATUS.STATUS_ACCEPTED, contest: { $nin: excludedContests },
        };
        // Search today's submissions first. Only those pairs need a historical lookup.
        const firstToday = await records.aggregate<{ _id: { uid: number, pid: number } }>([
            {
                $match: {
                    ...acceptedRecord,
                    uid: { $in: uids },
                    pid: { $in: pids },
                    $or: [
                        { judgeAt: { $gte: start, $lte: now } },
                        { judgeAt: null, _id: { $gte: firstId, $lt: afterNowId } },
                    ],
                },
            },
            // Rejudging updates judgeAt. A previous AC on an old submission still belongs to its original day.
            {
                $lookup: {
                    from: historyCollection,
                    let: { rid: '$_id' },
                    pipeline: [
                        {
                            $match: {
                                status: STATUS.STATUS_ACCEPTED,
                                judgeAt: { $lt: start },
                                $expr: { $and: [{ $eq: ['$rid', '$$rid'] }, { $lt: ['$$rid', firstId] }] },
                            },
                        },
                        { $limit: 1 },
                        { $project: { _id: 1 } },
                    ],
                    as: 'earlierJudgement',
                },
            },
            {
                $group: {
                    _id: { uid: '$uid', pid: '$pid' },
                    hadEarlierAc: { $max: { $gt: [{ $size: '$earlierJudgement' }, 0] } },
                },
            },
            { $match: { hadEarlierAc: false } },
            {
                $lookup: {
                    from: records.collectionName,
                    let: { uid: '$_id.uid', pid: '$_id.pid' },
                    pipeline: [
                        {
                            $match: {
                                ...acceptedRecord,
                                $expr: { $and: [{ $eq: ['$uid', '$$uid'] }, { $eq: ['$pid', '$$pid'] }] },
                                $or: [{ judgeAt: { $lt: start } }, { judgeAt: null, _id: { $lt: firstId } }],
                            },
                        },
                        { $limit: 1 },
                        { $project: { _id: 1 } },
                    ],
                    as: 'prior',
                },
            },
            { $match: { 'prior.0': { $exists: false } } },
            { $project: { _id: 1 } },
        ]).toArray();
        for (const { _id: { uid, pid } } of firstToday) {
            if (acceptedPairs.has(`${uid}:${pid}`)) progress.get(uid).today++;
        }
    }
    return [...progress.values()].sort((a, b) => b.completed - a.completed || a.uid - b.uid);
}
