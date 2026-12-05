import type { Browser } from 'playwright-core';

let launching: Promise<Browser> | undefined;
let exportsInProgress = 0;

const printUrl = 'https://scoreboard.invalid/';

export async function scoreboardPdf(html: string, css: Buffer, images: Map<number, { bytes: Buffer, mime: string }>) {
    const { chromium }: typeof import('playwright-core') = require('playwright-core');
    launching ??= chromium.launch({
        chromiumSandbox: true,
        executablePath: process.env.HGNU_SCOREBOARD_CHROMIUM || undefined,
    });
    exportsInProgress++;
    try {
        const browser = await launching;
        const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block', locale: 'zh-CN' });
        try {
            // All print resources come from this authorized scoreboard snapshot.
            // The browser never receives the viewer's cookies or connects to the OJ.
            await context.route('**/*', (route) => {
                const request = route.request();
                if (request.url() === printUrl && request.isNavigationRequest()) {
                    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
                }
                const path = new URL(request.url()).pathname;
                if (request.resourceType() === 'stylesheet' && path.endsWith('/arena.css')) {
                    return route.fulfill({ contentType: 'text/css', body: css });
                }
                const uid = /^\/print-avatars\/(\d+)$/.exec(path);
                const image = uid && images.get(Number(uid[1]));
                if (image) return route.fulfill({ contentType: image.mime, body: image.bytes });
                return route.abort();
            });
            const page = await context.newPage();
            await page.emulateMedia({ media: 'print' });
            await page.goto(printUrl, { waitUntil: 'load' });
            await page.evaluate(async () => {
                await document.fonts.ready;
                await Promise.all(Array.from(document.querySelectorAll<HTMLImageElement>('img[data-print-avatar]'), (img) => img.decode()));
            });
            const tableWidth = await page.locator('.desktop-scoreboard').evaluate((table) => table.getBoundingClientRect().width);
            // Fit the web table into A4 landscape with the print stylesheet's 12 mm margins.
            const scale = Math.max(0.1, Math.min(1, (273 * 96 / 25.4 - 2) / tableWidth));
            const bandStyle = 'width:100%;margin:0 8mm;font:8px sans-serif;display:flex;align-items:center;color:#111';
            return await page.pdf({
                format: 'A4', landscape: true, scale, preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true,
                headerTemplate: `<div style="${bandStyle}"><span class="date" style="width:25%"></span>
                    <span class="title" style="width:50%;text-align:center"></span></div>`,
                footerTemplate: `<div style="${bandStyle};justify-content:flex-end">
                    <span><span class="pageNumber"></span>/<span class="totalPages"></span></span></div>`,
            });
        } finally {
            await context.close();
        }
    } finally {
        if (!--exportsInProgress) {
            const last = launching;
            launching = undefined;
            await last?.then((browser) => browser.close(), () => {});
        }
    }
}
