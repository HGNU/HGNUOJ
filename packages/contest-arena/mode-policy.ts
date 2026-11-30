export const ONSITE_RULE = 'icpc_domjudge';
export const MODE_LEAD_MS = 20 * 60 * 1000;

export function modeWindow(tdoc: { rule: string, beginAt: Date | number, endAt: Date | number }, now = Date.now()) {
    const startsAt = +tdoc.beginAt - MODE_LEAD_MS;
    const endsAt = +tdoc.endAt;
    return {
        startsAt,
        active:
            tdoc.rule === ONSITE_RULE
            && Number.isFinite(startsAt)
            && Number.isFinite(endsAt)
            && endsAt > +tdoc.beginAt
            && now >= startsAt
            && now < endsAt,
    };
}

export function modeWindowsOverlap(
    a: { rule: string, beginAt: Date | number, endAt: Date | number },
    b: { rule: string, beginAt: Date | number, endAt: Date | number },
) {
    if (a.rule !== ONSITE_RULE || b.rule !== ONSITE_RULE) return false;
    const aBegin = +a.beginAt;
    const aEnd = +a.endAt;
    const bBegin = +b.beginAt;
    const bEnd = +b.endAt;
    if (
        !Number.isFinite(aBegin) || !Number.isFinite(aEnd) || aEnd <= aBegin
        || !Number.isFinite(bBegin) || !Number.isFinite(bEnd) || bEnd <= bBegin
    ) { return false; }
    const aStart = aBegin - MODE_LEAD_MS;
    const bStart = bBegin - MODE_LEAD_MS;
    return aStart < bEnd && bStart < aEnd;
}

export function selectActiveMode<T extends { active: boolean, startsAt: number, tdoc: { docId: any } }>(
    candidates: T[],
): T | null {
    if (!candidates.length) return null;
    const active = candidates.filter((c) => c.active);
    const pool = active.length ? active : candidates;
    return [...pool].sort((x, y) => x.startsAt - y.startsAt || String(x.tdoc.docId).localeCompare(String(y.tdoc.docId)))[0];
}

export function identityKey(className: string, name: string) {
    return JSON.stringify([className.trim(), name.trim()]);
}

export function canReuseTeamRoster(
    previous: { members?: number[], journal?: unknown[], hasClarifications?: boolean } | null | undefined,
    members: number[],
) {
    if (!previous?.journal?.length && !previous?.hasClarifications) return true;
    if (!previous.members?.length) return false;
    const old = new Set(previous.members);
    const current = new Set(members);
    return old.size === current.size && [...old].every((uid) => current.has(uid));
}
