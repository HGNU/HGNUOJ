package org.hgnu.onsite;

import java.io.InputStream;
import java.lang.instrument.ClassFileTransformer;
import java.lang.instrument.Instrumentation;
import java.security.ProtectionDomain;
import java.util.HashMap;
import java.util.Map;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Handle;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;

/** Small runtime adapter; the selected official ICPC Tools jars are never rewritten. */
public final class HgnuAgent {
    private static final String RANKING = "org/icpc/tools/contest/model/internal/Ranking";
    private static final String BOARD = "org/icpc/tools/presentation/contest/internal/scoreboard/AbstractScoreboardPresentation";
    private static final String AWARDS = "org/icpc/tools/presentation/contest/internal/presentations/resolver/TeamAwardPresentation";
    private static final String HELPER = "org/hgnu/onsite/HgnuRanking";
    private static final String RANK_ARGS = "(Lorg/icpc/tools/contest/model/IContest;[Lorg/icpc/tools/contest/model/ITeam;[Lorg/icpc/tools/contest/model/IStanding;[I)V";

    public static void premain(String args, Instrumentation instrumentation) {
        try {
            Map<String, byte[]> adapted = new HashMap<>();
            for (String name : new String[] { RANKING, BOARD, AWARDS }) {
                try (InputStream stream = ClassLoader.getSystemResourceAsStream(name + ".class")) {
                    if (stream == null) throw new IllegalStateException("Missing ICPC Tools class: " + name);
                    adapted.put(name, adapt(name, stream.readAllBytes()));
                }
            }
            instrumentation.addTransformer(new ClassFileTransformer() {
                @Override
                public byte[] transform(ClassLoader loader, String name, Class<?> type, ProtectionDomain domain, byte[] bytes) {
                    return adapted.get(name);
                }
            });
            System.err.println("HGNUOJ onsite adapter: starred teams visible; official ranks preserved; fastest-solving award captions localized.");
        } catch (Exception error) {
            throw new IllegalStateException("This ICPC Tools version is incompatible with the HGNUOJ onsite adapter. "
                + "Use the verified ICPC Tools 2.7.1470 release or an updated HGNUOJ startup package.", error);
        }
    }

    private static byte[] adapt(String name, byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        int[] matches = { 0 };
        reader.accept(new ClassVisitor(Opcodes.ASM9, writer) {
            @Override
            public MethodVisitor visitMethod(int access, String method, String descriptor, String signature, String[] exceptions) {
                MethodVisitor delegate = super.visitMethod(access, method, descriptor, signature, exceptions);
                if (name.equals(AWARDS) && method.equals("mergeAwards") && descriptor.equals("()V")) {
                    return new MethodVisitor(Opcodes.ASM9, delegate) {
                        @Override
                        public void visitMethodInsn(int opcode, String owner, String called, String desc, boolean itf) {
                            if (opcode == Opcodes.INVOKESTATIC && owner.equals("org/icpc/tools/contest/model/util/Messages")
                                && called.equals("getString") && desc.equals("(Ljava/lang/String;)Ljava/lang/String;")) {
                                super.visitMethodInsn(opcode, "org/hgnu/onsite/HgnuAwards", "message", desc, false);
                                matches[0]++;
                            } else super.visitMethodInsn(opcode, owner, called, desc, itf);
                        }
                    };
                }
                if (name.equals(RANKING) && method.equals("rankIt") && descriptor.equals(RANK_ARGS)) {
                    return new MethodVisitor(Opcodes.ASM9, delegate) {
                        @Override
                        public void visitInsn(int opcode) {
                            if (opcode == Opcodes.RETURN) {
                                for (int n = 0; n < 4; n++) super.visitVarInsn(Opcodes.ALOAD, n);
                                super.visitMethodInsn(Opcodes.INVOKESTATIC, HELPER, "apply", RANK_ARGS, false);
                                matches[0]++;
                            }
                            super.visitInsn(opcode);
                        }
                    };
                }
                if (!name.equals(BOARD)) return delegate;
                return new MethodVisitor(Opcodes.ASM9, delegate) {
                    private boolean rank;
                    @Override
                    public void visitMethodInsn(int opcode, String owner, String called, String desc, boolean itf) {
                        super.visitMethodInsn(opcode, owner, called, desc, itf);
                        rank = owner.equals("org/icpc/tools/contest/model/IStanding") && called.equals("getRank") && desc.equals("()I");
                    }
                    @Override
                    public void visitInsn(int opcode) { rank = false; super.visitInsn(opcode); }
                    @Override
                    public void visitVarInsn(int opcode, int variable) { rank = false; super.visitVarInsn(opcode, variable); }
                    @Override
                    public void visitInvokeDynamicInsn(String called, String desc, Handle bootstrap, Object... arguments) {
                        if (rank && desc.equals("(I)Ljava/lang/String;")
                            && bootstrap.getOwner().equals("java/lang/invoke/StringConcatFactory")) {
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, HELPER, "label", desc, false);
                            matches[0]++;
                        } else super.visitInvokeDynamicInsn(called, desc, bootstrap, arguments);
                        rank = false;
                    }
                };
            }
        }, 0);
        int expected = name.equals(AWARDS) ? 6 : 1;
        if (matches[0] != expected) throw new IllegalStateException("Unexpected ICPC Tools bytecode: " + name
            + " (found " + matches[0] + ", expected " + expected + ")");
        return writer.toByteArray();
    }
}
