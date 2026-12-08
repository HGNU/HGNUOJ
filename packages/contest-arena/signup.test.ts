import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
require('@hydrooj/register');
const { MongoClient, ObjectId } = require('mongodb');
const uri = process.env.HGNU_ARENA_TEST_MONGO;

test('a renewed application is visible to reviewers after cancellation', { skip: !uri }, async (t) => {
    const client = await MongoClient.connect(uri);
    const database = client.db(`arena_signup_${new ObjectId()}`);
    const collection = (name: string) => database.collection(name);
    const statuses = collection('document.status');
    const loader = require('node:module');
    const original = loader._load;
    const getMultiStatus = (domainId, docType, query) => statuses.find({ domainId, docType, ...query });
    const models = {
        db: { collection }, PERM: {}, PRIV: {},
        ContestModel: {
            isDone: () => false,
            isContestAdministrator: () => false,
            getStatus: (domainId, docId, uid) => statuses.findOne({ domainId, docId, uid }),
            getMultiStatus: (domainId, query) => getMultiStatus(domainId, 30, { registrationCancelled: { $ne: true }, ...query }),
        },
        DocumentModel: { TYPE_CONTEST: 30, getMultiStatus },
    };
    const intercept = t.mock.method(loader, '_load', (id, ...args) => {
        if (id === 'hydrooj') return models;
        if (id === 'hydrooj/src/handler/contest') return { ContestDetailBaseHandler: class {} };
        return original.call(loader, id, ...args);
    });
    try {
        const { installOnsiteSignup, pendingSignups, reviewSignup } = require('./signup.ts') as typeof import('./signup');
        intercept.mock.restore();
        const domainId = 'system';
        const docId = new ObjectId();
        const cancelledAt = new Date(2000);
        const applicant = 42;
        const data = { domainId, contest: docId, uid: applicant, decision: null };
        const id = [domainId, String(docId), applicant];
        await statuses.insertOne({
            domainId, docType: 30, docId, uid: applicant, attend: 0,
            registrationCancelled: true, registrationCancelledAt: cancelledAt,
        });
        await collection('contest.arena.application').insertMany([
            { ...data, _id: JSON.stringify(id), appliedAt: new Date(1000) },
            { ...data, _id: JSON.stringify([...id, +cancelledAt]), appliedAt: new Date(3000) },
        ]);
        const rows = await pendingSignups({ domainId, docId, rule: 'icpc_domjudge', onsiteSignup: true } as any, []);
        assert.deepEqual(rows.map(({ uid, appliedAt }) => [uid, +appliedAt]), [[applicant, 3000]]);

        await t.test('a rejected applicant can submit again without creating duplicate entries', async () => {
            const handlers = new Map<string, (handler: any) => Promise<unknown>>();
            installOnsiteSignup({ Route() {}, on: (event, callback) => handlers.set(event, callback) } as any);
            const tdoc = { domainId, docId, rule: 'icpc_domjudge', onsiteSignup: true } as any;
            const handler = {
                tdoc, tsdoc: { attend: 0, registrationCancelledAt: cancelledAt },
                user: { _id: applicant, hasPriv: () => true, hasPerm: () => true },
                args: { operation: 'attend' }, session: { arenaSignupCsrf: 'test-token' },
                request: { body: { csrf: 'test-token' } }, response: { addHeader() {}, body: {} },
                checkPriv() {}, checkPerm() {}, url: () => '/contest',
            };
            const open = handlers.get('handler/after/ContestDetail#get');
            const submit = handlers.get('handler/before-operation/ContestDetail');
            await reviewSignup(tdoc, applicant, 7, false);
            assert.deepEqual(await pendingSignups(tdoc, []), []);
            await open(handler);
            assert.deepEqual(handler.response.body, { onsiteApplication: { pending: false, csrf: 'test-token' } });
            await Promise.all([submit(handler), submit(handler)]);
            const renewed = await pendingSignups(tdoc, []);
            assert.deepEqual(renewed.map(({ uid }) => uid), [applicant]);
            assert.ok(+renewed[0].appliedAt > 3000);
            await open(handler);
            assert.deepEqual(handler.response.body, { onsiteApplication: { pending: true, csrf: 'test-token' } });
        });
    } finally {
        await database.dropDatabase();
        await client.close();
    }
});
