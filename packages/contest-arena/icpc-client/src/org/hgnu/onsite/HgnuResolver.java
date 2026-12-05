package org.hgnu.onsite;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.icpc.tools.contest.model.IContest;
import org.icpc.tools.contest.model.ISubmission;
import org.icpc.tools.contest.model.ITeam;
import org.icpc.tools.contest.model.internal.ResolverPresentation;
import org.icpc.tools.contest.model.internal.ResolverSelection;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.DelayStep;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.PauseStep;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.ResolutionStep;

/** Shorten presentation only; retain the full roster and every judgement used to reach the final standings. */
public final class HgnuResolver {
    public static List<ResolutionStep> skipZeroSolved(List<ResolutionStep> original, IContest finalContest) {
        Set<String> zeroSolved = new HashSet<>();
        for (ITeam team : finalContest.getTeams()) {
            if (finalContest.getStanding(team).getNumSolved() == 0) zeroSolved.add(team.getId());
        }
        if (zeroSolved.isEmpty()) return original;

        List<ResolutionStep> shortened = new ArrayList<>();
        boolean skipping = false;
        int pause = 0;
        for (ResolutionStep step : original) {
            if (step instanceof ResolverSelection selection) {
                String[] ids = selection.getTeamIds();
                skipping = ids != null && ids.length > 0 && Arrays.stream(ids).allMatch(zeroSolved::contains);
                if (skipping) continue;
            } else if (step instanceof ResolverPresentation presentation) {
                String[] ids = presentation.getSubmissionIds();
                if (ids != null) {
                    String[] visible = Arrays.stream(ids).filter(id -> {
                        ISubmission submission = finalContest.getSubmissionById(id);
                        return submission == null || !zeroSolved.contains(submission.getTeamId());
                    }).toArray(String[]::new);
                    if (skipping && ids.length > 0 && visible.length == 0) continue;
                    step = presentation.withSubmissionIds(visible);
                } else {
                    // Ceremony and scoreboard transitions remain available even in an all-zero contest.
                    skipping = false;
                }
            }
            if (skipping && (step instanceof PauseStep || step instanceof DelayStep)) continue;
            if (step instanceof PauseStep) {
                PauseStep numbered = new PauseStep();
                numbered.num = pause++;
                step = numbered;
            }
            shortened.add(step);
        }
        return shortened;
    }
}
