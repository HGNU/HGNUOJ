import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
require('@hydrooj/register');
const AdmZip = require('adm-zip');
const { icpcClientAdapter }: typeof import('./client-compat') = require('./client-compat.ts');

test('both official client launchers load the same bundled, source-included Java 17 adapter', () => {
    const zip = new AdmZip(icpcClientAdapter());
    assert.match(zip.readAsText('META-INF/MANIFEST.MF'), /Premain-Class: org.hgnu.onsite.HgnuAgent/);
    const compiled = zip.readFile('org/hgnu/onsite/HgnuAgent.class');
    assert.equal(compiled.readUInt32BE(0), 0xCAFEBABE);
    assert.equal(compiled.readUInt16BE(6), 61);
    assert.match(zip.readAsText('src/org/hgnu/onsite/HgnuRanking.java'), /hgnu-unranked/);
    assert(zip.getEntry('ASM-LICENSE.txt'));
    for (const tool of ['resolver', 'presentation']) {
        const launcher = readFileSync(new URL(`./launcher/start-${tool}.ps1`, import.meta.url), 'utf8');
        assert.match(launcher, /\$adapter = Join-Path \$PSScriptRoot 'hgnu-onsite.jar'/);
        assert.match(launcher, /"-javaagent:\$adapter"/);
    }
});
