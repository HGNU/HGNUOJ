# ICPC client compatibility

Official ICPC Tools calculates standings locally. Its numeric rank cannot
represent an unofficial participant, so merely making these teams visible
would consume official ranks.

`hgnu-onsite.jar` is a small Java agent included in both startup downloads.
It keeps the official sorting and tie rules, moves only teams belonging to
the reserved `hgnu-unranked` group after official participants, and excludes
them from rank numbering. Internal rank zero is rendered as `*` in the shared
scoreboard used by Presentation Client and Resolver. Awards remain the explicit
team lists exported by HGNUOJ; the adapter does not generate awards. The official
award renderer merges multiple first-to-solve awards and rewrites their citations;
the adapter keeps that merge and supplies the Chinese title `最快解题奖`.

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

The Contest API's standard scoreboard endpoint remains a scoreboard of the
`participants` group with integer ranks. All visible teams, including unofficial
ones, and their submissions are available in the event feed for the clients.
