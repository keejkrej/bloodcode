/* Darwin's ps does not expose a usable session ID. Keep libproc's layout here. */
#define _DARWIN_C_SOURCE
#include <errno.h>
#include <libproc.h>
#include <signal.h>
#include <stdint.h>
#include <string.h>
#include <sys/proc.h>
#include <sys/stat.h>
#include <unistd.h>

struct guard_process {
    int32_t pid, parent, group, session;
    uint64_t born;
};

static uint64_t started(const struct proc_bsdinfo *p) {
    return p->pbi_start_tvsec * 1000000 + p->pbi_start_tvusec;
}

/* The private guard must be a piped child of this same executable. Its caller
 * cannot supply a parent PID or register a process belonging to another server. */
int32_t bc_guard_parent(void) {
    struct stat input;
    char own[PROC_PIDPATHINFO_MAXSIZE], server[PROC_PIDPATHINFO_MAXSIZE];
    pid_t parent = getppid();
    if (parent <= 1 || fstat(STDIN_FILENO, &input) != 0 || !S_ISFIFO(input.st_mode)
        || proc_pidpath(getpid(), own, sizeof own) <= 0
        || proc_pidpath(parent, server, sizeof server) <= 0
        || strcmp(own, server) != 0 || getppid() != parent) return 0;
    return parent;
}

/* Read detailed identity information only for possible members. */
int32_t bc_guard_pids(int32_t *pids, int32_t count, const int32_t *leaders, int32_t n) {
    int bytes = proc_listpids(PROC_UID_ONLY, geteuid(), count ? pids : NULL, count * sizeof(pid_t));
    if (bytes <= 0) return 0;
    int total = bytes / (int)sizeof(pid_t);
    if (!count) return total;
    int kept = 0;
    for (int i = 0; i < total && i < count; ++i) {
        pid_t pid = pids[i];
        if (pid <= 1 || pid == getpid()) continue;
        pid_t sid = getsid(pid), pgid = getpgid(pid);
        for (int j = 0; j < n; ++j) {
            if (leaders[j] == sid || leaders[j] == pgid) {
                pids[kept++] = pid;
                break;
            }
        }
    }
    return kept;
}

/* A job can change groups, detach, or exit between queries. Bracket getsid
 * with the same process, start time and group. No names or arguments needed. */
int32_t bc_guard_info(int32_t pid, struct guard_process *out) {
    struct proc_bsdinfo a, b;
    if (pid <= 1 || pid == getpid() || proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &a, sizeof a) != sizeof a
        || a.pbi_status == SZOMB || a.pbi_uid != geteuid() || a.pbi_pgid <= 1) return 0;
    pid_t sid = getsid(pid);
    if (sid <= 1 || proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &b, sizeof b) != sizeof b
        || b.pbi_status == SZOMB || b.pbi_uid != a.pbi_uid || b.pbi_pgid != a.pbi_pgid
        || started(&a) != started(&b))
        return 0;
    *out = (struct guard_process){ pid, b.pbi_ppid, b.pbi_pgid, sid, started(&b) };
    return 1;
}

/* Never signal a bare group number, even for escalation. A missing leader
 * is normal after a hangup, a replacement leader invalidates the registration. */
int32_t bc_guard_signal(const struct guard_process *leader, const struct guard_process *job, int32_t sig) {
    struct proc_bsdinfo root;
    if (proc_pidinfo(leader->pid, PROC_PIDTBSDINFO, 0, &root, sizeof root) == sizeof root) {
        if (started(&root) != leader->born || root.pbi_uid != geteuid()) return 0;
    } else if (getpgid(leader->pid) != -1 || errno != ESRCH) return 0;
    struct guard_process current;
    if (!bc_guard_info(job->pid, &current) || current.born != job->born
        || current.group != job->group || current.session != job->session) return 0;
    return kill(job->pid, sig) == 0;
}
