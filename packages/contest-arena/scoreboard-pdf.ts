import { dirname, join } from 'node:path';

interface Board {
    title: string;
    updatedText: string;
    before: boolean;
    ended: boolean;
    frozen: boolean;
    realtime: boolean;
    problems: { label: string, color: string, textColor: string }[];
    rows: {
        uid: number;
        rank: number;
        name: string;
        organization: string;
        solved: number;
        penalty: number;
        medal: string;
        cells: { correct: boolean, first: boolean, submissions: number, pending: number, time: number | null }[];
    }[];
    totalSolved: number;
    summary: { solved: number, rejected: number, pending: number, first: number | null }[];
}

const medals = { gold: ['金牌', '#a86300'], silver: ['银牌', '#586675'], bronze: ['铜牌', '#995d40'] };
const margin = 25;
const nameWidth = 166;
const identityWidth = 40 + nameWidth + 38 + 50;
const maxProblemColumns = 12;

export async function scoreboardPdf(board: Board, label: string, images: Map<number, { bytes: Buffer }>) {
    const PDFDocument: typeof import('pdfkit') = require('pdfkit');
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, autoFirstPage: false,
        info: { Title: `${board.title} · ${label}`, Author: 'HGNUOJ' } });
    const chunks: Buffer[] = [];
    const finished = new Promise<Buffer>((resolve, reject) => {
        doc.on('data', (chunk) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
    const fonts = join(dirname(require.resolve('@embedpdf/fonts-sc')), '../fonts');
    doc.registerFont('regular', join(fonts, 'NotoSansHans-Regular.otf'));
    doc.registerFont('bold', join(fonts, 'NotoSansHans-Bold.otf'));
    const pictureSources = new Map<Buffer, string>();
    let page = 0;
    let y = 0;
    const center = (value: string | number, x: number, top: number, width: number, size = 9, color = '#182430') =>
        doc.fontSize(size).fillColor(color).text(String(value), x, top, { width, align: 'center', lineBreak: false });
    const rule = (top: number, color: string) => doc.moveTo(margin, top).lineTo(doc.page.width - margin, top).lineWidth(0.6).stroke(color);
    const status = board.frozen ? (board.realtime ? '裁判实时榜 · 公开榜已封榜' : '公开封榜')
        : board.before ? '未开赛' : board.ended ? '已结束' : '比赛进行中';

    const problemX = margin + identityWidth;
    function header(problems: Board['problems']) {
        doc.addPage();
        page++;
        const width = doc.page.width - 2 * margin;
        const cellWidth = (width - identityWidth) / Math.max(1, problems.length);
        doc.font('bold').fontSize(17).fillColor('#142b40');
        doc.text(board.title, margin, 16, { width, height: 44, ellipsis: true });
        y = Math.max(46, doc.y + 3);
        const range = board.problems.length > maxProblemColumns ? `   ·   题目 ${problems[0].label}–${problems.at(-1).label}` : '';
        doc.font('regular').fontSize(9).fillColor('#465666')
            .text(`${label}   ·   ${status}   ·   ${board.rows.length} 人 / 队${range}`, margin, y, { lineBreak: false });
        doc.text(board.updatedText, margin, y, { width, align: 'right', lineBreak: false });
        y += 19;
        doc.rect(margin, y, width, 23).fill('#eef2f5');
        doc.font('bold');
        center('名次', margin, y + 5, 40);
        doc.fontSize(9).text('参赛者 / 班级', margin + 44, y + 5, { lineBreak: false });
        center('过题', problemX - 88, y + 5, 38);
        center('罚时', problemX - 50, y + 5, 50);
        for (const [i, problem] of problems.entries()) {
            const x = problemX + i * cellWidth;
            doc.roundedRect(x + (cellWidth - 25) / 2, y + 3, 25, 17, 3).fill(problem.color);
            center(problem.label, x, y + 4, cellWidth, 10, problem.textColor);
        }
        y += 23;
        rule(y, '#8796a3');
        doc.font('regular').fontSize(8).fillColor('#51606d');
        doc.text('罚时单位为分钟　·　合计按通过 / 错误 / 待评统计', margin, doc.page.height - 22, { lineBreak: false });
        doc.text(`第 ${page} 页`, margin, doc.page.height - 22, { width, align: 'right', lineBreak: false });
        return cellWidth;
    }

    // Repeat the identity and score columns when a large problem set spans several sheets.
    for (let start = 0; start < Math.max(1, board.problems.length); start += maxProblemColumns) {
        const problems = board.problems.slice(start, start + maxProblemColumns);
        const cellWidth = header(problems);
        for (const row of board.rows) {
            const nameX = margin + 67;
            const textWidth = nameWidth - 31;
            doc.font('bold').fontSize(10);
            const nameHeight = doc.heightOfString(row.name, { width: textWidth });
            doc.font('regular').fontSize(8);
            const classHeight = doc.heightOfString(row.organization, { width: textWidth });
            const height = Math.max(32, nameHeight + classHeight + 8);
            if (y + height > doc.page.height - 33) header(problems);
            const mid = y + height / 2;
            doc.font('bold');
            center(row.rank, margin, mid - (row.medal ? 11 : 7), 40, 10);
            if (row.medal) {
                const [caption, color] = medals[row.medal];
                center(caption, margin, mid + 2, 40, 7.5, color);
            }
            const bytes = images.get(row.uid)?.bytes;
            if (bytes) {
                if (!pictureSources.has(bytes)) pictureSources.set(bytes, `data:image/png;base64,${bytes.toString('base64')}`);
                doc.image(pictureSources.get(bytes), margin + 42, mid - 10, { fit: [20, 20], align: 'center', valign: 'center' });
            }
            const nameY = mid - (nameHeight + classHeight) / 2;
            doc.font('bold').fontSize(10).fillColor('#15212b').text(row.name, nameX, nameY, { width: textWidth });
            doc.font('regular').fontSize(8).fillColor('#546270').text(row.organization, nameX, nameY + nameHeight, { width: textWidth });
            doc.font('bold');
            center(row.solved, problemX - 88, mid - 7, 38, 10);
            doc.font('regular');
            center(row.penalty, problemX - 50, mid - 7, 50, 10);
            for (const [i, cell] of row.cells.slice(start, start + problems.length).entries()) {
                if (!cell.submissions && !cell.pending) continue;
                const x = problemX + i * cellWidth;
                const fill = cell.first ? '#1daa1d' : cell.correct ? '#60e760' : cell.pending ? '#abb8ff' : '#ef9292';
                doc.rect(x + 1, y + 1, cellWidth - 2, height - 2).fill(fill);
                center(cell.correct ? `${cell.time}′` : cell.pending ? '待评' : '未通过', x, mid - 12, cellWidth);
                const tries = cell.pending ? `${cell.submissions} + ${cell.pending}?` : `${cell.submissions} 次`;
                center(cell.first ? `首解 · ${tries}` : tries, x, mid + 1, cellWidth, 7);
            }
            y += height;
            rule(y, '#c6d0d6');
        }
        if (y + 31 > doc.page.height - 33) header(problems);
        doc.font('bold').fontSize(9).fillColor('#23394b').text('合计', margin + 5, y + 6, { lineBreak: false });
        center(board.totalSolved, problemX - 88, y + 5, 38);
        doc.font('regular');
        for (const [i, item] of board.summary.slice(start, start + problems.length).entries()) {
            const x = problemX + i * cellWidth;
            center(`${item.solved} / ${item.rejected} / ${item.pending}`, x, y + 3, cellWidth, 7);
            if (item.first !== null) center(`首解 ${item.first}′`, x, y + 14, cellWidth, 7);
        }
    }
    doc.end();
    return finished;
}
