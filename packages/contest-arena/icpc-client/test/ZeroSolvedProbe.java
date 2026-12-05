import java.util.*;
import org.icpc.tools.contest.model.*;
import org.icpc.tools.contest.model.feed.ContestSource;
import org.icpc.tools.contest.model.internal.*;
import org.icpc.tools.contest.model.resolver.*;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.PauseStep;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.ResolutionStep;

/** Run with the packaged agent against exports containing zero-solved and late-solving teams. */
public class ZeroSolvedProbe {
    private static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }

    public static void main(String[] args) throws Exception {
        ContestSource source = ContestSource.parseSource(args[0], null, null);
        try {
            Contest contest = source.loadContest(null); source.waitForContestRead();
            ResolverLogic logic = new ResolverLogic(contest, false);
            List<ResolutionStep> steps = logic.resolveFrom(false);
            Contest frozen = logic.getFrozenContest();
            Contest replay = frozen.clone(false);
            Set<String> zero = new HashSet<>(), late = new HashSet<>(), revealedLate = new HashSet<>();
            for (ITeam team : contest.getTeams()) {
                int solved = contest.getStanding(team).getNumSolved();
                if (solved == 0) zero.add(team.getId());
                else if (frozen.getStanding(team).getNumSolved() == 0) late.add(team.getId());
            }
            check(!zero.isEmpty(), "Fixture must include a final zero-solved team");
            int pauses = 0, judgements = 0, selections = 0;
            for (ResolutionStep step : steps) {
                if (step instanceof ResolverSelection selection && selection.getTeamIds() != null) {
                    for (String id : selection.getTeamIds()) {
                        check(!zero.contains(id), "Final zero-solved team still receives reveal focus");
                        if (late.contains(id) && selection.getProblemId() != null) revealedLate.add(id);
                    }
                    selections++;
                }
                if (step instanceof PauseStep pause) check(pause.num == pauses++, "Pause numbering is discontinuous");
                if (step instanceof IJudgement) judgements++;
                if (step instanceof IContestObject object) replay.add(object);
            }
            check(revealedLate.equals(late), "A team solving its first problem after freeze was skipped");
            check(replay.getTeams().length == contest.getTeams().length, "A zero-solved team disappeared from the final roster");
            for (ITeam team : contest.getTeams()) {
                IStanding expected = contest.getStanding(team), actual = replay.getStanding(replay.getTeamById(team.getId()));
                check(actual.getRank() == expected.getRank(), "Final rank changed");
                check(actual.getNumSolved() == expected.getNumSolved(), "Final solved count changed");
                check(actual.getTime() == expected.getTime(), "Final penalty changed");
                for (int i = 0; i < contest.getNumProblems(); i++) {
                    IResult a = replay.getResult(team, i), b = contest.getResult(team, i);
                    check(a.getStatus() == b.getStatus(), "A skipped judgement did not reach the final board");
                    check(a.getNumSubmissions() == b.getNumSubmissions(), "Submission attempts changed");
                }
            }
            ResolutionControl control = new ResolutionControl(steps);
            control.setSpeedFactor(0);
            control.moveToPause(pauses - 1, false);
            check(control.getCurrentPause() == pauses - 1, "Cannot seek to the final pause");
            control.moveToPause(0, false);
            check(control.getCurrentPause() == 0, "Cannot rewind to the first pause");
            System.out.println("VERIFIED {\"teams\":" + contest.getTeams().length + ",\"zeroSolvedSkipped\":" + zero.size()
                + ",\"lateSolversRevealed\":" + late.size() + ",\"judgementsRetained\":" + judgements
                + ",\"selections\":" + selections + ",\"pauses\":" + pauses + "}");
        } finally { source.close(); }
        System.exit(0);
    }
}
