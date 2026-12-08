import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
const require = createRequire(import.meta.url);
require('@hydrooj/register');
const {
    participantLocation, locationAssignments, groupRosterEntries, rosterGender, isFemaleIndividual,
}: typeof import('./seating') = require('./seating.ts');

test('contest locations allow optional room and textual seats without losing leading zeros', () => {
    assert.deepEqual(participantLocation({ classroom: ' 逸夫楼301 ', seat: ' 001 ' }), { classroom: '逸夫楼301', seat: '001' });
    assert.deepEqual(participantLocation({ seat: 'A-01' }), { classroom: '', seat: 'A-01' });
    assert.deepEqual(participantLocation({}), { classroom: '', seat: '' });
});

test('location fields reject non-text, control characters and excessive lengths', () => {
    for (const value of [null, [], { classroom: 301 }, { seat: 1 }, { classroom: 'A\nB' },
        { seat: 'A\u0000B' }, { classroom: 'x'.repeat(101) }, { seat: 'x'.repeat(41) }]) {
        assert.throws(() => participantLocation(value));
    }
});

test('bulk add locations only target the selected individual or team identities', () => {
    assert.equal(locationAssignments(undefined, [1]).size, 0);
    const entries = locationAssignments({ 1: { seat: '001' }, '-2': { classroom: '301', seat: 'T-1' } }, [1, -2]);
    assert.equal(entries.get(1).seat, '001'); assert.equal(entries.get(-2).seat, 'T-1');
    for (const value of [null, [], { 9: {} }, { '01': {} }, { 1: { seat: false } }]) {
        assert.throws(() => locationAssignments(value, [1]));
    }
});

test('roster deduplication preserves distinct seats for identical class-name pairs', () => {
    const base = { className: '软工2601', name: '张三' };
    const rows = groupRosterEntries([
        { ...base, line: 2, location: { classroom: '301', seat: '001' } },
        { ...base, line: 3, location: { classroom: '301', seat: '002' } },
        { ...base, line: 4, location: { classroom: '301', seat: '001' } },
    ]);
    assert.equal(rows.length, 2); assert.deepEqual(rows[0].lines, [2, 4]);
    assert.equal(rows[1].location.seat, '002');
    const legacy = groupRosterEntries([{ ...base, line: 2 }, { ...base, line: 3 }]);
    assert.equal(legacy.length, 1); assert.equal(legacy[0].location, undefined);
});

test('roster deduplication distinguishes starred, official and legacy rows', () => {
    const base = { className: '软工2601', name: '张三' };
    const rows = groupRosterEntries([false, true, undefined, true].map((unrank, i) => ({ ...base, line: i + 2, unrank })));
    assert.deepEqual(rows.map((row) => row.lines), [[2], [3, 5], [4]]);
});

test('UID-based roster rows preserve distinct accounts with identical names', () => {
    const base = { className: '软工2601', name: '同名选手' };
    const rows = groupRosterEntries([
        { ...base, line: 2, uid: 101 },
        { ...base, line: 3, uid: 102 },
        { ...base, line: 4, uid: 101, name: '更新后的显示名' },
        { ...base, line: 5 },
        { ...base, line: 6, uid: -101 },
    ]);
    assert.deepEqual(rows.map(({ uid, lines }) => [uid, lines]), [[101, [2, 4]], [102, [3]], [undefined, [5]], [-101, [6]]]);
});

test('roster gender is optional and conflicting imported values remain separate', () => {
    assert.equal(rosterGender(''), undefined);
    assert.equal(rosterGender(' 女 '), '女');
    assert.equal(rosterGender('男'), '男');
    assert.throws(() => rosterGender('N'), /性别/);
    const base = { className: '软工2601', name: '同名选手' };
    const rows = groupRosterEntries([
        { ...base, line: 2, participantGender: '女' },
        { ...base, line: 3, participantGender: '男' },
        { ...base, line: 4, participantGender: '女' },
    ]);
    assert.deepEqual(rows.map((row) => row.lines), [[2, 4], [3]]);
});

test('female highlighting requires an official individual recorded as female on the contest roster', () => {
    assert.equal(isFemaleIndividual({ uid: 1, participantGender: '女' }), true);
    assert.equal(isFemaleIndividual({ uid: 1, participantGender: '男' }), false);
    assert.equal(isFemaleIndividual({ uid: 1 }), false);
    assert.equal(isFemaleIndividual({ uid: 1, participantGender: null }), false);
    assert.equal(isFemaleIndividual({ uid: 1, participantGender: '女', unrank: true }), false);
    assert.equal(isFemaleIndividual({ uid: -1, participantGender: '女', members: [1, 2] }), false);
});

test('participant editing accepts an explicit empty gender as well as an omitted field', () => {
    assert.deepEqual(participantLocation({ seat: '01', participantGender: '女' }),
        { classroom: '', seat: '01', participantGender: '女' });
    assert.equal(participantLocation({ participantGender: null }).participantGender, null);
    assert.equal(participantLocation({}).participantGender, undefined);
    assert.throws(() => participantLocation({ participantGender: '无效' }), /性别/);
});
