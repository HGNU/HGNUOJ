import { readFileSync } from 'fs';
import { join } from 'path';

/** The adapter keeps marked teams visible while preserving official ranks in both ICPC clients. */
export function icpcClientAdapter() {
    return readFileSync(join(__dirname, 'icpc-client', 'hgnu-onsite.jar'));
}
