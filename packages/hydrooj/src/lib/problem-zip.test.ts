export {};

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const fs = require('fs-extra');
const yaml = require('js-yaml');
const {
    buildProblemTemplateZip,
    normalizeCheckerFilename,
    parseSingleProblemPackage,
    resolveSingleProblemDir,
} = require('./problem-zip.ts');

async function withTempDir(fn) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'problem-zip-test-'));
    try {
        return await fn(dir);
    } finally {
        await fs.remove(dir);
    }
}

test('buildProblemTemplateZip builds a valid template ZIP that parses back as a single problem', async () => {
    const buf = buildProblemTemplateZip();
    assert(Buffer.isBuffer(buf));
    assert(buf.byteLength > 500);

    const zip = new AdmZip(buf);
    const names = zip.getEntries().map((e) => e.entryName);
    for (const expected of [
        'README-模板使用说明.md',
        'problem.yaml',
        'problem_zh.md',
        'testdata/config.yaml',
        'testdata/1.in',
        'testdata/1.ans',
        'testdata/2.in',
        'testdata/2.ans',
        'additional_file/README.txt',
    ]) {
        assert(names.includes(expected), `missing ${expected}`);
    }

    await withTempDir(async (dir) => {
        zip.extractAllTo(dir, true);
        const problemDir = await resolveSingleProblemDir(dir);
        assert.equal(problemDir, dir);

        const pkg = await parseSingleProblemPackage(problemDir, {
            defaultLang: 'zh',
            maxFiles: 100,
            maxTotalSize: 10 * 1024 * 1024,
        });
        assert.equal(pkg.title, 'A + B 问题（导入模板示例）');
        assert.deepEqual(pkg.tag, ['入门', '模板示例']);
        assert.equal(pkg.difficulty, 1);
        assert.equal(pkg.hidden, false);
        assert.equal(pkg.hasTestdata, true);
        assert.equal(pkg.hasAdditionalFiles, true);
        assert.equal(pkg.statements.length, 1);
        assert.equal(pkg.statements[0].lang, 'zh');
        assert.match(pkg.statements[0].content, /给定两个整数/);
        assert(pkg.testdataFiles.some((f) => f.name === 'config.yaml'));
        assert(pkg.testdataFiles.some((f) => f.name === '1.in'));
        assert(pkg.additionalFiles.some((f) => f.name === 'README.txt'));
    });
});

test('resolveSingleProblemDir handles root, single subfolder, __MACOSX, missing, and multi-problem errors', async () => {
    await withTempDir(async (dir) => {
        const sub = path.join(dir, '4031');
        const macosx = path.join(dir, '__MACOSX', '4031');
        await fs.ensureDir(sub);
        await fs.ensureDir(macosx);
        await fs.writeFile(path.join(sub, 'problem.yaml'), 'title: Single Sub\n');
        await fs.writeFile(path.join(macosx, 'problem.yaml'), 'title: Ignored\n');

        const resolved = await resolveSingleProblemDir(dir);
        assert.equal(resolved, sub);
    });

    await withTempDir(async (dir) => {
        await fs.ensureDir(path.join(dir, 'A'));
        await fs.ensureDir(path.join(dir, 'B'));
        await fs.writeFile(path.join(dir, 'A', 'problem.yaml'), 'title: A\n');
        await fs.writeFile(path.join(dir, 'B', 'problem.yaml'), 'title: B\n');
        await assert.rejects(
            () => resolveSingleProblemDir(dir),
            /检测到 2 道题目.*单题导入仅支持 1 道题/,
        );
    });

    await withTempDir(async (dir) => {
        await fs.writeFile(path.join(dir, 'README.txt'), 'empty');
        await assert.rejects(
            () => resolveSingleProblemDir(dir),
            /未找到 problem\.yaml/,
        );
    });
});

test('parseSingleProblemPackage normalizes .cpp checkers to .cc.cc17o2, preserves .cc.cc20o2, handles data collisions and limits', async () => {
    await withTempDir(async (dir) => {
        await fs.writeFile(path.join(dir, 'problem.yaml'), 'title: SPJ Test\npid: P9999\n');
        await fs.writeFile(path.join(dir, 'problem_zh.md'), '![fig](file://fig.png)\n@[PDF](file://statement.pdf)\n');
        await fs.ensureDir(path.join(dir, 'testdata'));
        await fs.ensureDir(path.join(dir, 'additional_file'));
        await fs.ensureDir(path.join(dir, 'data', 'sample'));
        await fs.ensureDir(path.join(dir, 'data', 'secret'));

        await fs.writeFile(path.join(dir, 'testdata', 'config.yaml'), 'time: 2s\nmemory: 256m\nchecker_type: kattis\nchecker: checker.cpp\n');
        await fs.writeFile(path.join(dir, 'testdata', 'checker.cpp'), 'int main() { return 42; }\n');
        await fs.writeFile(path.join(dir, 'data', 'sample', '001.in'), '1\n');
        await fs.writeFile(path.join(dir, 'data', 'sample', '001.ans'), '1\n');
        await fs.writeFile(path.join(dir, 'data', 'secret', '001.in'), '2\n');
        await fs.writeFile(path.join(dir, 'data', 'secret', '001.ans'), '2\n');
        await fs.writeFile(path.join(dir, 'additional_file', 'statement.pdf'), '%PDF-1.4\n');
        await fs.writeFile(path.join(dir, 'additional_file', 'fig.png'), 'PNG');

        const pkg = await parseSingleProblemPackage(dir, {
            defaultLang: 'zh',
            maxFiles: 50,
            maxTotalSize: 1024 * 1024,
        });

        assert.equal(pkg.pid, 'P9999');
        const tdNames = pkg.testdataFiles.map((f) => f.name);
        assert(tdNames.includes('checker.cc.cc17o2'));
        assert(!tdNames.includes('checker.cpp'));
        assert(tdNames.includes('sample_001.in'));
        assert(tdNames.includes('secret_001.in'));

        const cfgEntry = pkg.testdataFiles.find((f) => f.name === 'config.yaml');
        assert(cfgEntry?.buffer);
        const parsedCfg = yaml.load(cfgEntry.buffer.toString('utf8'));
        assert.equal(parsedCfg.checker, 'checker.cc.cc17o2');
        assert.equal(parsedCfg.checker_type, 'kattis');

        const addNames = pkg.additionalFiles.map((f) => f.name);
        assert(addNames.includes('statement.pdf'));
        assert(addNames.includes('fig.png'));

        // Limits enforced
        await assert.rejects(
            () => parseSingleProblemPackage(dir, { defaultLang: 'zh', maxFiles: 2, maxTotalSize: 1024 * 1024 }),
            /文件数量超出系统限制/,
        );
        await assert.rejects(
            () => parseSingleProblemPackage(dir, { defaultLang: 'zh', maxFiles: 50, maxTotalSize: 10 }),
            /文件总大小超出系统限制/,
        );
    });

    // Leave checker.cc.cc20o2 untouched
    const config20 = { checker_type: 'testlib', checker: 'checker.cc.cc20o2' };
    const map20 = new Map([['checker.cc.cc20o2', { name: 'checker.cc.cc20o2', size: 10 }]]);
    assert.equal(normalizeCheckerFilename(config20, map20), false);
    assert.equal(config20.checker, 'checker.cc.cc20o2');
    assert(map20.has('checker.cc.cc20o2'));
});

test('parseSingleProblemPackage handles statements manifest (source & file) and rejects missing files or symlinks', async () => {
    await withTempDir(async (dir) => {
        await fs.ensureDir(path.join(dir, 'additional_file'));
        await fs.writeFile(path.join(dir, 'problem_zh.md'), 'Manifest statement body\n');
        await fs.writeFile(path.join(dir, 'additional_file', 'statement.pdf'), '%PDF-1.4\n');
        await fs.writeFile(path.join(dir, 'problem.yaml'), [
            'title: Manifest Problem',
            'statements:',
            '  - name: zh.md',
            '    lang: zh',
            '    source: problem_zh.md',
            '  - name: statement.pdf',
            '    lang: zh',
            '    file: statement.pdf',
        ].join('\n'));

        const pkg = await parseSingleProblemPackage(dir, {
            defaultLang: 'zh',
            maxFiles: 20,
            maxTotalSize: 1024 * 1024,
        });
        assert.equal(pkg.title, 'Manifest Problem');
        assert.equal(pkg.statements.length, 2);
        assert.equal(pkg.statements[0].content, 'Manifest statement body\n');
        assert.equal(pkg.statements[1].file, 'statement.pdf');

        // Missing referenced additional file should fail
        await fs.remove(path.join(dir, 'additional_file', 'statement.pdf'));
        await assert.rejects(
            () => parseSingleProblemPackage(dir, { defaultLang: 'zh', maxFiles: 20, maxTotalSize: 1024 * 1024 }),
            /引用的附加文件不存在/,
        );
    });

    await withTempDir(async (dir) => {
        await fs.writeFile(path.join(dir, 'secret.txt'), 'secret\n');
        await fs.writeFile(path.join(dir, 'problem.yaml'), [
            'title: Symlink Test',
            'statements:',
            '  - name: zh.md',
            '    lang: zh',
            '    source: link.md',
        ].join('\n'));
        try {
            await fs.symlink(path.join(dir, 'secret.txt'), path.join(dir, 'link.md'));
        } catch {
            // Skip symlink subtest on filesystems that disallow symlinks
            return;
        }
        await assert.rejects(
            () => parseSingleProblemPackage(dir, { defaultLang: 'zh', maxFiles: 20, maxTotalSize: 1024 * 1024 }),
            /题面文件不存在/,
        );
    });
});
