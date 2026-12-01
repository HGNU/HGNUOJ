import { readFileSync } from 'fs';
import { join } from 'path';

/** Resolver uses this adapter to keep the Chinese citation when merging fastest-solving awards. */
export function icpcClientAdapter() {
    return readFileSync(join(__dirname, 'icpc-client', 'hgnu-onsite.jar'));
}
