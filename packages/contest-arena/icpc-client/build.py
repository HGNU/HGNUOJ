"""Reproduce hgnu-onsite.jar using a JDK 17+ and official ICPC Tools lib directory."""
import argparse, hashlib, subprocess, tempfile, urllib.request, zipfile
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--jdk', required=True)
parser.add_argument('--icpc-lib', required=True)
parser.add_argument('--asm', help='Optional previously downloaded ASM 9.7.1 jar')
args = parser.parse_args()
root = Path(__file__).resolve().parent
checksum = '8cadd43ac5eb6d09de05faecca38b917a040bb9139c7edeb4cc81c740b713281'
asm = Path(args.asm).read_bytes() if args.asm else urllib.request.urlopen(
    'https://repo.maven.apache.org/maven2/org/ow2/asm/asm/9.7.1/asm-9.7.1.jar', timeout=30).read()
assert hashlib.sha256(asm).hexdigest() == checksum, 'ASM checksum mismatch'
(root / '.build').mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=root / '.build') as temporary:
    work = Path(temporary)
    dependency = work / 'asm.jar'; dependency.write_bytes(asm)
    classes = work / 'classes'; classes.mkdir()
    javac = Path(args.jdk) / 'bin' / ('javac.exe' if (Path(args.jdk) / 'bin/javac.exe').exists() else 'javac')
    import os
    subprocess.run([str(javac), '--release', '17', '-encoding', 'UTF-8', '-cp',
                    str(dependency) + os.pathsep + str(Path(args.icpc_lib) / '*'), '-d', str(classes),
                    *map(str, sorted((root / 'src').rglob('*.java')))], check=True)
    files = {'META-INF/MANIFEST.MF': b'Manifest-Version: 1.0\r\nPremain-Class: org.hgnu.onsite.HgnuAgent\r\n\r\n'}
    for path in classes.rglob('*.class'): files[path.relative_to(classes).as_posix()] = path.read_bytes()
    for path in (root / 'src').rglob('*.java'): files['src/' + path.relative_to(root / 'src').as_posix()] = path.read_bytes()
    files['HGNUOJ-NOTICE.txt'] = ('HGNUOJ onsite adapter, AGPL-3.0-only.\n'
        'ASM 9.7.1 is included under its BSD-3-Clause license (ASM-LICENSE.txt).\n'
        'Build: packages/contest-arena/icpc-client/build.py in https://github.com/HGNU/HGNUOJ\n').encode()
    files['ASM-LICENSE.txt'] = (root / 'ASM-LICENSE.txt').read_bytes()
    with zipfile.ZipFile(dependency) as z:
        for name in z.namelist():
            if name.startswith('org/objectweb/asm/') and name.endswith('.class'): files[name] = z.read(name)
    with zipfile.ZipFile(root / 'hgnu-onsite.jar', 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name, content in sorted(files.items()):
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)); info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16; z.writestr(info, content)
print('Built', root / 'hgnu-onsite.jar')
