import java.io.File;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Properties;
import org.hgnu.onsite.HgnuRanking;
import org.icpc.tools.contest.model.IAward;
import org.icpc.tools.contest.model.IStanding;
import org.icpc.tools.contest.model.ITeam;
import org.icpc.tools.contest.model.feed.ContestSource;
import org.icpc.tools.contest.model.feed.DiskContestSource;
import org.icpc.tools.contest.model.feed.RESTContestSource;
import org.icpc.tools.contest.model.internal.Contest;
import org.icpc.tools.contest.model.internal.ResolverPresentation;
import org.icpc.tools.contest.model.internal.Standing;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.ResolutionStep;
import org.icpc.tools.contest.model.resolver.ResolverLogic;

public class ClientProbe {
    private static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
    private static boolean starred(ITeam team) { return team.getGroupIds() != null && Arrays.asList(team.getGroupIds()).contains(HgnuRanking.GROUP); }
    public static void main(String[] args) throws Exception {
        ContestSource source;
        if (args[0].equals("live")) {
            Properties p = new Properties();
            try (Reader r = Files.newBufferedReader(Path.of(args[1]), StandardCharsets.UTF_8)) { p.load(r); }
            source = new RESTContestSource(p.getProperty("url"), p.getProperty("username"), p.getProperty("password"));
        } else source = new DiskContestSource(new File(args[1]));
        try {
            Contest contest = source.loadContest(null);
            long deadline = System.currentTimeMillis() + 60000;
            while (System.currentTimeMillis() < deadline && (contest.getTeams().length != 9 || contest.getJudgements().length != 39)) Thread.sleep(200);
            check(contest.getTeams().length == 9, "All nine teams must be visible");
            check(contest.getJudgements().length == 39, "All 39 simulated judgements must arrive");
            List<String> rows = new ArrayList<>(); int official = 0, stars = 0; boolean seenStar = false;
            for (ITeam team : contest.getOrderedTeams()) {
                IStanding s = contest.getStanding(team);
                if (starred(team)) { seenStar = true; stars++; check(s.getRank() == 0 && HgnuRanking.label(s.getRank()).equals("*"), "Starred rank must be *"); }
                else { check(!seenStar, "Official teams must precede stars"); official++; check(s.getRank() == official, "Starred teams consumed a rank"); }
                rows.add("{\"team\":\"" + team.getId() + "\",\"rank\":\"" + HgnuRanking.label(s.getRank()) + "\",\"solved\":" + s.getNumSolved() + "}");
            }
            check(stars == 2 && official == 7, "Wrong official/starred counts");
            check(contest.getStanding(contest.getOrderedTeams()[0]).getNumSolved() == 6, "Ten-solve star must not replace six-solve official winner");
            int awardScreens = 0; int medalRecipients = 0;
            if (!args[0].equals("live")) {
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
            // The adapter also preserves shared ranks when a starred team shares the original rank.
            ITeam[] teams = contest.getTeams(); int starIndex = -1; int first = -1; int second = -1;
            for (int i=0;i<teams.length;i++) if (starred(teams[i])) starIndex=i; else if(first<0) first=i; else if(second<0) second=i;
            ITeam[] tiedTeams={teams[first],teams[starIndex],teams[second]};
            IStanding[] tied={new Standing(),new Standing(),new Standing()};
            for (IStanding s:tied) ((Standing)s).setRank(1);
            int[] order={1,0,2};HgnuRanking.apply(contest,tiedTeams,tied,order);
            check(Arrays.equals(order,new int[]{0,2,1})&&tied[0].getRank()==1&&tied[2].getRank()==1&&tied[1].getRank()==0,"Unofficial tie handling failed");
            String json="{\"mode\":\""+args[0]+"\",\"teams\":9,\"official\":7,\"starred\":2,\"awardScreens\":"+awardScreens+",\"medalRecipients\":"+medalRecipients+",\"sharedRanksPreserved\":true,\"rows\":["+String.join(",",rows)+"]}";
            Files.writeString(Path.of(args[2]),json,StandardCharsets.UTF_8);System.out.println(json);
        } finally { source.close(); }
        System.exit(0);
    }
}
