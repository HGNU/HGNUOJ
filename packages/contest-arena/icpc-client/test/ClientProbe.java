import java.io.File;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Properties;
import org.icpc.tools.contest.model.IAward;
import org.icpc.tools.contest.model.IStanding;
import org.icpc.tools.contest.model.ITeam;
import org.icpc.tools.contest.model.feed.ContestSource;
import org.icpc.tools.contest.model.feed.DiskContestSource;
import org.icpc.tools.contest.model.feed.RESTContestSource;
import org.icpc.tools.contest.model.internal.Contest;
import org.icpc.tools.contest.model.internal.ResolverPresentation;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.ResolutionStep;
import org.icpc.tools.contest.model.resolver.ResolverLogic;

public class ClientProbe {
    private static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
    private static boolean starred(ITeam team) { return team.getGroupIds() != null && Arrays.asList(team.getGroupIds()).contains("hgnu-starred"); }
    public static void main(String[] args) throws Exception {
        ContestSource source;
        if (args[0].equals("live")) {
            Properties p = new Properties();
            try (Reader r = Files.newBufferedReader(Path.of(args[1]), StandardCharsets.UTF_8)) { p.load(r); }
            source = new RESTContestSource(p.getProperty("url"), p.getProperty("username"), p.getProperty("password"));
        } else source = new DiskContestSource(new File(args[1]));
        try {
            Contest contest = source.loadContest(null);
            boolean live = args[0].startsWith("live");
            int teams = live ? 9 : 7, judgements = live ? 39 : 21;
            long deadline = System.currentTimeMillis() + 60000;
            while (System.currentTimeMillis() < deadline && (contest.getTeams().length != teams || contest.getJudgements().length != judgements)) Thread.sleep(200);
            check(contest.getTeams().length == teams && contest.getJudgements().length == judgements, "Fixture roster or judgements differ");
            List<String> rows = new ArrayList<>(); int official = 0, stars = 0;
            for (ITeam team : contest.getOrderedTeams()) {
                IStanding s = contest.getStanding(team);
                if (starred(team)) stars++;
                else official++;
                check(team.getActualDisplayName().endsWith("★") == starred(team), "Starred name mismatch");
                check(s.getRank() == rows.size() + 1, "Unexpected position in the fixture's untied standings");
                rows.add("{\"team\":\"" + team.getId() + "\",\"rank\":" + s.getRank() + ",\"solved\":" + s.getNumSolved() + "}");
            }
            check(stars == (live ? 2 : 0) && official == 7, "Wrong official/starred counts");
            ITeam first = contest.getOrderedTeams()[0];
            check(contest.getStanding(first).getNumSolved() == (live ? 10 : 6), "Wrong leaderboard winner");
            if (live) check(Arrays.stream(contest.getSubmissions()).anyMatch(s -> s.getTeamId().equals(first.getId())
                && contest.isFirstToSolve(s)), "The starred leader must have live first solves");
            int awardScreens = 0; int medalRecipients = 0;
            if (!live) {
                int[] counts = { 1, 2, 2 }; int n = 0;
                for (IAward a : contest.getAwards()) {
                    if (a.getAwardType() != IAward.MEDAL) continue;
                    check(a.getTeamIds().length == counts[n++], "Configured medal count was lost");
                    for (String id : a.getTeamIds()) { check(!starred(contest.getTeamById(id)), "Starred team received a medal"); medalRecipients++; }
                }
                check(n == 3 && medalRecipients == 5, "All configured medals must remain explicit");
                List<ResolutionStep> steps = new ResolverLogic(contest, false).resolveFrom(false);
                for (ResolutionStep step : steps) if (step instanceof ResolverPresentation) {
                    ResolverPresentation p = (ResolverPresentation) step;
                    if (p.p != null && p.p.name().equals("TEAM_AWARD")) {
                        awardScreens++;
                        if (p.getTeamId() != null) check(!starred(contest.getTeamById(p.getTeamId())), "Resolver awards a starred team");
                    }
                }
                check(awardScreens > 0, "Resolver did not generate award screens");
            }
            String json="{\"mode\":\""+args[0]+"\",\"teams\":"+teams+",\"official\":"+official+",\"starred\":"+stars+",\"awardScreens\":"+awardScreens+",\"medalRecipients\":"+medalRecipients+",\"rows\":["+String.join(",",rows)+"]}";
            Files.writeString(Path.of(args[2]),json,StandardCharsets.UTF_8);System.out.println(json);
        } finally { source.close(); }
        System.exit(0);
    }
}
