package org.hgnu.onsite;

import org.icpc.tools.contest.model.util.Messages;

/** The official award renderer consolidates FTS awards and replaces their citations. */
public final class HgnuAwards {
    public static String message(String key) {
        return switch (key) {
            case "awardFTSOne", "awardFTSMultiple" -> "最快解题奖（{0} 题）";
            case "and" -> "和";
            default -> Messages.getString(key);
        };
    }

}
