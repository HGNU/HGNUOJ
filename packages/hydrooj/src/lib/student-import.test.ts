const test = require('node:test');
const assert = require('node:assert/strict');
const { studentPassword, studentRowsFromText, normalizeStudentRows, studentImportAccount, studentAccountGender } = require('./student-import.ts');
const { validStudentClass, validStudentId } = require('./student-info.ts');

test('student metadata supports external schools and alphanumeric identifiers while retaining bounds', () => {
    for (const value of ['软工2601', '湖北经济学院', 'HBUE ACM 2026']) assert(validStudentClass(value));
    for (const value of ['2026310000001', 'HBUE001', 'HBUE-001', 'HBUE_001', '000001']) assert(validStudentId(value));
    for (const value of ['', ' ', 'x'.repeat(101), '学校\n姓名', '学校\0', '<script>']) assert(!validStudentClass(value));
    for (const value of ['', 'HBUE 001', 'HBUE/001', '-001', 'x'.repeat(65), 'HBUE\n001']) assert(!validStudentId(value));
});

test('QQ numbers determine both the registered email and QQ avatar, with no alternate email provider', () => {
    assert.deepEqual(studentImportAccount(' 12345678 '), { avatar: 'qq:12345678', qq: '12345678', email: '12345678@qq.com' });
    assert.equal(studentImportAccount('12345678901234567890').email, '12345678901234567890@qq.com');
    for (const invalid of ['', '1234', '012345', '12345@qq.com', 'student@qq.com', '12345.6', '1e10', '123456789012345678901']) {
        assert.throws(() => studentImportAccount(invalid));
    }
});

test('random student passwords are eight lowercase letters and digits with both character classes and no batch duplicates', () => {
    const used = new Set();
    for (let i = 0; i < 1000; i++) {
        const password = studentPassword(undefined, used);
        assert.match(password, /^[a-z0-9]{8}$/);
        assert.match(password, /[a-z]/);
        assert.match(password, /[0-9]/);
    }
    assert.equal(used.size, 1000);
    assert.equal(studentPassword(12).length, 12);
    for (const length of [0, 6, 7, 33, 8.5, '8']) assert.throws(() => studentPassword(length));
});

test('name-first CSV, Excel tab paste and quoted passwords preserve six columns and blank passwords', () => {
    const row = '张三,student,,软工2601,2026310000001,12345678';
    assert.equal(studentRowsFromText(row)[0].password, '');
    assert.equal(studentRowsFromText(row.replaceAll(',', '\t'))[0].stuid, '2026310000001');
    assert.equal(studentRowsFromText('张三,student,"abc,12""34",软工2601,2026310000001,12345678')[0].password, 'abc,12"34');
    assert.equal(studentRowsFromText(`\uFEFF姓名,用户名,密码,班级,学号,QQ号\r\n${row}\r\n`)[0].qq, '12345678');
    for (const invalid of ['a,b', 'a,b,c,d,e,f,g,h', 'a,b,"bad,c,d,e', 'a,b,"bad"oops,c,d,e']) { assert.throws(() => studentRowsFromText(invalid)); }
});

test('header-based text import preserves each field in both new and previously downloaded templates', () => {
    const current = studentRowsFromText('姓名,用户名,密码,班级,学号,QQ号\n张三,student,abc123,学校,HBUE001,12345678');
    const previous = studentRowsFromText('QQ号,用户名,密码,姓名,班级,学号\n12345678,student,abc123,张三,学校,HBUE001');
    assert.deepEqual(previous, current);
    assert.deepEqual(current[0], { realname: '张三', username: 'student', password: 'abc123', classname: '学校', stuid: 'HBUE001', qq: '12345678' });
    assert.throws(() => studentRowsFromText('姓名,用户名,密码,班级,QQ号,QQ号\n张三,student,abc123,学校,12345678,12345678'));
    assert.throws(() => studentRowsFromText('姓名,用户名,密码,班级,学号,QQ号,额外列\n张三,student,abc123,学校,HBUE001,12345678,x'));
});

test('input normalization preserves textual identifiers, trims values and ignores empty rows including a password-only row', () => {
    const rows = normalizeStudentRows([
        { qq: ' 12345678 ', email: 'spoof@example.com', avatar: 'gravatar:spoof@example.com',
            username: 'student', stuid: '2026000000001', password: ' keepme1 ' },
        {},
        { password: 'unused12' },
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].qq, '12345678');
    assert.equal(rows[0].email, undefined);
    assert.equal(rows[0].avatar, undefined);
    assert.equal(rows[0].password, 'keepme1');
    assert.equal(rows[0].stuid, '2026000000001');
    assert.throws(() => normalizeStudentRows([{ key: '1' }, { key: '1' }]));
    assert.throws(() => normalizeStudentRows([{ stuid: 2026000000001 }]));
    assert.throws(() => normalizeStudentRows(Array.from({ length: 1001 }, () => ({}))));
});

test('optional gender column supports old spreadsheets and maps to account values', () => {
    const header = '姓名,用户名,密码,班级,学号,QQ号,性别';
    const row = '张三,student,abc123,学校,HBUE001,12345678';
    assert.equal(studentRowsFromText(`${header}\n${row},男`)[0].gender, '男');
    assert.equal(studentRowsFromText(`${row},女`)[0].gender, '女');
    assert.equal(studentRowsFromText(row)[0].gender, undefined);
    assert.equal(studentAccountGender('男'), 0);
    assert.equal(studentAccountGender('女'), 1);
    assert.equal(studentAccountGender(''), undefined);
    assert.throws(() => studentAccountGender('无效'), /性别/);
});
