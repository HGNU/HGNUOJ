import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { after, before, mock, test } from 'node:test';
import { Environment, FileSystemLoader } from 'nunjucks';

let mongo: MongoMemoryServer;
let client: MongoClient;
let database: ReturnType<MongoClient['db']>;
let discussion: typeof import('../packages/hydrooj/src/model/discussion');
let document: typeof import('../packages/hydrooj/src/model/document');
let builtin: typeof import('../packages/hydrooj/src/model/builtin');
let errors: typeof import('../packages/hydrooj/src/error');
let mongoService: typeof import('../packages/hydrooj/src/service/db').MongoService;
const routes = new Map<string, new (...args: any[]) => any>();
const id = (n: number) => new ObjectId(n.toString(16).padStart(24, '0'));

before(async () => {
    process.env.NODE_APP_INSTANCE = '0';
    mongo = await MongoMemoryServer.create();
    client = await MongoClient.connect(mongo.getUri());
    database = client.db('discussion_announcements_test');
    require('../packages/hydrooj/src/init');
    ({ MongoService: mongoService } = require('../packages/hydrooj/src/service/db'));
    app.provide('db');
    app.set('db', Object.assign(Object.create(mongoService.prototype), { db: database, config: {} }));
    const UserModel = require('../packages/hydrooj/src/model/user').default;
    mock.method(UserModel, 'getList', async () => ({}));
    discussion = require('../packages/hydrooj/src/model/discussion');
    document = require('../packages/hydrooj/src/model/document');
    builtin = require('../packages/hydrooj/src/model/builtin');
    errors = require('../packages/hydrooj/src/error');
    await document.apply(app);
    await discussion.apply(app);
    const handlers = require('../packages/hydrooj/src/handler/discussion');
    await handlers.apply({ Route: (name, _path, Handler) => routes.set(name, Handler) });
});

after(async () => {
    await client?.close();
    await mongo?.stop();
});

function request(domainId: string, {
    body = {}, query = {}, editor = false, moderator = false, signedIn = true, method = 'get',
} = {}) {
    const { PERM, PRIV } = builtin;
    const permissions = PERM.PERM_VIEW_DISCUSSION
        | (editor ? PERM.PERM_EDIT_DISCUSSION : 0n)
        | (moderator ? PERM.PERM_MOD_BADGE : 0n);
    const response = { addHeader() {} };
    const args = { ...query, ...body, domainId };
    const handler = new (routes.get('discussion_main'))({
        session: {}, HydroContext: { request: { body, query, method, headers: {} }, args, response, UiContext: {} },
    }, app);
    const hasPerm = (perm: bigint) => (permissions & perm) === perm;
    const hasPriv = (priv: number) => priv === PRIV.PRIV_USER_PROFILE && signedIn;
    Object.assign(handler, {
        user: {
            _id: signedIn ? 2 : 0, group: [], hasPriv, hasPerm, own: () => false,
        },
        checkPerm(perm: bigint) {
            if (!hasPerm(perm)) throw new errors.PermissionError(perm);
        },
        checkPriv(priv: number) {
            if (!hasPriv(priv)) throw new errors.PrivilegeError(priv);
        },
        paginate: (cursor, page, pageSize) => app.db.paginate(cursor, page, typeof pageSize === 'number' ? pageSize : 20),
        url: (name, { query: params = {} } = {}) => {
            const path = name === 'discussion_main' ? '/discuss' : '#';
            const search = new URLSearchParams(params).toString();
            return search ? `${path}?${search}` : path;
        },
    });
    return handler;
}

async function submit(domainId: string, method: string, body: Record<string, unknown>, options = {}) {
    const handler = request(domainId, {
        body, editor: true, method: 'post', ...options,
    });
    await handler.post(handler.args);
    await handler[method](handler.args);
    await handler.after();
    return handler.response;
}

async function seed(domainId: string, rows: Record<string, any>[]) {
    await document.coll.insertMany(rows.map(({ n, ...fields }) => ({
        _id: id(n), docId: id(n), docType: document.TYPE_DISCUSSION, domainId,
        parentType: document.TYPE_DISCUSSION_NODE, parentId: 'news', owner: 0,
        title: String(n), hidden: false, pin: false, updateAt: new Date(0), ...fields,
    })));
}

async function list(domainId: string, query = {}, options = {}) {
    const handler = request(domainId, { query, ...options });
    await handler.get(handler.args);
    return handler.response.body;
}

const ids = (body: { ddocs: { title: string }[] }) => body.ddocs.map(({ title }) => title);

test('announcement priorities apply before pagination within pin groups only', async () => {
    const domainId = 'announcement-order';
    await seed(domainId, [
        { n: 1 }, { n: 2 }, { n: 3, pin: true }, { n: 4, pin: true }, { n: 5, hidden: true }, { n: 15 }, { n: 16 }, { n: 17 },
    ]);
    assert.deepEqual(ids(await list(domainId)), ['4', '3', '17', '16', '15']);
    assert.deepEqual(ids(await list(domainId, { page: '2' })), ['2', '1']);
    await submit(domainId, 'postSetAnnouncement', { did: id(1).toHexString(), announcementOrder: '999' });
    await submit(domainId, 'postSetAnnouncement', { did: id(3).toHexString(), announcementOrder: '1' });
    assert.deepEqual(ids(await list(domainId)), ['3', '4', '1', '17', '16']);
    await submit(domainId, 'postSetAnnouncement', { did: id(1).toHexString() });
    assert.deepEqual(ids(await list(domainId)), ['3', '4', '1', '17', '16']);
    assert.deepEqual(ids(await list(domainId, { page: '2', all: '1' })), ['15', '2']);
    assert.deepEqual(ids(await list(domainId, { page: '2', all: '1' }, { moderator: true })), ['15', '5', '2']);
    assert.deepEqual(
        (await discussion.getMulti(domainId, { parentId: 'news', hidden: false }).toArray()).map(({ title }) => title),
        ['4', '3', '17', '16', '15', '2', '1'],
    );
    await submit(domainId, 'postSetAnnouncement', { did: id(3).toHexString(), announcementOrder: '0' });
    assert.deepEqual(ids(await list(domainId)), ['4', '3', '1', '17', '16']);
});

test('category changes and filters are scoped to the domain and preserve announcement assignments', async () => {
    const domainId = 'announcement-category';
    await seed(domainId, [{ n: 6 }, { n: 7 }, { n: 8 }, { n: 9 }]);
    const response = await submit(domainId, 'postAddCategory', { categoryName: '  校内通知  ' });
    assert.equal(response.redirect, '/discuss');
    const { categories: [category] } = await list(domainId);
    assert.equal(category.name, '校内通知');
    const categoryId = category._id.toHexString();
    for (const n of [6, 7, 9]) {
        // eslint-disable-next-line no-await-in-loop
        await submit(domainId, 'postSetAnnouncement', {
            did: id(n).toHexString(), announcementOrder: '0', announcementCategory: categoryId,
        });
    }
    const first = await list(domainId, { category: categoryId });
    assert.equal(first.dpcount, 1);
    assert.deepEqual(ids(first), ['9', '7', '6']);
    assert.deepEqual(ids(await list(domainId, { category: 'uncategorized' })), ['8']);
    assert.deepEqual((await list('other-domain')).categories, []);
    await assert.rejects(submit('other-domain', 'postRenameCategory', { categoryId, categoryName: 'other' }), { code: 404 });
    await assert.rejects(submit(domainId, 'postAddCategory', { categoryName: '校内通知' }), { code: 400 });
    await submit(domainId, 'postRenameCategory', { categoryId, categoryName: '比赛通知' });
    const renamed = await list(domainId, { category: categoryId });
    assert.equal(renamed.categories[0].name, '比赛通知');
    assert.deepEqual(ids(renamed), ['9', '7', '6']);
    await submit(domainId, 'postDeleteCategory', { categoryId });
    assert.deepEqual(ids(await list(domainId, { category: 'uncategorized' })), ['9', '8', '7', '6']);
    assert.deepEqual((await list(domainId)).categories, []);
});

test('announcement management requires sign-in and global discussion edit permission', async () => {
    const domainId = 'announcement-perms';
    const data = { categoryName: '管理员分类' };
    await seed(domainId, [{ n: 10 }, { n: 11, hidden: true }]);
    await assert.rejects(submit('announcement-perms', 'postAddCategory', data, { editor: false }), { name: 'PermissionError' });
    await assert.rejects(submit('announcement-perms', 'postAddCategory', data, { signedIn: false }), { name: 'PrivilegeError' });
    assert.deepEqual((await list('announcement-perms')).categories, []);
    const fields = { did: id(10).toHexString(), announcementOrder: '7' };
    await assert.rejects(submit('other-domain', 'postSetAnnouncement', fields), { code: 404 });
    await assert.rejects(submit(domainId, 'postSetAnnouncement', { ...fields, announcementOrder: '-1' }), { name: 'ValidationError' });
    await assert.rejects(submit(domainId, 'postSetAnnouncement', {
        ...fields, announcementCategory: id(100).toHexString(),
    }), { code: 404 });
    const hiddenFields = { ...fields, did: id(11).toHexString() };
    const query = { all: '1' };
    await assert.rejects(submit(domainId, 'postSetAnnouncement', hiddenFields, { query }), { code: 404 });
    await submit(domainId, 'postSetAnnouncement', hiddenFields, { query, moderator: true });
    assert.deepEqual(ids(await list(domainId)), ['10']);
    assert.deepEqual(ids(await list(domainId, query, { moderator: true })), ['11', '10']);
});

test('announcement template renders left category links, filtered pagination and editor-only forms', async () => {
    const domainId = 'announcement-template';
    const label = '比赛 <校内>';
    const numbers = [12, 13, 14, 18, 19, 20];
    await seed(domainId, numbers.map((n) => ({ n })));
    await submit(domainId, 'postAddCategory', { categoryName: label });
    const category = (await list(domainId)).categories[0]._id.toHexString();
    for (const n of numbers) {
        // eslint-disable-next-line no-await-in-loop
        await submit(domainId, 'postSetAnnouncement', {
            did: id(n).toHexString(), announcementOrder: '1', announcementCategory: category,
        });
    }
    await submit(domainId, 'postSetCategorySettings', {
        defaultCategory: category, categoryOrder: { [category]: '5', all: '25', uncategorized: '30' },
    });
    assert.deepEqual(ids(await list(domainId, { page: '2' })), ['12']);
    async function render(editor: boolean) {
        const handler = request(domainId, { query: { all: '1' }, editor, moderator: editor });
        await handler.get(handler.args);
        const templates = join(__dirname, '../packages/ui-default/templates');
        const environment = new Environment(new FileSystemLoader(templates), { autoescape: true });
        const source = readFileSync(join(templates, handler.response.template), 'utf8').replace(/^\{% extends .* %\}\n/, '');
        return environment.renderString(source, {
            ...handler.response.body, handler, UiContext: {}, url: handler.url, _: (s: string) => s,
            model: { document, discussion }, datetimeSpan: () => '',
            paginate: (page: number, numPages: number) => (
                Array.from({ length: numPages }, (_, i) => [page === i + 1 ? 'current' : 'page', i + 1])
            ),
        });
    }
    const reader = await render(false);
    assert.ok(reader.indexOf('aria-label="公告分类"') < reader.indexOf('discussion__list'));
    assert.match(reader, /aria-current="page">比赛 &lt;校内&gt;/);
    assert.ok(reader.includes(`href="?page=2&category=${category}"`));
    assert.ok(reader.indexOf('比赛 &lt;校内&gt;') < reader.indexOf('全部公告'));
    assert.ok(reader.includes('href="/discuss?category=all"'));
    assert.doesNotMatch(reader, /name="operation"/);
    const editor = await render(true);
    assert.ok(editor.includes(`href="?page=2&category=${category}&amp;all=1"`));
    assert.ok(editor.includes(`value="${category}" selected`));
    assert.match(editor, /value="set_announcement"/);
    assert.match(editor, /manageCategories=1/);
    assert.doesNotMatch(editor, /name="categoryOrder/);
});

test('domain default and sidebar order are independent of the explicit filter', async () => {
    const domainId = 'announcement-default';
    await submit(domainId, 'postAddCategory', { categoryName: 'ACM实验室介绍' });
    await submit(domainId, 'postAddCategory', { categoryName: '竞赛通知' });
    const [intro, contests] = (await list(domainId)).categories.map(({ _id }) => _id.toHexString());
    await seed(domainId, [
        { n: 21, announcementCategory: id(0) },
        { n: 22, announcementCategory: new ObjectId(intro) },
        { n: 23, announcementCategory: new ObjectId(contests), pin: true },
    ]);
    assert.deepEqual(ids(await list(domainId)), ['23', '22', '21']);
    const settings = {
        defaultCategory: intro,
        categoryOrder: { all: '30', [intro]: '20', [contests]: '10', uncategorized: '0' },
    };
    await submit(domainId, 'postSetCategorySettings', settings);
    const home = await list(domainId);
    assert.deepEqual(ids(home), ['22']);
    assert.deepEqual(home.categoryLinks.map(({ id: linkId }) => linkId), ['uncategorized', contests, intro, 'all']);
    const showAll = await list(domainId, { category: 'all' });
    assert.deepEqual(ids(showAll), ['23', '22', '21']);
    assert.equal(showAll.pageQuery, 'category=all');
    assert.deepEqual(ids(await list(domainId, { category: contests })), ['23']);
    assert.deepEqual(ids(await list(domainId, { category: 'uncategorized' })), ['21']);

    await assert.rejects(submit(domainId, 'postSetCategorySettings', settings, { editor: false }), { name: 'PermissionError' });
    await assert.rejects(submit('other-domain', 'postSetCategorySettings', settings), { name: 'ValidationError' });
    await assert.rejects(submit(domainId, 'postSetCategorySettings', {
        defaultCategory: 'all', categoryOrder: { ...settings.categoryOrder, all: ['9'] },
    }), { name: 'ValidationError' });
    assert.deepEqual(ids(await list(domainId)), ['22']);

    await submit(domainId, 'postRenameCategory', { categoryId: intro, categoryName: '实验室介绍' });
    assert.deepEqual(ids(await list(domainId)), ['22']);
    await submit(domainId, 'postDeleteCategory', { categoryId: intro });
    const fallback = await list(domainId);
    assert.equal(fallback.category, 'all');
    assert.deepEqual(ids(fallback), ['23', '22', '21']);
    assert.deepEqual(fallback.categoryLinks.map(({ id: linkId }) => linkId), ['uncategorized', contests, 'all']);
    assert.deepEqual(ids(await list(domainId, { category: intro })), ['23', '22', '21']);
});

test('manual announcement order crosses pages and pin groups without changing pin flags', async () => {
    const domainId = 'announcement-drag';
    await submit(domainId, 'postAddCategory', { categoryName: '手动排序' });
    const [category] = (await list(domainId)).categories;
    await seed(domainId, [
        { n: 30, announcementCategory: category._id },
        { n: 31 }, { n: 32 }, { n: 33 }, { n: 34 },
        { n: 35, pin: true, announcementCategory: category._id }, { n: 36, hidden: true },
    ]);
    await assert.rejects(list(domainId, { sort: '1' }), { name: 'PermissionError' });
    const manage = await list(domainId, { sort: '1', category: 'all' }, { editor: true });
    assert.deepEqual(manage.orderRows.map(({ title }) => title), ['35', '34', '33', '32', '31', '30']);
    const order = [30, 35, 34, 33, 32, 31].map((n) => id(n).toHexString()).join(',');
    const body = { order, revision: manage.orderRevision };
    await assert.rejects(submit(domainId, 'postReorderAnnouncements', body, { editor: false }), { name: 'PermissionError' });
    await assert.rejects(submit(domainId, 'postReorderAnnouncements', { ...body, order: order + ',' + id(30) }),
        { name: 'ValidationError' });
    await assert.rejects(submit(domainId, 'postReorderAnnouncements', { ...body, order: order.replace(String(id(31)), String(id(36))) }),
        { name: 'ValidationError' });
    await submit(domainId, 'postReorderAnnouncements', body);
    assert.deepEqual(ids(await list(domainId)), ['30', '35', '34', '33', '32']);
    assert.deepEqual(ids(await list(domainId, { page: '2' })), ['31']);
    assert.deepEqual(ids(await list(domainId, { category: category._id.toHexString() })), ['30', '35']);
    assert.equal((await discussion.get(domainId, id(35))).pin, true);
    await assert.rejects(submit(domainId, 'postReorderAnnouncements', body), { name: 'ValidationError' });
    await seed(domainId, [{ n: 37 }]);
    assert.deepEqual(ids(await list(domainId)), ['37', '30', '35', '34', '33']);
});

test('category-specific announcement orders and navigation order are independent', async () => {
    const domainId = 'announcement-drag-categories';
    await submit(domainId, 'postAddCategory', { categoryName: '新生赛' });
    await submit(domainId, 'postAddCategory', { categoryName: '训练' });
    const { categories } = await list(domainId);
    const freshman = categories.find(({ name }) => name === '新生赛')._id;
    const training = categories.find(({ name }) => name === '训练')._id;
    await seed(domainId, [
        { n: 41, announcementCategory: freshman }, { n: 42, announcementCategory: freshman },
        { n: 43, announcementCategory: training }, { n: 44, announcementCategory: training }, { n: 45 }, { n: 46 },
    ]);
    const { orderRows, orderRevision } = await list(domainId, { sort: '1', category: String(freshman) }, { editor: true });
    assert.deepEqual(orderRows.map(({ title }) => title), ['42', '41']);
    const orderRequest = { category: String(freshman), order: [41, 42].map(id).join(','), revision: orderRevision };
    await assert.rejects(submit(domainId, 'postReorderAnnouncements', { ...orderRequest, order: [41, 43].map(id).join(',') }),
        { name: 'ValidationError' });
    await submit(domainId, 'postReorderAnnouncements', orderRequest);
    await submit(domainId, 'postReorderAnnouncements', { category: 'uncategorized', order: [45, 46].map(id).join(',') });
    assert.deepEqual(ids(await list(domainId, { category: String(freshman) })), ['41', '42']);
    assert.deepEqual(ids(await list(domainId, { category: String(training) })), ['44', '43']);
    assert.deepEqual(ids(await list(domainId, { category: 'uncategorized' })), ['45', '46']);
    assert.deepEqual(ids(await list(domainId, { category: 'all' })), ['46', '45', '44', '43', '42']);
    await submit(domainId, 'postReorderAnnouncements', { category: 'all', order: [42, 41, 46, 45, 44, 43].map(id).join(',') });
    assert.deepEqual(ids(await list(domainId, { category: String(freshman) })), ['41', '42']);
    await assert.rejects(list(domainId, { manageCategories: '1' }), { name: 'PermissionError' });
    const manager = await list(domainId, { manageCategories: '1' }, { editor: true });
    const settings = { defaultCategory: String(freshman), order: [training, 'uncategorized', freshman, 'all'].join(','),
        revision: manager.categorySequenceRevision };
    await assert.rejects(submit(domainId, 'postReorderCategories', { ...settings, order: ['all', freshman, training, training].join(',') }),
        { name: 'ValidationError' });
    await submit(domainId, 'postReorderCategories', settings);
    const shown = await list(domainId);
    assert.equal(shown.category, String(freshman));
    assert.deepEqual(shown.categoryLinks.map(({ id: key }) => key), [training, 'uncategorized', freshman, 'all'].map(String));
    await assert.rejects(submit(domainId, 'postReorderCategories', settings), { name: 'ValidationError' });
});
