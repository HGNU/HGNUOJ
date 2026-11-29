export const studentClassMaxLength = 100;
export const studentIdMaxLength = 64;

// eslint-disable-next-line no-control-regex -- Class names must remain single-line plain text.
const invalidClassCharacters = /[<>\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

export function validStudentClass(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= studentClassMaxLength
        && value === value.trim() && !invalidClassCharacters.test(value);
}

export function validStudentId(value: unknown): value is string {
    return typeof value === 'string' && value.length <= studentIdMaxLength && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);
}
