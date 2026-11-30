import assert from 'node:assert/strict';
import test from 'node:test';
const {
    identityKey, modeWindow, modeWindowsOverlap, MODE_LEAD_MS, canReuseTeamRoster, selectActiveMode,
}: typeof import('./mode-policy') = await import(
    new URL('./mode-policy.ts', import.meta.url).href
);

const beginAt = new Date('2026-11-08T10:00:00Z');
const endAt = new Date(+beginAt + 3 * 3600000);

test('a team with submissions cannot transfer its result to a changed roster', () => {
    assert.equal(canReuseTeamRoster({ members: [1, 2], journal: [{}] }, [2, 1]), true);
    assert.equal(canReuseTeamRoster({ members: [1, 2], journal: [{}] }, [1, 3]), false);
    assert.equal(canReuseTeamRoster({ journal: [{}] }, [1, 2]), false);
    assert.equal(canReuseTeamRoster({ members: [1, 2], journal: [] }, [1, 3]), true);
});

test('a private conversation also fixes the original roster even when the team has no submissions', () => {
    assert.equal(canReuseTeamRoster({ members: [1, 2], journal: [], hasClarifications: true }, [1, 3]), false);
    assert.equal(canReuseTeamRoster({ members: [1, 2], journal: [], hasClarifications: true }, [2, 1]), true);
});
test('onsite mode starts exactly twenty minutes before the contest', () => {
    const tdoc = { rule: 'icpc_domjudge', beginAt, endAt };
    assert.equal(MODE_LEAD_MS, 1200000);
    assert.equal(modeWindow(tdoc, +beginAt - MODE_LEAD_MS - 1).active, false);
    assert.deepEqual(modeWindow(tdoc, +beginAt - MODE_LEAD_MS), { active: true, startsAt: +beginAt - MODE_LEAD_MS });
    assert.equal(modeWindow(tdoc, +beginAt + 7 * 86400000).active, false);
});

test('onsite mode ends for everyone exactly at the global contest end', () => {
    const tdoc = { rule: 'icpc_domjudge', beginAt, endAt };
    assert.equal(modeWindow(tdoc, +endAt - 1).active, true);
    assert.equal(modeWindow(tdoc, +endAt).active, false);
    assert.equal(modeWindow(tdoc, +endAt + 1).active, false);
    assert.equal(modeWindow({ ...tdoc, endAt: NaN }, +beginAt).active, false);
    assert.equal(modeWindow({ ...tdoc, endAt: beginAt }, +beginAt).active, false);
});
test('other rules never enforce account mode, even with a legacy arena flag', () => {
    for (const rule of ['acm', 'oi', 'ioi', 'homework', 'strictioi']) {
        assert.equal(modeWindow({ rule, beginAt, endAt, arenaEnabled: true } as any, +beginAt).active, false, rule);
    }
    assert.equal(modeWindow({ rule: 'icpc_domjudge', beginAt: NaN, endAt }).active, false);
});
test('roster identity uses both exact class and name, trimming only outer whitespace', () => {
    assert.equal(identityKey(' 软工2601 ', ' 张三\n'), identityKey('软工2601', '张三'));
    assert.notEqual(identityKey('软工2601', '张三'), identityKey('软工2602', '张三'));
    assert.notEqual(identityKey('ab', 'c'), identityKey('a', 'bc'));
});

test('modeWindowsOverlap allows non-overlapping same-day contests and blocks overlapping mode windows', () => {
    const warmup = {
        rule: 'icpc_domjudge',
        beginAt: new Date('2026-12-05T09:00:00+08:00'),
        endAt: new Date('2026-12-05T10:30:00+08:00'),
    };
    const afternoon = {
        rule: 'icpc_domjudge',
        beginAt: new Date('2026-12-05T13:00:00+08:00'),
        endAt: new Date('2026-12-05T17:00:00+08:00'),
    };
    const touching = {
        rule: 'icpc_domjudge',
        beginAt: new Date('2026-12-05T10:50:00+08:00'),
        endAt: new Date('2026-12-05T14:00:00+08:00'),
    };
    const overlapLead = {
        rule: 'icpc_domjudge',
        beginAt: new Date('2026-12-05T10:49:00+08:00'),
        endAt: new Date('2026-12-05T14:00:00+08:00'),
    };
    assert.equal(modeWindowsOverlap(warmup, afternoon), false);
    assert.equal(modeWindowsOverlap(warmup, touching), false);
    assert.equal(modeWindowsOverlap(warmup, overlapLead), true);
    assert.equal(modeWindowsOverlap(warmup, { ...overlapLead, rule: 'acm' }), false);
});

test('selectActiveMode prioritizes the active contest and otherwise selects the earliest upcoming contest', () => {
    const warmupTdoc = {
        docId: '6b0a1',
        rule: 'icpc_domjudge',
        beginAt: new Date('2026-12-05T09:00:00+08:00'),
        endAt: new Date('2026-12-05T10:30:00+08:00'),
    };
    const afternoonTdoc = {
        docId: '6b0a2',
        rule: 'icpc_domjudge',
        beginAt: new Date('2026-12-05T13:00:00+08:00'),
        endAt: new Date('2026-12-05T17:00:00+08:00'),
    };
    const at = (iso: string) => [
        { tdoc: afternoonTdoc, ...modeWindow(afternoonTdoc, +new Date(iso)) },
        { tdoc: warmupTdoc, ...modeWindow(warmupTdoc, +new Date(iso)) },
    ];
    assert.equal(selectActiveMode([]) as any, null);
    assert.equal(selectActiveMode(at('2026-12-05T08:00:00+08:00'))?.tdoc.docId, '6b0a1');
    assert.equal(selectActiveMode(at('2026-12-05T08:45:00+08:00'))?.tdoc.docId, '6b0a1');
    const afternoonOnly = [{ tdoc: afternoonTdoc, ...modeWindow(afternoonTdoc, +new Date('2026-12-05T11:00:00+08:00')) }];
    assert.equal(selectActiveMode(afternoonOnly)?.active, false);
    assert.equal(selectActiveMode(at('2026-12-05T12:45:00+08:00'))?.tdoc.docId, '6b0a2');
});
