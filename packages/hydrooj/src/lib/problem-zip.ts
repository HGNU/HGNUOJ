import { constants as fsConstants, promises as fsPromises } from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import type fs from 'fs-extra';
import * as yaml from 'js-yaml';
import { ProblemConfigFile, ProblemType } from '@hydrooj/common';
import { normalizeStatements, StatementEntry } from './content';

export interface ParsedPackageFile {
    name: string;
    filepath?: string;
    buffer?: Buffer;
    size: number;
}

export interface ParsedProblemPackage {
    pid?: string;
    title: string;
    hasTag: boolean;
    tag: string[];
    hasDifficulty: boolean;
    difficulty?: number;
    hasHidden: boolean;
    hidden?: boolean;
    statements: StatementEntry[];
    hasTestdata: boolean;
    testdataFiles: ParsedPackageFile[];
    hasAdditionalFiles: boolean;
    additionalFiles: ParsedPackageFile[];
}

export interface ParseProblemPackageOptions {
    defaultLang?: string;
    maxFiles: number;
    maxTotalSize: number;
}

const IGNORED_NAMES = new Set(['__MACOSX', '.DS_Store', 'Thumbs.db']);
const STATEMENT_NAME_RE = /^\w[\w .()-]*\.[A-Za-z0-9]{1,16}$/;

function isIgnoredName(name: string): boolean {
    return IGNORED_NAMES.has(name) || name.startsWith('.');
}

function validateSafeFilename(name: string, label: string): void {
    if (!name || name.trim() !== name || /[/\\\0]/.test(name) || name === '.' || name === '..') {
        throw new Error(`文件名不合法（${label}）：${name}`);
    }
}

function isMissingPathError(err: unknown): boolean {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR';
}

async function readDirIfExists(dir: string): Promise<[fs.Dirent, string][] | null> {
    let entries: fs.Dirent[];
    try {
        entries = await fsPromises.readdir(dir, { withFileTypes: true });
    } catch (e) {
        if (isMissingPathError(e)) return null;
        throw e;
    }
    return entries
        .filter((entry) => !isIgnoredName(entry.name))
        .map((entry) => [entry, path.join(dir, entry.name)]);
}

async function listDirEntries(dir: string): Promise<[fs.Dirent, string][]> {
    return (await readDirIfExists(dir)) ?? [];
}

async function readFileUtf8NoFollow(filepath: string): Promise<{ content: string, size: number } | null> {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
    let fh: fsPromises.FileHandle;
    try {
        fh = await fsPromises.open(filepath, flags);
    } catch (e: any) {
        if (isMissingPathError(e) || e?.code === 'ELOOP') return null;
        throw e;
    }
    try {
        const stat = await fh.stat();
        if (!stat.isFile()) return null;
        const content = await fh.readFile({ encoding: 'utf8' });
        return { content, size: stat.size };
    } finally {
        await fh.close().catch(() => null);
    }
}

async function statRegularFileNoFollow(filepath: string): Promise<number | null> {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
    let fh: fsPromises.FileHandle;
    try {
        fh = await fsPromises.open(filepath, flags);
    } catch (e: any) {
        if (isMissingPathError(e) || e?.code === 'ELOOP') return null;
        throw e;
    }
    try {
        const stat = await fh.stat();
        return stat.isFile() ? stat.size : null;
    } finally {
        await fh.close().catch(() => null);
    }
}

async function findOverrideContent(dir: string, base: string): Promise<{ content: string, html?: boolean } | null> {
    const entries = await readDirIfExists(dir);
    if (!entries) return null;
    const fileNames = new Set(entries.filter(([e]) => e.isFile()).map(([e]) => e.name));
    if (fileNames.has(`${base}.md`)) {
        const res = await readFileUtf8NoFollow(path.join(dir, `${base}.md`));
        if (res) return { content: res.content };
    }
    if (fileNames.has(`${base}.pdf`)) return { content: `@[PDF](file://${base}.pdf)` };
    const languages: Record<string, string> = {};
    const pattern = new RegExp(`^${base}(?:_|\\.)([a-zA-Z_-]+)\\.(md|pdf)$`);
    const matched = Array.from(fileNames).filter((name) => pattern.test(name));
    if (!matched.length) return null;
    for (const file of matched) {
        const match = file.match(pattern);
        if (!match) continue;
        const [, lang, ext] = match;
        if (ext === 'pdf') {
            languages[lang] = `@[PDF](file://${file})`;
        } else {
            // eslint-disable-next-line no-await-in-loop
            const res = await readFileUtf8NoFollow(path.join(dir, file));
            if (res) languages[lang] = res.content;
        }
    }
    return Object.keys(languages).length ? { content: JSON.stringify(languages) } : null;
}

function hasProblemYamlEntry(entries: [fs.Dirent, string][] | null): boolean {
    return Boolean(entries?.some(([entry]) => entry.isFile() && entry.name === 'problem.yaml'));
}

/**
 * Resolve the single problem directory inside an extracted ZIP archive.
 * Supports root-level `problem.yaml`, single subfolder `<name>/problem.yaml`,
 * and one extra wrapper folder level. Rejects empty or multi-problem archives.
 */
export async function resolveSingleProblemDir(extractDir: string): Promise<string> {
    const rootEntries = await listDirEntries(extractDir);
    if (hasProblemYamlEntry(rootEntries)) {
        return extractDir;
    }
    const topDirs = rootEntries.filter(([entry]) => entry.isDirectory());
    const directMatches: string[] = [];
    for (const [, candidate] of topDirs) {
        // eslint-disable-next-line no-await-in-loop
        if (hasProblemYamlEntry(await readDirIfExists(candidate))) {
            directMatches.push(candidate);
        }
    }
    if (directMatches.length === 1) return directMatches[0];
    if (directMatches.length > 1) {
        throw new Error(`压缩包内检测到 ${directMatches.length} 道题目，单题导入仅支持 1 道题；批量导入请使用题库页「从 Hydro 导入」`);
    }
    if (topDirs.length === 1) {
        const wrapper = topDirs[0][1];
        const nestedEntries = await listDirEntries(wrapper);
        const nestedMatches: string[] = [];
        for (const [entry, candidate] of nestedEntries) {
            if (!entry.isDirectory()) continue;
            // eslint-disable-next-line no-await-in-loop
            if (hasProblemYamlEntry(await readDirIfExists(candidate))) {
                nestedMatches.push(candidate);
            }
        }
        if (nestedMatches.length === 1) return nestedMatches[0];
        if (nestedMatches.length > 1) {
            throw new Error(`压缩包内检测到 ${nestedMatches.length} 道题目，单题导入仅支持 1 道题；批量导入请使用题库页「从 Hydro 导入」`);
        }
    }
    throw new Error('压缩包中未找到 problem.yaml，请参考导入模板打包单道题目');
}

/**
 * Normalize legacy `*.cpp` checker / interactor filenames to `*.cc.cc17o2`
 * because `setting.yaml` in HGNUOJ maps C++17 compilation by `cc.cc17o2` rather than `cpp`.
 */
export function normalizeCheckerFilename(
    config: ProblemConfigFile,
    testdataMap: Map<string, ParsedPackageFile>,
): boolean {
    let changed = false;
    for (const field of ['checker', 'interactor'] as const) {
        const value = config[field];
        if (typeof value !== 'string' || !/\.cpp$/i.test(value)) continue;
        const sourceFile = testdataMap.get(value);
        if (!sourceFile) continue;
        const normalized = value.replace(/\.cpp$/i, '.cc.cc17o2');
        if (!testdataMap.has(normalized)) {
            testdataMap.delete(value);
            testdataMap.set(normalized, { ...sourceFile, name: normalized });
        }
        config[field] = normalized;
        changed = true;
    }
    return changed;
}

async function putParsedFile(
    target: Map<string, ParsedPackageFile>,
    name: string,
    filepath: string,
): Promise<void> {
    validateSafeFilename(name, '文件');
    const size = await statRegularFileNoFollow(filepath);
    if (size === null) throw new Error(`文件不存在或为非法符号链接：${name}`);
    target.set(name, { name, filepath, size });
}

function parseYamlProblemDoc(rawYaml: string): Record<string, any> {
    let loaded: unknown;
    try {
        loaded = yaml.load(rawYaml);
    } catch (e: any) {
        throw new Error(`problem.yaml 解析失败：${e?.message || 'YAML 格式错误'}`);
    }
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
        throw new Error('problem.yaml 内容必须是有效的对象格式');
    }
    return loaded as Record<string, any>;
}

async function parseManifestStatements(
    problemDir: string,
    manifest: unknown,
    additionalDirEntries: [fs.Dirent, string][],
): Promise<{ statements: StatementEntry[], sourceFileCount: number, sourceTotalSize: number }> {
    if (!Array.isArray(manifest)) throw new TypeError('problem.yaml 中的 statements 字段必须是数组');
    const names = new Set<string>();
    const statements: StatementEntry[] = [];
    let sourceFileCount = 0;
    let sourceTotalSize = 0;

    for (const entry of manifest) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error('problem.yaml 中的 statements 项格式无效');
        }
        const { name, lang } = entry as Record<string, unknown>;
        if (typeof name !== 'string' || name.trim() !== name || !STATEMENT_NAME_RE.test(name)) {
            throw new Error(`题面文件名不合法：${String(name)}`);
        }
        if (names.has(name)) throw new Error(`题面文件名重复：${name}`);
        names.add(name);
        if (typeof lang !== 'string' || !lang) {
            throw new Error(`题面 ${name} 缺少有效的语言标识 lang`);
        }
        const isSource = Object.hasOwn(entry, 'source');
        if (isSource === Object.hasOwn(entry, 'file')) {
            throw new Error(`题面 ${name} 必须且只能指定 source 或 file 之一`);
        }
        const filename = isSource ? (entry as any).source : (entry as any).file;
        if (typeof filename !== 'string' || !filename || filename.trim() !== filename
            || /[/\\\0]/.test(filename) || ['.', '..'].includes(filename)
            || path.isAbsolute(filename) || path.win32.isAbsolute(filename)
            || (isSource && filename === 'problem.yaml')) {
            throw new Error(`题面 ${name} 引用的文件不合法：${String(filename)}`);
        }
        if (isSource) {
            const loc = path.join(problemDir, filename);
            // eslint-disable-next-line no-await-in-loop
            const readRes = await readFileUtf8NoFollow(loc);
            if (!readRes) {
                throw new Error(`题面文件不存在：${filename}`);
            }
            sourceFileCount++;
            sourceTotalSize += readRes.size;
            statements.push({ name, lang, content: readRes.content });
        } else {
            if (!additionalDirEntries.some(([f]) => f.isFile() && f.name === filename)) {
                throw new Error(`题面 ${name} 引用的附加文件不存在：additional_file/${filename}`);
            }
            statements.push({ name, lang, file: filename });
        }
    }

    return { statements, sourceFileCount, sourceTotalSize };
}

/**
 * Parse a single extracted problem directory into normalized metadata, statements,
 * testdata files, and additional files.
 */
export async function parseSingleProblemPackage(
    problemDir: string,
    options: ParseProblemPackageOptions,
): Promise<ParsedProblemPackage> {
    const yamlRes = await readFileUtf8NoFollow(path.join(problemDir, 'problem.yaml'));
    if (!yamlRes) {
        throw new Error('压缩包中未找到 problem.yaml');
    }
    const pdoc = parseYamlProblemDoc(yamlRes.content);
    const rawTitle = pdoc.title ?? pdoc.name;
    if (typeof rawTitle !== 'string' || !rawTitle.trim()) {
        throw new Error('problem.yaml 缺少有效的题目标题 title');
    }
    const title = rawTitle.trim();

    let pid = typeof pdoc.pid === 'string' || typeof pdoc.pid === 'number'
        ? String(pdoc.pid).trim()
        : undefined;
    pid ||= undefined;

    const hasTag = Object.hasOwn(pdoc, 'tag');
    const tag = Array.isArray(pdoc.tag)
        ? pdoc.tag.map((t) => String(t).trim()).filter(Boolean)
        : [];

    let difficulty: number | undefined;
    const hasDifficulty = Object.hasOwn(pdoc, 'difficulty')
        && Number.isSafeInteger(pdoc.difficulty)
        && pdoc.difficulty >= 1
        && pdoc.difficulty <= 10;
    if (hasDifficulty) difficulty = pdoc.difficulty;

    const hasHidden = Object.hasOwn(pdoc, 'hidden') && typeof pdoc.hidden === 'boolean';
    const hidden = hasHidden ? Boolean(pdoc.hidden) : undefined;

    const additionalDirResult = await readDirIfExists(path.join(problemDir, 'additional_file'));
    const additionalDirEntries = additionalDirResult ?? [];
    const hasStatements = Object.hasOwn(pdoc, 'statements');
    const statements: StatementEntry[] = [];
    let manifestSourceCount = 0;
    let manifestSourceSize = 0;

    if (hasStatements) {
        const parsed = await parseManifestStatements(problemDir, pdoc.statements, additionalDirEntries);
        statements.push(...parsed.statements);
        manifestSourceCount = parsed.sourceFileCount;
        manifestSourceSize = parsed.sourceTotalSize;
    } else {
        const override = await findOverrideContent(problemDir, 'problem')
            ?? await findOverrideContent(path.join(problemDir, 'statement'), 'problem')
            ?? await findOverrideContent(path.join(problemDir, 'problem_statement'), 'problem');
        const defaultLang = options.defaultLang || 'zh';
        const rawContent = override?.content ?? pdoc.content?.toString() ?? 'No content';
        statements.push(...normalizeStatements(rawContent, defaultLang, Boolean(pdoc.html)));
    }

    const testdataMap = new Map<string, ParsedPackageFile>();
    const additionalMap = new Map<string, ParsedPackageFile>();

    let hasTestdata = false;
    let hasAdditionalFiles = additionalDirResult !== null;

    for (const dirName of ['testdata', 'attachments', 'generators', 'include']) {
        // eslint-disable-next-line no-await-in-loop
        const entries = await listDirEntries(path.join(problemDir, dirName));
        if (entries.length && (dirName === 'testdata' || dirName === 'generators' || dirName === 'include')) {
            hasTestdata = true;
        }
        for (const [entry, loc] of entries) {
            if (entry.isDirectory()) {
                // eslint-disable-next-line no-await-in-loop
                const subEntries = await listDirEntries(loc);
                for (const [subEntry, subLoc] of subEntries) {
                    if (!subEntry.isFile()) continue;
                    // eslint-disable-next-line no-await-in-loop
                    await putParsedFile(testdataMap, subEntry.name, subLoc);
                    hasTestdata = true;
                }
            } else if (entry.isFile()) {
                // eslint-disable-next-line no-await-in-loop
                await putParsedFile(testdataMap, entry.name, loc);
                hasTestdata = true;
            }
        }
    }

    // Support DOMjudge / ICPC style `data/sample` + `data/secret` without silent filename collisions
    const dataSubdirs = (await listDirEntries(path.join(problemDir, 'data'))).filter(([entry]) => entry.isDirectory());
    if (dataSubdirs.length) {
        hasTestdata = true;
        const nameUsage = new Map<string, number>();
        const collectedSubFiles: { subdir: string, name: string, loc: string }[] = [];
        for (const [subdirEntry, subdirLoc] of dataSubdirs) {
            // eslint-disable-next-line no-await-in-loop
            const subFiles = await listDirEntries(subdirLoc);
            for (const [fileEntry, fileLoc] of subFiles) {
                if (!fileEntry.isFile()) continue;
                collectedSubFiles.push({ subdir: subdirEntry.name, name: fileEntry.name, loc: fileLoc });
                nameUsage.set(fileEntry.name, (nameUsage.get(fileEntry.name) || 0) + 1);
            }
        }
        for (const item of collectedSubFiles) {
            const targetName = (nameUsage.get(item.name) || 0) > 1 ? `${item.subdir}_${item.name}` : item.name;
            // eslint-disable-next-line no-await-in-loop
            await putParsedFile(testdataMap, targetName, item.loc);
            if (!hasStatements && item.subdir === 'sample') {
                // eslint-disable-next-line no-await-in-loop
                await putParsedFile(additionalMap, targetName, item.loc);
                hasAdditionalFiles = true;
            }
        }
    }

    let config: ProblemConfigFile = {};
    let configChanged = false;
    const configRes = testdataMap.has('config.yaml')
        ? await readFileUtf8NoFollow(path.join(problemDir, 'testdata', 'config.yaml'))
        : null;
    if (configRes) {
        try {
            const parsedCfg = yaml.load(configRes.content);
            if (parsedCfg && typeof parsedCfg === 'object' && !Array.isArray(parsedCfg)) {
                config = parsedCfg as ProblemConfigFile;
            } else if (parsedCfg !== undefined && parsedCfg !== null) {
                throw new Error('testdata/config.yaml 格式无效');
            }
        } catch (e: any) {
            throw new Error(`testdata/config.yaml 解析失败：${e?.message || 'YAML 格式错误'}`);
        }
    }

    const validatorSubdirs = await listDirEntries(path.join(problemDir, 'output_validators'));
    for (const [subdirEntry, subdirLoc] of validatorSubdirs) {
        if (!subdirEntry.isDirectory()) continue;
        // eslint-disable-next-line no-await-in-loop
        const subFiles = await listDirEntries(subdirLoc);
        for (const [fileEntry, fileLoc] of subFiles) {
            if (!fileEntry.isFile() || fileEntry.name === 'testlib.h') continue;
            // eslint-disable-next-line no-await-in-loop
            await putParsedFile(testdataMap, fileEntry.name, fileLoc);
            hasTestdata = true;
            if (subdirEntry.name === 'checker') {
                config.checker_type = 'testlib';
                config.checker = fileEntry.name;
                configChanged = true;
            } else if (subdirEntry.name === 'interactor') {
                config.type = ProblemType.Interactive;
                config.interactor = fileEntry.name;
                configChanged = true;
            }
        }
    }

    const djIniRes = await readFileUtf8NoFollow(path.join(problemDir, 'domjudge-problem.ini'));
    if (djIniRes) {
        const lines = djIniRes.content.split('\n');
        const djConfig: Record<string, string> = {};
        for (const line of lines) {
            const idx = line.indexOf('=');
            if (idx === -1) continue;
            djConfig[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
        if (djConfig.timelimit && Number.isFinite(Number(djConfig.timelimit))) {
            config.time = `${Number(djConfig.timelimit) * 1000}ms`;
            configChanged = true;
            hasTestdata = true;
        }
        if (djConfig.externalid && !pid) pid = djConfig.externalid;
    }

    if (pdoc.limits && typeof pdoc.limits === 'object') {
        if (pdoc.limits.time_limit) {
            config.time = `${Number(pdoc.limits.time_limit) * 1000}ms`;
            configChanged = true;
            hasTestdata = true;
        }
        if (pdoc.limits.memory) {
            config.memory = `${pdoc.limits.memory}m`;
            configChanged = true;
            hasTestdata = true;
        }
    }

    const additionalSourceDirs = hasStatements
        ? ['additional_file']
        : ['additional_file', 'attachments', 'statement', 'problem_statement'];
    for (const dirName of additionalSourceDirs) {
        // eslint-disable-next-line no-await-in-loop
        const entries = await listDirEntries(path.join(problemDir, dirName));
        for (const [entry, loc] of entries) {
            if (!entry.isFile()) continue;
            // Skip plain markdown files in statement/ dirs that were already loaded as the problem statement
            if ((dirName === 'statement' || dirName === 'problem_statement') && /^problem(?:[_.-][a-zA-Z_-]+)?\.md$/.test(entry.name)) {
                continue;
            }
            // eslint-disable-next-line no-await-in-loop
            await putParsedFile(additionalMap, entry.name, loc);
            hasAdditionalFiles = true;
        }
    }

    for (const extraDir of ['attachments', 'include']) {
        // eslint-disable-next-line no-await-in-loop
        const entries = await listDirEntries(path.join(problemDir, extraDir));
        for (const [entry] of entries) {
            if (!entry.isFile()) continue;
            config.user_extra_files = Array.from(new Set([...(config.user_extra_files || []), entry.name]));
            config.judge_extra_files = Array.from(new Set([...(config.judge_extra_files || []), entry.name]));
            configChanged = true;
            hasTestdata = true;
        }
    }

    if (normalizeCheckerFilename(config, testdataMap)) {
        configChanged = true;
    }

    if (configChanged) {
        const buf = Buffer.from(yaml.dump(config), 'utf8');
        testdataMap.set('config.yaml', { name: 'config.yaml', buffer: buf, size: buf.byteLength });
    }

    const testdataFiles = Array.from(testdataMap.values());
    const additionalFiles = Array.from(additionalMap.values());
    const totalCount = testdataFiles.length + additionalFiles.length + manifestSourceCount;
    const totalSize = [...testdataFiles, ...additionalFiles]
        .reduce((sum, item) => sum + item.size, 0)
        + manifestSourceSize;

    if (totalCount > options.maxFiles) {
        throw new Error(`文件数量超出系统限制（当前 ${totalCount} 个，上限 ${options.maxFiles} 个）`);
    }
    if (totalSize > options.maxTotalSize) {
        throw new Error(`文件总大小超出系统限制（上限 ${Math.round(options.maxTotalSize / 1024 / 1024)} MiB）`);
    }

    return {
        pid,
        title,
        hasTag,
        tag,
        hasDifficulty,
        difficulty,
        hasHidden,
        hidden,
        statements,
        hasTestdata,
        testdataFiles,
        hasAdditionalFiles,
        additionalFiles,
    };
}

const TEMPLATE_README = `# HGNUOJ 单题压缩包（ZIP）导入说明

本模板可直接上传至 HGNUOJ：
- **修改题目页（/p/题号/edit）**：上传 ZIP 直接**覆盖当前题目**的标题、标签、难度、题面、测试数据、评测配置与附加文件，**保留原出题人（上传者）、原内部编号、原网页题号、提交统计与比赛引用**。
- **创建题目页（/problem/create）**：上传 ZIP 直接**新建一道题目**并自动导入全部题面、测试数据、评测配置与附加文件。
- **多道题批量导入**：请前往题库页右侧「从 Hydro 导入」；单题导入入口仅接收包含 **1 道题** 的压缩包。

---

## 一、推荐目录结构

压缩包内可以直接在根目录放 \`problem.yaml\`，也可以在最外层包一层题目目录（如 \`A/problem.yaml\`）：

\`\`\`text
my-problem.zip
├── problem.yaml                # 必填：题目标题、标签、难度、可选题号等元数据
├── problem_zh.md               # 推荐：中文题面（或 problem.md / 多语言 problem_en.md）
├── additional_file/            # 可选：附加文件（单题 PDF、题面图片、下发样例等）
│   ├── statement.pdf           #   单题 PDF 题面（现场赛自动识别，也可用 @[PDF](file://statement.pdf) 引用）
│   └── diagram.png             #   题面插图（在 Markdown 中写 ![图注](file://diagram.png)）
└── testdata/                   # 可选：测试数据与评测配置（覆盖导入时若包含此目录，会先清空旧数据再上传）
    ├── config.yaml             #   时间限制、内存限制、SPJ 特殊判题配置
    ├── 1.in
    ├── 1.ans                   #   （也可使用 .out）
    ├── 2.in
    ├── 2.ans
    └── checker.cc.cc17o2       #   可选：SPJ 判题器源码（见下文命名要求）
\`\`\`

> **覆盖导入注意事项**：
> - 如果压缩包中包含 \`testdata/\` 目录，系统会先清空该题原有的全部测试数据后再写入压缩包内的数据，避免旧用例残留。
> - 如果压缩包中包含 \`additional_file/\` 目录，系统会先清空原有附加文件后再写入新附加文件；若新附加文件中仍保留同名现场赛 PDF（如 \`statement.pdf\`），系统会自动保持关联。

---

## 二、\`problem.yaml\` 配置说明

\`\`\`yaml
# pid: P1000            # 可选。编辑页覆盖时忽略（保留原题号）；新建页如网页未填题号且不冲突则使用，否则自动分配
title: 题目名称         # 必填：题目标题
tag:                    # 可选：标签/分类列表
  - 动态规划
  - 图论
difficulty: 3           # 可选：难度 1~10 的整数
hidden: false           # 可选：true 为隐藏题目，false 为公开
\`\`\`

如需同时绑定多个题面标签页或把 PDF 作为主渲染题面，也可在 \`problem.yaml\` 中显式配置 \`statements\` 清单：

\`\`\`yaml
title: 题目名称
statements:
  - name: zh.md
    lang: zh
    source: problem_zh.md
  - name: statement.pdf
    lang: zh
    file: statement.pdf   # 对应 additional_file/statement.pdf
\`\`\`

---

## 三、题面 Markdown、图片与单题 PDF

1. **Markdown 题面文件**：放在题目根目录（或 \`statement/\` 目录），常用命名：
   - \`problem_zh.md\`（简体中文）或 \`problem.md\`（使用系统默认语言）
   - 若同时有英文题面，可放 \`problem_en.md\`
2. **题面中插入图片**：
   - 将图片放进 \`additional_file/\` 目录，例如 \`additional_file/graph.png\`
   - 在 \`problem_zh.md\` 中通过 \`file://\` 引用：
     \`\`\`markdown
     ![无向图示例](file://graph.png)
     \`\`\`
3. **单题 PDF 题面**：
   - 将 PDF 放进 \`additional_file/statement.pdf\`：现场赛（\`contest-arena\`）会自动识别为该题的单题 PDF。
   - 若要在普通题面正文中内嵌预览 PDF，可在 \`problem_zh.md\` 中写：
     \`\`\`markdown
     @[PDF](file://statement.pdf)
     \`\`\`

---

## 四、\`testdata/config.yaml\` 时间、内存与 SPJ 特殊判题设置

### 1. 普通题目示例（默认全文忽略行末空格/文末换行比对）

\`\`\`yaml
time: 1000ms    # 也支持 1s、2000ms 等
memory: 256m    # 也支持 512m 等
\`\`\`

### 2. 开启 SPJ 特殊判题（Special Judge）

HGNUOJ 支持 \`kattis\`（DOMjudge / ICPC 标准）、\`testlib\`（Codeforces \`testlib.h\`）等判题协议：

- **Kattis / DOMjudge 协议**：判题器从**标准输入（stdin）**读取选手输出，通过命令行参数接收输入与标准输出文件路径，返回退出码 **\`42\` 表示通过（AC）**、**\`43\` 表示错误（WA）**。
  \`\`\`yaml
  time: 2000ms
  memory: 256m
  checker_type: kattis
  checker: checker.cc.cc17o2
  \`\`\`
- **Testlib 协议**：使用 \`testlib.h\`（评测环境内置，无需打包 \`testlib.h\`），包含 \`registerTestlibCmd(argc, argv)\`。
  \`\`\`yaml
  time: 1000ms
  memory: 256m
  checker_type: testlib
  checker: checker.cc.cc17o2
  \`\`\`

> **【重要】C++ SPJ 判题器文件命名规则**：
> HGNUOJ 的评测语言配置以扩展名后缀识别编译方式，系统默认配置中**没有 \`cpp\` 这一键名**：
> - C++17 请命名为 **\`checker.cc.cc17o2\`**（推荐）
> - C++20 请命名为 **\`checker.cc.cc20o2\`**
> - C++14 请命名为 \`checker.cc\`
>
> 如果您从其他 OJ 导出的包里写成了 \`checker.cpp\`，本页面单题导入时会自动将其重命名并规范为 \`checker.cc.cc17o2\`。

---

## 五、测试数据命名说明

- 直接将测试数据成对放在 \`testdata/\` 下即可（如 \`1.in\` 与 \`1.ans\`，或 \`1.in\` 与 \`1.out\`），无需额外编写用例清单，评测机会自动按自然顺序配对。
- 若使用从 Polygon/DOMjudge 导出的 \`data/sample/\` 与 \`data/secret/\` 结构，建议整理到 \`testdata/\` 下并确保文件名不重名；
  若存在同名文件（例如两处都有 \`001.in\`），本导入器会自动加上子目录前缀（\`sample_001.in\`、\`secret_001.in\`）以防覆盖。
`;

const TEMPLATE_PROBLEM_YAML = `# pid: P1000  # 可选：编辑页覆盖导入时保留原题号；新建页留空则自动分配题号
title: A + B 问题（导入模板示例）
tag:
  - 入门
  - 模板示例
difficulty: 1
hidden: false
`;

const TEMPLATE_PROBLEM_ZH_MD = `## 题目描述

给定两个整数 $a$ 和 $b$，请计算并输出它们的和 $a + b$。

<!-- 如需在题面中插图，请将图片放入 additional_file/ 并按下方语法引用：
![示意图](file://diagram.png)
-->

<!-- 如需在普通题面正文内嵌单题 PDF，请将 statement.pdf 放入 additional_file/ 并取消注释：
@[PDF](file://statement.pdf)
-->

## 输入格式

一行，包含两个以空格分隔的整数 $a, b$（$-10^9 \\le a, b \\le 10^9$）。

## 输出格式

一行，包含一个整数，表示 $a + b$ 的值。

\`\`\`input1
1 2
\`\`\`

\`\`\`output1
3
\`\`\`

\`\`\`input2
100 200
\`\`\`

\`\`\`output2
300
\`\`\`
`;

const TEMPLATE_CONFIG_YAML = `# 默认时空限制（按需修改，如 1s / 2000ms / 256m / 512m）
time: 1000ms
memory: 256m

# 如需开启 SPJ 特殊判题，请将对应判题器源码放入 testdata/ 并取消下面两行注释：
# 注意：C++17 判题器请命名为 checker.cc.cc17o2（C++20 用 checker.cc.cc20o2）
# checker_type: kattis        # 可选 kattis（退出码 42=AC / 43=WA）或 testlib
# checker: checker.cc.cc17o2
`;

const TEMPLATE_ADDITIONAL_README = `此目录（additional_file/）用于存放题目的附加文件：

1. 单题 PDF 题面：命名为 statement.pdf 即可被现场赛自动识别；也可在 problem_zh.md 中写 @[PDF](file://statement.pdf) 内嵌显示。
2. 题面插图：直接把图片放在本目录（如 graph.png），然后在 problem_zh.md 中写 ![图注](file://graph.png) 引用。
3. 选手下发文件 / 样例附件：直接放在本目录即可在题目文件栏下载。
`;

/**
 * Build the downloadable template ZIP package (`HGNUOJ-题目导入模板.zip`)
 * containing a runnable sample problem and comprehensive Chinese documentation.
 */
export function buildProblemTemplateZip(): Buffer {
    const zip = new AdmZip();
    const files: [string, string][] = [
        ['README-模板使用说明.md', TEMPLATE_README],
        ['problem.yaml', TEMPLATE_PROBLEM_YAML],
        ['problem_zh.md', TEMPLATE_PROBLEM_ZH_MD],
        ['testdata/config.yaml', TEMPLATE_CONFIG_YAML],
        ['testdata/1.in', '1 2\n'],
        ['testdata/1.ans', '3\n'],
        ['testdata/2.in', '100 200\n'],
        ['testdata/2.ans', '300\n'],
        ['additional_file/README.txt', TEMPLATE_ADDITIONAL_README],
    ];
    for (const [entryPath, content] of files) {
        zip.addFile(entryPath, Buffer.from(content, 'utf8'));
    }
    return zip.toBuffer();
}
