import { randomInt } from 'crypto';
import { USER_GENDER_FEMALE, USER_GENDER_MALE } from '@hydrooj/common/status';

export const studentImportFields = ['realname', 'username', 'password', 'classname', 'stuid', 'qq', 'gender'] as const;
export const studentImportHeaders = ['姓名', '用户名', '密码', '班级', '学号', 'QQ号', '性别'];
export const studentExportFields = ['realname', 'username', 'password', 'classname', 'stuid', 'email', 'gender'] as const;
export const studentExportHeaders = ['姓名', '用户名', '密码', '班级', '学号', '邮箱', '性别'];
export const studentImportLimit = 1000;
export type StudentImportField = (typeof studentImportFields)[number];
export type StudentImportRow = Record<StudentImportField, string> & { key: string };

export function studentColumnsFromHeaders(headers: string[]): StudentImportField[] {
    const expected = headers.length === studentImportHeaders.length - 1
        ? studentImportHeaders.slice(0, -1)
        : studentImportHeaders;
    if (headers.length !== expected.length || new Set(headers).size !== headers.length
        || !headers.every((header) => expected.includes(header))) {
        throw new Error(`请使用导入模板，第一行依次为：${studentImportHeaders.join('、')}`);
    }
    return headers.map((header) => studentImportFields[studentImportHeaders.indexOf(header)]);
}

export function studentAccountGender(value: string) {
    if (value === '') return undefined;
    if (value === '男') return USER_GENDER_MALE;
    if (value === '女') return USER_GENDER_FEMALE;
    throw new Error('性别请填写“男”或“女”，也可留空');
}

export function studentImportAccount(input: string) {
    const qq = input.trim();
    if (!/^[1-9]\d{4,19}$/.test(qq)) throw new Error('QQ号应为 5 至 20 位数字，且不能以 0 开头');
    return { qq, email: `${qq}@qq.com`, avatar: `qq:${qq}` };
}

export function studentPassword(length = 8, used = new Set<string>()) {
    if (!Number.isSafeInteger(length) || length < 8 || length > 32) throw new Error('随机密码长度应为 8 至 32 位');
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let password: string;
    do {
        password = Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('');
    } while (!/[a-z]/.test(password) || !/[0-9]/.test(password) || used.has(password));
    used.add(password);
    return password;
}

function splitLine(line: string) {
    const delimiter = line.includes('\t') ? '\t' : ',';
    const cells: string[] = [];
    let cell = '';
    let quoted = false;
    let closed = false;
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (quoted) {
            if (char !== '"') cell += char;
            else if (line[i + 1] === '"') {
                cell += '"';
                i++;
            } else {
                quoted = false;
                closed = true;
            }
        } else if (char === delimiter) {
            cells.push(cell.trim());
            cell = '';
            closed = false;
        } else if (char === '"' && !cell.trim() && !closed) {
            cell = '';
            quoted = true;
        } else if (char === '"' || (closed && char.trim())) throw new Error('引号格式错误，请检查本行');
        else if (!closed) cell += char;
    }
    if (quoted) throw new Error('引号未闭合，不支持在单元格内换行');
    cells.push(cell.trim());
    return cells;
}

export function studentRowsFromText(text: unknown) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error('导入内容不能超过 4 MiB');
    const rows: Record<string, string>[] = [];
    let columns: readonly StudentImportField[];
    for (const [i, line] of text
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .entries()) {
        if (!line.trim()) continue;
        let cells: string[];
        try {
            cells = splitLine(line);
        } catch (error) {
            throw new Error(`第 ${i + 1} 行：${error.message}`);
        }
        if (!columns && !rows.length && cells.includes('QQ号')) {
            columns = studentColumnsFromHeaders(cells);
            continue;
        }
        const rowColumns = columns || (cells.length === studentImportFields.length - 1
            ? studentImportFields.slice(0, -1)
            : studentImportFields);
        if (cells.length !== rowColumns.length) throw new Error(`第 ${i + 1} 行列数不匹配：${studentImportHeaders.join('、')}`);
        rows.push(Object.fromEntries(rowColumns.map((key, index) => [key, cells[index]])));
        if (rows.length > studentImportLimit) throw new Error(`一次最多导入 ${studentImportLimit} 名学生`);
    }
    return rows;
}

export function normalizeStudentRows(input: unknown): StudentImportRow[] {
    if (!Array.isArray(input) || input.length > studentImportLimit) throw new Error(`一次最多导入 ${studentImportLimit} 名学生`);
    if (Buffer.byteLength(JSON.stringify(input)) > 4 * 1024 * 1024) throw new Error('导入内容不能超过 4 MiB');
    const keys = new Set<string>();
    return input
        .map((item, index) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`第 ${index + 1} 行格式错误`);
            const row = { key: String(item.key ?? index + 1) } as StudentImportRow;
            if (!row.key || row.key.length > 64 || keys.has(row.key)) throw new Error('行标识无效或重复，请刷新后重新导入');
            keys.add(row.key);
            for (const field of studentImportFields) {
                const value = item[field] ?? '';
                if (typeof value !== 'string' || value.length > 1000) throw new Error(`第 ${index + 1} 行存在无效或过长的字段`);
                row[field] = value.trim();
            }
            return row;
        })
        .filter((row) => studentImportFields.some((key) => key !== 'password' && row[key]));
}
