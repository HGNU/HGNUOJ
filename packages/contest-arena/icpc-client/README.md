# ICPC client compatibility

Presentation Client calculates live standings locally using its native scoring.
Every active team belongs to the `participants` main scoreboard group. Starred
teams additionally belong to the `hgnu-starred` group and have ★ appended to
their display names. All teams receive numeric ranks. Earlier startup packages
also use native ranks for this feed because it omits the historical
`hgnu-unranked` group.

`hgnu-onsite.jar` is a small Java agent included in the Resolver download.
The official archive contains only official participants. The full archive also
includes starred teams and their submissions. Resolver ranks all entrants by
score. The full archive identifies starred entrants with ⭐ immediately before
the participant or team name, after the affiliation.
Both archives assign medals and fastest-solving awards to official teams. The official
award renderer merges multiple first-to-solve awards and rewrites their citations;
the adapter keeps that merge and supplies the Chinese title `最快解题奖`.

Resolver skips the reveal focus, pauses and animation delays of teams whose final
solved count is zero. Teams solving their first problem after the freeze still
receive their normal reveal sequence. Every team and judgement remains in the
archive and final scoreboard; replaying or rewinding retains the same results.
This behavior applies to both official and full archives.

The original tool jars are not modified. The agent verifies its bytecode
integration points before startup and stops with a compatibility message if
the tool has changed. It is verified with ICPC Tools 2.7.1470 and Java 17.
Ranking in unmarked contests retains the original behavior.

Rebuild with a JDK 17 or newer and the official tool libraries:

```sh
python build.py --jdk /path/to/jdk-17 --icpc-lib /path/to/resolver/lib
```

The build verifies the pinned ASM 9.7.1 SHA-256, embeds its BSD license, and
includes this adapter's Java sources in the jar. It uses fixed zip timestamps
for reproducible output. End users only need a compatible JRE, not a JDK.

The Contest API's scoreboard endpoint and live event feed cover the same teams.

`test/ZeroSolvedProbe.java` exercises the actual Resolver sequence with the agent.
Use an exported fixture with final zero-solved teams and teams first solving after
the freeze; also run an all-zero fixture to verify the opening/final controls.
