import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { test } from 'node:test';
import { STATUS } from '@hydrooj/common';
import { getTrainingProgress } from '../packages/hydrooj/src/lib/trainingProgress';
import type { RecordDoc, RecordHistoryDoc } from '../packages/hydrooj/src/interface';

test('training progress ranks all enrolled users and counts distinct first ACs since Beijing midnight', async () => {
    const uri = process.env.HGNUOJ_TEST_MONGO_URI;
    const mongo = uri ? null : await MongoMemoryServer.create();
    const client = await MongoClient.connect(uri || mongo.getUri());
    const db = client.db(`hgnuoj_training_test_${randomUUID().replaceAll('-', '')}`);
    try {
        const records = db.collection<RecordDoc>('training.test.records');
        const history = db.collection<RecordHistoryDoc>('training.test.history');
        const now = new Date('2026-11-28T02:00:00Z');
        const before = new Date('2026-11-27T15:59:59Z');
        const midnight = new Date('2026-11-27T16:00:00Z');
        const later = new Date('2026-11-28T01:00:00Z');
        const pretest = new ObjectId('000000000000000000000000');
        const generate = new ObjectId('000000000000000000000001');
        const ac = (uid: number, pid: number, judgeAt: Date | null, extra: Partial<RecordDoc> = {}) => ({
            _id: new ObjectId(), domainId: 'test', uid, pid, judgeAt, status: STATUS.STATUS_ACCEPTED, ...extra,
        } as RecordDoc);
        const oldPassed = ac(8, 11, later, { _id: ObjectId.createFromTime(+before / 1000 - 1) });
        const passedAfterRejudge = ac(9, 11, later, { _id: ObjectId.createFromTime(+before / 1000 - 2) });
        await history.insertMany([
            { _id: new ObjectId(), rid: oldPassed._id, judgeAt: before, status: STATUS.STATUS_ACCEPTED } as RecordHistoryDoc,
            { _id: new ObjectId(), rid: passedAfterRejudge._id, judgeAt: before, status: STATUS.STATUS_WRONG_ANSWER } as RecordHistoryDoc,
        ]);
        await records.insertMany([
            oldPassed, passedAfterRejudge, ac(8, 11, later),
            ac(4, 11, before),
            ac(4, 11, later),
            ac(4, 12, midnight),
            ac(4, 12, later),
            ac(4, 13, null, { _id: ObjectId.createFromTime(+midnight / 1000) }),
            ac(4, 14, later, { contest: pretest }),
            ac(4, 15, later, { contest: generate }),
            ac(4, 98, later),
            ac(5, 11, later, { domainId: 'other' }),
            ac(5, 11, later, { status: STATUS.STATUS_WRONG_ANSWER }),
            ac(5, 12, later), // A record with no currently accepted problem status does not count.
            ac(6, 13, null, { _id: ObjectId.createFromTime(+before / 1000) }),
            ac(6, 13, later),
            ac(99, 11, later),
        ]);
        const accepted = [
            { uid: 4, docId: 11 }, { uid: 4, docId: 12 }, { uid: 4, docId: 12 }, { uid: 4, docId: 13 },
            { uid: 4, docId: 98 }, { uid: 5, docId: 11 }, { uid: 6, docId: 13 }, { uid: 8, docId: 11 }, { uid: 9, docId: 11 }, { uid: 99, docId: 11 },
        ];
        const scope = { domainId: 'test', uids: [9, 7, 6, 4, 5, 8], pids: [11, 12, 13, 14, 15], excludedContests: [pretest, generate] };
        assert.deepEqual(await getTrainingProgress(records, history.collectionName, scope, accepted, now), [
            { uid: 4, completed: 3, today: 2 },
            { uid: 5, completed: 1, today: 0 },
            { uid: 6, completed: 1, today: 0 },
            { uid: 8, completed: 1, today: 0 },
            { uid: 9, completed: 1, today: 1 },
            { uid: 7, completed: 0, today: 0 },
        ]);
        assert.deepEqual(await getTrainingProgress(records, history.collectionName, { ...scope, pids: [] }, accepted, now), [
            { uid: 4, completed: 0, today: 0 },
            { uid: 5, completed: 0, today: 0 },
            { uid: 6, completed: 0, today: 0 },
            { uid: 7, completed: 0, today: 0 },
            { uid: 8, completed: 0, today: 0 },
            { uid: 9, completed: 0, today: 0 },
        ]);
    } finally {
        await db.dropDatabase();
        await client.close();
        await mongo?.stop();
    }
});
