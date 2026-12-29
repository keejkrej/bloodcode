#!/bin/sh
# Makes the folder a Windows build on macOS or Linux links against and prints its path. usage: sysroot-windows.sh
# It holds what mingw-w64 has of the Windows and C headers and import libraries (free to pass on, unlike
# Microsoft's SDK), its start-up code, SQLite, OpenSSL, WebView2's header and a clang that finds them. It is made once per version in
# ${BLOODCODE_CACHE:-~/.cache/bloodcode}. Every download is pinned by version and SHA-256.
set -eu
tools=$(cd "$(dirname "$0")" && pwd)
openssl=$tools/openssl.sh
headers=$tools/windows-headers.pl
fonts=$tools/windows-fonts.h
common=mingw-w64-common_12.0.0-5_all.deb
common_sum=97dce5d0d8aff1cade4786ad4ef5078345477a598829afcac2e7f2fbc5399990
libs=mingw-w64-ucrt64-dev_12.0.0-5_all.deb
libs_sum=9d48148746cbec4986ea7923b6ea69cc8e2767c64f1641f8c334021042c4dabd
sqlite=sqlite-amalgamation-3540100
sqlite_sum=0a9c8e34352dad46006aa82836d5383bff9dc6bc9ce5a60553c05aa30e6ad1f9
webview=microsoft.web.webview2.1.0.4443.33.nupkg
webview_sum=a570cb0767db31c525040c4f889aa32cedbd71ff92d5fc2e0e98b85f9530d44b
debian=https://snapshot.debian.org/archive/debian/20250120T205710Z/pool/main/m/mingw-w64

cache=${BLOODCODE_CACHE:-$HOME/.cache/bloodcode}
# This script's own content is part of the name, so a change to it makes a new folder.
root=$cache/windows-x64-$(cat "$0" "$openssl" "$headers" "$fonts" | shasum -a 256 | cut -c1-12)
perl "$tools/cache.pl" downloads "$cache" "$common" "$libs" "$sqlite.zip" "$webview"
ready=$(perl "$tools/cache.pl" ready "$root")
if [ "$ready" = yes ]; then echo "$root"; exit 0; fi

say() { echo "sysroot: $*" >&2; }
clang=${BLOOD_CC:-}
if [ -z "$clang" ]; then for c in /opt/homebrew/opt/llvm*/bin/clang /usr/lib/llvm-*/bin/clang; do [ -x "$c" ] && clang=$c; done; fi
[ -n "$clang" ] || { say "needs LLVM's clang (brew install llvm lld), or BLOOD_CC=/path/to/clang"; exit 1; }
ar=$(dirname "$clang")/llvm-ar
[ -x "$ar" ] || { say "no llvm-ar beside $clang; Apple's clang cannot build for Windows"; exit 1; }

work=$(mktemp -d "$cache/.new-XXXXXX")
trap 'rm -rf "$work"' EXIT
fetch() { # URL FILE SHA256
    if [ ! -f "$cache/downloads/$2" ]; then
        say "downloading $2"
        curl -fsSL --retry 5 --retry-all-errors --max-time 300 "$1" -o "$work/$2"
        got=$(shasum -a 256 "$work/$2" | cut -d' ' -f1)
        [ "$got" = "$3" ] || { say "$2 has checksum $got, expected $3"; return 1; }
        mv "$work/$2" "$cache/downloads/$2"
    fi
    [ "$(shasum -a 256 "$cache/downloads/$2" | cut -d' ' -f1)" = "$3" ] || { say "$cache/downloads/$2 is damaged; delete it"; return 1; }
}
fetch "$debian/$common" "$common" "$common_sum" & a=$!
fetch "$debian/$libs" "$libs" "$libs_sum" & b=$!
fetch "https://sqlite.org/2026/$sqlite.zip" "$sqlite.zip" "$sqlite_sum" & c=$!
fetch "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4443.33/$webview" "$webview" "$webview_sum" & d=$!
wait $a; wait $b; wait $c; wait $d

mkdir "$work/deb" "$work/sqlite" "$work/root" "$work/root/lib" "$work/root/bin"
unpack() { # DEB DIR
    if tar -tf "$1" >/dev/null 2>&1; then tar -xOf "$1" data.tar.xz | tar -xJf - -C "$2"
    else "$ar" p "$1" data.tar.xz | tar -xJf - -C "$2"; fi
}
unpack "$cache/downloads/$common" "$work/deb"
unpack "$cache/downloads/$libs" "$work/deb"
unzip -q "$cache/downloads/$sqlite.zip" -d "$work/sqlite"

ucrt=$work/deb/usr/x86_64-w64-mingw32ucrt
lib=$work/root/lib
# One package's headers are mostly links to the other's.
cp -RL "$ucrt/include" "$work/root/include"
cp "$work/sqlite/$sqlite/sqlite3.h" "$work/root/include/"
perl "$headers" "$work/root/include"
cp "$fonts" "$work/root/include/bloodcode-fonts.h"
# Edge's WebView2 as it is declared; its loader is not used. It asks for a header by another case of its name.
unzip -q -j "$cache/downloads/$webview" build/native/include/WebView2.h -d "$work/root/include"
[ -e "$work/root/include/EventToken.h" ] || cp "$work/root/include/eventtoken.h" "$work/root/include/EventToken.h"
for n in kernel32 synchronization bcrypt ws2_32 ucrt iphlpapi advapi32 crypt32 user32 d3d12 dxgi dwrite dcomp dwmapi imm32 ole32 oleaut32 dxguid gdi32 shell32 shlwapi uuid comdlg32 uiautomationcore windowscodecs winmm; do cp "$ucrt/lib/lib$n.a" "$lib/$n.lib"; done
for f in crt2.o libmingw32.a libmingwex.a; do cp "$ucrt/lib/$f" "$lib/"; done

gnu="$clang --target=x86_64-w64-windows-gnu"
# What Microsoft's compiler library would add: touching each page of a large stack frame in turn, as
# Windows grows a stack by one page, under the names that Microsoft and GCC use; and a mark that
# floating point is in use.
cat > "$work/probe.S" <<'S'
    .text
    .globl ___chkstk_ms
    .globl __chkstk
___chkstk_ms:
__chkstk:
    pushq %rcx
    pushq %rax
    cmpq $0x1000, %rax
    leaq 24(%rsp), %rcx
    jb 2f
1:  subq $0x1000, %rcx
    testq %rcx, (%rcx)
    subq $0x1000, %rax
    cmpq $0x1000, %rax
    ja 1b
2:  subq %rax, %rcx
    testq %rcx, (%rcx)
    popq %rax
    popq %rcx
    ret
S
echo 'int _fltused = 1;' > "$work/float.c"
# What a processor without F16C needs to turn a float into a half and back, rounding to the nearest even.
cat > "$work/half.c" <<'C'
typedef union { float f; unsigned u; } whole;
typedef union { _Float16 h; unsigned short u; } half;
_Float16 __truncsfhf2(float f) {
    whole in = {.f = f};
    half out;
    unsigned sign = in.u >> 16 & 0x8000, a = in.u & 0x7fffffff;
    if (a > 0x7f800000) out.u = sign | 0x7e00 | (a >> 13 & 0x1ff);
    else if (a >= 0x477ff000) out.u = sign | 0x7c00;
    else if (a < 0x33000001) out.u = sign;
    else {
        unsigned drop = 13, m = a;
        if (a < 0x38800000) { drop = 126 - (a >> 23); m = (a & 0x7fffff) | 0x800000; }
        else m -= 112u << 23;
        unsigned r = m >> drop, rest = m & ((1u << drop) - 1), mid = 1u << (drop - 1);
        out.u = sign | (r + (rest > mid || (rest == mid && (r & 1))));
    }
    return out.h;
}
float __extendhfsf2(_Float16 h) {
    half in = {.h = h};
    unsigned sign = (in.u & 0x8000u) << 16, a = in.u & 0x7fff;
    if (a >= 0x7c00) return ((whole){.u = sign | 0x7f800000 | (a & 0x3ff) << 13}).f;
    if (a >= 0x400) return ((whole){.u = sign | ((a << 13) + (112u << 23))}).f;
    whole small = {.f = (float)a * 0x1p-24f};
    small.u |= sign;
    return small.f;
}
C
echo 'typedef int nothing;' > "$work/empty.c"
$gnu -c "$work/probe.S" -o "$work/probe.o"
for f in float half empty; do $gnu -O2 -c "$work/$f.c" -o "$work/$f.o"; done
"$ar" rcsD "$lib/vcruntime.lib" "$work/probe.o" "$work/float.o" "$work/half.o"
# Blood and clang name these of Microsoft's; the C library above has what they would hold.
for n in msvcrt.lib legacy_stdio_definitions.lib liblibcmt.a liboldnames.a; do "$ar" rcsD "$lib/$n" "$work/empty.o"; done
say "compiling SQLite for windows-x64"
$gnu -nostdlibinc -isystem "$work/root/include" -O2 -DSQLITE_ENABLE_FTS5 -DSQLITE_ENABLE_MATH_FUNCTIONS -DSQLITE_ENABLE_COLUMN_METADATA \
    -DSQLITE_OMIT_LOAD_EXTENSION -c "$work/sqlite/$sqlite/sqlite3.c" -o "$work/sqlite3.o"
"$ar" rcsD "$lib/sqlite3.lib" "$work/sqlite3.o"

BLOOD_CC="$clang" "$openssl" windows-x64 "$work/root/include" "$lib"

# Blood builds for Microsoft's names and calling rules, which mingw-w64 shares on this processor. C files
# are compiled the GNU way, as these headers want it, and a link gets the libraries and start-up code. Clang's own
# headers have three instructions of no use here in assembly too; their include guards leave those out.
# Blood's Direct3D code draws 4096 triangles and as many strokes a frame and drops the rest in silence. Icons and round
# corners are made of them, so a long sidebar needs more: this raises both (desktop/src/shell/frame_tests.blood counts).
# It also fills whichever pixels have their middle in a rectangle: at 150 % a line of one point came out one pixel
# wide here and two there, or both. So plain lines are put on whole pixels first, a point at 150 % on one, as browsers do.
# And on closing it takes the picture off the window before it waits for the last frames. With no graphics card, Windows
# draws by a program that gives a frame to the window only once the window has let go of the one before. A window
# without its picture never does, and the closed app stayed for ever. So the frames end first, as where a window fails
# to open.
# For a windowed program BLOODCODE_WINDOWS_SUBSYSTEM is windows, and the compiled resource BLOODCODE_WINDOWS_RES
# takes the place of the one that Blood makes, which has neither an icon nor our version.
cat > "$work/root/include/bloodcode-lines.h" <<'H'
#define BLOODCODE_LINES(quads, n, scale) \
    for (uint32_t i_ = 0; i_ < (n); i_++) { \
        QuadInst *q_ = &(quads)[i_]; \
        if (q_->kind != 0u || q_->radii[0] != 0 || q_->radii[1] != 0 || q_->radii[2] != 0 || q_->radii[3] != 0) continue; \
        for (int a_ = 0; a_ < 2; a_++) { \
            float px_ = q_->rect[2 + a_] * (scale); \
            if (px_ < 0.5f || px_ > 3.5f) continue; \
            q_->rect[2 + a_] = (px_ < 1.0f ? 1.0f : floorf(px_ + 0.01f)) / (scale); \
            q_->rect[a_] = floorf(q_->rect[a_] * (scale) + 0.5f) / (scale); \
        } \
    }
H
cat > "$work/root/bin/clang" <<W
#!/bin/sh
case " \$* " in
    *" -c "*.[ci]" "|*" -E "*.c" ")
        n=\$# own=
        while [ \$n -gt 0 ]; do
            a=\$1; shift; n=\$((n - 1))
            case "\$a" in
                --target=*) a=--target=x86_64-w64-windows-gnu ;;
                */win/text_win.c)
                    own=\$(mktemp -d) && at=\$(cd "\${a%/*}" && pwd) || exit 1
                    sed '/^bool ui_text_register_face(/i\\
#include <bloodcode-fonts.h>
/^    DWRITE_FONT_WEIGHT dw_w = map_weight(/a\\
    if (face == BLOODCODE_FACE_SANS || bloodcode_inter(wspec)) return bloodcode_font(t, face, wspec, dw_w);
' "\$a" > "\$own/text_win.c" || exit 1
                    [ "\$(grep -c '^#include <bloodcode-fonts.h>' "\$own/text_win.c")" = 1 ] && [ "\$(grep -c 'return bloodcode_font(' "\$own/text_win.c")" = 1 ] || { echo "clang: text_win.c registers families otherwise" >&2; exit 1; }
                    file=text_win.c ;;
                */win/d3d12_win.c)
                    own=\$(mktemp -d) && at=\$(cd "\${a%/*}" && pwd) || exit 1
                    sed -E 's/^(#define MAX_(TRIS|STROKES) +)4096u\$/\\132768u/;s/^    if .qn > 0u. memcpy.slot_cpu [+] g->off_quads/    BLOODCODE_LINES(g->quads, qn, g->scale)&/' "\$a" > "\$own/d3d12_win.c" || exit 1
                    [ "\$(grep -c '^#define MAX_[TS].* 32768u\$' "\$own/d3d12_win.c")" = 2 ] || { echo "clang: d3d12_win.c names its limits otherwise" >&2; exit 1; }
                    grep -q BLOODCODE_LINES "\$own/d3d12_win.c" || { echo "clang: d3d12_win.c copies its rectangles otherwise" >&2; exit 1; }
                    file=d3d12_win.c ;;
                */win/shell_win.c)
                    own=\$(mktemp -d) && at=\$(cd "\${a%/*}" && pwd) || exit 1
                    sed 's/^    release_dcomp(s);\$/    if (s->gpu) { ui_gpu_destroy(s->gpu); s->gpu = NULL; }&/' "\$a" > "\$own/shell_win.c" || exit 1
                    [ "\$(grep -c 's->gpu = NULL; }    release_dcomp(s);\$' "\$own/shell_win.c")" = 1 ] || { echo "clang: shell_win.c closes a window otherwise" >&2; exit 1; }
                    file=shell_win.c ;;
            esac
            set -- "\$@" "\$a"
        done
        # In place of the real one, for Blood wants to read in clang's list of files that they are the package's.
        [ -z "\$own" ] || printf '{"version":0,"use-external-names":false,"roots":[{"type":"file","name":"%s","external-contents":"%s"}]}' "\$at/\$file" "\$own/\$file" > "\$own/overlay.yaml"
        '$clang' -nostdlibinc -isystem '$root/include' -fms-extensions -DBLOODCODE_NO_ASM -D__SGXINTRIN_H \\
            -D__PCONFIGINTRIN_H -D__HRESETINTRIN_H \${own:+-include bloodcode-lines.h -ivfsoverlay "\$own/overlay.yaml"} "\$@"
        code=\$?; [ -z "\$own" ] || rm -rf "\$own"; exit \$code ;;
    *" -fuse-ld=lld "*)
        if [ -n "\${BLOODCODE_WINDOWS_RES:-}" ]; then
            res=
            for a in "\$@"; do case "\$a" in @*) res=\$(sed -n '/blood-embed\.res"*\$/{s/^"//;s/"\$//;p;}' "\${a#@}") ;; esac; done
            [ -f "\$res" ] || { echo "clang: found no resource of Blood's to replace" >&2; exit 1; }
            cp "\$BLOODCODE_WINDOWS_RES" "\$res"
        fi
        exec '$clang' "\$@" -Wl,-lldmingw -Wl,/entry:mainCRTStartup \\
        -Wl,/subsystem:\${BLOODCODE_WINDOWS_SUBSYSTEM:-console} '-Wl,-libpath:$root/lib' '$root/lib/crt2.o' '$root/lib/libmingw32.a' '$root/lib/libmingwex.a' ;;
esac
exec '$clang' "\$@"
W
chmod +x "$work/root/bin/clang"
touch "$work/root/ready"
perl "$tools/cache.pl" publish "$root" "$work/root"
echo "$root"
