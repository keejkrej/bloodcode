# Sourced by build.sh, key.sh and the JVM checks. Resolve the tools before the test
# harness switches HOME to an empty temporary directory. No downloads or SDK changes.
bloodcode_java_home() {
    local command_path prefix candidate
    if [ -z "${JAVA_HOME:-}" ]; then
        command_path=$(command -v javac || true)
        if [ -n "$command_path" ] && { [ "$(uname -s)" != Darwin ] || [ "$command_path" != /usr/bin/javac ]; }; then
            JAVA_HOME=$(python3 -I -c 'from pathlib import Path; import sys; print(Path(sys.argv[1]).resolve().parent.parent)' "$command_path")
        elif [ "$(uname -s)" = Darwin ]; then
            # A Homebrew JDK need not be registered with macOS.
            command_path=$(command -v brew || true)
            prefix="${HOMEBREW_PREFIX:-${command_path%/bin/brew}}"
            if [ -n "$prefix" ]; then
                for candidate in openjdk@21 openjdk openjdk@17; do
                    candidate="$prefix/opt/$candidate/libexec/openjdk.jdk/Contents/Home"
                    if [ -x "$candidate/bin/javac" ]; then JAVA_HOME=$candidate; break; fi
                done
            fi
            if [ -z "${JAVA_HOME:-}" ] && [ -x /usr/libexec/java_home ]; then
                JAVA_HOME=$(/usr/libexec/java_home -F -v '17+' 2>/dev/null || true)
            fi
        fi
    fi
    if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/javac" ] || [ ! -x "$JAVA_HOME/bin/keytool" ]; then
        echo "Set JAVA_HOME to a local JDK (Java 21 recommended)." >&2
        return 1
    fi
    export JAVA_HOME
}

bloodcode_android_home() {
    if [ -z "${ANDROID_HOME:-}" ]; then
        if [ -n "${ANDROID_SDK_ROOT:-}" ]; then ANDROID_HOME=$ANDROID_SDK_ROOT
        elif [ "$(uname -s)" = Darwin ]; then ANDROID_HOME="$HOME/Library/Android/sdk"
        elif [ -n "${LOCALAPPDATA:-}" ]; then ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
        else ANDROID_HOME="$HOME/Android/Sdk"
        fi
    fi
    if [ ! -d "$ANDROID_HOME" ]; then
        echo "Set ANDROID_HOME to the local Android SDK." >&2
        return 1
    fi
    export ANDROID_HOME
}
