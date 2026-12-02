import { lookup } from 'dns/promises';
import { get } from 'https';
import { BlockList } from 'net';
import { MAX_AVATAR_BYTES } from './account-avatar';

const blocked = new BlockList();
for (const [address, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
] as [string, number][]) { blocked.addSubnet(address, prefix); }
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');

/** Fetch only public HTTPS images, pinning DNS and checking every redirect. No session is sent. */
export async function downloadImage(input: string, signal: AbortSignal, maxBytes = MAX_AVATAR_BYTES, redirects = 0): Promise<Buffer> {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || redirects > 3) {
        throw new Error('Invalid avatar URL');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = await Promise.race([
        lookup(host, { all: true }),
        new Promise<never>((_, reject) =>
            signal.addEventListener('abort', () => reject(new Error('Avatar timeout')), { once: true }),
        ),
    ]);
    if (
        !addresses.length
        || addresses.some((item) =>
            item.family === 4
                ? blocked.check(item.address)
                : !globalV6.check(item.address, 'ipv6') || blocked.check(item.address, 'ipv6'),
        )
    ) { throw new Error('Non-public avatar address'); }
    signal.throwIfAborted();
    const address = addresses.find((item) => item.family === 4) || addresses[0];
    return new Promise<Buffer>((resolve, reject) => {
        const request = get(
            url,
            {
                signal,
                family: address.family,
                agent: false,
                lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
                headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif', 'User-Agent': 'HGNUOJ-Resolver-Export' },
            },
            (response) => {
                if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
                    response.resume();
                    downloadImage(new URL(response.headers.location, url).toString(), signal, maxBytes, redirects + 1).then(
                        resolve,
                        reject,
                    );
                    return;
                }
                if (response.statusCode !== 200 || Number(response.headers['content-length'] || 0) > maxBytes) {
                    response.resume();
                    reject(new Error('Avatar unavailable'));
                    return;
                }
                const chunks: Buffer[] = [];
                let size = 0;
                response.on('error', reject);
                response.on('data', (chunk: Buffer) => {
                    size += chunk.length;
                    if (size > maxBytes) {
                        response.destroy(new Error('Avatar too large'));
                        return;
                    }
                    chunks.push(chunk);
                });
                response.on('end', () => resolve(Buffer.concat(chunks)));
            },
        );
        request.on('error', reject);
    });
}
