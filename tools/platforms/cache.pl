# OpenSSL's build already needs Perl. Use its flock and rename here so two
# builders can finish in either order without nesting or losing a good tree.
use strict;
use warnings;
use Fcntl qw(:flock);
use File::Basename qw(dirname);
use File::Find qw(find);
use File::Path qw(make_path);
use File::Temp qw(tempdir);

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
    find({no_chdir => 1, wanted => sub { regular($_) unless !-l && -d }}, $dir);
}

sub ready {
    my ($dir) = @_;
    tree($dir);
    regular("$dir/ready");
    return -f "$dir/ready";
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
directory(dirname($dest));
open my $lock, '<', dirname($dest) or die "cache: open parent of $dest: $!\n";
flock($lock, LOCK_EX) or die "cache: lock parent of $dest: $!\n";
if ($op eq 'ready') {
    print ready($dest) ? "yes\n" : "no\n";
} elsif ($op eq 'publish') {
    my ($source) = @args;
    exit if ready($dest);
    die "cache: unfinished build at $source\n" unless ready($source);
    replace($source, $dest, dirname($source).'/retired');
} elsif ($op eq 'stage') {
    my ($source) = @args;
    die "cache: unfinished build at $source\n" unless ready($source);
    directory($dest);
    make_path($dest);
    # Keep the separate native Windows tree untouched. Never overlay stale
    # headers or archives, or disturb another compiler on a cache hit.
    my $work = tempdir('.stage-XXXXXX', DIR => $dest, CLEANUP => 1);
    for my $name ('include', 'lib') {
        my $to = "$dest/$name";
        tree($to);
        next if -d $to && system('diff', '-qr', "$source/$name", $to) == 0;
        system('cp', '-R', "$source/$name", "$work/$name") == 0 or die "cache: stage $name failed\n";
        replace("$work/$name", $to, "$work/old-$name");
    }
} else {
    die "cache: unknown operation $op\n";
}
