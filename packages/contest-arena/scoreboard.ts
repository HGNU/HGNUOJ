/** Presentation data for the DOMjudge 9 scoreboard; scoring remains in scoring.ts. */
export const problemColors = [
    '#ff0000',
    '#8cff00',
    '#0062ff',
    '#8400ff',
    '#000000',
    '#a6fff9',
    '#f6ff00',
    '#00ffa2',
    '#00aeff',
    '#ff00d4',
];

export function scoreboardAffiliation(memberClasses: unknown[]) {
    const classes = [...new Set(memberClasses.filter(Boolean))];
    // Match the formal cohort classifier in Hydro's native ranking (stu.info.class).
    const formalClass = /^[\u4E00-\u9FA5]{2,4}[12][0-9](?:0[1-9]|1[0-9])$/;
    return {
        organization: classes.join(' / ') || '未填写班级',
        localSchool: classes.some((value) => typeof value === 'string' && formalClass.test(value)),
    };
}

export function safeLogo(value: unknown) {
    if (typeof value !== 'string' || value.length > 1000) return '';
    if (/^\/(?!\/)[^\s\\]*$/.test(value)) return value;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch {
        return '';
    }
}

export function awardCount(value: unknown) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 10000 ? value : 0;
}

export function medalCounts(value: any = {}) {
    return { gold: awardCount(value?.gold), silver: awardCount(value?.silver), bronze: awardCount(value?.bronze) };
}

export function avatarImage(value: string, gravatar = false) {
    const normalized = value.startsWith('//') ? `https:${value}` : value.replace(/^http:\/\//i, 'https://');
    // Some legacy mirrors ignore d=404 and return a generic placeholder instead.
    if (gravatar && normalized.startsWith('https://')) {
        const hash = normalized.match(/\/avatar\/([a-f0-9]{32})(?:[/?#]|$)/i)?.[1];
        return hash ? `https://www.gravatar.com/avatar/${hash}?d=404&s=64` : '/arena-assets/logo/hgnu-logo.png';
    }
    return safeLogo(normalized.replace(/([?&])d=mm(?=&|$)/g, '$1d=404')) || '/arena-assets/logo/hgnu-logo.png';
}

export function medalFor(row: any, medals: ReturnType<typeof medalCounts>) {
    const rank = row.officialRank ?? row.rank;
    if (!row.accept || row.unrank || typeof rank !== 'number') return '';
    let cutoff = 0;
    for (const kind of ['gold', 'silver', 'bronze'] as const) {
        cutoff += medals[kind];
        if (rank <= cutoff) return kind;
    }
    return '';
}

export function badgeTextColor(color: string) {
    const raw = color.replace('#', '');
    const rgb =
        (raw.length <= 4
            ? raw
                .slice(0, 3)
                .split('')
                .map((v) => v + v)
            : raw.match(/../g)?.slice(0, 3)) || [];
    const values = rgb.map((v) => Number.parseInt(v, 16));
    return (values[0] * 299 + values[1] * 587 + values[2] * 114) / 1000 >= 128 ? '#000000' : '#ffffff';
}

export function summarize(rows: any[], problemCount: number) {
    return Array.from({ length: problemCount }, (_, index) => {
        const cells = rows.map((row) => row.cells[index]);
        const solved = cells.filter((cell) => cell.correct);
        return {
            solved: solved.length,
            rejected: cells.reduce((sum, cell) => sum + cell.attempts, 0),
            pending: cells.reduce((sum, cell) => sum + cell.pending, 0),
            first: solved.length ? Math.min(...solved.map((cell) => cell.time)) : null,
        };
    });
}
