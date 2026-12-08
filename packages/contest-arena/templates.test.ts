import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const nunjucks = require('nunjucks');
test('all arena templates compile, including jury queue and notification dialogs', () => {
    const root = new URL('./templates/', import.meta.url);
    for (const name of readdirSync(root, { recursive: true }).filter((file) => String(file).endsWith('.html'))) {
        nunjucks.compile(readFileSync(new URL(String(name).replaceAll('\\', '/'), root), 'utf8'), undefined, String(name), true);
    }
});

test('PDF statements open in another tab from both problem cards and scoreboard headings', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    const problems = [
        { pid: 1, label: 'A', title: 'PDF', pdf: 'statement.pdf', url: '/statement-pdf', files: [], attachments: [] },
        { pid: 2, label: 'B', title: 'Markdown', pdf: '', url: '/statement-html', files: [], attachments: [] },
    ];
    const arena = { view: 'problems', title: 'Training', links: {}, problems, rows: [] };
    for (const template of ['arena_page.html', 'arena/scoreboard-table.html']) {
        const html = env.render(template, { arena });
        assert.match(html, /href="\/statement-pdf" target="_blank" rel="noopener"/);
        assert.doesNotMatch(html, /href="\/statement-html" target="_blank"/);
    }
});

test('desktop and mobile standings render the selected avatars before JavaScript runs', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    const logos = ['/account-avatar/7/abcd', '/file/8/.avatar.png', '/arena-assets/logo/hgnu-logo.png'];
    const rows = logos.map((logo, i) => ({ uid: i + 7, logo, avatar: true, members: [], cells: [] }));
    const arena = { hasLogos: true, rows, problems: [], summary: [] };
    const sources = (printing: boolean) => {
        const html = env.render('arena/scoreboard.html', { arena: { ...arena, printing } });
        return Array.from(html.matchAll(/\ssrc="([^"]+)"/g), (match) => match[1]);
    };
    assert.deepEqual(sources(false), [...logos, ...logos]);
    const print = rows.map((row) => `/print-avatars/${row.uid}`);
    assert.deepEqual(sources(true), [...print, ...print]);
    const thumbnail = '/account-avatar/7/abcd/thumb96/version';
    Object.assign(rows[0], { thumbnail });
    const screen = [thumbnail, ...logos.slice(1)];
    assert.deepEqual(sources(false), [...screen, ...screen]);
    const html = env.render('arena/scoreboard.html', { arena });
    assert(html.includes('<source media="print" srcset="/account-avatar/7/abcd/print160/version">'));
    assert.deepEqual(sources(true), [...print, ...print]);
});

test('standings render the 本校 filter and accepted solve order for desktop and mobile', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    env.addFilter('json', (value) => JSON.stringify(value));
    const problems = [{ pid: 1, label: 'A' }, { pid: 2, label: 'B' }];
    const rows = [{ uid: 4, name: 'Mixed team', localSchool: true, organization: '软工2601 / 校外', members: [],
        cells: [{ correct: true, first: true, solveOrder: 0, state: 'correct', time: 0, submissions: 1, pending: 0, attempts: 0 },
            { state: 'pending', submissions: 0, pending: 1, attempts: 0 }] }];
    const arena = { view: 'scoreboard', links: {}, problems, rows, affiliations: [rows[0].organization] };
    const html = env.render('arena_page.html', { arena });
    assert.match(html, /<option [^>]*data-local-school[^>]*>本校<\/option>/);
    assert.match(html, /<option value="软工2601 \/ 校外">软工2601 \/ 校外<\/option>/);
    assert.equal((html.match(/<tr [^>]*data-local-school/g) || []).length, 2);
    assert.equal((html.match(/data-solve-problem="1" data-solve-order="0"/g) || []).length, 2);
    assert.doesNotMatch(html, /data-solve-problem="2"/);
    for (const printing of [false, true]) {
        const board = env.render('arena/scoreboard.html', { arena: { ...arena, printing } });
        assert.equal((board.match(/class="(?:score-box|mobile-problem) correct first-to-solve"/g) || []).length, 2);
        assert.equal((board.match(/title="First to solve\./g) || []).length, 2);
        if (printing) assert.doesNotMatch(board, /data-solve-order/);
    }
});

test('scoreboard PDF links are visible only to the jury and preserve the selected standings', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    env.addFilter('json', (value) => JSON.stringify(value));
    const arena = { view: 'scoreboard', links: { scoreboard: '/standings' }, problems: [], rows: [] };
    for (const role of [{ publicInterface: true }, { participant: true }]) {
        const html = env.render('arena_page.html', { arena: { ...arena, ...role } });
        assert.match(html, /data-highlight-starred checked>/);
        assert.match(html, /data-arena-live="scoreboard" class="highlight-starred"/);
        assert.doesNotMatch(html, /class="scoreboard-export"|\?pdf=/);
    }
    for (const realtime of [false, true]) {
        const html = env.render('arena_page.html', { arena: { ...arena, jury: true, realtime } });
        assert.match(html, /data-highlight-starred checked>/);
        assert.match(html, /data-arena-live="scoreboard" class="highlight-starred"/);
        for (const scope of ['official', 'all']) {
            assert(html.includes(`href="/standings?pdf=${scope}${realtime ? '&amp;realtime=1' : ''}&amp;highlightStarred=1"`));
        }
    }
    for (const highlightStarred of [false, true]) {
        const html = env.render('arena_page.html', { arena: { ...arena, jury: true, printing: true, highlightStarred } });
        assert.doesNotMatch(html, /高亮打星选手|data-highlight-starred/);
        assert.equal(html.includes('class="highlight-starred"'), highlightStarred);
    }
});

test('eligible public arena users can open signup from the navbar and home CTA', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    env.addFilter('json', (value) => JSON.stringify(value));
    const arena = { view: 'home', publicInterface: true, links: {}, oj: '/contest/123', login: '/login', problems: [], rows: [] };
    const signup = '/contest/123/signup';
    const render = (settings = {}, uid = 10) => env.render('arena_page.html', { arena: { ...arena, ...settings }, handler: { user: { _id: uid } } });
    const home = render({ signup });
    assert.match(home, /class="nav-link" href="\/contest\/123\/signup"/);
    assert.match(home, /class="btn btn-primary" href="\/contest\/123\/signup">现场赛报名/);
    assert.doesNotMatch(render({ view: 'scoreboard', printing: true, signup }), /href="\/contest\/123\/signup"/);
    assert.match(render(), /class="btn btn-primary" href="\/contest\/123">Register \/ join on HGNUOJ/);
    assert.match(render({}, 0), /class="btn btn-primary" href="\/login">Log in to HGNUOJ/);
});

test('the Problemset heading exposes the separately selected combined PDF only when available', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    const arena = { view: 'problems', title: 'Training', links: {}, problems: [], statement: '/contest/arena/statement' };
    const html = env.render('arena_page.html', { arena });
    assert.match(html, /Training problems <a class="btn btn-secondary" role="button"/);
    assert.match(html, /href="\/contest\/arena\/statement" target="_blank" rel="noopener"/);
    assert.match(html, /<use href="#i-pdf"\/><\/svg> problemset<\/a>/);
    assert(!env.render('arena_page.html', { arena: { ...arena, statement: '' } }).includes('/contest/arena/statement'));
});

test('onsite navigation omits Languages for every role while source submission still selects a compiler', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    env.addFilter('json', (value) => JSON.stringify(value));
    for (const role of [{ jury: true }, { participant: true }, { publicInterface: true }]) {
        const arena = { ...role, view: 'home', links: {}, problems: [{ pid: 1, languages: ['cc.cc20'] }],
            languages: [{ id: 'cc.cc20', name: 'C++20', extension: 'cpp' }] };
        const html = env.render('arena_page.html', { arena });
        assert.doesNotMatch(html, /Allowed Languages|>\s*Languages\s*<|i-language/);
    }
    const form = env.render('arena/submit-form.html', { arena: { links: {}, problems: [{ pid: 1, languages: ['cc.cc20'] }],
        languages: [{ id: 'cc.cc20', name: 'C++20', extension: 'cpp' }], canSubmit: true } });
    assert.match(form, /data-submit-language/);
    assert.match(form, /value="cc\.cc20"/);
    assert.match(form, /C\+\+20/);
});

test('presentation management immediately shows connection details and all four startup downloads', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    env.addGlobal('url', (name) => `/${name}`);
    const source = readFileSync(new URL('./templates/arena_presentation.html', import.meta.url), 'utf8')
        .replace('{% extends "layout/basic.html" %}', '');
    const presentation = { enabled: true, username: 'live-test', password: 'TEST_SECRET', apiUrl: '/api', url: '/manage' };
    const html = env.renderString(source, { tdoc: { title: '现场赛' }, presentation });
    assert.match(html, /id="presentation-password"[^>]*type="password"[^>]*value="TEST_SECRET"/);
    assert.match(html, /data-copy-target="presentation-url"/);
    for (const mode of ['scoreboard', 'queue', 'clock', 'rotation']) assert(html.includes(`mode=${mode}`));
    assert(!html.includes('生成连接信息'));
    const disabled = env.renderString(source, { tdoc: { title: '现场赛' }, presentation: { ...presentation, enabled: false } });
    assert(disabled.includes('连接已停用'));
    assert(!disabled.includes('?download=1'));
});

test('source opens below compilation, and only the jury sees a collapsed testcase table', () => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('./templates/', import.meta.url))));
    const submission = {
        code: 'int main() {}', compilation: { style: 'success', text: 'successful' },
        details: { subtasks: [], cases: [{ id: 1, message: 'checker feedback' }] },
    };
    for (const jury of [true, false]) {
        const html = env.render('arena/submission-details.html', { arena: { jury, canRejudge: jury, submission } });
        assert.match(html, /class="submission-source"[^>]* open>/);
        assert(html.indexOf('Compilation') < html.indexOf('int main()'));
        if (jury) {
            assert(html.indexOf('Download source') < html.indexOf('Rejudge submission'));
            assert(html.indexOf('Rejudge submission') < html.indexOf('int main()'));
            assert.match(html, /<details class="judging-section" data-detail-key="test-cases">/);
            assert(html.indexOf('int main()') < html.indexOf('testcase-table'));
        } else assert.doesNotMatch(html, /testcase-table|checker feedback|Rejudge submission/);
    }
});
