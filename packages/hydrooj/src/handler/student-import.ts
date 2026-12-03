/* eslint-disable no-await-in-loop -- Create each account independently and report partial failures. */
import { randomBytes, timingSafeEqual } from 'crypto';
import { readFileSync } from 'fs';
import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import { Context } from '../context';
import { ValidationError } from '../error';
import avatar from '../lib/avatar';
import {
    normalizeStudentRows,
    studentAccountGender,
    studentColumnsFromHeaders,
    studentExportFields,
    studentExportHeaders,
    studentImportAccount,
    studentImportFields,
    studentImportHeaders,
    studentImportLimit,
    StudentImportRow,
    studentPassword,
    studentRowsFromText,
} from '../lib/student-import';
import { validStudentClass, validStudentId } from '../lib/student-info';
import { PRIV } from '../model/builtin';
import StudentModel from '../model/stuinfo';
import user from '../model/user';
import { Handler, Types } from '../service/server';

function csrf(handler: Handler) {
    handler.session.studentImportCsrf ||= randomBytes(24).toString('hex');
    return handler.session.studentImportCsrf;
}

export class SystemStudentImportHandler extends Handler {
    async prepare() {
        this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
        this.response.addHeader('Cache-Control', 'private, no-store');
        if (this.request.method.toLowerCase() === 'post') {
            const got = Buffer.from(String(this.request.body.csrf || ''));
            const want = Buffer.from(csrf(this));
            if (!got.length || got.length !== want.length || !timingSafeEqual(got, want)) {
                throw new ValidationError('页面已过期，请刷新后重试');
            }
        }
    }

    async get() {
        if (this.request.query.template === '1') {
            const workbook = new ExcelJS.Workbook();
            workbook.addWorksheet('学生用户').addRow(studentImportHeaders);
            this.binary(Buffer.from(await workbook.xlsx.writeBuffer()), '学生用户导入模板.xlsx');
            this.response.type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            return;
        }
        this.response.body = { studentImportCsrf: csrf(this) };
        this.response.template = 'manage_student_import.html';
    }

    async loadFile() {
        const file = this.request.files?.file;
        if (!file || Array.isArray(file) || file.size > 4 * 1024 * 1024) throw new Error('请选择不超过 4 MiB 的 Excel 或文本文件');
        const bytes = readFileSync(file.filepath);
        if (/\.(?:csv|tsv|txt)$/i.test(file.originalFilename || '')) return studentRowsFromText(bytes.toString('utf8'));
        if (!/\.xlsx$/i.test(file.originalFilename || '')) throw new Error('支持 .xlsx、UTF-8 CSV 或 TSV 文件');
        const entries = new AdmZip(bytes).getEntries();
        if (entries.length > 5000 || entries.reduce((n, entry) => n + entry.header.size, 0) > 32 * 1024 * 1024) { throw new Error('Excel 内容过大'); }
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(bytes as any);
        const sheet = workbook.worksheets[0];
        if (!sheet || sheet.rowCount > studentImportLimit + 1) throw new Error(`一次最多导入 ${studentImportLimit} 名学生`);
        const scalar = (row: number, column: number, field = '') => {
            const value = sheet.getCell(row, column).value;
            if (value === undefined || value === null) return '';
            if (typeof value === 'string') return value.trim();
            if (typeof value === 'number') {
                if (['qq', 'stuid'].includes(field) && (!Number.isSafeInteger(value) || value < 0)) {
                    throw new Error(`第 ${row} 行的QQ号或学号精度不安全，请在 Excel 中使用文本填写`);
                }
                return String(value);
            }
            if (typeof value === 'object' && 'richText' in value) {
                return value.richText
                    .map((part) => part.text)
                    .join('')
                    .trim();
            }
            throw new Error(`第 ${row} 行第 ${column} 列请填写文本，不支持公式`);
        };
        const headers = studentImportFields.map((_, i) => scalar(1, i + 1));
        if (!headers.at(-1)) headers.pop();
        const columns = studentColumnsFromHeaders(headers);
        const rows = [];
        for (let n = 2; n <= sheet.rowCount; n++) { rows.push(Object.fromEntries(columns.map((field, i) => [field, scalar(n, i + 1, field)]))); }
        return rows;
    }

    async post() {
        const body = this.request.body;
        const action = String(body.action || 'preview');
        try {
            if (this.request.files?.avatar) throw new Error('学生导入不支持上传统一头像');
            if (action === 'random') {
                if (!Number.isSafeInteger(body.count) || body.count < 1 || body.count > studentImportLimit) { throw new Error('密码生成数量无效'); }
                const used = new Set<string>();
                this.response.body = { passwords: Array.from({ length: body.count }, () => studentPassword(8, used)) };
                return;
            }
            if (action === 'load') {
                const input = this.request.files?.file ? await this.loadFile() : studentRowsFromText(body.students);
                this.response.body = { rows: normalizeStudentRows(input) };
                return;
            }
            if (action === 'export') {
                const rows = normalizeStudentRows(body.rows);
                const workbook = new ExcelJS.Workbook();
                const sheet = workbook.addWorksheet('学生账号');
                sheet.addRow(studentExportHeaders);
                for (const row of rows) {
                    const account = { ...row, email: studentImportAccount(row.qq).email };
                    sheet.addRow(studentExportFields.map((field) => account[field]));
                }
                this.binary(Buffer.from(await workbook.xlsx.writeBuffer()), '已创建学生账号.xlsx');
                this.response.type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
                return;
            }
            if (!['preview', 'import'].includes(action)) throw new Error('不支持的操作');
            const input = typeof body.rows === 'string' ? JSON.parse(body.rows) : body.rows;
            const rows = normalizeStudentRows(input ?? studentRowsFromText(body.students));
            if (!rows.length) throw new Error('请至少填写一名学生的信息');
            const passwords = new Set(rows.map((row) => row.password).filter(Boolean));
            for (const row of rows) {
                if (!row.password && (body.randomPassword === true || body.randomPassword === 'true')) {
                    row.password = studentPassword(8, passwords);
                }
            }
            await this.process(rows, action === 'preview');
        } catch (error) {
            throw new ValidationError(error.message);
        }
    }

    async process(rows: StudentImportRow[], draft: boolean) {
        const seen = { qq: new Set<string>(), username: new Set<string>(), stuid: new Set<string>() };
        const results: any[] = [];
        let created = 0;
        for (const row of rows) {
            const issues: { field: string, message: string }[] = [];
            const fail = (field: string, message: string) => issues.push({ field, message });
            let account: ReturnType<typeof studentImportAccount>;
            try {
                account = studentImportAccount(row.qq);
            } catch (error) {
                fail('qq', error.message);
            }
            let gender: number | undefined;
            try {
                gender = studentAccountGender(row.gender);
            } catch (error) {
                fail('gender', error.message);
            }
            if (!row.username || !Types.Username[1](row.username)) fail('username', '用户名应为 3 至 31 个字符，或两个汉字');
            if (!row.password || !Types.Password[1](row.password)) fail('password', '请填写 6 至 255 位密码，或开启随机密码');
            if (!/^[\u4E00-\u9FA5]{2,4}$/.test(row.realname)) fail('realname', '姓名应为 2 至 4 个汉字');
            if (!validStudentClass(row.classname)) fail('classname', '请填写 1 至 100 个字符的班级、学校或组织名称，不可含换行或控制字符');
            if (!validStudentId(row.stuid)) fail('stuid', '学号需为 1 至 64 位字母或数字，可包含横线和下划线');
            if (!issues.length) {
                const keys = { qq: account.qq, username: row.username.toLowerCase(), stuid: row.stuid };
                for (const [field, key] of Object.entries(keys)) {
                    if (seen[field].has(key)) fail(field, `${{ qq: 'QQ号', username: '用户名', stuid: '学号' }[field]}在本批次重复`);
                }
                if (!issues.length) {
                    if (await user.getByEmail('system', account.email)) fail('qq', '该QQ号对应的邮箱已注册，不会修改已有账号');
                    if (await user.getByUname('system', row.username)) fail('username', '用户名已存在，不会修改已有账号');
                    if (await StudentModel.getStuInfoByStuId(row.stuid)) fail('stuid', '学号已存在，不会修改已有账号');
                }
                if (!issues.length) for (const [field, key] of Object.entries(keys)) seen[field].add(key);
            }
            let uid: number;
            const warnings: string[] = [];
            if (!draft && !issues.length) {
                try {
                    uid = await StudentModel.createAccount(
                        account.email,
                        row.username,
                        row.password,
                        {
                            name: row.realname,
                            class: row.classname,
                            stuid: row.stuid,
                        },
                        this.request.ip,
                    );
                    created++;
                } catch {
                    fail('', '创建失败，可能已被其他管理员导入，请重新预览后重试');
                }
                if (uid !== undefined) {
                    try {
                        await user.setById(uid, { qq: account.qq, avatar: account.avatar, ...(gender !== undefined ? { gender } : {}) });
                    } catch {
                        warnings.push('账号已创建，但头像和性别设置未保存，请在账号设置中重新设置');
                    }
                    try {
                        await this.ctx.parallel('student/imported', { _id: uid, mail: account.email });
                    } catch {
                        warnings.push('账号已创建，但 QQ 头像暂未加入下载队列');
                    }
                }
            }
            results.push({
                ...row,
                email: account?.email || '',
                issues,
                warnings,
                avatarUrl: uid ? avatar({ _id: uid, avatar: account.avatar, mail: account.email })
                    : account ? avatar(account.avatar).replace(/^\/\//, 'https://') : '',
                status: issues.length ? 'error' : draft ? 'ready' : 'created',
                ...(uid !== undefined ? { uid } : {}),
            });
        }
        this.response.body = {
            rows: results,
            created,
            ready: results.filter((row) => row.status === 'ready').length,
            errors: results.filter((row) => row.status === 'error').length,
            total: rows.length,
        };
    }
}

export function apply(ctx: Context) {
    ctx.Route('manage_student_import', '/manage/studentimport', SystemStudentImportHandler);
}
