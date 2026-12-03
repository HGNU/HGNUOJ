import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
require('@hydrooj/register');
const { MongoClient, ObjectId } = require('mongodb');
const uri = process.env.HGNU_ARENA_TEST_MONGO;

test('a future binding cannot mask a registered warm-up; release reveals the main contest', { skip: !uri }, async (t) => {
    const client = await MongoClient.connect(uri);
    const prefix = `verify_enrollment_${process.pid}_${new ObjectId()}_`;
    const collection = (name: string) => client.db().collection(prefix + name);
    const contests = collection('document');
    const statuses = collection('document.status');
    const modes = collection('contest.arena.mode');
    try {
        const uid = 19;
        const domainId = 'system';
        const now = Date.now();
        const warm = { domainId, docId: new ObjectId(), docType: 30, rule: 'icpc_domjudge',
            beginAt: new Date(now - 60000), endAt: new Date(now + 60000) };
        const main = { ...warm, docId: new ObjectId(), beginAt: new Date(now + 3600000), endAt: new Date(now + 7200000) };
        const person = { hasPriv: () => false, hasPerm: () => false, own: () => false };
        const models = {
            db: { collection }, PERM: {}, PRIV: {}, UserModel: { getById: async () => person },
            ContestModel: {
                isContestAdministrator: () => false,
                get: (domain: string, id: any) => contests.findOne({ domainId: domain, docId: id }),
                getStatus: (domain: string, id: any, participant: number) => statuses.findOne({ domainId: domain, docId: id, uid: participant }),
            },
        };
        const loader = require('node:module');
        const original = loader._load;
        const intercept = t.mock.method(loader, '_load', (id, ...args) => (
            id === 'hydrooj' ? models : original.call(loader, id, ...args)
        ));
        const { modeFor } = require('./enrollment.ts');
        intercept.mock.restore();
        await contests.insertMany([warm, main]);
        await statuses.insertMany([warm, main].map(({ docId }) => ({ domainId, docId, docType: 30, uid, attend: 1 })));
        await modes.insertOne({ _id: `${uid}:${domainId}:${main.docId}`, uid, domainId, participantUid: uid, contest: main.docId });
        const current = await modeFor(uid);
        assert.equal(current.active, true);
        assert.equal(String(current.tdoc.docId), String(warm.docId));
        assert.equal(await modes.countDocuments({ uid }), 2);
        await statuses.updateOne({ docId: warm.docId }, { $set: { arenaMode: 'released' } });
        const upcoming = await modeFor(uid);
        assert.equal(upcoming.active, false);
        assert.equal(String(upcoming.tdoc.docId), String(main.docId));
    } finally {
        await Promise.all([modes, statuses, contests].map((coll) => coll.drop().catch(() => {})));
        await client.close();
    }
});

test('legacy roster reenrollment preserves a cancelled starred registration', async (t) => {
    const loader = require('node:module');
    const path = require.resolve('./enrollment.ts');
    const previousModule = require.cache[path];
    delete require.cache[path];
    const original = loader._load;
    const written: any[] = [];
    const models = {
        db: { collection: () => ({ updateMany: async () => {} }) },
        PERM: {}, PRIV: {},
        UserModel: { getById: async () => ({ hasPriv: () => true, gender: 1 }) },
        ContestModel: {
            getStatus: async () => ({ attend: 0, registrationCancelled: true, unrank: true }),
            attend: async (_domain, _contest, _uid, payload) => { written.push(payload); },
        },
    };
    const intercept = t.mock.method(loader, '_load', (id, ...args) => (
        id === 'hydrooj' ? models : original.call(loader, id, ...args)
    ));
    let enroll: typeof import('./enrollment').enroll;
    try {
        ({ enroll } = require('./enrollment.ts'));
    } finally {
        intercept.mock.restore();
        delete require.cache[path];
        if (previousModule) require.cache[path] = previousModule;
    }
    const tdoc = { domainId: 'system', docId: new ObjectId(), rule: 'acm' };
    assert.deepEqual((await enroll(tdoc, [12], 1, new Map([[12, { participantGender: '女' }]]))).added, [12]);
    assert.equal(written[0].unrank, true);
    assert.equal(written[0].participantGender, '女');
    await enroll(tdoc, [12], 1, new Map([[12, { unrank: false }]]));
    assert.equal(written[1].unrank, false);
    assert.equal(written[1].participantGender, undefined);
});
