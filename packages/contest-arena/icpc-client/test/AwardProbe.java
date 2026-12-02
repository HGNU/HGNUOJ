import java.awt.Color;
import java.awt.Dimension;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.File;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import javax.imageio.ImageIO;
import org.icpc.tools.contest.model.IAward;
import org.icpc.tools.contest.model.ISubmission;
import org.icpc.tools.contest.model.ITeam;
import org.icpc.tools.contest.model.feed.ContestSource;
import org.icpc.tools.contest.model.internal.Contest;
import org.icpc.tools.contest.model.internal.ResolverPresentation;
import org.icpc.tools.contest.model.resolver.ResolutionControl;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.DelayStep;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.PauseStep;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.ResolutionStep;
import org.icpc.tools.contest.model.resolver.ResolverLogic;
import org.icpc.tools.presentation.contest.internal.presentations.resolver.TeamAwardPresentation;
import org.icpc.tools.presentation.contest.internal.scoreboard.AbstractScoreboardPresentation;
import org.icpc.tools.presentation.contest.internal.scoreboard.ScoreboardPresentation;

/** Verify explicit FTS awards, the actual official award renderer, and its merged captions. */
public class AwardProbe {
    static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
    static boolean starred(ITeam team) { return Arrays.asList(team.getGroupIds()).contains("hgnu-starred"); }
    static long measure(List<ResolutionStep> original, double factor) {
        List<ResolutionStep> sample = new ArrayList<>();
        PauseStep begin = new PauseStep(), end = new PauseStep(); begin.num = 0; end.num = 1;
        sample.add(begin); original.stream().filter(s -> s instanceof DelayStep).limit(3).forEach(sample::add); sample.add(end);
        check(sample.size() == 5, "Fixture needs three real resolver animation delays");
        ResolutionControl control = new ResolutionControl(sample); control.setSpeedFactor(factor); control.moveToPause(0, false);
        long started = System.nanoTime(); control.forward(true); check(control.getCurrentPause() == 1, "Controller did not reach next pause");
        return (System.nanoTime() - started) / 1000000;
    }
    public static void main(String[] args) throws Exception {
        ContestSource source = ContestSource.parseSource(args[0], null, null);
        try {
            Contest contest = source.loadContest(null); source.waitForContestRead();
            boolean full = args.length > 2 && args[2].equals("all");
            boolean seenStar = false;
            int previousRank = 0;
            for (ITeam team : contest.getOrderedTeams()) {
                int rank = contest.getStanding(team).getRank();
                check(rank > 0 && rank >= previousRank, "Invalid numeric rank");
                previousRank = rank;
                seenStar |= starred(team);
                check(team.getActualDisplayName().contains("-⭐") == starred(team), "Incorrect star prefix");
            }
            check(seenStar == full, "Unexpected fixture roster for this archive");
            int fastest = 0, medals = 0;
            String winner = null;
            for (IAward a : contest.getAwards()) {
                for (String id : a.getTeamIds()) check(!starred(contest.getTeamById(id)), "A starred team won an award");
                if (a.getAwardType() == IAward.MEDAL) medals += a.getTeamIds().length;
                check(a.getDisplayMode() == IAward.DisplayMode.DETAIL, "Awards must use the individual detail screen");
                if (a.getAwardType() != IAward.FIRST_TO_SOLVE) continue;
                fastest++;
                check(a.getCitation().startsWith("最快解题奖"), "Exported award must use the requested name");
                String pid = a.getId().substring("first-to-solve-".length());
                ISubmission first = Arrays.stream(contest.getSubmissions())
                    .filter(s -> s.getProblemId().equals(pid) && contest.isSolved(s) && !starred(contest.getTeamById(s.getTeamId())))
                    .min(Comparator.comparingLong(ISubmission::getContestTime).thenComparing(ISubmission::getId)).orElseThrow();
                check(a.getTeamIds().length == 1 && a.getTeamIds()[0].equals(first.getTeamId()), "Incorrect fastest-solving recipient");
                winner = first.getTeamId();
            }
            check(fastest > 0, "Fixture must exercise fastest-solving awards");
            List<ResolutionStep> steps = new ResolverLogic(contest, false).resolveFrom(false);
            long originalMillis = measure(steps, 1), fasterMillis = measure(steps, 0.25);
            check(originalMillis > 1000 && fasterMillis < originalMillis / 2, "Default 4x replay did not speed up actual animation delays");
            int screens = 0;
            for (ResolutionStep s : steps) if (s instanceof ResolverPresentation p && p.p != null && p.p.name().equals("TEAM_AWARD")) {
                screens++;
                ITeam team = contest.getTeamById(p.getTeamId());
                check(team != null && !starred(team), "Award screen references an ineligible team");
            }
            TeamAwardPresentation display = new TeamAwardPresentation();
            display.setContest(contest); display.setSize(new Dimension(1600, 1000)); display.init(); display.cacheAwards(steps);
            Field cacheField = TeamAwardPresentation.class.getDeclaredField("cache"); cacheField.setAccessible(true);
            long deadline = System.currentTimeMillis() + 10000;
            while (cacheField.get(display) == null && System.currentTimeMillis() < deadline) Thread.sleep(50);
            check(cacheField.get(display) != null, "Award renderer failed to load");
            // Match the real ceremony's initial preload before selecting a later winner.
            Thread.sleep(4000);
            display.setTeam(winner); display.aboutToShow(); display.setTimeMs(5000); Thread.sleep(1200);
            Field currentField = TeamAwardPresentation.class.getDeclaredField("currentCache"); currentField.setAccessible(true);
            Object current = currentField.get(display); check(current != null, "Award winner missing from renderer");
            Field awardsField = current.getClass().getDeclaredField("awards"); awardsField.setAccessible(true);
            List<?> rendered = (List<?>) awardsField.get(current);
            List<String> captions = new ArrayList<>();
            boolean translated = false;
            for (Object value : rendered) {
                IAward a = (IAward) value; captions.add(a.getCitation());
                if (a.getAwardType() == IAward.FIRST_TO_SOLVE) {
                    translated = true; check(a.getCitation().startsWith("最快解题奖"), "Official merge replaced the Chinese title");
                }
            }
            check(translated, "Missing merged fastest-solving caption");
            check(contest.getTeamById(winner).getPhotoImage(500, 500, true, true) != null, "Award avatar failed to load from package");
            Field imageField = current.getClass().getDeclaredField("teamImage"); imageField.setAccessible(true);
            check(imageField.get(current) != null, "Award renderer did not preload the avatar");
            BufferedImage image = new BufferedImage(1600, 1000, BufferedImage.TYPE_INT_RGB);
            Graphics2D g = image.createGraphics(); g.setColor(Color.BLACK); g.fillRect(0, 0, 1600, 1000); display.paint(g); g.dispose();
            ImageIO.write(image, "png", new File(args[1], "fastest-award.png")); display.dispose();
            Field showMedals = AbstractScoreboardPresentation.class.getDeclaredField("showMedals"); showMedals.setAccessible(true);
            check(!showMedals.getBoolean(new ScoreboardPresentation()), "Recheck official live scoreboard default");
            String json = "{\"fastestAwards\":" + fastest + ",\"medalRecipients\":" + medals + ",\"awardScreens\":" + screens
                + ",\"originalAnimationMillis\":" + originalMillis + ",\"fasterAnimationMillis\":" + fasterMillis
                + ",\"officialLiveMedalsDefault\":false,\"mergedCaptions\":[\"" + String.join("\",\"", captions) + "\"]}";
            Files.writeString(Path.of(args[1], "award-probe.json"), json, StandardCharsets.UTF_8); System.out.println(json);
        } finally { source.close(); }
        System.exit(0);
    }
}
