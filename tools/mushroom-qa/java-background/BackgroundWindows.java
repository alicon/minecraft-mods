package dev.alicon.mushroomqa;

import java.lang.instrument.ClassFileTransformer;
import java.lang.instrument.Instrumentation;
import java.security.ProtectionDomain;

import jdk.internal.org.objectweb.asm.ClassReader;
import jdk.internal.org.objectweb.asm.ClassVisitor;
import jdk.internal.org.objectweb.asm.ClassWriter;
import jdk.internal.org.objectweb.asm.MethodVisitor;
import jdk.internal.org.objectweb.asm.Label;

import static jdk.internal.org.objectweb.asm.Opcodes.*;

/** Restrict window focus and cursor behavior for the JVM that launches a disposable QA client. */
public final class BackgroundWindows {
    private static final String GLFW = "org/lwjgl/glfw/GLFW";
    private static final int FOCUSED = 0x00020001;
    private static final int FOCUS_ON_SHOW = 0x0002000C;
    private static final int CURSOR = 0x00033001;
    private static final int CURSOR_NORMAL = 0x00034001;

    public static void premain(String args, Instrumentation instrumentation) {
        if (!System.getProperty("os.name").startsWith("Mac")) return;
        instrumentation.addTransformer(new ClassFileTransformer() {
            @Override
            public byte[] transform(ClassLoader loader, String name, Class<?> type,
                                    ProtectionDomain domain, byte[] bytes) {
                return GLFW.equals(name) ? backgroundOnly(bytes) : null;
            }
        });
    }

    private static byte[] backgroundOnly(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        reader.accept(new ClassVisitor(ASM8, writer) {
            @Override
            public MethodVisitor visitMethod(int access, String name, String descriptor, String signature,
                                             String[] exceptions) {
                MethodVisitor original = super.visitMethod(access, name, descriptor, signature, exceptions);
                if (name.equals("glfwFocusWindow") && descriptor.equals("(J)V")) {
                    original.visitCode();
                    original.visitInsn(RETURN);
                    original.visitMaxs(0, 2);
                    original.visitEnd();
                    return null;
                }
                if (name.equals("glfwCreateWindow") && descriptor.equals("(IILjava/lang/CharSequence;JJ)J")) {
                    return new MethodVisitor(ASM8, original) {
                        @Override
                        public void visitCode() {
                            super.visitCode();
                            disableHint(FOCUSED);
                            disableHint(FOCUS_ON_SHOW);
                        }

                        private void disableHint(int hint) {
                            visitLdcInsn(hint);
                            visitInsn(ICONST_0);
                            visitMethodInsn(INVOKESTATIC, GLFW, "glfwWindowHint", "(II)V", false);
                        }
                    };
                }
                if (name.equals("glfwSetInputMode") && descriptor.equals("(JII)V")) {
                    return new MethodVisitor(ASM8, original) {
                        @Override
                        public void visitCode() {
                            super.visitCode();
                            Label unchanged = new Label();
                            visitVarInsn(ILOAD, 2);
                            visitLdcInsn(CURSOR);
                            visitJumpInsn(IF_ICMPNE, unchanged);
                            visitLdcInsn(CURSOR_NORMAL);
                            visitVarInsn(ISTORE, 3);
                            visitLabel(unchanged);
                            visitFrame(F_SAME, 0, null, 0, null);
                        }
                    };
                }
                return original;
            }
        }, 0);
        return writer.toByteArray();
    }
}
