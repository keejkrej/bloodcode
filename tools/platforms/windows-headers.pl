#!/usr/bin/perl
# Fits mingw-w64's headers to what Blood's desktop packages expect of Microsoft's. usage: windows-headers.pl INCLUDE_DIR
# - Blood refuses inline assembly in a package's C code on Windows, headers included. With BLOODCODE_NO_ASM the
#   functions that mingw-w64 writes in assembly, and clang has not built in, are declared without a body, so none
#   is compiled. One that is used after all fails to link. fabsl uses clang's own.
# - Microsoft's Direct3D 12 macros for C pass on the place for a returned structure; mingw-w64's have no such macro.
use strict;
use warnings;
my $dir = shift // die "usage: windows-headers.pl INCLUDE_DIR\n";
sub edit {
    my ($file, $change) = @_;
    open my $in, '<', "$dir/$file" or die "$dir/$file: $!\n";
    local $/;
    local $_ = <$in>;
    $change->() or die "$file is not as expected\n";
    open my $out, '>', "$dir/$file" or die "$dir/$file: $!\n";
    print $out $_;
    close $out or die "$dir/$file: $!\n";
}
edit('psdk_inc/intrin-impl.h', sub {
    my @macros = map { /asm/ && /^#define (__build\w+)/ ? $1 : () } split /\n(?=#define )/;
    my $asm = join '|', '__asm__', map { "$_\\b" } @macros;
    s{^#if (!__has_builtin\(\w+\))\n(.*?^#endif)}{my ($if, $body) = ($1, $2); $body =~ /$asm/ ? "#if !defined(BLOODCODE_NO_ASM) && $if\n$body" : "#if $if\n$body"}gmse;
});
edit('math.h', sub { s{defined\(__arm__\) \|\| defined\(__aarch64__\)(\n\s*return __builtin_fabsl )}{defined(__x86_64__) || defined(__arm__) || defined(__aarch64__)$1} });
for my $file ('d3d12.h', 'd3d12video.h') {
    edit($file, sub { s{^#define (\w+)_(\w+)\(This((?:,\w+)*)\) \1_\2_define_WIDL_C_INLINE_WRAPPERS_for_aggregate_return_support$}{#define $1_$2(This$3,ret) (This)->lpVtbl->$2(This$3,ret)}gm });
}
