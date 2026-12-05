import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
require('@hydrooj/register');
const AdmZip = require('adm-zip');
const { icpcClientAdapter }: typeof import('./client-compat') = require('./client-compat.ts');

test('Resolver loads the award adapter and Presentation Client uses its native ranking', () => {
    const zip = new AdmZip(icpcClientAdapter());
    assert.match(zip.readAsText('META-INF/MANIFEST.MF'), /Premain-Class: org.hgnu.onsite.HgnuAgent/);
    const compiled = zip.readFile('org/hgnu/onsite/HgnuAgent.class');
    assert.equal(compiled.readUInt32BE(0), 0xCAFEBABE);
    assert.equal(compiled.readUInt16BE(6), 61);
    assert.match(zip.readAsText('src/org/hgnu/onsite/HgnuAwards.java'), /最快解题奖/);
    assert(zip.getEntry('org/hgnu/onsite/HgnuResolver.class'));
    assert.match(zip.readAsText('src/org/hgnu/onsite/HgnuAgent.java'), /skipZeroSolved/);
    assert(zip.getEntry('ASM-LICENSE.txt'));
    const resolver = readFileSync(new URL('./launcher/start-resolver.ps1', import.meta.url), 'utf8');
    const presentation = readFileSync(new URL('./launcher/start-presentation.ps1', import.meta.url), 'utf8');
    assert.match(resolver, /"-javaagent:\$adapter"/);
    assert.doesNotMatch(presentation, /hgnu-onsite\.jar|-javaagent/);
});
