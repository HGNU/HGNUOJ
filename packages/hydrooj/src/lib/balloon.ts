import type { ContestStatusDoc, Tdoc } from '../interface';

export function canReceiveBalloon(
    contest: Pick<Tdoc, 'balloonForUnranked'>,
    participant?: Pick<ContestStatusDoc, 'registrationCancelled' | 'unrank'> | null,
) {
    return !participant?.registrationCancelled && (!participant?.unrank || contest.balloonForUnranked === true);
}
