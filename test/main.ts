import assert from 'assert';
import { writeFileSync } from 'fs';
import autocannon from 'autocannon';
import {
    after, before, describe, it,
} from 'node:test';
import * as supertest from 'supertest';

const Root = {
    stuname: '测试',
    stuid: '2020310120000',
    stuclass: '计算机2001',
    username: 'root',
    password: '123456',
    creditionals: null,
};

describe('App', () => {
    let agent;
    before(async () => {
        const init = Date.now();
        await new Promise((resolve) => {
            process.send = ((send) => (data) => {
                console.log('send', data);
                if (data === 'ready') {
                    agent = supertest.agent(require('hydrooj').httpServer);
                    resolve(null);
                }
                return send?.(data) || false;
            })(process.send);
        });
        console.log('Application inited in %d ms', Date.now() - init);
    }, { timeout: 30000 });

    const routes = ['/', '/p', '/contest', '/homework', '/user/1'];
    for (const route of routes) {
        // eslint-disable-next-line ts/no-loop-func
        it(`GET ${route}`, () => agent.get(route).expect(200));
    }

    it('Redirect anonymous training visitors to login', () => agent.get('/training').expect(302).expect('Location', /\/login(?:\?|$)/));

    it('API user', async () => {
        await agent.get('/api/user?args={"id":1}&projection=uname').expect({ uname: 'Hydro' });
        await agent.get('/api/user?args={"id":2}&projection=uname').expect(null);
    });

    it('Reject non-QQ addresses at registration', async () => {
        for (const mail of ['test@example.com', '123456@qq.com.example.com', '123456@sub.qq.com', 'my.alias@qq.com', 'abc123@QQ.COM']) {
            // eslint-disable-next-line no-await-in-loop
            await agent.post('/register').send({ mail }).expect(403);
        }
    });

    it('Reject an outstanding registration link for an alias even with a numeric address in the form', async () => {
        const { TokenModel } = require('hydrooj');
        const mail = 'legacy@qq.com';
        const [code] = await TokenModel.add(TokenModel.TYPE_REGISTRATION, 60, {
            mail, identity: { provider: 'mail', platform: 'mail', id: mail },
        });
        try {
            await agent.get(`/register/${code}`).expect(403);
            await agent.post(`/register/${code}`)
                .send({ ...Root, uname: Root.username, verifyPassword: Root.password, mail: '123456@qq.com' })
                .expect(403);
        } finally {
            await TokenModel.del(code, TokenModel.TYPE_REGISTRATION);
        }
    });

    it('Create User', async () => {
        const redirect = await agent.post('/register')
            .send({ mail: '123456@QQ.COM' })
            .expect(302)
            .then((res) => res.headers.location);
        await agent.post(redirect)
            .send({ stuname: Root.stuname, stuid: Root.stuid, stuclass: Root.stuclass, uname: Root.username, password: Root.password, verifyPassword: Root.password })
            .expect(302);
    });

    it('Login', async () => {
        const cookie = await agent.post('/login')
            .send({ uname: Root.username, password: Root.password })
            .expect(302)
            .then((res) => res.headers['set-cookie']);
        Root.creditionals = cookie;
    });

    it('API registered user', async () => {
        await agent.get('/api/user?args={"id":2}&projection=uname').expect({ uname: 'root' });
    });

    it('Open training after login', () => agent.get('/training').expect(200));

    // TODO add more tests

    const results: Record<string, autocannon.Result> = {};
    if (process.env.BENCHMARK) {
        for (const route of [...routes, '/training']) {
            it(`Performance test ${route}`, { timeout: 60000 }, async () => {
                const result = await autocannon({ url: `http://localhost:8888${route}` });
                assert(result.errors === 0, `test ${route} returns errors`);
                results[route] = result;
            });
        }
    }

    after(() => {
        if (process.env.BENCHMARK) {
            const metrics = Object.entries(results).map(([k, v]) => ({
                name: `Benchmark - ${k} - Req/sec`,
                unit: 'Req/sec',
                value: v.requests.average,
            }));
            writeFileSync('./benchmark.json', JSON.stringify(metrics, null, 2));
        }
        setTimeout(() => process.exit(0), 1000);
    });
});
