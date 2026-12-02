import { createHash } from 'node:crypto';
import { Types } from '@hydrooj/framework/validator';
import { md5 } from '@hydrooj/utils/lib/utils';

type AvatarProvider = (src: string, size: number) => string;

export const providers: Record<string, AvatarProvider> = {
    gravatar: (email, size) => `${global.Hydro.model.system.get('avatar.gravatar_url')}`
        + `${md5((email || '').toString().trim().toLowerCase())}?d=mm&s=${size || 32}`,
    qq: (id) => `//q1.qlogo.cn/g?b=qq&nk=${(/(\d+)/.exec(id) || ['', ''])[1]}&s=0`,
    github: (id, size) => `//github.com/${id}.png?size=${Math.min(size, 460)}`,
    url: (url) => url,
};

export interface AvatarAccount {
    _id?: number;
    avatar?: string;
    mail?: string;
}

export const schoolAvatar = '/arena-assets/logo/hgnu-logo.png';

function usesRegistrationAvatar(account: AvatarAccount) {
    if (!account.avatar) return true;
    return account.avatar.startsWith('gravatar:')
        && (!account.mail || account.avatar.slice(9).toLowerCase() === account.mail.toLowerCase());
}

export function qqFromValue(value: unknown): string {
    if (typeof value !== 'string') return '';
    const raw = value.trim();
    const match = /^([1-9]\d{4,12})(?:@qq\.com)?$/i.exec(raw);
    return match ? match[1] : '';
}

export function validate(input: string) {
    if (!input) return true;
    if (input.startsWith('url:')) return true;
    if (input.startsWith('github:')) return /^[a-zA-Z0-9-]+$/.test(input.substring(7, input.length));
    if (input.startsWith('qq:')) return /^[1-9]\d{4,}$/.test(input.substring(3));
    if (input.startsWith('gravatar:')) return Types.Email[1](input.substring(9));
    return false;
}

export function qqAvatarSource(account: AvatarAccount) {
    if (!Number.isSafeInteger(account._id) || account._id <= 0) return null;
    const setting = account.avatar || '';
    const qq = setting.startsWith('qq:') ? qqFromValue(setting.slice(3))
        : usesRegistrationAvatar(account) && /@qq\.com$/i.test(account.mail || '') ? qqFromValue(account.mail) : '';
    if (!qq) return null;
    const key = createHash('sha256').update(qq).digest('hex').slice(0, 24);
    return { uid: account._id, qq, key, url: `/account-avatar/${account._id}/${key}` };
}

function avatar(input: string | AvatarAccount, size = 64, fallback = ''): string {
    if (input && typeof input === 'object') {
        const cached = qqAvatarSource(input);
        if (cached) return cached.url;
        if (usesRegistrationAvatar(input) || input.avatar.startsWith('qq:') || !validate(input.avatar)) return schoolAvatar;
        return avatar(input.avatar, size, fallback);
    }
    let src = (typeof input === 'string' && input) || fallback;
    let index = src.indexOf(':');
    if (index === -1 && fallback) {
        src = fallback;
        index = src.indexOf(':');
    }
    if (index === -1) return schoolAvatar;
    const [provider, str] = [src.substring(0, index), src.substring(index + 1, src.length)];
    if (!Object.hasOwn(providers, provider) || !str) return schoolAvatar;
    return providers[provider](str, size);
}

export function isDefaultAvatar(value: unknown): boolean {
    if (typeof value !== 'string' || !value.trim()) return true;
    return value === `url:${schoolAvatar}` || value.startsWith('gravatar:') || !validate(value);
}

export default avatar;
