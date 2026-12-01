const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');

require('@hydrooj/register');

test('cold renders wait for all templates, including domain and addon overrides', { timeout: 10000 }, async (t) => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'hgnu-templates-'));
    t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
    const base = path.join(root, 'base');
    const arena = path.join(root, 'arena');
    for (const dir of [base, arena]) await fs.promises.mkdir(path.join(dir, 'templates'), { recursive: true });
    await fs.promises.writeFile(path.join(base, 'templates/home.html'), 'default');
    await fs.promises.writeFile(path.join(base, 'templates/nav.html'), 'base nav');
    await fs.promises.writeFile(path.join(arena, 'templates/home.system.html'), 'domain {% include "nav.html" %}');
    await fs.promises.writeFile(path.join(arena, 'templates/nav.html'), 'arena nav');
    await fs.promises.writeFile(path.join(arena, 'templates/scoreboard.html'), '{% include "nav.html" %}');

    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let reads = 0;
    const slowFs = { ...fs.promises, existsSync: fs.existsSync, async readFile(file, encoding) {
        if (file === path.join(arena, 'templates/home.system.html')) {
            reads++;
            started.resolve();
            await resume.promise;
        }
        return fs.promises.readFile(file, encoding);
    } };
    class Service { static init = Symbol('init'); }
    const originalLoad = Module._load;
    const hook = t.mock.method(Module, '_load', function (id, ...args) {
        if (id === 'hydrooj') return { Service, fs: slowFs };
        if (id === '@hydrooj/utils/lib/utils') return { findFileSync: () => base };
        if (['@hydrooj/common/status', 'html-to-text', './contentRenderer', './markdown', './markdown-it-xss', './misc'].includes(id)) return {};
        return originalLoad.call(this, id, ...args);
    });
    const { TemplateService } = require('../packages/ui-default/backendlib/template.ts');
    hook.mock.restore();
    const oldAddons = global.addons;
    const oldHydro = global.Hydro;
    const oldDev = process.env.DEV;
    t.after(() => {
        global.addons = oldAddons;
        global.Hydro = oldHydro;
        if (oldDev === undefined) delete process.env.DEV;
        else process.env.DEV = oldDev;
    });
    global.addons = { base, arena };
    global.Hydro = { model: {}, ui: {} };
    delete process.env.DEV;
    let renderer;
    let onHandler;
    const ctx = {
        server: { registerRenderer: (_, value) => { renderer = value; } },
        on: (_, listener) => { onHandler = listener; },
        logger: () => ({ info() {} }),
        extend: () => ctx,
    };
    const service = new TemplateService(ctx);
    const handler = {
        context: { HydroContext: { user: {}, domain: { _id: 'system' } } },
        ctx, url() {}, translate() {}, renderHTML: (name, args) => renderer.render(name, args, { handler }),
    };
    await onHandler(handler);
    const init = service[Service.init]();
    await started.promise;
    const domain = handler.renderHTML('home.html', {});
    const direct = renderer.render('scoreboard.html', {}, { handler });
    resume.resolve();
    assert.deepEqual(await Promise.all([domain, direct]), ['domain arena nav', 'arena nav']);
    await init;
    assert.equal(reads, 1);
    await assert.rejects(handler.renderHTML('missing.html', {}), /Cannot get template missing\.html/);
});
