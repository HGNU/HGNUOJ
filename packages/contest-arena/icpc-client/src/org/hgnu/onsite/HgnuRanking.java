package org.hgnu.onsite;

import java.util.Arrays;
import org.icpc.tools.contest.model.IContest;
import org.icpc.tools.contest.model.IStanding;
import org.icpc.tools.contest.model.ITeam;
import org.icpc.tools.contest.model.internal.Standing;

public final class HgnuRanking {
    public static final String GROUP = "hgnu-unranked";

    private static boolean unofficial(ITeam team) {
        String[] groups = team.getGroupIds();
        return groups != null && Arrays.asList(groups).contains(GROUP);
    }

    /** Preserve the official comparator and its ties, then exclude only marked HGNUOJ teams from numbering. */
    public static void apply(IContest contest, ITeam[] teams, IStanding[] standings, int[] order) {
        boolean marked = false;
        for (ITeam team : teams) marked |= unofficial(team);
        if (!marked) return;
        int[] sorted = order.clone();
        int n = 0;
        for (int index : sorted) if (!unofficial(teams[index])) order[n++] = index;
        for (int index : sorted) if (unofficial(teams[index])) order[n++] = index;
        int official = 0, previousSource = -1, previousRank = 0;
        for (int index : order) {
            Standing standing = (Standing) standings[index];
            if (unofficial(teams[index])) {
                standing.setRank(0);
            } else {
                int original = standing.getRank();
                official++;
                if (original != previousSource) previousRank = official;
                standing.setRank(previousRank);
                previousSource = original;
            }
        }
    }

    public static String label(int rank) { return rank == 0 ? "*" : Integer.toString(rank); }
}
