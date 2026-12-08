/** A shared scorer for the arena and Hydro's native scoreboard/RP integration. */
export interface Entry {
    rid: { toHexString(): string, getTimestamp(): Date };
    pid: number;
    status: number;
    score?: number;
    lang?: string;
    submittedAt?: Date;
    [key: string]: any;
}

export const pendingStatuses = new Set([0, 20, 21, 22]);
export const excludedStatuses = new Set([8, 9, 10, 30, 31]);
const penalizedStatuses = new Set([2, 3, 4, 5, 6, 11]);
export const verdicts: Record<number, string> = {
    0: 'PENDING',
    1: 'CORRECT',
    2: 'WRONG-ANSWER',
    3: 'TIMELIMIT',
    4: 'MEMORY-LIMIT',
    5: 'OUTPUT-LIMIT',
    6: 'RUN-ERROR',
    7: 'COMPILER-ERROR',
    8: 'JUDGE-ERROR',
    9: 'CANCELLED',
    10: 'JUDGE-ERROR',
    11: 'WRONG-ANSWER',
    20: 'JUDGING',
    21: 'COMPILING',
    22: 'PENDING',
    30: 'IGNORED',
    31: 'FORMAT-ERROR',
};

export function submissionTime(entry: { submittedAt?: Date, rid?: Entry['rid'], _id?: Entry['rid'] }) {
    return +(entry.submittedAt ?? (entry.rid ?? entry._id)?.getTimestamp?.());
}

function compareSubmissions(a: Entry, b: Entry) {
    return submissionTime(a) - submissionTime(b) || a.rid.toHexString().localeCompare(b.rid.toHexString());
}

export function firstSolvedBy(rows: { uid: number, detail: Record<number, Entry> }[]) {
    const first = new Map<number, Entry>();
    const winners = new Map<number, number>();
    for (const row of rows) {
        for (const cell of Object.values(row.detail)) {
            if (cell.status !== 1) continue;
            const previous = first.get(cell.pid);
            if (previous && compareSubmissions(previous, cell) <= 0) continue;
            first.set(cell.pid, cell);
            winners.set(cell.pid, row.uid);
        }
    }
    return winners;
}

/** Expose relative solve positions for filtering without sending submission times or IDs. */
export function scoreboardSolveOrder(rows: { detail: Record<number, Entry> }[]) {
    const accepted = new Map<number, Entry[]>();
    for (const { detail } of rows) {
        for (const cell of Object.values(detail)) {
            if (cell.status !== 1) continue;
            if (!accepted.has(cell.pid)) accepted.set(cell.pid, []);
            accepted.get(cell.pid).push(cell);
        }
    }
    const positions = new Map<Entry, number>();
    for (const cells of accepted.values()) {
        for (const [index, cell] of cells.sort(compareSubmissions).entries()) positions.set(cell, index);
    }
    return positions;
}

export function score(tdoc: any, journal: Entry[], cutoff?: Date) {
    const details: Record<number, any> = {};
    const start = +tdoc.beginAt;
    const end = +tdoc.endAt;
    const seen = new Set<string>();
    const sorted = [...journal].sort(compareSubmissions);
    for (const entry of sorted) {
        const id = entry.rid.toHexString();
        const stamp = submissionTime(entry);
        if (seen.has(id) || !tdoc.pids.includes(entry.pid) || stamp < start || stamp >= end) continue;
        seen.add(id);
        if (excludedStatuses.has(entry.status)) continue;
        // CE is absent from visible scoreboard cells. Behind the freeze it remains
        // an undisclosed pending submission, just like the public event feed.
        if (entry.status === 7 && (!cutoff || stamp < +cutoff)) continue;
        const cell = (details[entry.pid] ||= { naccept: 0, npending: 0, attempts: 0, penalty: 0, real: 0 });
        if (cell.status === 1) continue;
        if (cutoff && stamp >= +cutoff) {
            cell.npending++;
            continue;
        }
        if (pendingStatuses.has(entry.status)) {
            cell.npending++;
            continue;
        }
        cell.attempts++;
        if (penalizedStatuses.has(entry.status)) cell.naccept++;
        Object.assign(cell, entry, {
            real: Math.floor((stamp - start) / 60000) * 60,
            penalty: cell.naccept * 20 * 60,
        });
        cell.time = cell.real + cell.penalty;
    }
    const accepted = Object.values(details).filter((cell) => cell.status === 1);
    return {
        accept: accepted.length,
        time: accepted.reduce((sum, cell) => sum + cell.time, 0),
        lastAccepted: Math.max(-1, ...accepted.map((cell) => cell.real)),
        detail: details,
    };
}

function compareScore(a: any, b: any) {
    return (
        (b.accept || 0) - (a.accept || 0)
        || (a.time || 0) - (b.time || 0)
        || (a.lastAccepted ?? -1) - (b.lastAccepted ?? -1)
    );
}

export function markedName(name: string, unrank?: boolean) {
    return unrank ? `${name}★` : name;
}

export function compare(a: any, b: any) {
    return compareScore(a, b) || a.uid - b.uid;
}

export function ranked(rows: any[]) {
    const sorted = [...rows].sort(compare);
    let rank = 0;
    let officialCount = 0;
    let officialRank = 0;
    return sorted.map((row, index) => {
        if (!index || compareScore(row, sorted[index - 1])) {
            rank = index + 1;
            officialRank = officialCount + 1;
        }
        if (!row.unrank) officialCount++;
        return { ...row, rank, officialRank: row.unrank ? null : officialRank };
    });
}

export function buildRows(tdoc: any, statuses: any[], frozen: boolean, scope: 'all' | 'official' = 'all') {
    return ranked(statuses
        .filter((row) => row.attend && !row.registrationCancelled && (scope === 'all' || !row.unrank))
        .map((row) => ({ ...row, ...score(tdoc, row.journal || [], frozen ? tdoc.lockAt : undefined) })));
}

export function stats(tdoc: any, journal: Entry[]) {
    const full = score(tdoc, journal);
    const frozen = tdoc.lockAt && !tdoc.unlocked && +tdoc.lockAt <= Date.now();
    const visible = frozen ? score(tdoc, journal, tdoc.lockAt) : full;
    return {
        accept: visible.accept,
        time: visible.time,
        lastAccepted: visible.lastAccepted,
        detail: full.detail,
        display: visible.detail,
        arenaFull: { accept: full.accept, time: full.time, lastAccepted: full.lastAccepted },
    };
}

/** Do not publish personal rating changes from a live, frozen or unfinished onsite result. */
export function ratingReady(tdoc: any, rows: any[], now = Date.now()) {
    const start = +tdoc.beginAt;
    const end = +tdoc.endAt;
    if (
        !Number.isFinite(start)
        || !Number.isFinite(end)
        || end <= start
        || now < end
        || (tdoc.lockAt && !tdoc.unlocked && +tdoc.lockAt <= now)
    ) { return false; }
    let submitted = false;
    for (const row of rows) {
        if (!row.attend || row.registrationCancelled || row.unrank) continue;
        for (const entry of row.journal || []) {
            const stamp = submissionTime(entry || {});
            if (!Number.isFinite(stamp)) return false;
            if (!tdoc.pids.includes(entry.pid) || stamp < start || stamp >= end) continue;
            if (!Object.hasOwn(verdicts, entry.status) || pendingStatuses.has(entry.status)) return false;
            if (!excludedStatuses.has(entry.status)) submitted = true;
        }
    }
    return submitted;
}

/** A rejudge resets the record before its final verdict replaces the journal entry. */
export function finalizedSnapshot(tdoc: any, rows: any[], records: any[], scope: 'all' | 'ranked' = 'all') {
    const entries = new Map<string, { pid: number, status: number, uid: number }>();
    const archived = new Set<string>();
    const members = new Set<number>();
    const hex = (id: any) => id?.toHexString?.() || String(id || '');
    const inWindow = (entry: any) => {
        const stamp = submissionTime(entry);
        return Number.isFinite(stamp) && stamp >= +tdoc.beginAt && stamp < +tdoc.endAt && tdoc.pids.includes(entry.pid);
    };
    for (const row of rows) {
        const active = row.attend && !row.registrationCancelled && (scope === 'all' || !row.unrank);
        if (active) for (const uid of row.members?.length ? row.members : [row.uid]) members.add(uid);
        for (const entry of row.journal || []) {
            if (!inWindow(entry)) continue;
            const id = hex(entry.rid);
            if (!active) {
                archived.add(id);
                continue;
            }
            if (!Object.hasOwn(verdicts, entry.status) || pendingStatuses.has(entry.status)) return false;
            const previous = entries.get(id);
            if (previous && (previous.uid !== row.uid || previous.pid !== entry.pid || previous.status !== entry.status)) { return false; }
            entries.set(id, { uid: row.uid, pid: entry.pid, status: entry.status });
        }
    }
    const matched = new Set<string>();
    for (const record of records) {
        if (!inWindow(record)) continue;
        const id = hex(record._id);
        const entry = entries.get(id);
        if (entry) {
            if (entry.pid !== record.pid || entry.status !== record.status || pendingStatuses.has(record.status)) { return false; }
            matched.add(id);
        } else if (!archived.has(id) && members.has(record.uid)) {
            // A new submission may exist before its initial journal update commits.
            return false;
        }
    }
    return matched.size === entries.size;
}
