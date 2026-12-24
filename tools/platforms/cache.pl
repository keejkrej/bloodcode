# OpenSSL's build already needs Perl. Use its flock and rename here so two
# builders can finish in either order without nesting or losing a good tree.
use strict;
use warnings;
use Digest::SHA;
use Fcntl qw(:flock);
use File::Basename qw(basename dirname);
use File::Find qw(find);
use File::Path qw(make_path);
use File::Temp qw(tempdir tempfile);

sub directory {
    my ($dir) = @_;
    die "cache: unexpected directory link or file at $dir\n" if -l $dir || (-e $dir && !-d $dir);
}

sub regular {
    my ($path) = @_;
    die "cache: unexpected link or special file at $path\n"
        if -l $path || (-e $path && (!-f $path || (stat $path)[3] != 1));
}

sub tree {
    my ($dir) = @_;
    directory($dir);
    return unless -d $dir;
    my @files;
    # File::Find normally warns and skips unreadable directories.
    local $SIG{__WARN__} = sub { die @_ };
    find({no_chdir => 1, wanted => sub {
        return if !-l && -d;
        regular($_);
        push @files, substr($_, length($dir) + 1);
    }}, $dir);
    return @files;
}

# The producers key caches by the hash of their scripts. Use the final name
# even for a private build, so existing offline caches keep the same keys.
sub target {
    my ($key) = basename($_[0]);
    $key =~ /\A(openssl-mac|linux-x64|linux-arm64|windows-x64)-[0-9a-f]{12}\z/
        or die "cache: unknown build target in $key\n";
    return $1;
}

# An archive can end cleanly just after its index. Skip GNU and BSD metadata,
# require an object, and keep each object's reads within its own member.
sub archive {
    my ($path, $target) = @_;
    open my $in, '<:raw', $path or return 0;
    my $size = -s $in;
    my $buf;
    return 0 unless $size > 8 && read($in, $buf, 8) == 8 && $buf eq "!<arch>\n";
    my ($at, $objects) = (8, 0);
    while ($at < $size) {
        return 0 unless seek($in, $at, 0) && read($in, $buf, 60) == 60 &&
            substr($buf, 48) =~ /\A *(\d+) *`\n\z/;
        my $length = $1;
        $at += 60 + $length + $length % 2;
        return 0 if $at > $size;
        my $name = substr($buf, 0, 16);
        $name =~ s/[ \0]+\z//;
        if ($name =~ m{\A#1/(\d+)\z}) {
            my $bytes = $1;
            return 0 unless $bytes && $bytes <= $length && $bytes <= 4096 &&
                read($in, $name, $bytes) == $bytes;
            $length -= $bytes;
            $name =~ s/[ \0]+\z//;
        }
        next if $name =~ m{\A(?:/|//|/SYM64/|__\.SYMDEF(?:_64)?(?: SORTED)?/?)\z};
        return 0 unless length($name) && object($in, $target, $length);
        ++$objects;
    }
    return $objects > 0;
}

sub object {
    my ($in, $target, $member_size) = @_;
    return macho_object($in, $member_size) if $target eq 'openssl-mac';
    return coff_object($in, $member_size) if $target eq 'windows-x64';
    return elf_object($in, $target eq 'linux-x64' ? 62 : 183, $member_size);
}

# Apple silicon archives contain 64-bit Mach-O objects. Their segment and
# symbol data must fit after the load commands and inside the member.
sub macho_object {
    my ($in, $size) = @_;
    my ($base, $buf) = (tell($in), '');
    return 0 unless $size >= 32 && read($in, $buf, 32) == 32;
    my ($magic, $cpu, $type, $count, $bytes) = unpack('V2@12V3', $buf);
    return 0 unless $magic == 0xfeedfacf && $cpu == 0x0100000c && $type == 1 &&
        $count && 8 * $count <= $bytes && 32 + $bytes <= $size;
    my ($at, $segment) = (32, 0);
    for (1 .. $count) {
        return 0 unless $at + 8 <= 32 + $bytes && seek($in, $base + $at, 0) && read($in, $buf, 8) == 8;
        my ($cmd, $length) = unpack('V2', $buf);
        return 0 if $length < 8 || $at + $length > 32 + $bytes;
        if ($cmd == 0x19) { # LC_SEGMENT_64
            return 0 unless $length >= 72 && read($in, $buf, 64) == 64;
            my ($offset, $data, $sections) = unpack('@32Q<2@56V', $buf);
            return 0 if 72 + 80 * $sections > $length || $offset > $size || $data > $size - $offset;
            return 0 if $data && $offset < 32 + $bytes;
            $segment = 1 if $sections;
        } elsif ($cmd == 2) { # LC_SYMTAB
            return 0 unless $length >= 24 && read($in, $buf, 16) == 16;
            my ($sym, $nsyms, $str, $nbytes) = unpack('V4', $buf);
            return 0 if $sym + 16 * $nsyms > $size || $str + $nbytes > $size;
        }
        $at += $length;
    }
    return $segment && $at == 32 + $bytes;
}

sub header {
    my ($path) = @_;
    open my $in, '<', $path or return 0;
    while (<$in>) { return 1 if /^\s*#\s*(?:if|define|include|pragma)/; }
    return 0;
}

# Linux files are little-endian ELF64 relocatable objects. Check
# the section table and the extent of every section backed by file bytes.
sub elf_object {
    my ($in, $machine, $member_size) = @_;
    my ($base, $size, $buf) = (tell($in), $member_size // -s $in, '');
    return 0 unless $size >= 64 && read($in, $buf, 64) == 64 && $buf =~ /\A\x7fELF\x02\x01\x01/;
    my ($type, $arch, $version, $table, $header, $entry, $count, $names) =
        unpack('@16v2V@40Q<@52v@58v3', $buf);
    return 0 unless $type == 1 && $arch == $machine && $version == 1 && $header == 64 &&
        $entry == 64 && $count > 1 && $names < $count && $table >= 64 && $table <= $size - 64 * $count;
    seek($in, $base + $table, 0) or return 0;
    my $payload = 0;
    for my $i (0 .. $count - 1) {
        return 0 unless read($in, $buf, 64) == 64;
        my ($kind, $offset, $length) = unpack('@4V@24Q<2', $buf);
        return 0 if (!$i && $kind != 0) || ($names && $i == $names && $kind != 3);
        $payload = 1 if $kind == 1 && ($length || defined $member_size); # SHT_PROGBITS
        next if !$length || $kind == 8; # SHT_NOBITS, e.g. .bss
        return 0 if $offset < 64 || $offset > $size || $length > $size - $offset;
        return 0 if $offset < $table + 64 * $count && $offset + $length > $table;
    }
    return $payload;
}

# MinGW's crt2.o is AMD64 COFF. Its symbols and strings follow the section
# data, so a truncated file can still have an intact section table.
sub coff_object {
    my ($in, $member_size) = @_;
    my ($base, $size, $buf) = (tell($in), $member_size // -s $in, '');
    return 0 unless $size >= 20 && read($in, $buf, 20) == 20;
    my ($arch, $count, $symbols, $nsyms, $optional) = unpack('v2@8V2v', $buf);
    if (defined $member_size && !$arch && $count == 0xffff) { # short COFF import
        my ($version, $machine, $bytes) = unpack('@4v2@12V', $buf);
        return 0 unless !$version && $machine == 0x8664 && $bytes <= $size - 20 && $bytes <= 65536;
        return read($in, $buf, $bytes) == $bytes && $buf =~ /\A[^\0]+\0[^\0]+\0/;
    }
    my $data = 20 + 40 * $count;
    my $strings = $symbols + 18 * $nsyms;
    return 0 unless $arch == 0x8664 && $count && !$optional && $nsyms &&
        $symbols >= $data && $strings + 4 <= $size;
    my $code = 0;
    for (1 .. $count) {
        return 0 unless read($in, $buf, 40) == 40;
        my ($length, $offset, $reloc, $nreloc, $flags) = unpack('@16V3@32v@36V', $buf);
        return 0 if $nreloc && ($reloc < $data || $reloc + 10 * $nreloc > $symbols);
        next if !$length || ($flags & 0x80); # uninitialized data
        return 0 if $offset < $data || $offset + $length > $symbols;
        $code = 1 if $flags & 0x20;
    }
    # Data-only import members and the intentional empty support libraries
    # need no code section. The standalone crt2.o still does.
    return 0 unless ($code || defined $member_size) && seek($in, $base + $strings, 0) &&
        read($in, $buf, 4) == 4;
    my $length = unpack('V', $buf);
    return $length >= 4 && $strings + $length <= $size;
}

sub complete {
    my ($dir, $dest, $target, $unsealed) = @_;
    my ($inc, $lib) = qw(include lib);
    my @headers = map { "openssl/$_.h" } qw(ssl crypto configuration opensslconf opensslv
        err evp bn core_names ec params bio pem rand x509 x509_vfy x509v3);
    my @objects;
    my @archives = qw(libbc_ssl.a libbc_crypto.a);
    if ($target ne 'openssl-mac') {
        push @headers, qw(sqlite3.h stdint.h stdio.h stdlib.h string.h);
        if ($target eq 'windows-x64') {
            push @headers, qw(windows.h winsock2.h ws2tcpip.h wincrypt.h);
            @objects = qw(crt2.o);
            @archives = qw(ssl.lib crypto.lib sqlite3.lib kernel32.lib synchronization.lib bcrypt.lib
                ws2_32.lib ucrt.lib iphlpapi.lib advapi32.lib crypt32.lib user32.lib libmingw32.a
                libmingwex.a vcruntime.lib msvcrt.lib legacy_stdio_definitions.lib liblibcmt.a liboldnames.a);
        } else {
            my $triple = $target eq 'linux-x64' ? 'x86_64-linux-musl' : 'aarch64-linux-musl';
            ($inc, $lib) = ("usr/include/$triple", "usr/lib/$triple");
            push @headers, qw(unistd.h pthread.h bits/alltypes.h sys/types.h sys/socket.h sys/mman.h linux/mman.h);
            @objects = qw(crt1.o crti.o crtn.o crtbeginT.o crtend.o);
            @archives = qw(libssl.a libcrypto.a libsqlite3.a libc.a libgcc.a libgcc_eh.a);
        }
        my $wrapper = "$dir/bin/clang";
        return 0 unless -f $wrapper && -x _ && -s _ && -s _ < 65536;
        open my $in, '<', $wrapper or return 0;
        local $/;
        my $script = <$in>;
        return 0 unless $script =~ m{\A#!/bin/sh\n} && $script =~ /\nexec '([^'\n]+)' "\$\@"\n\z/
            && index($script, "-nostdlibinc -isystem '$dest/$inc'") >= 0;
        my $compiler = $1;
        return 0 if index($compiler, '/') >= 0 && !(-f $compiler && -x _);
        return 0 if $target eq 'windows-x64' && index($script, "'-Wl,-libpath:$dest/lib'") < 0;
    }
    for my $file (@headers) {
        my $path = "$dir/$inc/$file";
        return 0 unless -f $path && -s _ && (!$unsealed || header($path));
    }
    # Older v1 digests could describe a truncated startup file or archive.
    for my $file (@objects) {
        my $path = "$dir/$lib/$file";
        return 0 unless -f $path;
        open my $in, '<:raw', $path or return 0;
        return 0 unless object($in, $target);
    }
    for my $file (@archives) {
        my $path = "$dir/$lib/$file";
        return 0 unless -f $path && archive($path, $target);
    }
    return 1;
}

sub write_marker {
    my ($path, $value) = @_;
    my ($out, $tmp) = tempfile('.marker-XXXXXX', DIR => dirname($path), UNLINK => 1);
    print $out $value or die "cache: write $tmp: $!\n";
    close $out or die "cache: close $tmp: $!\n";
    rename($tmp, $path) or die "cache: publish $path: $!\n";
}

sub matches {
    my ($path, $value) = @_;
    return 0 unless -f $path && -s _ == length($value);
    open my $in, '<', $path or return 0;
    local $/;
    return <$in> eq $value;
}

sub ready {
    my ($dir, $dest, $target) = @_;
    my @files = tree($dir);
    my ($marker, $manifest) = ("$dir/ready", "$dir/inputs.sha256");
    regular($marker);
    regular($manifest);
    return 0 unless -f $marker;
    # Only the original empty marker can be upgraded. Losing or truncating
    # either file after publication must never bless changed inputs.
    my $unsealed = -z $marker && !-e $manifest;
    return 0 unless $unsealed || matches($marker, "v1\n");
    return 0 unless complete($dir, $dest, $target, $unsealed);
    my $sha = Digest::SHA->new(256);
    $sha->add(basename($dest), "\0");
    for my $file (sort @files) {
        next if $file eq 'ready' || $file eq 'inputs.sha256';
        open my $in, '<:raw', "$dir/$file" or die "cache: open $dir/$file: $!\n";
        $sha->add($file, "\0", -s $in, "\0")->addfile($in);
    }
    my $digest = $sha->hexdigest . "\n";
    return matches($manifest, $digest) unless $unsealed;
    write_marker($manifest, $digest);
    write_marker($marker, "v1\n");
    return 1;
}

sub replace {
    my ($from, $to, $old) = @_;
    # Both renames stay on one filesystem. The private work directory owns
    # the retired tree, which is cleaned up only after publication succeeds.
    rename($to, $old) or die "cache: retire $to: $!\n" if -d $to;
    return if rename($from, $to);
    my $error = $!;
    rename($old, $to) or die "cache: restore $to: $!\n" if -d $old;
    die "cache: publish $to: $error\n";
}

my ($op, $dest, @args) = @ARGV;
if ($op eq 'downloads') {
    directory($dest);
    directory("$dest/downloads");
    make_path("$dest/downloads");
    regular("$dest/downloads/$_") for @args;
    exit;
}
my ($source) = @args;
# Staging reads the published tree under the same lock as publication. Lock
# each parent once in a stable order, even when both names share a directory.
my %locks;
for my $path ($dest, $op eq 'stage' ? ($source) : ()) {
    my $parent = dirname($path);
    directory($parent);
    open my $lock, '<', $parent or die "cache: open $parent: $!\n";
    $locks{join(':', (stat $lock)[0,1])} = $lock;
}
for my $id (sort keys %locks) {
    flock($locks{$id}, LOCK_EX) or die "cache: lock parent of $dest: $!\n";
}
if ($op eq 'ready') {
    print ready($dest, $dest, target($dest)) ? "yes\n" : "no\n";
} elsif ($op eq 'publish') {
    my $target = target($dest);
    exit if ready($dest, $dest, $target);
    directory(dirname($source));
    die "cache: unfinished build at $source\n" unless ready($source, $dest, $target);
    replace($source, $dest, dirname($source).'/retired');
} elsif ($op eq 'stage') {
    die "cache: unfinished build at $source\n"
        unless target($source) eq 'openssl-mac' && ready($source, $source, 'openssl-mac');
    directory($dest);
    make_path($dest);
    tree("$dest/$_") for ('include', 'lib');
    # Keep the separate native Windows tree untouched. Never overlay stale
    # headers or archives, or disturb another compiler on a cache hit.
    my $work = tempdir('.stage-XXXXXX', DIR => $dest, CLEANUP => 1);
    for my $name ('include', 'lib') {
        my $to = "$dest/$name";
        next if -d $to && system('diff', '-qr', "$source/$name", $to) == 0;
        system('cp', '-R', "$source/$name", "$work/$name") == 0 or die "cache: stage $name failed\n";
        replace("$work/$name", $to, "$work/old-$name");
    }
} else {
    die "cache: unknown operation $op\n";
}
