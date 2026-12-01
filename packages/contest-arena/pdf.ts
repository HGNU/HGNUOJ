function encodeFilename(filename: string) {
    return encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Keep a safe ASCII fallback and send the actual filename using RFC 6266/5987. */
export function inlinePdfDisposition(filename: string) {
    const encoded = encodeFilename(filename);
    return `inline; filename="statement.pdf"; filename*=UTF-8''${encoded}`;
}

export function scoreboardPdfDisposition(title: string, label: string) {
    const safeTitle = Array.from(title.replace(/[\\/:*?"<>|\r\n]/g, '_')).slice(0, 60).join('');
    return `attachment; filename="scoreboard.pdf"; filename*=UTF-8''${encodeFilename(`${safeTitle}-${label}.pdf`)}`;
}
