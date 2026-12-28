// macOS test sampler. Build with cc -O2 scripts/memory-budget/footprint.c -o .work/footprint
#include <inttypes.h>
#include <libproc.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/sysctl.h>

// KERN_PROCARGS2 has argc, executable path, padding, argv and then the environment.
// Only emit known role markers from complete arguments, never the raw command line.
static const char *role(pid_t pid) {
    static const char *markers[] = {
        "--type=gpu-process", "--type=renderer", "--type=utility",
        "native-worker.cjs", "ocr-worker.cjs", "layout-worker.cjs", "llama-server",
        "lawoss-server", "lawoss-engine-watchdog", "run.mjs", "npm-cli.js", "serve"
    };
    int mib[] = {CTL_KERN, KERN_PROCARGS2, pid}, argc;
    // Darwin can return only the tail for a short buffer, even with a small argv.
    static char buf[ARG_MAX];
    size_t size = sizeof(buf);
    if (sysctl(mib, 3, buf, &size, NULL, 0) || size <= sizeof(argc)) return "";
    if (size > 4096) size = 4096;
    memcpy(&argc, buf, sizeof(argc));
    char *end = buf + size, *arg = memchr(buf + sizeof(argc), 0, size - sizeof(argc));
    if (!arg) return "";
    while (arg < end && !*arg) ++arg;
    for (int i = 0; i < argc && arg < end; ++i) {
        char *nul = memchr(arg, 0, end - arg);
        if (!nul) break;
        const char *slash = strchr(arg, '=') ? NULL : strrchr(arg, '/');
        const char *name = slash ? slash + 1 : arg;
        for (size_t j = 0; j < sizeof(markers) / sizeof(*markers); ++j)
            if (!strcmp(name, markers[j])) return markers[j];
        arg = nul + 1;
    }
    return "";
}

static void report(struct kinfo_proc *proc) {
    pid_t pid = proc->kp_proc.p_pid;
    struct rusage_info_v0 usage;
    uint64_t bytes = proc_pid_rusage(pid, RUSAGE_INFO_V0, (rusage_info_t *)&usage) == 0
        ? usage.ri_phys_footprint : 0;
    char *name = proc->kp_proc.p_comm;
    name[sizeof(proc->kp_proc.p_comm) - 1] = '\0';
    for (char *p = name; *p; ++p) if (*p < ' ' || *p > '~') *p = '_';
    if (!name[strspn(name, " ")]) name = "unknown";
    const char *marker = role(pid);
    printf("%d\t%d\t%" PRIu64 "\t%s%s%s\n", pid, proc->kp_eproc.e_ppid, bytes,
           name, *marker ? " " : "", marker);
}

static int snapshot(pid_t root) {
    // Take one process-table snapshot. A failed or truncated snapshot is not a sample.
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0};
    size_t size = 0;
    if (sysctl(mib, 4, NULL, &size, NULL, 0) || !size || size > 128 * 1024 * 1024) return 1;
    size += 64 * sizeof(struct kinfo_proc);
    struct kinfo_proc *table = malloc(size);
    if (!table || sysctl(mib, 4, table, &size, NULL, 0) || size % sizeof(*table)) return 1;
    size_t count = size / sizeof(*table);
    struct kinfo_proc **queue = calloc(count, sizeof(*queue));
    if (!queue) return 1;
    size_t used = 0;
    for (size_t i = 0; i < count; ++i)
        if (table[i].kp_proc.p_pid == root) queue[used++] = &table[i];
    for (size_t i = 0; i < used; ++i) {
        // Zombies have no address space. A failed read of any live process is still reported.
        if (queue[i]->kp_proc.p_stat != SZOMB) report(queue[i]);
        for (size_t j = 0; j < count; ++j) {
            if (table[j].kp_eproc.e_ppid != queue[i]->kp_proc.p_pid || table[j].kp_proc.p_pid == root) continue;
            if (used == count) return 1;
            queue[used++] = &table[j];
        }
    }
    free(queue);
    free(table);
    return used ? 0 : 1;
}

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    char *end;
    long root = strtol(argv[1], &end, 10);
    if (*end || root <= 0 || root > INT_MAX) return 2;

    // One bounded snapshot per request. EOF releases the helper if the test exits.
    while (getchar() != EOF) {
        if (snapshot((pid_t)root) || puts("") == EOF || fflush(stdout)) return 1;
    }
    return 0;
}
