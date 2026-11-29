import java.awt.Color;
import java.awt.Dimension;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.File;
import java.util.List;
import javax.imageio.ImageIO;
import org.icpc.tools.contest.model.IAward;
import org.icpc.tools.contest.model.feed.ContestSource;
import org.icpc.tools.contest.model.internal.Contest;
import org.icpc.tools.contest.model.resolver.ResolutionUtil.ResolutionStep;
import org.icpc.tools.contest.model.resolver.ResolverLogic;
import org.icpc.tools.presentation.contest.internal.presentations.resolver.TeamAwardPresentation;

/** Render the actual official Resolver components with the downloaded contest package. */
public class RenderAwards {
    public static void main(String[] args) throws Exception {
        ContestSource source=ContestSource.parseSource(args[0],null,null);
        try {
            Contest contest=source.loadContest(null);source.waitForContestRead();
            List<ResolutionStep> steps=new ResolverLogic(contest,false).resolveFrom(false);
            TeamAwardPresentation awards=new TeamAwardPresentation();
            awards.setContest(contest);awards.setSize(new Dimension(1600,1000));awards.init();awards.cacheAwards(steps);Thread.sleep(4000);
            for(IAward award:contest.getAwards()) if(award.getTeamIds().length>0){
                awards.setTeam(award.getTeamIds()[0]);awards.aboutToShow();awards.setTimeMs(5000);Thread.sleep(1200);
                BufferedImage image=new BufferedImage(1600,1000,BufferedImage.TYPE_INT_RGB);Graphics2D g=image.createGraphics();
                g.setColor(Color.BLACK);g.fillRect(0,0,1600,1000);g.setRenderingHint(RenderingHints.KEY_ANTIALIASING,RenderingHints.VALUE_ANTIALIAS_ON);awards.paint(g);g.dispose();ImageIO.write(image,"png",new File(args[1]+"/"+award.getId()+".png"));
            }
            awards.dispose();
            System.out.println("Rendered configured official award screens");
        }finally{source.close();}System.exit(0);
    }
}
